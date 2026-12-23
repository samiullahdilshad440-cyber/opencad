import { entityBBox, insertAffine, transformEntity } from '../entities/geometry';
import type { CadEntity, EntityGeometry, EntityProps, Handle, PolylineVertex } from '../entities/types';
import { compose, rotation, translation, type Affine2 } from '../math/affine';
import { normAngle, rad2deg, TAU } from '../math/angle';
import { bboxFromPoints, containsBBox, type BBox } from '../math/bbox';
import { arcFrom3Points } from '../math/primitives';
import { add, angleOf, cross, dist, dot, equals, len, mid, perp, polar, scale, sub, type Vec2 } from '../math/vec';
import {
  chainPaths, entityPath, mergeSegs, pathAt, pathLength, pathProject, pathReverse, pathSlice, pathToGeometry,
  segEnd, segGeometry, segLength, segStart, type Path, type Seg,
} from '../modify/path';
import { basePointAndDisplacement, copyAll, getDistance, isPoint, selectObjects } from './builtins';
import { formatNumber } from './coords';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

// ─── Shared helpers ────────────────────────────────────────────────────────

/** An entity's style (layer, colour, linetype…) without its geometry. */
export const styleOf = (e: CadEntity): EntityProps => ({
  layer: e.layer, color: e.color, linetype: e.linetype, lineweight: e.lineweight, transparency: e.transparency, space: e.space,
});

/** Swap an entity's geometry (its type may change) while keeping its handle and style. */
const replaceGeometry = (ctx: CommandContext, e: CadEntity, g: EntityGeometry) =>
  ctx.doc.modifyEntity(e.handle, (x) => ({ ...styleOf(x), ...g, handle: x.handle }) as CadEntity);

const fmt = (ctx: CommandContext, n: number) => formatNumber(n, ctx.doc.sysvars.LUPREC);
const widthOf = (e: CadEntity) => (e.type === 'LWPOLYLINE' ? e.constantWidth : 0);

/** Prompt for an integer in a range; null on Enter/Esc. */
function* getInt(message: string, def: number, min: number, max: number): Generator<PromptRequest, number | null, PromptResult> {
  for (;;) {
    const r = yield { type: 'integer', message, defaultValue: def };
    if (r.kind !== 'number') return null;
    if (r.value >= min && r.value <= max) return r.value;
    // Re-prompt like AutoCAD does on an out-of-range value.
  }
}

function* yesNo(message: string, def: 'Yes' | 'No'): Generator<PromptRequest, boolean | null, PromptResult> {
  const r = yield { type: 'keyword', message, keywords: ['Yes', 'No'], defaultValue: def };
  if (r.kind !== 'keyword') return null;
  return r.value === 'Yes';
}

