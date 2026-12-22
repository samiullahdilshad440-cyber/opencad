import { deg2rad } from '../math/angle';
import { add, polar, type Vec2 } from '../math/vec';

/**
 * AutoCAD coordinate entry grammar:
 *   10,20        absolute Cartesian (relative when Dynamic Input's default is relative)
 *   @10,20       relative Cartesian
 *   @            last point
 *   50<30        absolute polar (distance<angle°)
 *   @50<30       relative polar
 *   #10,20       force absolute (overrides DYN relative default)
 *   *10,20       WCS absolute (ignores the current UCS)
 *   10,20,5      3D (z kept for 3D commands, ignored by 2D ones)
 *   25           direct distance entry along the cursor direction
 */
export type CoordInput =
  | { kind: 'point'; point: Vec2; z?: number; /** `*` prefix: already in WCS. */ wcs?: boolean }
  | { kind: 'distance'; value: number };

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const CART = new RegExp(String.raw`^([@#*]?)\s*(${NUM})\s*,\s*(${NUM})(?:\s*,\s*(${NUM}))?$`);
const POLAR = new RegExp(String.raw`^([@#*]?)\s*(${NUM})\s*<\s*(${NUM})$`);
const PLAIN = new RegExp(String.raw`^(${NUM})$`);

export interface CoordContext {
  /** LASTPOINT; required for relative input. */
  lastPoint?: Vec2;
  /** Dynamic Input with "relative" default (DYNPICOORDS=0) for second+ points. */
  relativeByDefault?: boolean;
}

export class CoordParseError extends Error {}

export const parseCoordinate = (raw: string, ctx: CoordContext = {}): CoordInput | null => {
  const s = raw.trim();
  if (!s) return null;

  if (s === '@') {
    if (!ctx.lastPoint) throw new CoordParseError('No last point');
    return { kind: 'point', point: ctx.lastPoint };
  }

  const plain = PLAIN.exec(s);
  if (plain) return { kind: 'distance', value: Number(plain[1]) };

  const resolve = (prefix: string, offset: Vec2, z?: number): CoordInput => {
    const relative = prefix === '@' || (prefix === '' && !!ctx.relativeByDefault);
    if (relative) {
      if (!ctx.lastPoint) throw new CoordParseError('Relative coordinate requires a previous point');
      return { kind: 'point', point: add(ctx.lastPoint, offset), ...(z !== undefined && { z }) };
    }
    return { kind: 'point', point: offset, ...(z !== undefined && { z }), ...(prefix === '*' && { wcs: true }) };
  };

  const cart = CART.exec(s);
  if (cart) {
    const z = cart[4] !== undefined ? Number(cart[4]) : undefined;
    return resolve(cart[1] ?? '', { x: Number(cart[2]), y: Number(cart[3]) }, z);
  }

  const pol = POLAR.exec(s);
  if (pol) {
    const d = Number(pol[2]);
    const a = deg2rad(Number(pol[3]));
    return resolve(pol[1] ?? '', polar({ x: 0, y: 0 }, a, d));
  }

  return null;
};

/** Format a number with LUPREC decimals (decimal units). */
export const formatNumber = (n: number, precision = 4): string => {
  const v = Math.abs(n) < 0.5 * 10 ** -precision ? 0 : n;
  return v.toFixed(precision);
};

export const formatPoint = (p: Vec2, precision = 4): string =>
  `${formatNumber(p.x, precision)},${formatNumber(p.y, precision)}`;
