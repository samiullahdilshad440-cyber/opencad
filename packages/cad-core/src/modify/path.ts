import type { CadEntity, EntityGeometry, PolylineVertex } from '../entities/types';
import { normAngle, TAU } from '../math/angle';
import { add, angleOf, dist, dot, len, polar, scale, sub, type Vec2 } from '../math/vec';

/**
 * Directed paths: LINE, ARC, CIRCLE and LWPOLYLINE as a chain of segments with
 * a start, an end and a length. BREAK, LENGTHEN, DIVIDE, MEASURE, JOIN,
 * EXPLODE and path arrays all walk entities this way.
 */
export type Seg =
  | { kind: 'line'; a: Vec2; b: Vec2 }
  /** Arc from angle a0 through signed sweep (negative = clockwise). */
  | { kind: 'arc'; c: Vec2; r: number; a0: number; sweep: number };

export interface Path { segs: Seg[]; closed: boolean }

export const segStart = (s: Seg): Vec2 => (s.kind === 'line' ? s.a : polar(s.c, s.a0, s.r));
export const segEnd = (s: Seg): Vec2 => (s.kind === 'line' ? s.b : polar(s.c, s.a0 + s.sweep, s.r));
export const segLength = (s: Seg): number => (s.kind === 'line' ? dist(s.a, s.b) : Math.abs(s.sweep) * s.r);
export const pathLength = (p: Path): number => p.segs.reduce((a, s) => a + segLength(s), 0);

export const segPointAt = (s: Seg, d: number): Vec2 => {
  const L = segLength(s);
  const t = L > 0 ? d / L : 0;
  return s.kind === 'line' ? add(s.a, scale(sub(s.b, s.a), t)) : polar(s.c, s.a0 + s.sweep * t, s.r);
};
/** Direction of travel (radians) at distance d along the segment. */
export const segTangentAt = (s: Seg, d: number): number => {
  if (s.kind === 'line') return angleOf(s.a, s.b);
  const t = segLength(s) > 0 ? d / segLength(s) : 0;
  return s.a0 + s.sweep * t + Math.sign(s.sweep || 1) * Math.PI / 2;
};
/** Part of a segment between distances d0 < d1 along it. */
export const segSlice = (s: Seg, d0: number, d1: number): Seg => {
  if (s.kind === 'line') return { kind: 'line', a: segPointAt(s, d0), b: segPointAt(s, d1) };
  const L = segLength(s) || 1;
  return { kind: 'arc', c: s.c, r: s.r, a0: s.a0 + s.sweep * (d0 / L), sweep: s.sweep * ((d1 - d0) / L) };
};
export const segReverse = (s: Seg): Seg =>
  s.kind === 'line' ? { kind: 'line', a: s.b, b: s.a } : { kind: 'arc', c: s.c, r: s.r, a0: s.a0 + s.sweep, sweep: -s.sweep };

/** Closest point on a segment and its distance along it. */
export const segProject = (s: Seg, q: Vec2): { d: number; p: Vec2; gap: number } => {
  if (s.kind === 'line') {
    const v = sub(s.b, s.a), L2 = dot(v, v);
    const t = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(q, s.a), v) / L2)) : 0;
    const p = add(s.a, scale(v, t));
    return { d: t * Math.sqrt(L2), p, gap: dist(p, q) };
  }
  // Angle of q measured along the arc's direction from a0, clamped to the sweep.
  const dir = Math.sign(s.sweep) || 1;
  let rel = normAngle((angleOf(s.c, q) - s.a0) * dir);
  const sw = Math.abs(s.sweep);
  if (rel > sw) rel = rel - sw > TAU - rel ? 0 : sw; // past the end: snap to the nearer end
  const p = polar(s.c, s.a0 + dir * rel, s.r);
  return { d: rel * s.r, p, gap: dist(p, q) };
};

/** Signed sweep of a bulge (tan(sweep/4)). */
const bulgeSweep = (b: number) => 4 * Math.atan(b);

