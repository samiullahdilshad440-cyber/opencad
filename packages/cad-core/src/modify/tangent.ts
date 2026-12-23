import { toPrims } from '../entities/geometry';
import type { CadEntity } from '../entities/types';
import { circlePrim, closestPoint, distanceTo, intersect, type Prim } from '../math/primitives';
import { add, dist, len, scale, sub, type Vec2 } from '../math/vec';

/** The piece of an entity nearest a pick point (a line or an arc/circle). */
export const primNear = (e: CadEntity, pick: Vec2): Prim | null => {
  let best: Prim | null = null, bd = Infinity;
  for (const p of toPrims(e)) { const d = distanceTo(p, pick); if (d < bd) { bd = d; best = p; } }
  return best;
};

/** Curves whose points lie at distance r from the prim (centres of circles of radius r tangent to it). */
const offsets = (p: Prim, r: number): Prim[] => {
  if (p.kind === 'line') {
    const l = len(p.d);
    if (l < 1e-15) return [];
    const n = { x: -p.d.y / l, y: p.d.x / l };
    return [1, -1].map((s) => ({ ...p, p: add(p.p, scale(n, s * r)), t0: -Infinity, t1: Infinity }));
  }
  const out = [circlePrim(p.c, p.r + r)];
  if (Math.abs(p.r - r) > 1e-12) out.push(circlePrim(p.c, Math.abs(p.r - r)));
  return out;
};

const tangentPoint = (p: Prim, c: Vec2): Vec2 => {
  if (p.kind === 'line') {
    const l2 = p.d.x * p.d.x + p.d.y * p.d.y;
    const t = ((c.x - p.p.x) * p.d.x + (c.y - p.p.y) * p.d.y) / l2;
    return add(p.p, scale(p.d, t));
  }
  const d = dist(c, p.c);
  return d < 1e-15 ? closestPoint(p, c) : add(p.c, scale(sub(c, p.c), p.r / d));
};

/**
 * CIRCLE Ttr: centre of the radius-r circle tangent to both objects, choosing
 * the solution whose tangent points are nearest the picks (as AutoCAD does).
 */
export const ttrCenter = (a: CadEntity, pickA: Vec2, b: CadEntity, pickB: Vec2, r: number): Vec2 | null => {
  const pa = primNear(a, pickA), pb = primNear(b, pickB);
  if (!pa || !pb || !(r > 0)) return null;
  let best: Vec2 | null = null, bs = Infinity;
  for (const oa of offsets(pa, r)) for (const ob of offsets(pb, r)) {
    for (const c of intersect(oa, ob, { extendA: true, extendB: true })) {
      const s = dist(tangentPoint(pa, c), pickA) + dist(tangentPoint(pb, c), pickB);
      if (s < bs) { bs = s; best = c; }
    }
  }
  return best;
};
