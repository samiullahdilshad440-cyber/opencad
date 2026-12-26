import { dimScale } from '../entities/annoscale';
import { entityBBox, transformEntity } from '../entities/geometry';
import { ringArea } from '../entities/hatch';
import type { CadEntity, Color, DimMeta, EntityGeometry, Handle, InsertEntity, PolylineVertex } from '../entities/types';
import { compose, rotation, scaling, translation } from '../math/affine';
import { angleOf, dist, type Vec2 } from '../math/vec';
import { drawingGroups } from '../modify/select';
import { linearDimension, fmtLen } from './annotate';
import { alignedDimension, radialDimension } from './annotate2';
import { getDistance, isPoint, selectObjects } from './builtins';
import { formatNumber } from './coords';
import { editValues, hasAttributes } from './attributes';
import { isDimension, nextAnonName } from './dimgroup';
import { clipboard } from './settings';
import { takeErased } from './oops';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Everyday professional drafting tools: ALIGN, OOPS, CHPROP/CHANGE, COLOR,
 * layer shortcuts (LAYISO …), QSELECT, SELECTSIMILAR, FIND, TEXTEDIT,
 * SCALETEXT, OVERKILL, REVCLOUD, GROUP, DIMBASELINE/DIMCONTINUE, CAL, TIME,
 * STATUS, LIMITS, COPYBASE/PASTEBLOCK.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const num = (ctx: CommandContext, k: string, d: number) => { const v = ctx.doc.sysvars[k]; return typeof v === 'number' && Number.isFinite(v) ? v : d; };

// ─── OOPS ────────────────────────────────────────────────────────────────────


const OOPS: CommandDefinition = {
  name: 'OOPS',
  *run(ctx) {
    const list = takeErased(ctx.doc);
    if (!list?.length) { ctx.print('Nothing to restore.'); return; }
    ctx.doc.batch(() => {
      for (const e of list) {
        const { handle: _h, ...rest } = e;
        const layer = ctx.doc.layers.has(rest.layer) ? rest.layer : '0';
        ctx.doc.addEntity(rest as EntityGeometry, { ...rest, layer });
      }
    });
    ctx.print(`${plural(list.length, 'object')} restored.`);
  },
};

// ─── ALIGN ───────────────────────────────────────────────────────────────────

const ALIGN: CommandDefinition = {
  name: 'ALIGN',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const s1 = yield { type: 'point', message: 'Specify first source point' };
    if (!isPoint(s1)) return;
    const d1 = yield { type: 'point', message: 'Specify first destination point', base: s1.point };
    if (!isPoint(d1)) return;
    const s2 = yield { type: 'point', message: 'Specify second source point', allowNone: true };
    let m = translation(d1.point.x - s1.point.x, d1.point.y - s1.point.y);
    if (isPoint(s2)) {
      const d2 = yield { type: 'point', message: 'Specify second destination point', base: s2.point };
      if (!isPoint(d2)) return;
      const ls = dist(s1.point, s2.point), ld = dist(d1.point, d2.point);
      if (ls < 1e-12 || ld < 1e-12) throw new Error('Source and destination points must be different.');
      const k = yield { type: 'keyword', message: 'Scale objects based on alignment points?', keywords: ['Yes', 'No'], defaultValue: 'No' };
      if (k.kind !== 'keyword') return;
      const ang = angleOf(d1.point, d2.point) - angleOf(s1.point, s2.point);
      m = compose(rotation(ang, d1.point), m);
      if (k.value === 'Yes') m = compose(scaling(ld / ls, d1.point), m);
    }
    ctx.doc.batch(() => { for (const h of hs) ctx.doc.modifyEntity(h, (e) => transformEntity(e, m)); });
  },
};

// ─── Colours and property changes ───────────────────────────────────────────

const COLOR_NAMES: Record<string, number> = { RED: 1, YELLOW: 2, GREEN: 3, CYAN: 4, BLUE: 5, MAGENTA: 6, WHITE: 7, BLACK: 7, GRAY: 8, GREY: 8 };

/** "1".."255", a colour name, BYLAYER, BYBLOCK or "r,g,b" (true colour). */
export const parseColor = (text: string): Color | null => {
  const t = text.trim().toUpperCase();
  if (t === 'BYLAYER') return { kind: 'aci', index: 256 };
  if (t === 'BYBLOCK') return { kind: 'aci', index: 0 };
  if (COLOR_NAMES[t]) return { kind: 'aci', index: COLOR_NAMES[t]! };
  const rgb = /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/.exec(t);
  if (rgb) {
    const [r, g, b] = rgb.slice(1).map(Number) as [number, number, number];
    return r <= 255 && g <= 255 && b <= 255 ? { kind: 'rgb', r, g, b } : null;
  }
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= 255 ? { kind: 'aci', index: n } : null;
};
const colorText = (c: Color | undefined) => !c ? 'BYLAYER' : c.kind === 'rgb' ? `${c.r},${c.g},${c.b}` : c.index === 256 ? 'BYLAYER' : c.index === 0 ? 'BYBLOCK' : String(c.index);

function* askColor(ctx: CommandContext, current: Color | undefined): Gen<Color | null> {
  for (;;) {
    const r = yield { type: 'string', message: 'Enter new color [Truecolor (r,g,b)/name/1-255/BYLAYER/BYBLOCK]', defaultValue: colorText(current) };
    if (r.kind !== 'string') return null;
    const c = parseColor(r.value);
    if (c) return c;
    ctx.print('Invalid color. Enter 1-255, a colour name, r,g,b, BYLAYER or BYBLOCK.');
  }
}

const COLOR: CommandDefinition = {
  name: 'COLOR',
  *run(ctx) {
    const c = yield* askColor(ctx, ctx.doc.sysvars.CECOLOR as Color | undefined);
    if (c) ctx.doc.setSysVar('CECOLOR', c);
  },
};

