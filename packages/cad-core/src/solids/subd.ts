/**
 * Mesh objects (MESH, MESHSMOOTHMORE …): a control cage of polygon faces
 * plus a smoothness level. Display and booleans use the cage refined by
 * Catmull–Clark subdivision `level` times (0 = the faceted cage itself).
 * Open meshes (REVSURF of an open profile) keep their boundary with the
 * usual crease rule, so they stay attached at their edges.
 */
import type { SolidMesh } from './mesh';

/** Control mesh: xyz triples and faces (vertex index loops, CCW seen from outside). */
export interface SubdCage { verts: number[]; faces: number[][] }

export const MAX_SMOOTH = 4;

type V = [number, number, number];
const get = (p: number[], i: number): V => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!];
const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

/** One Catmull–Clark step. */
export const subdivide = (cage: SubdCage): SubdCage => {
  const { verts, faces } = cage;
  const nv = verts.length / 3;
  const out: number[] = [];
  const push = (q: V) => { out.push(q[0], q[1], q[2]); return out.length / 3 - 1; };

  // Face points.
  const facePt = faces.map((f) => {
    const c: V = [0, 0, 0];
    for (const i of f) { const p = get(verts, i); c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
    return [c[0] / f.length, c[1] / f.length, c[2] / f.length] as V;
  });

  // Edges → adjacent faces.
  const edgeFaces = new Map<string, number[]>();
  faces.forEach((f, fi) => f.forEach((a, k) => {
    const b = f[(k + 1) % f.length]!;
    const k2 = key(a, b);
    const l = edgeFaces.get(k2);
    if (l) l.push(fi); else edgeFaces.set(k2, [fi]);
  }));

  // Per-vertex neighbourhood.
  const vFaces: number[][] = Array.from({ length: nv }, () => []);
  const vEdges: [number, number][][] = Array.from({ length: nv }, () => []);
  faces.forEach((f, fi) => f.forEach((a) => vFaces[a]!.push(fi)));
  for (const k2 of edgeFaces.keys()) {
    const [a, b] = k2.split(',').map(Number) as [number, number];
    vEdges[a]!.push([a, b]); vEdges[b]!.push([a, b]);
  }

  // New positions of the old vertices (indices 0..nv-1 kept).
  for (let i = 0; i < nv; i++) {
    const P = get(verts, i);
    const boundary = vEdges[i]!.filter(([a, b]) => edgeFaces.get(key(a, b))!.length === 1);
    if (boundary.length >= 2) {
      // Crease rule: 3/4 P + 1/8 each boundary neighbour.
      const q = boundary.slice(0, 2).map(([a, b]) => get(verts, a === i ? b : a));
      push([0.75 * P[0] + 0.125 * (q[0]![0] + q[1]![0]), 0.75 * P[1] + 0.125 * (q[0]![1] + q[1]![1]), 0.75 * P[2] + 0.125 * (q[0]![2] + q[1]![2])]);
      continue;
    }
    const n = vFaces[i]!.length;
    if (!n) { push(P); continue; }
    const F: V = [0, 0, 0], R: V = [0, 0, 0];
    for (const fi of vFaces[i]!) { const c = facePt[fi]!; F[0] += c[0] / n; F[1] += c[1] / n; F[2] += c[2] / n; }
    const ne = vEdges[i]!.length;
    for (const [a, b] of vEdges[i]!) { const p = get(verts, a), q = get(verts, b); R[0] += (p[0] + q[0]) / 2 / ne; R[1] += (p[1] + q[1]) / 2 / ne; R[2] += (p[2] + q[2]) / 2 / ne; }
    push([(F[0] + 2 * R[0] + (n - 3) * P[0]) / n, (F[1] + 2 * R[1] + (n - 3) * P[1]) / n, (F[2] + 2 * R[2] + (n - 3) * P[2]) / n]);
  }
  const fIdx = facePt.map((c) => push(c));
  const eIdx = new Map<string, number>();
  for (const [k2, fs] of edgeFaces) {
    const [a, b] = k2.split(',').map(Number) as [number, number];
    const p = get(verts, a), q = get(verts, b);
    if (fs.length === 2) {
      const c0 = facePt[fs[0]!]!, c1 = facePt[fs[1]!]!;
      eIdx.set(k2, push([(p[0] + q[0] + c0[0] + c1[0]) / 4, (p[1] + q[1] + c0[1] + c1[1]) / 4, (p[2] + q[2] + c0[2] + c1[2]) / 4]));
    } else eIdx.set(k2, push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]));
  }
  const nf: number[][] = [];
  faces.forEach((f, fi) => f.forEach((a, k) => {
    const prev = f[(k + f.length - 1) % f.length]!, next = f[(k + 1) % f.length]!;
    nf.push([a, eIdx.get(key(a, next))!, fIdx[fi]!, eIdx.get(key(prev, a))!]);
  }));
  return { verts: out, faces: nf };
};

