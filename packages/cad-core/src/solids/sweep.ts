import type { Vec2, Vec3 } from '../math/vec';
import { meshVolume, normalizeProfile, polygonArea, triangulate, type SolidMesh } from './mesh';

/**
 * Ring-based solids: a closed CCW profile placed at a sequence of frames
 * ("rings"). REVOLVE, SWEEP and LOFT all reduce to this. Ring k's points must
 * correspond one-to-one with the profile's vertices, placed so that the
 * profile's local x × y axis points along the path (the direction of
 * increasing k); then side quads and caps wind consistently outward.
 */

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const crossV = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a.x, a.y, a.z); return l < 1e-20 ? { x: 0, y: 0, z: 0 } : { x: a.x / l, y: a.y / l, z: a.z / l }; };
const dotV = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const CREASE = Math.cos((30 * Math.PI) / 180);

export interface RingOptions {
  /** Path closes on itself (no caps; last ring connects back to the first). */
  closed: boolean;
  /** The 2D profile (CCW) used to triangulate the end caps. */
  profile: Vec2[];
  /** Extra isoline rings drawn on closed sweeps (ISOLINES). */
  isolines?: number;
}

export const ringSolid = (rings: Vec3[][], opts: RingOptions): SolidMesh => {
  const n = opts.profile.length;
  const R = rings.length;
  const K = opts.closed ? R : R - 1; // quads along the path
  const ring = (k: number) => rings[((k % R) + R) % R]!;
  const positions: number[] = [], normals: number[] = [], indices: number[] = [], edges: number[][] = [];

  // Quad normals: qn[k][i] for the quad between rings k, k+1 and profile edge i.
  const qn: Vec3[][] = [];
  for (let k = 0; k < K; k++) {
    const row: Vec3[] = [];
    const A = ring(k), B = ring(k + 1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      // Newell normal of quad (A[i], A[j], B[j], B[i]).
      const q = [A[i]!, A[j]!, B[j]!, B[i]!];
      let nx = 0, ny = 0, nz = 0;
      for (let t = 0; t < 4; t++) {
        const a = q[t]!, b = q[(t + 1) % 4]!;
        nx += (a.y - b.y) * (a.z + b.z); ny += (a.z - b.z) * (a.x + b.x); nz += (a.x - b.x) * (a.y + b.y);
      }
      row.push(norm({ x: nx, y: ny, z: nz }));
    }
    qn.push(row);
  }
  const quadN = (k: number, i: number): Vec3 | null => {
    if (opts.closed) k = ((k % K) + K) % K; else if (k < 0 || k >= K) return null;
    return qn[k]![((i % n) + n) % n]!;
  };

  // Side quads; vertex normals average the neighbouring quads that bend less than 30°.
  for (let k = 0; k < K; k++) {
    const A = ring(k), B = ring(k + 1);
    for (let i = 0; i < n; i++) {
      const own = qn[k]![i]!;
      if (own.x === 0 && own.y === 0 && own.z === 0) continue; // degenerate (point on a revolve axis)
      const j = (i + 1) % n;
      const corner = (r: number, pj: number, p: Vec3) => {
        let s = { x: 0, y: 0, z: 0 };
        for (const kk of [r - 1, r]) for (const ii of [pj - 1, pj]) {
          const m = quadN(kk, ii);
          if (m && dotV(m, own) >= CREASE) s = { x: s.x + m.x, y: s.y + m.y, z: s.z + m.z };
        }
        const nn = norm(s);
        positions.push(p.x, p.y, p.z);
        normals.push(nn.x, nn.y, nn.z);
        return positions.length / 3 - 1;
      };
      const a = corner(k, i, A[i]!), b = corner(k, j, A[j]!), c = corner(k + 1, j, B[j]!), d = corner(k + 1, i, B[i]!);
      indices.push(a, b, c, a, c, d);
    }
  }

  // End caps.
  if (!opts.closed) {
    const tris = triangulate(opts.profile);
    for (const [k, rev] of [[0, true], [R - 1, false]] as const) {
      const pts = ring(k);
      const tri0 = rev ? [tris[0]!, tris[2]!, tris[1]!] : [tris[0]!, tris[1]!, tris[2]!];
      const nn = tris.length ? norm(crossV(sub(pts[tri0[1]!]!, pts[tri0[0]!]!), sub(pts[tri0[2]!]!, pts[tri0[0]!]!))) : { x: 0, y: 0, z: 1 };
      const base = positions.length / 3;
      for (const p of pts) { positions.push(p.x, p.y, p.z); normals.push(nn.x, nn.y, nn.z); }
      for (let t = 0; t < tris.length; t += 3) {
        if (rev) indices.push(base + tris[t]!, base + tris[t + 2]!, base + tris[t + 1]!);
        else indices.push(base + tris[t]!, base + tris[t + 1]!, base + tris[t + 2]!);
      }
      edges.push(flat([...pts, pts[0]!]));
    }
  }

  // Lines along the path at profile creases; rings at path creases.
  for (let i = 0; i < n; i++) {
    const a = quadN(0, i - 1), b = quadN(0, i);
    if (a && b && dotV(a, b) >= CREASE) continue;
    const line: Vec3[] = [];
    for (let k = 0; k < R; k++) line.push(ring(k)[i]!);
    if (opts.closed) line.push(ring(0)[i]!);
    edges.push(flat(line));
  }
  for (let k = opts.closed ? 0 : 1; k < (opts.closed ? R : R - 1); k++) {
    const crease = Array.from({ length: n }, (_, i) => {
      const a = quadN(k - 1, i), b = quadN(k, i);
      return !!a && !!b && dotV(a, b) < CREASE;
    }).some(Boolean);
    if (crease) edges.push(flat([...ring(k), ring(k)[0]!]));
  }
  if (opts.closed && opts.isolines) {
    for (let t = 0; t < opts.isolines; t++) {
      const k = Math.round((t * R) / opts.isolines) % R;
      edges.push(flat([...ring(k), ring(k)[0]!]));
    }
  }

  const mesh: SolidMesh = { positions, normals, indices, edges };
  if (meshVolume(mesh) < 0) {
    for (let t = 0; t < indices.length; t += 3) { const x = indices[t + 1]!; indices[t + 1] = indices[t + 2]!; indices[t + 2] = x; }
    for (let t = 0; t < normals.length; t++) normals[t] = -normals[t]!;
  }
  return mesh;
};