function* changeProperties(ctx: CommandContext, hs: Handle[]): Gen<void> {
  const first = ctx.doc.require(hs[0]!);
  for (;;) {
    const k = yield { type: 'keyword', message: 'Enter property to change', keywords: ['Color', 'LAyer', 'LType', 'ltScale', 'LWeight', 'TRansparency'], allowNone: true };
    if (k.kind !== 'keyword') return;
    let patch: Partial<CadEntity> | null = null;
    switch (k.value) {
      case 'Color': { const c = yield* askColor(ctx, first.color); if (c) patch = { color: c }; break; }
      case 'LAyer': {
        const r = yield { type: 'string', message: 'Enter new layer name', defaultValue: first.layer };
        if (r.kind !== 'string') break;
        const name = [...ctx.doc.layers.keys()].find((n) => n.toUpperCase() === r.value.trim().toUpperCase());
        if (!name) { ctx.print(`Cannot find layer "${r.value.trim()}".`); break; }
        patch = { layer: name };
        break;
      }
      case 'LType': {
        const r = yield { type: 'string', message: 'Enter new linetype name', defaultValue: first.linetype };
        if (r.kind === 'string' && r.value.trim()) patch = { linetype: /^bylayer$/i.test(r.value.trim()) ? 'ByLayer' : /^byblock$/i.test(r.value.trim()) ? 'ByBlock' : r.value.trim().toUpperCase() };
        break;
      }
      case 'ltScale': ctx.print('Linetype scale is set for the whole drawing with LTSCALE.'); break;
      case 'LWeight': {
        const r = yield { type: 'string', message: 'Enter new lineweight (mm) or [BYLAYER/BYBLOCK/Default]', defaultValue: 'BYLAYER' };
        if (r.kind !== 'string') break;
        const t = r.value.trim().toUpperCase();
        const lw = t === 'BYLAYER' ? -1 : t === 'BYBLOCK' ? -2 : t.startsWith('D') ? -3 : Math.round(Number(t) * 100);
        if (Number.isFinite(lw) && lw >= -3 && lw <= 211) patch = { lineweight: lw }; else ctx.print('Invalid lineweight.');
        break;
      }
      case 'TRansparency': {
        const r = yield { type: 'string', message: 'Enter transparency value (0-90) or BYLAYER', defaultValue: 'BYLAYER' };
        if (r.kind !== 'string') break;
        const v = /^bylayer$/i.test(r.value.trim()) ? -1 : Number(r.value);
        if (v === -1 || (v >= 0 && v <= 90)) patch = { transparency: v }; else ctx.print('Requires 0 to 90.');
        break;
      }
    }
    if (patch) {
      const p = patch;
      let locked = 0;
      ctx.doc.batch(() => {
        for (const h of hs) {
          try { ctx.doc.modifyEntity(h, (e) => ({ ...e, ...p }) as CadEntity); } catch { locked++; }
        }
      });
      if (locked) ctx.print(`${plural(locked, 'object')} on locked layers not changed.`);
    }
  }
}

const CHPROP: CommandDefinition = {
  name: 'CHPROP',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (hs.length) yield* changeProperties(ctx, hs);
  },
};

/** CHANGE: change point (line ends, circle radius, text position) or properties. */
const CHANGE: CommandDefinition = {
  name: 'CHANGE',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const r = yield { type: 'point', message: 'Specify change point', keywords: ['Properties'] };
    if (r.kind === 'keyword') { yield* changeProperties(ctx, hs); return; }
    if (!isPoint(r)) return;
    const p = r.point;
    ctx.doc.batch(() => {
      for (const h of hs) {
        ctx.doc.modifyEntity(h, (e) => {
          if (e.type === 'LINE') return dist(e.start, p) < dist(e.end, p) ? { ...e, start: p } : { ...e, end: p };
          if (e.type === 'CIRCLE') return { ...e, radius: Math.max(1e-9, dist(e.center, p)) };
          if (e.type === 'TEXT') return { ...e, position: p };
          return e;
        });
      }
    });
  },
};

// ─── Layer shortcuts ─────────────────────────────────────────────────────────

const layersOf = (ctx: CommandContext, hs: Handle[]) => [...new Set(hs.map((h) => ctx.doc.require(h).layer))];

/** Objects picked one at a time (AutoCAD's layer tools work by picking). */
function* pickLayers(ctx: CommandContext, message: string): Gen<string[]> {
  const hs = yield* selectObjects(ctx, message);
  return layersOf(ctx, hs);
}

const LAYISO: CommandDefinition = {
  name: 'LAYISO',
  *run(ctx) {
    const keep = yield* pickLayers(ctx, 'Select objects on the layer(s) to be isolated');
    if (!keep.length) return;
    const turnedOff: string[] = [];
    ctx.doc.batch(() => {
      for (const l of ctx.doc.layers.values()) {
        if (!keep.includes(l.name) && l.on) { ctx.doc.modifyLayer(l.name, { on: false }); turnedOff.push(l.name); }
      }
      if (!keep.includes(ctx.doc.sysvars.CLAYER)) ctx.doc.setSysVar('CLAYER', keep[0]!);
      ctx.doc.setSysVar('_LAYISO', turnedOff);
    });
    ctx.print(`${keep.length === 1 ? `Layer "${keep[0]}" has` : `${keep.length} layers have`} been isolated.`);
  },
};

const LAYUNISO: CommandDefinition = {
  name: 'LAYUNISO',
  *run(ctx) {
    const list = ctx.doc.sysvars._LAYISO;
    if (!Array.isArray(list) || !list.length) { ctx.print('No isolated layers to restore (run LAYISO first).'); return; }
    ctx.doc.batch(() => {
      for (const n of list as string[]) if (ctx.doc.layers.has(n)) ctx.doc.modifyLayer(n, { on: true });
      ctx.doc.setSysVar('_LAYISO', []);
    });
    ctx.print('Layers isolated by LAYISO have been restored.');
  },
};

const layerTool = (name: string, message: string, patch: (cur: boolean) => Record<string, boolean>, verb: string, done: string, guardCurrent = false): CommandDefinition => ({
  name,
  *run(ctx) {
    for (;;) {
      const r = yield { type: 'entity', message, allowNone: true };
      if (r.kind !== 'entity') return;
      const layer = ctx.doc.require(r.handle).layer;
      if (guardCurrent && layer === ctx.doc.sysvars.CLAYER) { ctx.print(`Cannot ${verb} the current layer "${layer}".`); continue; }
      ctx.doc.modifyLayer(layer, patch(true));
      ctx.print(`Layer "${layer}" has been ${done}.`);
    }
  },
});

const allLayers = (name: string, patch: Record<string, boolean>, msg: string): CommandDefinition => ({
  name,
  *run(ctx) {
    ctx.doc.batch(() => { for (const l of ctx.doc.layers.values()) ctx.doc.modifyLayer(l.name, patch); });
    ctx.print(msg);
  },
});

const LAYMCUR: CommandDefinition = {
  name: 'LAYMCUR',
  *run(ctx) {
    const r = yield { type: 'entity', message: 'Select object whose layer will become current' };
    if (r.kind !== 'entity') return;
    const layer = ctx.doc.require(r.handle).layer;
    ctx.doc.setSysVar('CLAYER', layer);
    ctx.print(`${layer} is now the current layer.`);
  },
};

