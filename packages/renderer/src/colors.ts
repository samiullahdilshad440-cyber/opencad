/** Color/lineweight resolution lives in cad-core (shared with exporters); display-only helpers here. */
export { aciToRgb, colorRgb, effectiveColor, effectiveLineweight, effectiveTransparency, isAci7 } from '@opencad/cad-core';

/**
 * Lineweight → display pixels. AutoCAD draws ≤ 0.25 mm as one pixel and
 * scales heavier weights proportionally on screen, independent of zoom.
 */
export const lineweightPx = (lw: number): number => (lw <= 25 ? 1 : Math.min(16, Math.round((lw / 25) * 10) / 10));
