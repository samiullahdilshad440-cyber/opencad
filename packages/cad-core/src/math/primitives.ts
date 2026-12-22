import { angleOnArc, ccwSweep, normAngle, TAU } from './angle';
import {
  add, angleOf, cross, dist, dot, EPS, len, mid, normalize, perp, polar, scale, sub, type Vec2,
} from './vec';

/**
 * Curve primitives — every entity decomposes into these for intersection,
 * snapping, hit-testing and trimming.
 *
 * Lines are parametric  P(t) = p + d*t  with t ∈ [t0, t1]:
 *   segment: [0, 1], ray: [0, ∞), xline: (-∞, ∞).
 * Arcs are CCW from `start` to `end`; `full` marks a circle.
 */
export type Prim =
  | { kind: 'line'; p: Vec2; d: Vec2; t0: number; t1: number }
  | { kind: 'arc'; c: Vec2; r: number; start: number; end: number; full: boolean };

export type LinePrim = Extract<Prim, { kind: 'line' }>;
export type ArcPrim = Extract<Prim, { kind: 'arc' }>;

export const segment = (a: Vec2, b: Vec2): LinePrim => ({ kind: 'line', p: a, d: sub(b, a), t0: 0, t1: 1 });
export const ray = (p: Vec2, d: Vec2): LinePrim => ({ kind: 'line', p, d, t0: 0, t1: Infinity });
export const xline = (p: Vec2, d: Vec2): LinePrim => ({ kind: 'line', p, d, t0: -Infinity, t1: Infinity });
export const circlePrim = (c: Vec2, r: number): ArcPrim => ({ kind: 'arc', c, r, start: 0, end: TAU, full: true });
export const arcPrim = (c: Vec2, r: number, start: number, end: number): ArcPrim => ({ kind: 'arc', c, r, start, end, full: false });

export const lineAt = (l: LinePrim, t: number): Vec2 => add(l.p, scale(l.d, t));
export const arcStartPoint = (a: ArcPrim): Vec2 => polar(a.c, a.start, a.r);
export const arcEndPoint = (a: ArcPrim): Vec2 => polar(a.c, a.end, a.r);
export const arcSweep = (a: ArcPrim): number => (a.full ? TAU : ccwSweep(a.start, a.end));
export const arcMidPoint = (a: ArcPrim): Vec2 => polar(a.c, a.start + arcSweep(a) / 2, a.r);

/** Convert a polyline bulge segment p1→p2 into a line or arc primitive. */
export const bulgeToPrim = (p1: Vec2, p2: Vec2, bulge: number): Prim => {
  if (Math.abs(bulge) < EPS) return segment(p1, p2);
  const chord = dist(p1, p2);
  if (chord < EPS) return segment(p1, p2);
  const half = chord / 2;
  const sagitta = Math.abs(bulge) * half;
  const r = (half * half + sagitta * sagitta) / (2 * sagitta);
  const u = normalize(sub(p2, p1));
  const c = add(mid(p1, p2), scale(perp(u), (r - sagitta) * Math.sign(bulge)));
  return bulge > 0
    ? arcPrim(c, r, angleOf(c, p1), angleOf(c, p2))
    : arcPrim(c, r, angleOf(c, p2), angleOf(c, p1));
};

/** Arc through three points (ARC 3P). Returns null when collinear. */
export const arcFrom3Points = (a: Vec2, b: Vec2, c: Vec2): ArcPrim | null => {
  const center = circumcenter(a, b, c);
  if (!center) return null;
  const r = dist(center, a);
  const sa = angleOf(center, a), sb = angleOf(center, b), sc = angleOf(center, c);
  // Orientation: if b lies on CCW arc a→c then CCW, otherwise the arc is c→a.
  return angleOnArc(sb, sa, sc) ? arcPrim(center, r, sa, sc) : arcPrim(center, r, sc, sa);
};

export const circumcenter = (a: Vec2, b: Vec2, c: Vec2): Vec2 | null => {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < EPS) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  return {
    x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d,
    y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d,
  };
};

// ─── Parameter helpers ─────────────────────────────────────────────────────

const inRange = (t: number, t0: number, t1: number, eps: number) => t >= t0 - eps && t <= t1 + eps;
const lineParamEps = (l: LinePrim) => EPS / Math.max(len(l.d), EPS) * 1e3;

/** Parameter of point `q` projected onto line `l`. */
export const lineParam = (l: LinePrim, q: Vec2): number => dot(sub(q, l.p), l.d) / dot(l.d, l.d);

export const onArc = (a: ArcPrim, q: Vec2, eps = 1e-7): boolean =>
  a.full || angleOnArc(angleOf(a.c, q), a.start, a.end, eps);

// ─── Intersections ─────────────────────────────────────────────────────────

export interface IntersectOptions {
  /** Treat primitive A as unbounded (line → xline, arc → circle). Used by EXTEND / apparent int. */
  extendA?: boolean;
  extendB?: boolean;
}

