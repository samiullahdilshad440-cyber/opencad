/**
 * Mesh modelling: MESH primitives, MESHSMOOTH (solid → mesh),
 * MESHSMOOTHMORE / MESHSMOOTHLESS, MESHREFINE, CONVTOSOLID (mesh → solid)
 * and REVSURF (classic revolved surface mesh, SURFTAB1 × SURFTAB2).
 */
import type { EntityBase, SolidEntity } from '../entities/types';
import { mat4Identity } from '../math/mat4';
import { segLength, segPointAt, entityPath, type Seg } from '../modify/path';
import { meshShape } from '../solids/csg';
import { polygonArea, solidMesh, type SolidShape } from '../solids/mesh';
import {
  boxCage, cageFromTriangles, cageMesh, frustumCage, gridCage, isClosedCage, loftCage, MAX_SMOOTH, refine, sphereCage, torusCage, type SubdCage,
} from '../solids/subd';
import { selectObjects } from './builtins';
import { SOLID_COMMANDS } from './builtins3d';
import { styleOf } from './modify2';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
type Subd = Extract<SolidShape, { kind: 'SUBD' }>;
type V = [number, number, number];

export const isMesh = (e: { type: string; shape?: SolidShape }): boolean => e.type === '3DSOLID' && e.shape?.kind === 'SUBD';

/** Control cage for a solid's shape (in its local frame): primitives get tidy quad cages. */
export const shapeCage = (s: SolidShape): SubdCage => {
  switch (s.kind) {
    case 'SUBD': return { verts: s.verts, faces: s.faces };
    case 'BOX': return boxCage(s.length, s.width, s.height);
    case 'CYLINDER': return frustumCage(s.radius, s.radius, s.height);
    case 'CONE': return frustumCage(s.radius, Math.max(0, s.topRadius), s.height);
    case 'SPHERE': return sphereCage(s.radius);
    case 'TORUS': return torusCage(s.radius, Math.abs(s.tubeRadius));
    case 'WEDGE': {
      const { length: l, width: w, height: h } = s;
      // Triangle in the y = 0 plane (CCW seen from +y), lofted to y = w.
      const c = loftCage([[0, 0, 0], [0, 0, h], [l, 0, 0]], [[0, w, 0], [0, w, h], [l, w, 0]]);
      if (l * w * h < 0) c.faces.forEach((f) => f.reverse());
      return c;
    }
    case 'PYRAMID': {
      const n = Math.max(3, Math.min(32, Math.round(s.sides)));
      const ring = (r: number, z: number): V[] => Array.from({ length: n }, (_, k) => [r * Math.cos(s.rotation + (k * 2 * Math.PI) / n), r * Math.sin(s.rotation + (k * 2 * Math.PI) / n), z]);
      const c = loftCage(ring(s.radius, 0), s.topRadius > 1e-12 ? ring(s.topRadius, s.height) : [0, 0, s.height]);
      if (s.height < 0) c.faces.forEach((f) => f.reverse());
      return c;
    }
    case 'PRISM': {
      const p = polygonArea(s.profile) < 0 ? [...s.profile].reverse() : s.profile;
      const c = loftCage(p.map((q) => [q.x, q.y, 0] as V), p.map((q) => [q.x, q.y, s.height] as V));
      if (s.height < 0) c.faces.forEach((f) => f.reverse());
      return c;
    }
    case 'MESH': return cageFromTriangles(solidMesh(s));
  }
};

const subd = (cage: SubdCage, level = 0): Subd => ({ kind: 'SUBD', verts: cage.verts, faces: cage.faces, level });

function* pickMeshes(ctx: CommandContext, message: string, want: (e: SolidEntity) => boolean, what: string): Gen<SolidEntity[]> {
  const hs = yield* selectObjects(ctx, message);
  const out = hs.map((h) => ctx.doc.require(h)).filter((e): e is SolidEntity => e.type === '3DSOLID' && want(e));
  if (out.length < hs.length) ctx.print(`${hs.length - out.length} object(s) are not ${what} and were ignored.`);
  return out;
}

const setShape = (ctx: CommandContext, e: SolidEntity, shape: SolidShape) =>
  ctx.doc.modifyEntity(e.handle, (x) => (x.type === '3DSOLID' ? { ...x, shape } : x));

const PRIMS = ['Box', 'Cone', 'CYlinder', 'Pyramid', 'Sphere', 'Wedge', 'Torus'];

