import { annotativeText, dimScale } from '../entities/annoscale';
import type { EntityGeometry } from '../entities/types';
import { deg2rad, rad2deg } from '../math/angle';
import { dist, mid, type Vec2 } from '../math/vec';
import { formatLength, formatNumber } from './coords';
import { asDimension } from './dimgroup';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Annotation and drawing-setup commands: TEXT (DTEXT), DIMLINEAR, UNITS
 * (-UNITS command-line form) and SETVAR, which the engine also runs when a
 * system variable name is typed at the Command: prompt, as AutoCAD does.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const num = (ctx: CommandContext, k: string, d: number) => {
  const v = ctx.doc.sysvars[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
};
const add = (ctx: CommandContext, g: EntityGeometry) => ctx.doc.addEntity(g);

/** Width estimate for the built-in sans font (matches the renderer's baseline LOD). */
export const textWidth = (value: string, height: number) => value.length * height * 0.6;

/** Lengths in the drawing's current units (LUNITS/LUPREC). */
export const fmtLen = (ctx: { doc: { sysvars: Record<string, unknown> } }, v: number) =>
  formatLength(v, (ctx.doc.sysvars.LUNITS as number) ?? 2, (ctx.doc.sysvars.LUPREC as number) ?? 4);

/** TEXT justification codes (as typed after "Justify"). */
const JUSTIFY = ['Left', 'Center', 'Right', 'Align', 'Middle', 'Fit', 'TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];
const JUSTIFY_PROMPT: Record<string, string> = {
  Left: 'Specify start point of text', Center: 'Specify center point of text', Right: 'Specify right endpoint of text baseline', Middle: 'Specify middle point of text',
  TL: 'Specify top-left point of text', TC: 'Specify top-center point of text', TR: 'Specify top-right point of text',
  ML: 'Specify middle-left point of text', MC: 'Specify middle point of text', MR: 'Specify middle-right point of text',
  BL: 'Specify bottom-left point of text', BC: 'Specify bottom-center point of text', BR: 'Specify bottom-right point of text',
};
/**
 * Offset from the justification point to the text's left-baseline insertion
 * point, in text-local units (x along the baseline, y up). TEXT entities store
 * the left baseline, so the alignment is applied when each line is placed.
 */
const justifyOffset = (j: string, w: number, h: number): Vec2 => {
  const fx = j === 'Center' || j === 'Middle' || j.endsWith('C') ? 0.5 : j === 'Right' || j.endsWith('R') ? 1 : 0;
  // Baseline (Left/Center/Right), middle of cap height, top, or bottom (descender ~ 0.25h).
  const fy = j.startsWith('T') ? h : j === 'Middle' || j.startsWith('M') ? h / 2 : j.startsWith('B') ? -0.25 * h : 0;
  return { x: -fx * w, y: -fy };
};

const TEXT: CommandDefinition = {
  name: 'TEXT',
  *run(ctx) {
    let style = typeof ctx.doc.sysvars.TEXTSTYLE === 'string' ? (ctx.doc.sysvars.TEXTSTYLE as string) : 'Standard';
    let just = typeof ctx.doc.sysvars._TEXTJUST === 'string' ? (ctx.doc.sysvars._TEXTJUST as string) : 'Left';
    ctx.print(`Current text style:  "${style}"  Text height:  ${fmtLen(ctx, num(ctx, 'TEXTSIZE', 2.5))}  Justify: ${just}`);
    let s: PromptResult;
    for (;;) {
      s = yield { type: 'point', message: JUSTIFY_PROMPT[just] ?? 'Specify start point of text', keywords: ['Justify', 'Style'] };
      if (s.kind !== 'keyword') break;
      if (s.value === 'Style') {
        const r = yield { type: 'string', message: 'Enter style name or [?]', defaultValue: style };
        if (r.kind !== 'string') return;
        if (r.value.trim() === '?') { ctx.print('Text styles:  "Standard"  (sans, width factor 1)'); continue; }
        if (r.value.trim().toUpperCase() !== 'STANDARD') { ctx.print(`Cannot find text style "${r.value.trim()}". Only "Standard" exists in this drawing.`); continue; }
        style = 'Standard'; ctx.doc.sysvars.TEXTSTYLE = style;
        continue;
      }
      const k = yield { type: 'keyword', message: 'Enter an option', keywords: JUSTIFY, defaultValue: just };
      if (k.kind !== 'keyword') return;
      just = k.value; ctx.doc.sysvars._TEXTJUST = just;
    }
    if (s.kind !== 'point') return;
    let height: number, rot: number, fitWidth: number | null = null, at = s.point;
    if (just === 'Align' || just === 'Fit') {
      // Two baseline endpoints; Align derives the height from the text length, Fit keeps the height.
      const b = yield { type: 'point', message: 'Specify second endpoint of text baseline', base: s.point };
      if (b.kind !== 'point') return;
      if (dist(s.point, b.point) < 1e-12) throw new Error('Baseline endpoints must differ.');
      rot = Math.atan2(b.point.y - s.point.y, b.point.x - s.point.x);
      fitWidth = dist(s.point, b.point);
      height = num(ctx, 'TEXTSIZE', 2.5);
      if (just === 'Fit') {
        const h = yield { type: 'distance', message: 'Specify height', base: s.point, defaultValue: height };
        if (h.kind !== 'number') return;
        if (!(h.value > 0)) throw new Error('Text height must be positive.');
        height = h.value; ctx.doc.setSysVar('TEXTSIZE', height);
      }
    } else {
      const h = yield { type: 'distance', message: 'Specify height', base: s.point, defaultValue: num(ctx, 'TEXTSIZE', 2.5) };
      if (h.kind !== 'number') return;
      if (!(h.value > 0)) throw new Error('Text height must be positive.');
      height = h.value;
      ctx.doc.setSysVar('TEXTSIZE', height);
      const r = yield { type: 'angle', message: 'Specify rotation angle of text', base: s.point, defaultValue: 0 };
      rot = r.kind === 'number' ? r.value : 0;
    }
    const cos = Math.cos(rot), sin = Math.sin(rot);
    // DTEXT: each Enter starts a new line below; an empty line ends the command.
    for (;;) {
      const t = yield { type: 'string', message: 'Enter text', allowNone: true };
      if (t.kind !== 'string' || !t.value.trim()) return;
      let h = height;
      // Align: the text fills the baseline, so the height follows from the length.
      if (just === 'Align' && fitWidth) h = Math.max(1e-6, fitWidth / (t.value.length * 0.6));
      // Annotative text style: the typed height is the paper height.
      const ann = just === 'Align' ? { height: h } : annotativeText(ctx.doc, h);
      h = ann.height;
      const o = just === 'Align' || just === 'Fit' ? { x: 0, y: 0 } : justifyOffset(just, textWidth(t.value, h), h);
      const pos = { x: at.x + o.x * cos - o.y * sin, y: at.y + o.x * sin + o.y * cos };
      add(ctx, { type: 'TEXT', position: pos, height: h, rotation: rot, value: t.value, style, ...(ann.anno && { anno: ann.anno }) });
      const step = h * 1.6667;
      at = { x: at.x + sin * step, y: at.y - cos * step };
    }
  },
};

/**
 * DIMLINEAR as exploded geometry (extension lines, dimension line, ticks or
 * arrows, measured text). Associative dimension entities come with DIMSTYLE.
 * Sizes follow DIMTXT/DIMASZ/DIMEXO/DIMEXE/DIMGAP × DIMSCALE; DIMTSZ > 0 draws
 * architectural ticks instead of arrows.
 */
export const linearDimension = (
  ctx: CommandContext, p1: Vec2, p2: Vec2, loc: Vec2, orient: 'auto' | 'horizontal' | 'vertical' = 'auto', override?: string,
): void => {
  const vertical = orient !== 'auto' ? orient === 'vertical' : linearIsVertical(p1, p2, loc);
  asDimension(ctx, { kind: 'linear', p1, p2, loc, vertical, value: vertical ? Math.abs(p2.y - p1.y) : Math.abs(p2.x - p1.x), ...(override !== undefined && { text: override }) },
    () => drawLinear(ctx, p1, p2, loc, vertical ? 'vertical' : 'horizontal', override));
};

/** AutoCAD picks by where the dimension line is dragged: outside the X span → vertical. */
export const linearIsVertical = (p1: Vec2, p2: Vec2, loc: Vec2): boolean => {
  const inX = loc.x >= Math.min(p1.x, p2.x) && loc.x <= Math.max(p1.x, p2.x);
  const inY = loc.y >= Math.min(p1.y, p2.y) && loc.y <= Math.max(p1.y, p2.y);
  return !inX && inY ? true : inX && !inY ? false : Math.abs(p2.y - p1.y) > Math.abs(p2.x - p1.x);
};

const drawLinear = (
  ctx: CommandContext, p1: Vec2, p2: Vec2, loc: Vec2, orient: 'auto' | 'horizontal' | 'vertical' = 'auto', override?: string,
): void => {
  const k = dimScale(ctx.doc);
  const txt = num(ctx, 'DIMTXT', 2.5) * k, asz = num(ctx, 'DIMASZ', 2.5) * k, tsz = num(ctx, 'DIMTSZ', 0) * k;
  const exo = num(ctx, 'DIMEXO', 0.625) * k, exe = num(ctx, 'DIMEXE', 1.25) * k, gap = num(ctx, 'DIMGAP', 0.625) * k;
  let vertical: boolean;
  if (orient !== 'auto') vertical = orient === 'vertical';
  else {
    // AutoCAD picks by where the dimension line is dragged: outside the X span → vertical.
    const inX = loc.x >= Math.min(p1.x, p2.x) && loc.x <= Math.max(p1.x, p2.x);
    const inY = loc.y >= Math.min(p1.y, p2.y) && loc.y <= Math.max(p1.y, p2.y);
    vertical = !inX && inY ? true : inX && !inY ? false : Math.abs(p2.y - p1.y) > Math.abs(p2.x - p1.x);
  }
  // Work in a frame where the measurement runs along +u and the dimension line sits at v = loc's v.
  const U = vertical ? (p: Vec2) => ({ u: p.y, v: -p.x }) : (p: Vec2) => ({ u: p.x, v: p.y });
  const W = vertical ? (u: number, v: number): Vec2 => ({ x: -v, y: u }) : (u: number, v: number): Vec2 => ({ x: u, y: v });
  const a = U(p1), b = U(p2), l = U(loc);
  const [ua, ub] = a.u <= b.u ? [a, b] : [b, a];
  const measured = ub.u - ua.u;
  if (measured < 1e-9) throw new Error('Extension line origins coincide.');
  const line = (u0: number, v0: number, u1: number, v1: number) => add(ctx, { type: 'LINE', start: W(u0, v0), end: W(u1, v1) });
  for (const o of [ua, ub]) {
    const sgn = Math.sign(l.v - o.v) || 1;
    if (Math.abs(l.v - o.v) > exo) line(o.u, o.v + sgn * exo, o.u, l.v + sgn * exe);
  }
  line(ua.u, l.v, ub.u, l.v);
  for (const [u, dir] of [[ua.u, 1], [ub.u, -1]] as const) {
    if (tsz > 0) line(u - tsz, l.v - tsz, u + tsz, l.v + tsz);
    else for (const s of [1, -1]) line(u, l.v, u + dir * asz, l.v + s * asz / 6);
  }
  const value = override ?? fmtLen(ctx, measured);
  const w = textWidth(value, txt);
  const c = (ua.u + ub.u) / 2;
  // Text above the line, reading left→right (or bottom→top for vertical dimensions).
  const pos = vertical ? W(c - w / 2, l.v + gap) : W(c - w / 2, l.v + gap);
  add(ctx, { type: 'TEXT', position: vertical ? { x: pos.x, y: pos.y } : pos, height: txt, rotation: vertical ? Math.PI / 2 : 0, value, style: 'Standard' });
};

const DIMLINEAR: CommandDefinition = {
  name: 'DIMLINEAR',
  *run(ctx) {
    const a = yield { type: 'point', message: 'Specify first extension line origin' };
    if (a.kind !== 'point') return;
    const b = yield { type: 'point', message: 'Specify second extension line origin', base: a.point };
    if (b.kind !== 'point') return;
    let orient: 'auto' | 'horizontal' | 'vertical' = 'auto';
    let override: string | undefined;
    for (;;) {
      const l = yield { type: 'point', message: 'Specify dimension line location', keywords: ['Text', 'Horizontal', 'Vertical'], base: mid(a.point, b.point) };
      if (l.kind === 'keyword') {
        if (l.value === 'Horizontal' || l.value === 'Vertical') orient = l.value === 'Horizontal' ? 'horizontal' : 'vertical';
        else {
          const t = yield { type: 'string', message: 'Enter dimension text' };
          if (t.kind === 'string' && t.value.trim()) override = t.value.trim();
        }
        continue;
      }
      if (l.kind !== 'point') return;
      linearDimension(ctx, a.point, b.point, l.point, orient, override);
      ctx.print(`Dimension text = ${override ?? fmtLen(ctx, orient === 'vertical' ? Math.abs(b.point.y - a.point.y) : orient === 'horizontal' ? Math.abs(b.point.x - a.point.x) : dist(a.point, b.point))}`);
      return;
    }
  },
};

const UNIT_TYPES = ['Scientific', 'Decimal', 'Engineering', 'Architectural', 'Fractional'];
const UNITS: CommandDefinition = {
  name: 'UNITS',
  *run(ctx) {
    const cur = (ctx.doc.sysvars.LUNITS as number) ?? 2;
    const t = yield {
      type: 'keyword', message: 'Enter units type', keywords: UNIT_TYPES,
      defaultValue: UNIT_TYPES[cur - 1] ?? 'Decimal', allowNone: true,
    };
    const type = t.kind === 'keyword' ? t.value : t.kind === 'none' ? (UNIT_TYPES[cur - 1] ?? 'Decimal') : null;
    if (!type) return;
    const lunits = UNIT_TYPES.indexOf(type) + 1;
    const arch = lunits === 3 || lunits === 4;
    const p = yield {
      type: 'integer', message: arch ? 'Enter smallest fraction to display (0 = 1", 4 = 1/16")' : 'Enter number of decimal places (0 to 8)',
      defaultValue: arch ? 4 : ((ctx.doc.sysvars.LUPREC as number) ?? 4), allowNone: true,
    };
    const prec = p.kind === 'number' ? Math.max(0, Math.min(8, p.value)) : arch ? 4 : ((ctx.doc.sysvars.LUPREC as number) ?? 4);
    ctx.doc.setSysVar('LUNITS', lunits);
    ctx.doc.setSysVar('LUPREC', prec);
    // Feet-and-inches units mean the drawing unit is the inch.
    if (arch) ctx.doc.setSysVar('INSUNITS', 1);
    ctx.print(`Units: ${type}, ${arch ? `1/${2 ** prec}"` : `${prec} decimal places`}. Example: ${fmtLen(ctx, arch ? 162.5 : 1234.5678)}`);
  },
};

/** System variables a user may set from the command line, with their value kind. */
const SETTABLE: Record<string, 'number' | 'int' | 'bool' | 'length' | 'angle' | 'layer'> = {
  CLAYER: 'layer', DIMASSOC: 'int', ATTREQ: 'int', ATTMODE: 'int', ATTDIA: 'int', DIMDLI: 'length', PICKSTYLE: 'int', TRIMMODE: 'int', COPYMODE: 'int', PLINEWID: 'length',
  CHAMFERA: 'length', CHAMFERB: 'length', FILLMODE: 'bool', LIMCHECK: 'bool', PICKFIRST: 'bool', DIMCEN: 'length',
  ELEVATION: 'length', TEXTSIZE: 'length', DELOBJ: 'int', LTSCALE: 'number', ISOLINES: 'int', SURFTAB1: 'int', SURFTAB2: 'int',
  DIMSCALE: 'number', DIMTXT: 'length', DIMASZ: 'length', DIMTSZ: 'length', DIMEXO: 'length', DIMEXE: 'length', DIMGAP: 'length',
  FILLETRAD: 'length', OFFSETDIST: 'length', LUPREC: 'int', LUNITS: 'int', INSUNITS: 'int', SNAPUNIT: 'length',
  ORTHOMODE: 'bool', SNAPMODE: 'bool', GRIDMODE: 'bool', POLARMODE: 'bool', MIRRTEXT: 'bool', OSMODE: 'int', POLARANG: 'angle',
};
export const isSettableSysvar = (name: string) => Object.hasOwn(SETTABLE, name.toUpperCase());

function* setvar(ctx: CommandContext, name: string): Gen<void> {
  const kind = SETTABLE[name];
  if (!kind) { ctx.print(`Unknown variable name "${name}".`); return; }
  const cur = ctx.doc.sysvars[name];
  if (kind === 'layer') {
    const r = yield { type: 'string', message: `Enter new value for ${name} <"${String(cur)}">`, allowNone: true };
    if (r.kind !== 'string' || !r.value.trim()) return;
    const layer = [...ctx.doc.layers.keys()].find((k) => k.toUpperCase() === r.value.trim().toUpperCase());
    if (!layer) throw new Error(`Cannot find layer "${r.value.trim()}".`);
    ctx.doc.setSysVar(name, layer);
    return;
  }
  const shown = kind === 'bool' ? (cur ? 1 : 0) : kind === 'angle' ? formatNumber(rad2deg(Number(cur ?? 0)), 0)
    : kind === 'length' ? fmtLen(ctx, Number(cur ?? 0)) : String(cur ?? 0);
  const r = yield {
    type: kind === 'length' ? 'distance' : kind === 'angle' ? 'string' : kind === 'number' ? 'distance' : 'integer',
    message: `Enter new value for ${name} <${shown}>`, allowNone: true,
  };
  if (r.kind === 'none') return;
  let v: number;
  if (r.kind === 'number') v = r.value;
  else if (r.kind === 'string') v = Number(r.value);
  else return;
  if (!Number.isFinite(v)) throw new Error('Requires a numeric value.');
  ctx.doc.setSysVar(name, kind === 'bool' ? v !== 0 : kind === 'angle' ? deg2rad(v) : v);
}

export const setvarCommand = (name: string): CommandDefinition => ({
  name: name.toUpperCase(), transparent: true, *run(ctx) { yield* setvar(ctx, name.toUpperCase()); },
});

const SETVAR: CommandDefinition = {
  name: 'SETVAR',
  transparent: true,
  *run(ctx) {
    const n = yield { type: 'string', message: 'Enter variable name' };
    if (n.kind !== 'string' || !n.value.trim()) return;
    yield* setvar(ctx, n.value.trim().toUpperCase());
  },
};

const INSUNITS_NAMES: Record<number, string> = { 0: 'unitless', 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };
/** "Architectural · in", "Decimal · mm" — for the status bar and Properties. */
export const unitsLabel = (sysvars: Record<string, unknown>, sep = ' · '): string =>
  `${UNIT_TYPES[((sysvars.LUNITS as number) ?? 2) - 1] ?? 'Decimal'}${sep}${INSUNITS_NAMES[(sysvars.INSUNITS as number) ?? 4] ?? 'units'}`;

export const ANNOTATE_COMMANDS: CommandDefinition[] = [TEXT, DIMLINEAR, UNITS, SETVAR];
