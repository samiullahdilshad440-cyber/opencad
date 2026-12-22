import { toPrims } from '../entities/geometry';
import type { ArcEntity, CadEntity, CircleEntity, LineEntity, NewEntity } from '../entities/types';
import { normAngle, TAU } from '../math/angle';
import { intersect, lineParam, segment, type Prim } from '../math/primitives';
import { angleOf, lerp, type Vec2 } from '../math/vec';

/**
 * Result of trimming/extending one entity. `replace` is the new geometry for
 * the original handle (null → delete it); `extra` are new entities created by
 * splitting (handle assigned by the document).
 */
export interface TrimResult {
  replace: CadEntity | null;
  extra: NewEntity[];
}

const T_EPS = 1e-9;

/** All intersection points of `target` with the cutting edges. */
const cuts = (target: CadEntity, edges: Iterable<CadEntity>): Vec2[] => {
  const tp = toPrims(target);
  const out: Vec2[] = [];
  for (const edge of edges) {
    if (edge.handle === target.handle) continue;
    for (const ep of toPrims(edge)) for (const p of tp) out.push(...intersect(p, ep));
  }
  return out;
};

/**
 * TRIM (Quick mode — AutoCAD 2021+ default): remove the portion of `target`
 * that contains `pick`, bounded by the nearest intersections with `edges`.
 * With no intersections the whole object is erased, exactly like Quick mode.
 * Supported: LINE, ARC, CIRCLE. Returns null for unsupported types.
 */
export const trimEntity = (target: CadEntity, pick: Vec2, edges: Iterable<CadEntity>): TrimResult | null => {
  switch (target.type) {
    case 'LINE': return trimLine(target, pick, cuts(target, edges));
    case 'ARC': return trimArc(target, pick, cuts(target, edges));
    case 'CIRCLE': return trimCircle(target, pick, cuts(target, edges));
    default: return null;
  }
};

const trimLine = (l: LineEntity, pick: Vec2, pts: Vec2[]): TrimResult => {
  const prim = segment(l.start, l.end);
  const ts = uniqSorted(pts.map((p) => lineParam(prim, p)).filter((t) => t > T_EPS && t < 1 - T_EPS));
  if (ts.length === 0) return { replace: null, extra: [] };
  const tp = Math.min(1, Math.max(0, lineParam(prim, pick)));
  const lo = [...ts].reverse().find((t) => t < tp) ?? 0;
  const hi = ts.find((t) => t > tp) ?? 1;
  const at = (t: number) => lerp(l.start, l.end, t);
  if (lo === 0) return { replace: { ...l, start: at(hi) }, extra: [] };
  if (hi === 1) return { replace: { ...l, end: at(lo) }, extra: [] };
  const { handle: _h, ...rest } = l;
  return { replace: { ...l, end: at(lo) }, extra: [{ ...rest, start: at(hi), end: l.end }] };
};

const trimArc = (a: ArcEntity, pick: Vec2, pts: Vec2[]): TrimResult => {
  const sweep = normAngle(a.endAngle - a.startAngle) || TAU;
  const rel = (p: Vec2) => normAngle(angleOf(a.center, p) - a.startAngle) / sweep;
  const ts = uniqSorted(pts.map(rel).filter((t) => t > T_EPS && t < 1 - T_EPS));
  if (ts.length === 0) return { replace: null, extra: [] };
  const tp = Math.min(1, rel(pick));
  const lo = [...ts].reverse().find((t) => t < tp) ?? 0;
  const hi = ts.find((t) => t > tp) ?? 1;
  const ang = (t: number) => normAngle(a.startAngle + t * sweep);
  if (lo === 0) return { replace: { ...a, startAngle: ang(hi) }, extra: [] };
  if (hi === 1) return { replace: { ...a, endAngle: ang(lo) }, extra: [] };
  const { handle: _h, ...rest } = a;
  return { replace: { ...a, endAngle: ang(lo) }, extra: [{ ...rest, startAngle: ang(hi), endAngle: a.endAngle }] };
};

const trimCircle = (c: CircleEntity, pick: Vec2, pts: Vec2[]): TrimResult => {
  const angs = uniqSorted(pts.map((p) => normAngle(angleOf(c.center, p))));
  if (angs.length < 2) return { replace: null, extra: [] }; // need two cuts to make an arc
  const ap = normAngle(angleOf(c.center, pick));
  // Removed span is (prev, next) around the pick; the remaining arc runs next → prev CCW.
  const next = angs.find((x) => x > ap) ?? angs[0]!;
  const prev = [...angs].reverse().find((x) => x < ap) ?? angs[angs.length - 1]!;
  const { radius, center, type: _t, ...props } = c;
  const arc: ArcEntity = { ...props, type: 'ARC', center, radius, startAngle: next, endAngle: prev };
  return { replace: arc, extra: [] };
};

/**
 * EXTEND a LINE: lengthen the end nearest `pick` to the closest boundary
 * intersection along its extension. Returns null when nothing is hit.
 */
export const extendLine = (l: LineEntity, pick: Vec2, boundaries: Iterable<CadEntity>): LineEntity | null => {
  const prim = segment(l.start, l.end);
  const fromEnd = lineParam(prim, pick) >= 0.5;
  let best: number | null = null;
  for (const b of boundaries) {
    if (b.handle === l.handle) continue;
    for (const bp of toPrims(b) as Prim[]) {
      for (const p of intersect(prim, bp, { extendA: true })) {
        const t = lineParam(prim, p);
        if (fromEnd && t > 1 + T_EPS && (best === null || t < best)) best = t;
        if (!fromEnd && t < -T_EPS && (best === null || t > best)) best = t;
      }
    }
  }
  if (best === null) return null;
  const p = lerp(l.start, l.end, best);
  return fromEnd ? { ...l, end: p } : { ...l, start: p };
};

const uniqSorted = (xs: number[]): number[] => {
  const s = [...xs].sort((a, b) => a - b);
  return s.filter((x, i) => i === 0 || Math.abs(x - s[i - 1]!) > 1e-9);
};
