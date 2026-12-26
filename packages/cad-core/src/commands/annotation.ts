import { CadDocument } from '../document/CadDocument';
import { annoScale, ANNO_SCALES, parseAnnoScale, sameScale, scaleName, scaleText, supportsScale } from '../entities/annoscale';
import type { AnnoMeta, CadEntity, InsertEntity } from '../entities/types';
import { selectObjects } from './builtins';
import { dimensionPieces } from './dimassoc';
import { isDimension } from './dimgroup';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Annotative scaling. Text, MTEXT and dimensions made with an annotative
 * style (STYLE / DIMSTYLE → Annotative, i.e. ANNOTEXT / DIMANNO = 1) are
 * sized for paper: 2.5 mm text at the current annotation scale CANNOSCALE
 * 1:50 is 125 units tall in model space. Each object lists the scales it
 * supports (OBJECTSCALE); a layout viewport shows it at the size for its own
 * scale, and, with ANNOALLVISIBLE = 0, hides it if it doesn't support that
 * scale. Changing CANNOSCALE resizes every object that supports the new scale
 * (ANNOAUTOSCALE = 1 first adds the scale to all of them).
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;

CadDocument.commitHooks.push((doc) => { if (doc.changedVars.has('CANNOSCALE') || doc.changedVars.has('INSUNITS')) syncAnnotationScale(doc); });
/** Add annotation scale k to an object (dimensions get pieces drawn at that scale). */
const withScale = (doc: CadDocument, e: CadEntity, k: number): CadEntity => {
  const a: AnnoMeta = e.anno ?? { scales: [], at: annoScale(doc) };
  if (a.scales.some((s) => sameScale(s, k))) return e;
  const anno: AnnoMeta = { ...a, scales: [...a.scales, k] };
  if (isDimension(e) && !sameScale(k, a.at)) {
    const r = dimensionPieces(doc, e, e.dim, k);
    if (r) anno.reps = { ...a.reps, [String(k)]: r.entities };
  }
  return { ...e, anno } as CadEntity;
};

/** Switch an annotative object's stored geometry to scale k's representation. */
const switchTo = (e: CadEntity, k: number): CadEntity => {
  const a = e.anno!;
  if (sameScale(a.at, k) || !supportsScale(e, k)) return e;
  if (e.type === 'TEXT') return { ...scaleText(e, k / a.at), anno: { ...a, at: k } };
  if (e.type === 'INSERT') {
    const key = Object.keys(a.reps ?? {}).find((s) => sameScale(Number(s), k));
    if (!key) return e;
    const { [key]: next, ...rest } = a.reps!;
    return { ...e, entities: next!, anno: { ...a, at: k, reps: { ...rest, [String(a.at)]: (e as InsertEntity).entities } } };
  }
  return e;
};

/**
 * Commit hook: after CANNOSCALE changes (CANNOSCALE command, SETVAR, the
 * status bar) every annotative object that supports the new scale is redrawn
 * at it, in the same undo step; with ANNOAUTOSCALE = 1 the scale is added first.
 */
export const syncAnnotationScale = (doc: CadDocument): void => {
  const k = annoScale(doc);
  const auto = doc.sysvars.ANNOAUTOSCALE === 1;
  for (const e of [...doc.entities.values()]) {
    if (!e.anno || sameScale(e.anno.at, k)) continue;
    let next = e;
    if (auto && !supportsScale(next, k) && doc.layerVisible(e)) next = withScale(doc, next, k);
    next = switchTo(next, k);
    if (next !== e) doc.modifyEntity(e.handle, () => next);
  }
};

const canBeAnnotative = (e: CadEntity) => (e.type === 'TEXT' && !e.attdef) || isDimension(e);

function* askScale(ctx: CommandContext, message: string, def?: string): Gen<number | null> {
  const r = yield { type: 'string', message, ...(def && { defaultValue: def }) };
  if (r.kind !== 'string' && r.kind !== 'none') return null;
  const text = r.kind === 'string' ? r.value : def ?? '';
  const k = parseAnnoScale(ctx.doc, text);
  if (k == null) { ctx.print(`"${text}" is not a scale (e.g. 1:50).`); return null; }
  return k;
}

/** CANNOSCALE: the current annotation scale. */
const CANNOSCALE: CommandDefinition = {
  name: 'CANNOSCALE',
  *run(ctx) {
    ctx.print(`Scales: ${ANNO_SCALES.join('  ')}`);
    const k = yield* askScale(ctx, 'Enter new value for CANNOSCALE', scaleName(ctx.doc, annoScale(ctx.doc)));
    if (k == null) return;
    ctx.doc.setSysVar('CANNOSCALE', scaleName(ctx.doc, k));
  },
};

