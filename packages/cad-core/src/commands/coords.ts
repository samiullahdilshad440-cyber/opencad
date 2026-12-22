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
/**
 * Architectural lengths as AutoCAD accepts them: 13', 13'6", 13'-6", 18'7-1/2",
 * 13'-6 1/2", 6", 3/4". Feet-inch input assumes inch drawing units (1' = 12).
 */
const FTIN = String.raw`-?(?:\d+(?:\.\d+)?')?-?(?:(?:\d+(?:\.\d+)?)?(?:[- ]?\d+/\d+)?")?`;
const LEN = String.raw`(?:${NUM}|${FTIN})`;
const CART = new RegExp(String.raw`^([@#*]?)\s*(${LEN})\s*,\s*(${LEN})(?:\s*,\s*(${LEN}))?$`);
const POLAR = new RegExp(String.raw`^([@#*]?)\s*(${LEN})\s*<\s*(${NUM})$`);
const PLAIN = new RegExp(String.raw`^(${LEN})$`);
const NUM_ONLY = new RegExp(String.raw`^${NUM}$`);
const FTIN_PARTS = /^(-)?(?:(\d+(?:\.\d+)?)')?-?(?:(\d+(?:\.\d+)?)?(?:[- ]?(\d+)\/(\d+))?(")?)?$/;

export interface CoordContext {
  /** LASTPOINT; required for relative input. */
  lastPoint?: Vec2;
  /** Dynamic Input with "relative" default (DYNPICOORDS=0) for second+ points. */
  relativeByDefault?: boolean;
}

export class CoordParseError extends Error {}

/** A length in drawing units from plain or feet-inch text; NaN when it isn't one. */
export const parseLength = (raw: string): number => {
  const s = raw.trim();
  if (NUM_ONLY.test(s)) return Number(s);
  const m = FTIN_PARTS.exec(s);
  if (!m) return NaN;
  const [, sign, ft, inch, num, den, q] = m;
  // Inches (and fractions) need the closing ", feet need their '.
  if (ft === undefined && !q) return NaN;
  if ((inch !== undefined || num !== undefined) && !q) return NaN;
  if (ft === undefined && inch === undefined && num === undefined) return NaN;
  if (den !== undefined && Number(den) === 0) return NaN;
  const v = Number(ft ?? 0) * 12 + Number(inch ?? 0) + (num && den ? Number(num) / Number(den) : 0);
  return sign ? -v : v;
};

export const parseCoordinate = (raw: string, ctx: CoordContext = {}): CoordInput | null => {
  const s = raw.trim();
  if (!s) return null;

  if (s === '@') {
    if (!ctx.lastPoint) throw new CoordParseError('No last point');
    return { kind: 'point', point: ctx.lastPoint };
  }

  const plain = PLAIN.exec(s);
  if (plain) {
    const v = parseLength(plain[1]!);
    return Number.isFinite(v) ? { kind: 'distance', value: v } : null;
  }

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
    const z = cart[4] !== undefined ? parseLength(cart[4]) : undefined;
    if (![parseLength(cart[2]!), parseLength(cart[3]!), z ?? 0].every(Number.isFinite)) return null;
    return resolve(cart[1] ?? '', { x: parseLength(cart[2]!), y: parseLength(cart[3]!) }, z);
  }

  const pol = POLAR.exec(s);
  if (pol) {
    const d = parseLength(pol[2]!);
    if (!Number.isFinite(d)) return null;
    const a = deg2rad(Number(pol[3]));
    return resolve(pol[1] ?? '', polar({ x: 0, y: 0 }, a, d));
  }

  return null;
};

/**
 * Format a length per LUNITS: 4 architectural (40'-6 1/2"), 3 engineering
 * (40'-6.50"), anything else decimal. For architectural, LUPREC is the
 * fraction denominator exponent (4 → 1/16"), as in AutoCAD.
 */
export const formatLength = (n: number, lunits = 2, luprec = 4): string => {
  if (lunits !== 3 && lunits !== 4) return formatNumber(n, luprec);
  const neg = n < 0;
  let v = Math.abs(n);
  if (lunits === 4) {
    const den = 2 ** Math.min(8, Math.max(0, luprec));
    v = Math.round(v * den) / den;
  }
  let ft = Math.floor(v / 12 + 1e-9);
  let inch = v - ft * 12;
  if (inch > 12 - 1e-9) { ft++; inch = 0; }
  let inStr: string;
  if (lunits === 3) inStr = formatNumber(inch, luprec);
  else {
    const den = 2 ** Math.min(8, Math.max(0, luprec));
    const whole = Math.floor(inch + 1e-9);
    let num = Math.round((inch - whole) * den), d = den;
    while (num && num % 2 === 0) { num /= 2; d /= 2; }
    inStr = num ? `${whole} ${num}/${d}` : String(whole);
  }
  return `${neg ? '-' : ''}${ft}'-${inStr}"`;
};

/** Format a number with LUPREC decimals (decimal units). */
export const formatNumber = (n: number, precision = 4): string => {
  const v = Math.abs(n) < 0.5 * 10 ** -precision ? 0 : n;
  return v.toFixed(precision);
};

export const formatPoint = (p: Vec2, precision = 4): string =>
  `${formatNumber(p.x, precision)},${formatNumber(p.y, precision)}`;
