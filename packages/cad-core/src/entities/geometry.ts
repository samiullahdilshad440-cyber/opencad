import { apply, applyDir, isReflection, scaleFactor, type Affine2 } from '../math/affine';
import { normAngle, TAU } from '../math/angle';
import { bboxFromPoints, emptyBBox, expandPoint, unionBBox, type BBox } from '../math/bbox';
import {
  arcPrim, arcSweep, bulgeToPrim, circlePrim, distanceTo, ray, segment, xline, type ArcPrim, type Prim,
} from '../math/primitives';
import { add, angleOf, len, polar, scale, type Vec2 } from '../math/vec';
import { mat4FromAffine2, mat4Multiply } from '../math/mat4';
import { solidMesh, transformMesh, type SolidMesh } from '../solids/mesh';
import type { AttDef, CadEntity, EllipseEntity, HatchEntity, InsertEntity, MTextFrame, PolylineEntity, SolidEntity, TextEntity } from './types';
import { fieldText } from './fields';
import { loopPoints, pointInHatch } from './hatch';
import { hasFormatting, onTextMeasure, parseMText, runWidth, textAdvance, type MTextRun } from './mtextfmt';

/** Huge extent used for bboxes of rays/xlines so they always hit viewport queries. */
export const INFINITE_EXTENT = 1e12;

/** Number of chords used to approximate ellipses for intersection/hit tests. */
const ELLIPSE_SEGMENTS = 64;

export const ellipsePoint = (e: EllipseEntity, t: number): Vec2 => {
  const minor = { x: -e.majorAxis.y * e.ratio, y: e.majorAxis.x * e.ratio };
  return add(e.center, add(scale(e.majorAxis, Math.cos(t)), scale(minor, Math.sin(t))));
};

export const polylineSegments = (pl: PolylineEntity): Prim[] => {
  const vs = pl.vertices;
  const out: Prim[] = [];
  const n = pl.closed ? vs.length : vs.length - 1;
  for (let i = 0; i < n; i++) {
    const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
    out.push(bulgeToPrim(a, b, a.bulge));
  }
  return out;
};

/** Display mesh of a solid in world coordinates (memoised per entity object — entities are immutable). */
const worldMeshCache = new WeakMap<SolidEntity, SolidMesh>();
export const solidWorldMesh = (e: SolidEntity, isolines = 4): SolidMesh => {
  let m = worldMeshCache.get(e);
  if (!m) { m = transformMesh(solidMesh(e.shape, { segments: 32, isolines }), e.matrix); worldMeshCache.set(e, m); }
  return m;
};

/** Plan-view (XY) projection of a solid's display edges — used for picking, OSNAP and 2D extents. */
const solidPrims = (e: SolidEntity): Prim[] => {
  const out: Prim[] = [];
  for (const poly of solidWorldMesh(e).edges) {
    for (let i = 3; i < poly.length; i += 3) {
      const a = { x: poly[i - 3]!, y: poly[i - 2]! }, b = { x: poly[i]!, y: poly[i + 1]! };
      if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-12) out.push(segment(a, b));
    }
  }
  return out;
};

/** A hatch's boundary loops as primitives (picking, OSNAP, extents). */
const hatchPrims = (e: HatchEntity): Prim[] =>
  e.loops.flatMap((loop) => loop.map((a, i) => bulgeToPrim(a, loop[(i + 1) % loop.length]!, a.bulge)));

/** Boundary rings of a hatch, sampled (memoised per entity object — entities are immutable). */
const ringCache = new WeakMap<HatchEntity, Vec2[][]>();
export const hatchRings = (e: HatchEntity): Vec2[][] => {
  let r = ringCache.get(e);
  if (!r) {
    let size = 0;
    for (const l of e.loops) for (const v of l) size = Math.max(size, Math.abs(v.x), Math.abs(v.y));
    r = e.loops.map((l) => loopPoints(l, Math.max(1e-6, size * 1e-5)));
    ringCache.set(e, r);
  }
  return r;
};