/** MESH: draw a primitive exactly like the solid command, then turn it into a mesh object. */
const MESH: CommandDefinition = {
  name: 'MESH',
  *run(ctx, opts) {
    const k = yield { type: 'keyword', message: 'Select primitive', keywords: PRIMS, defaultValue: 'Box' };
    const prim = k.kind === 'keyword' ? k.value : k.kind === 'none' ? 'Box' : null;
    if (!prim) return;
    const def = SOLID_COMMANDS.find((c) => c.name === prim.toUpperCase());
    if (!def) return;
    const before = new Set(ctx.doc.entities.keys());
    yield* def.run(ctx, opts);
    let n = 0;
    for (const [h, e] of ctx.doc.entities) {
      if (before.has(h) || e.type !== '3DSOLID') continue;
      setShape(ctx, e, subd(shapeCage(e.shape)));
      n++;
    }
    if (n) ctx.print(`Mesh ${prim.toLowerCase()} created. MESHSMOOTHMORE rounds it.`);
  },
};

/** MESHSMOOTH: convert 3D solids to mesh objects (level 0). */
const MESHSMOOTH: CommandDefinition = {
  name: 'MESHSMOOTH',
  *run(ctx) {
    const sel = yield* pickMeshes(ctx, 'Select objects to convert', (e) => e.shape.kind !== 'SUBD', '3D solids');
    for (const e of sel) setShape(ctx, e, subd(shapeCage(e.shape)));
    if (sel.length) ctx.print(`${sel.length} object(s) converted to mesh.`);
  },
};

const smoothBy = (name: string, d: number): CommandDefinition => ({
  name,
  *run(ctx) {
    const sel = yield* pickMeshes(ctx, `Select mesh objects to ${d > 0 ? 'increase' : 'decrease'} the smoothness level`, (e) => e.shape.kind === 'SUBD', 'meshes');
    let changed = 0, capped = 0;
    for (const e of sel) {
      const s = e.shape as Subd;
      const level = Math.max(0, Math.min(MAX_SMOOTH, s.level + d));
      if (level === s.level) { capped++; continue; }
      if (d > 0 && s.faces.length * 4 ** level > 400_000) { ctx.print('That mesh would be too dense to smooth further.'); capped++; continue; }
      setShape(ctx, e, { ...s, level });
      changed++;
    }
    if (changed) ctx.print(`Smoothness ${d > 0 ? 'increased' : 'decreased'} on ${changed} mesh(es).`);
    if (capped) ctx.print(`${capped} mesh(es) are already at level ${d > 0 ? MAX_SMOOTH : 0}.`);
  },
});

/** MESHREFINE: make the smoothed faces the new control faces (level 0, more faces to edit). */
const MESHREFINE: CommandDefinition = {
  name: 'MESHREFINE',
  *run(ctx) {
    const sel = yield* pickMeshes(ctx, 'Select mesh objects to refine', (e) => e.shape.kind === 'SUBD', 'meshes');
    for (const e of sel) {
      const s = e.shape as Subd;
      if (s.level === 0) { ctx.print('A mesh at smoothness 0 has nothing to refine; MESHSMOOTHMORE first.'); continue; }
      setShape(ctx, e, subd(refine(s, s.level)));
    }
  },
};

/** CONVTOSOLID: closed meshes become 3D solids (smoothed faces kept). */
const CONVTOSOLID: CommandDefinition = {
  name: 'CONVTOSOLID',
  *run(ctx) {
    const sel = yield* pickMeshes(ctx, 'Select meshes to convert', (e) => e.shape.kind === 'SUBD', 'meshes');
    let n = 0;
    for (const e of sel) {
      const s = e.shape as Subd;
      if (!isClosedCage(s)) { ctx.print('Mesh is not closed (watertight) and cannot become a solid.'); continue; }
      setShape(ctx, e, meshShape(cageMesh(s, s.level)));
      n++;
    }
    if (n) ctx.print(`${n} mesh(es) converted to solids.`);
  },
};

/** Points along a path: line ends, and SURFTAB2 steps along each arc. */
const pathPoints = (segs: Seg[], closed: boolean, tab2: number): { x: number; y: number }[] => {
  const out: { x: number; y: number }[] = [];
  segs.forEach((s, si) => {
    const n = s.kind === 'line' ? 1 : tab2;
    const L = segLength(s);
    for (let k = 0; k < n; k++) out.push(segPointAt(s, (L * k) / n));
    if (si === segs.length - 1 && !closed) out.push(segPointAt(s, L));
  });
  return out;
};

