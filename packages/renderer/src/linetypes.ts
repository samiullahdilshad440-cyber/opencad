import type { CadEntity, Layer } from '@opencad/cad-core';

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

/** Max elements per pattern (shader uniform layout). */
export const PATTERN_SLOTS = 6;

/** Special index: screen-space dashes (selection previews), not a drawing linetype. */
export const LT_SCREEN_DASH = 255;

const INDEX = new Map(LINETYPES.map((l, i) => [l.name.toUpperCase(), i]));

export const linetypeIndex = (e: CadEntity, layers: Map<string, Layer>): number => {
  let name = e.linetype;
  if (/^by(layer|block)$/i.test(name)) name = layers.get(e.layer)?.linetype ?? 'Continuous';
  return INDEX.get(name.toUpperCase()) ?? 0;
};

/** Flattened uniform data: PATTERN_SLOTS floats per linetype + the period of each. */
export const patternUniforms = () => {
  const data = new Float32Array(LINETYPES.length * PATTERN_SLOTS);
  const periods = new Float32Array(LINETYPES.length);
  LINETYPES.forEach((l, i) => {
    l.pattern.slice(0, PATTERN_SLOTS).forEach((v, k) => { data[i * PATTERN_SLOTS + k] = v; });
    periods[i] = l.pattern.reduce((s, v) => s + Math.abs(v), 0);
  });
  return { data, periods };
};
