import type { Vec2 } from './vec';

export interface BBox { minX: number; minY: number; maxX: number; maxY: number }

export const emptyBBox = (): BBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
export const bboxFromPoints = (pts: readonly Vec2[]): BBox => {
  const b = emptyBBox();
  for (const p of pts) expandPoint(b, p);
  return b;
};
export const expandPoint = (b: BBox, p: Vec2): BBox => {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
  return b;
};
export const unionBBox = (a: BBox, b: BBox): BBox => ({
  minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY),
});
export const intersectsBBox = (a: BBox, b: BBox): boolean =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
export const containsBBox = (outer: BBox, inner: BBox): boolean =>
  inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;
export const bboxAround = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
export const isEmptyBBox = (b: BBox): boolean => b.minX > b.maxX || b.minY > b.maxY;
