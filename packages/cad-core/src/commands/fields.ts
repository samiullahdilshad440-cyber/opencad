import type { CadDocument } from '../document/CadDocument';
import { fieldSpans, formatFieldDate, hasFields } from '../entities/fields';
import { entityLength } from '../entities/geometry';
import type { CadEntity, Handle, TextEntity } from '../entities/types';
import { entityAreaPerimeter } from './annotate2';
import { isPoint, selectObjects } from './builtins';
import { formatLength, formatNumber } from './coords';
import type { CommandDefinition, PromptResult } from './types';

export interface FieldEnv { fileName?: string; now?: Date }

const OBJ = /^\\AcObjProp\s+Object\(%<\\_ObjId\s+(\w+)>%\)\.(\w+)(?:\s+\\f\s+"([^"]*)")?\s*$/i;
const VAR = /^\\AcVar\s+(\S+)(?:\s+\\f\s+"([^"]*)")?\s*$/i;

/** A measured property of an object (AREA, LENGTH, …), or null when it has none. */
const objectProp = (e: CadEntity, prop: string): { v: number; area: boolean } | null => {
  const ap = entityAreaPerimeter(e);
  switch (prop.toLowerCase()) {
    case 'area': return ap ? { v: ap.area, area: true } : null;
    case 'perimeter': case 'circumference': return ap ? { v: ap.perimeter, area: false } : null;
    case 'length': { const l = entityLength(e); return Number.isFinite(l) && l > 0 ? { v: l, area: false } : ap ? { v: ap.perimeter, area: false } : null; }
    case 'radius': return e.type === 'CIRCLE' || e.type === 'ARC' ? { v: e.radius, area: false } : null;
    case 'diameter': return e.type === 'CIRCLE' || e.type === 'ARC' ? { v: e.radius * 2, area: false } : null;
    default: return null;
  }
};

/** The text a field code shows now. `owner` is the text that holds it (for the layout name). */
export const evaluateField = (doc: CadDocument, code: string, owner?: CadEntity, env: FieldEnv = {}): string => {
  const sv = doc.sysvars;
  let m = VAR.exec(code);
  if (m) {
    const name = m[1]!.toUpperCase();
    if (name === 'DATE') return formatFieldDate(env.now ?? new Date(), m[2] ?? 'M/d/yyyy');
    if (name === 'FILENAME') {
      const f = env.fileName ?? 'Drawing1.ocad';
      return m[2] === '%fn2' ? f.replace(/\.[^.]*$/, '') : f;
    }
    if (name === 'CTAB') return owner && owner.space !== 'model' ? owner.space : 'Model';
    const v = sv[name];
    return v === undefined || typeof v === 'object' ? '####' : String(v);
  }
  m = OBJ.exec(code);
  if (m) {
    const e = doc.entities.get(m[1]! as Handle);
    const p = e ? objectProp(e, m[2]!) : null;
    if (!p) return '####';
    const f = m[3] ?? '';
    const prec = /%pr(\d+)/.exec(f);
    const conv = /%ct8\[([-+\d.eE]+)\]/.exec(f);
    const n = p.v * (conv ? Number(conv[1]) || 1 : 1);
    const digits = prec ? Number(prec[1]) : (sv.LUPREC as number) ?? 4;
    const lu = /%lu(\d)/.exec(f);
    return p.area ? formatNumber(n, digits) : formatLength(n, lu ? Number(lu[1]) : (sv.LUNITS as number) ?? 2, digits);
  }
  return '####';
};

/** Re-evaluate the fields of the given texts (or all). Returns how many texts hold fields and how many changed. */
export const updateFields = (doc: CadDocument, handles?: Iterable<Handle>, env: FieldEnv = {}): { found: number; changed: number } => {
  const list = handles ? [...handles].map((h) => doc.entities.get(h)).filter((e): e is CadEntity => !!e) : [...doc.entities.values()];
  let found = 0, changed = 0;
  for (const e of list) {
    if (e.type !== 'TEXT' || !hasFields(e.value)) continue;
    found++;
    const vals = fieldSpans(e.value).map((sp) => evaluateField(doc, sp.code, e, env));
    if (e.fields && vals.length === e.fields.length && vals.every((v, i) => v === e.fields![i])) continue;
    doc.modifyEntity(e.handle, (x) => (x.type === 'TEXT' ? { ...x, fields: vals } : x));
    changed++;
  }
  return { found, changed };
};