/** The block reference's placement as an affine map (block → world). */
export const insertAffine = (e: InsertEntity): Affine2 => ({ a: e.xAxis.x, b: e.xAxis.y, c: e.yAxis.x, d: e.yAxis.y, e: e.position.x, f: e.position.y });

/**
 * A block reference's contents in world coordinates, with layer "0" and
 * ByBlock properties resolved to the reference's own. Children carry the
 * reference's handle (picking one picks the block). Memoised per entity.
 */
let insertCache = new WeakMap<InsertEntity, CadEntity[]>();

/** ATTDISP: 0 hides every attribute, 1 shows the visible ones (normal), 2 shows invisible ones too. */
let attMode = 1;
export const setAttributeDisplay = (mode: number): void => {
  if (mode === attMode) return;
  attMode = mode;
  insertCache = new WeakMap();
};
export const attributeDisplay = (): number => attMode;

/** The text an attribute shows in a reference, or null when it is hidden. */
export const attributeText = (e: InsertEntity, d: AttDef): string | null => {
  if (attMode === 0 || (d.invisible && attMode !== 2)) return null;
  return d.constant ? d.default : e.attribs?.[d.tag] ?? d.default;
};

export const insertChildren = (e: InsertEntity): CadEntity[] => {
  let out = insertCache.get(e);
  if (out) return out;
  const m = insertAffine(e);
  out = e.entities.flatMap((c0) => {
    let c = c0;
    if (c.type === 'TEXT' && c.attdef) {
      const v = attributeText(e, c.attdef);
      if (!v) return [];
      c = { ...c, value: v };
    }
    const w = transformEntity(c, m) as CadEntity;
    w.handle = e.handle;
    w.space = e.space;
    if (w.layer === '0') w.layer = e.layer;
    if (w.color.kind === 'aci' && w.color.index === 0) w.color = e.color;
    if (/^byblock$/i.test(w.linetype)) w.linetype = e.linetype;
    if (w.lineweight === -2) w.lineweight = e.lineweight;
    return [w];
  });
  insertCache.set(e, out);
  return out;
};

/** Word-wrap one paragraph to `width` (0 = no wrapping); character width ≈ 0.6 × height. */
export const wrapParagraph = (value: string, height: number, width: number): string[] => {
  if (!(width > 0)) return [value];
  const out: string[] = [];
  let cur = '';
  for (const w of value.split(/ +/)) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && textAdvance(next, height) > width) { out.push(cur); cur = w; } else cur = next;
  }
  out.push(cur);
  return out;
};

let mtextCache = new WeakMap<TextEntity, CadEntity[]>();
onTextMeasure(() => { mtextCache = new WeakMap(); });

/**
 * A multiline text's lines as single-line TEXT, laid out in its frame. With
 * format codes (bold, italic, colour, height, stacked fractions…) each styled
 * run becomes its own TEXT, and underlines and fraction bars become LINEs.
 */
export const mtextLines = (e: TextEntity): CadEntity[] => {
  if (!e.mtext) return [e];
  let out = mtextCache.get(e);
  if (out) return out;
  // Fields show their last value; tabs (lists) need the formatted layout.
  let src = e;
  if (e.fields || e.value.includes('%<')) { const { fields, ...rest } = e; src = { ...rest, value: fieldText(e.value, fields) }; }
  out = hasFormatting(src.value) || /\t|\^I/.test(src.value) ? richLines(src) : plainLines(src);
  mtextCache.set(e, out);
  return out;
};

/** Which column a line starting `down` below the top goes in, and its offset in that column (static columns). */
const columnFlow = (cols: MTextFrame['columns'], width: number) => {
  let col = 0, top = 0;
  return (down: number, lineH: number): { dx: number; dy: number } => {
    if (cols && cols.count > 1 && col < cols.count - 1 && down - top + lineH > cols.height + 1e-9 && down > top) { col++; top = down; }
    return { dx: col * (width + (cols?.gutter ?? 0)), dy: top };
  };
};

