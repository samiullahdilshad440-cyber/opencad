import { entityDistance, transformEntity } from '../entities/geometry';
import type { CadEntity, EntityGeometry, Handle, PolylineVertex } from '../entities/types';
import { reflection, rotation, scaling, translation, type Affine2 } from '../math/affine';
import { normAngle, rad2deg } from '../math/angle';
import { arcFrom3Points, circumcenter } from '../math/primitives';
import { angleOf, dist, equals, mid, polar, sub, type Vec2 } from '../math/vec';
import { filletLines, FilletError } from '../modify/fillet';
import { offsetEntity } from '../modify/offset';
import { extendLine, trimEntity } from '../modify/trim';
import { formatNumber } from './coords';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

// ─── Prompt helpers (sub-generators, used with yield*) ─────────────────────

/** "Select objects:" loop. Uses the pickfirst set if present (noun/verb). */
export function* selectObjects(ctx: CommandContext, message = 'Select objects'): Generator<PromptRequest, Handle[], PromptResult> {
  if (ctx.preselection.length) {
    ctx.print(`${ctx.preselection.length} found`);
    return ctx.preselection.filter((h) => { const e = ctx.doc.get(h); return e && ctx.doc.isSelectable(e); });
  }
  const set = new Set<Handle>();
  for (;;) {
    const r = yield { type: 'select', message };
    if (r.kind === 'selection') {
      const before = set.size;
      for (const h of r.handles) {
        const e = ctx.doc.get(h);
        if (e && ctx.doc.isSelectable(e)) set.add(h);
      }
      ctx.print(`${r.handles.length} found${set.size - before < r.handles.length ? `, ${r.handles.length - (set.size - before)} removed or locked` : ''}, ${set.size} total`);
      continue;
    }
    if (r.kind === 'entity') { set.add(r.handle); continue; }
    break; // Enter
  }
  const handles = [...set];
  ctx.setPreviousSelection(handles);
  return handles;
}

const isPoint = (r: PromptResult): r is Extract<PromptResult, { kind: 'point' }> => r.kind === 'point';

function* getDistance(message: string, base: Vec2 | undefined, def: number | undefined): Generator<PromptRequest, number | null, PromptResult> {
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
    if (r0.kind === 'keyword') { ctx.print('TTR is not available yet.'); return; }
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
    ctx.print('Current line-width is 0.0000');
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
          default: ctx.print(`${r.value} is not available yet.`); continue;
        }
        break;
      }
      if (!isPoint(r) || equals(r.point, last)) continue;
      if (arcMode) {
        const t = endTangent() ?? angleOf(last, r.point);
        const sweep = 2 * normSigned(angleOf(last, r.point) - t);
        last.bulge = Math.tan(sweep / 4);
      }
      verts.push({ ...r.point, bulge: 0 });
    }
    if (verts.length < 2) return;
    if (closed && verts.length >= 2 && equals(verts[0]!, verts.at(-1)!)) verts.pop();
    add(ctx, { type: 'LWPOLYLINE', vertices: verts, closed, constantWidth: 0 });
  },
};
/** Normalise to (-π, π]. */
const normSigned = (a: number) => { const n = normAngle(a); return n > Math.PI ? n - 2 * Math.PI : n; };

const RECTANG: CommandDefinition = {
  name: 'RECTANG',
  *run(ctx) {
    const a = yield { type: 'point', message: 'Specify first corner point', keywords: ['Chamfer', 'Elevation', 'Fillet', 'Thickness', 'Width'] };
    if (a.kind === 'keyword') { ctx.print(`${a.value} option is not available yet.`); return; }
    if (!isPoint(a)) return;
    let b = yield { type: 'point', message: 'Specify other corner point', keywords: ['Area', 'Dimensions', 'Rotation'], base: a.point };
    if (b.kind === 'keyword' && b.value === 'Dimensions') {
      const w = yield* getDistance('Specify length for rectangles', undefined, 10);
      const h = yield* getDistance('Specify width for rectangles', undefined, 10);
      if (w === null || h === null) return;
      const side = yield { type: 'point', message: 'Specify other corner point', base: a.point };
      if (!isPoint(side)) return;
      const sx = Math.sign(side.point.x - a.point.x) || 1, sy = Math.sign(side.point.y - a.point.y) || 1;
      b = { kind: 'point', point: { x: a.point.x + w * sx, y: a.point.y + h * sy } };
    }
    if (!isPoint(b)) return;
    const p = a.point, q = b.point;
    if (Math.abs(p.x - q.x) < 1e-12 || Math.abs(p.y - q.y) < 1e-12) throw new Error('Rectangle has zero width or height.');
    add(ctx, {
      type: 'LWPOLYLINE', closed: true, constantWidth: 0,
      vertices: [{ x: p.x, y: p.y, bulge: 0 }, { x: q.x, y: p.y, bulge: 0 }, { x: q.x, y: q.y, bulge: 0 }, { x: p.x, y: q.y, bulge: 0 }],
    });
  },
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
    ctx.doc.batch(() => { for (const h of hs) ctx.doc.deleteEntity(h); });
  },
};

