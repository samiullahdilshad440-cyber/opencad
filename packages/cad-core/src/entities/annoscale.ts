import { mmPerDrawingUnit, parseScale } from '../layout/layouts';
import type { AnnoMeta, CadEntity, TextEntity } from './types';

/** Annotation scale arithmetic shared by commands, the renderer and plotting (see commands/annotation.ts). */

type Vars = { sysvars: Record<string, unknown> };

/** Standard annotation scale list (SCALELISTEDIT's defaults, metric and imperial). */
export const ANNO_SCALES = ['1:1', '1:2', '1:5', '1:10', '1:20', '1:25', '1:50', '1:100', '1:200', '1:500', '1:1000', '2:1', '5:1', '10:1'];

/**
 * Annotation scale as typed ("1:50", "1/4\"=1'-0\"", …) → model units per
 * paper millimetre (1:50 in a mm drawing → 50): the inverse of a viewport's
 * scale, so text sized for paper appears at its paper size in a viewport.
 */
export const parseAnnoScale = (doc: Vars, s: string): number | null => {
  const r = parseScale(doc, s);
  return r ? 1 / r : null;
};
const fmt = (v: number) => String(Math.round(v * 1e6) / 1e6);
/** Label for a scale (mm drawings: "1:50"; others show the paper:model ratio). */
export const scaleName = (doc: Vars, k: number): string => {
  const r = 1 / (k * mmPerDrawingUnit(doc.sysvars.INSUNITS));
  return r <= 1 ? `1:${fmt(1 / r)}` : `${fmt(r)}:1`;
};

export const annoScale = (doc: Vars): number => {
  const v = doc.sysvars.CANNOSCALE;
  return (typeof v === 'string' && parseAnnoScale(doc, v)) || 1 / mmPerDrawingUnit(doc.sysvars.INSUNITS);
};
/** The DIMSCALE dimensions are drawn with: the annotation scale for an annotative dimension style. */
export const dimScale = (doc: Vars): number => {
  if (doc.sysvars.DIMANNO === 1) return annoScale(doc);
  const v = doc.sysvars.DIMSCALE;
  return typeof v === 'number' && v > 0 ? v : 1;
};

export const sameScale = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
export const supportsScale = (e: CadEntity, k: number): boolean => !!e.anno?.scales.some((s) => sameScale(s, k));

export const scaleText = (e: TextEntity, f: number): TextEntity => ({
  ...e, height: e.height * f, ...(e.mtext && { mtext: { ...e.mtext, width: e.mtext.width * f } }),
});

/** An annotative object drawn for scale `k` (which it supports): text resized about its insertion point, dimensions with that scale's pieces. */
export const annoRep = (e: CadEntity, k: number): CadEntity => {
  const a = e.anno;
  if (!a || sameScale(a.at, k)) return e;
  if (e.type === 'TEXT') return { ...scaleText(e, k / a.at), anno: { ...a, at: k } };
  if (e.type === 'INSERT' && a.reps) {
    const key = Object.keys(a.reps).find((s) => sameScale(Number(s), k));
    if (key) return { ...e, entities: a.reps[key]!, anno: { ...a, at: k } };
  }
  return e;
};

/** What to draw for `e` in a view at annotation scale `k`: its representation, itself (not annotative), or null (hidden by ANNOALLVISIBLE = 0). */
export const annoVisible = (doc: Vars, e: CadEntity, k: number): CadEntity | null => {
  if (!e.anno) return e;
  if (supportsScale(e, k)) return annoRep(e, k);
  return doc.sysvars.ANNOALLVISIBLE === 0 ? null : e;
};

/** Make new text annotative when the text style is: `height` is the paper height. */
export const annotativeText = (doc: Vars, height: number): { height: number; anno?: AnnoMeta } => {
  if (doc.sysvars.ANNOTEXT !== 1) return { height };
  const k = annoScale(doc);
  return { height: height * k, anno: { scales: [k], at: k } };
};

