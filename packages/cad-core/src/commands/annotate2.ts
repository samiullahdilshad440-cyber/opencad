import { annotativeText, dimScale } from '../entities/annoscale';
import { ellipsePoint, entityBBox, entityLength, hatchRings } from '../entities/geometry';
import { hatchArea } from '../entities/hatch';
import type { CadEntity, Handle } from '../entities/types';
import { normAngle, rad2deg, TAU } from '../math/angle';
import { mat4Det3 } from '../math/mat4';
import { add, angleOf, cross, dist, dot, len, mid, polar, scale, sub, type Vec2 } from '../math/vec';
import { shapeVolume } from '../solids/mesh';
import { entityPath, pathArea, pathLength } from '../modify/path';
import { fmtLen, linearDimension, textWidth } from './annotate';
import { asDimension } from './dimgroup';
import { isPoint, selectObjects } from './builtins';
import { formatNumber } from './coords';
import { updateFields } from './fields';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Inquiry (LIST, AREA, MEASUREGEOM) and the rest of the annotation set:
 * DIM, DIMALIGNED, DIMANGULAR, DIMRADIUS, DIMDIAMETER, DIMORDINATE, QLEADER,
 * MLEADER and MTEXT. Dimensions and leaders are drawn as exploded geometry,
 * like DIMLINEAR, sized by the DIM* system variables.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const num = (ctx: CommandContext, k: string, d: number) => {
  const v = ctx.doc.sysvars[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
};
const sizes = (ctx: CommandContext) => {
  const k = dimScale(ctx.doc);
  return {
    txt: num(ctx, 'DIMTXT', 2.5) * k, asz: num(ctx, 'DIMASZ', 2.5) * k, tsz: num(ctx, 'DIMTSZ', 0) * k,
    exo: num(ctx, 'DIMEXO', 0.625) * k, exe: num(ctx, 'DIMEXE', 1.25) * k, gap: num(ctx, 'DIMGAP', 0.625) * k,
    cen: num(ctx, 'DIMCEN', 2.5) * k,
  };
};
const line = (ctx: CommandContext, a: Vec2, b: Vec2) => ctx.doc.addEntity({ type: 'LINE', start: a, end: b });
const fmtAng = (ctx: CommandContext, a: number) => `${formatNumber(rad2deg(a), num(ctx, 'AUPREC', 0))}°`;
const dirv = (a: number) => ({ x: Math.cos(a), y: Math.sin(a) });

/** Arrowhead (or architectural tick) with its tip at `tip`, pointing along angle `ang`. */
const arrow = (ctx: CommandContext, tip: Vec2, ang: number) => {
  const s = sizes(ctx);
  if (s.tsz > 0) { line(ctx, polar(tip, ang + Math.PI / 4, s.tsz), polar(tip, ang + Math.PI / 4 + Math.PI, s.tsz)); return; }
  const back = polar(tip, ang + Math.PI, s.asz);
  for (const sg of [1, -1]) line(ctx, tip, polar(back, ang + (sg * Math.PI) / 2, s.asz / 6));
};

/** Readable text angle: never upside down. */
const readable = (a: number) => { const n = normAngle(a); return n > Math.PI / 2 + 1e-9 && n <= (3 * Math.PI) / 2 + 1e-9 ? n - Math.PI : n; };

/** Text centred on `at` along angle `ang`, sitting `lift` above the line. */
const textOn = (ctx: CommandContext, at: Vec2, ang: number, value: string, lift = sizes(ctx).gap) => {
  const s = sizes(ctx), a = readable(ang), w = textWidth(value, s.txt);
  const pos = add(add(at, scale(dirv(a), -w / 2)), scale(dirv(a + Math.PI / 2), lift));
  ctx.doc.addEntity({ type: 'TEXT', position: pos, height: s.txt, rotation: a, value, style: 'Standard' });
};

/** Horizontal text whose middle-left (or middle-right) is at `at`. */
const textBeside = (ctx: CommandContext, at: Vec2, value: string, toLeft: boolean, height = sizes(ctx).txt) => {
  const w = textWidth(value, height);
  ctx.doc.addEntity({ type: 'TEXT', position: { x: toLeft ? at.x - w : at.x, y: at.y - height / 2 }, height, rotation: 0, value, style: 'Standard' });
};

// ─── Dimensions ────────────────────────────────────────────────────────────

export const alignedDimension = (ctx: CommandContext, p1: Vec2, p2: Vec2, loc: Vec2, override?: string) =>
  asDimension(ctx, { kind: 'aligned', p1, p2, loc, value: dist(p1, p2), ...(override !== undefined && { text: override }) }, () => alignedDimensionDraw(ctx, p1, p2, loc, override));
const alignedDimensionDraw = (ctx: CommandContext, p1: Vec2, p2: Vec2, loc: Vec2, override?: string) => {
  const s = sizes(ctx);
  const L = dist(p1, p2);
  if (L < 1e-9) throw new Error('Extension line origins coincide.');
  const u = scale(sub(p2, p1), 1 / L), n = { x: -u.y, y: u.x };
  const off = dot(sub(loc, p1), n);
  const sg = Math.sign(off) || 1;
  const d1 = add(p1, scale(n, off)), d2 = add(p2, scale(n, off));
  for (const [o, d] of [[p1, d1], [p2, d2]] as const) {
    if (Math.abs(off) > s.exo) line(ctx, add(o, scale(n, sg * s.exo)), add(d, scale(n, sg * s.exe)));
  }
  line(ctx, d1, d2);
  const ang = angleOf(p1, p2);
  arrow(ctx, d1, ang + Math.PI); arrow(ctx, d2, ang);
  const value = override ?? fmtLen(ctx, L);
  textOn(ctx, mid(d1, d2), ang, value);
  return value;
};

/** Center mark (DIMCEN > 0) for circles and arcs. */
const centerMark = (ctx: CommandContext, c: Vec2) => {
  const m = sizes(ctx).cen;
  if (m <= 0) return;
  line(ctx, { x: c.x - m, y: c.y }, { x: c.x + m, y: c.y });
  line(ctx, { x: c.x, y: c.y - m }, { x: c.x, y: c.y + m });
};

export const radialDimension = (ctx: CommandContext, c: Vec2, r: number, loc: Vec2, diameter: boolean, override?: string) =>
  asDimension(ctx, { kind: diameter ? 'diameter' : 'radial', p1: c, loc, value: diameter ? 2 * r : r, ...(override !== undefined && { text: override }) }, () => radialDimensionDraw(ctx, c, r, loc, diameter, override));
const radialDimensionDraw = (ctx: CommandContext, c: Vec2, r: number, loc: Vec2, diameter: boolean, override?: string) => {
  const a = angleOf(c, loc);
  const P = polar(c, a, r), Q = polar(c, a + Math.PI, r);
  const value = override ?? `${diameter ? 'Ø' : 'R'}${fmtLen(ctx, diameter ? 2 * r : r)}`;
  const outside = dist(c, loc) > r;
  centerMark(ctx, c);
  if (diameter) {
    line(ctx, Q, outside ? loc : P);
    arrow(ctx, P, a); arrow(ctx, Q, a + Math.PI);
  } else {
    line(ctx, outside ? loc : c, P);
    arrow(ctx, P, outside ? a + Math.PI : a);
  }
  if (outside) {
    // Short horizontal landing, text beside it (AutoCAD's default for outside text).
    const right = Math.cos(a) >= 0, land = sizes(ctx).asz;
    const end = { x: loc.x + (right ? land : -land), y: loc.y };
    line(ctx, loc, end);
    textBeside(ctx, { x: end.x + (right ? 1 : -1) * sizes(ctx).gap, y: end.y }, value, !right);
  } else textOn(ctx, mid(c, P), a, value);
  return value;
};

/** Angular dimension: arc of radius |loc - v| from angle a0 sweeping CCW by `sweep`. */
export const angularDimension = (ctx: CommandContext, v: Vec2, a0: number, sweep: number, loc: Vec2, ends: [Vec2, Vec2], override?: string) =>
  asDimension(ctx, { kind: 'angular', p1: ends[0], p2: ends[1], loc, vertex: v, value: Math.abs(sweep), ...(override !== undefined && { text: override }) }, () => angularDimensionDraw(ctx, v, a0, sweep, loc, ends, override));
const angularDimensionDraw = (ctx: CommandContext, v: Vec2, a0: number, sweep: number, loc: Vec2, ends: [Vec2, Vec2], override?: string) => {
  const s = sizes(ctx);
  const R = dist(v, loc);
  if (R < 1e-9) throw new Error('Dimension arc location is on the vertex.');
  const a1 = a0 + sweep;
  ctx.doc.addEntity({ type: 'ARC', center: v, radius: R, startAngle: normAngle(a0), endAngle: normAngle(a1) });
  // Extension lines from the measured objects out to the dimension arc.
  for (const [e, a] of [[ends[0], a0], [ends[1], a1]] as const) {
    const de = dist(v, e);
    if (R > de + s.exo) line(ctx, polar(v, a, de + s.exo), polar(v, a, R + s.exe));
  }
  arrow(ctx, polar(v, a0, R), a0 - Math.PI / 2);
  arrow(ctx, polar(v, a1, R), a1 + Math.PI / 2);
  const value = override ?? fmtAng(ctx, sweep);
  const am = a0 + sweep / 2;
  textOn(ctx, polar(v, am, R), am - Math.PI / 2, value);
  return value;
};

/** Of the four sectors formed by two lines through v, the one containing loc. */
const sectorAt = (v: Vec2, d1: Vec2, d2: Vec2, loc: Vec2): { a0: number; sweep: number; flip: [number, number] } => {
  const la = angleOf(v, loc);
  for (const s1 of [1, -1]) for (const s2 of [1, -1]) {
    const A = Math.atan2(d1.y * s1, d1.x * s1), B = Math.atan2(d2.y * s2, d2.x * s2);
    for (const [from, to, fl] of [[A, B, [s1, s2]], [B, A, [s2, s1]]] as const) {
      const sw = normAngle(to - from);
      if (sw > 1e-9 && sw < Math.PI + 1e-9 && normAngle(la - from) <= sw) return { a0: from, sweep: sw, flip: fl as [number, number] };
    }
  }
  return { a0: Math.atan2(d1.y, d1.x), sweep: normAngle(Math.atan2(d2.y, d2.x) - Math.atan2(d1.y, d1.x)), flip: [1, 1] };
};

/** Shared text-override loop for "Specify dimension line location or [Mtext/Text/Angle]". */
function* locate(ctx: CommandContext, message: string, base?: Vec2): Gen<{ loc: Vec2; text?: string } | null> {
  let text: string | undefined;
  for (;;) {
    const l = yield { type: 'point', message, keywords: ['Mtext', 'Text'], ...(base && { base }) };
    if (l.kind === 'keyword') {
      const t = yield { type: 'string', message: 'Enter dimension text' };
      if (t.kind === 'string' && t.value.trim()) text = t.value.trim();
      continue;
    }
    if (!isPoint(l)) return null;
    return { loc: l.point, ...(text !== undefined && { text }) };
  }
}

const DIMALIGNED: CommandDefinition = {
  name: 'DIMALIGNED',
  *run(ctx) {
    let a = yield { type: 'point', message: 'Specify first extension line origin', allowNone: true, defaultValue: 'select object' };
    let p1: Vec2, p2: Vec2;
    if (a.kind === 'none' || a.kind === 'string') {
      a = yield { type: 'entity', message: 'Select object to dimension' };
      if (a.kind !== 'entity') return;
      const e = ctx.doc.require(a.handle);
      if (e.type !== 'LINE') { ctx.print('Select a line.'); return; }
      p1 = e.start; p2 = e.end;
    } else {
      if (!isPoint(a)) return;
      const b = yield { type: 'point', message: 'Specify second extension line origin', base: a.point };
      if (!isPoint(b)) return;
      p1 = a.point; p2 = b.point;
    }
    const l = yield* locate(ctx, 'Specify dimension line location', mid(p1, p2));
    if (!l) return;
    ctx.print(`Dimension text = ${alignedDimension(ctx, p1, p2, l.loc, l.text)}`);
  },
};

function* radial(ctx: CommandContext, diameter: boolean, picked?: { handle: Handle }): Gen<void> {
  let h = picked?.handle;
  if (!h) {
    const s = yield { type: 'entity', message: 'Select arc or circle' };
    if (s.kind !== 'entity') return;
    h = s.handle;
  }
  const e = ctx.doc.require(h);
  if (e.type !== 'ARC' && e.type !== 'CIRCLE') { ctx.print('Object selected is not a circle or arc.'); return; }
  ctx.print(`Dimension text = ${diameter ? 'Ø' : 'R'}${fmtLen(ctx, diameter ? 2 * e.radius : e.radius)}`);
  const l = yield* locate(ctx, 'Specify dimension line location', e.center);
  if (!l) return;
  radialDimension(ctx, e.center, e.radius, l.loc, diameter, l.text);
}

const DIMRADIUS: CommandDefinition = { name: 'DIMRADIUS', *run(ctx) { yield* radial(ctx, false); } };
const DIMDIAMETER: CommandDefinition = { name: 'DIMDIAMETER', *run(ctx) { yield* radial(ctx, true); } };

function* angular(ctx: CommandContext, first?: { handle: Handle; point: Vec2 }): Gen<void> {
  let s: PromptResult | undefined = first ? { kind: 'entity', ...first } : undefined;
  if (!s) s = yield { type: 'entity', message: 'Select arc, circle, line, or <specify vertex>', allowNone: true };
  let v: Vec2, a0: number, sweep: number, ends: [Vec2, Vec2];
  if (s.kind === 'none') {
    const pv = yield { type: 'point', message: 'Specify angle vertex' };
    if (!isPoint(pv)) return;
    const pa = yield { type: 'point', message: 'Specify first angle endpoint', base: pv.point };
    if (!isPoint(pa)) return;
    const pb = yield { type: 'point', message: 'Specify second angle endpoint', base: pv.point };
    if (!isPoint(pb)) return;
    v = pv.point;
    const A = angleOf(v, pa.point), B = angleOf(v, pb.point);
    a0 = A; sweep = normAngle(B - A); ends = [pa.point, pb.point];
    if (sweep > Math.PI) { a0 = B; sweep = TAU - sweep; ends = [pb.point, pa.point]; }
  } else if (s.kind === 'entity') {
    const e = ctx.doc.require(s.handle);
    if (e.type === 'ARC') {
      v = e.center; a0 = e.startAngle; sweep = normAngle(e.endAngle - e.startAngle) || TAU;
      ends = [polar(v, e.startAngle, e.radius), polar(v, e.endAngle, e.radius)];
    } else if (e.type === 'CIRCLE') {
      const p2 = yield { type: 'point', message: 'Specify second angle endpoint', base: e.center };
      if (!isPoint(p2)) return;
      v = e.center; const A = angleOf(v, s.point), B = angleOf(v, p2.point);
      a0 = A; sweep = normAngle(B - A); ends = [s.point, p2.point];
    } else if (e.type === 'LINE') {
      const t = yield { type: 'entity', message: 'Select second line' };
      if (t.kind !== 'entity') return;
      const e2 = ctx.doc.require(t.handle);
      if (e2.type !== 'LINE') { ctx.print('Select a line.'); return; }
      const u1 = sub(e.end, e.start), u2 = sub(e2.end, e2.start);
      const den = cross(u1, u2);
      if (Math.abs(den) < 1e-12) { ctx.print('Lines are parallel.'); return; }
      v = add(e.start, scale(u1, cross(sub(e2.start, e.start), u2) / den));
      const l = yield* locate(ctx, 'Specify dimension arc line location', v);
      if (!l) return;
      const sec = sectorAt(v, u1, u2, l.loc);
      const far = (ln: { start: Vec2; end: Vec2 }, ang: number) =>
        [ln.start, ln.end].reduce((best, p) => (dot(sub(p, v), dirv(ang)) > dot(sub(best, v), dirv(ang)) ? p : best), v);
      ends = [far(e, sec.a0), far(e2, sec.a0 + sec.sweep)];
      ctx.print(`Dimension text = ${angularDimension(ctx, v, sec.a0, sec.sweep, l.loc, ends, l.text)}`);
      return;
    } else { ctx.print('Select an arc, circle or line.'); return; }
  } else return;
  const l = yield* locate(ctx, 'Specify dimension arc line location', v);
  if (!l) return;
  ctx.print(`Dimension text = ${angularDimension(ctx, v, a0, sweep, l.loc, ends, l.text)}`);
}

const DIMANGULAR: CommandDefinition = { name: 'DIMANGULAR', *run(ctx) { yield* angular(ctx); } };

export const ordinateDimension = (ctx: CommandContext, feature: Vec2, end: Vec2, axis: 'X' | 'Y' | 'auto', override?: string) => {
  // Leader mostly vertical → X datum (shows the X coordinate), as in AutoCAD. Stored so a rebuild keeps the datum.
  const xDatum = axis === 'auto' ? Math.abs(end.y - feature.y) >= Math.abs(end.x - feature.x) : axis === 'X';
  return asDimension(ctx, { kind: 'ordinate', p1: feature, loc: end, vertical: xDatum, ...(override !== undefined && { text: override }) }, () => ordinateDimensionDraw(ctx, feature, end, xDatum ? 'X' : 'Y', override));
};
const ordinateDimensionDraw = (ctx: CommandContext, feature: Vec2, end: Vec2, axis: 'X' | 'Y' | 'auto', override?: string) => {
  const s = sizes(ctx);
  const org = (ctx.doc.sysvars.UCSORG as Vec2 | undefined) ?? { x: 0, y: 0 };
  // Leader mostly vertical → X datum (shows the X coordinate), as in AutoCAD.
  const xDatum = axis === 'auto' ? Math.abs(end.y - feature.y) >= Math.abs(end.x - feature.x) : axis === 'X';
  const value = override ?? fmtLen(ctx, xDatum ? feature.x - org.x : feature.y - org.y);
  const e = xDatum ? { x: feature.x, y: end.y } : { x: end.x, y: feature.y };
  const sg = xDatum ? Math.sign(e.y - feature.y) || 1 : Math.sign(e.x - feature.x) || 1;
  const start = xDatum ? { x: feature.x, y: feature.y + sg * s.exo } : { x: feature.x + sg * s.exo, y: feature.y };
  line(ctx, start, e);
  if (xDatum) {
    const w = textWidth(value, s.txt);
    ctx.doc.addEntity({ type: 'TEXT', position: { x: e.x + s.txt / 2, y: sg > 0 ? e.y + s.gap : e.y - s.gap - w }, height: s.txt, rotation: Math.PI / 2, value, style: 'Standard' });
  } else textBeside(ctx, { x: e.x + sg * s.gap, y: e.y }, value, sg < 0);
  return value;
};

function* ordinate(ctx: CommandContext): Gen<void> {
  const f = yield { type: 'point', message: 'Specify feature location' };
  if (!isPoint(f)) return;
  let axis: 'X' | 'Y' | 'auto' = 'auto';
  let text: string | undefined;
  for (;;) {
    const l = yield { type: 'point', message: 'Specify leader endpoint', keywords: ['Xdatum', 'Ydatum', 'Text'], base: f.point };
    if (l.kind === 'keyword') {
      if (l.value === 'Xdatum' || l.value === 'Ydatum') axis = l.value === 'Xdatum' ? 'X' : 'Y';
      else { const t = yield { type: 'string', message: 'Enter dimension text' }; if (t.kind === 'string' && t.value.trim()) text = t.value.trim(); }
      continue;
    }
    if (!isPoint(l)) return;
    ctx.print(`Dimension text = ${ordinateDimension(ctx, f.point, l.point, axis, text)}`);
    return;
  }
}
const DIMORDINATE: CommandDefinition = { name: 'DIMORDINATE', *run(ctx) { yield* ordinate(ctx); } };

/** DIM: one command for every dimension type, chosen from what is picked. Repeats until Enter. */
const DIM: CommandDefinition = {
  name: 'DIM',
  *run(ctx) {
    /** Op-count marks, one per finished dimension, for in-command Undo. */
    const marks: number[] = [];
    for (;;) {
      const before = ctx.doc.undo.openOpCount;
      const r = yield { type: 'point', message: 'Specify first extension line origin', keywords: ['Object', 'Angular', 'Ordinate', 'Radius', 'Diameter', 'aLigned', 'Undo'], allowNone: true };
      if (r.kind === 'keyword') {
        if (r.value === 'Object') {
          const o = yield { type: 'entity', message: 'Select a line, arc or circle' };
          if (o.kind !== 'entity') continue;
          const e = ctx.doc.require(o.handle);
          if (e.type === 'CIRCLE') yield* radial(ctx, true, o);
          else if (e.type === 'ARC') yield* radial(ctx, false, o);
          else if (e.type === 'LINE') {
            const l = yield* locate(ctx, 'Specify dimension line location', mid(e.start, e.end));
            if (!l) continue;
            // Horizontal/vertical lines get a linear dimension, sloped ones an aligned one.
            const axial = Math.abs(e.start.x - e.end.x) < 1e-9 || Math.abs(e.start.y - e.end.y) < 1e-9;
            if (axial) linearDimension(ctx, e.start, e.end, l.loc, 'auto', l.text);
            else alignedDimension(ctx, e.start, e.end, l.loc, l.text);
          } else ctx.print('Select a line, arc or circle.');
        } else if (r.value === 'Angular') yield* angular(ctx);
        else if (r.value === 'Ordinate') yield* ordinate(ctx);
        else if (r.value === 'Radius' || r.value === 'Diameter') yield* radial(ctx, r.value === 'Diameter');
        else if (r.value === 'aLigned') {
          const a = yield { type: 'point', message: 'Specify first extension line origin' };
          if (!isPoint(a)) continue;
          const b = yield { type: 'point', message: 'Specify second extension line origin', base: a.point };
          if (!isPoint(b)) continue;
          const l = yield* locate(ctx, 'Specify dimension line location', mid(a.point, b.point));
          if (l) alignedDimension(ctx, a.point, b.point, l.loc, l.text);
        } else if (r.value === 'Undo') {
          if (marks.length) ctx.doc.undo.revertTo(marks.pop()!); else ctx.print('Nothing to undo.');
          continue;
        }
        if (ctx.doc.undo.openOpCount > before) marks.push(before);
        continue;
      }
      if (!isPoint(r)) return;
      const b = yield { type: 'point', message: 'Specify second extension line origin', base: r.point };
      if (!isPoint(b)) continue;
      const l = yield* locate(ctx, 'Specify dimension line location', mid(r.point, b.point));
      if (l) { linearDimension(ctx, r.point, b.point, l.loc, 'auto', l.text); marks.push(before); }
    }
  },
};

// ─── Leaders and multiline text ────────────────────────────────────────────

/** Leader polyline with an arrow at the first point and text after a short landing. */
export const leader = (ctx: CommandContext, pts: Vec2[], lines: string[]) =>
  asDimension(ctx, { kind: 'leader', p1: pts[0], loc: pts[pts.length - 1] }, () => leaderDraw(ctx, pts, lines));
const leaderDraw = (ctx: CommandContext, pts: Vec2[], lines: string[]) => {
  const s = sizes(ctx);
  for (let i = 1; i < pts.length; i++) line(ctx, pts[i - 1]!, pts[i]!);
  if (pts.length >= 2) arrow(ctx, pts[0]!, angleOf(pts[1]!, pts[0]!));
  const last = pts.at(-1)!, prev = pts.at(-2) ?? last;
  const right = last.x >= prev.x;
  const land = { x: last.x + (right ? s.asz : -s.asz), y: last.y };
  line(ctx, last, land);
  const lh = s.txt * 1.6667;
  // First line is centred on the landing, the rest follow below.
  lines.forEach((t, i) => textBeside(ctx, { x: land.x + (right ? s.gap : -s.gap), y: land.y - i * lh }, t, !right));
};

function* textLines(message: string): Gen<string[]> {
  const out: string[] = [];
  for (;;) {
    const t = yield { type: 'string', message: out.length ? 'Enter next line of annotation text' : message, allowNone: true };
    if (t.kind !== 'string' || !t.value.trim()) return out;
    out.push(t.value);
  }
}

const QLEADER: CommandDefinition = {
  name: 'QLEADER',
  *run(ctx) {
    const a = yield { type: 'point', message: 'Specify first leader point', keywords: ['Settings'] };
    if (a.kind === 'keyword') { ctx.print('Leader settings: Annotation=MText, Points=3, Arrowhead=Closed filled (fixed).'); return; }
    if (!isPoint(a)) return;
    const pts = [a.point];
    while (pts.length < 3) {
      const r = yield { type: 'point', message: 'Specify next point', base: pts.at(-1)!, allowNone: true };
      if (!isPoint(r)) break;
      pts.push(r.point);
    }
    if (pts.length < 2) return;
    yield { type: 'distance', message: 'Specify text width', defaultValue: 0, allowNone: true };
    const lines = yield* textLines('Enter first line of annotation text');
    leader(ctx, pts, lines);
  },
};

const MLEADER: CommandDefinition = {
  name: 'MLEADER',
  *run(ctx) {
    const a = yield { type: 'point', message: 'Specify leader arrowhead location', keywords: ['leader Landing first', 'Content first', 'Options'] };
    let tip: Vec2, landing: Vec2;
    if (a.kind === 'keyword' && a.value !== 'Options') {
      const l = yield { type: 'point', message: 'Specify leader landing location' };
      if (!isPoint(l)) return;
      const t = yield { type: 'point', message: 'Specify leader arrowhead location', base: l.point };
      if (!isPoint(t)) return;
      tip = t.point; landing = l.point;
    } else {
      if (a.kind === 'keyword') ctx.print('Multileader options: leader type Straight, arrowhead Closed filled, content MText.');
      const t = a.kind === 'point' ? a : yield { type: 'point', message: 'Specify leader arrowhead location' };
      if (!isPoint(t)) return;
      const l = yield { type: 'point', message: 'Specify leader landing location', base: t.point };
      if (!isPoint(l)) return;
      tip = t.point; landing = l.point;
    }
    const lines = yield* textLines('Enter text');
    leader(ctx, [tip, landing], lines);
  },
};

type Just = 'TL' | 'TC' | 'TR' | 'ML' | 'MC' | 'MR' | 'BL' | 'BC' | 'BR';
const JUSTS: Just[] = ['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

/** Word-wrap a paragraph to a width (0 = no wrapping). */
export const wrapText = (value: string, height: number, width: number): string[] => {
  if (!(width > 0)) return [value];
  const out: string[] = [];
  let cur = '';
  for (const w of value.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && textWidth(next, height) > width) { out.push(cur); cur = w; } else cur = next;
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
};

/** Lay out lines of TEXT inside a frame (MTEXT is stored as one TEXT per line). */
export const placeLines = (
  ctx: CommandContext, corner: Vec2, width: number, lines: string[], height: number, rotation: number, just: Just,
) => {
  const lh = height * 1.6667;
  const total = (lines.length - 1) * lh + height;
  const vy = just[0] === 'T' ? -height : just[0] === 'M' ? total / 2 - height : total - height;
  const ux = dirv(rotation), uy = dirv(rotation + Math.PI / 2);
  lines.forEach((t, i) => {
    const w = textWidth(t, height);
    const x = just[1] === 'L' ? 0 : just[1] === 'C' ? (width > 0 ? width / 2 : 0) - w / 2 : (width > 0 ? width : 0) - w;
    const y = vy - i * lh;
    ctx.doc.addEntity({ type: 'TEXT', position: add(corner, add(scale(ux, x), scale(uy, y))), height, rotation, value: t, style: 'Standard' });
  });
};

const MTEXT: CommandDefinition = {
  name: 'MTEXT',
  *run(ctx) {
    let height = num(ctx, 'TEXTSIZE', 2.5), rotation = 0, just: Just = 'TL', spacing = 1;
    ctx.print(`Current text style:  "Standard"  Text height:  ${fmtLen(ctx, height)}`);
    const a = yield { type: 'point', message: 'Specify first corner' };
    if (!isPoint(a)) return;
    let width = 0;
    let columns: { count: number; gutter: number; height?: number } | null = null;
    for (;;) {
      const b = yield { type: 'point', message: 'Specify opposite corner', keywords: ['Height', 'Justify', 'Line spacing', 'Rotation', 'Style', 'Width', 'Columns'], base: a.point };
      if (b.kind === 'keyword') {
        if (b.value === 'Height') {
          const h = yield { type: 'distance', message: 'Specify height', base: a.point, defaultValue: height };
          if (h.kind === 'number' && h.value > 0) { height = h.value; ctx.doc.setSysVar('TEXTSIZE', height); }
        } else if (b.value === 'Justify') {
          const j = yield { type: 'keyword', message: 'Enter justification', keywords: JUSTS, defaultValue: just };
          if (j.kind === 'keyword') just = j.value as Just;
        } else if (b.value === 'Rotation') {
          const r = yield { type: 'angle', message: 'Specify rotation angle', base: a.point, defaultValue: 0 };
          if (r.kind === 'number') rotation = r.value;
        } else if (b.value === 'Style') {
          ctx.print('Only the "Standard" text style is available.');
        } else if (b.value === 'Columns') {
          const k = yield { type: 'keyword', message: 'Enter column type', keywords: ['Static', 'No columns'], defaultValue: 'Static' };
          if (k.kind === 'keyword' && k.value === 'No columns') { columns = null; continue; }
          if (k.kind !== 'keyword' && k.kind !== 'none') continue;
          const n: PromptResult = yield { type: 'integer', message: 'Specify number of columns', defaultValue: columns?.count ?? 2 };
          const count: number = n.kind === 'number' ? Math.max(1, Math.min(100, Math.round(n.value))) : columns?.count ?? 2;
          const g: PromptResult = yield { type: 'distance', message: 'Specify gutter width', base: a.point, defaultValue: columns?.gutter ?? height * 5 };
          const gutter: number = g.kind === 'number' && g.value >= 0 ? g.value : columns?.gutter ?? height * 5;
          const c: PromptResult = yield { type: 'distance', message: 'Specify column height (Enter = from the opposite corner)', base: a.point, allowNone: true };
          columns = { count, gutter, ...(c.kind === 'number' && c.value > 0 && { height: c.value }) };
        } else if (b.value === 'Line spacing') {
          const sp = yield { type: 'distance', message: 'Enter line spacing factor', defaultValue: spacing };
          if (sp.kind === 'number' && sp.value > 0) spacing = Math.min(10, sp.value);
        } else if (b.value === 'Width') {
          const w = yield { type: 'distance', message: 'Specify width', base: a.point };
          if (w.kind === 'number') { width = w.value; break; }
        }
        continue;
      }
      if (!isPoint(b)) return;
      // Frame width along the text direction; the frame's top-left is the insertion corner.
      // With columns, the corner gives one column's width and height.
      const d = sub(b.point, a.point);
      width = Math.abs(dot(d, dirv(rotation)));
      if (columns && columns.height === undefined) columns.height = Math.abs(dot(d, dirv(rotation + Math.PI / 2))) || height * 10;
      if (columns) width = Math.max(0, width);
      break;
    }
    const t = yield { type: 'string', message: 'Enter text (\\P = new paragraph)', allowNone: true, multiline: true };
    if (t.kind !== 'string') return;
    const value = t.value.replace(/\\P/g, '\n').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
    if (!value.trim()) return;
    // One MTEXT object: the frame's top-left corner, wrapped to the frame width (an annotative style sizes it for paper).
    const ann = annotativeText(ctx.doc, height);
    const f = ann.height / height;
    const made = ctx.doc.addEntity({ type: 'TEXT', position: a.point, height: ann.height, rotation, value, style: 'Standard', mtext: {
      width: width * (ann.anno ? f : 1), ...(just !== 'TL' && { just }), ...(spacing !== 1 && { spacing }),
      ...(columns && columns.count > 1 && { columns: { count: columns.count, gutter: columns.gutter * (ann.anno ? f : 1), height: (columns.height ?? height * 10) * (ann.anno ? f : 1) } }),
    }, ...(ann.anno && { anno: ann.anno }) });
    if (value.includes('%<')) updateFields(ctx.doc, [made.handle], { fileName: ctx.host.fileName?.() });
  },
};

// ─── Inquiry ───────────────────────────────────────────────────────────────

const pt = (ctx: CommandContext, p: Vec2) => `X=${formatNumber(p.x, num(ctx, 'LUPREC', 4))}  Y=${formatNumber(p.y, num(ctx, 'LUPREC', 4))}  Z=${formatNumber(0, num(ctx, 'LUPREC', 4))}`;

/** Area and perimeter of a closed object, or null. */
export const entityAreaPerimeter = (e: CadEntity): { area: number; perimeter: number } | null => {
  if (e.type === 'CIRCLE') return { area: Math.PI * e.radius ** 2, perimeter: TAU * e.radius };
  if (e.type === 'ELLIPSE') {
    const a = len(e.majorAxis), b = a * e.ratio;
    const full = Math.abs(normAngle(e.endParam - e.startParam)) < 1e-9 || Math.abs(e.endParam - e.startParam - TAU) < 1e-9;
    if (!full) return null;
    // Ramanujan's perimeter approximation.
    return { area: Math.PI * a * b, perimeter: Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))) };
  }
  if (e.type === 'HATCH') return { area: hatchArea(hatchRings(e)), perimeter: hatchRings(e).reduce((a, r) => a + r.reduce((s, q, i) => s + dist(q, r[(i + 1) % r.length]!), 0), 0) };
  const p = entityPath(e);
  if (!p) return null;
  // Open polylines and arcs are measured as if closed (AutoCAD's AREA Object rule).
  return { area: pathArea(p.segs), perimeter: pathLength(p) };
};

