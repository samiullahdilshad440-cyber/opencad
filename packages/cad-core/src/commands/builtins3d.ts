import { ellipsePoint } from '../entities/geometry';
import type { CadEntity, SolidEntity } from '../entities/types';
import { bulgeToPrim } from '../math/primitives';
import { polar as polarPt } from '../math/vec';
import { selectObjects } from './builtins';
import { mat4Multiply, mat4Translation, type Mat4 } from '../math/mat4';
import { circumcenter } from '../math/primitives';
import { isWorldUcs, ucsFromSysvars, ucsToWorld, worldToUcs, type Ucs } from '../math/ucs';
import { angleOf, dist, mid, type Vec2 } from '../math/vec';
import type { SolidShape } from '../solids/mesh';
import { formatNumber } from './coords';
import { loftMesh } from '../solids/sweep';
import { ttrCenter } from '../modify/tangent';
import type {
  CommandContext, CommandDefinition, Keyword, PromptRequest, PromptResult, StandardView, VisualStyleName,
} from './types';

/**
 * 3D starter library (BOX, WEDGE, CYLINDER, CONE, SPHERE, PYRAMID, TORUS) plus
 * the 3D view / visual-style / UCS commands. Prompts follow AutoCAD's wording.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const isPoint = (r: PromptResult): r is Extract<PromptResult, { kind: 'point' }> => r.kind === 'point';
const lastNum = (ctx: CommandContext, k: string) => (ctx.doc.sysvars[k] as number | undefined) ?? undefined;
const remember = (ctx: CommandContext, k: string, v: number) => { ctx.doc.sysvars[k] = v; };

/** Primitive placement: origin (WCS), base elevation, aligned with the current UCS X axis. */
const placement = (origin: Vec2, z: number, ucs: Ucs): Mat4 => {
  const c = Math.cos(ucs.angle), s = Math.sin(ucs.angle);
  const rot: Mat4 = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return mat4Multiply(mat4Translation(origin.x, origin.y, z), rot);
};

/** New solids sit on the current ELEVATION (base z), like AutoCAD's ELEVATION sysvar for new objects. */
export const elevation = (ctx: CommandContext) => { const z = ctx.doc.sysvars.ELEVATION; return typeof z === 'number' && Number.isFinite(z) ? z : 0; };
const addSolid = (ctx: CommandContext, shape: SolidShape, matrix: Mat4) =>
  ctx.doc.addEntity({ type: '3DSOLID', shape, matrix: mat4Multiply(mat4Translation(0, 0, elevation(ctx)), matrix) } as Omit<SolidEntity, keyof import('../entities/types').EntityBase>);

/** Closed profile of an entity in WCS (bulges/arcs tessellated), or null when it can't be extruded. */
export const profileOf = (e: CadEntity): Vec2[] | { circle: Vec2; r: number } | null => {
  if (e.type === 'CIRCLE') return { circle: e.center, r: e.radius };
  if (e.type === 'ELLIPSE') {
    if (Math.abs(Math.abs(e.endParam - e.startParam) - Math.PI * 2) > 1e-9 && Math.abs(e.endParam - e.startParam) > 1e-9) return null;
    return Array.from({ length: 64 }, (_, i) => ellipsePoint(e, (i * Math.PI * 2) / 64));
  }
  if (e.type !== 'LWPOLYLINE') return null;
  const vs = e.vertices;
  const first = vs[0], last = vs[vs.length - 1];
  const closed = e.closed || (!!first && !!last && vs.length > 2 && dist(first, last) < 1e-9);
  if (!closed || vs.length < 3) return null;
  const out: Vec2[] = [];
  for (let i = 0; i < vs.length; i++) {
    const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
    out.push({ x: a.x, y: a.y });
    if (Math.abs(a.bulge) < 1e-12) continue;
    // Arc segment a→b: sweep = 4·atan(bulge), positive = CCW.
    const pr = bulgeToPrim(a, b, a.bulge);
    if (pr.kind !== 'arc') continue;
    const sweep = 4 * Math.atan(a.bulge), a0 = Math.atan2(a.y - pr.c.y, a.x - pr.c.x);
    const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
    for (let k = 1; k < n; k++) out.push(polarPt(pr.c, a0 + (sweep * k) / n, pr.r));
  }
  return out;
};

