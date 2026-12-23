import type { Vec3 } from '../math/vec';
import type { SolidMesh, SolidShape } from './mesh';

/**
 * Solid booleans (UNION / SUBTRACT / INTERSECT) on closed triangle meshes,
 * using binary space partitioning: each solid's faces build a BSP tree, the
 * other solid's faces are clipped against it, and the surviving pieces are
 * the boolean's surface. Exact for faceted solids; curved solids are
 * booleaned at their display tessellation.
 */

interface Plane { n: Vec3; w: number }
interface Poly { v: Vec3[]; plane: Plane }

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

const planeOf = (a: Vec3, b: Vec3, c: Vec3): Plane | null => {
  const n = cross(sub(b, a), sub(c, a));
  const l = Math.hypot(n.x, n.y, n.z);
  if (l < 1e-20) return null;
  const u = { x: n.x / l, y: n.y / l, z: n.z / l };
  return { n: u, w: dot(u, a) };
};
const flipPoly = (p: Poly): Poly => ({ v: [...p.v].reverse(), plane: { n: { x: -p.plane.n.x, y: -p.plane.n.y, z: -p.plane.n.z }, w: -p.plane.w } });

const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;

class Csg {
  constructor(readonly eps: number) {}

  /** Split `poly` by `plane` into the four output lists. */
  split(plane: Plane, poly: Poly, cf: Poly[], cb: Poly[], f: Poly[], b: Poly[]): void {
    let type = 0;
    const types: number[] = [];
    for (const p of poly.v) {
      const t = dot(plane.n, p) - plane.w;
      const k = t < -this.eps ? BACK : t > this.eps ? FRONT : COPLANAR;
      type |= k; types.push(k);
    }
    switch (type) {
      case COPLANAR: (dot(plane.n, poly.plane.n) > 0 ? cf : cb).push(poly); break;
      case FRONT: f.push(poly); break;
      case BACK: b.push(poly); break;
      default: {
        const fv: Vec3[] = [], bv: Vec3[] = [];
        for (let i = 0; i < poly.v.length; i++) {
          const j = (i + 1) % poly.v.length;
          const ti = types[i]!, tj = types[j]!, vi = poly.v[i]!, vj = poly.v[j]!;
          if (ti !== BACK) fv.push(vi);
          if (ti !== FRONT) bv.push(vi);
          if ((ti | tj) === SPANNING) {
            const t = (plane.w - dot(plane.n, vi)) / dot(plane.n, sub(vj, vi));
            const m = lerp(vi, vj, t);
            fv.push(m); bv.push(m);
          }
        }
        if (fv.length >= 3) f.push({ v: fv, plane: poly.plane });
        if (bv.length >= 3) b.push({ v: bv, plane: poly.plane });
      }
    }
  }
}

class Node {
  plane: Plane | null = null;
  front: Node | null = null;
  back: Node | null = null;
  polys: Poly[] = [];

  constructor(private csg: Csg, polys?: Poly[]) { if (polys) this.build(polys); }

  invert(): void {
    // Iterative to keep deep trees off the call stack.
    const stack: Node[] = [this];
    while (stack.length) {
      const n = stack.pop()!;
      n.polys = n.polys.map(flipPoly);
      if (n.plane) n.plane = { n: { x: -n.plane.n.x, y: -n.plane.n.y, z: -n.plane.n.z }, w: -n.plane.w };
      [n.front, n.back] = [n.back, n.front];
      if (n.front) stack.push(n.front);
      if (n.back) stack.push(n.back);
    }
  }

  /** Remove the parts of `polys` inside this tree. */
  clipPolygons(polys: Poly[]): Poly[] {
    const out: Poly[] = [];
    const stack: [Node, Poly[]][] = [[this, polys]];
    while (stack.length) {
      const [n, ps] = stack.pop()!;
      if (!n.plane) { out.push(...ps); continue; }
      const f: Poly[] = [], b: Poly[] = [];
      for (const p of ps) n.csg.split(n.plane, p, f, b, f, b);
      if (n.front) stack.push([n.front, f]); else out.push(...f);
      // Pieces behind a leaf's back are inside the solid: dropped.
      if (n.back) stack.push([n.back, b]);
    }
    return out;
  }

