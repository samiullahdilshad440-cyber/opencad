import type { CadEntity, Color, Layer } from '@opencad/cad-core';

/**
 * AutoCAD Color Index → RGB. Indices 1–9 and the 250–255 grays are fixed;
 * 10–249 follow the ACI wheel: 24 hues × 10 shades (even = full saturation,
 * odd = pastel, brightness dropping every two steps).
 */
const FIXED: Record<number, [number, number, number]> = {
  1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255],
  6: [255, 0, 255], 7: [255, 255, 255], 8: [128, 128, 128], 9: [192, 192, 192],
  250: [51, 51, 51], 251: [80, 80, 80], 252: [105, 105, 105], 253: [130, 130, 130], 254: [190, 190, 190], 255: [255, 255, 255],
};

const hsv = (h: number, s: number, v: number): [number, number, number] => {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255)];
};

export const aciToRgb = (i: number): [number, number, number] => {
  const fixed = FIXED[i];
  if (fixed) return fixed;
  if (i < 10 || i > 249) return [255, 255, 255];
  const hue = Math.floor((i - 10) / 10) * 15;
  const shade = (i - 10) % 10;
  const value = [1, 1, 0.8, 0.8, 0.6, 0.6, 0.5, 0.5, 0.3, 0.3][shade]!;
  const sat = shade % 2 === 0 ? 1 : 0.5;
  return hsv(hue, sat, value);
};

const hex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;

/**
 * ACI 7 is "white on dark backgrounds, black on light ones".
 * `paper` = true when drawing on a light (layout paper) background.
 */
export const colorToCss = (c: Color, paper = false): string => {
  if (c.kind === 'rgb') return hex([c.r, c.g, c.b]);
  if (c.index === 7 && paper) return '#000000';
  return hex(aciToRgb(c.index));
};

export const resolveEntityColor = (e: CadEntity, layers: Map<string, Layer>, paper = false): string => {
  let c = e.color;
  if (c.kind === 'aci' && (c.index === 256 || c.index === 0)) c = layers.get(e.layer)?.color ?? { kind: 'aci', index: 7 };
  return colorToCss(c, paper);
};

export const colorLabel = (c: Color): string => {
  if (c.kind === 'rgb') return `${c.r},${c.g},${c.b}`;
  if (c.index === 256) return 'ByLayer';
  if (c.index === 0) return 'ByBlock';
  const names: Record<number, string> = { 1: 'Red', 2: 'Yellow', 3: 'Green', 4: 'Cyan', 5: 'Blue', 6: 'Magenta', 7: 'White' };
  return names[c.index] ?? `Color ${c.index}`;
};

export const STANDARD_COLORS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 30, 40, 140, 150, 200, 210, 250, 252, 254];

/** Standard lineweights (mm), as offered by the LWEIGHT dialog. */
export const LINEWEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];
export const lineweightLabel = (lw: number): string =>
  lw === -1 ? 'ByLayer' : lw === -2 ? 'ByBlock' : lw === -3 ? 'Default' : `${(lw / 100).toFixed(2)} mm`;
