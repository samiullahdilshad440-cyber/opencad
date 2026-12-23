import { CadDocument } from '../document/CadDocument';
import type { CadEntity, Handle } from '../entities/types';
import { dist, len, sub, type Vec2 } from '../math/vec';
import { fmtLen } from './annotate';
import { selectObjects } from './builtins';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Parametric constraints (a practical subset of AutoCAD's): geometric
 * constraints (horizontal, vertical, parallel, perpendicular, coincident,
 * concentric, equal, fix) and dimensional constraints (aligned length,
 * radius, diameter). They are stored in the drawing (`_CONSTRAINTS`) and
 * re-applied after every edit to a constrained object, so moving one end of
 * a horizontal line keeps it horizontal and a coincident corner stays joined.
 *
 * The solver is a simple relaxation: each constraint moves the object that
 * was not just edited (and is not fixed) until everything agrees, or gives up
 * after a few passes. It does not solve simultaneous systems like a full
 * parametric engine, but covers the everyday drafting cases.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;

/** A point or segment on an object: start/end/mid/center, `v3` = polyline vertex 3, `s3` = polyline segment 3. */
export interface ConRef { h: Handle; part?: string }

export type GeomKind = 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'coincident' | 'concentric' | 'equal' | 'fix';
export type DimKind = 'aligned' | 'radius' | 'diameter';

export interface Constraint {
  id: number;
  kind: GeomKind | DimKind;
  a: ConRef;
  b?: ConRef;
  /** Dimensional constraints: the value (length, radius or diameter). */
  value?: number;
  /** Dimensional constraints: parameter name (d1, rad1, dia1). */
  name?: string;
  /** Fix: where the point is held. */
  at?: Vec2;
}

export const constraintList = (doc: CadDocument): Constraint[] =>
  Array.isArray(doc.sysvars._CONSTRAINTS) ? (doc.sysvars._CONSTRAINTS as Constraint[]) : [];
const saveList = (doc: CadDocument, list: Constraint[]) => doc.setSysVar('_CONSTRAINTS', list);

// ─── Geometry access ─────────────────────────────────────────────────────────

const close = (a: Vec2, b: Vec2, tol = 1e-7) => dist(a, b) <= tol * Math.max(1, len(a), len(b));
const arcEnd = (c: Vec2, r: number, a: number): Vec2 => ({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });

export const refPointOf = (e: CadEntity, part = ''): Vec2 | null => {
  switch (e.type) {
    case 'LINE': return part === 'end' ? e.end : part === 'mid' ? { x: (e.start.x + e.end.x) / 2, y: (e.start.y + e.end.y) / 2 } : e.start;
    case 'CIRCLE': return e.center;
    case 'ARC': return part === 'start' ? arcEnd(e.center, e.radius, e.startAngle) : part === 'end' ? arcEnd(e.center, e.radius, e.endAngle) : e.center;
    case 'POINT': return e.position;
    case 'ELLIPSE': return e.center;
    case 'LWPOLYLINE': { const i = Number(part.slice(1)) || 0; return e.vertices[i] ? { x: e.vertices[i]!.x, y: e.vertices[i]!.y } : null; }
    default: return null;
  }
};

const withPoint = (e: CadEntity, part: string, p: Vec2): CadEntity => {
  switch (e.type) {
    case 'LINE':
      if (part === 'end') return { ...e, end: p };
      if (part === 'mid') { const m = refPointOf(e, 'mid')!, d = sub(p, m); return { ...e, start: { x: e.start.x + d.x, y: e.start.y + d.y }, end: { x: e.end.x + d.x, y: e.end.y + d.y } }; }
      return { ...e, start: p };
    case 'CIRCLE': return { ...e, center: p };
    case 'ELLIPSE': return { ...e, center: p };
    case 'POINT': return { ...e, position: p };
    case 'ARC': {
      if (part !== 'start' && part !== 'end') return { ...e, center: p };
      const a = Math.atan2(p.y - e.center.y, p.x - e.center.x), r = dist(p, e.center);
      return part === 'start' ? { ...e, startAngle: a, radius: r } : { ...e, endAngle: a, radius: r };
    }
    case 'LWPOLYLINE': {
      const i = Number(part.slice(1)) || 0;
      return { ...e, vertices: e.vertices.map((v, k) => (k === i ? { ...v, x: p.x, y: p.y } : v)) };
    }
    default: return e;
  }
};

/** A straight segment: a LINE, or polyline segment `s<i>`. */
const lineOf = (e: CadEntity, part = ''): [Vec2, Vec2] | null => {
  if (e.type === 'LINE') return [e.start, e.end];
  if (e.type === 'LWPOLYLINE') {
    const i = Number(part.slice(1)) || 0, n = e.vertices.length;
    const a = e.vertices[i], b = e.vertices[(i + 1) % n];
    if (!a || !b || (i === n - 1 && !e.closed) || a.bulge) return null;
    return [a, b];
  }
  return null;
};

const withLine = (e: CadEntity, part: string, p: Vec2, q: Vec2): CadEntity => {
  if (e.type === 'LINE') return { ...e, start: p, end: q };
  if (e.type === 'LWPOLYLINE') {
    const i = Number(part.slice(1)) || 0, n = e.vertices.length;
    return { ...e, vertices: e.vertices.map((v, k) => (k === i ? { ...v, x: p.x, y: p.y } : k === (i + 1) % n ? { ...v, x: q.x, y: q.y } : v)) };
  }
  return e;
};

const radiusOf = (e: CadEntity): number | null => (e.type === 'CIRCLE' || e.type === 'ARC' ? e.radius : null);

/** Nearest constrainable point of an object to a pick. */
export const nearestPart = (e: CadEntity, at: Vec2): string | null => {
  const parts = e.type === 'LINE' ? ['start', 'end', 'mid'] : e.type === 'ARC' ? ['start', 'end', 'center'] : e.type === 'CIRCLE' || e.type === 'ELLIPSE' ? ['center'] : e.type === 'POINT' ? [''] : e.type === 'LWPOLYLINE' ? e.vertices.map((_, i) => `v${i}`) : [];
  let best: string | null = null, bd = Infinity;
  for (const p of parts) { const q = refPointOf(e, p); if (q && dist(q, at) < bd) { bd = dist(q, at); best = p; } }
  return best;
};

/** Nearest straight segment of an object to a pick ('' for a line). */
export const nearestSegment = (e: CadEntity, at: Vec2): string | null => {
  if (e.type === 'LINE') return '';
  if (e.type !== 'LWPOLYLINE') return null;
  let best: string | null = null, bd = Infinity;
  const n = e.closed ? e.vertices.length : e.vertices.length - 1;
  for (let i = 0; i < n; i++) {
    const s = lineOf(e, `s${i}`);
    if (!s) continue;
    const [a, b] = s, d = sub(b, a), L2 = d.x * d.x + d.y * d.y || 1;
    const t = Math.max(0, Math.min(1, ((at.x - a.x) * d.x + (at.y - a.y) * d.y) / L2));
    const dd = dist(at, { x: a.x + d.x * t, y: a.y + d.y * t });
    if (dd < bd) { bd = dd; best = `s${i}`; }
  }
  return best;
};

// ─── Solver ──────────────────────────────────────────────────────────────────

const rotateTo = (p: Vec2, q: Vec2, angle: number, pivot: 'start' | 'mid'): [Vec2, Vec2] => {
  const L = dist(p, q), c = Math.cos(angle), s = Math.sin(angle);
  if (pivot === 'start') return [p, { x: p.x + c * L, y: p.y + s * L }];
  const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  return [{ x: m.x - (c * L) / 2, y: m.y - (s * L) / 2 }, { x: m.x + (c * L) / 2, y: m.y + (s * L) / 2 }];
};

/** The direction nearest the line's current one among `angle` and `angle + π`. */
const nearestDir = (p: Vec2, q: Vec2, angle: number) => {
  const cur = Math.atan2(q.y - p.y, q.x - p.x);
  return Math.cos(cur - angle) >= 0 ? angle : angle + Math.PI;
};

type Ctx = { doc: CadDocument; dirty: Set<Handle>; fixed: (r: ConRef) => boolean };

/** Apply one constraint; returns true if something moved. */
const enforce = (c: Constraint, x: Ctx): boolean => {
  const { doc } = x;
  const A = doc.entities.get(c.a.h), B = c.b ? doc.entities.get(c.b.h) : undefined;
  if (!A || (c.b && !B)) return false;
  const put = (h: Handle, e: CadEntity) => { doc.modifyEntity(h, () => e); x.dirty.add(h); return true; };
  // Which side gives way: the one not just edited and not fixed (b by default).
  const pickMover = (): 'a' | 'b' | null => {
    const fa = x.fixed(c.a), fb = !!c.b && x.fixed(c.b);
    if (fa && fb) return null;
    if (fb) return 'a';
    if (fa) return 'b';
    const da = x.dirty.has(c.a.h), db = x.dirty.has(c.b!.h);
    return da && !db ? 'b' : !da && db ? 'a' : 'b';
  };
  switch (c.kind) {
    case 'fix': {
      const p = refPointOf(A, c.a.part), at = c.at;
      if (!p || !at || close(p, at)) return false;
      return put(A.handle, withPoint(A, c.a.part ?? '', at));
    }
    case 'horizontal': case 'vertical': {
      const s = lineOf(A, c.a.part);
      if (!s) return false;
      const [p, q] = s, want = c.kind === 'horizontal' ? 0 : Math.PI / 2;
      const ang = nearestDir(p, q, want);
      if (Math.abs(Math.sin(Math.atan2(q.y - p.y, q.x - p.x) - ang)) < 1e-12) return false;
      // Keep a fixed end (or the start) where it is.
      const endFixed = x.fixed({ h: A.handle, part: A.type === 'LINE' ? 'end' : `v${(Number((c.a.part ?? 's0').slice(1)) || 0) + 1}` });
      if (endFixed) { const [q2, p2] = rotateTo(q, p, ang + Math.PI, 'start'); return put(A.handle, withLine(A, c.a.part ?? '', p2, q2)); }
      const [p2, q2] = rotateTo(p, q, ang, 'start');
      return put(A.handle, withLine(A, c.a.part ?? '', p2, q2));
    }
    case 'parallel': case 'perpendicular': {
      const sa = lineOf(A, c.a.part), sb = lineOf(B!, c.b!.part);
      if (!sa || !sb) return false;
      const m = pickMover();
      if (!m) return false;
      const [src, dst, E, part] = m === 'b' ? [sa, sb, B!, c.b!.part ?? ''] : [sb, sa, A, c.a.part ?? ''];
      const base = Math.atan2(src[1].y - src[0].y, src[1].x - src[0].x) + (c.kind === 'perpendicular' ? Math.PI / 2 : 0);
      const ang = nearestDir(dst[0], dst[1], base);
      if (Math.abs(Math.sin(Math.atan2(dst[1].y - dst[0].y, dst[1].x - dst[0].x) - ang)) < 1e-12) return false;
      const [p2, q2] = rotateTo(dst[0], dst[1], ang, 'mid');
      return put(E.handle, withLine(E, part, p2, q2));
    }
    case 'coincident': case 'concentric': {
      const pa = refPointOf(A, c.kind === 'concentric' ? 'center' : c.a.part), pb = refPointOf(B!, c.kind === 'concentric' ? 'center' : c.b!.part);
      if (!pa || !pb || close(pa, pb)) return false;
      const m = pickMover();
      if (!m) return false;
      return m === 'b'
        ? put(B!.handle, withPoint(B!, c.kind === 'concentric' ? 'center' : c.b!.part ?? '', pa))
        : put(A.handle, withPoint(A, c.kind === 'concentric' ? 'center' : c.a.part ?? '', pb));
    }
    case 'equal': {
      const m = pickMover();
      if (!m) return false;
      const [S, D, sp, dp] = m === 'b' ? [A, B!, c.a.part, c.b!.part] : [B!, A, c.b!.part, c.a.part];
      const rs = radiusOf(S), rd = radiusOf(D);
      if (rs !== null && rd !== null) return Math.abs(rs - rd) > 1e-9 * Math.max(1, rs) ? put(D.handle, { ...D, radius: rs } as CadEntity) : false;
      const ls = lineOf(S, sp), ld = lineOf(D, dp);
      if (!ls || !ld) return false;
      const L = dist(ls[0], ls[1]), cur = dist(ld[0], ld[1]);
      if (Math.abs(L - cur) <= 1e-9 * Math.max(1, L) || cur < 1e-12) return false;
      const k = L / cur;
      return put(D.handle, withLine(D, dp ?? '', ld[0], { x: ld[0].x + (ld[1].x - ld[0].x) * k, y: ld[0].y + (ld[1].y - ld[0].y) * k }));
    }
    case 'aligned': {
      const s = lineOf(A, c.a.part);
      if (!s || c.value === undefined) return false;
      const cur = dist(s[0], s[1]);
      if (Math.abs(cur - c.value) <= 1e-9 * Math.max(1, c.value) || cur < 1e-12) return false;
      const k = c.value / cur;
      const endFixed = x.fixed({ h: A.handle, part: A.type === 'LINE' ? 'end' : `v${(Number((c.a.part ?? 's0').slice(1)) || 0) + 1}` });
      const [p, q] = endFixed ? [s[1], s[0]] : [s[0], s[1]];
      const q2 = { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
      return put(A.handle, endFixed ? withLine(A, c.a.part ?? '', q2, p) : withLine(A, c.a.part ?? '', p, q2));
    }
    case 'radius': case 'diameter': {
      const r = radiusOf(A);
      if (r === null || c.value === undefined) return false;
      const want = c.kind === 'diameter' ? c.value / 2 : c.value;
      return Math.abs(r - want) > 1e-9 * Math.max(1, want) ? put(A.handle, { ...A, radius: want } as CadEntity) : false;
    }
  }
  return false;
};

/** Re-apply constraints touching `seed` (all of them when omitted). */
export const solveConstraints = (doc: CadDocument, seed?: ReadonlySet<Handle>): void => {
  let list = constraintList(doc);
  if (!list.length) return;
  // Constraints on erased objects go with them.
  const live = list.filter((c) => doc.entities.has(c.a.h) && (!c.b || doc.entities.has(c.b.h)));
  if (live.length !== list.length) { saveList(doc, live); list = live; }
  const fixes = list.filter((c) => c.kind === 'fix');
  const fixed = (r: ConRef) => fixes.some((f) => f.a.h === r.h && (f.a.part ?? '') === (r.part ?? ''));
  const dirty = new Set<Handle>(seed ?? list.flatMap((c) => [c.a.h, ...(c.b ? [c.b.h] : [])]));
  const x: Ctx = { doc, dirty, fixed };
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (const c of list) {
      if (!dirty.has(c.a.h) && !(c.b && dirty.has(c.b.h))) continue;
      try { moved = enforce(c, x) || moved; } catch { /* locked layer: leave it */ }
    }
    if (!moved) return;
  }
};

CadDocument.commitHooks.unshift((doc, touched) => {
  if (constraintList(doc).length) solveConstraints(doc, touched);
});

// ─── Commands ────────────────────────────────────────────────────────────────

const addConstraint = (ctx: CommandContext, c: Omit<Constraint, 'id'>): Constraint => {
  const list = constraintList(ctx.doc);
  const id = list.reduce((m, k) => Math.max(m, k.id), 0) + 1;
  const full = { ...c, id } as Constraint;
  saveList(ctx.doc, [...list, full]);
  solveConstraints(ctx.doc, new Set([c.a.h]));
  return full;
};

function* pickLine(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle), part = nearestSegment(e, r.point);
    if (part === null || !lineOf(e, part)) { ctx.print('Select a line or a straight polyline segment.'); continue; }
    return part ? { h: e.handle, part } : { h: e.handle };
  }
}