export const intersect = (a: Prim, b: Prim, opts: IntersectOptions = {}): Vec2[] => {
  if (a.kind === 'line' && b.kind === 'line') return intLineLine(a, b, opts.extendA, opts.extendB);
  if (a.kind === 'line' && b.kind === 'arc') return intLineArc(a, b, opts.extendA, opts.extendB);
  if (a.kind === 'arc' && b.kind === 'line') return intLineArc(b, a, opts.extendB, opts.extendA);
  return intArcArc(a as ArcPrim, b as ArcPrim, opts.extendA, opts.extendB);
};

export const intLineLine = (a: LinePrim, b: LinePrim, extA = false, extB = false): Vec2[] => {
  const den = cross(a.d, b.d);
  if (Math.abs(den) < EPS * Math.max(1, len(a.d) * len(b.d))) return []; // parallel / collinear
  const w = sub(b.p, a.p);
  const t = cross(w, b.d) / den;
  const u = cross(w, a.d) / den;
  if (!extA && !inRange(t, a.t0, a.t1, lineParamEps(a))) return [];
  if (!extB && !inRange(u, b.t0, b.t1, lineParamEps(b))) return [];
  return [lineAt(a, t)];
};

export const intLineArc = (l: LinePrim, arc: ArcPrim, extL = false, extArc = false): Vec2[] => {
  const f = sub(l.p, arc.c);
  const A = dot(l.d, l.d);
  const B = 2 * dot(f, l.d);
  const C = dot(f, f) - arc.r * arc.r;
  let disc = B * B - 4 * A * C;
  // Tangency tolerance scaled to the problem size.
  const tol = 1e-9 * Math.max(1, B * B);
  if (disc < -tol) return [];
  if (disc < 0) disc = 0;
  const sq = Math.sqrt(disc);
  const ts = disc === 0 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const out: Vec2[] = [];
  for (const t of ts) {
    if (!extL && !inRange(t, l.t0, l.t1, lineParamEps(l))) continue;
    const q = lineAt(l, t);
    if (!extArc && !onArc(arc, q)) continue;
    out.push(q);
  }
  return out;
};

export const intArcArc = (a: ArcPrim, b: ArcPrim, extA = false, extB = false): Vec2[] => {
  const d = dist(a.c, b.c);
  if (d < EPS) return []; // concentric
  if (d > a.r + b.r + EPS || d < Math.abs(a.r - b.r) - EPS) return [];
  const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
  const h2 = a.r * a.r - x * x;
  const h = h2 > 0 ? Math.sqrt(h2) : 0;
  const u = scale(sub(b.c, a.c), 1 / d);
  const base = add(a.c, scale(u, x));
  const pts = h < 1e-9 ? [base] : [add(base, scale(perp(u), h)), sub(base, scale(perp(u), h))];
  return pts.filter((q) => (extA || onArc(a, q)) && (extB || onArc(b, q)));
};

// ─── Closest point / distance ──────────────────────────────────────────────

export const closestPoint = (prim: Prim, q: Vec2): Vec2 => {
  if (prim.kind === 'line') {
    const t = Math.min(prim.t1, Math.max(prim.t0, lineParam(prim, q)));
    return lineAt(prim, t);
  }
  const ang = angleOf(prim.c, q);
  if (prim.full || angleOnArc(ang, prim.start, prim.end)) return polar(prim.c, ang, prim.r);
  const s = arcStartPoint(prim), e = arcEndPoint(prim);
  return dist(s, q) <= dist(e, q) ? s : e;
};

export const distanceTo = (prim: Prim, q: Vec2): number => dist(closestPoint(prim, q), q);

/** Foot of the perpendicular from q onto the primitive (only if it lands on the primitive). */
export const perpendicularFeet = (prim: Prim, q: Vec2): Vec2[] => {
  if (prim.kind === 'line') {
    const t = lineParam(prim, q);
    return inRange(t, prim.t0, prim.t1, lineParamEps(prim)) ? [lineAt(prim, t)] : [];
  }
  if (dist(prim.c, q) < EPS) return [];
  const ang = angleOf(prim.c, q);
  return [polar(prim.c, ang, prim.r), polar(prim.c, ang + Math.PI, prim.r)].filter((p) => onArc(prim, p));
};

/** Tangent points on an arc/circle from an external point q. */
export const tangentPoints = (prim: Prim, q: Vec2): Vec2[] => {
  if (prim.kind !== 'arc') return [];
  const d = dist(prim.c, q);
  if (d <= prim.r + EPS) return [];
  const base = angleOf(prim.c, q);
  const alpha = Math.acos(prim.r / d);
  return [polar(prim.c, base + alpha, prim.r), polar(prim.c, base - alpha, prim.r)].filter((p) => onArc(prim, p));
};

/** Quadrant points (0°, 90°, 180°, 270°) lying on the arc. */
export const quadrantPoints = (a: ArcPrim): Vec2[] =>
  [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]
    .filter((ang) => a.full || angleOnArc(ang, a.start, a.end))
    .map((ang) => polar(a.c, ang, a.r));

/** Normalised parameter along a primitive (line: t, arc: 0..1 of sweep). Used to sort trim cuts. */
export const paramAlong = (prim: Prim, q: Vec2): number => {
  if (prim.kind === 'line') return lineParam(prim, q);
  return normAngle(angleOf(prim.c, q) - prim.start) / arcSweep(prim);
};
