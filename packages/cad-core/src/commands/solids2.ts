import { solidWorldMesh } from '../entities/geometry';
import { loopPoints } from '../entities/hatch';
import type { CadEntity, EntityBase, Handle, SolidEntity } from '../entities/types';
import { mat4Translation } from '../math/mat4';
import { dist, type Vec2, type Vec3 } from '../math/vec';
import { findBoundary } from '../modify/boundary';
import { entityPath, segLength, segPointAt, segTangentAt, type Seg } from '../modify/path';
import { meshBoolean, type BooleanOp } from '../solids/csg';
import { solidMesh, type SolidMesh, type SolidShape } from '../solids/mesh';
import { loftMesh, revolveMesh, sweepMesh } from '../solids/sweep';
import { isPoint, selectObjects } from './builtins';
import { elevation, profileOf } from './builtins3d';
import { styleOf } from './modify2';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * REVOLVE, LOFT, SWEEP, PRESSPULL and the solid booleans UNION, SUBTRACT,
 * INTERSECT. Results are free-form MESH solids placed at a reference point.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const DEG = Math.PI / 180;
const isolines = (ctx: CommandContext) => (ctx.doc.sysvars.ISOLINES as number) ?? 4;

/** Closed profile points (circles sampled) or null. */
const profilePoints = (e: CadEntity): Vec2[] | null => {
  const p = profileOf(e);
  if (!p) return null;
  if (Array.isArray(p)) return p;
  return Array.from({ length: 64 }, (_, i) => ({ x: p.circle.x + p.r * Math.cos((i * 2 * Math.PI) / 64), y: p.circle.y + p.r * Math.sin((i * 2 * Math.PI) / 64) }));
};

/** Add a mesh solid (world coordinates) placed at `origin`. */
const addMeshSolid = (ctx: CommandContext, world: SolidMesh, origin: Vec3, src?: CadEntity) => {
  const shape = meshShapeFrom(world, origin);
  return ctx.doc.addEntity({ type: '3DSOLID', shape, matrix: mat4Translation(origin.x, origin.y, origin.z) } as Omit<SolidEntity, keyof EntityBase>, src ? styleOf(src) : {});
};

/** Keep ring-solid normals/edges (smooth shading) and shift to the origin. */
const meshShapeFrom = (m: SolidMesh, o: Vec3): Extract<SolidShape, { kind: 'MESH' }> => {
  const shift = (a: number[]) => a.map((v, i) => v - (i % 3 === 0 ? o.x : i % 3 === 1 ? o.y : o.z));
  return { kind: 'MESH', positions: shift(m.positions), normals: [...m.normals], indices: [...m.indices], edges: m.edges.map(shift) };
};

const deleteSources = (ctx: CommandContext, hs: Handle[]) => {
  if (((ctx.doc.sysvars.DELOBJ as number | undefined) ?? 3) !== 0) for (const h of hs) if (ctx.doc.get(h)) ctx.doc.deleteEntity(h);
};

function* selectProfiles(ctx: CommandContext, message: string): Gen<{ h: Handle; pts: Vec2[] }[]> {
  ctx.print(`Current wire frame density:  ISOLINES=${isolines(ctx)}, Closed profiles creation mode = Solid`);
  const hs = yield* selectObjects(ctx, message);
  const out: { h: Handle; pts: Vec2[] }[] = [];
  for (const h of hs) { const pts = profilePoints(ctx.doc.require(h)); if (pts) out.push({ h, pts }); }
  if (out.length < hs.length) ctx.print(`${hs.length - out.length} object(s) skipped: use closed polylines, rectangles, polygons, circles, ellipses or regions.`);
  return out;
}