const UPDATEFIELD: CommandDefinition = {
  name: 'UPDATEFIELD',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const r = updateFields(ctx.doc, hs, { fileName: ctx.host.fileName?.() });
    ctx.print(`${r.found} field object(s) found.  ${r.changed} field object(s) updated.`);
  },
};

/** FIELD: place multiline text holding one field (date, file name, layout, object area/length, system variable). */
const FIELD: CommandDefinition = {
  name: 'FIELD',
  *run(ctx) {
    const k: PromptResult = yield { type: 'keyword', message: 'Field', keywords: ['Date', 'Filename', 'Layout', 'Object', 'Sysvar'], defaultValue: 'Date' };
    const kind = k.kind === 'keyword' ? k.value : k.kind === 'none' ? 'Date' : null;
    if (!kind) return;
    let code: string;
    if (kind === 'Date') {
      const f: PromptResult = yield { type: 'string', message: 'Date format', defaultValue: 'M/d/yyyy', allowNone: true };
      if (f.kind !== 'string' && f.kind !== 'none') return;
      code = `\\AcVar Date \\f "${(f.kind === 'string' && f.value.trim()) || 'M/d/yyyy'}"`;
    } else if (kind === 'Filename') code = '\\AcVar Filename';
    else if (kind === 'Layout') code = '\\AcVar CTab';
    else if (kind === 'Sysvar') {
      const n: PromptResult = yield { type: 'string', message: 'System variable name' };
      if (n.kind !== 'string' || !n.value.trim()) return;
      code = `\\AcVar ${n.value.trim().toUpperCase()}`;
    } else {
      const s: PromptResult = yield { type: 'entity', message: 'Select object' };
      if (s.kind !== 'entity') return;
      const p: PromptResult = yield { type: 'keyword', message: 'Property', keywords: ['Area', 'Length', 'Perimeter', 'Radius', 'Diameter'], defaultValue: 'Area' };
      const prop = p.kind === 'keyword' ? p.value : p.kind === 'none' ? 'Area' : null;
      if (!prop) return;
      const e = ctx.doc.require(s.handle);
      if (!objectProp(e, prop)) { ctx.print(`A ${e.type} has no ${prop.toLowerCase()}.`); return; }
      const c: PromptResult = yield { type: 'string', message: 'Conversion factor (e.g. 0.000001 for mm² → m²)', defaultValue: '1', allowNone: true };
      const f = c.kind === 'string' ? Number(c.value) : 1;
      const conv = f > 0 && f !== 1 && Number.isFinite(f) ? `%ct8[${f}]` : '';
      code = `\\AcObjProp Object(%<\\_ObjId ${s.handle}>%).${prop} \\f "%pr${(ctx.doc.sysvars.LUPREC as number) ?? 4}${conv}"`;
    }
    const at: PromptResult = yield { type: 'point', message: 'Specify start point of text' };
    if (!isPoint(at)) return;
    const h0 = (ctx.doc.sysvars.TEXTSIZE as number) || 2.5;
    const hr: PromptResult = yield { type: 'distance', message: 'Specify height', base: at.point, defaultValue: h0, allowNone: true };
    const height = hr.kind === 'number' && hr.value > 0 ? hr.value : h0;
    const t = ctx.doc.addEntity({ type: 'TEXT', position: at.point, height, rotation: 0, value: `%<${code}>%`, style: 'Standard', mtext: { width: 0 } }) as TextEntity;
    updateFields(ctx.doc, [t.handle], { fileName: ctx.host.fileName?.() });
    ctx.print(`Field: ${evaluateField(ctx.doc, code, t, { fileName: ctx.host.fileName?.() })}`);
  },
};

export const FIELD_COMMANDS: CommandDefinition[] = [FIELD, UPDATEFIELD];
