import { transformEntity } from '../entities/geometry';
import { LINETYPES } from '../entities/style';
import type { CadEntity, EntityGeometry } from '../entities/types';
import { translation } from '../math/affine';
import { OsnapMode } from '../osnap/osnap';
import { fmtLen } from './annotate';
import { isPoint, selectObjects } from './builtins';
import type { CommandContext, CommandDefinition } from './types';

/**
 * Settings, clipboard and housekeeping commands. Commands with a dialog in
 * the web app (OSNAP, DSETTINGS, OPTIONS, UCSMAN, LINETYPE, LWEIGHT, STYLE,
 * DIMSTYLE) open it through host.openPanel; their dash forms (-OSNAP,
 * -LINETYPE…) and hosts without dialogs use the command line.
 */

const OSNAP_NAMES: [string, number][] = [
  ['END', OsnapMode.END], ['MID', OsnapMode.MID], ['CEN', OsnapMode.CEN], ['GCE', OsnapMode.GCE], ['NOD', OsnapMode.NOD],
  ['QUA', OsnapMode.QUA], ['INT', OsnapMode.INT], ['EXT', OsnapMode.EXT], ['INS', OsnapMode.INS], ['PER', OsnapMode.PER],
  ['TAN', OsnapMode.TAN], ['NEA', OsnapMode.NEA], ['APP', OsnapMode.APP], ['PAR', OsnapMode.PAR],
];
export const osnapModeNames = (mode: number) => OSNAP_NAMES.filter(([, b]) => mode & b).map(([n]) => n);

/** "END,MID,CEN" → OSMODE bits. NONE/OFF → 0. Null on an unknown name. */
export const parseOsnapList = (text: string): number | null => {
  let m = 0;
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const n = raw.toUpperCase().slice(0, 3);
    if (n === 'NON' || n === 'OFF') return 0;
    const hit = OSNAP_NAMES.find(([k]) => k === n);
    if (!hit) return null;
    m |= hit[1];
  }
  return m;
};

/** A command that opens a dialog when the host has one, else runs the command-line form. */
const withPanel = (name: string, panel: string, cli: CommandDefinition['run']): CommandDefinition => ({
  name, noUndo: true,
  *run(ctx, opts) {
    if (!opts.dash && ctx.host.openPanel) { ctx.host.openPanel(panel); return; }
    yield* cli(ctx, opts);
  },
});

const osnapCli: CommandDefinition['run'] = function* (ctx) {
  ctx.print(`Current object snap modes: ${osnapModeNames(ctx.doc.sysvars.OSMODE).join(',') || 'None'}`);
  const r = yield { type: 'string', message: 'Enter list of object snap modes', allowNone: true };
  if (r.kind !== 'string' || !r.value.trim()) return;
  const m = parseOsnapList(r.value);
  if (m === null) { ctx.print('Invalid object snap mode list. Use names such as END,MID,CEN,INT,PER,TAN or NONE.'); return; }
  ctx.doc.setSysVar('OSMODE', m, { record: false });
};

const draftingCli: CommandDefinition['run'] = function* (ctx) {
  const sv = ctx.doc.sysvars;
  const r = yield { type: 'keyword', message: 'Enter setting to change', keywords: ['Snap spacing', 'Polar angle', 'Object snaps', 'Aperture', 'Pickbox'], allowNone: true };
  if (r.kind !== 'keyword') return;
  if (r.value === 'Object snaps') { yield* osnapCli(ctx, { dash: true }); return; }
  const cur = r.value === 'Snap spacing' ? sv.SNAPUNIT : r.value === 'Polar angle' ? (sv.POLARANG * 180) / Math.PI : r.value === 'Aperture' ? sv.APERTURE : sv.PICKBOX;
  const v = yield { type: 'distance', message: `Enter new value`, defaultValue: cur };
  if (v.kind !== 'number' || !(v.value > 0)) return;
  if (r.value === 'Snap spacing') ctx.doc.setSysVar('SNAPUNIT', v.value);
  else if (r.value === 'Polar angle') ctx.doc.setSysVar('POLARANG', (v.value * Math.PI) / 180);
  else if (r.value === 'Aperture') ctx.doc.setSysVar('APERTURE', Math.round(Math.min(50, v.value)), { record: false });
  else ctx.doc.setSysVar('PICKBOX', Math.round(Math.min(50, v.value)), { record: false });
};