const REVOLVE: CommandDefinition = {
  name: 'REVOLVE',
  *run(ctx) {
    const profiles = yield* selectProfiles(ctx, 'Select objects to revolve');
    if (!profiles.length) return;
    let a: Vec2 | null = null, u: Vec2 | null = null;
    const r = yield { type: 'point', message: 'Specify axis start point or define axis by [Object/X/Y/Z]', keywords: ['Object', 'X', 'Y', 'Z'], defaultValue: 'Object' };
    if (r.kind === 'keyword' || r.kind === 'none' || r.kind === 'string') {
      const k = r.kind === 'keyword' ? r.value : 'Object';
      if (k === 'X') { a = { x: 0, y: 0 }; u = { x: 1, y: 0 }; }
      else if (k === 'Y') { a = { x: 0, y: 0 }; u = { x: 0, y: 1 }; }
      else if (k === 'Z') { ctx.print('Revolving about the Z axis needs a profile standing in a vertical plane; draw the profile in the XY plane and use X, Y or two points instead.'); return; }
      else {
        const o = yield { type: 'entity', message: 'Select an object (line or polyline segment) for the axis' };
        if (o.kind !== 'entity') return;
        const p = entityPath(ctx.doc.require(o.handle));
        const s = p?.segs[0];
        if (!s || s.kind !== 'line') { ctx.print('The axis must be a line.'); return; }
        a = s.a; const L = dist(s.a, s.b); u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
      }
    } else if (isPoint(r)) {
      const r2 = yield { type: 'point', message: 'Specify axis endpoint', base: r.point };
      if (!isPoint(r2)) return;
      const L = dist(r.point, r2.point);
      if (L < 1e-12) { ctx.print('The axis endpoints must be different.'); return; }
      a = r.point; u = { x: (r2.point.x - r.point.x) / L, y: (r2.point.y - r.point.y) / L };
    } else return;
    let start = 0, sign = 1;
    let angle = 2 * Math.PI;
    for (;;) {
      const g = yield { type: 'angle', message: 'Specify angle of revolution or [STart angle/Reverse]', keywords: ['STart angle', 'Reverse'], defaultValue: 360 };
      if (g.kind === 'keyword') {
        if (g.value === 'Reverse') { sign = -sign; ctx.print('Direction reversed.'); continue; }
        const s = yield { type: 'angle', message: 'Specify start angle', defaultValue: 0 };
        if (s.kind === 'number') start = s.value;
        continue;
      }
      if (g.kind === 'number') angle = g.value === 0 ? 2 * Math.PI : g.value;
      else if (g.kind !== 'none' && g.kind !== 'string') return;
      break;
    }
    if (Math.abs(angle) > 2 * Math.PI) angle = Math.sign(angle) * 2 * Math.PI;
    const z0 = elevation(ctx);
    let made = 0;
    for (const { h, pts } of profiles) {
      // A start angle rotates the profile about the axis before sweeping: fold it into the angle range.
      const m = revolveMesh(pts, a, u, sign * angle, z0, 48, isolines(ctx));
      if (!m) { ctx.print('The profile crosses the axis of revolution; it was skipped.'); continue; }
      const finalMesh = start ? rotateAbout(m, a, u, z0, sign * start) : m;
      addMeshSolid(ctx, finalMesh, { x: a.x, y: a.y, z: z0 }, ctx.doc.require(h));
      made++;
    }
    deleteSources(ctx, profiles.slice(0, made).map((p) => p.h));
    ctx.print(`${made} solid(s) created.`);
  },
};

/** Rotate a mesh about an axis in the XY plane (through a, direction u, at height z0). */
const rotateAbout = (m: SolidMesh, a: Vec2, u: Vec2, z0: number, th: number): SolidMesh => {
  const c = Math.cos(th), s = Math.sin(th);
  const nrm = { x: -u.y, y: u.x };
  const rot = (x: number, y: number, z: number, pt: boolean): [number, number, number] => {
    const px = pt ? x - a.x : x, py = pt ? y - a.y : y, pz = pt ? z - z0 : z;
    const along = px * u.x + py * u.y, rad = px * nrm.x + py * nrm.y;
    const r2 = rad * c - pz * s, z2 = rad * s + pz * c;
    return [(pt ? a.x : 0) + u.x * along + nrm.x * r2, (pt ? a.y : 0) + u.y * along + nrm.y * r2, (pt ? z0 : 0) + z2];
  };
  const map = (arr: number[], pt: boolean) => { const o: number[] = []; for (let i = 0; i < arr.length; i += 3) o.push(...rot(arr[i]!, arr[i + 1]!, arr[i + 2]!, pt)); return o; };
  return { positions: map(m.positions, true), normals: map(m.normals, false), indices: m.indices, edges: m.edges.map((e) => map(e, true)) };
};