/** Centripetal Catmull-Rom through points, sampled into polyline vertices. */
export const smoothThrough = (pts: Vec2[], closed: boolean, perSpan = 12): Vec2[] => {
  if (pts.length < 3) return pts.slice();
  const n = pts.length;
  const at = (i: number) => (closed ? pts[((i % n) + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const out: Vec2[] = [];
  const spans = closed ? n : n - 1;
  for (let i = 0; i < spans; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const k = (a: Vec2, b: Vec2) => Math.max(Math.sqrt(dist(a, b)), 1e-9);
    const t0 = 0, t1 = t0 + k(p0, p1), t2 = t1 + k(p1, p2), t3 = t2 + k(p2, p3);
    for (let j = 0; j < perSpan; j++) {
      const t = t1 + ((t2 - t1) * j) / perSpan;
      const l = (a: Vec2, b: Vec2, ta: number, tb: number) => (tb - ta < 1e-12 ? a : add(scale(a, (tb - t) / (tb - ta)), scale(b, (t - ta) / (tb - ta))));
      const a1 = l(p0, p1, t0, t1), a2 = l(p1, p2, t1, t2), a3 = l(p2, p3, t2, t3);
      const b1 = l(a1, a2, t0, t2), b2 = l(a2, a3, t1, t3);
      out.push(l(b1, b2, t1, t2));
    }
  }
  if (!closed) out.push(pts[n - 1]!);
  return out;
};

/** Uniform cubic B-spline with the points as its control frame (PEDIT Spline). */
export const bsplineFrame = (pts: Vec2[], closed: boolean, perSpan = 12): Vec2[] => {
  if (pts.length < 3) return pts.slice();
  const n = pts.length;
  // Open splines clamp to the end points by repeating them.
  const c = closed ? pts : [pts[0]!, pts[0]!, ...pts, pts[n - 1]!, pts[n - 1]!];
  const m = c.length;
  const at = (i: number) => c[((i % m) + m) % m]!;
  const out: Vec2[] = [];
  const spans = closed ? m : m - 3;
  for (let i = 0; i < spans; i++) {
    const p0 = at(i), p1 = at(i + 1), p2 = at(i + 2), p3 = at(i + 3);
    for (let j = 0; j < perSpan; j++) {
      const t = j / perSpan, t2 = t * t, t3 = t2 * t;
      const b0 = (1 - t) ** 3 / 6, b1 = (3 * t3 - 6 * t2 + 4) / 6, b2 = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6, b3 = t3 / 6;
      out.push({ x: p0.x * b0 + p1.x * b1 + p2.x * b2 + p3.x * b3, y: p0.y * b0 + p1.y * b1 + p2.y * b2 + p3.y * b3 });
    }
  }
  if (!closed) out.push(pts[n - 1]!);
  return out;
};

const toVerts = (pts: Vec2[]): PolylineVertex[] => pts.map((p) => ({ x: p.x, y: p.y, bulge: 0 }));

/** Bounding box of a selection. */
const selectionBBox = (ctx: CommandContext, hs: Handle[]): BBox => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const h of hs) {
    const e = entityBBox(ctx.doc.require(h));
    b.minX = Math.min(b.minX, e.minX); b.minY = Math.min(b.minY, e.minY);
    b.maxX = Math.max(b.maxX, e.maxX); b.maxY = Math.max(b.maxY, e.maxY);
  }
  return b;
};

// ─── Draw ──────────────────────────────────────────────────────────────────

const ELLIPSE: CommandDefinition = {
  name: 'ELLIPSE',
  *run(ctx) {
    let arc = false;
    let r0 = yield { type: 'point', message: 'Specify axis endpoint of ellipse', keywords: ['Arc', 'Center'] };
    if (r0.kind === 'keyword' && r0.value === 'Arc') {
      arc = true;
      r0 = yield { type: 'point', message: 'Specify axis endpoint of elliptical arc', keywords: ['Center'] };
    }
    let center: Vec2, axis: Vec2;
    if (r0.kind === 'keyword' && r0.value === 'Center') {
      const c = yield { type: 'point', message: 'Specify center of ellipse' };
      if (!isPoint(c)) return;
      const a = yield { type: 'point', message: 'Specify endpoint of axis', base: c.point };
      if (!isPoint(a)) return;
      center = c.point; axis = sub(a.point, c.point);
    } else if (isPoint(r0)) {
      const b = yield { type: 'point', message: 'Specify other endpoint of axis', base: r0.point };
      if (!isPoint(b)) return;
      center = mid(r0.point, b.point); axis = sub(b.point, center);
    } else return;
    const axisLen = len(axis);
    if (axisLen < 1e-12) throw new Error('Invalid axis (zero length).');
    const d = yield { type: 'distance', message: 'Specify distance to other axis', keywords: ['Rotation'], base: center };
    let other: number;
    if (d.kind === 'keyword') {
      const a = yield { type: 'angle', message: 'Specify rotation around major axis', defaultValue: 0 };
      if (a.kind !== 'number') return;
      if (Math.abs(Math.cos(a.value)) < Math.cos(89.4 * Math.PI / 180)) throw new Error('Invalid rotation (must be between 0 and 89.4 degrees).');
      other = axisLen * Math.abs(Math.cos(a.value));
    } else if (d.kind === 'number') other = d.value;
    else return;
    if (!(other > 1e-12)) throw new Error('Value must be positive and nonzero.');
    // The longer axis is always the major one (ratio ≤ 1).
    let majorAxis = axis, ratio = other / axisLen;
    if (ratio > 1) { majorAxis = scale(perp(axis), other / axisLen); ratio = axisLen / other; }
    let startParam = 0, endParam = TAU;
    if (arc) {
      const majAng = angleOf({ x: 0, y: 0 }, majorAxis);
      /** Typed angles are relative to the major axis; picked points are measured from the center. */
      const toParam = (r: PromptResult): number | null => {
        let a: number;
        if (r.kind === 'number') a = r.value;
        else if (r.kind === 'point') a = angleOf(center, r.point) - majAng;
        else return null;
        return Math.atan2(Math.sin(a) / ratio, Math.cos(a));
      };
      const s = yield { type: 'angle', message: 'Specify start angle', keywords: ['Parameter'] };
      let p0: number | null;
      if (s.kind === 'keyword') {
        const pp = yield { type: 'angle', message: 'Specify start parameter' };
        p0 = pp.kind === 'number' ? pp.value : null;
      } else p0 = toParam(s);
      if (p0 === null) return;
      const e = yield { type: 'angle', message: 'Specify end angle', keywords: ['Included angle'] };
      let p1: number | null;
      if (e.kind === 'keyword') {
        const inc = yield { type: 'angle', message: 'Specify included angle for arc', defaultValue: 180 };
        if (inc.kind !== 'number') return;
        // Included angle is measured in real angles, then converted.
        const a0 = Math.atan2(Math.sin(p0) * ratio, Math.cos(p0));
        p1 = Math.atan2(Math.sin(a0 + inc.value) / ratio, Math.cos(a0 + inc.value));
      } else p1 = toParam(e);
      if (p1 === null) return;
      startParam = normAngle(p0); endParam = normAngle(p1);
      if (Math.abs(endParam - startParam) < 1e-9) endParam = startParam + TAU;
    }
    ctx.doc.addEntity({ type: 'ELLIPSE', center, majorAxis, ratio, startParam, endParam });
  },
};

const DONUT: CommandDefinition = {
  name: 'DONUT',
  *run(ctx) {
    const inner = yield* getDistance('Specify inside diameter of donut', undefined, (ctx.doc.sysvars.DONUTID as number | undefined) ?? 0.5);
    if (inner === null) return;
    const outer = yield* getDistance('Specify outside diameter of donut', undefined, (ctx.doc.sysvars.DONUTOD as number | undefined) ?? 1);
    if (outer === null) return;
    if (!(outer > 0) || inner < 0 || inner >= outer) throw new Error('Outside diameter must be larger than the inside diameter.');
    ctx.doc.sysvars.DONUTID = inner; ctx.doc.sysvars.DONUTOD = outer;
    const width = (outer - inner) / 2, r = (outer + inner) / 4;
    for (;;) {
      const c = yield { type: 'point', message: 'Specify center of donut', defaultValue: 'exit', allowNone: true };
      if (!isPoint(c)) return;
      ctx.doc.addEntity({
        type: 'LWPOLYLINE', closed: true, constantWidth: width,
        vertices: [{ x: c.point.x - r, y: c.point.y, bulge: 1 }, { x: c.point.x + r, y: c.point.y, bulge: 1 }],
      });
    }
  },
};

const SPLINE: CommandDefinition = {
  name: 'SPLINE',
  *run(ctx) {
    ctx.print('Current settings: Method=Fit   Knots=Chord');
    const r0 = yield { type: 'point', message: 'Specify first point' };
    if (!isPoint(r0)) return;
    const pts: Vec2[] = [r0.point];
    let closed = false;
    for (;;) {
      const kws = pts.length >= 3 ? ['Close', 'Undo'] : ['Undo'];
      const r = yield { type: 'point', message: pts.length < 2 ? 'Enter next point' : 'Enter next point', keywords: kws, base: pts.at(-1)!, allowNone: true };
      if (r.kind === 'none') break;
      if (r.kind === 'keyword' && r.value === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
      if (r.kind === 'keyword' && r.value === 'Close') { closed = true; break; }
      if (!isPoint(r) || equals(r.point, pts.at(-1)!)) continue;
      pts.push(r.point);
    }
    if (pts.length < 2) return;
    // Stored as a finely sampled polyline through the fit points.
    ctx.doc.addEntity({ type: 'LWPOLYLINE', vertices: toVerts(smoothThrough(pts, closed)), closed, constantWidth: 0 });
  },
};

const POLY3D: CommandDefinition = {
  name: '3DPOLY',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify start point of polyline' };
    if (!isPoint(r0)) return;
    const pts: Vec2[] = [r0.point];
    let closed = false;
    for (;;) {
      const r = yield { type: 'point', message: 'Specify endpoint of line', keywords: pts.length >= 3 ? ['Close', 'Undo'] : ['Undo'], base: pts.at(-1)!, allowNone: true };
      if (r.kind === 'none') break;
      if (r.kind === 'keyword' && r.value === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
      if (r.kind === 'keyword' && r.value === 'Close') { closed = true; break; }
      if (!isPoint(r) || equals(r.point, pts.at(-1)!)) continue;
      pts.push(r.point);
    }
    if (pts.length < 2) return;
    ctx.doc.addEntity({ type: 'LWPOLYLINE', vertices: toVerts(pts), closed, constantWidth: 0 });
    ctx.print('Note: points are drawn on the XY plane (Z = 0).');
  },
};

// ─── Modify ────────────────────────────────────────────────────────────────

const EXPLODE: CommandDefinition = {
  name: 'EXPLODE',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    let done = 0, skipped = 0;
    ctx.doc.batch(() => {
      for (const h of hs) {
        const e = ctx.doc.require(h);
        if (e.type === 'INSERT') {
          // Pieces keep their own properties (layer 0 / ByBlock come back as such), like AutoCAD.
          const m = insertAffine(e);
          ctx.doc.deleteEntity(h);
          for (const c of e.entities) ctx.doc.addEntity({ ...transformEntity(c, m), space: e.space } as never);
          done++;
          continue;
        }
        if (e.type !== 'LWPOLYLINE') { skipped++; continue; }
        const p = entityPath(e);
        if (!p) { skipped++; continue; }
        ctx.doc.deleteEntity(h);
        for (const s of p.segs) ctx.doc.addEntity(segGeometry(s), styleOf(e));
        done++;
      }
    });
    if (skipped) ctx.print(`${skipped} ${skipped === 1 ? 'was' : 'were'} not able to be exploded.`);
    if (done) ctx.print(`${done} object${done === 1 ? '' : 's'} exploded.`);
  },
};

const JOIN: CommandDefinition = {
  name: 'JOIN',
  *run(ctx) {
    const hs = yield* selectObjects(ctx, 'Select source object or multiple objects to join at once');
    const items: { id: Handle; segs: Seg[] }[] = [];
    for (const h of hs) {
      const e = ctx.doc.require(h);
      const p = entityPath(e);
      if (p && !p.closed) items.push({ id: h, segs: p.segs });
    }
    let joined = 0;
    ctx.doc.batch(() => {
      for (const ch of chainPaths(items, 1e-6)) {
        if (ch.ids.length < 2) continue;
        const keep = ctx.doc.require(ch.ids[0]!);
        const segs = mergeSegs(ch.segs);
        const closedArc = segs.length === 1 && segs[0]!.kind === 'arc' && Math.abs(segs[0]!.sweep) >= TAU - 1e-9;
        const anyPoly = ch.ids.some((h) => ctx.doc.require(h).type === 'LWPOLYLINE');
        const g = pathToGeometry(segs, ch.closed || closedArc, { polyline: anyPoly, width: widthOf(keep) });
        if (!g) continue;
        replaceGeometry(ctx, keep, g);
        for (const h of ch.ids.slice(1)) ctx.doc.deleteEntity(h);
        joined += ch.ids.length - 1;
      }
    });
    if (joined) ctx.print(`${joined} object${joined === 1 ? '' : 's'} joined to source.`);
    else ctx.print('0 objects joined. Objects must be lines, arcs or open polylines that touch end to end.');
  },
};

/** Distances along `p` of two picks, BREAK-style. Returns the pieces that remain. */
export const breakPath = (p: Path, d1: number, d2: number): Seg[][] | 'full' => {
  const L = pathLength(p);
  if (!p.closed) {
    const [a, b] = d1 <= d2 ? [d1, d2] : [d2, d1];
    return [pathSlice(p, 0, a), pathSlice(p, b, L)].filter((s) => s.length);
  }
  if (Math.abs(d1 - d2) < 1e-9) return 'full';
  // Closed: remove the part from the first point forward to the second.
  return [d2 > d1 ? [...pathSlice(p, d2, L), ...pathSlice(p, 0, d1)] : pathSlice(p, d2, d1)];
};

const BREAK: CommandDefinition = {
  name: 'BREAK',
  *run(ctx) {
    const s = yield { type: 'entity', message: 'Select object' };
    if (s.kind !== 'entity') return;
    const e = ctx.doc.require(s.handle);
    const path = entityPath(e);
    if (!path) { ctx.print('Cannot break that object.'); return; }
    let p1 = s.point;
    let r = yield { type: 'point', message: 'Specify second break point', keywords: ['First point'] };
    if (r.kind === 'keyword') {
      const f = yield { type: 'point', message: 'Specify first break point' };
      if (!isPoint(f)) return;
      p1 = f.point;
      r = yield { type: 'point', message: 'Specify second break point', base: p1 };
    }
    if (!isPoint(r)) return;
    const d1 = pathProject(path, p1).d, d2 = pathProject(path, r.point).d;
    const pieces = breakPath(path, d1, d2);
    if (pieces === 'full') { ctx.print('Arc cannot be full 360 degrees.'); return; }
    const poly = e.type === 'LWPOLYLINE';
    const geoms = pieces.map((segs) => pathToGeometry(segs, false, { polyline: poly, width: widthOf(e) })).filter((g): g is EntityGeometry => !!g);
    ctx.doc.batch(() => {
      if (!geoms.length) { ctx.doc.deleteEntity(e.handle); return; }
      replaceGeometry(ctx, e, geoms[0]!);
      for (const g of geoms.slice(1)) ctx.doc.addEntity(g, styleOf(e));
    });
  },
};

const BREAKATPOINT: CommandDefinition = {
  name: 'BREAKATPOINT',
  *run(ctx) {
    const s = yield { type: 'entity', message: 'Select object' };
    if (s.kind !== 'entity') return;
    const e = ctx.doc.require(s.handle);
    const path = entityPath(e);
    if (!path) { ctx.print('Cannot break that object.'); return; }
    const r = yield { type: 'point', message: 'Specify break point' };
    if (!isPoint(r)) return;
    const d = pathProject(path, r.point).d;
    const pieces = breakPath(path, d, d);
    if (pieces === 'full') { ctx.print('Arc cannot be full 360 degrees.'); return; }
    const poly = e.type === 'LWPOLYLINE';
    const geoms = pieces.map((segs) => pathToGeometry(segs, false, { polyline: poly, width: widthOf(e) })).filter((g): g is EntityGeometry => !!g);
    ctx.doc.batch(() => {
      if (!geoms.length) return;
      replaceGeometry(ctx, e, geoms[0]!);
      for (const g of geoms.slice(1)) ctx.doc.addEntity(g, styleOf(e));
    });
  },
};

// ─── CHAMFER ───────────────────────────────────────────────────────────────

const unit = (v: Vec2) => { const l = len(v); return l > 0 ? scale(v, 1 / l) : { x: 0, y: 0 }; };

export class ChamferError extends Error {}

/**
 * Chamfer two lines. Each line keeps the side its pick point is on. Returns
 * the trimmed lines and the bevel line (null when both distances are 0).
 */
export const chamferLines = (
  l1: { start: Vec2; end: Vec2 }, p1: Vec2, l2: { start: Vec2; end: Vec2 }, p2: Vec2, d1: number, d2: number,
): { line1: { start: Vec2; end: Vec2 }; line2: { start: Vec2; end: Vec2 }; bevel: { start: Vec2; end: Vec2 } | null } => {
  const v1 = sub(l1.end, l1.start), v2 = sub(l2.end, l2.start);
  const den = cross(v1, v2);
  if (Math.abs(den) < 1e-12 * len(v1) * len(v2)) throw new ChamferError('Lines are parallel.');
  const t = cross(sub(l2.start, l1.start), v2) / den;
  const I = add(l1.start, scale(v1, t));
  const side = (l: { start: Vec2; end: Vec2 }, v: Vec2, pick: Vec2) => {
    const u = unit(v);
    // Which way from I the picked part of the line runs.
    let s = Math.sign(dot(sub(pick, I), u));
    if (s === 0) s = dot(sub(l.end, I), u) >= dot(sub(l.start, I), u) ? 1 : -1;
    const dir = scale(u, s);
    const far = dot(sub(l.end, I), dir) >= dot(sub(l.start, I), dir) ? l.end : l.start;
    return { dir, far, reach: dot(sub(far, I), dir) };
  };
  const s1 = side(l1, v1, p1), s2 = side(l2, v2, p2);
  if (d1 > s1.reach + 1e-9 || d2 > s2.reach + 1e-9) throw new ChamferError('Distance is too large.');
  const T1 = add(I, scale(s1.dir, d1)), T2 = add(I, scale(s2.dir, d2));
  return {
    line1: { start: s1.far, end: T1 },
    line2: { start: s2.far, end: T2 },
    bevel: d1 < 1e-12 && d2 < 1e-12 ? null : { start: T1, end: T2 },
  };
};

/** Second chamfer distance from a length and an angle (CHAMMODE=1). */
const angleMethodD2 = (u1: Vec2, u2: Vec2, d1: number, ang: number) => {
  const phi = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
  const s = Math.sin(Math.PI - phi - ang);
  if (s <= 1e-9) throw new ChamferError('Angle is too large for these lines.');
  return (d1 * Math.sin(ang)) / s;
};

/** Chamfer (or fillet) every straight-straight corner of a polyline. */
export const cornerPolyline = (
  verts: PolylineVertex[], closed: boolean, corner: (prev: Vec2, at: Vec2, next: Vec2) => PolylineVertex[] | null,
): { vertices: PolylineVertex[]; count: number } => {
  const n = verts.length;
  const out: PolylineVertex[] = [];
  let count = 0;
  for (let i = 0; i < n; i++) {
    const v = verts[i]!;
    const hasPrev = closed || i > 0, hasNext = closed || i < n - 1;
    const prev = verts[(i - 1 + n) % n]!;
    if (hasPrev && hasNext && Math.abs(prev.bulge) < 1e-12 && Math.abs(v.bulge) < 1e-12) {
      const res = corner(prev, v, verts[(i + 1) % n]!);
      if (res) { out.push(...res); count++; continue; }
    }
    out.push({ ...v });
  }
  return { vertices: out, count };
};

const CHAMFER: CommandDefinition = {
  name: 'CHAMFER',
  *run(ctx) {
    const sv = ctx.doc.sysvars;
    const get = (k: string, d: number) => (typeof sv[k] === 'number' ? (sv[k] as number) : d);
    let multiple = false;
    const marks: number[] = [];
    for (;;) {
      const before = ctx.doc.undo.openOpCount;
      const angleMode = get('CHAMMODE', 0) === 1;
      const trim = get('TRIMMODE', 1) === 1;
      ctx.print(angleMode
        ? `(${trim ? 'TRIM' : 'NOTRIM'} mode) Current chamfer Length = ${fmt(ctx, get('CHAMFERC', 0))}, Angle = ${formatNumber(rad2deg(get('CHAMANG', 0)), 0)}`
        : `(${trim ? 'TRIM' : 'NOTRIM'} mode) Current chamfer Dist1 = ${fmt(ctx, sv.CHAMFERA)}, Dist2 = ${fmt(ctx, sv.CHAMFERB)}`);
      const a = yield { type: 'entity', message: 'Select first line', keywords: ['Undo', 'Polyline', 'Distance', 'Angle', 'Trim', 'mEthod', 'Multiple'], allowNone: true };
      if (a.kind === 'keyword') {
        switch (a.value) {
          case 'Distance': {
            const d1 = yield* getDistance('Specify first chamfer distance', undefined, sv.CHAMFERA);
            if (d1 === null) return;
            const d2 = yield* getDistance('Specify second chamfer distance', undefined, d1);
            if (d2 === null) return;
            ctx.doc.setSysVar('CHAMFERA', d1); ctx.doc.setSysVar('CHAMFERB', d2); ctx.doc.setSysVar('CHAMMODE', 0);
            continue;
          }
          case 'Angle': {
            const l = yield* getDistance('Specify chamfer length on the first line', undefined, get('CHAMFERC', 0));
            if (l === null) return;
            const an = yield { type: 'angle', message: 'Specify chamfer angle from the first line', defaultValue: rad2deg(get('CHAMANG', 0)) };
            if (an.kind !== 'number') return;
            ctx.doc.setSysVar('CHAMFERC', l); ctx.doc.setSysVar('CHAMANG', an.value); ctx.doc.setSysVar('CHAMMODE', 1);
            continue;
          }
          case 'Trim': {
            const k = yield { type: 'keyword', message: 'Enter Trim mode option', keywords: ['Trim', 'No trim'], defaultValue: trim ? 'Trim' : 'No trim' };
            if (k.kind === 'keyword') ctx.doc.setSysVar('TRIMMODE', k.value === 'Trim' ? 1 : 0);
            continue;
          }
          case 'mEthod': {
            const k = yield { type: 'keyword', message: 'Enter trim method', keywords: ['Distance', 'Angle'], defaultValue: angleMode ? 'Angle' : 'Distance' };
            if (k.kind === 'keyword') ctx.doc.setSysVar('CHAMMODE', k.value === 'Angle' ? 1 : 0);
            continue;
          }
          case 'Multiple': multiple = true; continue;
          case 'Undo': if (marks.length) ctx.doc.undo.revertTo(marks.pop()!); else ctx.print('Nothing to undo.'); continue;
          case 'Polyline': {
            const p = yield { type: 'entity', message: 'Select 2D polyline' };
            if (p.kind !== 'entity') return;
            const pl = ctx.doc.require(p.handle);
            if (pl.type !== 'LWPOLYLINE') { ctx.print('Object selected is not a polyline.'); continue; }
            let tooShort = 0;
            const res = cornerPolyline(pl.vertices, pl.closed, (prev, at, next) => {
              const u1 = unit(sub(prev, at)), u2 = unit(sub(next, at));
              const d1 = angleMode ? get('CHAMFERC', 0) : sv.CHAMFERA;
              let d2: number;
              try { d2 = angleMode ? angleMethodD2(u1, u2, d1, get('CHAMANG', 0)) : sv.CHAMFERB; } catch { tooShort++; return null; }
              if (d1 > dist(prev, at) + 1e-9 || d2 > dist(next, at) + 1e-9) { tooShort++; return null; }
              if (d1 < 1e-12 && d2 < 1e-12) return null;
              return [{ ...add(at, scale(u1, d1)), bulge: 0 }, { ...add(at, scale(u2, d2)), bulge: 0 }];
            });
            ctx.doc.modifyEntity(pl.handle, (e) => ({ ...e, vertices: res.vertices }) as CadEntity);
            marks.push(before);
            ctx.print(`${res.count} line${res.count === 1 ? ' was' : 's were'} chamfered${tooShort ? `, ${tooShort} ${tooShort === 1 ? 'was' : 'were'} too short` : ''}`);
            if (!multiple) return;
            continue;
          }
        }
        continue;
      }
      if (a.kind !== 'entity') return;
      const b = yield { type: 'entity', message: 'Select second line or shift-select to apply corner' };
      if (b.kind !== 'entity') return;
      const e1 = ctx.doc.get(a.handle), e2 = ctx.doc.get(b.handle);
      if (e1?.type !== 'LINE' || e2?.type !== 'LINE' || e1.handle === e2.handle) { ctx.print('Chamfer needs two different lines (use Polyline for polylines).'); if (multiple) continue; return; }
      try {
        const d1 = angleMode ? get('CHAMFERC', 0) : sv.CHAMFERA;
        let d2 = sv.CHAMFERB;
        if (angleMode) {
          // Work out the sides first with zero distances, then the second distance.
          const probe = chamferLines(e1, a.point, e2, b.point, 0, 0);
          const u1 = unit(sub(probe.line1.start, probe.line1.end)), u2 = unit(sub(probe.line2.start, probe.line2.end));
          d2 = angleMethodD2(u1, u2, d1, get('CHAMANG', 0));
        }
        const res = chamferLines(e1, a.point, e2, b.point, d1, d2);
        ctx.doc.batch(() => {
          if (trim) {
            ctx.doc.modifyEntity(e1.handle, (e) => ({ ...e, ...res.line1 }) as CadEntity);
            ctx.doc.modifyEntity(e2.handle, (e) => ({ ...e, ...res.line2 }) as CadEntity);
          }
          if (res.bevel) ctx.doc.addEntity({ type: 'LINE', ...res.bevel }, { layer: e1.layer });
        });
        marks.push(before);
      } catch (err) {
        if (err instanceof ChamferError) { ctx.print(err.message); if (multiple) continue; return; }
        throw err;
      }
      if (!multiple) return;
    }
  },
};

// ─── LENGTHEN ──────────────────────────────────────────────────────────────

/** Change an open path's length at the end nearest `pick` to `newLen`. */
export const lengthenPath = (p: Path, pick: Vec2, newLen: number): Seg[] => {
  const L = pathLength(p);
  if (!(newLen > 1e-9)) throw new Error('Invalid length: the object would disappear.');
  const atStart = dist(pick, segStart(p.segs[0]!)) < dist(pick, segEnd(p.segs.at(-1)!));
  let segs = atStart ? pathReverse(p.segs) : p.segs.slice();
  if (newLen < L) segs = pathSlice({ segs, closed: false }, 0, newLen);
  else if (newLen > L) {
    const last = segs.at(-1)!, extra = newLen - L;
    if (last.kind === 'line') {
      const u = unit(sub(last.b, last.a));
      segs[segs.length - 1] = { kind: 'line', a: last.a, b: add(last.b, scale(u, extra)) };
    } else {
      const sweep = last.sweep + Math.sign(last.sweep) * (extra / last.r);
      if (Math.abs(sweep) >= TAU) throw new Error('Arc cannot be full 360 degrees.');
      segs[segs.length - 1] = { ...last, sweep };
    }
  }
  return atStart ? pathReverse(segs) : segs;
};

const LENGTHEN: CommandDefinition = {
  name: 'LENGTHEN',
  *run(ctx) {
    const describe = (e: CadEntity) => {
      const p = entityPath(e);
      if (!p) { ctx.print('Cannot measure that object.'); return; }
      const extra = p.segs.length === 1 && p.segs[0]!.kind === 'arc' ? `, included angle: ${formatNumber(rad2deg(Math.abs(p.segs[0]!.sweep)), 0)}` : '';
      ctx.print(`Current length: ${fmt(ctx, pathLength(p))}${extra}`);
    };
    let mode = (ctx.doc.sysvars.LENGTHENMODE as string | undefined) ?? 'DElta';
    for (;;) {
      const r = yield { type: 'entity', message: 'Select an object to measure', keywords: ['DElta', 'Percent', 'Total', 'DYnamic'], defaultValue: mode, allowNone: true };
      if (r.kind === 'entity') { describe(ctx.doc.require(r.handle)); continue; }
      if (r.kind === 'keyword') { mode = r.value; break; }
      return;
    }
    ctx.doc.sysvars.LENGTHENMODE = mode;
    let amount = 0;
    let angleAmount: number | null = null;
    if (mode === 'DElta' || mode === 'Total') {
      const key = mode === 'DElta' ? 'LENGTHENDELTA' : 'LENGTHENTOTAL';
      const d = yield { type: 'distance', message: mode === 'DElta' ? 'Enter delta length' : 'Specify total length', keywords: ['Angle'], defaultValue: (ctx.doc.sysvars[key] as number | undefined) ?? (mode === 'DElta' ? 0 : 1) };
      if (d.kind === 'keyword') {
        const a = yield { type: 'angle', message: mode === 'DElta' ? 'Enter delta angle' : 'Specify total angle', defaultValue: 0 };
        if (a.kind !== 'number') return;
        angleAmount = a.value;
      } else if (d.kind === 'number') { amount = d.value; ctx.doc.sysvars[key] = amount; }
      else return;
    } else if (mode === 'Percent') {
      const d = yield { type: 'distance', message: 'Enter percentage length', defaultValue: (ctx.doc.sysvars.LENGTHENPERCENT as number | undefined) ?? 100 };
      if (d.kind !== 'number') return;
      amount = d.value; ctx.doc.sysvars.LENGTHENPERCENT = amount;
    }
    for (;;) {
      const s = yield { type: 'entity', message: 'Select an object to change', keywords: ['Undo'], allowNone: true };
      if (s.kind === 'keyword') { ctx.doc.undo.popLastOp(); continue; }
      if (s.kind !== 'entity') return;
      const e = ctx.doc.require(s.handle);
      const p = entityPath(e);
      if (!p || p.closed) { ctx.print('Cannot lengthen this object (it must be an open line, arc or polyline).'); continue; }
      const L = pathLength(p);
      let newLen: number;
      if (angleAmount !== null) {
        const sg = p.segs.length === 1 ? p.segs[0]! : null;
        if (sg?.kind !== 'arc') { ctx.print('Angle only applies to arcs.'); continue; }
        newLen = mode === 'DElta' ? L + angleAmount * sg.r : angleAmount * sg.r;
      } else if (mode === 'DElta') newLen = L + amount;
      else if (mode === 'Total') newLen = amount;
      else if (mode === 'Percent') newLen = (L * amount) / 100;
      else {
        // DYnamic: pick the new end point; its projection on the end tangent sets the change.
        const atStart = dist(s.point, segStart(p.segs[0]!)) < dist(s.point, segEnd(p.segs.at(-1)!));
        const end = atStart ? pathAt(p, 0) : pathAt(p, L);
        const dirAng = atStart ? end.tangent + Math.PI : end.tangent;
        const q = yield { type: 'point', message: 'Specify new end point', base: end.point };
        if (!isPoint(q)) return;
        newLen = L + dot(sub(q.point, end.point), polar({ x: 0, y: 0 }, dirAng, 1));
      }
      try {
        const segs = lengthenPath(p, s.point, newLen);
        const g = pathToGeometry(segs, false, { polyline: e.type === 'LWPOLYLINE', width: widthOf(e) });
        if (g) replaceGeometry(ctx, e, g);
      } catch (err) { ctx.print((err as Error).message); }
    }
  },
};

// ─── STRETCH ───────────────────────────────────────────────────────────────

const inBox = (b: BBox, p: Vec2) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

/** Stretch one entity: move the vertices inside `box` by (dx, dy). Null if nothing changes. */
export const stretchEntity = (e: CadEntity, box: BBox, dx: number, dy: number): CadEntity | null => {
  const mv = (p: Vec2) => ({ x: p.x + dx, y: p.y + dy });
  const whole = () => transformEntity(e, translation(dx, dy));
  if (containsBBox(box, entityBBox(e))) return whole();
  switch (e.type) {
    case 'LINE': {
      const a = inBox(box, e.start), b = inBox(box, e.end);
      if (!a && !b) return null;
      return { ...e, start: a ? mv(e.start) : e.start, end: b ? mv(e.end) : e.end };
    }
    case 'LWPOLYLINE': {
      if (!e.vertices.some((v) => inBox(box, v))) return null;
      return { ...e, vertices: e.vertices.map((v) => (inBox(box, v) ? { ...mv(v), bulge: v.bulge } : v)) };
    }
    case 'ARC': {
      const s = polar(e.center, e.startAngle, e.radius), t = polar(e.center, e.endAngle, e.radius);
      const m = polar(e.center, e.startAngle + normAngle(e.endAngle - e.startAngle) / 2, e.radius);
      const a = inBox(box, s), b = inBox(box, t);
      if (!a && !b) return null;
      if (a && b) return whole();
      const arc = arcFrom3Points(a ? mv(s) : s, m, b ? mv(t) : t);
      if (!arc) return null;
      return { ...e, center: arc.c, radius: arc.r, startAngle: normAngle(arc.start), endAngle: normAngle(arc.end) };
    }
    case 'CIRCLE': case 'ELLIPSE': return inBox(box, e.center) ? whole() : null;
    case 'TEXT': case 'POINT': return inBox(box, e.position) ? whole() : null;
    case 'RAY': case 'XLINE': return inBox(box, e.base) ? whole() : null;
    default: return null;
  }
};

const STRETCH: CommandDefinition = {
  name: 'STRETCH',
  *run(ctx) {
    ctx.print('Select objects to stretch by crossing-window...');
    const a = yield { type: 'point', message: 'Specify first corner' };
    if (!isPoint(a)) return;
    const b = yield { type: 'point', message: 'Specify opposite corner', base: a.point };
    if (!isPoint(b)) return;
    const box = bboxFromPoints([a.point, b.point]);
    const hits = ctx.doc.queryVisible(box).filter((e) => ctx.doc.isSelectable(e));
    ctx.print(`${hits.length} found`);
    if (!hits.length) return;
    const bd = yield* basePointAndDisplacement(ctx, 'Specify second point or <use first point as displacement>');
    if (!bd) return;
    const dx = bd[1].x - bd[0].x, dy = bd[1].y - bd[0].y;
    ctx.doc.batch(() => {
      for (const e of hits) {
        const r = stretchEntity(e, box, dx, dy);
        if (r) ctx.doc.modifyEntity(e.handle, () => r);
      }
    });
  },
};

// ─── ARRAY ─────────────────────────────────────────────────────────────────

const copyWith = (ctx: CommandContext, hs: Handle[], m: Affine2) => copyAll(ctx, hs, m);

function* rectArray(ctx: CommandContext, hs: Handle[]): Generator<PromptRequest, void, PromptResult> {
  const bb = selectionBBox(ctx, hs);
  const w = Math.max(bb.maxX - bb.minX, 1e-6), h = Math.max(bb.maxY - bb.minY, 1e-6);
  const rows = yield* getInt('Enter the number of rows', 3, 1, 32767);
  if (rows === null) return;
  const cols = yield* getInt('Enter the number of columns', 4, 1, 32767);
  if (cols === null) return;
  if (rows * cols > 100000) throw new Error('Too many items (limit 100000).');
  let dy = 0, dx = 0;
  if (rows > 1) {
    const r = yield { type: 'distance', message: 'Specify the distance between rows', defaultValue: +(h * 1.5).toFixed(4) };
    if (r.kind !== 'number') return;
    dy = r.value;
  }
  if (cols > 1) {
    const r = yield { type: 'distance', message: 'Specify the distance between columns', defaultValue: +(w * 1.5).toFixed(4) };
    if (r.kind !== 'number') return;
    dx = r.value;
  }
  ctx.doc.batch(() => {
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) if (i || j) copyWith(ctx, hs, translation(j * dx, i * dy));
  });
  ctx.print(`Array of ${rows} row${rows === 1 ? '' : 's'} by ${cols} column${cols === 1 ? '' : 's'} created.`);
}