function* pickPoint(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle), part = nearestPart(e, r.point);
    if (part === null) { ctx.print('That object has no constraint points.'); continue; }
    return part ? { h: e.handle, part } : { h: e.handle };
  }
}

function* pickRound(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle);
    if (radiusOf(e) === null) { ctx.print('Select a circle or an arc.'); continue; }
    return { h: e.handle };
  }
}

const label = (k: string) => k[0]!.toUpperCase() + k.slice(1);

const geom = (kind: GeomKind): CommandDefinition => ({
  name: `GC${kind.toUpperCase()}`,
  *run(ctx) {
    let a: ConRef | null, b: ConRef | null = null;
    if (kind === 'horizontal' || kind === 'vertical') {
      a = yield* pickLine(ctx, 'Select a line or polyline segment');
    } else if (kind === 'parallel' || kind === 'perpendicular') {
      a = yield* pickLine(ctx, 'Select first object');
      if (!a) return;
      b = yield* pickLine(ctx, 'Select second object');
    } else if (kind === 'coincident') {
      a = yield* pickPoint(ctx, 'Select first point');
      if (!a) return;
      b = yield* pickPoint(ctx, 'Select second point');
    } else if (kind === 'concentric') {
      a = yield* pickRound(ctx, 'Select first circle or arc');
      if (!a) return;
      b = yield* pickRound(ctx, 'Select second circle or arc');
    } else if (kind === 'equal') {
      const r = yield { type: 'entity', message: 'Select first object (lines or circles/arcs)' };
      if (r.kind !== 'entity') return;
      const e = ctx.doc.require(r.handle);
      const round = radiusOf(e) !== null;
      a = round ? { h: e.handle } : (() => { const p = nearestSegment(e, r.point); return p === null ? null : p ? { h: e.handle, part: p } : { h: e.handle }; })();
      if (!a) { ctx.print('Select a line, polyline segment, circle or arc.'); return; }
      b = round ? yield* pickRound(ctx, 'Select second circle or arc') : yield* pickLine(ctx, 'Select second line');
    } else {
      a = yield* pickPoint(ctx, 'Select point to fix');
      if (!a) return;
      const e = ctx.doc.require(a.h);
      addConstraint(ctx, { kind, a, at: refPointOf(e, a.part)! });
      ctx.print('Fix constraint applied.');
      return;
    }
    if (!a || (kind !== 'horizontal' && kind !== 'vertical' && !b)) return;
    if (b && b.h === a.h && (b.part ?? '') === (a.part ?? '')) { ctx.print('Select two different objects.'); return; }
    addConstraint(ctx, { kind, a, ...(b && { b }) });
    ctx.print(`${label(kind)} constraint applied.`);
  },
});