const flat = (pts: Vec3[]) => pts.flatMap((p) => [p.x, p.y, p.z]);

/**
 * REVOLVE: profile in the XY plane around the axis through `a` with unit
 * direction `u` (also in XY), by `angle` radians (sign = direction).
 * Returns null when the profile crosses the axis.
 */
export const revolveMesh = (profile: Vec2[], a: Vec2, u: Vec2, angle: number, z0: number, segments = 48, isolines = 4): SolidMesh | null => {
  // Profile in (along-axis, signed radial) coordinates; rotation follows the right-hand rule about u.
  const pts = normalizeProfile(profile.map((p) => ({ x: (p.x - a.x) * u.x + (p.y - a.y) * u.y, y: u.x * (p.y - a.y) - u.y * (p.x - a.x) })));
  const size = Math.max(1e-12, ...pts.map((p) => Math.abs(p.x) + Math.abs(p.y)));
  const tol = 1e-9 * size;
  if (pts.some((p) => p.y > tol) && pts.some((p) => p.y < -tol)) return null;
  if (pts.length < 3 || Math.abs(polygonArea(pts)) < tol * size) return null;
  const full = Math.abs(Math.abs(angle) - 2 * Math.PI) < 1e-9;
  const steps = Math.max(4, Math.ceil((segments * Math.abs(angle)) / (2 * Math.PI)));
  const nrm = { x: -u.y, y: u.x };
  const rings: Vec3[][] = [];
  for (let k = 0; k < (full ? steps : steps + 1); k++) {
    const th = (angle * k) / steps;
    const c = Math.cos(th), s = Math.sin(th);
    rings.push(pts.map((p) => ({ x: a.x + u.x * p.x + nrm.x * p.y * c, y: a.y + u.y * p.x + nrm.y * p.y * c, z: z0 + p.y * s })));
  }
  return ringSolid(rings, { closed: full, profile: pts, isolines: full ? isolines : 0 });
};