const plainLines = (e: TextEntity): TextEntity[] => {
  const { width, spacing = 1, columns } = e.mtext!;
  const just = columns && columns.count > 1 ? `T${(e.mtext!.just ?? 'TL')[1]}` : e.mtext!.just ?? 'TL';
  const h = e.height, lh = h * 1.6667 * spacing;
  const lines = e.value.split(/\r?\n/).flatMap((p) => wrapParagraph(p, h, width));
  const total = (lines.length - 1) * lh + h;
  const vy = just[0] === 'T' ? -h : just[0] === 'M' ? total / 2 - h : total - h;
  const c = Math.cos(e.rotation), s = Math.sin(e.rotation);
  const { mtext: _m, ...base } = e;
  const flow = columnFlow(columns, width);
  return lines.map((t, i) => {
    const w = textAdvance(t, h);
    const f = flow(i * lh, h);
    const x = f.dx + (just[1] === 'L' ? 0 : just[1] === 'C' ? width / 2 - w / 2 : width - w);
    const y = vy - i * lh + f.dy;
    return { ...base, value: t, position: { x: e.position.x + c * x - s * y, y: e.position.y + s * x + c * y } };
  }).filter((l) => l.value.trim());
};

interface Token { run: MTextRun; text: string; w: number; space: boolean; tab?: boolean }