function* polarArray(ctx: CommandContext, hs: Handle[]): Generator<PromptRequest, void, PromptResult> {
  const c = yield { type: 'point', message: 'Specify center point of array' };
  if (!isPoint(c)) return;
  const n = yield* getInt('Enter number of items in the array', 6, 2, 32767);
  if (n === null) return;
  const f = yield { type: 'angle', message: 'Specify the angle to fill (+=ccw, -=cw)', defaultValue: 360 };
  if (f.kind !== 'number') return;
  const fill = f.value === 0 ? TAU : f.value;
  const rot = yield* yesNo('Rotate arrayed items?', 'Yes');
  if (rot === null) return;
  const full = Math.abs(Math.abs(fill) - TAU) < 1e-9;
  const step = full ? fill / n : fill / (n - 1);
  const bb = selectionBBox(ctx, hs);
  const base = { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 };
  ctx.doc.batch(() => {
    for (let i = 1; i < n; i++) {
      const R = rotation(step * i, c.point);
      if (rot) copyWith(ctx, hs, R);
      else {
        // Items keep their orientation: move the base point along the circle.
        const p = add(c.point, rotateVec(sub(base, c.point), step * i));
        copyWith(ctx, hs, translation(p.x - base.x, p.y - base.y));
      }
    }
  });
  ctx.print(`Polar array of ${n} items created.`);
}
const rotateVec = (v: Vec2, a: number) => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });

function* pathArray(ctx: CommandContext, hs: Handle[]): Generator<PromptRequest, void, PromptResult> {
  const s = yield { type: 'entity', message: 'Select path curve' };
  if (s.kind !== 'entity') return;
  const path = entityPath(ctx.doc.require(s.handle));
  if (!path) { ctx.print('That object cannot be used as a path (use a line, arc, circle or polyline).'); return; }
  const L = pathLength(path);
  const k = yield { type: 'keyword', message: 'Enter path method', keywords: ['Divide', 'Measure'], defaultValue: 'Divide' };
  if (k.kind !== 'keyword') return;
  let ds: number[];
  if (k.value === 'Divide') {
    const n = yield* getInt('Enter number of items along path', 6, 2, 32767);
    if (n === null) return;
    ds = Array.from({ length: n }, (_, i) => (path.closed ? (L * i) / n : (L * i) / (n - 1)));
  } else {
    const r = yield* getDistance('Specify the distance between items along path', undefined, +(L / 5).toFixed(4));
    if (r === null || !(r > 0)) return;
    ds = [];
    for (let d = 0; d <= L + 1e-9; d += r) ds.push(d);
  }
  const align = yield* yesNo('Align arrayed items to the path?', 'Yes');
  if (align === null) return;
  const p0 = pathAt(path, 0);
  ctx.doc.batch(() => {
    for (const d of ds.slice(1)) {
      const p = pathAt(path, d);
      let m = translation(p.point.x - p0.point.x, p.point.y - p0.point.y);
      if (align) m = compose(rotation(p.tangent - p0.tangent, p.point), m);
      copyWith(ctx, hs, m);
    }
  });
  ctx.print(`Path array of ${ds.length} items created.`);
}