const LAYMCH: CommandDefinition = {
  name: 'LAYMCH',
  *run(ctx) {
    const hs = yield* selectObjects(ctx, 'Select objects to be changed');
    if (!hs.length) return;
    const r = yield { type: 'entity', message: 'Select object on destination layer', keywords: ['Name'] };
    let layer: string | undefined;
    if (r.kind === 'keyword') {
      const n = yield { type: 'string', message: 'Enter layer name' };
      if (n.kind === 'string') layer = [...ctx.doc.layers.keys()].find((k) => k.toUpperCase() === n.value.trim().toUpperCase());
    } else if (r.kind === 'entity') layer = ctx.doc.require(r.handle).layer;
    if (!layer) { ctx.print('Layer not found.'); return; }
    const l = layer;
    ctx.doc.batch(() => { for (const h of hs) ctx.doc.modifyEntity(h, (e) => ({ ...e, layer: l })); });
    ctx.print(`${plural(hs.length, 'object')} changed to layer "${l}".`);
  },
};

const LAYCUR: CommandDefinition = {
  name: 'LAYCUR',
  *run(ctx) {
    const hs = yield* selectObjects(ctx, 'Select objects to be changed to the current layer');
    const l = ctx.doc.sysvars.CLAYER;
    ctx.doc.batch(() => { for (const h of hs) ctx.doc.modifyEntity(h, (e) => ({ ...e, layer: l })); });
    if (hs.length) ctx.print(`${plural(hs.length, 'object')} changed to layer "${l}" (the current layer).`);
  },
};

const LAYDEL: CommandDefinition = {
  name: 'LAYDEL',
  *run(ctx) {
    const r = yield { type: 'entity', message: 'Select object on layer to delete', keywords: ['Name'] };
    let layer: string | undefined;
    if (r.kind === 'keyword') {
      const n = yield { type: 'string', message: 'Enter layer name' };
      if (n.kind === 'string') layer = [...ctx.doc.layers.keys()].find((k) => k.toUpperCase() === n.value.trim().toUpperCase());
    } else if (r.kind === 'entity') layer = ctx.doc.require(r.handle).layer;
    if (!layer) { ctx.print('Layer not found.'); return; }
    if (layer === '0' || layer === ctx.doc.sysvars.CLAYER) { ctx.print(`Cannot delete layer "${layer}" (layer 0 and the current layer are protected).`); return; }
    const objs = [...ctx.doc.entities.values()].filter((e) => e.layer === layer);
    const k = yield { type: 'keyword', message: `Delete layer "${layer}" and its ${plural(objs.length, 'object')}?`, keywords: ['Yes', 'No'], defaultValue: 'No' };
    if (k.kind !== 'keyword' || k.value !== 'Yes') return;
    const l = layer;
    ctx.doc.batch(() => {
      for (const e of objs) { if (ctx.doc.layers.get(l)?.locked) ctx.doc.modifyLayer(l, { locked: false }); ctx.doc.deleteEntity(e.handle); }
      ctx.doc.deleteLayer(l);
    });
    ctx.print(`Deleted layer "${l}".`);
  },
};

// ─── Selection tools ─────────────────────────────────────────────────────────

const glob = (pattern: string) => new RegExp(`^${pattern.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/#/g, '\\d')}$`, 'i');

/** QSELECT at the command line: object type, then a property filter. */
const QSELECT: CommandDefinition = {
  name: 'QSELECT', noUndo: true,
  *run(ctx) {
    const t = yield { type: 'string', message: 'Enter object type (LINE, CIRCLE, TEXT, DIMENSION … or * for all)', defaultValue: '*' };
    if (t.kind !== 'string') return;
    const type = t.value.trim().toUpperCase() || '*';
    const prop = yield { type: 'keyword', message: 'Filter by property', keywords: ['Layer', 'Color', 'Linetype', 'None'], defaultValue: 'None' };
    if (prop.kind !== 'keyword') return;
    let test: (e: CadEntity) => boolean = () => true;
    if (prop.value !== 'None') {
      const op = yield { type: 'keyword', message: 'Operator', keywords: ['Equals', 'Not equal'], defaultValue: 'Equals' };
      if (op.kind !== 'keyword') return;
      const v = yield { type: 'string', message: `Enter ${prop.value.toLowerCase()} value (wildcards * ? allowed)` };
      if (v.kind !== 'string') return;
      const neg = op.value === 'Not equal';
      if (prop.value === 'Color') {
        const c = parseColor(v.value);
        if (!c) { ctx.print('Invalid color.'); return; }
        test = (e) => (colorText(e.color) === colorText(c)) !== neg;
      } else {
        const re = glob(v.value);
        test = (e) => re.test(prop.value === 'Layer' ? e.layer : e.linetype) !== neg;
      }
    }
    const typeOk = (e: CadEntity) => type === '*' || (type === 'DIMENSION' ? isDimension(e) : type === 'BLOCK' || type === 'INSERT' ? e.type === 'INSERT' && !isDimension(e)
      : type === 'POLYLINE' || type === 'PLINE' ? e.type === 'LWPOLYLINE' : e.type === type);
    const hs = [...ctx.doc.entities.values()].filter((e) => ctx.doc.isSelectable(e) && typeOk(e) && test(e)).map((e) => e.handle);
    ctx.setPickfirst?.(hs);
    ctx.setPreviousSelection(hs);
    ctx.print(`${plural(hs.length, 'item')} selected.`);
  },
};

const SELECTSIMILAR: CommandDefinition = {
  name: 'SELECTSIMILAR', noUndo: true,
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const keys = new Set(hs.map((h) => { const e = ctx.doc.require(h); return `${isDimension(e) ? 'DIM' : e.type === 'INSERT' ? `INSERT:${e.block}` : e.type}|${e.layer}`; }));
    const out = [...ctx.doc.entities.values()].filter((e) => ctx.doc.isSelectable(e)
      && keys.has(`${isDimension(e) ? 'DIM' : e.type === 'INSERT' ? `INSERT:${e.block}` : e.type}|${e.layer}`)).map((e) => e.handle);
    ctx.setPickfirst?.(out);
    ctx.setPreviousSelection(out);
    ctx.print(`${plural(out.length, 'similar object')} selected (same type and layer).`);
  },
};

// ─── Text tools ──────────────────────────────────────────────────────────────

