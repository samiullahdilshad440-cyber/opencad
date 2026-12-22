/**
 * 2D/3D vector math. All geometry is stored in world units (double precision).
 * Functions are pure and allocate new objects — hot paths in the renderer use
 * typed arrays instead.
 */
export interface Vec2 { x: number; y: number }
export interface Vec3 { x: number; y: number; z: number }

/** Global geometric tolerance (AutoCAD uses ~1e-10 relative; we use absolute 1e-9). */
export const EPS = 1e-9;

export const v2 = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec2, b: Vec2): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const mid = (a: Vec2, b: Vec2): Vec2 => lerp(a, b, 0.5);
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const neg = (a: Vec2): Vec2 => ({ x: -a.x, y: -a.y });
export const normalize = (a: Vec2): Vec2 => {
  const l = len(a);
  return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
};
export const polar = (base: Vec2, angle: number, distance: number): Vec2 => ({
  x: base.x + Math.cos(angle) * distance,
  y: base.y + Math.sin(angle) * distance,
});
export const angleOf = (from: Vec2, to: Vec2): number => Math.atan2(to.y - from.y, to.x - from.x);
export const rotate = (p: Vec2, center: Vec2, angle: number): Vec2 => {
  const c = Math.cos(angle), s = Math.sin(angle);
  const dx = p.x - center.x, dy = p.y - center.y;
  return { x: center.x + dx * c - dy * s, y: center.y + dx * s + dy * c };
};
export const equals = (a: Vec2, b: Vec2, eps = EPS): boolean => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
export const nearlyZero = (n: number, eps = EPS): boolean => Math.abs(n) <= eps;

/** Reflect p across the infinite line through a, b. */
export const mirror = (p: Vec2, a: Vec2, b: Vec2): Vec2 => {
  const d = normalize(sub(b, a));
  const ap = sub(p, a);
  const proj = add(a, scale(d, dot(ap, d)));
  return sub(scale(proj, 2), p);
};