const EXTRUDE: CommandDefinition = {
  name: 'EXTRUDE',
  *run(ctx) {
    ctx.print(`Current wire frame density:  ISOLINES=${(ctx.doc.sysvars.ISOLINES as number) ?? 4}, Closed profiles creation mode = Solid`);
    const hs = yield* selectObjects(ctx, 'Select objects to extrude');
    if (!hs.length) return;
    const profiles = hs.map((h) => [h, profileOf(ctx.doc.require(h))] as const).filter((x) => x[1] !== null);
    if (profiles.length < hs.length) ctx.print(`${hs.length - profiles.length} object(s) skipped: only closed polylines, rectangles, polygons, circles and ellipses can be extruded.`);
    if (!profiles.length) return;
    const h = yield* heightInput(ctx, ctx.doc.require(profiles[0]![0]).type === 'CIRCLE' ? (profiles[0]![1] as { circle: Vec2 }).circle : (profiles[0]![1] as Vec2[])[0]!);
    if (h === null) return;
    const ident: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (const [handle, p] of profiles) {
      const src = ctx.doc.require(handle);
      const props = { layer: src.layer, color: src.color, linetype: src.linetype, lineweight: src.lineweight, transparency: src.transparency };
      const shape: SolidShape = Array.isArray(p) ? { kind: 'PRISM', profile: p, height: h } : { kind: 'CYLINDER', radius: (p as { r: number }).r, height: h };
      const m = Array.isArray(p) ? ident : mat4Translation((p as { circle: Vec2 }).circle.x, (p as { circle: Vec2 }).circle.y, 0);
      ctx.doc.addEntity({ type: '3DSOLID', shape, matrix: mat4Multiply(mat4Translation(0, 0, elevation(ctx)), m) } as Omit<SolidEntity, keyof import('../entities/types').EntityBase>, props);
      // DELOBJ: 0 keeps the profile; AutoCAD's default (3) deletes it.
      if (((ctx.doc.sysvars.DELOBJ as number | undefined) ?? 3) !== 0) ctx.doc.deleteEntity(handle);
    }
    ctx.print(`${profiles.length} solid(s) created.`);
  },
};

const positive = (v: number, what = 'Value') => { if (!(Math.abs(v) > 1e-12)) throw new Error(`${what} must be nonzero.`); return v; };

/** Distance prompt; a picked point measures from `base`; 2Point asks for two points. */
function* distanceInput(message: string, base: Vec2 | undefined, def: number | undefined, keywords: (string | Keyword)[] = []): Gen<number | string | null> {
  const r = yield {
    type: 'distance', message, keywords, ...(base && { base }),
    ...(def !== undefined && Number.isFinite(def) && { defaultValue: def }),
  };
  if (r.kind === 'number') return r.value;
  if (r.kind === 'keyword') return r.value;
  if (r.kind === 'point') {
    if (base) return dist(base, r.point);
    const r2 = yield { type: 'point', message: 'Specify second point', base: r.point };
    return isPoint(r2) ? dist(r.point, r2.point) : null;
  }
  return null;
}

function* twoPoint(): Gen<number | null> {
  const a = yield { type: 'point', message: 'Specify first point' };
  if (!isPoint(a)) return null;
  const b = yield { type: 'point', message: 'Specify second point', base: a.point };
  return isPoint(b) ? dist(a.point, b.point) : null;
}

/** "Specify height or [2Point...]" — returns the height or null (cancel). */
/** Set by heightInput when the height came from "Axis endpoint": the axis lies along this (horizontal) direction. */
let axisDir: Vec2 | null = null;

/**
 * Placement for a primitive whose axis runs from `base` towards `dir` in the
 * XY plane (CYLINDER/CONE/PYRAMID "Axis endpoint" picked in plan): local Z
 * becomes the axis, local Y stays world Z.
 */
const axisPlacement = (base: Vec2, dir: Vec2): Mat4 => {
  const l = Math.hypot(dir.x, dir.y), dx = dir.x / l, dy = dir.y / l;
  return [-dy, dx, 0, 0, 0, 0, 1, 0, dx, dy, 0, 0, base.x, base.y, 0, 1];
};

function* heightInput(ctx: CommandContext, base: Vec2, extra: string[] = [], onKeyword?: (k: string) => Gen<boolean>): Gen<number | null> {
  axisDir = null;
  for (;;) {
    const h = yield* distanceInput('Specify height', base, lastNum(ctx, '_HEIGHT'), ['2Point', ...extra]);
    if (h === null) return null;
    if (typeof h === 'number') { remember(ctx, '_HEIGHT', positive(h, 'Height')); return h; }
    if (h === '2Point') {
      const d = yield* twoPoint();
      if (d === null) return null;
      remember(ctx, '_HEIGHT', positive(d, 'Height'));
      return d;
    }
    if (h === 'Axis endpoint') {
      // Picked in plan, the axis endpoint lies in the XY plane: the solid lies on its side.
      const p = yield { type: 'point', message: 'Specify axis endpoint', base };
      if (!isPoint(p)) return null;
      const d = dist(base, p.point);
      if (!(d > 1e-12)) { ctx.print('Axis endpoint must differ from the base center.'); continue; }
      axisDir = { x: p.point.x - base.x, y: p.point.y - base.y };
      remember(ctx, '_HEIGHT', d);
      return d;
    }
    if (onKeyword && (yield* onKeyword(h))) continue;
    return null;
  }
}