const bulgeSeg = (a: Vec2, b: Vec2, bulge: number): Seg => {
  if (Math.abs(bulge) < 1e-12) return { kind: 'line', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
  const sweep = bulgeSweep(bulge);
  const chord = dist(a, b);
  const r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const h = r * Math.cos(sweep / 2) * Math.sign(bulge);
  const n = { x: -(b.y - a.y) / chord, y: (b.x - a.x) / chord };
  const c = add(m, scale(n, h));
  return { kind: 'arc', c, r, a0: angleOf(c, a), sweep };
};

/** The entity as a path, or null if it isn't a curve this module understands. */
export const entityPath = (e: CadEntity): Path | null => {
  switch (e.type) {
    case 'LINE': return { segs: [{ kind: 'line', a: e.start, b: e.end }], closed: false };
    case 'ARC': {
      let sweep = e.endAngle - e.startAngle;
      while (sweep <= 0) sweep += TAU;
      return { segs: [{ kind: 'arc', c: e.center, r: e.radius, a0: e.startAngle, sweep }], closed: false };
    }
    case 'CIRCLE': return { segs: [{ kind: 'arc', c: e.center, r: e.radius, a0: 0, sweep: TAU }], closed: true };
    case 'LWPOLYLINE': {
      const vs = e.vertices, n = e.closed ? vs.length : vs.length - 1;
      const segs: Seg[] = [];
      for (let i = 0; i < n; i++) {
        const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
        if (dist(a, b) > 1e-12) segs.push(bulgeSeg(a, b, a.bulge));
      }
      return segs.length ? { segs, closed: e.closed } : null;
    }
    default: return null;
  }
};

/** Point and tangent at distance d along the path (clamped). */
export const pathAt = (p: Path, d: number): { point: Vec2; tangent: number } => {
  let rest = Math.max(0, d);
  for (let i = 0; i < p.segs.length; i++) {
    const s = p.segs[i]!, L = segLength(s);
    if (rest <= L + 1e-12 || i === p.segs.length - 1) {
      const t = Math.min(rest, L);
      return { point: segPointAt(s, t), tangent: segTangentAt(s, t) };
    }
    rest -= L;
  }
  return { point: { x: 0, y: 0 }, tangent: 0 };
};

/** Distance along the path of the point closest to q. */
export const pathProject = (p: Path, q: Vec2): { d: number; point: Vec2 } => {
  let best = { d: 0, point: segStart(p.segs[0]!), gap: Infinity }, acc = 0;
  for (const s of p.segs) {
    const r = segProject(s, q);
    if (r.gap < best.gap) best = { d: acc + r.d, point: r.p, gap: r.gap };
    acc += segLength(s);
  }
  return { d: best.d, point: best.point };
};

/** Sub-path between distances d0 ≤ d1 (open). */
export const pathSlice = (p: Path, d0: number, d1: number): Seg[] => {
  const out: Seg[] = [];
  let acc = 0;
  for (const s of p.segs) {
    const L = segLength(s), s0 = acc, s1 = acc + L;
    acc = s1;
    const a = Math.max(d0, s0), b = Math.min(d1, s1);
    if (b - a > 1e-9) out.push(a === s0 && b === s1 ? s : segSlice(s, a - s0, b - s0));
  }
  return out;
};

/** Reversed path. */
export const pathReverse = (segs: Seg[]): Seg[] => segs.slice().reverse().map(segReverse);

/** normAngle, with values a hair under 2π snapped to 0. */
const snapAngle = (a: number) => { const n = normAngle(a); return TAU - n < 1e-9 ? 0 : n; };

const bulgeOf = (s: Seg) => (s.kind === 'line' ? 0 : Math.tan(s.sweep / 4));

/**
 * Turn a chain of segments back into geometry: one segment → LINE/ARC
 * (a full closed arc → CIRCLE), otherwise an LWPOLYLINE.
 */
export const pathToGeometry = (segs: Seg[], closed: boolean, opts: { polyline?: boolean; width?: number } = {}): EntityGeometry | null => {
  if (!segs.length) return null;
  if (segs.length === 1 && !closed && !opts.polyline) {
    const s = segs[0]!;
    if (s.kind === 'line') return { type: 'LINE', start: s.a, end: s.b };
    if (Math.abs(s.sweep) >= TAU - 1e-9) return { type: 'CIRCLE', center: s.c, radius: s.r };
    const [a0, a1] = s.sweep > 0 ? [s.a0, s.a0 + s.sweep] : [s.a0 + s.sweep, s.a0];
    return { type: 'ARC', center: s.c, radius: s.r, startAngle: snapAngle(a0), endAngle: snapAngle(a1) };
  }
  if (segs.length === 1 && closed && !opts.polyline && segs[0]!.kind === 'arc' && Math.abs(segs[0]!.sweep) >= TAU - 1e-9) {
    const s = segs[0]!;
    return { type: 'CIRCLE', center: s.c, radius: s.r };
  }
  const vertices: PolylineVertex[] = [];
  for (const s of segs) {
    // A full-circle segment can't be one bulge: split it in half.
    if (s.kind === 'arc' && Math.abs(s.sweep) > Math.PI * 1.999) {
      for (const h of [segSlice(s, 0, segLength(s) / 2), segSlice(s, segLength(s) / 2, segLength(s))]) vertices.push({ ...segStart(h), bulge: bulgeOf(h) });
    } else vertices.push({ ...segStart(s), bulge: bulgeOf(s) });
  }
  const last = segEnd(segs.at(-1)!);
  const isClosed = closed || dist(last, vertices[0]!) < 1e-9;
  if (!isClosed) vertices.push({ ...last, bulge: 0 });
  return { type: 'LWPOLYLINE', vertices, closed: isClosed, constantWidth: opts.width ?? 0 };
};

/** Explode a path into one LINE/ARC per segment. */
export const segGeometry = (s: Seg): EntityGeometry => pathToGeometry([s], false)!;

/**
 * Chain open paths end-to-end (JOIN, PEDIT Join). Paths may be reversed to
 * connect. Each chain lists the ids of the paths it swallowed.
 */
export const chainPaths = <T>(items: { id: T; segs: Seg[] }[], tol: number): { segs: Seg[]; closed: boolean; ids: T[] }[] => {
  const left = items.filter((p) => p.segs.length).map((p) => ({ id: p.id, segs: p.segs.slice() }));
  const out: { segs: Seg[]; closed: boolean; ids: T[] }[] = [];
  while (left.length) {
    const first = left.shift()!;
    let chain = first.segs;
    const ids = [first.id];
    for (let grew = true; grew;) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const p = left[i]!.segs;
        const cs = segStart(chain[0]!), ce = segEnd(chain.at(-1)!), ps = segStart(p[0]!), pe = segEnd(p.at(-1)!);
        if (dist(cs, ce) <= tol && chain.length > 1) break; // already closed
        let joined: Seg[] | null = null;
        if (dist(ce, ps) <= tol) joined = [...chain, ...p];
        else if (dist(ce, pe) <= tol) joined = [...chain, ...pathReverse(p)];
        else if (dist(cs, pe) <= tol) joined = [...p, ...chain];
        else if (dist(cs, ps) <= tol) joined = [...pathReverse(p), ...chain];
        if (joined) { chain = joined; ids.push(left[i]!.id); left.splice(i, 1); grew = true; break; }
      }
    }
    out.push({ segs: chain, ids, closed: chain.length > 1 && dist(segStart(chain[0]!), segEnd(chain.at(-1)!)) <= tol });
  }
  return out;
};