const richLines = (e: TextEntity): CadEntity[] => {
  const { width, spacing = 1, columns } = e.mtext!;
  const just = columns && columns.count > 1 ? `T${(e.mtext!.just ?? 'TL')[1]}` : e.mtext!.just ?? 'TL';
  const h = e.height;
  // Words (and stacked fractions) with their style, wrapped to the frame width.
  const lines: Token[][] = [];
  // Where each line starts (paragraph indents: the first line hangs out by `first`).
  const starts: number[] = [];
  for (const para of parseMText(e.value, h)) {
    const tokens: Token[] = [];
    for (const run of para) {
      if (run.stack) { tokens.push({ run, text: '', w: runWidth(run, h), space: false }); continue; }
      const parts = run.text.split(/( +|\t)/);
      for (const p of parts) {
        if (!p) continue;
        if (p === '\t') { tokens.push({ run, text: '', w: 0, space: false, tab: true }); continue; }
        if (/^ +$/.test(p)) { const last = tokens.at(-1); if (last) last.space = true; continue; }
        tokens.push({ run, text: p, w: runWidth({ ...run, text: p }, h), space: false });
      }
    }
    const ind = para.indent;
    const left = (ind?.left ?? 0) * h;
    let start = Math.max(0, left + (ind?.first ?? 0) * h);
    // Tab stops: the left indent (the text column of a list), the set stops, then every 4 heights.
    const nextStop = (x: number) => {
      for (const st of [left, ...(ind?.tabs ?? []).map((t) => t * h)]) if (st > x + 1e-9) return st;
      return (Math.floor(x / (4 * h) + 1e-9) + 1) * 4 * h;
    };
    let line: Token[] = [], lw = 0;
    for (const t of tokens) {
      const gap = line.length && line.at(-1)!.space ? runWidth({ ...line.at(-1)!.run, text: ' ' }, h) : 0;
      if (t.tab) t.w = nextStop(start + lw + gap) - (start + lw + gap);
      if (width > 0 && line.length && start + lw + gap + t.w > width) { lines.push(line); starts.push(start); line = []; lw = 0; start = left; if (t.tab) t.w = nextStop(start) - start; }
      lw += (line.length && line.at(-1)!.space ? gap : 0) + t.w;
      line.push(t);
    }
    lines.push(line); starts.push(start);
  }
  const lineH = (l: Token[]) => h * Math.max(1, ...l.map((t) => t.run.scale));
  const pitch = (l: Token[]) => lineH(l) * 1.6667 * spacing;
  const total = lines.reduce((a, l, i) => a + (i ? pitch(l) : 0), 0) + lineH(lines[0] ?? []);
  let y = just[0] === 'T' ? -lineH(lines[0] ?? []) : just[0] === 'M' ? total / 2 - lineH(lines[0] ?? []) : total - lineH(lines[0] ?? []);
  const c = Math.cos(e.rotation), s = Math.sin(e.rotation);
  const at = (x: number, yy: number): Vec2 => ({ x: e.position.x + c * x - s * yy, y: e.position.y + s * x + c * yy });
  const { mtext: _m, attdef: _a, ...base } = e;
  const { type: _t, position: _p, height: _h, rotation: _r, value: _v, style: _s, anno: _n, bold: _b, italic: _i, font: _f, ...common } = base;
  const out: CadEntity[] = [];
  const text = (run: MTextRun, value: string, x: number, yy: number, ht: number) => out.push({
    ...base, value, height: ht, position: at(x, yy),
    ...(run.color && { color: run.color }), ...(run.bold && { bold: true }), ...(run.italic && { italic: true }), ...(run.font && { font: run.font }),
  });
  const line = (run: MTextRun, x0: number, y0: number, x1: number, y1: number) =>
    out.push({ ...common, ...(run.color && { color: run.color }), type: 'LINE', start: at(x0, y0), end: at(x1, y1) });
  const flow = columnFlow(columns, width), y0 = y;
  let yy = y;
  lines.forEach((l, li) => {
    if (li) yy -= pitch(l);
    const f = flow(y0 - yy, lineH(l));
    y = yy + f.dy;
    const lw = l.reduce((a, t, i) => a + t.w + (i < l.length - 1 && t.space ? runWidth({ ...t.run, text: ' ' }, h) : 0), 0);
    let x = f.dx + (just[1] === 'L' ? starts[li]! : just[1] === 'C' ? width / 2 - lw / 2 : width - lw);
    // Merge neighbouring words of one style into one TEXT.
    for (let i = 0; i < l.length;) {
      const t = l[i]!;
      const hs = h * t.run.scale;
      if (t.tab) { x += t.w; i++; continue; }
      if (t.run.stack) {
        const { top, bottom, kind } = t.run.stack;
        const sh = hs * 0.45, sw = t.w;
        const tw = textAdvance(top, sh), bw = textAdvance(bottom, sh);
        if (kind === '#') {
          text(t.run, top, x, y + hs * 0.5, sh);
          line(t.run, x + tw + sh * 0.1, y - hs * 0.05, x + tw + sh * 0.6, y + hs);
          text(t.run, bottom, x + tw + sh * 0.6, y, sh);
        } else {
          text(t.run, top, x + (sw - tw) / 2, y + hs * 0.6, sh);
          text(t.run, bottom, x + (sw - bw) / 2, y - hs * 0.05, sh);
          if (kind === '/') line(t.run, x, y + hs * 0.5, x + sw, y + hs * 0.5);
        }
        x += sw + (t.space ? runWidth({ ...t.run, text: ' ' }, h) : 0);
        i++;
        continue;
      }
      const same = (k: number) => k < l.length && !l[k]!.run.stack && !l[k]!.tab && l[k]!.run === t.run;
      const space = runWidth({ ...t.run, text: ' ' }, h);
      let j = i, value = '', w = 0;
      while (same(j)) {
        const tok = l[j]!;
        value += tok.text; w += tok.w;
        if (tok.space && same(j + 1)) { value += ' '; w += space; }
        j++;
      }
      text(t.run, value, x, y, hs);
      if (t.run.underline) line(t.run, x, y - hs * 0.2, x + w, y - hs * 0.2);
      if (t.run.overline) line(t.run, x, y + hs * 1.25, x + w, y + hs * 1.25);
      x += w + (l[j - 1]!.space && j < l.length ? space : 0);
      i = j;
    }
  });
  return out.filter((x) => x.type !== 'TEXT' || x.value.trim());
};

/** Every drawable leaf of an entity (block references and multiline text expanded, nested ones too). */
export const leafEntities = (e: CadEntity): CadEntity[] =>
  e.type === 'INSERT' ? insertChildren(e).flatMap(leafEntities) : e.type === 'TEXT' && e.mtext ? mtextLines(e) : [e];

