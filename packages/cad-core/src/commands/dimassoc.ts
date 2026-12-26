import { CadDocument } from '../document/CadDocument';
import type { CadEntity, DimAssoc, DimMeta, DimRef, Handle, InsertEntity } from '../entities/types';
import { normAngle } from '../math/angle';
import { add, angleOf, dot, len, perp, scale, sub, type Vec2 } from '../math/vec';
import { linearDimension } from './annotate';
import { alignedDimension, angularDimension, ordinateDimension, radialDimension } from './annotate2';
import { isPoint, selectObjects } from './builtins';
import { isDimension, whileRegenerating } from './dimgroup';
import { associate, findRef, refPoint, refRadius, samePoint } from './dimrefs';
import type { CommandContext, CommandDefinition } from './types';

/**
 * Associative dimensions (DIMASSOC=2). A dimension's defining points are kept
 * attached to object snaps on the geometry it measures; when that geometry is
 * moved, stretched, scaled or edited, the dimension is rebuilt in the same
 * undo step. Erasing the geometry, or moving the dimension on its own, makes
 * it non-associative, as in AutoCAD.
 */

type Dim = InsertEntity & { dim: DimMeta };
type Key = keyof DimAssoc;

const quietCtx = (doc: CadDocument): CommandContext => ({
  doc, print() {}, preselection: [], previousSelection: [], host: {}, setPreviousSelection() {},
});

/** The dimension's own copy of an attached point. */
const metaPoint = (d: DimMeta, k: Key): Vec2 | undefined => (k === 'vertex' ? d.vertex : k === 'p1' ? d.p1 : d.p2);

const refHandles = (r: DimRef): Handle[] => (r.h2 ? [r.h, r.h2] : [r.h]);

/** The dimension's defining points after following its objects, or null when nothing it measures has moved. */
export const followAssoc = (doc: CadDocument, d: DimMeta): DimMeta | null => {
  const a = d.assoc;
  if (!a) return null;
  const at = (r: DimRef | undefined, cur: Vec2): Vec2 => (r ? refPoint(doc, r) ?? cur : cur);
  switch (d.kind) {
    case 'linear':
    case 'aligned': {
      if (!d.p1 || !d.p2 || !d.loc) return null;
      const n1 = at(a.p1, d.p1), n2 = at(a.p2, d.p2);
      if ((samePoint(n1, d.p1) && samePoint(n2, d.p2)) || samePoint(n1, n2)) return null;
      let loc: Vec2;
      if (d.kind === 'linear') {
        // The dimension line follows the average movement of its two points.
        loc = add(d.loc, scale(add(sub(n1, d.p1), sub(n2, d.p2)), 0.5));
      } else {
        // Keep the dimension line at the same offset from the measured edge.
        const u = sub(d.p2, d.p1), L = len(u);
        if (L < 1e-12) return null;
        const un = scale(u, 1 / L), rel = sub(d.loc, d.p1);
        const v = sub(n2, n1), vn = scale(v, 1 / len(v));
        loc = add(add(n1, scale(v, dot(rel, un) / L)), scale(perp(vn), dot(rel, perp(un))));
      }
      return { ...d, p1: n1, p2: n2, loc };
    }
    case 'radial':
    case 'diameter': {
      if (!a.p1 || !d.p1 || !d.loc || d.value === undefined) return null;
      const c = refPoint(doc, a.p1), r = refRadius(doc, a.p1);
      if (!c || r === null) return null;
      const r0 = d.kind === 'diameter' ? d.value / 2 : d.value;
      if (samePoint(c, d.p1) && Math.abs(r - r0) <= 1e-9 * Math.max(1, r)) return null;
      // Text stays the same distance outside (or inside) the rim, in the same direction.
      const off = sub(d.loc, d.p1), L = len(off);
      const loc = L < 1e-12 ? add(d.loc, sub(c, d.p1)) : add(c, scale(off, (L - r0 + r) / L));
      return { ...d, p1: c, loc, value: d.kind === 'diameter' ? 2 * r : r };
    }
    case 'angular': {
      if (!d.p1 || !d.p2 || !d.loc || !d.vertex) return null;
      const v = at(a.vertex, d.vertex), n1 = at(a.p1, d.p1), n2 = at(a.p2, d.p2);
      if (samePoint(v, d.vertex) && samePoint(n1, d.p1) && samePoint(n2, d.p2)) return null;
      if (samePoint(n1, v) || samePoint(n2, v)) return null;
      return { ...d, vertex: v, p1: n1, p2: n2, loc: add(d.loc, sub(v, d.vertex)) };
    }
    case 'ordinate': {
      if (!d.p1 || !d.loc) return null;
      const n = at(a.p1, d.p1);
      return samePoint(n, d.p1) ? null : { ...d, p1: n };
    }
    default:
      return null;
  }
};

/**
 * Draw a dimension's pieces from defining points (at DIMSCALE `k` when given)
 * without touching the dimension itself: the drawing happens in the document
 * and is removed again, so the net change is nothing.
 */