const linetypeCli: CommandDefinition['run'] = function* (ctx) {
  for (;;) {
    const r = yield { type: 'keyword', message: 'Enter an option', keywords: ['?', 'Load', 'Set'], allowNone: true };
    if (r.kind !== 'keyword') return;
    if (r.value === '?' || r.value === 'Load') {
      for (const l of LINETYPES) ctx.print(`  ${l.name.padEnd(12)} ${l.pattern.length ? l.pattern.map((d) => (d > 0 ? '_'.repeat(Math.max(1, Math.round(d / 3))) : ' '.repeat(Math.max(1, Math.round(-d / 3))))).join('') : '────────'}`);
      if (r.value === 'Load') ctx.print('All standard linetypes are already loaded.');
      continue;
    }
    const n = yield { type: 'string', message: 'Specify linetype name or [?]', defaultValue: (ctx.doc.sysvars.CELTYPE as string | undefined) ?? 'ByLayer' };
    if (n.kind !== 'string') return;
    const name = n.value.trim();
    const hit = /^by(layer|block)$/i.test(name) ? (name.toLowerCase() === 'bylayer' ? 'ByLayer' : 'ByBlock') : LINETYPES.find((l) => l.name.toUpperCase() === name.toUpperCase())?.name;
    if (!hit) { ctx.print(`Linetype ${name} not found. Use ? to list linetypes.`); continue; }
    ctx.doc.setSysVar('CELTYPE', hit);
  }
};

/** Standard lineweights (1/100 mm). */
export const STANDARD_LINEWEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

const lweightCli: CommandDefinition['run'] = function* (ctx) {
  const cur = (ctx.doc.sysvars.CELWEIGHT as number | undefined) ?? -1;
  ctx.print(`Current lineweight: ${cur === -1 ? 'BYLAYER' : cur === -2 ? 'BYBLOCK' : cur === -3 ? 'DEFAULT' : `${(cur / 100).toFixed(2)} mm`}`);
  const r = yield { type: 'string', message: 'Enter default lineweight for new objects in mm or [BYLayer/BYBlock/Default]', allowNone: true };
  if (r.kind !== 'string' || !r.value.trim()) return;
  const t = r.value.trim().toUpperCase();
  let v: number;
  if (t.startsWith('BYL')) v = -1;
  else if (t.startsWith('BYB')) v = -2;
  else if (t.startsWith('D')) v = -3;
  else {
    const mm = Number(t);
    if (!Number.isFinite(mm) || mm < 0) { ctx.print('Invalid lineweight.'); return; }
    // Snap to the nearest standard lineweight, as AutoCAD does.
    v = STANDARD_LINEWEIGHTS.reduce((b, w) => (Math.abs(w - mm * 100) < Math.abs(b - mm * 100) ? w : b), 0);
  }
  ctx.doc.setSysVar('CELWEIGHT', v);
};

const styleCli: CommandDefinition['run'] = function* (ctx) {
  ctx.print('Text style "Standard" (font: sans-serif).');
  const a = yield { type: 'keyword', message: 'Annotative', keywords: ['Yes', 'No'], defaultValue: ctx.doc.sysvars.ANNOTEXT === 1 ? 'Yes' : 'No' };
  if (a.kind === 'keyword') ctx.doc.setSysVar('ANNOTEXT', a.value === 'Yes' ? 1 : 0);
  else if (a.kind !== 'none') return;
  const anno = ctx.doc.sysvars.ANNOTEXT === 1;
  const h = yield { type: 'distance', message: anno ? 'Specify paper text height' : 'Specify height of text', defaultValue: (ctx.doc.sysvars.TEXTSIZE as number) ?? 2.5 };
  if (h.kind === 'number' && h.value > 0) ctx.doc.setSysVar('TEXTSIZE', h.value);
};

export const DIM_VARS: { name: string; label: string; kind: 'length' | 'number' }[] = [
  { name: 'DIMSCALE', label: 'Overall scale', kind: 'number' },
  { name: 'DIMTXT', label: 'Text height', kind: 'length' },
  { name: 'DIMASZ', label: 'Arrow size', kind: 'length' },
  { name: 'DIMTSZ', label: 'Tick size (0 = arrows)', kind: 'length' },
  { name: 'DIMEXO', label: 'Extension line offset', kind: 'length' },
  { name: 'DIMEXE', label: 'Extend beyond dim lines', kind: 'length' },
  { name: 'DIMGAP', label: 'Text offset from dim line', kind: 'length' },
  { name: 'DIMCEN', label: 'Center mark size', kind: 'length' },
];

