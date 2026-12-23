import { entityDistance, insertChildren, toPrims, transformEntity } from '../entities/geometry';
import { pointInRing } from '../entities/hatch';
import type { CadEntity, EntityGeometry, Handle } from '../entities/types';
import { bboxFromPoints, type BBox } from '../math/bbox';
import { intersect, lineParam, segment } from '../math/primitives';
import { angleOf, dist, type Vec2 } from '../math/vec';
import { drawingGroups } from '../modify/select';
import { trimEntity } from '../modify/trim';
import { basePointAndDisplacement, getDistance, isPoint, selectObjects } from './builtins';
import { textWidth } from './annotate';
import { stretchEntity } from './modify2';
import type { CommandContext, CommandDefinition } from './types';

/**
 * More professional tools: AUDIT, BURST, NCOPY, MSTRETCH, EXTRIM, TCOUNT, TABLE.
 */

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ─── AUDIT ───────────────────────────────────────────────────────────────────

const finiteDeep = (v: unknown): boolean =>
  typeof v === 'number' ? Number.isFinite(v) : Array.isArray(v) ? v.every(finiteDeep) : v && typeof v === 'object' ? Object.values(v).every(finiteDeep) : true;

/** Problems AUDIT looks for; each comes with its fix. */
export const auditDrawing = (doc: CommandContext['doc']): { message: string; fix: () => void }[] => {
  const out: { message: string; fix: () => void }[] = [];
  for (const e of doc.entities.values()) {
    if (!doc.layers.has(e.layer)) out.push({ message: `${e.type} ${e.handle}: layer "${e.layer}" does not exist; moved to layer 0.`, fix: () => doc.modifyEntity(e.handle, (x) => ({ ...x, layer: '0' })) });
    const { handle: _h, ...geo } = e;
    // XLINE/RAY are infinite by design; everything else must have finite numbers.
    if (e.type !== 'XLINE' && e.type !== 'RAY' && !finiteDeep(geo)) out.push({ message: `${e.type} ${e.handle}: invalid coordinates; deleted.`, fix: () => doc.deleteEntity(e.handle) });
    else if (e.type === 'LINE' && dist(e.start, e.end) < 1e-12) out.push({ message: `LINE ${e.handle}: zero length; deleted.`, fix: () => doc.deleteEntity(e.handle) });
    else if ((e.type === 'CIRCLE' || e.type === 'ARC') && !(e.radius > 0)) out.push({ message: `${e.type} ${e.handle}: zero radius; deleted.`, fix: () => doc.deleteEntity(e.handle) });
    else if (e.type === 'LWPOLYLINE' && e.vertices.length < 2) out.push({ message: `LWPOLYLINE ${e.handle}: fewer than 2 vertices; deleted.`, fix: () => doc.deleteEntity(e.handle) });
    else if (e.type === 'INSERT' && !doc.getBlock(e.block)) {
      const copy = e.entities;
      out.push({ message: `INSERT ${e.handle}: block "${e.block}" is missing; its definition was rebuilt from the reference.`, fix: () => doc.setBlock({ name: e.block, description: 'Recovered by AUDIT', entities: copy }) });
    }
  }
  // Groups pointing at deleted objects.
  const groups = drawingGroups(doc);
  const stale = Object.entries(groups).filter(([, hs]) => hs.some((h) => !doc.entities.has(h)));
  if (stale.length) {
    out.push({
      message: `${plural(stale.length, 'group')} referred to deleted objects; cleaned up.`,
      fix: () => doc.setSysVar('_GROUPS', Object.fromEntries(Object.entries(groups).map(([n, hs]) => [n, hs.filter((h) => doc.entities.has(h))]).filter(([, hs]) => (hs as Handle[]).length))),
    });
  }
  if (!doc.layers.has(doc.sysvars.CLAYER)) out.push({ message: `Current layer "${doc.sysvars.CLAYER}" does not exist; set to 0.`, fix: () => doc.setSysVar('CLAYER', '0') });
  return out;
};

