import type { CadDocument } from '../document/CadDocument';
import { transformEntity } from '../entities/geometry';
import type { CadEntity, DimMeta, Handle, InsertEntity } from '../entities/types';
import { reflection, rotation, scaling, translation, type Affine2 } from '../math/affine';
import { angleOf, dist, type Vec2 } from '../math/vec';
import { gripPoints, gripStretch } from '../modify/grips';
import { rebuildDimension } from './dimassoc';
import { isDimension } from './dimgroup';
import { findRef, samePoint } from './dimrefs';
import type { CommandDefinition } from './types';

/**
 * Hot grips (GRIPEDIT, started by clicking a grip of a selected object):
 * STRETCH the grip, or press Enter/Space to cycle MOVE, ROTATE, SCALE and
 * MIRROR about it, as in AutoCAD. Copy keeps the originals and repeats.
 */

export const GRIP_MODES = ['STRETCH', 'MOVE', 'ROTATE', 'SCALE', 'MIRROR'] as const;
export type GripMode = (typeof GRIP_MODES)[number];

const near = (doc: CadDocument, a: Vec2, b: Vec2) => samePoint(a, b) || dist(a, b) <= 1e-9 * Math.max(1, doc.entities.size);

/** The transform a grip mode applies (null for STRETCH, which edits grips instead). */
export const gripAffine = (mode: GripMode, base: Vec2, to: Vec2, factor?: number): Affine2 | null => {
  switch (mode) {
    case 'STRETCH': return null;
    case 'MOVE': return translation(to.x - base.x, to.y - base.y);
    case 'ROTATE': return rotation(factor ?? angleOf(base, to), base);
    case 'SCALE': { const s = factor ?? dist(base, to); return s > 1e-12 ? scaling(s, base) : null; }
    case 'MIRROR': return samePoint(base, to) ? null : reflection(base, to);
  }
};

/** A dimension with one defining point (or its line location) moved. */
const stretchDim = (e: InsertEntity & { dim: DimMeta }, grip: Vec2, to: Vec2): DimMeta | null => {
  const d = e.dim, m: DimMeta = { ...d, ...(d.assoc && { assoc: { ...d.assoc } }) };
  if (d.p1 && samePoint(grip, d.p1)) { m.p1 = to; if (m.assoc) delete m.assoc.p1; }
  else if (d.p2 && samePoint(grip, d.p2)) { m.p2 = to; if (m.assoc) delete m.assoc.p2; }
  else if (d.loc && samePoint(grip, d.loc)) m.loc = to;
  else return null;
  if (d.kind === 'radial' || d.kind === 'diameter') {
    // The centre grip moves the whole dimension; the text grip only moves the text.
    if (m.p1 !== d.p1 && d.loc) m.loc = { x: d.loc.x + to.x - grip.x, y: d.loc.y + to.y - grip.y };
  }
  return m;
};

/** What the objects would look like: the preview the viewport draws while a grip is hot. */
export const gripResult = (doc: CadDocument, hs: Handle[], mode: GripMode, grip: Vec2, base: Vec2, to: Vec2, factor?: number): CadEntity[] => {
  const out: CadEntity[] = [];
  const m = gripAffine(mode, base, to, factor);
  for (const h of hs) {
    const e = doc.get(h);
    if (!e) continue;
    if (mode === 'STRETCH') {
      if (isDimension(e)) continue;
      const r = gripPoints(e).some((p) => near(doc, p, grip)) ? gripStretch(e, grip, to, 1e-9 * Math.max(1, Math.abs(grip.x), Math.abs(grip.y))) : null;
      if (r) out.push(r);
    } else if (m) out.push(transformEntity(e, m));
  }
  return out;
};

const GRIPEDIT: CommandDefinition = {
  name: 'GRIPEDIT',
  *run(ctx) {
    const hs = ctx.preselection.filter((h) => ctx.doc.get(h) && ctx.doc.isSelectable(ctx.doc.get(h)!));
    if (!hs.length) return;
    const g = yield { type: 'point', message: 'Specify grip' };
    if (g.kind !== 'point') return;
    const grip = g.point;
    let mode = 0, base = grip, copy = false;
    const marks: number[] = [];
    const doc = ctx.doc;
    for (;;) {
      const name = GRIP_MODES[mode]!;
      const verb = name === 'STRETCH' ? 'stretch point' : name === 'MOVE' ? 'move point' : name === 'ROTATE' ? 'rotation angle' : name === 'SCALE' ? 'scale factor' : 'second point';
      // ROTATE and SCALE take a typed angle or factor as well as a picked point.
      const r = yield {
        type: name === 'ROTATE' ? 'angle' : name === 'SCALE' ? 'distance' : 'point',
        message: `** ${name}${copy ? ' (multiple)' : ''} ** Specify ${verb} or [Base point/Copy/Undo/eXit]`, base,
        keywords: ['Base point', 'Copy', 'Undo', 'eXit'], allowNone: true,
      };
      if (r.kind === 'none') {
        if (copy) break;
        mode = (mode + 1) % GRIP_MODES.length;
        continue;
      }
      if (r.kind === 'keyword') {
        if (r.value === 'eXit') break;
        if (r.value === 'Copy') { copy = true; continue; }
        if (r.value === 'Undo') { const k = marks.pop(); if (k !== undefined) doc.undo.revertTo(k); continue; }
        const b = yield { type: 'point', message: 'Specify base point' };
        if (b.kind === 'point') base = b.point;
        continue;
      }
      let to: Vec2 | null = null, factor: number | undefined;
      if (r.kind === 'point') to = r.point;
      else if (r.kind === 'number') { factor = r.value; to = base; }
      else break;
      marks.push(doc.undo.openOpCount);
      doc.batch(() => {
        if (name === 'STRETCH') {
          for (const h of hs) {
            const e = doc.get(h);
            if (e && isDimension(e)) {
              const m = stretchDim(e, grip, to!);
              if (m) {
                if (m.assoc) {
                  // A stretched defining point attaches to whatever it was dropped on.
                  for (const k of ['p1', 'p2'] as const) if (m[k] && !m.assoc[k] && m[k] !== e.dim[k]) { const ref = findRef(doc, m[k]!); if (ref) m.assoc[k] = ref; }
                  if (!Object.keys(m.assoc).length) delete m.assoc;
                }
                rebuildDimension(doc, e, m);
              }
            }
          }
        }
        for (const x of gripResult(doc, hs, name, grip, base, to!, factor)) {
          if (copy) { const { handle: _h, ...geom } = x; doc.addEntity(geom as never, x); } else doc.modifyEntity(x.handle, () => x);
        }
      });
      if (!copy) break;
    }
    ctx.setPickfirst?.(hs.filter((h) => doc.entities.has(h)));
  },
};

export const GRIP_COMMANDS: CommandDefinition[] = [GRIPEDIT];