  clipTo(other: Node): void {
    const stack: Node[] = [this];
    while (stack.length) {
      const n = stack.pop()!;
      n.polys = other.clipPolygons(n.polys);
      if (n.front) stack.push(n.front);
      if (n.back) stack.push(n.back);
    }
  }

  all(): Poly[] {
    const out: Poly[] = [];
    const stack: Node[] = [this];
    while (stack.length) {
      const n = stack.pop()!;
      out.push(...n.polys);
      if (n.front) stack.push(n.front);
      if (n.back) stack.push(n.back);
    }
    return out;
  }

  build(polys: Poly[]): void {
    const stack: [Node, Poly[]][] = [[this, polys]];
    while (stack.length) {
      const [n, ps] = stack.pop()!;
      if (!ps.length) continue;
      if (!n.plane) n.plane = ps[0]!.plane;
      const f: Poly[] = [], b: Poly[] = [];
      for (const p of ps) n.csg.split(n.plane, p, n.polys, n.polys, f, b);
      if (f.length) { n.front ??= new Node(n.csg); stack.push([n.front, f]); }
      if (b.length) { n.back ??= new Node(n.csg); stack.push([n.back, b]); }
    }
  }
}

/** World-space mesh → polygons (degenerate triangles dropped). */
const toPolys = (m: SolidMesh): Poly[] => {
  const P = m.positions, out: Poly[] = [];
  const at = (i: number): Vec3 => ({ x: P[i * 3]!, y: P[i * 3 + 1]!, z: P[i * 3 + 2]! });
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = at(m.indices[i]!), b = at(m.indices[i + 1]!), c = at(m.indices[i + 2]!);
    const plane = planeOf(a, b, c);
    if (plane) out.push({ v: [a, b, c], plane });
  }
  return out;
};

const extent = (ms: SolidMesh[]) => {
  let e = 0;
  for (const m of ms) for (const v of m.positions) e = Math.max(e, Math.abs(v));
  return e || 1;
};

export type BooleanOp = 'union' | 'subtract' | 'intersect';

/** Boolean of world-space meshes: `a` op `b`. Returns the result's polygons. */
const booleanPolys = (a: Poly[], b: Poly[], op: BooleanOp, eps: number): Poly[] => {
  const csg = new Csg(eps);
  const A = new Node(csg, a), B = new Node(csg, b);
  if (op === 'union') {
    A.clipTo(B); B.clipTo(A); B.invert(); B.clipTo(A); B.invert(); A.build(B.all());
  } else if (op === 'subtract') {
    A.invert(); A.clipTo(B); B.clipTo(A); B.invert(); B.clipTo(A); B.invert(); A.build(B.all()); A.invert();
  } else {
    A.invert(); B.clipTo(A); B.invert(); A.clipTo(B); B.clipTo(A); A.build(B.all()); A.invert();
  }
  return A.all();
};

/**
 * Display edges of a polygon soup: polygon edges whose neighbour across the
 * edge bends by more than `creaseDeg` (or that have no neighbour). Neighbours
 * are found by point-on-segment tests, so BSP T-junctions don't create
 * spurious lines across flat faces.
 */