export const listEntity = (ctx: CommandContext, e: CadEntity): string[] => {
  const L = (n: number) => fmtLen(ctx, n);
  const out = [`${e.type.padStart(12)}  Layer: "${e.layer}"`, `${''.padStart(12)}  Space: ${e.space === 'model' ? 'Model space' : e.space}`, `${''.padStart(12)}  Handle = ${e.handle}`];
  const c = e.color.kind === 'aci' ? (e.color.index === 256 ? 'BYLAYER' : e.color.index === 0 ? 'BYBLOCK' : String(e.color.index)) : `${e.color.r},${e.color.g},${e.color.b}`;
  if (c !== 'BYLAYER') out.push(`  Color: ${c}`);
  if (e.linetype !== 'ByLayer') out.push(`  Linetype: ${e.linetype}`);
  switch (e.type) {
    case 'LINE': {
      const d = sub(e.end, e.start);
      out.push(`  from point, ${pt(ctx, e.start)}`, `  to point,   ${pt(ctx, e.end)}`,
        `  Length = ${L(len(d))},  Angle in XY Plane = ${fmtAng(ctx, normAngle(Math.atan2(d.y, d.x)))}`,
        `  Delta X = ${L(d.x)}, Delta Y = ${L(d.y)}, Delta Z = ${L(0)}`);
      break;
    }
    case 'CIRCLE': out.push(`  center point, ${pt(ctx, e.center)}`, `  radius ${L(e.radius)}`, `  circumference ${L(TAU * e.radius)}`, `  area ${formatNumber(Math.PI * e.radius ** 2, num(ctx, 'LUPREC', 4))}`); break;
    case 'ARC': out.push(`  center point, ${pt(ctx, e.center)}`, `  radius ${L(e.radius)}`, `  start angle ${fmtAng(ctx, e.startAngle)}`, `  end angle ${fmtAng(ctx, e.endAngle)}`, `  length ${L(entityLength(e))}`); break;
    case 'LWPOLYLINE': {
      const ap = entityAreaPerimeter(e);
      out.push(`  ${e.closed ? 'Closed' : 'Open'}`, `  Constant width ${L(e.constantWidth)}`);
      if (ap) out.push(`  area ${formatNumber(ap.area, num(ctx, 'LUPREC', 4))}`, `  ${e.closed ? 'perimeter' : 'length'} ${L(ap.perimeter)}`);
      for (const v of e.vertices) out.push(`  at point  ${pt(ctx, v)}${v.bulge ? `  bulge ${formatNumber(v.bulge, 4)}` : ''}`);
      break;
    }
    case 'ELLIPSE': {
      const a = len(e.majorAxis);
      out.push(`  Center: ${pt(ctx, e.center)}`, `  Major Axis: ${L(a)}`, `  Minor Axis: ${L(a * e.ratio)}`, `  Radius Ratio: ${formatNumber(e.ratio, 4)}`);
      if (Math.abs(e.endParam - e.startParam - TAU) > 1e-9) out.push(`  Start: ${pt(ctx, ellipsePoint(e, e.startParam))}`, `  End: ${pt(ctx, ellipsePoint(e, e.endParam))}`);
      break;
    }
    case 'TEXT': out.push(`  Style = "${e.style}"`, `  start point ${pt(ctx, e.position)}`, `  height ${L(e.height)}`, `  text ${e.value}`, `  rotation angle ${fmtAng(ctx, normAngle(e.rotation))}`); break;
    case 'POINT': out.push(`  at point, ${pt(ctx, e.position)}`); break;
    case 'RAY': case 'XLINE': out.push(`  base point, ${pt(ctx, e.base)}`, `  direction angle ${fmtAng(ctx, normAngle(Math.atan2(e.dir.y, e.dir.x)))}`); break;
    case 'HATCH': {
      const ap = entityAreaPerimeter(e)!;
      out.push(`  Pattern: ${e.gradient ? `gradient ${e.gradient.name}` : e.pattern}${e.pattern !== 'SOLID' && !e.gradient ? `  scale ${formatNumber(e.scale, 4)}  angle ${fmtAng(ctx, normAngle(e.angle))}` : ''}`,
        `  Boundaries: ${e.loops.length}`, `  Area: ${formatNumber(ap.area, num(ctx, 'LUPREC', 4))}`, `  Perimeter: ${fmtLen(ctx, ap.perimeter)}`);
      break;
    }
    case '3DSOLID': {
      const bb = entityBBox(e);
      out.push(`  Shape: ${e.shape.kind}`, `  Volume: ${formatNumber(shapeVolume(e.shape) * Math.abs(mat4Det3(e.matrix)), num(ctx, 'LUPREC', 4))}`,
        `  Plan extents: ${pt(ctx, { x: bb.minX, y: bb.minY })} to ${pt(ctx, { x: bb.maxX, y: bb.maxY })}`);
      break;
    }
  }
  return out;
};

