import { entityBBox, entityDistance, transformEntity } from '../entities/geometry';
import { loopPoints } from '../entities/hatch';
import type { CadEntity, EntityGeometry, Handle, PolylineVertex } from '../entities/types';
import { reflection, rotation, scaling, translation, type Affine2 } from '../math/affine';
import { normAngle, rad2deg } from '../math/angle';
import { arcFrom3Points, circumcenter } from '../math/primitives';
import { angleOf, dist, equals, mid, polar, sub, type Vec2 } from '../math/vec';
import { filletLines, FilletError } from '../modify/fillet';
import { ttrCenter } from '../modify/tangent';
import { rememberErased } from './oops';
import { activeViewport } from '../layout/layouts';
import { drawingGroups, expandGroups, selectByShape } from '../modify/select';
export { drawingGroups, expandGroups } from '../modify/select';
import { cornerPolyline } from './modify2';
import { offsetEntity } from '../modify/offset';
import { extendLine, trimEntity } from '../modify/trim';
import { formatNumber } from './coords';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

// ─── Prompt helpers (sub-generators, used with yield*) ─────────────────────

/** Selection modes typed at "Select objects:", as in AutoCAD (not listed in the prompt). */
const SELECT_MODES = ['Window', 'Crossing', 'Fence', 'WPolygon', 'CPolygon', 'BOX', 'Remove', 'Add', 'Undo', 'Group', 'SIngle', 'Multiple', '?'];

/** Points of a polygon / fence, ended with Enter. */
function* pickPolyline(message: string, min: number): Generator<PromptRequest, Vec2[] | null, PromptResult> {
  const pts: Vec2[] = [];
  for (;;) {
    const r = yield { type: 'point', message: pts.length ? 'Specify endpoint of line' : message, ...(pts.length && { base: pts.at(-1)! }), keywords: pts.length ? ['Undo'] : [], allowNone: true };
    if (r.kind === 'keyword') { pts.pop(); continue; }
    if (r.kind !== 'point') return pts.length >= min ? pts : null;
    pts.push(r.point);
  }
}

/** "Select objects:" loop. Uses the pickfirst set if present (noun/verb). */
export function* selectObjects(ctx: CommandContext, message = 'Select objects'): Generator<PromptRequest, Handle[], PromptResult> {
  if (ctx.preselection.length) {
    ctx.print(`${ctx.preselection.length} found`);
    return expandGroups(ctx.doc, ctx.preselection).filter((h) => { const e = ctx.doc.get(h); return e && ctx.doc.isSelectable(e); });
  }
  const set = new Set<Handle>();
  let removing = false, single = false;
  const history: Handle[][] = [];
  const selectable = () => [...ctx.doc.entities.values()].filter((e) => ctx.doc.isSelectable(e));
  const take = (handles: Handle[]) => {
    const found = expandGroups(ctx.doc, handles).filter((h) => { const e = ctx.doc.get(h); return e && ctx.doc.isSelectable(e); });
    const changed: Handle[] = [];
    for (const h of found) {
      if (removing ? set.delete(h) : !set.has(h) && !!set.add(h)) changed.push(h);
    }
    history.push(changed.map((h) => (removing ? `-${h}` : h)));
    const locked = handles.length - found.length;
    ctx.print(`${handles.length} found${removing ? `, ${changed.length} removed` : ''}${locked > 0 ? `, ${locked} on locked layers` : ''}, ${set.size} total`);
  };
  for (;;) {
    const r = yield { type: 'select', message: removing ? 'Remove objects' : message, hiddenKeywords: SELECT_MODES };
    if (r.kind === 'selection') { take(r.handles); if (single) break; continue; }
    if (r.kind === 'entity') { take([r.handle]); if (single) break; continue; }
    if (r.kind === 'keyword') {
      switch (r.value) {
        case 'Remove': removing = true; continue;
        case 'Add': removing = false; continue;
        case 'SIngle': single = true; continue;
        case 'Multiple': continue;
        case '?': ctx.print('Expects a point or Window/Last/Crossing/BOX/ALL/Fence/WPolygon/CPolygon/Group/Add/Remove/Multiple/Previous/Undo/SIngle'); continue;
        case 'Undo': {
          const last = history.pop();
          if (!last) { ctx.print('All selection items have been undone.'); continue; }
          for (const h of last) { if (h.startsWith('-')) set.add(h.slice(1)); else set.delete(h); }
          ctx.print(`${set.size} total`);
          continue;
        }
        case 'Group': {
          const n = yield { type: 'string', message: 'Enter group name' };
          if (n.kind !== 'string') continue;
          const g = drawingGroups(ctx.doc)[n.value.trim().toUpperCase()];
          if (!g) { ctx.print(`Group "${n.value.trim()}" has not been defined.`); continue; }
          take(g.filter((h) => ctx.doc.entities.has(h)));
          continue;
        }
        case 'Window': case 'Crossing': case 'BOX': {
          const a = yield { type: 'point', message: 'Specify first corner' };
          if (a.kind !== 'point') continue;
          const b = yield { type: 'point', message: 'Specify opposite corner', base: a.point };
          if (b.kind !== 'point') continue;
          // BOX: right-to-left is crossing, left-to-right is window.
          const mode = r.value === 'Window' || (r.value === 'BOX' && b.point.x >= a.point.x) ? 'window' : 'crossing';
          take(selectByShape(selectable(), { mode, a: a.point, b: b.point }));
          continue;
        }
        case 'Fence': case 'WPolygon': case 'CPolygon': {
          const fence = r.value === 'Fence';
          const pts = yield* pickPolyline(fence ? 'Specify first fence point' : 'First polygon point', fence ? 2 : 3);
          if (!pts) continue;
          take(selectByShape(selectable(), fence ? { mode: 'fence', pts } : { mode: r.value === 'WPolygon' ? 'wpolygon' : 'cpolygon', pts }));
          continue;
        }
      }
      continue;
    }
    break; // Enter
  }
  const handles = [...set];
  ctx.setPreviousSelection(handles);
  return handles;
}

export const isPoint = (r: PromptResult): r is Extract<PromptResult, { kind: 'point' }> => r.kind === 'point';

export function* getDistance(message: string, base: Vec2 | undefined, def: number | undefined): Generator<PromptRequest, number | null, PromptResult> {
  const r = yield { type: 'distance', message, ...(base && { base }), ...(def !== undefined && def >= 0 && { defaultValue: def }) };
  if (r.kind === 'number') return r.value;
  if (r.kind === 'point' && base) return dist(base, r.point);
  if (r.kind === 'point') {
    const r2 = yield { type: 'point', message: 'Specify second point', base: r.point };
    return isPoint(r2) ? dist(r.point, r2.point) : null;
  }
  return null;
}

const add = (ctx: CommandContext, g: EntityGeometry) => ctx.doc.addEntity(g);

// ─── Draw ──────────────────────────────────────────────────────────────────

const LINE: CommandDefinition = {
  name: 'LINE',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify first point' };
    if (!isPoint(r0)) return;
    const first = r0.point;
    const pts: Vec2[] = [first];
    const segs: Handle[] = [];
    for (;;) {
      const kws = segs.length >= 2 ? ['Close', 'Undo'] : ['Undo'];
      const r = yield { type: 'point', message: 'Specify next point', keywords: kws, base: pts.at(-1)!, allowNone: true };
      if (r.kind === 'none') return;
      if (r.kind === 'keyword' && r.value === 'Undo') {
        if (segs.length) { ctx.doc.undo.popLastOp(); segs.pop(); pts.pop(); }
        else ctx.print('All segments already undone.');
        continue;
      }
      if (r.kind === 'keyword' && r.value === 'Close') {
        add(ctx, { type: 'LINE', start: pts.at(-1)!, end: first });
        return;
      }
      if (!isPoint(r)) continue;
      if (equals(r.point, pts.at(-1)!)) { ctx.print('Zero-length line ignored.'); continue; }
      segs.push(add(ctx, { type: 'LINE', start: pts.at(-1)!, end: r.point }).handle);
      pts.push(r.point);
    }
  },
};

