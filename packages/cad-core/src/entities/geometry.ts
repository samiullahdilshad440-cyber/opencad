import { apply, applyDir, isReflection, scaleFactor, type Affine2 } from '../math/affine';
import { normAngle, TAU } from '../math/angle';
import { bboxFromPoints, emptyBBox, expandPoint, unionBBox, type BBox } from '../math/bbox';
import {
  arcPrim, arcSweep, bulgeToPrim, circlePrim, distanceTo, ray, segment, xline, type ArcPrim, type Prim,
} from '../math/primitives';
import { add, angleOf, len, polar, scale, type Vec2 } from '../math/vec';
import { mat4FromAffine2, mat4Multiply } from '../math/mat4';
import { solidMesh, transformMesh, type SolidMesh } from '../solids/mesh';
import type { CadEntity, EllipseEntity, HatchEntity, InsertEntity, PolylineEntity, SolidEntity } from './types';
import { loopPoints, pointInHatch } from './hatch';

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
const insertCache = new WeakMap<InsertEntity, CadEntity[]>();
export const insertChildren = (e: InsertEntity): CadEntity[] => {
  let out = insertCache.get(e);
  if (out) return out;
  const m = insertAffine(e);
  out = e.entities.map((c) => {
    const w = transformEntity(c, m) as CadEntity;
    w.handle = e.handle;
    w.space = e.space;
    if (w.layer === '0') w.layer = e.layer;
    if (w.color.kind === 'aci' && w.color.index === 0) w.color = e.color;
    if (/^byblock$/i.test(w.linetype)) w.linetype = e.linetype;
    if (w.lineweight === -2) w.lineweight = e.lineweight;
    return w;
  });
  insertCache.set(e, out);
  return out;
};

/** Every drawable leaf of an entity (block references expanded, nested ones too). */
export const leafEntities = (e: CadEntity): CadEntity[] =>
  e.type === 'INSERT' ? insertChildren(e).flatMap(leafEntities) : [e];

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