const AUDIT: CommandDefinition = {
  name: 'AUDIT',
  *run(ctx) {
    const k = yield { type: 'keyword', message: 'Fix any errors detected?', keywords: ['Yes', 'No'], defaultValue: 'No' };
    if (k.kind !== 'keyword') return;
    const issues = auditDrawing(ctx.doc);
    ctx.print(`Auditing ${plural(ctx.doc.entities.size, 'object')} …`);
    for (const i of issues) ctx.print(`  ${i.message}`);
    if (k.value === 'Yes' && issues.length) ctx.doc.batch(() => { for (const i of issues) i.fix(); });
    ctx.print(`Total errors found ${issues.length}, fixed ${k.value === 'Yes' ? issues.length : 0}.`);
  },
};

// ─── BURST / NCOPY ───────────────────────────────────────────────────────────

/** Children of a block reference, moved into the drawing with their resolved layer/colour. */
// Attributes become plain text showing their values (BURST), unlike EXPLODE which turns them back into definitions.
const placedChildren = (e: Extract<CadEntity, { type: 'INSERT' }>) => insertChildren(e).map(({ handle: _h, ...c }) => {
  if (c.type === 'TEXT' && c.attdef) { const { attdef: _d, ...t } = c; return t; }
  return c;
});

const BURST: CommandDefinition = {
  name: 'BURST',
  *run(ctx) {
    const hs = (yield* selectObjects(ctx)).filter((h) => ctx.doc.require(h).type === 'INSERT');
    if (!hs.length) { ctx.print('No block references selected.'); return; }
    ctx.doc.batch(() => {
      for (const h of hs) {
        const e = ctx.doc.require(h);
        if (e.type !== 'INSERT') continue;
        for (const c of placedChildren(e)) ctx.doc.addEntity(c as EntityGeometry, { ...c, layer: ctx.doc.layers.has(c.layer) ? c.layer : e.layer });
        ctx.doc.deleteEntity(h);
      }
    });
    ctx.print(`${plural(hs.length, 'block')} burst.`);
  },
};