const dimstyleCli: CommandDefinition['run'] = function* (ctx) {
  ctx.print(`Current dimension style: Standard${ctx.doc.sysvars.DIMANNO === 1 ? '  Annotative: Yes' : ''}`);
  const r = yield { type: 'keyword', message: 'Enter a dimension style option', keywords: ['ANnotative', 'STatus', 'Variables'], defaultValue: 'STatus' };
  if (r.kind !== 'keyword') return;
  if (r.value === 'ANnotative') {
    const a = yield { type: 'keyword', message: 'Make the dimension style annotative', keywords: ['Yes', 'No'], defaultValue: ctx.doc.sysvars.DIMANNO === 1 ? 'Yes' : 'No' };
    if (a.kind === 'keyword') ctx.doc.setSysVar('DIMANNO', a.value === 'Yes' ? 1 : 0);
    return;
  }
  for (const v of DIM_VARS) {
    const val = ctx.doc.sysvars[v.name];
    ctx.print(`${v.name.padEnd(9)} ${String(v.kind === 'length' && typeof val === 'number' ? fmtLen(ctx, val) : val ?? (v.name === 'DIMCEN' ? 2.5 : 0)).padEnd(12)} ${v.label}`);
  }
};

const ucsmanCli: CommandDefinition['run'] = function* (ctx) {
  const o = (ctx.doc.sysvars.UCSORG as { x: number; y: number }) ?? { x: 0, y: 0 };
  const a = (ctx.doc.sysvars.UCSANG as number) ?? 0;
  ctx.print(`Current UCS: origin ${fmtLen(ctx, o.x)},${fmtLen(ctx, o.y)}, X axis ${((a * 180) / Math.PI).toFixed(2)}°. Use UCS to change it.`);
};

const optionsCli: CommandDefinition['run'] = function* (ctx) {
  ctx.print('Options are set in the Options dialog of the web app. From the command line use SETVAR (e.g. PICKBOX, APERTURE).');
};

// ─── Clipboard ─────────────────────────────────────────────────────────────

/** Objects copied with COPYCLIP/CUTCLIP. Hosts may mirror it to the system clipboard. */
export const clipboard = {
  entities: [] as CadEntity[],
  /** Paste base point (COPYBASE); unset = lower-left of the contents. */
  base: undefined as { x: number; y: number } | undefined,
  /** Called after COPYCLIP/CUTCLIP so a host can also write the system clipboard. */
  onCopy: null as ((entities: CadEntity[]) => void) | null,
};

const copyToClipboard = (ctx: CommandContext, hs: string[]) => {
  clipboard.entities = hs.map((h) => structuredClone(ctx.doc.require(h)));
  clipboard.base = undefined;
  clipboard.onCopy?.(clipboard.entities);
};

const COPYCLIP: CommandDefinition = {
  name: 'COPYCLIP', noUndo: true,
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    copyToClipboard(ctx, hs);
    ctx.print(`${hs.length} object${hs.length === 1 ? '' : 's'} copied to the clipboard.`);
  },
};

const CUTCLIP: CommandDefinition = {
  name: 'CUTCLIP',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    copyToClipboard(ctx, hs);
    ctx.doc.batch(() => { for (const h of hs) ctx.doc.deleteEntity(h); });
  },
};

/** Lower-left corner of the clipboard contents (AutoCAD's paste base point). */
const clipBase = () => {
  if (clipboard.base) return clipboard.base;
  let x = Infinity, y = Infinity;
  for (const e of clipboard.entities) {
    const pts: { x: number; y: number }[] =
      e.type === 'LINE' ? [e.start, e.end] : e.type === 'LWPOLYLINE' ? e.vertices
        : 'center' in e ? [{ x: e.center.x - ('radius' in e ? e.radius : 0), y: e.center.y - ('radius' in e ? e.radius : 0) }]
          : 'position' in e ? [e.position] : 'base' in e ? [e.base] : e.type === '3DSOLID' ? [{ x: e.matrix[12]!, y: e.matrix[13]! }] : [];
    for (const p of pts) { x = Math.min(x, p.x); y = Math.min(y, p.y); }
  }
  return Number.isFinite(x) ? { x, y } : { x: 0, y: 0 };
};

const PASTECLIP: CommandDefinition = {
  name: 'PASTECLIP',
  *run(ctx) {
    if (!clipboard.entities.length) { ctx.print('The clipboard is empty. Use COPYCLIP (Ctrl+C) first.'); return; }
    const r = yield { type: 'point', message: 'Specify insertion point' };
    if (!isPoint(r)) return;
    const b = clipBase();
    const m = translation(r.point.x - b.x, r.point.y - b.y);
    ctx.doc.batch(() => {
      for (const e of clipboard.entities) {
        // Paste onto the original layer when it exists here, else the current layer.
        const { handle: _h, ...rest } = transformEntity(e, m);
        const layer = ctx.doc.layers.has(rest.layer) ? rest.layer : ctx.doc.sysvars.CLAYER;
        ctx.doc.addEntity(rest as EntityGeometry, { ...rest, layer });
      }
    });
  },
};