const LIST: CommandDefinition = {
  name: 'LIST', noUndo: true,
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    for (const h of hs) for (const l of listEntity(ctx, ctx.doc.require(h))) ctx.print(l);
  },
};

/** Area of a polygon by its corner points (shoelace). */
const polygonArea = (pts: Vec2[]) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) a += cross(pts[i]!, pts[(i + 1) % pts.length]!);
  return Math.abs(a) / 2;
};

/** AREA / MEASUREGEOM Area: points, Object, Add and Subtract modes. Returns the final total. */
function* areaFlow(ctx: CommandContext): Gen<void> {
  const P = num(ctx, 'LUPREC', 4);
  let mode: 'none' | 'add' | 'sub' = 'none';
  let total = 0;
  const report = (area: number, per: number) => {
    ctx.print(`Area = ${formatNumber(area, P)}, Perimeter = ${fmtLen(ctx, per)}`);
    if (mode !== 'none') { total += mode === 'add' ? area : -area; ctx.print(`Total area = ${formatNumber(total, P)}`); }
  };
  for (;;) {
    const kws = mode === 'none' ? ['Object', 'Add area', 'Subtract area'] : ['Object', mode === 'add' ? 'Subtract area' : 'Add area', 'eXit'];
    const r = yield { type: 'point', message: mode === 'none' ? 'Specify first corner point' : `Specify first corner point (${mode.toUpperCase()} mode)`, keywords: kws, allowNone: mode !== 'none' };
    if (r.kind === 'keyword') {
      if (r.value === 'eXit') return;
      if (r.value === 'Add area') { mode = 'add'; continue; }
      if (r.value === 'Subtract area') { mode = 'sub'; continue; }
      // Object
      for (;;) {
        const o = yield { type: 'entity', message: mode === 'none' ? 'Select objects' : `(${mode.toUpperCase()} mode) Select objects`, allowNone: true };
        if (o.kind !== 'entity') break;
        const ap = entityAreaPerimeter(ctx.doc.require(o.handle));
        if (!ap) { ctx.print('Selected object does not have an area.'); continue; }
        report(ap.area, ap.perimeter);
        if (mode === 'none') return;
      }
      continue;
    }
    if (!isPoint(r)) return;
    const pts = [r.point];
    for (;;) {
      const n = yield { type: 'point', message: pts.length < 3 ? 'Specify next point' : 'Specify next point or press ENTER for total', base: pts.at(-1)!, allowNone: true };
      if (!isPoint(n)) break;
      pts.push(n.point);
    }
    if (pts.length < 3) { ctx.print('At least three points are needed.'); if (mode === 'none') return; continue; }
    let per = 0;
    for (let i = 0; i < pts.length; i++) per += dist(pts[i]!, pts[(i + 1) % pts.length]!);
    report(polygonArea(pts), per);
    if (mode === 'none') return;
  }
}