/** The cage refined `level` times. */
export const refine = (cage: SubdCage, level: number): SubdCage => {
  let c = cage;
  for (let i = 0; i < Math.min(MAX_SMOOTH, Math.max(0, Math.round(level))); i++) c = subdivide(c);
  return c;
};

/**
 * Triangles for display. Level 0 is faceted (flat normals); smoothed meshes
 * get averaged vertex normals. Every face edge is a display edge, as mesh
 * objects show their facets.
 */
export const cageMesh = (cage: SubdCage, level: number): SolidMesh => {
  const c = refine(cage, level);
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const faceN = c.faces.map((f) => {
    let nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < f.length; k++) {
      const a = get(c.verts, f[k]!), b = get(c.verts, f[(k + 1) % f.length]!);
      nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l] as V;
  });
  const smooth = level > 0;
  const vn: V[] = smooth ? Array.from({ length: c.verts.length / 3 }, () => [0, 0, 0] as V) : [];
  if (smooth) c.faces.forEach((f, fi) => { for (const i of f) { const n = faceN[fi]!; vn[i]![0] += n[0]; vn[i]![1] += n[1]; vn[i]![2] += n[2]; } });
  c.faces.forEach((f, fi) => {
    const base = positions.length / 3;
    for (const i of f) {
      const p = get(c.verts, i);
      positions.push(...p);
      const n = smooth ? vn[i]! : faceN[fi]!, l = Math.hypot(n[0], n[1], n[2]) || 1;
      normals.push(n[0] / l, n[1] / l, n[2] / l);
    }
    for (let k = 1; k < f.length - 1; k++) indices.push(base, base + k, base + k + 1);
  });
  // Display edges: each cage edge once (refined levels show the cage's own facets subdivided).
  const seen = new Set<string>();
  const edges: number[][] = [];
  for (const f of c.faces) for (let k = 0; k < f.length; k++) {
    const a = f[k]!, b = f[(k + 1) % f.length]!, k2 = key(a, b);
    if (seen.has(k2)) continue;
    seen.add(k2);
    edges.push([...get(c.verts, a), ...get(c.verts, b)]);
  }
  return { positions, normals, indices, edges };
};

/** Is every edge shared by exactly two faces (a closed, watertight cage)? */
export const isClosedCage = (cage: SubdCage): boolean => {
  const count = new Map<string, number>();
  for (const f of cage.faces) for (let k = 0; k < f.length; k++) {
    const k2 = key(f[k]!, f[(k + 1) % f.length]!);
    count.set(k2, (count.get(k2) ?? 0) + 1);
  }
  return [...count.values()].every((n) => n === 2);
};

// ─── Primitive cages (MESH Box/Cylinder/…), sized like the solid primitives ──

class CageBuilder {
  verts: number[] = [];
  faces: number[][] = [];
  private map = new Map<string, number>();
  /** Vertex, merged with an existing one at the same spot. */
  v(x: number, y: number, z: number): number {
    const f = (n: number) => (Math.abs(n) < 5e-10 ? '0' : n.toFixed(9));
    const k = `${f(x)},${f(y)},${f(z)}`;
    const hit = this.map.get(k);
    if (hit !== undefined) return hit;
    this.verts.push(x, y, z);
    const i = this.verts.length / 3 - 1;
    this.map.set(k, i);
    return i;
  }
  face(...ids: number[]): void {
    const f = ids.filter((id, k) => id !== ids[(k + 1) % ids.length]);
    if (f.length >= 3) this.faces.push(f);
  }
  done(): SubdCage { return { verts: this.verts, faces: this.faces }; }
}

/** Box cage with `n` divisions per side (lengths along x, y, z from the origin). */
export const boxCage = (l: number, w: number, h: number, n = 3): SubdCage => {
  const b = new CageBuilder();
  const P = (i: number, j: number, k: number) => b.v((l * i) / n, (w * j) / n, (h * k) / n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    b.face(P(i, j, 0), P(i, j + 1, 0), P(i + 1, j + 1, 0), P(i + 1, j, 0)); // bottom (−z)
    b.face(P(i, j, n), P(i + 1, j, n), P(i + 1, j + 1, n), P(i, j + 1, n)); // top
    b.face(P(i, 0, j), P(i + 1, 0, j), P(i + 1, 0, j + 1), P(i, 0, j + 1)); // front (−y)
    b.face(P(i, n, j), P(i, n, j + 1), P(i + 1, n, j + 1), P(i + 1, n, j)); // back
    b.face(P(0, i, j), P(0, i, j + 1), P(0, i + 1, j + 1), P(0, i + 1, j)); // left (−x)
    b.face(P(n, i, j), P(n, i + 1, j), P(n, i + 1, j + 1), P(n, i, j + 1)); // right
  }
  // Fix orientation for negative sizes (mirrored box).
  if (l * w * h < 0) b.faces.forEach((f) => f.reverse());
  return b.done();
};