const FIND: CommandDefinition = {
  name: 'FIND',
  *run(ctx) {
    const f = yield { type: 'string', message: 'Enter text to find' };
    if (f.kind !== 'string' || !f.value) return;
    const r = yield { type: 'string', message: 'Enter replacement text, or press Enter to only find', allowNone: true };
    const needle = f.value.toLowerCase();
    const hits = [...ctx.doc.entities.values()].filter((e) => e.type === 'TEXT' && e.value.toLowerCase().includes(needle) && ctx.doc.isSelectable(e));
    if (!hits.length) { ctx.print(`"${f.value}" was not found.`); return; }
    if (r.kind === 'string') {
      const re = new RegExp(f.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      ctx.doc.batch(() => { for (const e of hits) ctx.doc.modifyEntity(e.handle, (t) => (t.type === 'TEXT' ? { ...t, value: t.value.replace(re, r.value) } : t)); });
      ctx.print(`${plural(hits.length, 'text object')} changed.`);
    } else {
      ctx.setPickfirst?.(hits.map((e) => e.handle));
      ctx.print(`${plural(hits.length, 'text object')} found and selected.`);
    }
  },
};

/** Rebuild a dimension with new text (TEXTEDIT on a dimension). <> stands for the measured value. */
const redoDimension = (ctx: CommandContext, e: InsertEntity & { dim: DimMeta }, text: string | undefined): boolean => {
  const d = e.dim;
  const measured = d.value !== undefined ? fmtLen(ctx, d.value) : '';
  const value = text === undefined ? undefined : text.replace(/<>/g, measured);
  const props = { layer: e.layer, color: e.color };
  const keepLayer = ctx.doc.sysvars.CLAYER;
  let ok = true;
  ctx.doc.batch(() => {
    ctx.doc.deleteEntity(e.handle);
    if (ctx.doc.layers.has(props.layer)) ctx.doc.sysvars.CLAYER = props.layer;
    try {
      if (d.kind === 'linear' && d.p1 && d.p2 && d.loc) linearDimension(ctx, d.p1, d.p2, d.loc, d.vertical ? 'vertical' : 'horizontal', value);
      else if (d.kind === 'aligned' && d.p1 && d.p2 && d.loc) alignedDimension(ctx, d.p1, d.p2, d.loc, value);
      else if ((d.kind === 'radial' || d.kind === 'diameter') && d.p1 && d.loc && d.value !== undefined) radialDimension(ctx, d.p1, d.kind === 'diameter' ? d.value / 2 : d.value, d.loc, d.kind === 'diameter', value);
      else ok = false;
    } finally { ctx.doc.sysvars.CLAYER = keepLayer; }
    if (!ok) throw new Error('This kind of dimension keeps its text; use EXPLODE and edit the text instead.');
  });
  return ok;
};

const TEXTEDIT: CommandDefinition = {
  name: 'TEXTEDIT',
  *run(ctx) {
    for (;;) {
      const r = yield { type: 'entity', message: 'Select an annotation object', keywords: ['Undo'], allowNone: true };
      if (r.kind !== 'entity') return;
      const e = ctx.doc.require(r.handle);
      if (e.type === 'TEXT' && e.attdef) {
        // An attribute definition: edit its tag, prompt and default (the Edit Attribute Definition dialog).
        const d = e.attdef;
        const tag = yield { type: 'string', message: 'Tag', defaultValue: d.tag };
        if (tag.kind !== 'string') continue;
        const prompt = yield { type: 'string', message: 'Prompt', defaultValue: d.prompt, allowNone: true };
        if (prompt.kind !== 'string' && prompt.kind !== 'none') continue;
        const def = yield { type: 'string', message: 'Default', defaultValue: d.default, allowNone: true };
        if (def.kind !== 'string' && def.kind !== 'none') continue;
        const t = tag.value.trim().toUpperCase() || d.tag;
        ctx.doc.modifyEntity(e.handle, (x) => (x.type === 'TEXT' ? {
          ...x, value: t, attdef: { ...d, tag: t, prompt: prompt.kind === 'string' ? prompt.value : d.prompt, default: def.kind === 'string' ? def.value : d.default },
        } : x));
      } else if (hasAttributes(e)) {
        if (ctx.host.editAttributes) { ctx.host.editAttributes(e.handle); return; }
        yield* editValues(ctx, e as InsertEntity);
      } else if (e.type === 'TEXT' && e.mtext) {
        if (ctx.host.editText) { ctx.host.editText(e.handle); return; }
        const t = yield { type: 'string', message: 'Enter new text (\\P = new paragraph)', defaultValue: e.value.replace(/\n/g, '\\P') };
        if (t.kind === 'string' && t.value.trim()) ctx.doc.modifyEntity(e.handle, (x) => (x.type === 'TEXT' ? { ...x, value: t.value.replace(/\\P/g, '\n') } : x));
      } else if (e.type === 'TEXT') {
        const t = yield { type: 'string', message: 'Enter new text', defaultValue: e.value };
        if (t.kind === 'string' && t.value.trim()) ctx.doc.modifyEntity(e.handle, (x) => (x.type === 'TEXT' ? { ...x, value: t.value } : x));
      } else if (isDimension(e)) {
        const t = yield { type: 'string', message: 'Enter dimension text (<> = measured value, . = reset)', defaultValue: e.dim.text ?? '<>' };
        if (t.kind !== 'string') continue;
        try { redoDimension(ctx, e, t.value.trim() === '.' || t.value.trim() === '<>' ? undefined : t.value); } catch (err) { ctx.print((err as Error).message); }
      } else ctx.print('Select a text, attribute or dimension object.');
    }
  },
};

const SCALETEXT: CommandDefinition = {
  name: 'SCALETEXT',
  *run(ctx) {
    const hs = (yield* selectObjects(ctx)).filter((h) => ctx.doc.require(h).type === 'TEXT');
    if (!hs.length) { ctx.print('No text objects selected.'); return; }
    const k = yield { type: 'keyword', message: 'Specify new height or', keywords: ['Height', 'Scale factor'], defaultValue: 'Height' };
    if (k.kind !== 'keyword') return;
    const v = yield* getDistance(k.value === 'Height' ? 'Specify new model height' : 'Specify scale factor', undefined, k.value === 'Height' ? num(ctx, 'TEXTSIZE', 2.5) : 1);
    if (v === null || !(v > 0)) return;
    ctx.doc.batch(() => {
      for (const h of hs) ctx.doc.modifyEntity(h, (e) => (e.type === 'TEXT' ? { ...e, height: k.value === 'Height' ? v : e.height * v } : e));
    });
    ctx.print(`${plural(hs.length, 'object')} changed.`);
  },
};

// ─── OVERKILL ────────────────────────────────────────────────────────────────

/** Geometry key (rounded) so duplicates on the same layer collapse. */
const geomKey = (e: CadEntity, tol: number): string => {
  const r = (v: unknown): unknown => typeof v === 'number' ? Math.round(v / tol) : Array.isArray(v) ? v.map(r) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, r(x)])) : v;
  const { handle: _h, ...rest } = e;
  if (e.type === 'LINE') {
    // Same segment drawn in either direction.
    const [a, b] = [e.start, e.end].sort((p, q) => p.x - q.x || p.y - q.y);
    return JSON.stringify(r({ ...rest, start: a, end: b }));
  }
  return JSON.stringify(r(rest));
};