const LOFT: CommandDefinition = {
  name: 'LOFT',
  *run(ctx) {
    ctx.print('Select cross sections in lofting order. Sections drawn in plan are stacked upward by the spacing you give.');
    const profiles = yield* selectProfiles(ctx, 'Select cross sections in lofting order');
    if (profiles.length < 2) { ctx.print('LOFT needs at least two closed cross sections.'); return; }
    const d = yield { type: 'distance', message: 'Specify spacing between cross sections', defaultValue: (ctx.doc.sysvars._LOFTSPACING as number) ?? 10 };
    if (d.kind !== 'number' || !(Math.abs(d.value) > 1e-12)) return;
    ctx.doc.sysvars._LOFTSPACING = d.value;
    const z0 = elevation(ctx);
    const m = loftMesh(profiles.map((p, i) => ({ pts: p.pts, z: z0 + i * d.value })));
    if (!m) return;
    const c = centroid(profiles[0]!.pts);
    addMeshSolid(ctx, m, { x: c.x, y: c.y, z: z0 }, ctx.doc.require(profiles[0]!.h));
    deleteSources(ctx, profiles.map((p) => p.h));
    ctx.print('1 solid created.');
  },
};

const centroid = (pts: Vec2[]): Vec2 => {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
};

/** Sample a path into points with unit tangents; corners get a mitre scale. */
export const samplePath = (segs: Seg[], closed: boolean): { p: Vec2; t: Vec2; miter?: number }[] => {
  const out: { p: Vec2; t: Vec2; miter?: number }[] = [];
  const dir = (a: number): Vec2 => ({ x: Math.cos(a), y: Math.sin(a) });
  segs.forEach((s, si) => {
    const L = segLength(s);
    const n = s.kind === 'line' ? 1 : Math.max(2, Math.ceil(Math.abs(s.sweep) / (Math.PI / 24)));
    for (let k = 0; k < n; k++) {
      const d = (L * k) / n;
      const t = dir(segTangentAt(s, d));
      if (k === 0 && (si > 0 || closed)) {
        // Joint with the previous segment: bisector tangent and a mitre.
        const prev = segs[(si - 1 + segs.length) % segs.length]!;
        const tp = dir(segTangentAt(prev, segLength(prev)));
        const bx = tp.x + t.x, by = tp.y + t.y, bl = Math.hypot(bx, by);
        if (bl < 1e-9) { out.push({ p: segPointAt(s, 0), t }); continue; }
        const b = { x: bx / bl, y: by / bl };
        const cosHalf = b.x * t.x + b.y * t.y;
        out.push({ p: segPointAt(s, 0), t: b, miter: Math.min(4, 1 / Math.max(0.25, cosHalf)) });
      } else out.push({ p: segPointAt(s, d), t });
    }
  });
  if (!closed) { const last = segs[segs.length - 1]!; out.push({ p: segPointAt(last, segLength(last)), t: dir(segTangentAt(last, segLength(last))) }); }
  return out;
};

const SWEEP: CommandDefinition = {
  name: 'SWEEP',
  *run(ctx) {
    const profiles = yield* selectProfiles(ctx, 'Select objects to sweep');
    if (!profiles.length) return;
    const r = yield { type: 'entity', message: 'Select sweep path' };
    if (r.kind !== 'entity') return;
    const pathEnt = ctx.doc.require(r.handle);
    const path = entityPath(pathEnt);
    if (!path) { ctx.print('The sweep path must be a line, arc, circle or polyline.'); return; }
    const samples = samplePath(path.segs, path.closed);
    const z0 = elevation(ctx);
    let made = 0;
    for (const { h, pts } of profiles) {
      if (h === r.handle) continue;
      const m = sweepMesh(pts, samples, path.closed, z0, isolines(ctx));
      if (!m) continue;
      const o = samples[0]!.p;
      addMeshSolid(ctx, m, { x: o.x, y: o.y, z: z0 }, ctx.doc.require(h));
      made++;
    }
    deleteSources(ctx, profiles.map((p) => p.h).filter((h) => h !== r.handle));
    ctx.print(`${made} solid(s) created.`);
  },
};