/** Decompose an entity into curve primitives. */
export const toPrims = (e: CadEntity): Prim[] => {
  switch (e.type) {
    case 'LINE': return [segment(e.start, e.end)];
    case 'RAY': return [ray(e.base, e.dir)];
    case 'XLINE': return [xline(e.base, e.dir)];
    case 'CIRCLE': return [circlePrim(e.center, e.radius)];
    case 'ARC': return [arcPrim(e.center, e.radius, e.startAngle, e.endAngle)];
    case 'LWPOLYLINE': return polylineSegments(e);
    case 'ELLIPSE': {
      const sweep = e.endParam - e.startParam;
      const full = Math.abs(sweep) < 1e-12 || Math.abs(Math.abs(sweep) - TAU) < 1e-12;
      const total = full ? TAU : normAngle(sweep) || TAU;
      const n = Math.max(4, Math.ceil((ELLIPSE_SEGMENTS * total) / TAU));
      const prims: Prim[] = [];
      let prev = ellipsePoint(e, e.startParam);
      for (let i = 1; i <= n; i++) {
        const p = ellipsePoint(e, e.startParam + (total * i) / n);
        prims.push(segment(prev, p));
        prev = p;
      }
      return prims;
    }
    case '3DSOLID': return solidPrims(e);
    case 'HATCH': return hatchPrims(e);
    case 'INSERT': return insertChildren(e).flatMap(toPrims);
    case 'POINT':
    case 'TEXT':
      return [];
  }
};

const arcBBox = (a: ArcPrim): BBox => {
  if (a.full) return { minX: a.c.x - a.r, minY: a.c.y - a.r, maxX: a.c.x + a.r, maxY: a.c.y + a.r };
  const b = bboxFromPoints([polar(a.c, a.start, a.r), polar(a.c, a.end, a.r)]);
  const sweep = arcSweep(a);
  for (let k = 0; k < 4; k++) {
    const q = (k * Math.PI) / 2;
    if (normAngle(q - a.start) <= sweep) expandPoint(b, polar(a.c, q, a.r));
  }
  return b;
};

const primBBox = (p: Prim): BBox => {
  if (p.kind === 'arc') return arcBBox(p);
  if (Number.isFinite(p.t0) && Number.isFinite(p.t1)) {
    return bboxFromPoints([add(p.p, scale(p.d, p.t0)), add(p.p, scale(p.d, p.t1))]);
  }
  return { minX: -INFINITE_EXTENT, minY: -INFINITE_EXTENT, maxX: INFINITE_EXTENT, maxY: INFINITE_EXTENT };
};

export const entityBBox = (e: CadEntity): BBox => {
  if (e.type === 'POINT') return bboxFromPoints([e.position]);
  if (e.type === 'INSERT') {
    const kids = insertChildren(e);
    return kids.length ? kids.reduce((acc, k) => unionBBox(acc, entityBBox(k)), emptyBBox()) : bboxFromPoints([e.position]);
  }
  if (e.type === 'TEXT' && e.mtext) {
    const ls = mtextLines(e);
    return ls.length ? ls.reduce((acc, k) => unionBBox(acc, entityBBox(k)), emptyBBox()) : bboxFromPoints([e.position]);
  }
  if (e.type === 'TEXT') {
    // Approximate extents (true extents need font metrics — renderer refines).
    const w = e.value.length * e.height * 0.7;
    const corners = [
      e.position,
      polar(e.position, e.rotation, w),
      polar(e.position, e.rotation + Math.PI / 2, e.height),
      polar(polar(e.position, e.rotation, w), e.rotation + Math.PI / 2, e.height),
    ];
    return bboxFromPoints(corners);
  }
  if (e.type === '3DSOLID') {
    const P = solidWorldMesh(e).positions;
    const b = emptyBBox();
    for (let i = 0; i < P.length; i += 3) expandPoint(b, { x: P[i]!, y: P[i + 1]! });
    return b;
  }
  // Ellipses use their tessellation (64 chords) — within ~0.1% of true extents.
  return toPrims(e).reduce((acc, p) => unionBBox(acc, primBBox(p)), emptyBBox());
};