const NCOPY: CommandDefinition = {
  name: 'NCOPY',
  *run(ctx) {
    const picked: CadEntity[] = [];
    for (;;) {
      const r = yield { type: 'entity', message: 'Select nested objects to copy', allowNone: true };
      if (r.kind !== 'entity') break;
      const e = ctx.doc.require(r.handle);
      if (e.type !== 'INSERT') { ctx.print('Object is not nested in a block reference.'); continue; }
      // The child under the cursor (one level deep).
      let best: CadEntity | null = null, bd = Infinity;
      for (const c of insertChildren(e)) { const d = entityDistance(c, r.point); if (d < bd) { bd = d; best = c; } }
      if (best) { picked.push(best); ctx.print(`1 found (${best.type})`); }
    }
    if (!picked.length) return;
    const bd = yield* basePointAndDisplacement(ctx, 'Specify second point or <use first point as displacement>');
    if (!bd) return;
    const dx = bd[1].x - bd[0].x, dy = bd[1].y - bd[0].y;
    ctx.doc.batch(() => {
      for (const c of picked) {
        const { handle: _h, ...rest } = transformEntity(c, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
        ctx.doc.addEntity(rest as EntityGeometry, { ...rest, layer: ctx.doc.layers.has(rest.layer) ? rest.layer : ctx.doc.sysvars.CLAYER });
      }
    });
  },
};

// ─── MSTRETCH ────────────────────────────────────────────────────────────────

const MSTRETCH: CommandDefinition = {
  name: 'MSTRETCH',
  *run(ctx) {
    const boxes: BBox[] = [];
    for (;;) {
      const a = yield { type: 'point', message: boxes.length ? 'Specify next crossing window corner' : 'Define crossing windows: specify first corner', keywords: boxes.length ? ['Done', 'Undo'] : [], allowNone: true };
      if (a.kind === 'keyword' && a.value === 'Undo') { boxes.pop(); continue; }
      if (!isPoint(a)) break;
      const b = yield { type: 'point', message: 'Specify opposite corner', base: a.point };
      if (!isPoint(b)) break;
      boxes.push(bboxFromPoints([a.point, b.point]));
      ctx.print(`${plural(boxes.length, 'window')} defined.`);
    }
    if (!boxes.length) return;
    const bd = yield* basePointAndDisplacement(ctx, 'Specify second point or <use first point as displacement>');
    if (!bd) return;
    const dx = bd[1].x - bd[0].x, dy = bd[1].y - bd[0].y;
    const hits = new Map<Handle, CadEntity>();
    for (const box of boxes) for (const e of ctx.doc.queryVisible(box)) if (ctx.doc.isSelectable(e)) hits.set(e.handle, e);
    ctx.doc.batch(() => {
      for (const e0 of hits.values()) {
        // An object inside several windows moves its points in each.
        let e = e0;
        for (const box of boxes) { const r = stretchEntity(e, box, dx, dy); if (r) e = r; }
        if (e !== e0) ctx.doc.modifyEntity(e0.handle, () => e);
      }
    });
    ctx.print(`${plural(hits.size, 'object')} stretched.`);
  },
};

// ─── EXTRIM ──────────────────────────────────────────────────────────────────

/** Which side of the cutting edge a point is on: closed cutters → inside/outside, open ones → left/right of the nearest piece. */
const sideTest = (cutter: CadEntity, sidePt: Vec2): ((p: Vec2) => boolean) | null => {
  if (cutter.type === 'CIRCLE') { const s = dist(sidePt, cutter.center) < cutter.radius; return (p) => (dist(p, cutter.center) < cutter.radius) === s; }
  if (cutter.type === 'LWPOLYLINE' && cutter.closed) {
    const ring = cutter.vertices.map((v) => ({ x: v.x, y: v.y }));
    const s = pointInRing(sidePt, ring);
    return (p) => pointInRing(p, ring) === s;
  }
  if (cutter.type === 'LINE' || cutter.type === 'XLINE' || cutter.type === 'RAY' || cutter.type === 'LWPOLYLINE') {
    const prims = toPrims(cutter).filter((p) => p.kind === 'line');
    if (!prims.length) return null;
    const side = (p: Vec2) => {
      let best = prims[0]!, bd = Infinity;
      for (const q of prims) { if (q.kind !== 'line') continue; const t = Math.max(q.t0, Math.min(q.t1, lineParam(q, p))); const d = dist(p, { x: q.p.x + q.d.x * t, y: q.p.y + q.d.y * t }); if (d < bd) { bd = d; best = q; } }
      return best.kind === 'line' ? Math.sign(best.d.x * (p.y - best.p.y) - best.d.y * (p.x - best.p.x)) : 0;
    };
    const s = side(sidePt);
    return (p) => side(p) === s;
  }
  return null;
};

/** Midpoints of the pieces a LINE/ARC/CIRCLE is cut into by the cutter. */
const pieceMids = (e: CadEntity, cutter: CadEntity): Vec2[] => {
  const cuts = toPrims(e).flatMap((p) => toPrims(cutter).flatMap((c) => intersect(p, c)));
  if (!cuts.length) return [];
  if (e.type === 'LINE') {
    const prim = segment(e.start, e.end);
    const ts = [0, ...cuts.map((p) => lineParam(prim, p)).filter((t) => t > 1e-9 && t < 1 - 1e-9).sort((a, b) => a - b), 1];
    return ts.slice(1).map((t, i) => { const m = (ts[i]! + t) / 2; return { x: e.start.x + (e.end.x - e.start.x) * m, y: e.start.y + (e.end.y - e.start.y) * m }; });
  }
  if (e.type === 'ARC' || e.type === 'CIRCLE') {
    const a0 = e.type === 'ARC' ? e.startAngle : 0;
    const span = e.type === 'ARC' ? ((e.endAngle - e.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI : 2 * Math.PI;
    const rel = cuts.map((p) => ((angleOf(e.center, p) - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)).filter((t) => t > 1e-9 && t < span - 1e-9).sort((a, b) => a - b);
    const ts = e.type === 'CIRCLE' ? [...rel, rel[0]! + 2 * Math.PI] : [0, ...rel, span];
    return ts.slice(1).map((t, i) => { const m = a0 + (ts[i]! + t) / 2; return { x: e.center.x + e.radius * Math.cos(m), y: e.center.y + e.radius * Math.sin(m) }; });
  }
  return [];
};

const EXTRIM: CommandDefinition = {
  name: 'EXTRIM',
  *run(ctx) {
    const c = yield { type: 'entity', message: 'Pick a polyline, line, circle or xline as the cutting edge' };
    if (c.kind !== 'entity') return;
    const cutter = ctx.doc.require(c.handle);
    const s = yield { type: 'point', message: 'Specify the side to trim on' };
    if (!isPoint(s)) return;
    const onSide = sideTest(cutter, s.point);
    if (!onSide) { ctx.print('That object cannot be used as a cutting edge.'); return; }
    let count = 0;
    ctx.doc.batch(() => {
      const queue = [...ctx.doc.entities.values()].filter((e) => e.handle !== cutter.handle && ctx.doc.isSelectable(e) && (e.type === 'LINE' || e.type === 'ARC' || e.type === 'CIRCLE'));
      for (let guard = 0; queue.length && guard < 10000; guard++) {
        const e = queue.shift()!;
        if (!ctx.doc.entities.has(e.handle)) continue;
        const mid = pieceMids(e, cutter).find(onSide);
        if (!mid) continue;
        const res = trimEntity(e, mid, [cutter]);
        if (!res) continue;
        count++;
        if (res.replace) { ctx.doc.modifyEntity(e.handle, () => res.replace!); queue.push(res.replace); } else ctx.doc.deleteEntity(e.handle);
        for (const x of res.extra) queue.push(ctx.doc.addEntity(x as EntityGeometry, x));
      }
    });
    ctx.print(count ? `${plural(count, 'object')} trimmed.` : 'Nothing crosses the cutting edge.');
  },
};

// ─── TCOUNT ──────────────────────────────────────────────────────────────────

const TCOUNT: CommandDefinition = {
  name: 'TCOUNT',
  *run(ctx) {
    const hs = (yield* selectObjects(ctx)).filter((h) => ctx.doc.require(h).type === 'TEXT');
    if (!hs.length) { ctx.print('No text selected.'); return; }
    const order = yield { type: 'keyword', message: 'Sort selected objects by', keywords: ['X', 'Y', 'Select-order'], defaultValue: 'Y' };
    if (order.kind !== 'keyword') return;
    const r = yield { type: 'string', message: 'Specify starting number and increment (Start,increment)', defaultValue: '1,1' };
    if (r.kind !== 'string') return;
    const [start, inc] = r.value.split(',').map((v) => Number(v.trim()));
    if (!Number.isFinite(start) || !Number.isFinite(inc ?? 1)) { ctx.print('Requires start,increment (e.g. 1,1).'); return; }
    const mode = yield { type: 'keyword', message: 'Placement of numbering', keywords: ['Overwrite', 'Prefix', 'Suffix'], defaultValue: 'Prefix' };
    if (mode.kind !== 'keyword') return;
    const texts = hs.map((h) => ctx.doc.require(h)).filter((e): e is Extract<CadEntity, { type: 'TEXT' }> => e.type === 'TEXT');
    if (order.value === 'X') texts.sort((a, b) => a.position.x - b.position.x);
    else if (order.value === 'Y') texts.sort((a, b) => b.position.y - a.position.y);
    ctx.doc.batch(() => {
      texts.forEach((t, i) => {
        const n = String(start! + i * (inc ?? 1));
        const value = mode.value === 'Overwrite' ? n : mode.value === 'Prefix' ? `${n} ${t.value}` : `${t.value} ${n}`;
        ctx.doc.modifyEntity(t.handle, (e) => (e.type === 'TEXT' ? { ...e, value } : e));
      });
    });
    ctx.print(`${plural(texts.length, 'text object')} numbered.`);
  },
};

// ─── TABLE ───────────────────────────────────────────────────────────────────

/**
 * TABLE: a grid of lines with a title row, header row and data cells, kept
 * together as a group. Cell text is ordinary single-line text, so TEXTEDIT
 * (double-click) edits it and FIND/TCOUNT work on it.
 */
const TABLE: CommandDefinition = {
  name: 'TABLE',
  *run(ctx) {
    const sv = ctx.doc.sysvars;
    const cols = yield { type: 'integer', message: 'Enter number of columns', defaultValue: (sv._TBLCOLS as number) ?? 5 };
    if (cols.kind !== 'number' || cols.value < 1 || cols.value > 100) return;
    const rows = yield { type: 'integer', message: 'Enter number of data rows', defaultValue: (sv._TBLROWS as number) ?? 3 };
    if (rows.kind !== 'number' || rows.value < 1 || rows.value > 500) return;
    const th = typeof sv.TEXTSIZE === 'number' ? (sv.TEXTSIZE as number) : 2.5;
    const cw = yield* getDistance('Specify column width', undefined, (sv._TBLCW as number) ?? th * 16);
    if (cw === null || !(cw > 0)) return;
    const rh = yield* getDistance('Specify row height', undefined, (sv._TBLRH as number) ?? th * 3);
    if (rh === null || !(rh > 0)) return;
    const title = yield { type: 'string', message: 'Enter table title', defaultValue: 'Title' };
    if (title.kind !== 'string') return;
    const p = yield { type: 'point', message: 'Specify insertion point (upper-left corner)' };
    if (!isPoint(p)) return;
    Object.assign(sv, { _TBLCOLS: cols.value, _TBLROWS: rows.value, _TBLCW: cw, _TBLRH: rh });
    const nc = cols.value, nr = rows.value + 2; // title + header + data
    const { x: x0, y: y0 } = p.point, W = nc * cw, H = nr * rh;
    const hs: Handle[] = [];
    const line = (a: Vec2, b: Vec2) => hs.push(ctx.doc.addEntity({ type: 'LINE', start: a, end: b }).handle);
    const text = (value: string, cx: number, cy: number, h: number) =>
      hs.push(ctx.doc.addEntity({ type: 'TEXT', position: { x: cx - textWidth(value, h) / 2, y: cy - h / 2 }, height: h, rotation: 0, value, style: 'Standard' }).handle);
    ctx.doc.batch(() => {
      for (let r = 0; r <= nr; r++) line({ x: x0, y: y0 - r * rh }, { x: x0 + W, y: y0 - r * rh });
      line({ x: x0, y: y0 }, { x: x0, y: y0 - H });
      line({ x: x0 + W, y: y0 }, { x: x0 + W, y: y0 - H });
      // Column lines start below the merged title row.
      for (let c = 1; c < nc; c++) line({ x: x0 + c * cw, y: y0 - rh }, { x: x0 + c * cw, y: y0 - H });
      text(title.value || 'Title', x0 + W / 2, y0 - rh / 2, th * 1.2);
      for (let c = 0; c < nc; c++) text(`Header ${c + 1}`, x0 + c * cw + cw / 2, y0 - 1.5 * rh, th);
      for (let r = 0; r < rows.value; r++) for (let c = 0; c < nc; c++) text('-', x0 + c * cw + cw / 2, y0 - (r + 2.5) * rh, th);
      const groups = drawingGroups(ctx.doc);
      let n = 1; while (groups[`*T${n}`]) n++;
      ctx.doc.setSysVar('_GROUPS', { ...groups, [`*T${n}`]: hs });
    });
    ctx.print(`Table ${nc} × ${rows.value} created. Double-click a cell (or TEXTEDIT) to type in it.`);
  },
};

export const PRO2_COMMANDS: CommandDefinition[] = [AUDIT, BURST, NCOPY, MSTRETCH, EXTRIM, TCOUNT, TABLE];