const OVERKILL: CommandDefinition = {
  name: 'OVERKILL',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const tol = 1e-6;
    const seen = new Map<string, Handle>();
    const dupes: Handle[] = [];
    for (const h of hs) {
      const k = geomKey(ctx.doc.require(h), tol);
      if (seen.has(k)) dupes.push(h); else seen.set(k, h);
    }
    // Overlapping collinear lines on the same layer merge into one.
    const lines = hs.filter((h) => !dupes.includes(h)).map((h) => ctx.doc.require(h)).filter((e): e is Extract<CadEntity, { type: 'LINE' }> => e.type === 'LINE');
    const merged: Handle[] = [];
    const updates = new Map<Handle, { start: Vec2; end: Vec2 }>();
    for (let i = 0; i < lines.length; i++) {
      const a = lines[i]!;
      if (merged.includes(a.handle)) continue;
      let s = updates.get(a.handle) ?? { start: a.start, end: a.end };
      for (let j = i + 1; j < lines.length; j++) {
        const b = lines[j]!;
        if (merged.includes(b.handle) || b.layer !== a.layer) continue;
        const d = { x: s.end.x - s.start.x, y: s.end.y - s.start.y }, L = Math.hypot(d.x, d.y);
        if (L < 1e-12) break;
        const u = { x: d.x / L, y: d.y / L };
        const off = (p: Vec2) => Math.abs((p.x - s.start.x) * u.y - (p.y - s.start.y) * u.x);
        if (off(b.start) > 1e-6 || off(b.end) > 1e-6) continue;
        const t = (p: Vec2) => (p.x - s.start.x) * u.x + (p.y - s.start.y) * u.y;
        const t0 = Math.min(t(b.start), t(b.end)), t1 = Math.max(t(b.start), t(b.end));
        if (t1 < -1e-9 || t0 > L + 1e-9) continue; // separate, not overlapping or touching
        const lo = Math.min(0, t0), hi = Math.max(L, t1);
        s = { start: { x: s.start.x + u.x * lo, y: s.start.y + u.y * lo }, end: { x: s.start.x + u.x * hi, y: s.start.y + u.y * hi } };
        updates.set(a.handle, s);
        merged.push(b.handle);
      }
    }
    ctx.doc.batch(() => {
      for (const h of [...dupes, ...merged]) ctx.doc.deleteEntity(h);
      for (const [h, s] of updates) ctx.doc.modifyEntity(h, (e) => ({ ...e, ...s }));
    });
    ctx.print(`${plural(dupes.length + merged.length, 'duplicate')} deleted${merged.length ? ` (${merged.length} overlapping line${merged.length === 1 ? '' : 's'} merged)` : ''}.`);
  },
};

// ─── REVCLOUD ────────────────────────────────────────────────────────────────

/** Revision cloud along a closed outline: arcs of about `arc` length, bulging outward. */
export const cloudVertices = (outline: Vec2[], arc: number): PolylineVertex[] => {
  const ccw = ringArea(outline) > 0;
  const out: PolylineVertex[] = [];
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    const n = Math.max(1, Math.round(dist(a, b) / arc));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, bulge: ccw ? 0.5 : -0.5 });
  });
  return out;
};

const REVCLOUD: CommandDefinition = {
  name: 'REVCLOUD',
  *run(ctx) {
    let arc = num(ctx, '_REVARC', 0) || Math.max(1, num(ctx, 'TEXTSIZE', 2.5) * 6);
    for (;;) {
      ctx.print(`Minimum arc length: ${formatNumber(arc)}   Style: Normal   Type: Rectangular`);
      const r = yield { type: 'point', message: 'Specify first corner point', keywords: ['Arc length', 'Object', 'Rectangular', 'Polygonal'], defaultValue: 'Object' };
      if (r.kind === 'keyword' && r.value === 'Arc length') {
        const a = yield* getDistance('Specify approximate arc length', undefined, arc);
        if (a !== null && a > 0) { arc = a; ctx.doc.sysvars._REVARC = a; }
        continue;
      }
      let outline: Vec2[] | null = null;
      let replace: Handle | null = null;
      if (isPoint(r)) {
        const b = yield { type: 'point', message: 'Specify opposite corner', base: r.point };
        if (!isPoint(b)) return;
        const p = r.point, q = b.point;
        outline = [p, { x: q.x, y: p.y }, q, { x: p.x, y: q.y }];
      } else if (r.kind === 'keyword' && r.value === 'Polygonal') {
        const pts: Vec2[] = [];
        for (;;) {
          const p = yield { type: 'point', message: pts.length ? 'Specify next point' : 'Specify start point', ...(pts.length && { base: pts.at(-1)! }), allowNone: true };
          if (!isPoint(p)) break;
          pts.push(p.point);
        }
        if (pts.length < 3) { ctx.print('A polygonal cloud needs at least 3 points.'); return; }
        outline = pts;
      } else if ((r.kind === 'keyword' && r.value === 'Object') || r.kind === 'string') {
        const o = yield { type: 'entity', message: 'Select object' };
        if (o.kind !== 'entity') return;
        const e = ctx.doc.require(o.handle);
        if (e.type === 'CIRCLE') outline = Array.from({ length: 48 }, (_, i) => ({ x: e.center.x + e.radius * Math.cos((i * Math.PI) / 24), y: e.center.y + e.radius * Math.sin((i * Math.PI) / 24) }));
        else if (e.type === 'LWPOLYLINE' && e.closed) outline = e.vertices.map((v) => ({ x: v.x, y: v.y }));
        else { ctx.print('Select a closed polyline, rectangle, polygon or circle.'); continue; }
        const k = yield { type: 'keyword', message: 'Erase source object?', keywords: ['Yes', 'No'], defaultValue: 'No' };
        if (k.kind === 'keyword' && k.value === 'Yes') replace = e.handle;
      } else if (r.kind === 'keyword') continue;
      else return;
      if (!outline) return;
      const verts = cloudVertices(outline, arc);
      const src = replace;
      ctx.doc.batch(() => {
        if (src) ctx.doc.deleteEntity(src);
        ctx.doc.addEntity({ type: 'LWPOLYLINE', vertices: verts, closed: true, constantWidth: 0 });
      });
      ctx.print('Revision cloud finished.');
      return;
    }
  },
};

