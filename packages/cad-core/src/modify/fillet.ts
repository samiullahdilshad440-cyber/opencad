import type { ArcEntity, LineEntity } from '../entities/types';
import { ccwSweep, normAngle } from '../math/angle';
import { intLineLine, lineParam, segment } from '../math/primitives';
import { add, angleOf, dist, dot, len, normalize, scale, sub, type Vec2 } from '../math/vec';

export interface FilletResult {
  line1: LineEntity;
  line2: LineEntity;
  /** Undefined when radius is 0 (sharp corner). */
  arc?: Omit<ArcEntity, 'handle'>;
}

export class FilletError extends Error {}

/**
 * FILLET two LINEs. `pick1`/`pick2` select which side of the intersection is
 * kept (as in AutoCAD, you click the part you want to keep).
 */
export const filletLines = (l1: LineEntity, pick1: Vec2, l2: LineEntity, pick2: Vec2, radius: number): FilletResult => {
  const p1 = segment(l1.start, l1.end), p2 = segment(l2.start, l2.end);
  const I = intLineLine(p1, p2, true, true)[0];
  if (!I) throw new FilletError('Lines are parallel');

  const keepDir = (l: LineEntity, pick: Vec2, prim: ReturnType<typeof segment>): Vec2 => {
    const t = Math.min(1, Math.max(0, lineParam(prim, pick)));
    const onLine = add(l.start, scale(prim.d, t));
    let u = normalize(sub(onLine, I));
    if (len(u) === 0) {
      // Picked exactly at the corner: keep the longer side.
      u = normalize(dist(l.start, I) > dist(l.end, I) ? sub(l.start, I) : sub(l.end, I));
    }
    return u;
  };
  const u1 = keepDir(l1, pick1, p1);
  const u2 = keepDir(l2, pick2, p2);

  /** Far endpoint = the one furthest along the kept direction. */
  const reshape = (l: LineEntity, u: Vec2, newNear: Vec2): LineEntity => {
    const far = dot(sub(l.start, I), u) >= dot(sub(l.end, I), u) ? l.start : l.end;
    return { ...l, start: far, end: newNear };
  };
  const available = (l: LineEntity, u: Vec2) => Math.max(dot(sub(l.start, I), u), dot(sub(l.end, I), u));

  if (radius <= 0) return { line1: reshape(l1, u1, I), line2: reshape(l2, u2, I) };

  const cosA = Math.max(-1, Math.min(1, dot(u1, u2)));
  const half = Math.acos(cosA) / 2;
  if (half < 1e-9 || half > Math.PI / 2 - 1e-9) throw new FilletError('Lines are parallel');
  const t = radius / Math.tan(half);
  if (t > available(l1, u1) + 1e-9 || t > available(l2, u2) + 1e-9) throw new FilletError('Radius is too large');

  const T1 = add(I, scale(u1, t));
  const T2 = add(I, scale(u2, t));
  const C = add(I, scale(normalize(add(u1, u2)), radius / Math.sin(half)));
  const a1 = normAngle(angleOf(C, T1)), a2 = normAngle(angleOf(C, T2));
  const [start, end] = ccwSweep(a1, a2) <= Math.PI ? [a1, a2] : [a2, a1];
  const { handle: _h, start: _s, end: _e, type: _t, ...props } = l1;

  return {
    line1: reshape(l1, u1, T1),
    line2: reshape(l2, u2, T2),
    arc: { ...props, type: 'ARC', center: C, radius, startAngle: start, endAngle: end },
  };
};