/** Minimum distance from q to the entity's geometry (for picking). */
export const entityDistance = (e: CadEntity, q: Vec2): number => {
  if (e.type === 'POINT') return Math.hypot(e.position.x - q.x, e.position.y - q.y);
  if (e.type === 'TEXT') {
    const b = entityBBox(e);
    const dx = Math.max(b.minX - q.x, 0, q.x - b.maxX);
    const dy = Math.max(b.minY - q.y, 0, q.y - b.maxY);
    return Math.hypot(dx, dy);
  }
  if (e.type === 'INSERT') return insertChildren(e).reduce((m, k) => Math.min(m, entityDistance(k, q)), Infinity);
  // Inside a hatch counts as on it (views prefer other objects at the same spot).
  if (e.type === 'HATCH' && pointInHatch(q, hatchRings(e))) return 0;
  let best = Infinity;
  for (const p of toPrims(e)) best = Math.min(best, distanceTo(p, q));
  return best;
};

/**
 * Apply a similarity transform (move/rotate/scale/mirror) to an entity,
 * returning a new entity. Mirroring reverses arc direction so arcs stay CCW.
 */
export const transformEntity = <T extends CadEntity>(e: T, m: Affine2): T => {
  const s = scaleFactor(m);
  const flip = isReflection(m);
  const rotOf = (angle: number) => angleOf({ x: 0, y: 0 }, applyDir(m, polar({ x: 0, y: 0 }, angle, 1)));
  const out = structuredClone(e) as CadEntity;
  switch (out.type) {
    case 'LINE': out.start = apply(m, out.start); out.end = apply(m, out.end); break;
    case 'RAY':
    case 'XLINE': out.base = apply(m, out.base); out.dir = applyDir(m, out.dir); break;
    case 'CIRCLE': out.center = apply(m, out.center); out.radius *= s; break;
    case 'ARC': {
      const a0 = rotOf(out.startAngle), a1 = rotOf(out.endAngle);
      out.center = apply(m, out.center);
      out.radius *= s;
      [out.startAngle, out.endAngle] = flip ? [normAngle(a1), normAngle(a0)] : [normAngle(a0), normAngle(a1)];
      break;
    }
    case 'POINT': out.position = apply(m, out.position); break;
    case 'LWPOLYLINE':
      out.vertices = out.vertices.map((v) => ({
        ...v, ...apply(m, v), bulge: flip ? -v.bulge : v.bulge,
        ...(v.startWidth !== undefined && { startWidth: v.startWidth * s }),
        ...(v.endWidth !== undefined && { endWidth: v.endWidth * s }),
      }));
      out.constantWidth *= s;
      // Moving a viewport moves the window, not the model behind it; scaling it scales the view with it.
      if (out.vport && Math.abs(s - 1) > 1e-12) out.vport = { ...out.vport, scale: out.vport.scale * s };
      if (out.image) out.image = { ...out.image, origin: apply(m, out.image.origin), u: applyDir(m, out.image.u), v: applyDir(m, out.image.v) };
      break;
    case 'ELLIPSE': {
      out.center = apply(m, out.center);
      out.majorAxis = applyDir(m, out.majorAxis);
      if (flip) [out.startParam, out.endParam] = [-out.endParam, -out.startParam];
      break;
    }
    case '3DSOLID': out.matrix = mat4Multiply(mat4FromAffine2(m, s), out.matrix); break;
    case 'HATCH':
      out.loops = out.loops.map((l) => l.map((v) => ({ ...apply(m, v), bulge: flip ? -v.bulge : v.bulge })));
      out.scale *= s;
      out.angle = rotOf(out.angle);
      if (out.gradient) out.gradient.angle = rotOf(out.gradient.angle);
      break;
    case 'INSERT':
      out.position = apply(m, out.position);
      out.xAxis = applyDir(m, out.xAxis);
      out.yAxis = applyDir(m, out.yAxis);
      if (out.dim) {
        const d = { ...out.dim };
        if (d.p1) d.p1 = apply(m, d.p1);
        if (d.p2) d.p2 = apply(m, d.p2);
        if (d.loc) d.loc = apply(m, d.loc);
        if (d.vertex) d.vertex = apply(m, d.vertex);
        out.dim = d;
      }
      break;
    case 'TEXT': {
      // MIRRTEXT=0 behaviour: text stays readable; only its insertion point is reflected.
      out.position = apply(m, out.position);
      out.height *= s;
      if (out.mtext) out.mtext = { ...out.mtext, width: out.mtext.width * s };
      if (!flip) out.rotation = rotOf(out.rotation);
      break;
    }
  }
  return out as T;
};