const XLINE: CommandDefinition = {
  name: 'XLINE',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify a point', keywords: ['Hor', 'Ver', 'Ang'] };
    let dirFixed: Vec2 | null = null;
    let base: Vec2 | null = null;
    if (r0.kind === 'keyword') {
      if (r0.value === 'Hor') dirFixed = { x: 1, y: 0 };
      else if (r0.value === 'Ver') dirFixed = { x: 0, y: 1 };
      else {
        const a = yield { type: 'angle', message: 'Enter angle of xline', defaultValue: 0 };
        if (a.kind !== 'number') return;
        dirFixed = polar({ x: 0, y: 0 }, a.value, 1);
      }
    } else if (isPoint(r0)) base = r0.point;
    else return;
    for (;;) {
      const r = yield { type: 'point', message: dirFixed ? 'Specify through point' : 'Specify through point', ...(base && { base }), allowNone: true };
      if (!isPoint(r)) return;
      if (dirFixed) add(ctx, { type: 'XLINE', base: r.point, dir: dirFixed });
      else if (base && !equals(base, r.point)) add(ctx, { type: 'XLINE', base, dir: sub(r.point, base) });
    }
  },
};

const RAY: CommandDefinition = {
  name: 'RAY',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify start point' };
    if (!isPoint(r0)) return;
    for (;;) {
      const r = yield { type: 'point', message: 'Specify through point', base: r0.point, allowNone: true };
      if (!isPoint(r)) return;
      if (!equals(r.point, r0.point)) add(ctx, { type: 'RAY', base: r0.point, dir: sub(r.point, r0.point) });
    }
  },
};

const CIRCLE: CommandDefinition = {
  name: 'CIRCLE',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify center point for circle', keywords: ['3P', '2P', 'Ttr (tan tan radius)'] };
    if (r0.kind === 'keyword' && r0.value === '3P') {
      const pts: Vec2[] = [];
      for (const msg of ['Specify first point on circle', 'Specify second point on circle', 'Specify third point on circle']) {
        const r = yield { type: 'point', message: msg, ...(pts.length && { base: pts.at(-1)! }) };
        if (!isPoint(r)) return;
        pts.push(r.point);
      }
      const c = circumcenter(pts[0]!, pts[1]!, pts[2]!);
      if (!c) throw new Error('Circle does not exist (points are collinear).');
      add(ctx, { type: 'CIRCLE', center: c, radius: dist(c, pts[0]!) });
      return;
    }
    if (r0.kind === 'keyword' && r0.value === '2P') {
      const a = yield { type: 'point', message: "Specify first end point of circle's diameter" };
      if (!isPoint(a)) return;
      const b = yield { type: 'point', message: "Specify second end point of circle's diameter", base: a.point };
      if (!isPoint(b)) return;
      add(ctx, { type: 'CIRCLE', center: mid(a.point, b.point), radius: dist(a.point, b.point) / 2 });
      return;
    }
    if (r0.kind === 'keyword') {
      // Ttr: two tangent objects and a radius.
      const a = yield { type: 'entity', message: 'Specify point on object for first tangent of circle' };
      if (a.kind !== 'entity') return;
      const b = yield { type: 'entity', message: 'Specify point on object for second tangent of circle' };
      if (b.kind !== 'entity') return;
      const lastR = (ctx.doc.sysvars.CIRCLERAD as number | undefined) ?? 0;
      const rr = yield* getDistance('Specify radius of circle', undefined, lastR > 0 ? lastR : undefined);
      if (rr === null) return;
      const c = ttrCenter(ctx.doc.require(a.handle), a.point, ctx.doc.require(b.handle), b.point, rr);
      if (!c) { ctx.print('Circle does not exist.'); return; }
      ctx.doc.sysvars.CIRCLERAD = rr;
      add(ctx, { type: 'CIRCLE', center: c, radius: rr });
      return;
    }
    if (!isPoint(r0)) return;
    const center = r0.point;
    const lastR = (ctx.doc.sysvars.CIRCLERAD as number | undefined) ?? 0;
    const r = yield { type: 'distance', message: 'Specify radius of circle', keywords: ['Diameter'], base: center, ...(lastR > 0 && { defaultValue: lastR }) };
    let radius: number;
    if (r.kind === 'keyword') {
      const d = yield* getDistance('Specify diameter of circle', center, lastR > 0 ? lastR * 2 : undefined);
      if (d === null) return;
      radius = d / 2;
    } else if (r.kind === 'number') radius = r.value;
    else return;
    if (!(radius > 0)) throw new Error('Value must be positive and nonzero.');
    ctx.doc.sysvars.CIRCLERAD = radius;
    add(ctx, { type: 'CIRCLE', center, radius });
  },
};

const ARC: CommandDefinition = {
  name: 'ARC',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify start point of arc', keywords: ['Center'] };
    if (r0.kind === 'keyword') {
      const c = yield { type: 'point', message: 'Specify center point of arc' };
      if (!isPoint(c)) return;
      const s = yield { type: 'point', message: 'Specify start point of arc', base: c.point };
      if (!isPoint(s)) return;
      const e = yield { type: 'point', message: 'Specify end point of arc (hold Ctrl to switch direction)', base: c.point };
      if (!isPoint(e)) return;
      add(ctx, { type: 'ARC', center: c.point, radius: dist(c.point, s.point), startAngle: normAngle(angleOf(c.point, s.point)), endAngle: normAngle(angleOf(c.point, e.point)) });
      return;
    }
    if (!isPoint(r0)) return;
    const r1 = yield { type: 'point', message: 'Specify second point of arc', base: r0.point };
    if (!isPoint(r1)) return;
    const r2 = yield { type: 'point', message: 'Specify end point of arc', base: r1.point };
    if (!isPoint(r2)) return;
    const a = arcFrom3Points(r0.point, r1.point, r2.point);
    if (!a) throw new Error('Arc does not exist (points are collinear).');
    add(ctx, { type: 'ARC', center: a.c, radius: a.r, startAngle: normAngle(a.start), endAngle: normAngle(a.end) });
  },
};