/** OBJECTSCALE: add or remove annotation scales on objects (non-annotative text and dimensions become annotative). */
const OBJECTSCALE: CommandDefinition = {
  name: 'OBJECTSCALE',
  *run(ctx) {
    const hs = yield* selectObjects(ctx, 'Select annotative objects');
    const ents = hs.map((h) => ctx.doc.entities.get(h)).filter((e): e is CadEntity => !!e && canBeAnnotative(e));
    if (!ents.length) { if (hs.length) ctx.print('No text or dimensions selected.'); return; }
    const k = yield { type: 'keyword', message: 'Enter an option', keywords: ['Add', 'Delete', '?'], defaultValue: 'Add' };
    const opt = k.kind === 'keyword' ? k.value : k.kind === 'none' ? 'Add' : null;
    if (!opt) return;
    if (opt === '?') {
      for (const e of ents) ctx.print(`  ${e.type === 'TEXT' ? 'Text' : 'Dimension'} ${e.handle}: ${e.anno ? e.anno.scales.map((x) => scaleName(ctx.doc, x)).join(', ') : 'not annotative'}`);
      return;
    }
    const s = yield* askScale(ctx, `Enter scale to ${opt === 'Add' ? 'add' : 'delete'}`, scaleName(ctx.doc, annoScale(ctx.doc)));
    if (s == null) return;
    let n = 0;
    ctx.doc.batch(() => {
      for (const e of ents) {
        if (opt === 'Add') {
          const next = withScale(ctx.doc, e, s);
          if (next !== e) { ctx.doc.modifyEntity(e.handle, () => next); n++; }
          continue;
        }
        const a = e.anno;
        if (!a || !supportsScale(e, s)) continue;
        if (a.scales.length === 1) { ctx.print(`${e.handle}: an annotative object keeps at least one scale.`); continue; }
        const scales = a.scales.filter((x) => !sameScale(x, s));
        let next = sameScale(a.at, s) ? switchTo(e, scales[0]!) : e;
        const reps = Object.fromEntries(Object.entries(next.anno!.reps ?? {}).filter(([key]) => !sameScale(Number(key), s)));
        next = { ...next, anno: { ...next.anno!, scales, ...(Object.keys(reps).length ? { reps } : { reps: undefined }) } } as CadEntity;
        if (!next.anno!.reps) delete next.anno!.reps;
        ctx.doc.modifyEntity(e.handle, () => next);
        n++;
      }
    });
    ctx.print(`${n} object${n === 1 ? '' : 's'} updated.`);
  },
};

/** ANNORESET-style list: ANNOTATIVE reports the annotation settings. */
const ANNOSTATUS: CommandDefinition = {
  name: 'ANNOSTATUS',
  noUndo: true,
  *run(ctx) {
    const sv = ctx.doc.sysvars;
    const n = [...ctx.doc.entities.values()].filter((e) => e.anno).length;
    ctx.print(`CANNOSCALE ${scaleName(ctx.doc, annoScale(ctx.doc))}   annotative text style ${sv.ANNOTEXT === 1 ? 'on' : 'off'}   annotative dimension style ${sv.DIMANNO === 1 ? 'on' : 'off'}`);
    ctx.print(`ANNOALLVISIBLE ${sv.ANNOALLVISIBLE === 0 ? 0 : 1}   ANNOAUTOSCALE ${sv.ANNOAUTOSCALE === 1 ? 1 : 0}   ${n} annotative object${n === 1 ? '' : 's'}`);
  },
};

const toggleVar = (name: string, message: string): CommandDefinition => ({
  name,
  *run(ctx) {
    const r = yield { type: 'integer', message, defaultValue: name === 'ANNOALLVISIBLE' ? (ctx.doc.sysvars[name] === 0 ? 0 : 1) : ctx.doc.sysvars[name] === 1 ? 1 : 0 };
    if (r.kind !== 'number') return;
    if (r.value !== 0 && r.value !== 1) { ctx.print('Enter 0 or 1.'); return; }
    ctx.doc.setSysVar(name, r.value);
  },
});

export const ANNOTATION_COMMANDS: CommandDefinition[] = [
  CANNOSCALE, OBJECTSCALE, ANNOSTATUS,
  toggleVar('ANNOALLVISIBLE', 'Show annotative objects that do not support the current scale? (1 = yes, 0 = no)'),
  toggleVar('ANNOAUTOSCALE', 'Add the new scale to annotative objects when CANNOSCALE changes? (1 = yes, 0 = no)'),
];
