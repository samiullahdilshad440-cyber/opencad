import { aciToRgb, type CadEntity, type Color, type Layer } from '@opencad/cad-core';

export { aciToRgb };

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