// ─── GROUP ───────────────────────────────────────────────────────────────────

const GROUP: CommandDefinition = {
  name: 'GROUP',
  *run(ctx) {
    let name: string | null = null;
    let hs: Handle[] = [];
    if (ctx.preselection.length) hs = yield* selectObjects(ctx);
    while (!hs.length) {
      const r = yield { type: 'keyword', message: name ? `Select objects for group "${name}"` : 'Select objects', keywords: ['Name', 'Description'], allowNone: true, defaultValue: 'select' };
      if (r.kind === 'keyword' && r.value === 'Name') {
        const n = yield { type: 'string', message: 'Enter a group name or [?]' };
        if (n.kind !== 'string') return;
        if (n.value.trim() === '?') { const g = Object.keys(drawingGroups(ctx.doc)); ctx.print(g.length ? `Groups: ${g.join(', ')}` : 'No groups defined.'); continue; }
        name = n.value.trim().toUpperCase();
        continue;
      }
      if (r.kind === 'keyword' && r.value === 'Description') { yield { type: 'string', message: 'Enter group description' }; continue; }
      if (r.kind !== 'string' && r.kind !== 'keyword') return;
      hs = yield* selectObjects(ctx);
      if (!hs.length) return;
    }
    const groups = drawingGroups(ctx.doc);
    if (!name) { let n = 1; while (groups[`*A${n}`]) n++; name = `*A${n}`; }
    if (groups[name]) {
      const k = yield { type: 'keyword', message: `Group "${name}" already exists. Redefine it?`, keywords: ['Yes', 'No'], defaultValue: 'No' };
      if (k.kind !== 'keyword' || k.value !== 'Yes') return;
    }
    ctx.doc.setSysVar('_GROUPS', { ...groups, [name]: hs });
    ctx.print(`Group "${name}" has been created (${plural(hs.length, 'object')}).`);
  },
};

const UNGROUP: CommandDefinition = {
  name: 'UNGROUP',
  *run(ctx) {
    const r = yield { type: 'entity', message: 'Select group', keywords: ['Name'] };
    const groups = { ...drawingGroups(ctx.doc) };
    let names: string[] = [];
    if (r.kind === 'keyword') {
      const n = yield { type: 'string', message: 'Enter a group name' };
      if (n.kind === 'string' && groups[n.value.trim().toUpperCase()]) names = [n.value.trim().toUpperCase()];
    } else if (r.kind === 'entity') names = Object.keys(groups).filter((k) => groups[k]!.includes(r.handle));
    if (!names.length) { ctx.print('Not a group.'); return; }
    for (const n of names) delete groups[n];
    ctx.doc.setSysVar('_GROUPS', groups);
    ctx.print(`Group "${names.join('", "')}" has been exploded.`);
  },
};

// ─── DIMBASELINE / DIMCONTINUE ───────────────────────────────────────────────

function* chainDimensions(ctx: CommandContext, baseline: boolean): Gen<void> {
  let meta = ctx.doc.sysvars._LASTDIM as DimMeta | undefined;
  const usable = (m: DimMeta | undefined): m is DimMeta & { p1: Vec2; p2: Vec2; loc: Vec2 } => !!m && (m.kind === 'linear' || m.kind === 'aligned') && !!m.p1 && !!m.p2 && !!m.loc;
  if (!usable(meta)) {
    const r = yield { type: 'entity', message: `Select ${baseline ? 'base' : 'continued'} dimension` };
    if (r.kind !== 'entity') return;
    const e = ctx.doc.require(r.handle);
    meta = isDimension(e) ? e.dim : undefined;
    if (!usable(meta)) { ctx.print('Dimension must be linear or aligned.'); return; }
  }
  const k = dimScale(ctx.doc);
  const dli = num(ctx, 'DIMDLI', 3.75) * k;
  const marks: number[] = [];
  for (;;) {
    const m = meta as DimMeta & { p1: Vec2; p2: Vec2; loc: Vec2 };
    const r = yield { type: 'point', message: 'Specify a second extension line origin', keywords: ['Undo', 'Select'], allowNone: true, base: m.p2 };
    if (r.kind === 'keyword' && r.value === 'Undo') { if (marks.length) { ctx.doc.undo.revertTo(marks.pop()!); meta = ctx.doc.sysvars._LASTDIM as DimMeta; } continue; }
    if (r.kind === 'keyword') {
      const s = yield { type: 'entity', message: `Select ${baseline ? 'base' : 'continued'} dimension` };
      if (s.kind !== 'entity') continue;
      const e = ctx.doc.require(s.handle);
      if (isDimension(e) && usable(e.dim)) meta = e.dim; else ctx.print('Dimension must be linear or aligned.');
      continue;
    }
    if (!isPoint(r)) return;
    const q = r.point;
    const from = baseline ? m.p1 : m.p2;
    let loc = m.loc;
    if (baseline) {
      // Each baseline dimension steps DIMDLI further out from the measured points.
      if (m.kind === 'linear') {
        loc = m.vertical
          ? { x: m.loc.x + (Math.sign(m.loc.x - m.p1.x) || 1) * dli, y: m.loc.y }
          : { x: m.loc.x, y: m.loc.y + (Math.sign(m.loc.y - m.p1.y) || 1) * dli };
      } else {
        const ux = m.p2.x - m.p1.x, uy = m.p2.y - m.p1.y, L = Math.hypot(ux, uy) || 1;
        const nx = -uy / L, ny = ux / L, side = Math.sign((m.loc.x - m.p1.x) * nx + (m.loc.y - m.p1.y) * ny) || 1;
        loc = { x: m.loc.x + nx * side * dli, y: m.loc.y + ny * side * dli };
      }
    }
    const before = ctx.doc.undo.openOpCount;
    try {
      if (m.kind === 'linear') linearDimension(ctx, from, q, loc, m.vertical ? 'vertical' : 'horizontal');
      else alignedDimension(ctx, from, q, loc);
    } catch (err) { ctx.print((err as Error).message); continue; }
    marks.push(before);
    meta = ctx.doc.sysvars._LASTDIM as DimMeta;
    if (baseline) meta = { ...meta, p1: m.p1 };
    ctx.doc.sysvars._LASTDIM = meta;
  }
}