function* basePointAndDisplacement(ctx: CommandContext, secondMsg: string): Generator<PromptRequest, [Vec2, Vec2] | null, PromptResult> {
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

const transformAll = (ctx: CommandContext, hs: Handle[], m: Affine2) =>
  ctx.doc.batch(() => { for (const h of hs) ctx.doc.modifyEntity(h, (e) => transformEntity(e, m)); });

const copyAll = (ctx: CommandContext, hs: Handle[], m: Affine2) =>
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
    ctx.print('Current settings:  Copy mode = Multiple');
    const b = yield { type: 'point', message: 'Specify base point', keywords: ['Displacement', 'mOde'] };
    if (!isPoint(b)) return;
    for (;;) {
      const s = yield { type: 'point', message: 'Specify second point', keywords: ['Array', 'Exit', 'Undo'], base: b.point, allowNone: true };
      if (s.kind === 'none' || (s.kind === 'keyword' && s.value === 'Exit')) return;
      if (s.kind === 'keyword' && s.value === 'Undo') { for (let i = 0; i < hs.length; i++) ctx.doc.undo.popLastOp(); continue; }
      if (s.kind === 'keyword') { ctx.print(`${s.value} is not available yet.`); continue; }
      if (!isPoint(s)) return;
      copyAll(ctx, hs, translation(s.point.x - b.point.x, s.point.y - b.point.y));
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

const FILLET: CommandDefinition = {
  name: 'FILLET',
  *run(ctx) {
    for (;;) {
      ctx.print(`Current settings: Mode = TRIM, Radius = ${formatNumber(ctx.doc.sysvars.FILLETRAD)}`);
      const a = yield { type: 'entity', message: 'Select first object', keywords: ['Undo', 'Polyline', 'Radius', 'Trim', 'Multiple'] };
      if (a.kind === 'keyword' && a.value === 'Radius') {
        const r = yield* getDistance('Specify fillet radius', undefined, ctx.doc.sysvars.FILLETRAD);
        if (r === null) return;
        ctx.doc.setSysVar('FILLETRAD', r);
        continue;
      }
      if (a.kind !== 'entity') return;
      const b = yield { type: 'entity', message: 'Select second object or shift-select to apply corner' };
      if (b.kind !== 'entity') return;
      const l1 = ctx.doc.get(a.handle), l2 = ctx.doc.get(b.handle);
      if (l1?.type !== 'LINE' || l2?.type !== 'LINE' || l1.handle === l2.handle) { ctx.print('Fillet currently supports two different lines.'); return; }
      try {
        const res = filletLines(l1, a.point, l2, b.point, ctx.doc.sysvars.FILLETRAD);
        ctx.doc.batch(() => {
          ctx.doc.modifyEntity(l1.handle, () => res.line1);
          ctx.doc.modifyEntity(l2.handle, () => res.line2);
          if (res.arc) ctx.doc.addEntity(res.arc as EntityGeometry, res.arc);
        });
      } catch (e) {
        if (e instanceof FilletError) { ctx.print(e.message); return; }
        throw e;
      }
      return;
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
    const r = yield { type: 'keyword', message: 'Specify corner of window, enter a scale factor (nX or nXP)', keywords: ['All', 'Center', 'Dynamic', 'Extents', 'Previous', 'Scale', 'Window', 'Object'], defaultValue: 'real time', allowNone: true };
    ctx.host.view?.({ type: 'zoom', mode: r.kind === 'keyword' ? r.value : 'Realtime' });
  },
};
const PAN: CommandDefinition = { name: 'PAN', noUndo: true, transparent: true, *run(ctx) { ctx.host.view?.({ type: 'pan' }); } };
const REGEN: CommandDefinition = { name: 'REGEN', noUndo: true, *run(ctx) { ctx.host.view?.({ type: 'regen' }); ctx.print('Regenerating model.'); } };

export const BUILTIN_COMMANDS: CommandDefinition[] = [
  LINE, XLINE, RAY, CIRCLE, ARC, PLINE, RECTANG, POLYGON, POINT,
  ERASE, MOVE, COPY, ROTATE, SCALE, MIRROR, OFFSET, TRIM, EXTEND, FILLET,
  UNDO, U, REDO, toggle('ORTHO', 'ORTHOMODE'), toggle('SNAP', 'SNAPMODE'), toggle('GRID', 'GRIDMODE'),
  LAYER, DIST, ID, ZOOM, PAN, REGEN,
];