const GEOM_KINDS: GeomKind[] = ['horizontal', 'vertical', 'parallel', 'perpendicular', 'coincident', 'concentric', 'equal', 'fix'];
const GEOM_CMDS = GEOM_KINDS.map(geom);

const GEOMCONSTRAINT: CommandDefinition = {
  name: 'GEOMCONSTRAINT',
  *run(ctx, opts) {
    const k = yield { type: 'keyword', message: 'Enter constraint type', keywords: ['Horizontal', 'Vertical', 'Perpendicular', 'PArallel', 'Coincident', 'CONcentric', 'Equal', 'Fix'], defaultValue: 'Horizontal' };
    if (k.kind !== 'keyword') return;
    yield* GEOM_CMDS.find((c) => c.name === `GC${k.value.toUpperCase()}`)!.run(ctx, opts);
  },
};

const nextName = (doc: CadDocument, prefix: string) => {
  const used = new Set(constraintList(doc).map((c) => c.name));
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
};

const dimc = (kind: DimKind): CommandDefinition => ({
  name: `DC${kind.toUpperCase()}`,
  *run(ctx) {
    const a = kind === 'aligned' ? yield* pickLine(ctx, 'Select a line or polyline segment') : yield* pickRound(ctx, 'Select arc or circle');
    if (!a) return;
    const e = ctx.doc.require(a.h);
    const cur = kind === 'aligned' ? (() => { const s = lineOf(e, a.part)!; return dist(s[0], s[1]); })() : radiusOf(e)! * (kind === 'diameter' ? 2 : 1);
    const existing = constraintList(ctx.doc).find((c) => c.kind === kind && c.a.h === a.h && (c.a.part ?? '') === (a.part ?? ''));
    const name = existing?.name ?? nextName(ctx.doc, kind === 'aligned' ? 'd' : kind === 'radius' ? 'rad' : 'dia');
    const v = yield { type: 'distance', message: `${name} =`, defaultValue: existing?.value ?? cur };
    if (v.kind !== 'number' || !(v.value > 0)) return;
    if (existing) {
      saveList(ctx.doc, constraintList(ctx.doc).map((c) => (c.id === existing.id ? { ...c, value: v.value } : c)));
      solveConstraints(ctx.doc, new Set([a.h]));
    } else addConstraint(ctx, { kind, a, value: v.value, name });
    ctx.print(`${name} = ${fmtLen(ctx, v.value)}`);
  },
});