const DIMBASELINE: CommandDefinition = { name: 'DIMBASELINE', *run(ctx) { yield* chainDimensions(ctx, true); } };
const DIMCONTINUE: CommandDefinition = { name: 'DIMCONTINUE', *run(ctx) { yield* chainDimensions(ctx, false); } };

// ─── CAL ─────────────────────────────────────────────────────────────────────

/** Safe arithmetic: + - * / ^ ( ), pi, sqrt/abs/sin/cos/tan (degrees)/asin/acos/atan/ln/log/exp/round. */
export const evaluateExpression = (src: string): number => {
  const s = src.replace(/\s+/g, '').toLowerCase();
  let i = 0;
  const fail = (m: string): never => { throw new Error(`Invalid expression: ${m}`); };
  const deg = Math.PI / 180;
  const fns: Record<string, (x: number) => number> = {
    sqrt: Math.sqrt, abs: Math.abs, sin: (x) => Math.sin(x * deg), cos: (x) => Math.cos(x * deg), tan: (x) => Math.tan(x * deg),
    asin: (x) => Math.asin(x) / deg, acos: (x) => Math.acos(x) / deg, atan: (x) => Math.atan(x) / deg, ln: Math.log, log: Math.log10, exp: Math.exp, round: Math.round,
  };
  const expr = (): number => { let v = term(); while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const r = term(); v = op === '+' ? v + r : v - r; } return v; };
  const term = (): number => { let v = power(); while (s[i] === '*' || s[i] === '/') { const op = s[i++]; const r = power(); v = op === '*' ? v * r : v / r; } return v; };
  const power = (): number => { const b = unary(); if (s[i] === '^') { i++; return b ** power(); } return b; };
  const unary = (): number => (s[i] === '-' ? (i++, -unary()) : s[i] === '+' ? (i++, unary()) : atom());
  const atom = (): number => {
    if (s[i] === '(') { i++; const v = expr(); if (s[i++] !== ')') fail('missing )'); return v; }
    const word = /^[a-z]+/.exec(s.slice(i))?.[0];
    if (word) {
      i += word.length;
      if (word === 'pi') return Math.PI;
      const f = fns[word] ?? fail(`unknown function "${word}"`);
      if (s[i++] !== '(') fail(`${word} needs (`);
      const v = expr();
      if (s[i++] !== ')') fail('missing )');
      return f(v);
    }
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/.exec(s.slice(i)) ?? fail(`unexpected "${s[i] ?? 'end'}"`);
    i += m[0].length;
    return Number(m[0]);
  };
  const v = expr();
  if (i < s.length) fail(`unexpected "${s[i]}"`);
  if (!Number.isFinite(v)) fail('result is not a finite number');
  return v;
};

const CAL: CommandDefinition = {
  name: 'CAL', noUndo: true, transparent: true,
  *run(ctx) {
    const r = yield { type: 'string', message: '>> Expression' };
    if (r.kind !== 'string' || !r.value.trim()) return;
    try { ctx.print(formatNumber(evaluateExpression(r.value), 8)); } catch (e) { ctx.print((e as Error).message); }
  },
};

// ─── TIME / STATUS / LIMITS ──────────────────────────────────────────────────

const sessionStart = Date.now();
const TIME: CommandDefinition = {
  name: 'TIME', noUndo: true, transparent: true,
  *run(ctx) {
    const mins = Math.floor((Date.now() - sessionStart) / 60000);
    ctx.print(`Current time:             ${new Date().toLocaleString()}`);
    ctx.print(`Time in this session:     ${Math.floor(mins / 60)} hr ${mins % 60} min`);
  },
};

const STATUS: CommandDefinition = {
  name: 'STATUS', noUndo: true, transparent: true,
  *run(ctx) {
    const sv = ctx.doc.sysvars;
    const ents = [...ctx.doc.entities.values()];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of ents) { const b = entityBBox(e); if (Number.isFinite(b.minX) && Number.isFinite(b.maxX)) { minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY); } }
    const lim = (sv.LIMMIN as Vec2 | undefined) ?? { x: 0, y: 0 }, limx = (sv.LIMMAX as Vec2 | undefined) ?? { x: 420, y: 297 };
    const xy = (p: Vec2) => `X: ${fmtLen(ctx, p.x)}  Y: ${fmtLen(ctx, p.y)}`;
    ctx.print(`${plural(ents.length, 'object')} in the drawing, ${plural(ctx.doc.layers.size, 'layer')}, ${plural([...ctx.doc.blocks.keys()].filter((n) => !n.startsWith('*')).length, 'block')}.`);
    ctx.print(`Model space limits are   ${xy(lim)}  (${sv.LIMCHECK ? 'On' : 'Off'})`);
    ctx.print(`                         ${xy(limx)}`);
    ctx.print(Number.isFinite(minX) ? `Model space uses         ${xy({ x: minX, y: minY })}\n                         ${xy({ x: maxX, y: maxY })}` : 'Model space uses         *Nothing*');
    ctx.print(`Current layer:           ${sv.CLAYER}`);
    ctx.print(`Current color:           ${colorText(sv.CECOLOR as Color | undefined)}`);
    ctx.print(`Current linetype:        ${typeof sv.CELTYPE === 'string' ? sv.CELTYPE : 'BYLAYER'}`);
    ctx.print(`Current elevation:       ${fmtLen(ctx, num(ctx, 'ELEVATION', 0))}`);
    ctx.print(`Fill ${sv.FILLMODE === 0 ? 'off' : 'on'}  Grid ${sv.GRIDMODE ? 'on' : 'off'}  Ortho ${sv.ORTHOMODE ? 'on' : 'off'}  Snap ${sv.SNAPMODE ? 'on' : 'off'}`);
  },
};

const LIMITS: CommandDefinition = {
  name: 'LIMITS',
  *run(ctx) {
    const cur = (ctx.doc.sysvars.LIMMIN as Vec2 | undefined) ?? { x: 0, y: 0 };
    const r = yield { type: 'point', message: 'Specify lower left corner', keywords: ['ON', 'OFF'], defaultValue: `${formatNumber(cur.x)},${formatNumber(cur.y)}` };
    if (r.kind === 'keyword') { ctx.doc.setSysVar('LIMCHECK', r.value === 'ON' ? 1 : 0); return; }
    const a = isPoint(r) ? r.point : r.kind === 'string' ? cur : null;
    if (!a) return;
    const curMax = (ctx.doc.sysvars.LIMMAX as Vec2 | undefined) ?? { x: 420, y: 297 };
    const b = yield { type: 'point', message: 'Specify upper right corner', defaultValue: `${formatNumber(curMax.x)},${formatNumber(curMax.y)}` };
    const q = isPoint(b) ? b.point : b.kind === 'string' ? curMax : null;
    if (!q) return;
    if (q.x <= a.x || q.y <= a.y) throw new Error('Upper right corner must be above and to the right of the lower left corner.');
    ctx.doc.batch(() => { ctx.doc.setSysVar('LIMMIN', a); ctx.doc.setSysVar('LIMMAX', q); });
  },
};

