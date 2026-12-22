import type { CadEntity, PolylineEntity } from '../entities/types';
import { intLineLine, segment } from '../math/primitives';
import { add, cross, dist, normalize, perp, scale, sub, type Vec2 } from '../math/vec';

/**
 * OFFSET: returns the offset copy of `e` at `distance` toward `side`,
 * or null when the result is degenerate / unsupported (AutoCAD prints
 * "Cannot offset that object.").
 */
export const offsetEntity = (e: CadEntity, distance: number, side: Vec2): CadEntity | null => {
  if (!(distance > 0)) return null;
  switch (e.type) {
    case 'LINE': {
      const n = normalize(perp(sub(e.end, e.start)));
      const s = Math.sign(cross(sub(e.end, e.start), sub(side, e.start))) || 1;
      const off = scale(n, distance * s);
      return { ...e, start: add(e.start, off), end: add(e.end, off) };
    }
    case 'XLINE':
    case 'RAY': {
      const n = normalize(perp(e.dir));
      const s = Math.sign(cross(e.dir, sub(side, e.base))) || 1;
      return { ...e, base: add(e.base, scale(n, distance * s)) };
    }
    case 'CIRCLE':
    case 'ARC': {
      const outside = dist(side, e.center) > e.radius;
      const r = outside ? e.radius + distance : e.radius - distance;
      return r > 1e-9 ? { ...e, radius: r } : null;
    }
    case 'LWPOLYLINE':
      return offsetPolyline(e, distance, side);
    default:
      return null;
  }
};

/** Offset of straight-segment polylines with mitred (intersection) joins. */
const offsetPolyline = (pl: PolylineEntity, distance: number, side: Vec2): PolylineEntity | null => {
  if (pl.vertices.some((v) => Math.abs(v.bulge) > 1e-12)) return null; // arc segments: TODO Phase 2b
  const pts = pl.vertices.map((v) => ({ x: v.x, y: v.y }));
  const n = pts.length;
  if (n < 2) return null;
  const segCount = pl.closed ? n : n - 1;

  // Which side? Use the segment nearest to the side point.
  let best = 0, bestD = Infinity;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i]!, b = pts[(i + 1) % n]!;
    const d = distToSeg(side, a, b);
    if (d < bestD) { bestD = d; best = i; }
  }
  const a0 = pts[best]!, b0 = pts[(best + 1) % n]!;
  const sgn = Math.sign(cross(sub(b0, a0), sub(side, a0))) || 1;

  const offSegs: [Vec2, Vec2][] = [];
  for (let i = 0; i < segCount; i++) {
    const a = pts[i]!, b = pts[(i + 1) % n]!;
    const o = scale(normalize(perp(sub(b, a))), distance * sgn);
    offSegs.push([add(a, o), add(b, o)]);
  }

  const join = (s1: [Vec2, Vec2], s2: [Vec2, Vec2]): Vec2 => {
    const hit = intLineLine(segment(s1[0], s1[1]), segment(s2[0], s2[1]), true, true)[0];
    return hit ?? s1[1]; // collinear segments: keep shared point
  };

  const out: Vec2[] = [];
  if (pl.closed) {
    for (let i = 0; i < segCount; i++) out.push(join(offSegs[(i - 1 + segCount) % segCount]!, offSegs[i]!));
  } else {
    out.push(offSegs[0]![0]);
    for (let i = 1; i < segCount; i++) out.push(join(offSegs[i - 1]!, offSegs[i]!));
    out.push(offSegs[segCount - 1]![1]);
  }
  return { ...pl, vertices: out.map((p) => ({ ...p, bulge: 0 })) };
};

const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const ab = sub(b, a);
  const l2 = ab.x * ab.x + ab.y * ab.y;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / l2));
  return dist(p, add(a, scale(ab, t)));
};