/** PLINE with straight and tangent-arc segments, Close, Undo, Length. */
const PLINE: CommandDefinition = {
  name: 'PLINE',
  *run(ctx) {
    const r0 = yield { type: 'point', message: 'Specify start point' };
    if (!isPoint(r0)) return;
    let w0 = (ctx.doc.sysvars.PLINEWID as number | undefined) ?? 0, w1 = w0;
    ctx.print(`Current line-width is ${formatNumber(w0)}`);
    const verts: PolylineVertex[] = [{ ...r0.point, bulge: 0 }];
    let arcMode = false;
    let closed = false;
    /** Tangent direction at the end of the last segment. */
    const endTangent = (): number | null => {
      if (verts.length < 2) return null;
      const a = verts.at(-2)!, b = verts.at(-1)!;
      const chordAng = angleOf(a, b);
      return chordAng + 2 * Math.atan(a.bulge); // tangent at end = chord + sweep/2
    };
    for (;;) {
      const last = verts.at(-1)!;
      const kws = arcMode
        ? ['Close', 'Line', 'Undo']
        : ['Arc', ...(verts.length >= 3 ? ['Close'] : []), 'Halfwidth', 'Length', 'Undo', 'Width'];
      const r = yield { type: 'point', message: arcMode ? 'Specify endpoint of arc' : 'Specify next point', keywords: kws, base: last, allowNone: true };
      if (r.kind === 'none') break;
      if (r.kind === 'keyword') {
        switch (r.value) {
          case 'Arc': arcMode = true; continue;
          case 'Line': arcMode = false; continue;
          case 'Close':
            if (arcMode) {
              const t = endTangent() ?? 0;
              const chord = angleOf(last, verts[0]!);
              last.bulge = Math.tan((2 * normSigned(chord - t)) / 4);
            }
            closed = true;
            break;
          case 'Undo':
            if (verts.length > 1) { verts.pop(); verts.at(-1)!.bulge = 0; } else ctx.print('No segments to undo.');
            continue;
          case 'Length': {
            const len = yield* getDistance('Specify length of line', last, undefined);
            if (len === null) continue;
            const t = endTangent() ?? 0;
            verts.push({ ...polar(last, t, len), bulge: 0 });
            continue;
          }
          case 'Width':
          case 'Halfwidth': {
            const k = r.value === 'Width' ? 1 : 2;
            const a = yield* getDistance(`Specify starting ${r.value === 'Width' ? 'width' : 'half-width'}`, undefined, w1 / k);
            if (a === null) continue;
            const b = yield* getDistance(`Specify ending ${r.value === 'Width' ? 'width' : 'half-width'}`, undefined, a);
            if (b === null) continue;
            w0 = a * k; w1 = b * k;
            ctx.doc.sysvars.PLINEWID = w1;
            continue;
          }
          default: continue;
        }
        break;
      }
      if (!isPoint(r) || equals(r.point, last)) continue;
      if (arcMode) {
        const t = endTangent() ?? angleOf(last, r.point);
        const sweep = 2 * normSigned(angleOf(last, r.point) - t);
        last.bulge = Math.tan(sweep / 4);
      }
      // The segment leaving `last` gets the current widths; later segments continue at the ending width.
      last.startWidth = w0; last.endWidth = w1;
      w0 = w1;
      verts.push({ ...r.point, bulge: 0 });
    }
    if (verts.length < 2) return;
    if (closed && verts.length >= 2 && equals(verts[0]!, verts.at(-1)!)) verts.pop();
    if (closed) { verts.at(-1)!.startWidth = w0; verts.at(-1)!.endWidth = w1; }
    add(ctx, { type: 'LWPOLYLINE', vertices: widthsToConstant(verts, closed), closed, constantWidth: constantOf(verts, closed) });
  },
};
/** Uniform widths collapse to the polyline's constantWidth (like AutoCAD's "global width"). */
const segWidths = (verts: PolylineVertex[], closed: boolean) => verts.slice(0, closed ? verts.length : verts.length - 1).flatMap((v) => [v.startWidth ?? 0, v.endWidth ?? 0]);
const constantOf = (verts: PolylineVertex[], closed: boolean) => { const w = segWidths(verts, closed); return w.length && w.every((x) => x === w[0]) ? w[0]! : 0; };
const widthsToConstant = (verts: PolylineVertex[], closed: boolean): PolylineVertex[] => {
  const w = segWidths(verts, closed);
  const uniform = !w.length || w.every((x) => x === w[0]);
  return verts.map(({ startWidth, endWidth, ...v }) => (uniform ? v : { ...v, startWidth: startWidth ?? 0, endWidth: endWidth ?? 0 }));
};

/** Normalise to (-π, π]. */
export const normSigned = (a: number) => { const n = normAngle(a); return n > Math.PI ? n - 2 * Math.PI : n; };

/** Rectangle corners → polyline vertices with optional chamfered or filleted corners. */
const rectVertices = (pts: Vec2[], mode: { chamfer?: [number, number]; fillet?: number }): PolylineVertex[] => {
  const verts = pts.map((p) => ({ x: p.x, y: p.y, bulge: 0 }));
  const sides = pts.map((p, i) => dist(p, pts[(i + 1) % 4]!));
  if (mode.fillet && mode.fillet > 0) {
    const r = mode.fillet;
    if (sides.some((l) => 2 * r > l + 1e-9)) return verts; // too small for the radius: square corners, like AutoCAD
    return cornerVerts(pts, (prev, at, next) => {
      const u1 = unitV(sub(prev, at)), u2 = unitV(sub(next, at));
      const turn = (at.x - prev.x) * (next.y - at.y) - (at.y - prev.y) * (next.x - at.x);
      return [{ x: at.x + u1.x * r, y: at.y + u1.y * r, bulge: Math.sign(turn) * Math.tan(Math.PI / 8) }, { x: at.x + u2.x * r, y: at.y + u2.y * r, bulge: 0 }];
    });
  }
  if (mode.chamfer && (mode.chamfer[0] > 0 || mode.chamfer[1] > 0)) {
    const [d1, d2] = mode.chamfer;
    if (sides.some((l) => d1 + d2 > l + 1e-9)) return verts;
    return cornerVerts(pts, (prev, at, next) => {
      const u1 = unitV(sub(prev, at)), u2 = unitV(sub(next, at));
      return [{ x: at.x + u1.x * d1, y: at.y + u1.y * d1, bulge: 0 }, { x: at.x + u2.x * d2, y: at.y + u2.y * d2, bulge: 0 }];
    });
  }
  return verts;
};
const unitV = (v: Vec2): Vec2 => { const l = Math.hypot(v.x, v.y) || 1; return { x: v.x / l, y: v.y / l }; };
const cornerVerts = (pts: Vec2[], f: (prev: Vec2, at: Vec2, next: Vec2) => PolylineVertex[]) =>
  pts.flatMap((p, i) => f(pts[(i + 3) % 4]!, p, pts[(i + 1) % 4]!));

