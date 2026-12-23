import type { CadEntity, PolylineEntity } from '../entities/types';
import { bulgeToPrim, distanceTo, intersect, intLineLine, segment, circlePrim } from '../math/primitives';
import { add, angleOf, cross, dist, normalize, perp, scale, sub, type Vec2 } from '../math/vec';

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
  if (pl.vertices.some((v) => Math.abs(v.bulge) > 1e-12)) return offsetBulged(pl, distance, side);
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

type OSeg = { kind: 'line'; a: Vec2; b: Vec2 } | { kind: 'arc'; a: Vec2; b: Vec2; c: Vec2; r: number; ccw: boolean };

/**
 * Offset of polylines with arc segments: lines shift along their normal, arcs
 * change radius about the same centre, and neighbours are joined at the
 * intersection of their extensions nearest the original vertex (a straight
 * bridge when they don't meet, AutoCAD's OFFSETGAPTYPE=0 look).
 */
const offsetBulged = (pl: PolylineEntity, distance: number, side: Vec2): PolylineEntity | null => {
  const vs = pl.vertices, n = vs.length;
  const segCount = pl.closed ? n : n - 1;
  if (segCount < 1) return null;
  const segs: OSeg[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = vs[i]!, b = vs[(i + 1) % n]!;
    if (dist(a, b) < 1e-12) continue;
    const p = bulgeToPrim(a, b, a.bulge);
    segs.push(p.kind === 'arc' ? { kind: 'arc', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, c: p.c, r: p.r, ccw: a.bulge > 0 } : { kind: 'line', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
  }
  if (!segs.length) return null;
  // Side from the nearest segment: +1 = left of the direction of travel.
  let best = 0, bd = Infinity;
  segs.forEach((sg, i) => {
    const d = sg.kind === 'line' ? distToSeg(side, sg.a, sg.b) : distanceTo(arcOf(sg), side);
    if (d < bd) { bd = d; best = i; }
  });
  const s0 = segs[best]!;
  const sgn = s0.kind === 'line'
    ? Math.sign(cross(sub(s0.b, s0.a), sub(side, s0.a))) || 1
    : (dist(side, s0.c) < s0.r) === s0.ccw ? 1 : -1;

  const off: OSeg[] = [];
  for (const sg of segs) {
    if (sg.kind === 'line') {
      const o = scale(normalize(perp(sub(sg.b, sg.a))), distance * sgn);
      off.push({ kind: 'line', a: add(sg.a, o), b: add(sg.b, o) });
    } else {
      const r = sg.r - sgn * distance * (sg.ccw ? 1 : -1);
      if (r <= 1e-9) return null; // the arc would collapse
      const at = (p: Vec2) => add(sg.c, scale(normalize(sub(p, sg.c)), r));
      off.push({ kind: 'arc', a: at(sg.a), b: at(sg.b), c: sg.c, r, ccw: sg.ccw });
    }
  }
  const full = (sg: OSeg) => (sg.kind === 'line' ? { ...segment(sg.a, sg.b), t0: -Infinity, t1: Infinity } : circlePrim(sg.c, sg.r));
  // Join consecutive segments.
  const joins: (Vec2 | null)[] = [];
  const m = off.length;
  for (let i = 0; i < m; i++) {
    const j = i + 1;
    if (j >= m && !pl.closed) break;
    const s1 = off[i]!, s2 = off[j % m]!;
    if (dist(s1.b, s2.a) < 1e-9) { joins.push(s1.b); continue; }
    const hits = intersect(full(s1), full(s2), { extendA: true, extendB: true });
    let hit: Vec2 | null = null, hd = Infinity;
    for (const h of hits) { const d = dist(h, s1.b) + dist(h, s2.a); if (d < hd) { hd = d; hit = h; } }
    // Only accept a join near the original corner; otherwise bridge the gap.
    joins.push(hit && hd < 4 * distance + dist(s1.b, s2.a) * 2 ? hit : null);
  }
  const out: { x: number; y: number; bulge: number }[] = [];
  const bulgeOf = (sg: OSeg, a: Vec2, b: Vec2) => {
    if (sg.kind === 'line') return 0;
    let sw = angleOf(sg.c, b) - angleOf(sg.c, a);
    if (sg.ccw) { while (sw <= 0) sw += 2 * Math.PI; } else { while (sw >= 0) sw -= 2 * Math.PI; }
    // Nearly full turn from a tiny trim error: treat as no arc.
    if (Math.abs(Math.abs(sw) - 2 * Math.PI) < 1e-9) sw = 0;
    return Math.tan(sw / 4);
  };
  for (let i = 0; i < m; i++) {
    const sg = off[i]!;
    const startJoin = i === 0 ? (pl.closed ? joins[m - 1] : undefined) : joins[i - 1];
    const endJoin = i < joins.length ? joins[i] : undefined;
    const a = startJoin ?? sg.a;
    const b = endJoin ?? sg.b;
    // A bridge before this segment (no intersection): the previous segment ended at its own end point.
    if (startJoin === null) out.push({ ...sg.a, bulge: bulgeOf(sg, sg.a, b) });
    else out.push({ ...a, bulge: bulgeOf(sg, a, b) });
    if (endJoin === null) out.push({ ...sg.b, bulge: 0 }); // straight bridge to the next segment
  }
  if (!pl.closed) out.push({ ...off[m - 1]!.b, bulge: 0 });
  return { ...pl, vertices: out };
};

const arcOf = (sg: Extract<OSeg, { kind: 'arc' }>) => {
  const a0 = angleOf(sg.c, sg.a), a1 = angleOf(sg.c, sg.b);
  return { kind: 'arc' as const, c: sg.c, r: sg.r, start: sg.ccw ? a0 : a1, end: sg.ccw ? a1 : a0, full: false };
};
