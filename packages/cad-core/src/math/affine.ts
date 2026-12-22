import type { Vec2 } from './vec';

/**
 * 2D affine transform (canvas convention):
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 * Modify commands only produce similarity transforms (move/rotate/uniform-scale/mirror),
 * which keeps circles circular. Non-uniform scale is only used for block inserts.
 */
export interface Affine2 { a: number; b: number; c: number; d: number; e: number; f: number }

export const IDENTITY: Affine2 = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export const apply = (m: Affine2, p: Vec2): Vec2 => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
/** Apply to a direction vector (ignores translation). */
export const applyDir = (m: Affine2, v: Vec2): Vec2 => ({ x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y });

/** m2 ∘ m1 (apply m1 first). */
export const compose = (m2: Affine2, m1: Affine2): Affine2 => ({
  a: m2.a * m1.a + m2.c * m1.b,
  b: m2.b * m1.a + m2.d * m1.b,
  c: m2.a * m1.c + m2.c * m1.d,
  d: m2.b * m1.c + m2.d * m1.d,
  e: m2.a * m1.e + m2.c * m1.f + m2.e,
  f: m2.b * m1.e + m2.d * m1.f + m2.f,
});

export const translation = (dx: number, dy: number): Affine2 => ({ a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
export const rotation = (angle: number, center: Vec2 = { x: 0, y: 0 }): Affine2 => {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return {
    a: cos, b: sin, c: -sin, d: cos,
    e: center.x - cos * center.x + sin * center.y,
    f: center.y - sin * center.x - cos * center.y,
  };
};
export const scaling = (s: number, center: Vec2 = { x: 0, y: 0 }): Affine2 => ({
  a: s, b: 0, c: 0, d: s, e: center.x * (1 - s), f: center.y * (1 - s),
});
/** Reflection across the line through p1, p2. */
export const reflection = (p1: Vec2, p2: Vec2): Affine2 => {
  const th = Math.atan2(p2.y - p1.y, p2.x - p1.x);
  const c2 = Math.cos(2 * th), s2 = Math.sin(2 * th);
  const r: Affine2 = { a: c2, b: s2, c: s2, d: -c2, e: 0, f: 0 };
  return compose(translation(p1.x, p1.y), compose(r, translation(-p1.x, -p1.y)));
};

export const determinant = (m: Affine2): number => m.a * m.d - m.b * m.c;
/** Uniform scale factor of a similarity transform. */
export const scaleFactor = (m: Affine2): number => Math.sqrt(Math.abs(determinant(m)));
export const isReflection = (m: Affine2): boolean => determinant(m) < 0;