const RECTANG: CommandDefinition = {
  name: 'RECTANG',
  *run(ctx) {
    const sv = ctx.doc.sysvars;
    const num = (k: string, d = 0) => (typeof sv[k] === 'number' ? (sv[k] as number) : d);
    // Options persist between RECTANG runs, like AutoCAD.
    let mode: 'none' | 'chamfer' | 'fillet' = (sv._RECMODE as 'none' | 'chamfer' | 'fillet') ?? 'none';
    let a: PromptResult;
    for (;;) {
      const status = [
        mode === 'chamfer' ? `Chamfer=${formatNumber(num('_RECCH1'))} x ${formatNumber(num('_RECCH2'))}` : '',
        mode === 'fillet' ? `Fillet=${formatNumber(num('_RECFIL'))}` : '',
        num('_RECWID') ? `Width=${formatNumber(num('_RECWID'))}` : '',
        num('_RECELEV') ? `Elevation=${formatNumber(num('_RECELEV'))}` : '',
        num('_RECTHK') ? `Thickness=${formatNumber(num('_RECTHK'))}` : '',
      ].filter(Boolean);
      if (status.length) ctx.print(`Current rectangle modes:  ${status.join('  ')}`);
      a = yield { type: 'point', message: 'Specify first corner point', keywords: ['Chamfer', 'Elevation', 'Fillet', 'Thickness', 'Width'] };
      if (a.kind !== 'keyword') break;
      switch (a.value) {
        case 'Chamfer': {
          const d1 = yield* getDistance('Specify first chamfer distance for rectangles', undefined, num('_RECCH1'));
          if (d1 === null) return;
          const d2 = yield* getDistance('Specify second chamfer distance for rectangles', undefined, d1);
          if (d2 === null) return;
          sv._RECCH1 = d1; sv._RECCH2 = d2; mode = d1 > 0 || d2 > 0 ? 'chamfer' : 'none';
          break;
        }
        case 'Fillet': {
          const r = yield* getDistance('Specify fillet radius for rectangles', undefined, num('_RECFIL'));
          if (r === null) return;
          sv._RECFIL = r; mode = r > 0 ? 'fillet' : 'none';
          break;
        }
        case 'Width': {
          const w = yield* getDistance('Specify line width for rectangles', undefined, num('_RECWID'));
          if (w === null) return;
          sv._RECWID = w;
          break;
        }
        case 'Elevation': {
          const z = yield { type: 'distance', message: 'Specify the elevation for rectangles', defaultValue: num('_RECELEV') };
          if (z.kind !== 'number') return;
          sv._RECELEV = z.value;
          break;
        }
        case 'Thickness': {
          const t = yield { type: 'distance', message: 'Specify thickness for rectangles', defaultValue: num('_RECTHK') };
          if (t.kind !== 'number') return;
          sv._RECTHK = t.value;
          break;
        }
      }
      sv._RECMODE = mode;
    }
    if (!isPoint(a)) return;
    const p = a.point;
    let rot = 0;
    let q: Vec2 | null = null;
    while (!q) {
      const b = yield { type: 'point', message: 'Specify other corner point', keywords: ['Area', 'Dimensions', 'Rotation'], base: p };
      if (isPoint(b)) { q = b.point; break; }
      if (b.kind !== 'keyword') return;
      if (b.value === 'Rotation') {
        const r = yield { type: 'angle', message: 'Specify rotation angle', base: p, defaultValue: rad2deg(rot) };
        if (r.kind === 'number') rot = r.value;
        continue;
      }
      if (b.value === 'Dimensions') {
        const w = yield* getDistance('Specify length for rectangles', undefined, num('_RECLEN', 10));
        const h = w === null ? null : yield* getDistance('Specify width for rectangles', undefined, num('_RECWIDTH', 10));
        if (w === null || h === null) return;
        sv._RECLEN = w; sv._RECWIDTH = h;
        const side = yield { type: 'point', message: 'Specify other corner point', base: p };
        if (!isPoint(side)) return;
        // Side chosen in the rotated frame.
        const lx = (side.point.x - p.x) * Math.cos(rot) + (side.point.y - p.y) * Math.sin(rot);
        const ly = -(side.point.x - p.x) * Math.sin(rot) + (side.point.y - p.y) * Math.cos(rot);
        q = local(p, rot, w * (Math.sign(lx) || 1), h * (Math.sign(ly) || 1));
        break;
      }
      // Area: one side from the area and the other side.
      const area = yield* getDistance('Enter area of rectangle in current units', undefined, num('_RECAREA', 100));
      if (area === null || !(area > 0)) return;
      sv._RECAREA = area;
      const k = yield { type: 'keyword', message: 'Calculate rectangle dimensions based on', keywords: ['Length', 'Width'], defaultValue: 'Length' };
      if (k.kind !== 'keyword') return;
      const s1 = yield* getDistance(`Enter rectangle ${k.value === 'Length' ? 'length' : 'width'}`, undefined, 10);
      if (s1 === null || !(s1 > 0)) return;
      const [w, h] = k.value === 'Length' ? [s1, area / s1] : [area / s1, s1];
      q = local(p, rot, w, h);
    }
    // Corner q in the rectangle's frame.
    const lx = (q.x - p.x) * Math.cos(rot) + (q.y - p.y) * Math.sin(rot);
    const ly = -(q.x - p.x) * Math.sin(rot) + (q.y - p.y) * Math.cos(rot);
    if (Math.abs(lx) < 1e-12 || Math.abs(ly) < 1e-12) throw new Error('Rectangle has zero width or height.');
    let pts = [p, local(p, rot, lx, 0), local(p, rot, lx, ly), local(p, rot, 0, ly)];
    // Keep the polyline counter-clockwise.
    if (lx * ly < 0) pts = [pts[0]!, pts[3]!, pts[2]!, pts[1]!];
    const vertices = rectVertices(pts, mode === 'chamfer' ? { chamfer: [num('_RECCH1'), num('_RECCH2')] } : mode === 'fillet' ? { fillet: num('_RECFIL') } : {});
    const elev = num('_RECELEV'), thick = num('_RECTHK');
    if (elev || thick) {
      // Elevation/thickness need 3D: the rectangle becomes a 3D object (walls when it has thickness).
      add(ctx, rectWalls(vertices, elev, thick));
      return;
    }
    add(ctx, { type: 'LWPOLYLINE', closed: true, constantWidth: num('_RECWID'), vertices });
  },
};
const local = (o: Vec2, rot: number, x: number, y: number): Vec2 => ({ x: o.x + x * Math.cos(rot) - y * Math.sin(rot), y: o.y + x * Math.sin(rot) + y * Math.cos(rot) });

/** A rectangle at an elevation, with optional thickness walls, as a mesh object. */
const rectWalls = (verts: PolylineVertex[], z: number, t: number): EntityGeometry => {
  const ring = loopPoints(verts, 0.01);
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const edges: number[][] = [ring.flatMap((p) => [p.x, p.y, z]).concat([ring[0]!.x, ring[0]!.y, z])];
  if (t) {
    edges.push(ring.flatMap((p) => [p.x, p.y, z + t]).concat([ring[0]!.x, ring[0]!.y, z + t]));
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      const l = Math.hypot(q.x - p.x, q.y - p.y) || 1, nx = (q.y - p.y) / l, ny = -(q.x - p.x) / l;
      const base = positions.length / 3;
      positions.push(p.x, p.y, z, q.x, q.y, z, q.x, q.y, z + t, p.x, p.y, z + t);
      normals.push(nx, ny, 0, nx, ny, 0, nx, ny, 0, nx, ny, 0);
      // Both faces: walls are thin surfaces.
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3, base, base + 2, base + 1, base, base + 3, base + 2);
    });
    // Vertical edges only at real corners.
    for (const v of verts) edges.push([v.x, v.y, z, v.x, v.y, z + t]);
  }
  return { type: '3DSOLID', shape: { kind: 'MESH', positions, normals, indices, edges }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
};

const POLYGON: CommandDefinition = {
  name: 'POLYGON',
  *run(ctx) {
    const last = (ctx.doc.sysvars.POLYSIDES as number | undefined) ?? 4;
    const n = yield { type: 'integer', message: 'Enter number of sides', defaultValue: last };
    if (n.kind !== 'number') return;
    if (n.value < 3 || n.value > 1024) throw new Error('Requires an integer between 3 and 1024.');
    ctx.doc.sysvars.POLYSIDES = n.value;
    const c = yield { type: 'point', message: 'Specify center of polygon', keywords: ['Edge'] };
    if (c.kind === 'keyword') {
      const e1 = yield { type: 'point', message: 'Specify first endpoint of edge' };
      if (!isPoint(e1)) return;
      const e2 = yield { type: 'point', message: 'Specify second endpoint of edge', base: e1.point };
      if (!isPoint(e2)) return;
      const verts: PolylineVertex[] = [];
      const side = dist(e1.point, e2.point);
      let p = e1.point, ang = angleOf(e1.point, e2.point);
      for (let i = 0; i < n.value; i++) { verts.push({ ...p, bulge: 0 }); p = polar(p, ang, side); ang += (2 * Math.PI) / n.value; }
      add(ctx, { type: 'LWPOLYLINE', vertices: verts, closed: true, constantWidth: 0 });
      return;
    }
    if (!isPoint(c)) return;
    const mode = yield { type: 'keyword', message: 'Enter an option', keywords: ['Inscribed in circle', 'Circumscribed about circle'], defaultValue: 'I' };
    if (mode.kind !== 'keyword') return;
    const inscribed = mode.value.startsWith('Inscribed');
    const r = yield { type: 'distance', message: 'Specify radius of circle', base: c.point };
    if (r.kind !== 'number' || !(r.value > 0)) return;
    // Typed radius: bottom edge horizontal (AutoCAD behaviour).
    const step = (2 * Math.PI) / n.value;
    const R = inscribed ? r.value : r.value / Math.cos(step / 2);
    const start = -Math.PI / 2 + step / 2;
    const verts: PolylineVertex[] = [];
    for (let i = 0; i < n.value; i++) verts.push({ ...polar(c.point, start + i * step, R), bulge: 0 });
    add(ctx, { type: 'LWPOLYLINE', vertices: verts, closed: true, constantWidth: 0 });
  },
};