const featureEdges = (polys: Poly[], eps: number, creaseDeg = 25): number[][] => {
  const cosT = Math.cos((creaseDeg * Math.PI) / 180);
  interface E { a: Vec3; b: Vec3; p: number }
  const edges: E[] = [];
  polys.forEach((p, pi) => p.v.forEach((a, i) => edges.push({ a, b: p.v[(i + 1) % p.v.length]!, p: pi })));
  // Spatial hash on edge bounding boxes.
  const cell = Math.max(eps * 1e3, extentOfPolys(polys) / 64);
  const grid = new Map<string, number[]>();
  const keys = (a: Vec3, b: Vec3, f: (k: string) => void) => {
    const x0 = Math.floor((Math.min(a.x, b.x) - eps) / cell), x1 = Math.floor((Math.max(a.x, b.x) + eps) / cell);
    const y0 = Math.floor((Math.min(a.y, b.y) - eps) / cell), y1 = Math.floor((Math.max(a.y, b.y) + eps) / cell);
    const z0 = Math.floor((Math.min(a.z, b.z) - eps) / cell), z1 = Math.floor((Math.max(a.z, b.z) + eps) / cell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) { f('big'); return; }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) f(`${x},${y},${z}`);
  };
  edges.forEach((e, i) => keys(e.a, e.b, (k) => (grid.get(k) ?? grid.set(k, []).get(k)!).push(i)));
  const onSeg = (q: Vec3, a: Vec3, b: Vec3) => {
    const d = sub(b, a), L2 = dot(d, d);
    if (L2 < eps * eps) return false;
    const t = dot(sub(q, a), d) / L2;
    if (t < -1e-9 || t > 1 + 1e-9) return false;
    const c = lerp(a, b, t);
    return Math.hypot(q.x - c.x, q.y - c.y, q.z - c.z) <= eps * 10;
  };
  const out: number[][] = [];
  for (const e of edges) {
    const m = lerp(e.a, e.b, 0.5);
    let bend = true;
    const seen = new Set<number>();
    const visit = (k: string) => {
      for (const j of grid.get(k) ?? []) {
        if (seen.has(j)) continue;
        seen.add(j);
        const o = edges[j]!;
        if (o.p === e.p || !bend) continue;
        if (onSeg(m, o.a, o.b) && dot(polys[o.p]!.plane.n, polys[e.p]!.plane.n) >= cosT) bend = false;
      }
    };
    keys(m, m, visit);
    visit('big');
    if (bend) out.push([e.a.x, e.a.y, e.a.z, e.b.x, e.b.y, e.b.z]);
  }
  return mergeEdgeRuns(out, eps);
};

const extentOfPolys = (polys: Poly[]) => {
  let lo = Infinity, hi = -Infinity;
  for (const p of polys) for (const v of p.v) { lo = Math.min(lo, v.x, v.y, v.z); hi = Math.max(hi, v.x, v.y, v.z); }
  return Number.isFinite(hi - lo) ? hi - lo || 1 : 1;
};

/** Each crease edge is found from both sides: keep one copy. */
const mergeEdgeRuns = (segs: number[][], eps: number): number[][] => {
  const q = (v: number) => Math.round(v / (eps * 100));
  const seen = new Set<string>();
  const out: number[][] = [];
  for (const s of segs) {
    const a = `${q(s[0]!)},${q(s[1]!)},${q(s[2]!)}`, b = `${q(s[3]!)},${q(s[4]!)},${q(s[5]!)}`;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
};

/** Polygons → MESH shape with flat normals (fan triangulation of the convex BSP pieces). */
const polysToShape = (polys: Poly[], eps: number, origin: Vec3): Extract<SolidShape, { kind: 'MESH' }> => {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (const p of polys) {
    const base = positions.length / 3;
    for (const v of p.v) { positions.push(v.x - origin.x, v.y - origin.y, v.z - origin.z); normals.push(p.plane.n.x, p.plane.n.y, p.plane.n.z); }
    for (let i = 1; i + 1 < p.v.length; i++) indices.push(base, base + i, base + i + 1);
  }
  const edges = featureEdges(polys, eps).map((s) => [s[0]! - origin.x, s[1]! - origin.y, s[2]! - origin.z, s[3]! - origin.x, s[4]! - origin.y, s[5]! - origin.z]);
  return { kind: 'MESH', positions, normals, indices, edges };
};

/**
 * Boolean of world-space meshes. `a` is combined with each of `others` in
 * turn. The result is a MESH shape relative to `origin` (place it with a
 * translation to `origin`). Returns null when the result is empty.
 */
export const meshBoolean = (a: SolidMesh, others: SolidMesh[], op: BooleanOp, origin: Vec3): Extract<SolidShape, { kind: 'MESH' }> | null => {
  const eps = extent([a, ...others]) * 1e-9 + 1e-12;
  let polys = toPolys(a);
  for (const o of others) polys = booleanPolys(polys, toPolys(o), op, eps);
  if (!polys.length) return null;
  return polysToShape(polys, eps, origin);
};

/** MESH from a closed triangle mesh (positions/indices, outward winding), with crease edges. */
export const meshShape = (m: SolidMesh, origin: Vec3 = { x: 0, y: 0, z: 0 }): Extract<SolidShape, { kind: 'MESH' }> => {
  const eps = extent([m]) * 1e-9 + 1e-12;
  return polysToShape(toPolys(m), eps, origin);
};