const DIM_CMDS = (['aligned', 'radius', 'diameter'] as DimKind[]).map(dimc);

const DIMCONSTRAINT: CommandDefinition = {
  name: 'DIMCONSTRAINT',
  *run(ctx, opts) {
    const k = yield { type: 'keyword', message: 'Enter constraint type', keywords: ['Aligned', 'Radius', 'Diameter'], defaultValue: 'Aligned' };
    if (k.kind !== 'keyword') return;
    yield* DIM_CMDS.find((c) => c.name === `DC${k.value.toUpperCase()}`)!.run(ctx, opts);
  },
};

const describe = (doc: CadDocument, c: Constraint) => {
  const tag = (r: ConRef) => `${doc.entities.get(r.h)?.type ?? '?'} ${r.h}${r.part ? ` (${r.part})` : ''}`;
  if (c.name) return `${c.name} = ${c.value}  ${label(c.kind)} on ${tag(c.a)}`;
  return `${label(c.kind)}: ${tag(c.a)}${c.b ? ` + ${tag(c.b)}` : ''}`;
};

/** CONSTRAINTBAR: list the constraints on the selected objects. */
const CONSTRAINTBAR: CommandDefinition = {
  name: 'CONSTRAINTBAR', noUndo: true,
  *run(ctx) {
    const hs = new Set(yield* selectObjects(ctx));
    if (!hs.size) return;
    const mine = constraintList(ctx.doc).filter((c) => hs.has(c.a.h) || (c.b && hs.has(c.b.h)));
    ctx.print(mine.length ? mine.map((c) => `  ${describe(ctx.doc, c)}`).join('\n') : 'No constraints on the selected objects.');
  },
};

