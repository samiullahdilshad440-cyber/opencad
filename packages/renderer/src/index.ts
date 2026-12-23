/**
 * @opencad/renderer — WebGL2 / three.js drawing renderer.
 *
 *  - View3: float64 camera model (plan, parallel/perspective 3D, orbit, presets)
 *  - tessellate: entity → instanced segment records (LOD, linetypes, lineweights)
 *  - CadRenderer: chunked GPU scene, visual styles, layouts, 3D picking
 */
export * from './view3';
export * from './colors';
export * from './linetypes';
export * from './tessellate';
export * from './fill';
export { CadRenderer, segHitsRect, type FrameParams, type LayoutFrame, type Rect } from './CadRenderer';
export { decodeText } from './text';

import type { Vec2 } from '@opencad/cad-core';

/** Legacy 2D viewport (plan view); kept for code paths that only need plan math. */
export interface Viewport { centerX: number; centerY: number; /** world units per CSS pixel */ scale: number; width: number; height: number }

export const worldToScreen = (v: Viewport, x: number, y: number): Vec2 => ({
  x: (x - v.centerX) / v.scale + v.width / 2,
  y: v.height / 2 - (y - v.centerY) / v.scale,
});
export const screenToWorld = (v: Viewport, sx: number, sy: number): Vec2 => ({
  x: (sx - v.width / 2) * v.scale + v.centerX,
  y: (v.height / 2 - sy) * v.scale + v.centerY,
});