const tab = (ctx: CommandContext, v: string) => { const n = Number(ctx.doc.sysvars[v]); return Number.isInteger(n) && n >= 2 && n <= 32766 ? n : 6; };

/** REVSURF: revolve a 2D curve about a line into a mesh (SURFTAB1 around, SURFTAB2 along curves). */
const REVSURF: CommandDefinition = {
  name: 'REVSURF',
  *run(ctx) {
    const t1 = tab(ctx, 'SURFTAB1'), t2 = tab(ctx, 'SURFTAB2');
    ctx.print(`Current wire frame density:  SURFTAB1=${t1}  SURFTAB2=${t2}`);
    const a = yield { type: 'entity', message: 'Select object to revolve' };
    if (a.kind !== 'entity') return;
    const src = ctx.doc.require(a.handle);
    const path = entityPath(src);
    if (!path) { ctx.print('Select a line, arc, circle or polyline.'); return; }
    const b = yield { type: 'entity', message: 'Select object that defines the axis of revolution' };
    if (b.kind !== 'entity') return;
    const ax = entityPath(ctx.doc.require(b.handle))?.segs;
    // The axis is the polyline segment nearest the pick, or the line.
    const seg = ax?.filter((s) => s.kind === 'line').sort((p, q) => {
      const d = (s: Seg) => { if (s.kind !== 'line') return Infinity; const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }; return Math.hypot(m.x - b.point.x, m.y - b.point.y); };
      return d(p) - d(q);
    })[0];
    if (!seg || seg.kind !== 'line') { ctx.print('The axis must be a line or a straight polyline segment.'); return; }
    // Picking nearer the axis end makes that end the start: the axis points away from it.
    const near = Math.hypot(seg.b.x - b.point.x, seg.b.y - b.point.y) < Math.hypot(seg.a.x - b.point.x, seg.a.y - b.point.y);
    const A = near ? seg.b : seg.a, B = near ? seg.a : seg.b;
    const L = Math.hypot(B.x - A.x, B.y - A.y);
    if (L < 1e-12) { ctx.print('The axis has no length.'); return; }
    const u = { x: (B.x - A.x) / L, y: (B.y - A.y) / L }, w = { x: -u.y, y: u.x };
    const s0 = yield { type: 'angle', message: 'Specify start angle', defaultValue: 0 };
    if (s0.kind !== 'number' && s0.kind !== 'none') return;
    const start = s0.kind === 'number' ? s0.value : 0;
    const s1 = yield { type: 'angle', message: 'Specify included angle (+=ccw, -=cw)', defaultValue: 360 };
    if (s1.kind !== 'number' && s1.kind !== 'none') return;
    let sweep = s1.kind === 'number' ? s1.value : 2 * Math.PI;
    if (Math.abs(sweep) < 1e-9) sweep = 2 * Math.PI;
    const full = Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-9;
    const z0 = Number(ctx.doc.sysvars.ELEVATION) || 0;
    const prof = pathPoints(path.segs, path.closed, t2);
    const cols = full ? t1 : t1 + 1;
    const grid: V[][] = prof.map((p) => {
      const d = { x: p.x - A.x, y: p.y - A.y };
      const along = d.x * u.x + d.y * u.y, r = d.x * w.x + d.y * w.y;
      return Array.from({ length: cols }, (_, j) => {
        const th = start + (sweep * j) / t1;
        return [A.x + along * u.x + r * Math.cos(th) * w.x, A.y + along * u.y + r * Math.cos(th) * w.y, z0 + r * Math.sin(th)] as V;
      });
    });
    const cage = gridCage(grid, full, path.closed);
    if (!cage.faces.length) { ctx.print('The object lies on the axis; nothing to revolve.'); return; }
    ctx.doc.addEntity({ type: '3DSOLID', shape: subd(cage), matrix: mat4Identity() } as Omit<SolidEntity, keyof EntityBase>, styleOf(src));
  },
};

export const MESH_COMMANDS: CommandDefinition[] = [MESH, MESHSMOOTH, smoothBy('MESHSMOOTHMORE', 1), smoothBy('MESHSMOOTHLESS', -1), MESHREFINE, CONVTOSOLID, REVSURF];