export const dimensionPieces = (doc: CadDocument, e: Dim, m: DimMeta, k?: number): { entities: CadEntity[]; dim: DimMeta } | null => {
  const ctx = quietCtx(doc);
  const sv = doc.sysvars;
  const keep = { CLAYER: sv.CLAYER, DIMASSOC: sv.DIMASSOC, _LASTDIM: sv._LASTDIM, DIMSCALE: sv.DIMSCALE, DIMANNO: sv.DIMANNO };
  const before = new Set(doc.entities.keys());
  let out: { entities: CadEntity[]; dim: DimMeta } | null = null;
  doc.batch(() => {
    try {
      if (doc.layers.has(e.layer)) sv.CLAYER = e.layer;
      sv.DIMASSOC = 2;
      if (k !== undefined) { sv.DIMSCALE = k; sv.DIMANNO = 0; }
      whileRegenerating(() => {
        const t = m.text;
        if (m.kind === 'linear') linearDimension(ctx, m.p1!, m.p2!, m.loc!, m.vertical ? 'vertical' : 'horizontal', t);
        else if (m.kind === 'aligned') alignedDimension(ctx, m.p1!, m.p2!, m.loc!, t);
        else if (m.kind === 'radial' || m.kind === 'diameter') radialDimension(ctx, m.p1!, m.kind === 'diameter' ? m.value! / 2 : m.value!, m.loc!, m.kind === 'diameter', t);
        else if (m.kind === 'angular') {
          const a0 = angleOf(m.vertex!, m.p1!);
          angularDimension(ctx, m.vertex!, a0, normAngle(angleOf(m.vertex!, m.p2!) - a0), m.loc!, [m.p1!, m.p2!], t);
        } else if (m.kind === 'ordinate') ordinateDimension(ctx, m.p1!, m.loc!, m.vertical === undefined ? 'auto' : m.vertical ? 'X' : 'Y', t);
      });
      const made = [...doc.entities.values()].filter((x) => !before.has(x.handle));
      const ins = made.find(isDimension);
      if (ins) {
        out = { entities: ins.entities, dim: ins.dim };
        doc.deleteEntity(ins.handle);
        doc.deleteBlock(ins.block);
      }
      for (const x of made) if (x !== ins && doc.entities.has(x.handle)) doc.deleteEntity(x.handle);
    } finally {
      sv.CLAYER = keep.CLAYER; sv.DIMASSOC = keep.DIMASSOC; sv._LASTDIM = keep._LASTDIM; sv.DIMSCALE = keep.DIMSCALE; sv.DIMANNO = keep.DIMANNO;
    }
  });
  return out;
};

/** Redraw a dimension from new defining points, keeping its handle, block, layer and colour (and every annotative representation). */
export const rebuildDimension = (doc: CadDocument, e: Dim, m: DimMeta): void => {
  const at = e.anno?.at;
  const made = dimensionPieces(doc, e, m, at);
  if (!made) return;
  doc.batch(() => {
    let anno = e.anno;
    if (anno && anno.scales.length > 1) {
      const reps: Record<string, CadEntity[]> = {};
      for (const k of anno.scales) {
        if (k === anno.at) continue;
        const r = dimensionPieces(doc, e, m, k);
        if (r) reps[String(k)] = r.entities;
      }
      anno = { ...anno, reps };
    }
    doc.setBlock({ name: e.block, description: 'Dimension', entities: made.entities });
    const dim: DimMeta = { ...made.dim, ...(m.text !== undefined && { text: m.text }), ...(m.assoc && { assoc: m.assoc }) };
    doc.modifyEntity(e.handle, (x) => ({ ...x, entities: made.entities, dim, ...(anno && { anno }) }) as Dim);
  });
};

const setAssoc = (doc: CadDocument, e: Dim, assoc: DimAssoc | undefined): Dim =>
  doc.modifyEntity(e.handle, (x) => {
    const { assoc: _old, ...dim } = (x as Dim).dim;
    return { ...x, dim: assoc && Object.keys(assoc).length ? { ...dim, assoc } : dim } as Dim;
  }) as Dim;

/** Commit hook: update the dimensions attached to anything this undo step changed. */
const syncAssociative = (doc: CadDocument, touched: ReadonlySet<Handle>): void => {
  for (const e0 of [...doc.entities.values()]) {
    if (!isDimension(e0) || !e0.dim.assoc) continue;
    let e: Dim = e0;
    const a = e.dim.assoc!;
    const keys = (Object.keys(a) as Key[]).filter((k) => a[k]);
    const selfMoved = touched.has(e.handle);
    if (!selfMoved && !keys.some((k) => refHandles(a[k]!).some((h) => touched.has(h)))) continue;
    try {
      // Erased objects, and objects the dimension was moved away from on its own, let go.
      const kept: DimAssoc = {};
      for (const k of keys) {
        const r = a[k]!;
        if (!refHandles(r).every((h) => doc.entities.has(h))) continue;
        if (selfMoved && !refHandles(r).some((h) => touched.has(h))) {
          const p = refPoint(doc, r), q = metaPoint(e.dim, k);
          if (!p || !q || !samePoint(p, q)) continue;
        }
        kept[k] = r;
      }
      if (Object.keys(kept).length !== keys.length) e = setAssoc(doc, e, kept);
      if (!e.dim.assoc) continue;
      const next = followAssoc(doc, e.dim);
      if (next) rebuildDimension(doc, e, next);
    } catch {
      // A locked layer or degenerate geometry: leave this dimension as it is.
    }
  }
};
CadDocument.commitHooks.push(syncAssociative);