const POINT: CommandDefinition = {
  name: 'POINT',
  *run(ctx) {
    ctx.print('Current point modes:  PDMODE=0  PDSIZE=0.0000');
    for (;;) {
      const r = yield { type: 'point', message: 'Specify a point', allowNone: true };
      if (!isPoint(r)) return;
      add(ctx, { type: 'POINT', position: r.point });
    }
  },
};

// ─── Modify ────────────────────────────────────────────────────────────────

const ERASE: CommandDefinition = {
  name: 'ERASE',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    rememberErased(ctx.doc, hs.map((h) => ctx.doc.require(h)));
    ctx.doc.batch(() => { for (const h of hs) ctx.doc.deleteEntity(h); });
  },
};

export function* basePointAndDisplacement(ctx: CommandContext, secondMsg: string): Generator<PromptRequest, [Vec2, Vec2] | null, PromptResult> {
  const b = yield { type: 'point', message: 'Specify base point', keywords: ['Displacement'], defaultValue: 'Displacement' };
  if (b.kind === 'keyword') {
    const d = yield { type: 'point', message: 'Specify displacement', defaultValue: '0.0000,0.0000' };
    if (!isPoint(d)) return null;
    return [{ x: 0, y: 0 }, d.point];
  }
  if (!isPoint(b)) return null;
  const s = yield { type: 'point', message: secondMsg, base: b.point, allowNone: true };
  if (s.kind === 'none') return [{ x: 0, y: 0 }, b.point]; // Enter: first point used as displacement
  if (!isPoint(s)) return null;
  return [b.point, s.point];
}

export const transformAll = (ctx: CommandContext, hs: Handle[], m: Affine2) =>
  ctx.doc.batch(() => { for (const h of hs) ctx.doc.modifyEntity(h, (e) => transformEntity(e, m)); });

export const copyAll = (ctx: CommandContext, hs: Handle[], m: Affine2) =>
  ctx.doc.batch(() => {
    for (const h of hs) {
      const { handle: _h, ...rest } = transformEntity(ctx.doc.require(h), m);
      ctx.doc.addEntity(rest as EntityGeometry, rest);
    }
  });

const MOVE: CommandDefinition = {
  name: 'MOVE',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const bd = yield* basePointAndDisplacement(ctx, 'Specify second point or <use first point as displacement>');
    if (!bd) return;
    const [b, s] = bd;
    transformAll(ctx, hs, translation(s.x - b.x, s.y - b.y));
  },
};

const COPY: CommandDefinition = {
  name: 'COPY',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const sv = ctx.doc.sysvars;
    for (;;) {
      const single = sv.COPYMODE === 1;
      ctx.print(`Current settings:  Copy mode = ${single ? 'Single' : 'Multiple'}`);
      const b = yield { type: 'point', message: 'Specify base point', keywords: ['Displacement', 'mOde'], defaultValue: 'Displacement' };
      if (b.kind === 'keyword' && b.value === 'mOde') {
        const k = yield { type: 'keyword', message: 'Enter a copy mode option', keywords: ['Single', 'Multiple'], defaultValue: single ? 'Single' : 'Multiple' };
        if (k.kind === 'keyword') sv.COPYMODE = k.value === 'Single' ? 1 : 0;
        continue;
      }
      if (b.kind === 'string' || (b.kind === 'keyword' && b.value === 'Displacement')) {
        const last = (sv._COPYDISP as Vec2 | undefined) ?? { x: 0, y: 0 };
        const d = yield { type: 'point', message: 'Specify displacement', defaultValue: `${formatNumber(last.x)},${formatNumber(last.y)}` };
        const v = isPoint(d) ? d.point : d.kind === 'string' ? last : null;
        if (!v) return;
        sv._COPYDISP = v;
        copyAll(ctx, hs, translation(v.x, v.y));
        return;
      }
      if (!isPoint(b)) return;
      const base = b.point;
      const marks: number[] = [];
      for (;;) {
        const s = yield { type: 'point', message: 'Specify second point', keywords: ['Array', 'Exit', 'Undo'], base, allowNone: true };
        if (s.kind === 'none' || (s.kind === 'keyword' && s.value === 'Exit')) return;
        if (s.kind === 'keyword' && s.value === 'Undo') { if (marks.length) ctx.doc.undo.revertTo(marks.pop()!); else ctx.print('Nothing to undo.'); continue; }
        const mark = ctx.doc.undo.openOpCount;
        if (s.kind === 'keyword') {
          // Array: n items in a row along the displacement (Fit spreads them over it).
          const n = yield { type: 'integer', message: 'Enter number of items to array', defaultValue: (sv._COPYARR as number | undefined) ?? 3 };
          if (n.kind !== 'number' || n.value < 2) { ctx.print('Requires an integer of 2 or more.'); continue; }
          sv._COPYARR = n.value;
          let fit = false;
          let t = yield { type: 'point', message: 'Specify second point', keywords: ['Fit'], base };
          if (t.kind === 'keyword') { fit = true; t = yield { type: 'point', message: 'Specify second point', base }; }
          if (!isPoint(t)) return;
          const dx = t.point.x - base.x, dy = t.point.y - base.y;
          const step = fit ? 1 / (n.value - 1) : 1;
          ctx.doc.batch(() => { for (let k = 1; k < n.value; k++) copyAll(ctx, hs, translation(dx * k * step, dy * k * step)); });
        } else if (isPoint(s)) copyAll(ctx, hs, translation(s.point.x - base.x, s.point.y - base.y));
        else return;
        marks.push(mark);
        if (single) return;
      }
    }
  },
};

const ROTATE: CommandDefinition = {
  name: 'ROTATE',
  *run(ctx) {
    ctx.print('Current positive angle in UCS:  ANGDIR=counterclockwise  ANGBASE=0');
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const b = yield { type: 'point', message: 'Specify base point' };
    if (!isPoint(b)) return;
    const lastAng = (ctx.doc.sysvars.LASTROTATE as number | undefined) ?? 0;
    const a = yield { type: 'angle', message: 'Specify rotation angle', keywords: ['Copy', 'Reference'], base: b.point, defaultValue: rad2deg(lastAng) };
    let angle: number;
    let copy = false;
    if (a.kind === 'keyword' && a.value === 'Copy') {
      copy = true;
      const a2 = yield { type: 'angle', message: 'Specify rotation angle', base: b.point, defaultValue: rad2deg(lastAng) };
      if (a2.kind !== 'number') return;
      angle = a2.value;
    } else if (a.kind === 'keyword' && a.value === 'Reference') {
      const r1 = yield { type: 'angle', message: 'Specify the reference angle', defaultValue: 0 };
      if (r1.kind !== 'number') return;
      const r2 = yield { type: 'angle', message: 'Specify the new angle', base: b.point };
      if (r2.kind !== 'number') return;
      angle = r2.value - r1.value;
    } else if (a.kind === 'number') angle = a.value;
    else return;
    ctx.doc.sysvars.LASTROTATE = angle;
    const m = rotation(angle, b.point);
    if (copy) copyAll(ctx, hs, m); else transformAll(ctx, hs, m);
  },
};