const makeArray = (name: string, fixed?: 'Rectangular' | 'POlar' | 'PAth'): CommandDefinition => ({
  name,
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    let type: string = fixed ?? 'Rectangular';
    if (!fixed) {
      const t = yield { type: 'keyword', message: 'Enter array type', keywords: ['Rectangular', 'PAth', 'POlar'], defaultValue: 'Rectangular' };
      if (t.kind !== 'keyword') return;
      type = t.value;
    }
    if (type === 'Rectangular') yield* rectArray(ctx, hs);
    else if (type === 'POlar') yield* polarArray(ctx, hs);
    else yield* pathArray(ctx, hs);
  },
});

// ─── DIVIDE / MEASURE ──────────────────────────────────────────────────────

const DIVIDE: CommandDefinition = {
  name: 'DIVIDE',
  *run(ctx) {
    const s = yield { type: 'entity', message: 'Select object to divide' };
    if (s.kind !== 'entity') return;
    const e = ctx.doc.require(s.handle);
    const path = entityPath(e);
    if (!path) { ctx.print('Cannot divide that object.'); return; }
    const n = yield* getInt('Enter the number of segments', 2, 2, 32767);
    if (n === null) return;
    const L = pathLength(path);
    ctx.doc.batch(() => {
      for (let k = path.closed ? 0 : 1; k < n; k++) ctx.doc.addEntity({ type: 'POINT', position: pathAt(path, (L * k) / n).point });
    });
    ctx.print('Tip: set a point style (PTYPE) to make the points easier to see.');
  },
};