/** Circle-like base: center point (or 3P / 2P) and radius. */
interface CircularBase { center: Vec2; radius: number; /** Elliptical base: major-axis direction (UCS-free, world) and minor/major ratio. */ ellipse?: { angle: number; ratio: number } }

function* circularBase(ctx: CommandContext, centerMsg: string, radiusMsg: string, keywords: string[]): Gen<CircularBase | null> {
  const r0 = yield { type: 'point', message: centerMsg, keywords };
  if (r0.kind === 'keyword') {
    if (r0.value === '3P' || r0.value === '2P') {
      const n = r0.value === '3P' ? 3 : 2;
      const pts: Vec2[] = [];
      for (const m of ['Specify first point', 'Specify second point', 'Specify third point'].slice(0, n)) {
        const r = yield { type: 'point', message: m, ...(pts.length && { base: pts.at(-1)! }) };
        if (!isPoint(r)) return null;
        pts.push(r.point);
      }
      if (n === 2) return { center: mid(pts[0]!, pts[1]!), radius: dist(pts[0]!, pts[1]!) / 2 };
      const c = circumcenter(pts[0]!, pts[1]!, pts[2]!);
      if (!c) throw new Error('Points are collinear.');
      return { center: c, radius: dist(c, pts[0]!) };
    }
    if (r0.value === 'Ttr') {
      const a = yield { type: 'entity', message: 'Specify point on object for first tangent' };
      if (a.kind !== 'entity') return null;
      const b = yield { type: 'entity', message: 'Specify point on object for second tangent' };
      if (b.kind !== 'entity') return null;
      const rr = yield* distanceInput('Specify radius of circle', undefined, lastNum(ctx, '_RADIUS'));
      if (typeof rr !== 'number' || !(rr > 0)) return null;
      const c = ttrCenter(ctx.doc.require(a.handle), a.point, ctx.doc.require(b.handle), b.point, rr);
      if (!c) { ctx.print('Circle does not exist.'); return null; }
      remember(ctx, '_RADIUS', rr);
      return { center: c, radius: rr };
    }
    // Elliptical: [Center] or two endpoints of the first axis, then the other axis distance.
    let center: Vec2, half1: number, angle: number;
    const e1 = yield { type: 'point', message: 'Specify endpoint of first axis', keywords: ['Center'] };
    if (e1.kind === 'keyword') {
      const c = yield { type: 'point', message: 'Specify center point' };
      if (!isPoint(c)) return null;
      const a = yield { type: 'point', message: 'Specify distance to first axis', base: c.point };
      if (!isPoint(a)) return null;
      center = c.point; half1 = dist(c.point, a.point); angle = angleOf(c.point, a.point);
    } else {
      if (!isPoint(e1)) return null;
      const e2 = yield { type: 'point', message: 'Specify other endpoint of first axis', base: e1.point };
      if (!isPoint(e2)) return null;
      center = mid(e1.point, e2.point); half1 = dist(e1.point, e2.point) / 2; angle = angleOf(e1.point, e2.point);
    }
    const o = yield* distanceInput('Specify endpoint of second axis', center, undefined);
    if (typeof o !== 'number' || !(half1 > 0) || !(o > 0)) return null;
    // Keep the longer axis as the "radius" so the ratio stays <= 1.
    return half1 >= o ? { center, radius: half1, ellipse: { angle, ratio: o / half1 } } : { center, radius: o, ellipse: { angle: angle + Math.PI / 2, ratio: half1 / o } };
  }
  if (!isPoint(r0)) return null;
  const center = r0.point;
  const r = yield* distanceInput(radiusMsg, center, lastNum(ctx, '_RADIUS'), ['Diameter']);
  if (r === null) return null;
  let radius: number;
  if (r === 'Diameter') {
    const d = yield* distanceInput('Specify diameter', center, (lastNum(ctx, '_RADIUS') ?? 0) * 2 || undefined);
    if (typeof d !== 'number') return null;
    radius = d / 2;
  } else if (typeof r === 'number') radius = r;
  else return null;
  if (!(radius > 0)) throw new Error('Value must be positive and nonzero.');
  remember(ctx, '_RADIUS', radius);
  return { center, radius };
}