/**
 * Surface of revolution about Z: `rings` are (radius, z) pairs from bottom to
 * top, `segs` around. A zero radius closes to a single pole vertex.
 */
export const latheCage = (rings: [number, number][], segs: number, phase = 0): SubdCage => {
  const b = new CageBuilder();
  const id = (r: number, z: number, k: number) => {
    if (Math.abs(r) < 1e-12) return b.v(0, 0, z);
    const a = phase + ((k % segs) * Math.PI * 2) / segs;
    return b.v(r * Math.cos(a), r * Math.sin(a), z);
  };
  for (let i = 0; i < rings.length - 1; i++) {
    const [r0, z0] = rings[i]!, [r1, z1] = rings[i + 1]!;
    for (let k = 0; k < segs; k++) b.face(id(r0, z0, k), id(r0, z0, k + 1), id(r1, z1, k + 1), id(r1, z1, k));
  }
  return b.done();
};

/** Cylinder / cone / frustum cage, with radial cap rings so smoothing keeps flat-ish ends. */
export const frustumCage = (r0: number, r1: number, h: number, segs = 8, rows = 3): SubdCage => {
  const rings: [number, number][] = [[0, 0], [r0 / 2, 0]];
  for (let i = 0; i <= rows; i++) rings.push([r0 + ((r1 - r0) * i) / rows, (h * i) / rows]);
  if (r1 > 1e-12) rings.push([r1 / 2, h], [0, h]);
  const c = latheCage(rings, segs);
  if (h < 0) c.faces.forEach((f) => f.reverse());
  return c;
};

export const sphereCage = (r: number, segs = 12, rows = 6): SubdCage =>
  latheCage(Array.from({ length: rows + 1 }, (_, i) => { const phi = -Math.PI / 2 + (i * Math.PI) / rows; return [r * Math.cos(phi), r * Math.sin(phi)] as [number, number]; }), segs);

export const torusCage = (R: number, t: number, segs = 12, tube = 8): SubdCage => {
  const b = new CageBuilder();
  const P = (i: number, j: number) => {
    const u = ((i % segs) * Math.PI * 2) / segs, w = ((j % tube) * Math.PI * 2) / tube;
    return b.v((R + t * Math.cos(w)) * Math.cos(u), (R + t * Math.cos(w)) * Math.sin(u), t * Math.sin(w));
  };
  for (let i = 0; i < segs; i++) for (let j = 0; j < tube; j++) b.face(P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1));
  return b.done();
};

/** Prism / pyramid / wedge from a bottom polygon and a top polygon (or apex), as one face per side. */
export const loftCage = (bottom: V[], top: V[] | V): SubdCage => {
  const b = new CageBuilder();
  const ids0 = bottom.map((p) => b.v(...p));
  const n = ids0.length;
  // Bottom faces down: reverse of CCW-from-above.
  b.face(...[...ids0].reverse());
  if (Array.isArray(top[0])) {
    const ids1 = (top as V[]).map((p) => b.v(...p));
    b.face(...ids1);
    for (let i = 0; i < n; i++) b.face(ids0[i]!, ids0[(i + 1) % n]!, ids1[(i + 1) % n]!, ids1[i]!);
  } else {
    const apex = b.v(...(top as V));
    for (let i = 0; i < n; i++) b.face(ids0[i]!, ids0[(i + 1) % n]!, apex);
  }
  return b.done();
};

/** Cage from any closed triangle mesh (coincident vertices merged). */
export const cageFromTriangles = (m: SolidMesh): SubdCage => {
  const b = new CageBuilder();
  const P = m.positions;
  const id = (i: number) => b.v(P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!);
  for (let i = 0; i < m.indices.length; i += 3) b.face(id(m.indices[i]!), id(m.indices[i + 1]!), id(m.indices[i + 2]!));
  return b.done();
};

/**
 * Cage from a grid of points (rows × columns), quads between neighbours.
 * `wrapCols`/`wrapRows` join the last column/row back to the first. Points
 * that coincide (on a revolution axis) are merged, so quads there become
 * triangles.
 */
export const gridCage = (pts: V[][], wrapCols: boolean, wrapRows: boolean): SubdCage => {
  const b = new CageBuilder();
  const ids = pts.map((row) => row.map((p) => b.v(...p)));
  const R = ids.length, C = ids[0]?.length ?? 0;
  for (let i = 0; i < (wrapRows ? R : R - 1); i++) {
    for (let j = 0; j < (wrapCols ? C : C - 1); j++) {
      const i1 = (i + 1) % R, j1 = (j + 1) % C;
      b.face(ids[i]![j]!, ids[i]![j1]!, ids[i1]![j1]!, ids[i1]![j]!);
    }
  }
  return b.done();
};