const SCALE: CommandDefinition = {
  name: 'SCALE',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const b = yield { type: 'point', message: 'Specify base point' };
    if (!isPoint(b)) return;
    const f = yield { type: 'distance', message: 'Specify scale factor', keywords: ['Copy', 'Reference'], defaultValue: 1 };
    let factor: number;
    if (f.kind === 'number') factor = f.value;
    else if (f.kind === 'keyword' && f.value === 'Reference') {
      const r = yield* getDistance('Specify reference length', undefined, 1);
      const n = yield* getDistance('Specify new length', b.point, undefined);
      if (!r || n === null) return;
      factor = n / r;
    } else return;
    if (!(factor > 0)) throw new Error('Value must be positive and nonzero.');
    transformAll(ctx, hs, scaling(factor, b.point));
  },
};

const MIRROR: CommandDefinition = {
  name: 'MIRROR',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    if (!hs.length) return;
    const a = yield { type: 'point', message: 'Specify first point of mirror line' };
    if (!isPoint(a)) return;
    const b = yield { type: 'point', message: 'Specify second point of mirror line', base: a.point };
    if (!isPoint(b) || equals(a.point, b.point)) return;
    const k = yield { type: 'keyword', message: 'Erase source objects?', keywords: ['Yes', 'No'], defaultValue: 'No' };
    const m = reflection(a.point, b.point);
    if (k.kind === 'keyword' && k.value === 'Yes') transformAll(ctx, hs, m); else copyAll(ctx, hs, m);
  },
};

const OFFSET: CommandDefinition = {
  name: 'OFFSET',
  *run(ctx) {
    const cur = ctx.doc.sysvars.OFFSETDIST;
    ctx.print(`Current settings: Erase source=No  Layer=Source  OFFSETGAPTYPE=0`);
    const d = yield { type: 'distance', message: 'Specify offset distance', keywords: ['Through', 'Erase', 'Layer'], defaultValue: cur < 0 ? 'Through' : cur };
    let distance: number | null = null;
    if (d.kind === 'number') { distance = d.value; ctx.doc.sysvars.OFFSETDIST = distance; }
    else if (!(d.kind === 'keyword' && d.value === 'Through')) return;
    for (;;) {
      const s = yield { type: 'entity', message: 'Select object to offset', keywords: ['Exit', 'Undo'], allowNone: true };
      if (s.kind !== 'entity') return;
      const src = ctx.doc.get(s.handle);
      if (!src) continue;
      const side = yield { type: 'point', message: distance === null ? 'Specify through point' : 'Specify point on side to offset', keywords: ['Exit', 'Multiple', 'Undo'] };
      if (!isPoint(side)) return;
      let dd = distance;
      if (dd === null) {
        // Through: distance = perpendicular distance from the through point to the object.
        dd = entityDistance(src, side.point);
      }
      const res = offsetEntity(src, dd, side.point);
      if (!res) { ctx.print('Cannot offset that object.'); continue; }
      const { handle: _h, ...rest } = res;
      ctx.doc.addEntity(rest as EntityGeometry, rest);
    }
  },
};

const TRIM: CommandDefinition = {
  name: 'TRIM',
  *run(ctx) {
    ctx.print('Current settings: Projection=UCS, Edge=None, Mode=Quick');
    for (;;) {
      const s = yield { type: 'entity', message: 'Select object to trim or shift-select to extend', keywords: ['cuTting edges', 'Crossing', 'mOde', 'Project', 'eRase'], allowNone: true };
      if (s.kind !== 'entity') return;
      const target = ctx.doc.get(s.handle);
      if (!target) continue;
      const res = trimEntity(target, s.point, ctx.doc.entities.values());
      if (!res) { ctx.print('Cannot TRIM this object.'); continue; }
      applyTrim(ctx, target, res);
    }
  },
};

const applyTrim = (ctx: CommandContext, target: CadEntity, res: import('../modify/trim').TrimResult) => {
  ctx.doc.batch(() => {
    // A trimmed circle becomes an ARC but keeps its handle (same as AutoCAD keeps the object id).
    if (res.replace === null) ctx.doc.deleteEntity(target.handle);
    else ctx.doc.modifyEntity(target.handle, () => res.replace!);
    for (const x of res.extra) ctx.doc.addEntity(x as EntityGeometry, x);
  });
};

const EXTEND: CommandDefinition = {
  name: 'EXTEND',
  *run(ctx) {
    ctx.print('Current settings: Projection=UCS, Edge=None, Mode=Quick');
    for (;;) {
      const s = yield { type: 'entity', message: 'Select object to extend or shift-select to trim', keywords: ['Boundary edges', 'Crossing', 'mOde', 'Project'], allowNone: true };
      if (s.kind !== 'entity') return;
      const target = ctx.doc.get(s.handle);
      if (!target) continue;
      if (target.type !== 'LINE') { ctx.print('Cannot EXTEND this object.'); continue; }
      const res = extendLine(target, s.point, ctx.doc.entities.values());
      if (!res) { ctx.print('Object does not intersect an edge.'); continue; }
      ctx.doc.modifyEntity(target.handle, () => res);
    }
  },
};

/** Round one straight-straight polyline corner (null when the segments are too short or collinear). */
const filletCorner = (r: number) => (prev: Vec2, at: Vec2, next: Vec2): PolylineVertex[] | null => {
  const u1 = { x: prev.x - at.x, y: prev.y - at.y }, u2 = { x: next.x - at.x, y: next.y - at.y };
  const l1 = Math.hypot(u1.x, u1.y), l2 = Math.hypot(u2.x, u2.y);
  if (l1 < 1e-12 || l2 < 1e-12) return null;
  const cos = Math.max(-1, Math.min(1, (u1.x * u2.x + u1.y * u2.y) / (l1 * l2)));
  const half = Math.acos(cos) / 2;
  if (half < 1e-9 || half > Math.PI / 2 - 1e-9) return null;
  const t = r / Math.tan(half);
  if (t > l1 + 1e-9 || t > l2 + 1e-9) return null;
  const turn = (at.x - prev.x) * (next.y - at.y) - (at.y - prev.y) * (next.x - at.x);
  const sweep = Math.PI - 2 * half;
  return [
    { x: at.x + (u1.x / l1) * t, y: at.y + (u1.y / l1) * t, bulge: Math.sign(turn) * Math.tan(sweep / 4) },
    { x: at.x + (u2.x / l2) * t, y: at.y + (u2.y / l2) * t, bulge: 0 },
  ];
};