/** DELCONSTRAINT: remove every constraint on the selected objects. */
const DELCONSTRAINT: CommandDefinition = {
  name: 'DELCONSTRAINT',
  *run(ctx) {
    const hs = new Set(yield* selectObjects(ctx));
    if (!hs.size) return;
    const list = constraintList(ctx.doc);
    const keep = list.filter((c) => !hs.has(c.a.h) && !(c.b && hs.has(c.b.h)));
    saveList(ctx.doc, keep);
    ctx.print(`${list.length - keep.length} constraint(s) removed.`);
  },
};

/** PARAMETERS at the command line: List the dimensional constraints, or Edit one by name. */
const PARAMETERS: CommandDefinition = {
  name: 'PARAMETERS',
  *run(ctx) {
    const dims = () => constraintList(ctx.doc).filter((c) => c.name);
    const k = yield { type: 'keyword', message: 'Enter an option', keywords: ['List', 'Edit'], defaultValue: 'List' };
    if (k.kind !== 'keyword') return;
    if (k.value === 'List') { ctx.print(dims().length ? dims().map((c) => `  ${describe(ctx.doc, c)}`).join('\n') : 'No dimensional constraints.'); return; }
    const n = yield { type: 'string', message: 'Enter parameter name' };
    if (n.kind !== 'string') return;
    const c = dims().find((d) => d.name!.toLowerCase() === n.value.trim().toLowerCase());
    if (!c) { ctx.print(`No parameter "${n.value.trim()}".`); return; }
    const v = yield { type: 'distance', message: `${c.name} =`, defaultValue: c.value! };
    if (v.kind !== 'number' || !(v.value > 0)) return;
    saveList(ctx.doc, constraintList(ctx.doc).map((x) => (x.id === c.id ? { ...x, value: v.value } : x)));
    solveConstraints(ctx.doc, new Set([c.a.h]));
    ctx.print(`${c.name} = ${fmtLen(ctx, v.value)}`);
  },
};

export const CONSTRAINT_COMMANDS: CommandDefinition[] = [
  ...GEOM_CMDS, GEOMCONSTRAINT, ...DIM_CMDS, DIMCONSTRAINT, CONSTRAINTBAR, DELCONSTRAINT, PARAMETERS,
];