/** BOX and WEDGE share their prompts. */
const boxLike = (name: 'BOX' | 'WEDGE'): CommandDefinition => ({
  name,
  *run(ctx) {
    const ucs = ucsFromSysvars(ctx.doc.sysvars);
    const r1 = yield { type: 'point', message: 'Specify first corner', keywords: ['Center'] };
    let centered = false, p1: Vec2;
    if (r1.kind === 'keyword') {
      const c = yield { type: 'point', message: 'Specify center' };
      if (!isPoint(c)) return;
      centered = true; p1 = c.point;
    } else if (isPoint(r1)) p1 = r1.point;
    else return;

    const r2 = yield { type: 'point', message: centered ? 'Specify corner' : 'Specify other corner', keywords: ['Cube', 'Length'], base: p1 };
    const q1 = worldToUcs(ucs, p1);
    let l: number, w: number, h: number, minQ: Vec2;
    if (r2.kind === 'keyword') {
      const len = yield* distanceInput('Specify length', p1, lastNum(ctx, '_LENGTH'));
      if (typeof len !== 'number') return;
      remember(ctx, '_LENGTH', positive(len, 'Length'));
      if (r2.value === 'Cube') { l = w = h = Math.abs(len); }
      else {
        const wid = yield* distanceInput('Specify width', p1, lastNum(ctx, '_WIDTH'));
        if (typeof wid !== 'number') return;
        remember(ctx, '_WIDTH', positive(wid, 'Width'));
        l = Math.abs(len); w = Math.abs(wid);
        const hh = yield* heightInput(ctx, p1);
        if (hh === null) return;
        h = hh;
      }
      minQ = centered ? { x: q1.x - l / 2, y: q1.y - w / 2 } : q1;
    } else if (isPoint(r2)) {
      const q2 = worldToUcs(ucs, r2.point);
      const dx = Math.abs(q2.x - q1.x), dy = Math.abs(q2.y - q1.y);
      l = centered ? dx * 2 : dx; w = centered ? dy * 2 : dy;
      positive(l, 'Length'); positive(w, 'Width');
      minQ = centered ? { x: q1.x - dx, y: q1.y - dy } : { x: Math.min(q1.x, q2.x), y: Math.min(q1.y, q2.y) };
      const hh = yield* heightInput(ctx, r2.point);
      if (hh === null) return;
      h = hh;
    } else return;
    const z = centered ? -h / 2 : 0;
    addSolid(ctx, { kind: name, length: l, width: w, height: h }, placement(ucsToWorld(ucs, minQ), z, ucs));
  },
});

/** CYLINDER/CONE: circular bases use the exact primitive, elliptical ones a lofted mesh; "Axis endpoint" lays it on its side. */
const addRound = (ctx: CommandContext, b: CircularBase, topScale: number, h: number, ucs: Ucs, shape: SolidShape) => {
  let sh: SolidShape = shape, base = placement(b.center, 0, ucs);
  if (b.ellipse) {
    const { angle, ratio } = b.ellipse;
    // Ellipse in the base's local frame (the placement already turns by the UCS angle).
    const a = angle - (axisDir ? 0 : ucs.angle), c = Math.cos(a), s = Math.sin(a);
    const ring = (k: number) => Array.from({ length: 64 }, (_, i) => {
      const t = (i * Math.PI * 2) / 64, x = b.radius * k * Math.cos(t), y = b.radius * ratio * k * Math.sin(t);
      return { x: x * c - y * s, y: x * s + y * c };
    });
    const m = loftMesh([{ pts: ring(1), z: 0 }, { pts: ring(Math.max(topScale, 1e-4)), z: h }]);
    if (!m) throw new Error('Could not build the elliptical solid.');
    sh = { kind: 'MESH', ...m };
  }
  if (axisDir) base = axisPlacement(b.center, axisDir);
  addSolid(ctx, sh, base);
};

const CYLINDER: CommandDefinition = {
  name: 'CYLINDER',
  *run(ctx) {
    const ucs = ucsFromSysvars(ctx.doc.sysvars);
    const b = yield* circularBase(ctx, 'Specify center point of base', 'Specify base radius', ['3P', '2P', 'Ttr', 'Elliptical']);
    if (!b) return;
    const h = yield* heightInput(ctx, b.center, ['Axis endpoint']);
    if (h === null) return;
    addRound(ctx, b, 1, h, ucs, { kind: 'CYLINDER', radius: b.radius, height: h });
  },
};