export const entityLength = (e: CadEntity): number => {
  if (e.type === '3DSOLID' || e.type === 'INSERT') return 0;
  return toPrims(e).reduce((acc, p) => {
    if (p.kind === 'line') return Number.isFinite(p.t0) && Number.isFinite(p.t1) ? acc + len(p.d) * (p.t1 - p.t0) : Infinity;
    return acc + p.r * arcSweep(p);
  }, 0);
};

/** Global width, or any segment with its own start/end width (PLINE Width, arrows). */
export const isWidePolyline = (e: PolylineEntity): boolean =>
  e.constantWidth > 0 || e.vertices.some((v) => (v.startWidth ?? 0) > 0 || (v.endWidth ?? 0) > 0);

/**
 * A wide polyline's outline for plotting: one closed polygon per segment
 * (tapering with its start/end widths, arcs sampled to `tol`) plus bevel
 * triangles at the joins. Each polygon is filled on its own.
 */
export const widePolylinePolygons = (e: PolylineEntity, tol: number): { x: number; y: number }[][] => {
  const out: { x: number; y: number }[][] = [];
  const vs = e.vertices, n = e.closed ? vs.length : vs.length - 1;
  type Ends = { l: { x: number; y: number }; r: { x: number; y: number } };
  let prev: Ends | null = null;
  let first: Ends | null = null;
  for (let i = 0; i < n; i++) {
    const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) continue;
    const hw0 = (a.startWidth ?? e.constantWidth) / 2, hw1 = (a.endWidth ?? e.constantWidth) / 2;
    const pts: { p: { x: number; y: number }; nx: number; ny: number }[] = [];
    if (Math.abs(a.bulge) < 1e-12) {
      const nx = -(b.y - a.y) / chord, ny = (b.x - a.x) / chord;
      pts.push({ p: a, nx, ny }, { p: b, nx, ny });
    } else {
      const sweep = 4 * Math.atan(a.bulge);
      const r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
      const hh = r * Math.cos(sweep / 2) * Math.sign(a.bulge);
      const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * hh, cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * hh;
      const a0 = Math.atan2(a.y - cy, a.x - cx);
      const R = r + Math.max(hw0, hw1);
      const step = R > tol ? 2 * Math.acos(Math.max(-1, 1 - tol / R)) : Math.PI / 4;
      const k = Math.min(1024, Math.max(4, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-3))));
      const sg = Math.sign(sweep);
      for (let j = 0; j <= k; j++) {
        const t = a0 + (sweep * j) / k;
        pts.push({ p: { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) }, nx: -Math.cos(t) * sg, ny: -Math.sin(t) * sg });
      }
    }
    const last = pts.length - 1;
    const left = pts.map((s, j) => { const w = hw0 + ((hw1 - hw0) * j) / last; return { x: s.p.x + s.nx * w, y: s.p.y + s.ny * w }; });
    const right = pts.map((s, j) => { const w = hw0 + ((hw1 - hw0) * j) / last; return { x: s.p.x - s.nx * w, y: s.p.y - s.ny * w }; });
    if (hw0 > 0 || hw1 > 0) out.push([...left, ...right.reverse()]);
    right.reverse();
    if (prev && hw0 > 0) { out.push([a, prev.l, left[0]!], [a, prev.r, right[0]!]); }
    if (!first) first = { l: left[0]!, r: right[0]! };
    prev = { l: left[last]!, r: right[last]! };
  }
  const p = prev as Ends | null, f = first as Ends | null;
  if (e.closed && p && f) { const v = vs[0]!; out.push([v, p.l, f.l], [v, p.r, f.r]); }
  return out;
};