/** Resample a closed polygon to `n` points by arc length, starting at its point furthest along +x from the centroid. */
export const resampleLoop = (poly: Vec2[], n: number): Vec2[] => {
  const p = normalizeProfile(poly);
  let cx = 0, cy = 0;
  for (const q of p) { cx += q.x; cy += q.y; }
  cx /= p.length; cy /= p.length;
  // Start at the vertex with the smallest |angle| from the centroid (consistent seam between sections).
  let start = 0, best = Infinity;
  p.forEach((q, i) => { const a = Math.abs(Math.atan2(q.y - cy, q.x - cx)); if (a < best - 1e-9) { best = a; start = i; } });
  const ring = [...p.slice(start), ...p.slice(0, start)];
  const lens: number[] = [0];
  for (let i = 0; i < ring.length; i++) { const a = ring[i]!, b = ring[(i + 1) % ring.length]!; lens.push(lens[i]! + Math.hypot(b.x - a.x, b.y - a.y)); }
  const L = lens[lens.length - 1]!;
  const out: Vec2[] = [];
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const d = (k * L) / n;
    while (seg < ring.length - 1 && lens[seg + 1]! < d) seg++;
    const a = ring[seg]!, b = ring[(seg + 1) % ring.length]!;
    const t = (d - lens[seg]!) / (lens[seg + 1]! - lens[seg]! || 1);
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
};

/** LOFT through closed sections, each lifted to its own z (sections in XY, spaced along +Z). */
export const loftMesh = (sections: { pts: Vec2[]; z: number }[], samples = 64): SolidMesh | null => {
  if (sections.length < 2) return null;
  // Corner-preserving sampling: all-polygon sections with the same vertex count loft vertex-to-vertex.
  const norm0 = sections.map((s) => normalizeProfile(s.pts));
  const same = norm0.every((p) => p.length === norm0[0]!.length) && norm0[0]!.length <= 16;
  const rings2 = same ? norm0.map(alignStart) : sections.map((s) => resampleLoop(s.pts, samples));
  const sorted = sections.map((s, i) => ({ z: s.z, pts: rings2[i]! }));
  const rings: Vec3[][] = sorted.map((s) => s.pts.map((p) => ({ x: p.x, y: p.y, z: s.z })));
  return ringSolid(rings, { closed: false, profile: sorted[0]!.pts });
};

/** Rotate a CCW polygon so it starts at its vertex closest to +x from the centroid. */
const alignStart = (p: Vec2[]): Vec2[] => {
  let cx = 0, cy = 0;
  for (const q of p) { cx += q.x; cy += q.y; }
  cx /= p.length; cy /= p.length;
  let start = 0, best = Infinity;
  p.forEach((q, i) => { const a = Math.abs(Math.atan2(q.y - cy, q.x - cx)); if (a < best - 1e-9) { best = a; start = i; } });
  return [...p.slice(start), ...p.slice(0, start)];
};

/**
 * SWEEP: the profile (XY, taken relative to its centroid) stood up
 * perpendicular to a planar path and carried along it. Path samples carry
 * their tangents; corners are mitred.
 */
export const sweepMesh = (profile: Vec2[], path: { p: Vec2; t: Vec2; miter?: number }[], closed: boolean, z0: number, isolines = 4): SolidMesh | null => {
  const pts0 = normalizeProfile(profile);
  if (pts0.length < 3 || path.length < 2) return null;
  let cx = 0, cy = 0;
  for (const q of pts0) { cx += q.x; cy += q.y; }
  cx /= pts0.length; cy /= pts0.length;
  const pts = pts0.map((q) => ({ x: q.x - cx, y: q.y - cy }));
  const rings = path.map(({ p, t, miter }) => {
    const nx = -t.y, ny = t.x, s = miter ?? 1;
    return pts.map((q) => ({ x: p.x + nx * q.x * s, y: p.y + ny * q.x * s, z: z0 + q.y }));
  });
  return ringSolid(rings, { closed, profile: pts, isolines: closed ? isolines : 0 });
};