const CONE: CommandDefinition = {
  name: 'CONE',
  *run(ctx) {
    const ucs = ucsFromSysvars(ctx.doc.sysvars);
    const b = yield* circularBase(ctx, 'Specify center point of base', 'Specify base radius', ['3P', '2P', 'Ttr', 'Elliptical']);
    if (!b) return;
    let top = 0;
    const h = yield* heightInput(ctx, b.center, ['Axis endpoint', 'Top radius'], function* (k) {
      if (k !== 'Top radius') return false;
      const t = yield* distanceInput('Specify top radius', b.center, top);
      if (typeof t !== 'number' || t < 0) return false;
      top = t;
      return true;
    });
    if (h === null) return;
    addRound(ctx, b, top / b.radius, h, ucs, { kind: 'CONE', radius: b.radius, topRadius: top, height: h });
  },
};

const SPHERE: CommandDefinition = {
  name: 'SPHERE',
  *run(ctx) {
    const ucs = ucsFromSysvars(ctx.doc.sysvars);
    const b = yield* circularBase(ctx, 'Specify center point', 'Specify radius', ['3P', '2P', 'Ttr']);
    if (!b) return;
    addSolid(ctx, { kind: 'SPHERE', radius: b.radius }, placement(b.center, 0, ucs));
  },
};

const TORUS: CommandDefinition = {
  name: 'TORUS',
  *run(ctx) {
    const ucs = ucsFromSysvars(ctx.doc.sysvars);
    const b = yield* circularBase(ctx, 'Specify center point', 'Specify radius', ['3P', '2P', 'Ttr']);
    if (!b) return;
    const ring = ucsToWorld(ucs, { ...worldToUcs(ucs, b.center), x: worldToUcs(ucs, b.center).x + b.radius });
    let tube = yield* distanceInput('Specify tube radius', ring, lastNum(ctx, '_TUBE'), ['2Point', 'Diameter']);
    if (tube === '2Point') tube = yield* twoPoint();
    else if (tube === 'Diameter') {
      const d = yield* distanceInput('Specify diameter', ring, undefined);
      tube = typeof d === 'number' ? d / 2 : null;
    }
    if (typeof tube !== 'number') return;
    if (!(tube > 0)) throw new Error('Value must be positive and nonzero.');
    remember(ctx, '_TUBE', tube);
    addSolid(ctx, { kind: 'TORUS', radius: b.radius, tubeRadius: tube }, placement(b.center, 0, ucs));
  },
};

const PYRAMID: CommandDefinition = {
  name: 'PYRAMID',
  *run(ctx) {
    const ucs = ucsFromSysvars(ctx.doc.sysvars);
    let sides = (ctx.doc.sysvars._SIDES as number | undefined) ?? 4;
    let inscribed = false;
    let center: Vec2 | null = null;
    let edge: { a: Vec2; b: Vec2 } | null = null;
    while (!center) {
      ctx.print(`${sides} sides ${inscribed ? 'Inscribed' : 'Circumscribed'}`);
      const r = yield { type: 'point', message: 'Specify center point of base', keywords: ['Edge', 'Sides'] };
      if (r.kind === 'keyword' && r.value === 'Sides') {
        const n = yield { type: 'integer', message: 'Enter number of sides', defaultValue: sides };
        if (n.kind !== 'number') return;
        if (n.value < 3 || n.value > 32) { ctx.print('Requires an integer between 3 and 32.'); continue; }
        sides = Math.round(n.value); ctx.doc.sysvars._SIDES = sides;
      } else if (r.kind === 'keyword') {
        // Edge: the base is the regular polygon to the left of the picked edge.
        const a = yield { type: 'point', message: 'Specify first endpoint of edge' };
        if (!isPoint(a)) return;
        const b = yield { type: 'point', message: 'Specify second endpoint of edge', base: a.point };
        if (!isPoint(b)) return;
        const L = dist(a.point, b.point);
        if (!(L > 1e-12)) throw new Error('Edge endpoints must differ.');
        const apo = L / (2 * Math.tan(Math.PI / sides)), m = mid(a.point, b.point), u = { x: (b.point.x - a.point.x) / L, y: (b.point.y - a.point.y) / L };
        center = { x: m.x - u.y * apo, y: m.y + u.x * apo };
        edge = { a: a.point, b: b.point };
      } else if (isPoint(r)) center = r.point;
      else return;
    }
    let radius = 0, angle = 0;
    if (edge) { inscribed = true; radius = dist(center, edge.a); angle = angleOf(center, edge.a) - ucs.angle; }
    else for (;;) {
      const r: PromptResult = yield {
        type: 'distance', message: 'Specify base radius', base: center, keywords: [inscribed ? 'Circumscribed' : 'Inscribed'],
        ...(lastNum(ctx, '_RADIUS') !== undefined && { defaultValue: lastNum(ctx, '_RADIUS')! }),
      };
      if (r.kind === 'keyword') { inscribed = r.value === 'Inscribed'; continue; }
      if (r.kind === 'number') radius = r.value;
      else if (isPoint(r)) { radius = dist(center, r.point); angle = angleOf(center, r.point) - ucs.angle; }
      else return;
      break;
    }
    if (!(radius > 0)) throw new Error('Value must be positive and nonzero.');
    remember(ctx, '_RADIUS', radius);
    // Circumscribed: the radius is the apothem (picked point = edge midpoint).
    const vertexR = inscribed ? radius : radius / Math.cos(Math.PI / sides);
    const rotation = inscribed ? angle : angle + Math.PI / sides;
    let top = 0;
    const h = yield* heightInput(ctx, center, ['Axis endpoint', 'Top radius'], function* (k) {
      if (k !== 'Top radius') return false;
      const t = yield* distanceInput('Specify top radius', center!, top);
      if (typeof t !== 'number' || t < 0) return false;
      top = t;
      return true;
    });
    if (h === null) return;
    const topVertexR = inscribed ? top : top / Math.cos(Math.PI / sides);
    addSolid(ctx, { kind: 'PYRAMID', sides, radius: vertexR, topRadius: topVertexR, height: h, rotation }, axisDir ? axisPlacement(center, axisDir) : placement(center, 0, ucs));
  },
};