const AREA: CommandDefinition = { name: 'AREA', noUndo: true, *run(ctx) { yield* areaFlow(ctx); } };

const MEASUREGEOM: CommandDefinition = {
  name: 'MEASUREGEOM', noUndo: true,
  *run(ctx) {
    const P = num(ctx, 'LUPREC', 4);
    let opt = 'Distance';
    for (;;) {
      const r = yield { type: 'keyword', message: 'Enter an option', keywords: ['Distance', 'Radius', 'Angle', 'ARea', 'Volume', 'eXit'], defaultValue: opt };
      if (r.kind !== 'keyword' || r.value === 'eXit') return;
      opt = r.value;
      if (opt === 'Distance') {
        const a = yield { type: 'point', message: 'Specify first point' };
        if (!isPoint(a)) continue;
        const b = yield { type: 'point', message: 'Specify second point', base: a.point };
        if (!isPoint(b)) continue;
        const d = sub(b.point, a.point);
        ctx.print(`Distance = ${fmtLen(ctx, len(d))},  Angle in XY Plane = ${fmtAng(ctx, normAngle(Math.atan2(d.y, d.x)))},  Angle from XY Plane = 0°`);
        ctx.print(`Delta X = ${fmtLen(ctx, d.x)},  Delta Y = ${fmtLen(ctx, d.y)},  Delta Z = ${fmtLen(ctx, 0)}`);
      } else if (opt === 'Radius') {
        const s = yield { type: 'entity', message: 'Select arc or circle' };
        if (s.kind !== 'entity') continue;
        const e = ctx.doc.require(s.handle);
        if (e.type !== 'ARC' && e.type !== 'CIRCLE') { ctx.print('Select an arc or circle.'); continue; }
        ctx.print(`Radius = ${fmtLen(ctx, e.radius)}`);
        ctx.print(`Diameter = ${fmtLen(ctx, 2 * e.radius)}`);
      } else if (opt === 'Angle') {
        const s = yield { type: 'entity', message: 'Select arc, circle, line, or <Specify vertex>', allowNone: true };
        let ang: number | null = null;
        if (s.kind === 'none') {
          const v = yield { type: 'point', message: 'Specify angle vertex' };
          if (!isPoint(v)) continue;
          const a = yield { type: 'point', message: 'Specify first angle endpoint', base: v.point };
          if (!isPoint(a)) continue;
          const b = yield { type: 'point', message: 'Specify second angle endpoint', base: v.point };
          if (!isPoint(b)) continue;
          ang = normAngle(angleOf(v.point, b.point) - angleOf(v.point, a.point));
          if (ang > Math.PI) ang = TAU - ang;
        } else if (s.kind === 'entity') {
          const e = ctx.doc.require(s.handle);
          if (e.type === 'ARC') ang = normAngle(e.endAngle - e.startAngle);
          else if (e.type === 'LINE') {
            const t = yield { type: 'entity', message: 'Select second line' };
            if (t.kind !== 'entity') continue;
            const e2 = ctx.doc.require(t.handle);
            if (e2.type !== 'LINE') { ctx.print('Select a line.'); continue; }
            const u = sub(e.end, e.start), w = sub(e2.end, e2.start);
            ang = Math.acos(Math.max(-1, Math.min(1, dot(u, w) / (len(u) * len(w)))));
          } else { ctx.print('Select an arc or line.'); continue; }
        } else continue;
        ctx.print(`Angle = ${fmtAng(ctx, ang)}`);
      } else if (opt === 'ARea') yield* areaFlow(ctx);
      else if (opt === 'Volume') {
        const s = yield { type: 'entity', message: 'Select a 3D solid' };
        if (s.kind !== 'entity') continue;
        const e = ctx.doc.require(s.handle);
        if (e.type !== '3DSOLID') { ctx.print('Select a 3D solid.'); continue; }
        ctx.print(`Volume = ${formatNumber(shapeVolume(e.shape) * Math.abs(mat4Det3(e.matrix)), P)}`);
      }
    }
  },
};

export const ANNOTATE2_COMMANDS: CommandDefinition[] = [
  DIM, DIMALIGNED, DIMANGULAR, DIMRADIUS, DIMDIAMETER, DIMORDINATE, QLEADER, MLEADER, MTEXT,
  LIST, AREA, MEASUREGEOM,
];