// ─── COPYBASE / PASTEBLOCK ───────────────────────────────────────────────────

const COPYBASE: CommandDefinition = {
  name: 'COPYBASE', noUndo: true,
  *run(ctx) {
    const b = yield { type: 'point', message: 'Specify base point' };
    if (!isPoint(b)) return;
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    clipboard.entities = hs.map((h) => structuredClone(ctx.doc.require(h)));
    clipboard.base = b.point;
    clipboard.onCopy?.(clipboard.entities);
    ctx.print(`${plural(hs.length, 'object')} copied with base point.`);
  },
};

const PASTEBLOCK: CommandDefinition = {
  name: 'PASTEBLOCK',
  *run(ctx) {
    if (!clipboard.entities.length) { ctx.print('The clipboard is empty. Use COPYCLIP or COPYBASE first.'); return; }
    const r = yield { type: 'point', message: 'Specify insertion point' };
    if (!isPoint(r)) return;
    const base = clipboard.base ?? clipboardLowerLeft();
    const m = translation(-base.x, -base.y);
    const pieces = clipboard.entities.map((e) => transformEntity(structuredClone(e), m));
    const name = nextAnonName(ctx.doc, 'A$C');
    ctx.doc.batch(() => {
      ctx.doc.setBlock({ name, description: 'Pasted as block', entities: pieces });
      ctx.doc.addEntity({ type: 'INSERT', block: name, position: r.point, xAxis: { x: 1, y: 0 }, yAxis: { x: 0, y: 1 }, entities: pieces } as Omit<InsertEntity, 'handle' | 'layer' | 'color' | 'linetype' | 'lineweight'>);
    });
    ctx.print(`Pasted as block "${name}".`);
  },
};

const clipboardLowerLeft = (): Vec2 => {
  let x = Infinity, y = Infinity;
  for (const e of clipboard.entities) { const b = entityBBox(e); if (Number.isFinite(b.minX)) { x = Math.min(x, b.minX); y = Math.min(y, b.minY); } }
  return Number.isFinite(x) ? { x, y } : { x: 0, y: 0 };
};


/** UCSICON: show or hide the coordinate-system icon. */
const UCSICON: CommandDefinition = {
  name: 'UCSICON', noUndo: true, transparent: true,
  *run(ctx) {
    const r = yield { type: 'keyword', message: 'Enter an option', keywords: ['ON', 'OFF'], defaultValue: ctx.doc.sysvars.UCSICON === 0 ? 'ON' : 'OFF' };
    if (r.kind === 'keyword') ctx.doc.setSysVar('UCSICON', r.value === 'ON' ? 1 : 0);
  },
};

/** ALIASEDIT at the command line: list, add or remove command aliases, or Reset your changes. Apps save the changes between sessions. */
export const aliasEditCommand = (aliases: { customize(a: string, c: string | null): void; list(): [string, string][]; userAliases(): Record<string, string>; resetUserAliases(): number }): CommandDefinition => ({
  name: 'ALIASEDIT', noUndo: true,
  *run(ctx) {
    const k = yield { type: 'keyword', message: 'Enter an option', keywords: ['Add', 'Remove', 'List', 'Custom', 'Reset'], defaultValue: 'List' };
    if (k.kind !== 'keyword') return;
    if (k.value === 'Custom') {
      const mine = Object.entries(aliases.userAliases());
      ctx.print(mine.length ? mine.map(([a, c]) => `${a.padEnd(8)} ${c || '(removed)'}`).join('\n') : 'You have not changed any aliases.');
      return;
    }
    if (k.value === 'Reset') {
      const n = aliases.resetUserAliases();
      ctx.print(n ? `${n} alias change(s) undone; the built-in aliases are back.` : 'You have not changed any aliases.');
      return;
    }
    if (k.value === 'List') {
      const all = aliases.list();
      ctx.print(all.length ? all.map(([a, c]) => `${a.padEnd(8)} ${c}`).join('\n') : 'No aliases.');
      return;
    }
    const a = yield { type: 'string', message: 'Enter alias' };
    if (a.kind !== 'string' || !a.value.trim()) return;
    const alias = a.value.trim().toUpperCase();
    if (k.value === 'Remove') { aliases.customize(alias, null); ctx.print(`Alias ${alias} removed.`); return; }
    const c = yield { type: 'string', message: `Enter command for ${alias}` };
    if (c.kind !== 'string' || !c.value.trim()) return;
    aliases.customize(alias, c.value.trim().toUpperCase());
    ctx.print(`${alias} now runs ${c.value.trim().toUpperCase()}.`);
  },
});

export const PRO_COMMANDS: CommandDefinition[] = [UCSICON, 
  OOPS, ALIGN, COLOR, CHPROP, CHANGE,
  LAYISO, LAYUNISO, LAYMCUR, LAYMCH, LAYCUR, LAYDEL,
  layerTool('LAYOFF', 'Select an object on the layer to be turned off', () => ({ on: false }), 'turn off', 'turned off'),
  layerTool('LAYFRZ', 'Select an object on the layer to be frozen', () => ({ frozen: true }), 'freeze', 'frozen', true),
  layerTool('LAYLCK', 'Select an object on the layer to be locked', () => ({ locked: true }), 'lock', 'locked'),
  layerTool('LAYULK', 'Select an object on the layer to be unlocked', () => ({ locked: false }), 'unlock', 'unlocked'),
  allLayers('LAYON', { on: true }, 'All layers have been turned on.'),
  allLayers('LAYTHW', { frozen: false }, 'All layers have been thawed.'),
  QSELECT, SELECTSIMILAR, FIND, TEXTEDIT, { ...TEXTEDIT, name: 'DDEDIT' }, SCALETEXT,
  OVERKILL, REVCLOUD, GROUP, UNGROUP, DIMBASELINE, DIMCONTINUE,
  CAL, TIME, STATUS, LIMITS, COPYBASE, PASTEBLOCK,
];