// ─── View / visual style / UCS ───────────────────────────────────────────────

const VS_KEYWORDS: Keyword[] = [
  { display: '2dwireframe', value: '2dwireframe' }, { display: 'Wireframe', value: 'wireframe' }, { display: 'Hidden', value: 'hidden' },
  { display: 'Realistic', value: 'realistic' }, { display: 'Conceptual', value: 'conceptual' }, { display: 'Shaded', value: 'shaded' },
  { display: 'shaded with Edges', value: 'shadedEdges' }, { display: 'X-ray', value: 'xray' },
];

const VSCURRENT: CommandDefinition = {
  name: 'VSCURRENT', noUndo: true,
  *run(ctx) {
    const cur = ctx.host.viewState?.().visualStyle ?? '2dwireframe';
    const def = VS_KEYWORDS.find((k) => k.value === cur)?.display ?? '2dwireframe';
    const r = yield { type: 'keyword', message: 'Enter an option', keywords: VS_KEYWORDS, defaultValue: def };
    if (r.kind !== 'keyword') return;
    ctx.host.view?.({ type: 'visualStyle', style: r.value as VisualStyleName });
  },
};

const VIEW_KEYWORDS: Keyword[] = [
  { display: 'Top', value: 'top' }, { display: 'Bottom', value: 'bottom' }, { display: 'Front', value: 'front' },
  { display: 'BAck', value: 'back' }, { display: 'Left', value: 'left' }, { display: 'Right', value: 'right' },
  { display: 'SWiso', value: 'swiso' }, { display: 'SEiso', value: 'seiso' }, { display: 'NEiso', value: 'neiso' },
  { display: 'NWiso', value: 'nwiso' },
];

const viewCommand = (name: string): CommandDefinition => ({
  name, noUndo: true,
  *run(ctx) {
    let r: PromptResult = yield { type: 'keyword', message: 'Enter an option', keywords: [{ display: 'Orthographic', value: 'ortho' }, ...VIEW_KEYWORDS] };
    if (r.kind === 'keyword' && r.value === 'ortho') {
      r = yield { type: 'keyword', message: 'Enter an option', keywords: VIEW_KEYWORDS.slice(0, 6), defaultValue: 'Top' };
    }
    if (r.kind !== 'keyword') return;
    ctx.host.view?.({ type: 'view', name: r.value as StandardView });
    ctx.print('Regenerating model.');
  },
});

const orbit = (name: string, free: boolean): CommandDefinition => ({
  name, noUndo: true, transparent: true,
  *run(ctx) {
    ctx.host.view?.({ type: 'orbit', free });
    ctx.print('Press ESC or ENTER to exit, or right-click to display shortcut menu.');
  },
});

const PLAN: CommandDefinition = {
  name: 'PLAN', noUndo: true,
  *run(ctx) {
    const r = yield { type: 'keyword', message: 'Enter an option', keywords: ['Current ucs', 'Ucs', 'World'], defaultValue: 'Current ucs', allowNone: true };
    if (r.kind === 'keyword' || r.kind === 'none') { ctx.host.view?.({ type: 'plan' }); ctx.print('Regenerating model.'); }
  },
};