// ─── Housekeeping ──────────────────────────────────────────────────────────

const SELECT: CommandDefinition = {
  name: 'SELECT', noUndo: true,
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    ctx.print(`${hs.length} object${hs.length === 1 ? '' : 's'} in the selection set. Type P at the next "Select objects:" to reuse it.`);
  },
};

/** Layers no object uses (never 0, Defpoints or the current layer). */
/** Every entity in the drawing and in block definitions, block contents included. */
const allEntities = (doc: CommandContext['doc']): CadEntity[] => {
  const out: CadEntity[] = [];
  const walk = (e: CadEntity) => { out.push(e); if (e.type === 'INSERT') e.entities.forEach(walk); };
  for (const e of doc.entities.values()) walk(e);
  for (const b of doc.blocks.values()) b.entities.forEach(walk);
  return out;
};

export const unusedLayers = (ctx: Pick<CommandContext, 'doc'>) => {
  const used = new Set<string>();
  for (const e of allEntities(ctx.doc)) used.add(e.layer);
  return [...ctx.doc.layers.keys()].filter((n) => n !== '0' && n !== 'Defpoints' && n !== ctx.doc.sysvars.CLAYER && !used.has(n));
};

/** Block definitions no reference points at (directly or from another block). */
export const unusedBlocks = (ctx: Pick<CommandContext, 'doc'>) => {
  const used = new Set<string>();
  for (const e of allEntities(ctx.doc)) if (e.type === 'INSERT') used.add(e.block.toUpperCase());
  return [...ctx.doc.blocks.values()].filter((b) => !used.has(b.name.toUpperCase())).map((b) => b.name);
};

const PURGE: CommandDefinition = {
  name: 'PURGE',
  *run(ctx) {
    const blocks = unusedBlocks(ctx);
    if (blocks.length) {
      const r = yield { type: 'keyword', message: `Purge ${blocks.length} unused block${blocks.length === 1 ? '' : 's'} (${blocks.slice(0, 6).join(', ')}${blocks.length > 6 ? '…' : ''})?`, keywords: ['Yes', 'No'], defaultValue: 'Yes' };
      if (r.kind === 'keyword' && r.value === 'Yes') {
        // Removing one block can free another (nesting): repeat until nothing changes.
        let total = 0;
        ctx.doc.batch(() => {
          for (let names = unusedBlocks(ctx); names.length; names = unusedBlocks(ctx)) { for (const n of names) ctx.doc.deleteBlock(n); total += names.length; }
        });
        ctx.print(`${total} block${total === 1 ? '' : 's'} deleted.`);
      } else if (r.kind !== 'keyword') return;
    }
    const names = unusedLayers(ctx);
    if (!names.length) { ctx.print(blocks.length ? 'No unreferenced layers found.' : 'No unreferenced blocks or layers found.'); return; }
    const r = yield { type: 'keyword', message: `Purge ${names.length} unused layer${names.length === 1 ? '' : 's'} (${names.slice(0, 6).join(', ')}${names.length > 6 ? '…' : ''})?`, keywords: ['Yes', 'No'], defaultValue: 'Yes' };
    if (r.kind !== 'keyword' || r.value !== 'Yes') return;
    ctx.doc.batch(() => { for (const n of names) ctx.doc.deleteLayer(n); });
    ctx.print(`${names.length} layer${names.length === 1 ? '' : 's'} deleted.`);
  },
};

const regen = (name: string, msg: string): CommandDefinition => ({
  name, noUndo: true, *run(ctx) { ctx.host.view?.({ type: 'regen' }); ctx.print(msg); },
});

export const SETTINGS_COMMANDS: CommandDefinition[] = [
  withPanel('OSNAP', 'drafting:osnap', osnapCli),
  withPanel('DSETTINGS', 'drafting:snap', draftingCli),
  withPanel('OPTIONS', 'options', optionsCli),
  withPanel('UCSMAN', 'ucs', ucsmanCli),
  withPanel('LINETYPE', 'linetype', linetypeCli),
  withPanel('LWEIGHT', 'lineweight', lweightCli),
  withPanel('STYLE', 'textstyle', styleCli),
  withPanel('DIMSTYLE', 'dimstyle', dimstyleCli),
  COPYCLIP, CUTCLIP, PASTECLIP, SELECT, PURGE,
  regen('REDRAWALL', 'Redrawing all viewports.'), regen('REGENALL', 'Regenerating all viewports.'), regen('REDRAW', 'Redrawing.'),
];
