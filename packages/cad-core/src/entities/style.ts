import type { CadEntity, Color, Layer } from './types';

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

/** Effective color after ByLayer/ByBlock resolution. */
export const effectiveColor = (e: CadEntity, layers: Map<string, Layer>): Color => {
  const c = e.color;
  if (c.kind === 'aci' && (c.index === 256 || c.index === 0)) return layers.get(e.layer)?.color ?? { kind: 'aci', index: 7 };
  return c;
};

/** RGB of a color. ACI 7 is white on dark backgrounds; the GPU flips it to black on paper. */
export const colorRgb = (c: Color): [number, number, number] => (c.kind === 'rgb' ? [c.r, c.g, c.b] : aciToRgb(c.index));

/** Marks ACI 7 so the shader can invert it on light backgrounds (paper, light visual styles). */
export const isAci7 = (c: Color): boolean => c.kind === 'aci' && c.index === 7;

/** Effective lineweight in 1/100 mm (Default → 25, like LWDEFAULT). */
export const effectiveLineweight = (e: CadEntity, layers: Map<string, Layer>): number => {
  let lw = e.lineweight;
  if (lw === -1 || lw === -2) lw = layers.get(e.layer)?.lineweight ?? -3;
  return lw < 0 ? 25 : lw;
};

/** Effective transparency 0..90 (percent). */
export const effectiveTransparency = (e: CadEntity, layers: Map<string, Layer>): number => {
  const t = e.transparency;
  return t < 0 ? (layers.get(e.layer)?.transparency ?? 0) : t;
};

/**
 * Linetype dash patterns from the open acadiso.lin definitions (millimetres;
 * positive = dash, negative = gap). Index 0 is Continuous. The fragment
 * shader walks these using the distance along the curve, so a pattern flows
 * continuously around polylines and arcs, scaled by LTSCALE.
 */
export const LINETYPES: { name: string; pattern: number[] }[] = [
  { name: 'Continuous', pattern: [] },
  { name: 'DASHED', pattern: [12.7, -6.35] },
  { name: 'HIDDEN', pattern: [6.35, -3.175] },
  { name: 'CENTER', pattern: [31.75, -6.35, 6.35, -6.35] },
  { name: 'PHANTOM', pattern: [31.75, -6.35, 6.35, -6.35, 6.35, -6.35] },
  { name: 'DASHDOT', pattern: [12.7, -6.35, 0.5, -6.35] },
  { name: 'DOT', pattern: [0.5, -6.35] },
  { name: 'DIVIDE', pattern: [12.7, -6.35, 0.5, -6.35, 0.5, -6.35] },
];

/** Effective linetype name after ByLayer/ByBlock resolution. */
export const effectiveLinetype = (e: CadEntity, layers: Map<string, Layer>): string => {
  const n = e.linetype;
  return /^by(layer|block)$/i.test(n) ? (layers.get(e.layer)?.linetype ?? 'Continuous') : n;
};

export const linetypePattern = (name: string): number[] =>
  LINETYPES.find((l) => l.name.toUpperCase() === name.toUpperCase())?.pattern ?? [];

/** Nearest ACI index (1–255) for an RGB color — for formats without true color (DXF R12). */
export const rgbToAci = (r: number, g: number, b: number): number => {
  let best = 7, bestD = Infinity;
  for (let i = 1; i <= 255; i++) {
    const [R, G, B] = aciToRgb(i);
    const d = (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
};
