import type { Vec2 } from './vec';

/**
 * User Coordinate System restricted to the XY plane: an origin and a rotation
 * about Z. That covers UCS Origin / Z / 3-point-in-plan / World / Previous —
 * what 2D tutorials use. (Tilted UCSs for 3D work need 3D point input; see
 * docs/SPEC-ADDENDUM.md.)
 */
export interface Ucs { origin: Vec2; angle: number }

export const WORLD_UCS: Ucs = { origin: { x: 0, y: 0 }, angle: 0 };

export const ucsToWorld = (u: Ucs, p: Vec2): Vec2 => {
  const c = Math.cos(u.angle), s = Math.sin(u.angle);
  return { x: u.origin.x + p.x * c - p.y * s, y: u.origin.y + p.x * s + p.y * c };
};

export const worldToUcs = (u: Ucs, p: Vec2): Vec2 => {
  const c = Math.cos(u.angle), s = Math.sin(u.angle);
  const dx = p.x - u.origin.x, dy = p.y - u.origin.y;
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
};

export const isWorldUcs = (u: Ucs): boolean => u.origin.x === 0 && u.origin.y === 0 && Math.abs(u.angle) < 1e-15;

/** Read the current UCS from a sysvar bag (UCSORG / UCSANG). */
export const ucsFromSysvars = (sv: Record<string, unknown>): Ucs => ({
  origin: (sv.UCSORG as Vec2 | undefined) ?? { x: 0, y: 0 },
  angle: (sv.UCSANG as number | undefined) ?? 0,
});