const FILLET: CommandDefinition = {
  name: 'FILLET',
  *run(ctx) {
    const sv = ctx.doc.sysvars;
    let multiple = false;
    const marks: number[] = [];
    for (;;) {
      const trim = (sv.TRIMMODE ?? 1) !== 0;
      ctx.print(`Current settings: Mode = ${trim ? 'TRIM' : 'NOTRIM'}, Radius = ${formatNumber(sv.FILLETRAD)}`);
      const before = ctx.doc.undo.openOpCount;
      const a = yield { type: 'entity', message: 'Select first object', keywords: ['Undo', 'Polyline', 'Radius', 'Trim', 'Multiple'], allowNone: true };
      if (a.kind === 'keyword') {
        switch (a.value) {
          case 'Radius': {
            const r = yield* getDistance('Specify fillet radius', undefined, sv.FILLETRAD);
            if (r === null) return;
            ctx.doc.setSysVar('FILLETRAD', r);
            continue;
          }
          case 'Trim': {
            const k = yield { type: 'keyword', message: 'Enter Trim mode option', keywords: ['Trim', 'No trim'], defaultValue: trim ? 'Trim' : 'No trim' };
            if (k.kind === 'keyword') ctx.doc.setSysVar('TRIMMODE', k.value === 'Trim' ? 1 : 0);
            continue;
          }
          case 'Multiple': multiple = true; continue;
          case 'Undo': if (marks.length) ctx.doc.undo.revertTo(marks.pop()!); else ctx.print('Nothing to undo.'); continue;
          case 'Polyline': {
            const p = yield { type: 'entity', message: 'Select 2D polyline' };
            if (p.kind !== 'entity') return;
            const pl = ctx.doc.require(p.handle);
            if (pl.type !== 'LWPOLYLINE') { ctx.print('Object selected is not a polyline.'); continue; }
            if (!(sv.FILLETRAD > 0)) { ctx.print('Set a fillet radius first (Radius option).'); continue; }
            let skipped = 0;
            const corner = filletCorner(sv.FILLETRAD);
            const res = cornerPolyline(pl.vertices, pl.closed, (prev, at, next) => { const r = corner(prev, at, next); if (!r) skipped++; return r; });
            ctx.doc.modifyEntity(pl.handle, (e) => ({ ...e, vertices: res.vertices }) as CadEntity);
            marks.push(before);
            ctx.print(`${res.count} line${res.count === 1 ? ' was' : 's were'} filleted${skipped ? `, ${skipped} ${skipped === 1 ? 'was' : 'were'} too short` : ''}`);
            if (!multiple) return;
            continue;
          }
        }
        continue;
      }
      if (a.kind !== 'entity') return;
      const b = yield { type: 'entity', message: 'Select second object or shift-select to apply corner' };
      if (b.kind !== 'entity') return;
      const l1 = ctx.doc.get(a.handle), l2 = ctx.doc.get(b.handle);
      if (l1?.type !== 'LINE' || l2?.type !== 'LINE' || l1.handle === l2.handle) {
        ctx.print('Fillet joins two lines (use the Polyline option for polyline corners).');
        if (multiple) continue;
        return;
      }
      try {
        const res = filletLines(l1, a.point, l2, b.point, ctx.doc.sysvars.FILLETRAD);
        ctx.doc.batch(() => {
          if (trim) {
            ctx.doc.modifyEntity(l1.handle, () => res.line1);
            ctx.doc.modifyEntity(l2.handle, () => res.line2);
          }
          if (res.arc) ctx.doc.addEntity(res.arc as EntityGeometry, res.arc);
        });
        marks.push(before);
      } catch (e) {
        if (e instanceof FilletError) { ctx.print(e.message); if (multiple) continue; return; }
        throw e;
      }
      if (!multiple) return;
    }
  },
};

// ─── Utilities / settings ──────────────────────────────────────────────────

const UNDO: CommandDefinition = {
  name: 'UNDO', noUndo: true,
  *run(ctx) {
    const r = yield { type: 'integer', message: 'Enter the number of operations to undo', keywords: ['Auto', 'Control', 'BEgin', 'End', 'Mark', 'Back'], defaultValue: 1 };
    const n = r.kind === 'number' ? r.value : 1;
    for (let i = 0; i < n; i++) {
      const g = ctx.doc.undo.undo();
      if (!g) { ctx.print('Everything has been undone'); break; }
      ctx.print(g.label);
    }
  },
};
const U: CommandDefinition = {
  name: 'U', noUndo: true,
  *run(ctx) { const g = ctx.doc.undo.undo(); ctx.print(g ? g.label : 'Everything has been undone'); },
};
const REDO: CommandDefinition = {
  name: 'REDO', noUndo: true,
  *run(ctx) { const g = ctx.doc.undo.redo(); ctx.print(g ? g.label : 'Nothing to redo'); },
};

const toggle = (name: 'ORTHO' | 'SNAP' | 'GRID', sysvar: 'ORTHOMODE' | 'SNAPMODE' | 'GRIDMODE'): CommandDefinition => ({
  name, noUndo: true,
  *run(ctx) {
    const cur = ctx.doc.sysvars[sysvar];
    const r = yield { type: 'keyword', message: `Enter mode`, keywords: ['ON', 'OFF'], defaultValue: cur ? 'ON' : 'OFF' };
    if (r.kind === 'keyword') ctx.doc.setSysVar(sysvar, r.value === 'ON', { record: false });
  },
});

/** -LAYER command-line version (LAYER without dash opens the palette). */
const LAYER: CommandDefinition = {
  name: 'LAYER',
  *run(ctx, { dash }) {
    if (!dash && ctx.host.openPanel) { ctx.host.openPanel('layers'); return; }
    ctx.print(`Current layer:  "${ctx.doc.sysvars.CLAYER}"`);
    for (;;) {
      const r = yield { type: 'keyword', message: 'Enter an option', keywords: ['?', 'Make', 'Set', 'New', 'ON', 'OFF', 'Color', 'Freeze', 'Thaw', 'LOck', 'Unlock'], allowNone: true };
      if (r.kind !== 'keyword') return;
      if (r.value === '?') { for (const l of ctx.doc.layers.values()) ctx.print(`  ${l.name}  ${l.on ? 'On' : 'Off'}  ${l.frozen ? 'Frozen' : 'Thawed'}  ${l.locked ? 'Locked' : ''}`); continue; }
      const n = yield { type: 'string', message: r.value === 'New' || r.value === 'Make' ? 'Enter name for new layer' : 'Enter name of layer(s)' };
      if (n.kind !== 'string' || !n.value) continue;
      // Wildcards (*, ?) match existing layers, as in AutoCAD ("A-*").
      const names = n.value.split(',').map((s) => s.trim()).filter(Boolean).flatMap((pat) => {
        if (!/[*?]/.test(pat) || r.value === 'New' || r.value === 'Make') return [pat];
        const re = new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
        const hits = [...ctx.doc.layers.keys()].filter((l) => re.test(l));
        if (!hits.length) ctx.print(`No matching layer for "${pat}".`);
        return hits;
      });
      for (const name of names) {
        switch (r.value) {
          case 'New': if (!ctx.doc.layers.has(name)) ctx.doc.addLayer(name); break;
          case 'Make': if (!ctx.doc.layers.has(name)) ctx.doc.addLayer(name); ctx.doc.setSysVar('CLAYER', name); break;
          case 'Set':
            if (!ctx.doc.layers.has(name)) { ctx.print(`Cannot find layer "${name}".`); break; }
            ctx.doc.setSysVar('CLAYER', name); break;
          case 'ON': ctx.doc.modifyLayer(name, { on: true }); break;
          case 'OFF': ctx.doc.modifyLayer(name, { on: false }); break;
          case 'Freeze': ctx.doc.modifyLayer(name, { frozen: true }); break;
          case 'Thaw': ctx.doc.modifyLayer(name, { frozen: false }); break;
          case 'LOck': ctx.doc.modifyLayer(name, { locked: true }); break;
          case 'Unlock': ctx.doc.modifyLayer(name, { locked: false }); break;
          case 'Color': {
            const c = yield { type: 'integer', message: 'Enter color number (1-255)', defaultValue: 7 };
            if (c.kind === 'number' && c.value >= 1 && c.value <= 255) ctx.doc.modifyLayer(name, { color: { kind: 'aci', index: c.value } });
            break;
          }
        }
      }
    }
  },
};