const PERSPECTIVE: CommandDefinition = {
  name: 'PERSPECTIVE', noUndo: true, transparent: true,
  *run(ctx) {
    const cur = ctx.host.viewState?.().perspective ? 1 : 0;
    const r = yield { type: 'integer', message: 'Enter new value for PERSPECTIVE', defaultValue: cur };
    if (r.kind !== 'number') return;
    if (r.value !== 0 && r.value !== 1) { ctx.print('Requires an integer between 0 and 1.'); return; }
    ctx.host.view?.({ type: 'perspective', on: r.value === 1 });
  },
};

const LTSCALE: CommandDefinition = {
  name: 'LTSCALE',
  *run(ctx) {
    const cur = (ctx.doc.sysvars.LTSCALE as number) ?? 1;
    const r = yield { type: 'distance', message: 'Enter new linetype scale factor', defaultValue: cur };
    if (r.kind !== 'number') return;
    if (!(r.value > 0)) throw new Error('Value must be positive and nonzero.');
    ctx.doc.setSysVar('LTSCALE', r.value);
    ctx.print('Regenerating model.');
  },
};

const ISOLINES: CommandDefinition = {
  name: 'ISOLINES',
  *run(ctx) {
    const r = yield { type: 'integer', message: 'Enter new value for ISOLINES', defaultValue: (ctx.doc.sysvars.ISOLINES as number) ?? 4 };
    if (r.kind !== 'number') return;
    if (r.value < 0 || r.value > 2047) { ctx.print('Requires an integer between 0 and 2047.'); return; }
    ctx.doc.setSysVar('ISOLINES', Math.round(r.value));
  },
};

/** UCS history for "Previous" (per document, not saved — like AutoCAD's session stack). */
const ucsHistory = new WeakMap<object, Ucs[]>();

const setUcs = (ctx: CommandContext, u: Ucs) => {
  const stack = ucsHistory.get(ctx.doc) ?? [];
  stack.push(ucsFromSysvars(ctx.doc.sysvars));
  if (stack.length > 10) stack.shift();
  ucsHistory.set(ctx.doc, stack);
  ctx.doc.batch(() => {
    ctx.doc.setSysVar('UCSORG', { ...u.origin });
    ctx.doc.setSysVar('UCSANG', u.angle);
  });
};

/** Named UCSs live in the drawing (sysvar _UCSNAMED). */
const namedUcs = (ctx: CommandContext): Record<string, Ucs> => {
  const v = ctx.doc.sysvars._UCSNAMED;
  return v && typeof v === 'object' ? (v as Record<string, Ucs>) : {};
};

/** UCS OBject: origin and X direction from the picked object, like AutoCAD's rules for 2D objects. */
const ucsFromObject = (e: CadEntity, pick: Vec2): Ucs => {
  switch (e.type) {
    case 'LINE': {
      const near = dist(pick, e.start) <= dist(pick, e.end);
      return { origin: near ? e.start : e.end, angle: near ? angleOf(e.start, e.end) : angleOf(e.end, e.start) };
    }
    case 'CIRCLE': case 'ARC': return { origin: e.center, angle: angleOf(e.center, pick) };
    case 'TEXT': return { origin: e.position, angle: e.rotation };
    case 'LWPOLYLINE': {
      const v = e.vertices;
      let best = 0, bd = Infinity;
      for (let i = 0; i < (e.closed ? v.length : v.length - 1); i++) {
        const a = v[i]!, b = v[(i + 1) % v.length]!, d = dist(pick, mid(a, b));
        if (d < bd) { bd = d; best = i; }
      }
      const a = v[best]!, b = v[(best + 1) % v.length]!;
      return { origin: { x: a.x, y: a.y }, angle: angleOf(a, b) };
    }
    case 'INSERT': return { origin: e.position, angle: Math.atan2(e.xAxis.y, e.xAxis.x) };
    case 'ELLIPSE': return { origin: e.center, angle: Math.atan2(e.majorAxis.y, e.majorAxis.x) };
    default: return { origin: pick, angle: 0 };
  }
};