const MEASURE: CommandDefinition = {
  name: 'MEASURE',
  *run(ctx) {
    const s = yield { type: 'entity', message: 'Select object to measure' };
    if (s.kind !== 'entity') return;
    const e = ctx.doc.require(s.handle);
    let path = entityPath(e);
    if (!path) { ctx.print('Cannot measure that object.'); return; }
    const step = yield* getDistance('Specify length of segment', undefined, undefined);
    if (step === null || !(step > 0)) return;
    // Measure from the end nearest the pick.
    if (!path.closed && dist(s.point, segEnd(path.segs.at(-1)!)) < dist(s.point, segStart(path.segs[0]!))) path = { segs: pathReverse(path.segs), closed: false };
    const L = pathLength(path);
    let count = 0;
    ctx.doc.batch(() => {
      for (let d = step; d < L - 1e-9; d += step) { ctx.doc.addEntity({ type: 'POINT', position: pathAt(path!, d).point }); count++; }
    });
    ctx.print(`${count} point${count === 1 ? '' : 's'} placed.`);
  },
};

// ─── PEDIT ─────────────────────────────────────────────────────────────────

/** Reverse a polyline's vertex order (bulges move to the other vertex and flip sign). */
export const reverseVertices = (vs: PolylineVertex[], closed: boolean): PolylineVertex[] => {
  const n = vs.length;
  const out: PolylineVertex[] = [];
  for (let i = n - 1; i >= 0; i--) {
    // Segment from vs[i-1] to vs[i] becomes the segment from vs[i] to vs[i-1].
    const prevIdx = i - 1 >= 0 ? i - 1 : closed ? n - 1 : -1;
    out.push({ x: vs[i]!.x, y: vs[i]!.y, bulge: prevIdx >= 0 ? -vs[prevIdx]!.bulge : 0 });
  }
  return out;
};

