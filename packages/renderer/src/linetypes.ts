import { LINETYPES, type CadEntity, type Layer } from '@opencad/cad-core';

export { LINETYPES };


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