/** Merge neighbouring collinear lines and same-circle arcs (JOIN keeps a LINE a LINE). */
export const mergeSegs = (segs: Seg[], tol = 1e-7): Seg[] => {
  const out: Seg[] = [];
  for (const s of segs) {
    const prev = out.at(-1);
    if (prev && prev.kind === 'line' && s.kind === 'line') {
      const u = lineDir(prev.a, prev.b), v = lineDir(s.a, s.b);
      if (Math.abs(u.x * v.y - u.y * v.x) < tol && dot(u, v) > 0) { out[out.length - 1] = { kind: 'line', a: prev.a, b: s.b }; continue; }
    }
    if (prev && prev.kind === 'arc' && s.kind === 'arc' && dist(prev.c, s.c) < tol * Math.max(1, s.r) && Math.abs(prev.r - s.r) < tol * Math.max(1, s.r)
      && Math.sign(prev.sweep) === Math.sign(s.sweep) && Math.abs(prev.sweep + s.sweep) <= TAU + 1e-9) {
      out[out.length - 1] = { ...prev, sweep: prev.sweep + s.sweep }; continue;
    }
    out.push(s);
  }
  return out;
};

/** Shoelace area of a closed path, counting arc bulges. */
export const pathArea = (segs: Seg[]): number => {
  let a = 0;
  for (const s of segs) {
    const p = segStart(s), q = segEnd(s);
    a += (p.x * q.y - q.x * p.y) / 2;
    if (s.kind === 'arc') a += (s.r * s.r * (s.sweep - Math.sin(s.sweep))) / 2; // circular segment
  }
  return Math.abs(a);
};

export const lineDir = (a: Vec2, b: Vec2) => { const l = len(sub(b, a)); return l > 0 ? scale(sub(b, a), 1 / l) : { x: 1, y: 0 }; };