/** PRESSPULL: click inside a closed area and give a height — the area (with its islands as holes) becomes a solid. */
const PRESSPULL: CommandDefinition = {
  name: 'PRESSPULL',
  *run(ctx) {
    for (;;) {
      const r = yield { type: 'point', message: 'Click inside bounded areas to press or pull', allowNone: true };
      if (!isPoint(r)) return;
      const loops = findBoundary(ctx.doc, r.point);
      if (!loops) { ctx.print('No bounded area found at that point.'); continue; }
      const h = yield { type: 'distance', message: 'Specify extrusion height', base: r.point, defaultValue: (ctx.doc.sysvars._HEIGHT as number) ?? 10 };
      if (h.kind !== 'number' || !(Math.abs(h.value) > 1e-12)) return;
      ctx.doc.sysvars._HEIGHT = h.value;
      const z0 = elevation(ctx);
      const rings = loops.map((l) => loopPoints(l, 0.01));
      const outer: SolidShape = { kind: 'PRISM', profile: rings[0]!, height: h.value };
      if (rings.length === 1) {
        ctx.doc.addEntity({ type: '3DSOLID', shape: outer, matrix: mat4Translation(0, 0, z0) } as Omit<SolidEntity, keyof EntityBase>);
      } else {
        const lift = (shape: SolidShape) => {
          const m = solidMesh(shape, { segments: 48 });
          return { ...m, positions: m.positions.map((v, i) => (i % 3 === 2 ? v + z0 : v)) };
        };
        const holes = rings.slice(1).map((ring) => lift({ kind: 'PRISM', profile: ring, height: h.value }));
        const c = centroid(rings[0]!);
        const shape = meshBoolean(lift(outer), holes, 'subtract', { x: c.x, y: c.y, z: z0 });
        if (shape) ctx.doc.addEntity({ type: '3DSOLID', shape, matrix: mat4Translation(c.x, c.y, z0) } as Omit<SolidEntity, keyof EntityBase>);
      }
      ctx.print(`1 solid created (${rings.length - 1} hole${rings.length === 2 ? '' : 's'}).`);
    }
  },
};

function* selectSolids(ctx: CommandContext, message: string): Gen<SolidEntity[]> {
  const hs = yield* selectObjects(ctx, message);
  const out = hs.map((h) => ctx.doc.require(h)).filter((e): e is SolidEntity => e.type === '3DSOLID');
  if (out.length < hs.length) ctx.print(`${hs.length - out.length} object(s) are not 3D solids and were ignored.`);
  return out;
}

const runBoolean = (ctx: CommandContext, base: SolidEntity, others: SolidEntity[], op: BooleanOp): boolean => {
  const a = solidWorldMesh(base, isolines(ctx));
  const o = base.matrix;
  const origin = { x: o[12]!, y: o[13]!, z: o[14]! };
  const shape = meshBoolean(a, others.map((s) => solidWorldMesh(s, isolines(ctx))), op, origin);
  ctx.doc.batch(() => {
    if (shape) ctx.doc.addEntity({ type: '3DSOLID', shape, matrix: mat4Translation(origin.x, origin.y, origin.z) } as Omit<SolidEntity, keyof EntityBase>, styleOf(base));
    ctx.doc.deleteEntity(base.handle);
    for (const s of others) ctx.doc.deleteEntity(s.handle);
  });
  if (!shape) ctx.print(op === 'intersect' ? 'The solids do not overlap: the result is empty and they were deleted (U to undo).' : 'The result is empty.');
  return !!shape;
};

const UNION: CommandDefinition = {
  name: 'UNION',
  *run(ctx) {
    const ss = yield* selectSolids(ctx, 'Select objects');
    if (ss.length < 2) { ctx.print('At least 2 solids must be selected.'); return; }
    runBoolean(ctx, ss[0]!, ss.slice(1), 'union');
  },
};

const INTERSECT: CommandDefinition = {
  name: 'INTERSECT',
  *run(ctx) {
    const ss = yield* selectSolids(ctx, 'Select objects');
    if (ss.length < 2) { ctx.print('At least 2 solids must be selected.'); return; }
    runBoolean(ctx, ss[0]!, ss.slice(1), 'intersect');
  },
};

const SUBTRACT: CommandDefinition = {
  name: 'SUBTRACT',
  *run(ctx) {
    ctx.print('Select solids, surfaces, and regions to subtract from ..');
    const from = yield* selectSolids(ctx, 'Select objects');
    if (!from.length) return;
    ctx.print('Select solids, surfaces, and regions to subtract ..');
    ctx.preselection.length = 0;
    const tools = (yield* selectSolids(ctx, 'Select objects')).filter((t) => !from.some((f) => f.handle === t.handle));
    if (!tools.length) return;
    // Several "from" solids are unioned first, like AutoCAD.
    let base = from[0]!;
    if (from.length > 1) {
      runBoolean(ctx, base, from.slice(1), 'union');
      base = [...ctx.doc.entities.values()].filter((e): e is SolidEntity => e.type === '3DSOLID').at(-1)!;
    }
    runBoolean(ctx, base, tools, 'subtract');
  },
};

export const SOLIDS2_COMMANDS: CommandDefinition[] = [REVOLVE, LOFT, SWEEP, PRESSPULL, UNION, SUBTRACT, INTERSECT];