const PEDIT: CommandDefinition = {
  name: 'PEDIT',
  *run(ctx) {
    const s = yield { type: 'entity', message: 'Select polyline', keywords: ['Multiple'] };
    let targets: Handle[] = [];
    if (s.kind === 'keyword') targets = yield* selectObjects(ctx);
    else if (s.kind === 'entity') targets = [s.handle];
    else return;
    // Lines and arcs can be turned into polylines first.
    const conv = targets.filter((h) => { const t = ctx.doc.require(h).type; return t === 'LINE' || t === 'ARC'; });
    if (conv.length) {
      const yes = yield* yesNo(targets.length === 1 ? 'Object selected is not a polyline. Do you want to turn it into one?' : 'Convert Lines, Arcs and Splines to polylines?', 'Yes');
      if (!yes) targets = targets.filter((h) => !conv.includes(h));
      else ctx.doc.batch(() => { for (const h of conv) { const e = ctx.doc.require(h); replaceGeometry(ctx, e, pathToGeometry(entityPath(e)!.segs, false, { polyline: true })!); } });
    }
    targets = targets.filter((h) => ctx.doc.require(h).type === 'LWPOLYLINE');
    if (!targets.length) { ctx.print('No polylines selected.'); return; }
    const history: CadEntity[][] = [];
    const snapshot = () => history.push(targets.map((h) => ctx.doc.require(h)));
    const update = (fn: (e: Extract<CadEntity, { type: 'LWPOLYLINE' }>) => Partial<Extract<CadEntity, { type: 'LWPOLYLINE' }>>) => {
      snapshot();
      ctx.doc.batch(() => { for (const h of targets) ctx.doc.modifyEntity(h, (e) => (e.type === 'LWPOLYLINE' ? { ...e, ...fn(e) } : e)); });
    };
    for (;;) {
      const first = ctx.doc.get(targets[0]!);
      if (first?.type !== 'LWPOLYLINE') return;
      const kws = [first.closed ? 'Open' : 'Close', 'Join', 'Width', 'Fit', 'Spline', 'Decurve', 'Reverse', 'Undo'];
      const r = yield { type: 'keyword', message: 'Enter an option', keywords: kws, allowNone: true };
      if (r.kind !== 'keyword') return;
      switch (r.value) {
        case 'Close': update(() => ({ closed: true })); break;
        case 'Open': update(() => ({ closed: false })); break;
        case 'Width': {
          const w = yield* getDistance('Specify new width for all segments', undefined, first.constantWidth);
          if (w === null) break;
          update(() => ({ constantWidth: w }));
          break;
        }
        case 'Decurve': update((e) => ({ vertices: e.vertices.map((v) => ({ ...v, bulge: 0 })) })); break;
        case 'Reverse': update((e) => ({ vertices: reverseVertices(e.vertices, e.closed) })); break;
        case 'Fit': update((e) => ({ vertices: toVerts(smoothThrough(e.vertices, e.closed, 8)) })); break;
        case 'Spline': update((e) => ({ vertices: toVerts(bsplineFrame(e.vertices, e.closed, 8)) })); break;
        case 'Undo': {
          const prev = history.pop();
          if (!prev) { ctx.print('Nothing to undo.'); break; }
          ctx.doc.batch(() => { for (const p of prev) ctx.doc.modifyEntity(p.handle, () => p); });
          break;
        }
        case 'Join': {
          if (first.closed) { ctx.print('Cannot join to a closed polyline.'); break; }
          const others = yield* selectObjects(ctx);
          const items: { id: Handle; segs: Seg[] }[] = [{ id: first.handle, segs: entityPath(first)!.segs }];
          for (const h of others) {
            if (h === first.handle) continue;
            const p = entityPath(ctx.doc.require(h));
            if (p && !p.closed) items.push({ id: h, segs: p.segs });
          }
          const ch = chainPaths(items, 1e-6).find((c) => c.ids.includes(first.handle));
          if (!ch || ch.ids.length < 2) { ctx.print('0 segments added to polyline'); break; }
          snapshot();
          ctx.doc.batch(() => {
            replaceGeometry(ctx, first, pathToGeometry(ch.segs, ch.closed, { polyline: true, width: first.constantWidth })!);
            for (const h of ch.ids) if (h !== first.handle) ctx.doc.deleteEntity(h);
          });
          ctx.print(`${ch.ids.length - 1} segment${ch.ids.length === 2 ? '' : 's'} added to polyline`);
          break;
        }
      }
    }
  },
};