const pickDims = function* (ctx: CommandContext) {
  const hs = yield* selectObjects(ctx);
  return hs.map((h) => ctx.doc.require(h)).filter(isDimension);
};

const DIMDISASSOCIATE: CommandDefinition = {
  name: 'DIMDISASSOCIATE',
  *run(ctx) {
    const dims = (yield* pickDims(ctx)).filter((d) => d.dim.assoc);
    ctx.doc.batch(() => { for (const d of dims) setAssoc(ctx.doc, d, undefined); });
    ctx.print(`${dims.length} disassociated.`);
  },
};

const POINT_PROMPTS: Partial<Record<DimMeta['kind'], [Key, string][]>> = {
  linear: [['p1', 'Specify first extension line origin'], ['p2', 'Specify second extension line origin']],
  aligned: [['p1', 'Specify first extension line origin'], ['p2', 'Specify second extension line origin']],
  angular: [['vertex', 'Specify angle vertex'], ['p1', 'Specify first angle endpoint'], ['p2', 'Specify second angle endpoint']],
  ordinate: [['p1', 'Specify feature location']],
};

/**
 * DIMREASSOCIATE: attach dimensions to geometry. For each defining point pick
 * the object snap to attach to, or press Enter to attach where the point is now.
 */
const DIMREASSOCIATE: CommandDefinition = {
  name: 'DIMREASSOCIATE',
  *run(ctx) {
    const dims = yield* pickDims(ctx);
    if (!dims.length) { ctx.print('No dimensions selected.'); return; }
    let done = 0;
    for (const d0 of dims) {
      const d = ctx.doc.require(d0.handle) as Dim;
      const meta: DimMeta = { ...d.dim, assoc: { ...d.dim.assoc } };
      if (d.dim.kind === 'radial' || d.dim.kind === 'diameter') {
        const r = yield { type: 'entity', message: 'Select arc or circle <current>', allowNone: true };
        if (r.kind === 'entity') {
          const c = ctx.doc.require(r.handle);
          if (c.type !== 'CIRCLE' && c.type !== 'ARC') { ctx.print('Object selected is not a circle or arc.'); continue; }
          meta.assoc = { p1: { h: c.handle, snap: 'radius' } };
        } else {
          const a = associate(ctx.doc, d.dim);
          if (a) meta.assoc = a;
        }
      } else {
        const prompts = POINT_PROMPTS[d.dim.kind];
        if (!prompts) { ctx.print('Leaders cannot be associated.'); continue; }
        for (const [k, message] of prompts) {
          const r = yield { type: 'point', message: `${message} or [Next] <attach here>`, keywords: ['Next'], allowNone: true };
            if (r.kind === 'keyword') continue;
          const p = isPoint(r) ? r.point : metaPoint(d.dim, k);
          const ref = p ? findRef(ctx.doc, p) : undefined;
          if (ref) meta.assoc![k] = ref;
          else ctx.print('No object snap at that point; this point stays unattached.');
        }
      }
      const assoc = meta.assoc && Object.keys(meta.assoc).length ? meta.assoc : undefined;
      if (!assoc) continue;
      const m = { ...meta, assoc };
      const next = followAssoc(ctx.doc, m);
      if (next) rebuildDimension(ctx.doc, d, next); else setAssoc(ctx.doc, d, assoc);
      done++;
    }
    ctx.print(`${done} dimension${done === 1 ? '' : 's'} associated.`);
  },
};

/** DIMREGEN: bring every associative dimension up to date with its geometry. */
const DIMREGEN: CommandDefinition = {
  name: 'DIMREGEN',
  *run(ctx) {
    let n = 0;
    for (const e of [...ctx.doc.entities.values()]) {
      if (!isDimension(e) || !e.dim.assoc) continue;
      const next = followAssoc(ctx.doc, e.dim);
      if (next) { try { rebuildDimension(ctx.doc, e, next); n++; } catch { /* locked */ } }
    }
    ctx.print(n ? `${n} dimension${n === 1 ? '' : 's'} updated.` : 'All associative dimensions are up to date.');
  },
};

export const DIMASSOC_COMMANDS: CommandDefinition[] = [DIMDISASSOCIATE, DIMREASSOCIATE, DIMREGEN];