const UCS: CommandDefinition = {
  name: 'UCS',
  *run(ctx) {
    const cur = ucsFromSysvars(ctx.doc.sysvars);
    ctx.print(`Current ucs name:  ${isWorldUcs(cur) ? '*WORLD*' : '*NO NAME*'}`);
    const r = yield {
      type: 'point', message: 'Specify origin of UCS',
      keywords: ['Face', 'NAmed', 'OBject', 'Previous', 'View', 'World', 'X', 'Y', 'Z', 'ZAxis'], defaultValue: 'World',
    };
    if (isPoint(r)) {
      // 3-point UCS (in plan): origin, then optionally a point on the positive X axis.
      const origin = r.point;
      const rx = yield { type: 'point', message: 'Specify point on X-axis or <Accept>', base: origin, allowNone: true };
      let angle = cur.angle;
      if (isPoint(rx) && dist(origin, rx.point) > 1e-12) {
        angle = angleOf(origin, rx.point);
        const rxy = yield { type: 'point', message: 'Specify point on the XY plane or <Accept>', base: origin, allowNone: true };
        if (rxy.kind !== 'point' && rxy.kind !== 'none') return;
      } else if (rx.kind !== 'none') return;
      setUcs(ctx, { origin, angle });
      return;
    }
    if (r.kind !== 'keyword') return;
    switch (r.value) {
      case 'World': setUcs(ctx, { origin: { x: 0, y: 0 }, angle: 0 }); return;
      case 'Previous': {
        const prev = ucsHistory.get(ctx.doc)?.pop();
        if (!prev) { ctx.print('No previous UCS.'); return; }
        ctx.doc.batch(() => { ctx.doc.setSysVar('UCSORG', { ...prev.origin }); ctx.doc.setSysVar('UCSANG', prev.angle); });
        return;
      }
      case 'Z': {
        const a = yield { type: 'angle', message: 'Specify rotation angle about Z axis', defaultValue: 90 };
        if (a.kind !== 'number') return;
        setUcs(ctx, { origin: cur.origin, angle: cur.angle + a.value });
        ctx.print(`UCS X axis now at ${formatNumber((((cur.angle + a.value) * 180) / Math.PI) % 360, 4)}°.`);
        return;
      }
      case 'OBject': {
        const o = yield { type: 'entity', message: 'Select object to align UCS' };
        if (o.kind !== 'entity') return;
        const e = ctx.doc.require(o.handle);
        setUcs(ctx, ucsFromObject(e, o.point));
        return;
      }
      case 'View':
        // Plan views have no twist: the UCS keeps its origin and lines up with the screen.
        setUcs(ctx, { origin: cur.origin, angle: 0 });
        return;
      case 'NAmed': {
        const named = namedUcs(ctx);
        const k = yield { type: 'keyword', message: 'Enter an option', keywords: ['Restore', 'Save', 'Delete', '?'], defaultValue: 'Restore' };
        if (k.kind !== 'keyword') return;
        if (k.value === '?') {
          const names = Object.keys(named);
          ctx.print(names.length ? names.map((n) => `  ${n}: origin ${formatNumber(named[n]!.origin.x)},${formatNumber(named[n]!.origin.y)}, angle ${formatNumber((named[n]!.angle * 180) / Math.PI)}`).join('\n') : 'No named UCSs.');
          return;
        }
        const nm = yield { type: 'string', message: k.value === 'Save' ? 'Enter name to save current UCS' : `Enter name of UCS to ${k.value.toLowerCase()}` };
        if (nm.kind !== 'string' || !nm.value.trim()) return;
        const key = nm.value.trim().toUpperCase();
        if (k.value === 'Save') { ctx.doc.setSysVar('_UCSNAMED', { ...named, [key]: { origin: { ...cur.origin }, angle: cur.angle } }); return; }
        const u = named[key];
        if (!u) { ctx.print(`Cannot find UCS "${nm.value.trim()}".`); return; }
        if (k.value === 'Delete') { const { [key]: _, ...rest } = named; ctx.doc.setSysVar('_UCSNAMED', rest); ctx.print(`UCS "${key}" deleted.`); return; }
        setUcs(ctx, u);
        return;
      }
      default:
        // X / Y / ZAxis / Face tilt the drawing plane out of XY. OpenCAD's UCS always lies in the XY plane.
        ctx.print(`The ${r.value} option tilts the drawing plane out of XY, but OpenCAD's UCS always stays in the XY plane. Use Z, 3 points or OBject to rotate it within XY.`);
    }
  },
};

export const SOLID_COMMANDS: CommandDefinition[] = [
  boxLike('BOX'), boxLike('WEDGE'), CYLINDER, CONE, SPHERE, PYRAMID, TORUS,
  VSCURRENT, viewCommand('-VIEW'), viewCommand('VIEW'), orbit('3DORBIT', false), orbit('3DFORBIT', true), PLAN,
  PERSPECTIVE, LTSCALE, ISOLINES, UCS, EXTRUDE,
];