// ─── MATCHPROP ─────────────────────────────────────────────────────────────

const MATCHPROP: CommandDefinition = {
  name: 'MATCHPROP',
  *run(ctx) {
    const s = yield { type: 'entity', message: 'Select source object' };
    if (s.kind !== 'entity') return;
    const src = ctx.doc.require(s.handle);
    ctx.print('Current active settings:  Color Layer Ltype Lineweight Transparency Thickness Text Polyline');
    const apply = (h: Handle) => {
      if (h === src.handle) return;
      const e = ctx.doc.get(h);
      if (!e || !ctx.doc.isSelectable(e)) return;
      ctx.doc.modifyEntity(h, (x) => {
        const out = { ...x, ...styleOf(src) } as CadEntity;
        if (out.type === 'TEXT' && src.type === 'TEXT') { out.height = src.height; out.style = src.style; }
        if (out.type === 'LWPOLYLINE' && src.type === 'LWPOLYLINE') out.constantWidth = src.constantWidth;
        return out;
      });
    };
    for (;;) {
      const r = yield { type: 'select', message: 'Select destination object(s)', keywords: ['Settings'], allowNone: true };
      if (r.kind === 'selection') ctx.doc.batch(() => r.handles.forEach(apply));
      else if (r.kind === 'entity') apply(r.handle);
      else if (r.kind === 'keyword') ctx.print('All properties are matched: Color, Layer, Linetype, Lineweight, Transparency, Text and Polyline width.');
      else return;
    }
  },
};

export const MODIFY2_COMMANDS: CommandDefinition[] = [
  ELLIPSE, DONUT, SPLINE, POLY3D,
  EXPLODE, JOIN, BREAK, BREAKATPOINT, CHAMFER, LENGTHEN, STRETCH,
  makeArray('ARRAY'), makeArray('ARRAYRECT', 'Rectangular'), makeArray('ARRAYPOLAR', 'POlar'), makeArray('ARRAYPATH', 'PAth'),
  DIVIDE, MEASURE, PEDIT, MATCHPROP,
];