const DIST: CommandDefinition = {
  name: 'DIST', noUndo: true,
  *run(ctx) {
    const a = yield { type: 'point', message: 'Specify first point' };
    if (!isPoint(a)) return;
    const b = yield { type: 'point', message: 'Specify second point', keywords: ['Multiple points'], base: a.point };
    if (!isPoint(b)) return;
    const d = sub(b.point, a.point);
    const p = ctx.doc.sysvars.LUPREC;
    ctx.print(`Distance = ${formatNumber(dist(a.point, b.point), p)},  Angle in XY Plane = ${formatNumber(rad2deg(normAngle(angleOf(a.point, b.point))), 0)},  Angle from XY Plane = 0`);
    ctx.print(`Delta X = ${formatNumber(d.x, p)},  Delta Y = ${formatNumber(d.y, p)},   Delta Z = ${formatNumber(0, p)}`);
  },
};

const ID: CommandDefinition = {
  name: 'ID', noUndo: true,
  *run(ctx) {
    const a = yield { type: 'point', message: 'Specify point' };
    if (isPoint(a)) ctx.print(`X = ${formatNumber(a.point.x)}     Y = ${formatNumber(a.point.y)}     Z = ${formatNumber(0)}`);
  },
};

const ZOOM: CommandDefinition = {
  name: 'ZOOM', noUndo: true, transparent: true,
  *run(ctx) {
    const view = (mode: string, args?: unknown) => ctx.host.view?.({ type: 'zoom', mode, ...(args !== undefined && { args }) });
    /** "2x" (relative to the current view), "2xp" (paper scale, treated as relative), "2" (relative to the drawing). */
    const scaleText = (t: string): boolean => {
      const m = /^\s*([0-9]*\.?[0-9]+)(?:\s*\/\s*([0-9]*\.?[0-9]+))?\s*(xp|x)?\s*$/i.exec(t);
      const factor = m ? Number(m[1]) / (m[2] ? Number(m[2]) : 1) : NaN;
      if (!m || !(factor > 0) || !Number.isFinite(factor)) return false;
      // nXP inside a layout viewport sets the viewport scale (paper units per model unit).
      const vp = m[3]?.toLowerCase() === 'xp' ? activeViewport(ctx.doc) : null;
      if (vp) {
        if (vp.vport.locked) { ctx.print('The viewport is locked.'); return true; }
        ctx.doc.modifyEntity(vp.handle, (e) => (e.type === 'LWPOLYLINE' && e.vport ? { ...e, vport: { ...e.vport, scale: factor } } : e));
        return true;
      }
      view(m[3] ? 'Scale' : 'ScaleExtents', { factor });
      return true;
    };
    function* windowFrom(a: Vec2): Generator<PromptRequest, void, PromptResult> {
      const b = yield { type: 'point', message: 'Specify opposite corner', base: a };
      if (isPoint(b)) view('Window', { a, b: b.point });
    }
    const r = yield {
      type: 'point', message: 'Specify corner of window, enter a scale factor (nX or nXP),',
      keywords: ['All', 'Center', 'Dynamic', 'Extents', 'Previous', 'Scale', 'Window', 'Object'], defaultValue: 'real time', allowNone: true, acceptText: true,
    };
    if (isPoint(r)) { yield* windowFrom(r.point); return; }
    if (r.kind === 'string') {
      if (r.value === 'real time') { view('Realtime'); return; }
      if (!scaleText(r.value)) ctx.print('Requires a point, a scale factor (nX or nXP) or an option keyword.');
      return;
    }
    if (r.kind !== 'keyword') { view('Realtime'); return; }
    switch (r.value) {
      case 'Window': {
        const a = yield { type: 'point', message: 'Specify first corner' };
        if (isPoint(a)) yield* windowFrom(a.point);
        return;
      }
      case 'Center': {
        const c = yield { type: 'point', message: 'Specify center point' };
        if (!isPoint(c)) return;
        const h = yield { type: 'string', message: 'Enter magnification (nX) or height' };
        if (h.kind !== 'string') return;
        const m = /^\s*([0-9]*\.?[0-9]+)\s*(xp|x)?\s*$/i.exec(h.value);
        if (!m || !(Number(m[1]) > 0)) { view('Center', { center: c.point }); return; }
        view('Center', m[2] ? { center: c.point, factor: Number(m[1]) } : { center: c.point, height: Number(m[1]) });
        return;
      }
      case 'Scale': {
        const s = yield { type: 'string', message: 'Enter a scale factor (nX or nXP)' };
        if (s.kind === 'string' && !scaleText(s.value)) ctx.print('Requires a positive scale factor.');
        return;
      }
      case 'Object': {
        const hs = yield* selectObjects(ctx);
        if (!hs.length) return;
        const b = hs.map((h) => entityBBox(ctx.doc.require(h))).reduce((acc, x) => ({
          minX: Math.min(acc.minX, x.minX), minY: Math.min(acc.minY, x.minY), maxX: Math.max(acc.maxX, x.maxX), maxY: Math.max(acc.maxY, x.maxY),
        }));
        // A margin so the objects don't touch the edges.
        const mx = (b.maxX - b.minX) * 0.05 || 1, my = (b.maxY - b.minY) * 0.05 || 1;
        view('Window', { a: { x: b.minX - mx, y: b.minY - my }, b: { x: b.maxX + mx, y: b.maxY + my } });
        return;
      }
      case 'All': {
        // ZOOM All shows the drawing limits (LIMITS) or the extents, whichever is larger.
        const lo = ctx.doc.sysvars.LIMMIN as Vec2 | undefined, hi = ctx.doc.sysvars.LIMMAX as Vec2 | undefined;
        if (!lo || !hi) { view('All'); return; }
        let minX = lo.x, minY = lo.y, maxX = hi.x, maxY = hi.y;
        for (const e of ctx.doc.entities.values()) {
          if (!ctx.doc.isVisible(e)) continue;
          const b = entityBBox(e);
          if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) continue;
          minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
        }
        view('Window', { a: { x: minX, y: minY }, b: { x: maxX, y: maxY } });
        return;
      }
      case 'Dynamic':
        ctx.print('Dynamic zoom: use the mouse wheel to zoom and the middle button to pan.');
        view('Realtime');
        return;
      default:
        view(r.value);
    }
  },
};
const PAN: CommandDefinition = { name: 'PAN', noUndo: true, transparent: true, *run(ctx) { ctx.host.view?.({ type: 'pan' }); } };
/** HELP (F1): the help panel, opened at the command in progress; without a panel, a short guide at the command line. */
const HELP: CommandDefinition = {
  name: 'HELP', noUndo: true, transparent: true,
  *run(ctx) {
    if (ctx.host.openPanel) { ctx.host.openPanel('help'); return; }
    ctx.print('Type a command name (or its alias, e.g. L for LINE) and press Enter. Enter or Space repeats the last command; Esc cancels.');
    ctx.print('Points: click, or type x,y (10,20), @dx,dy (@50,0) or @distance<angle (@100<45). F3 Osnap, F8 Ortho, F10 Polar.');
  },
};

const REGEN: CommandDefinition = { name: 'REGEN', noUndo: true, *run(ctx) { ctx.host.view?.({ type: 'regen' }); ctx.print('Regenerating model.'); } };

export const BUILTIN_COMMANDS: CommandDefinition[] = [
  HELP,
  LINE, XLINE, RAY, CIRCLE, ARC, PLINE, RECTANG, POLYGON, POINT,
  ERASE, MOVE, COPY, ROTATE, SCALE, MIRROR, OFFSET, TRIM, EXTEND, FILLET,
  UNDO, U, REDO, toggle('ORTHO', 'ORTHOMODE'), toggle('SNAP', 'SNAPMODE'), toggle('GRID', 'GRIDMODE'),
  LAYER, DIST, ID, ZOOM, PAN, REGEN,
];
