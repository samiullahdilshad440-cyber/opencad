import { mat4ApplyDir, mat4ApplyPoint, mat4Det3, type Mat4 } from '../math/mat4';
import type { Vec3 } from '../math/vec';

/**
 * Starter 3D solid primitives (BOX, WEDGE, CYLINDER, CONE, SPHERE, PYRAMID, TORUS).
 *
 * They are stored parametrically (like AutoCAD's history-preserving primitives)
 * and meshed on demand. Booleans, EXTRUDE, REVOLVE… need a real B-rep kernel
 * (OpenCascade WASM, see docs/SPEC-ADDENDUM.md); this module is the display +
 * picking representation and stays valid once that lands.
 *
 * Local frame: the base sits on z = 0 and grows toward +z (height may be negative).
 */
export type SolidShape =
  | { kind: 'BOX'; length: number; width: number; height: number }
  | { kind: 'WEDGE'; length: number; width: number; height: number }
  | { kind: 'CYLINDER'; radius: number; height: number }
  | { kind: 'CONE'; radius: number; topRadius: number; height: number }
  | { kind: 'SPHERE'; radius: number }
  | { kind: 'PYRAMID'; sides: number; radius: number; topRadius: number; height: number; rotation: number }
  | { kind: 'TORUS'; radius: number; tubeRadius: number };

export interface SolidMesh {
  /** xyz triples. */
  positions: number[];
  normals: number[];
  /** Triangle indices, CCW seen from outside. */
  indices: number[];
  /** Display edges (feature edges + ISOLINES) as polylines of xyz triples. */
  edges: number[][];
}

export interface MeshOptions {
  /** Segments around a full circle (FACETRES-like). */
  segments?: number;
  /** ISOLINES sysvar: tessellation lines drawn on curved faces. */
  isolines?: number;
}

const TAU = Math.PI * 2;

class Builder {
  positions: number[] = [];
  normals: number[] = [];
  indices: number[] = [];
  edges: number[][] = [];

  vertex(p: Vec3, n: Vec3): number {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    return this.positions.length / 3 - 1;
  }

  /**
   * Flat convex polygon. Winding is fixed up so the normal points away from
   * `inside` (the solid's centroid) — all faceted primitives here are convex.
   */
  polygon(pts: Vec3[], inside: Vec3): void {
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      nx += (a.y - b.y) * (a.z + b.z);
      ny += (a.z - b.z) * (a.x + b.x);
      nz += (a.x - b.x) * (a.y + b.y);
      cx += a.x; cy += a.y; cz += a.z;
    }
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-15) return; // degenerate (zero-area) face
    let n = { x: nx / l, y: ny / l, z: nz / l };
    const c = { x: cx / pts.length, y: cy / pts.length, z: cz / pts.length };
    let ordered = pts;
    if ((c.x - inside.x) * n.x + (c.y - inside.y) * n.y + (c.z - inside.z) * n.z < 0) {
      ordered = [...pts].reverse();
      n = { x: -n.x, y: -n.y, z: -n.z };
    }
    const base = ordered.map((p) => this.vertex(p, n));
    for (let i = 1; i < base.length - 1; i++) this.indices.push(base[0]!, base[i]!, base[i + 1]!);
  }

  edge(pts: Vec3[], closed = false): void {
    const flat: number[] = [];
    for (const p of pts) flat.push(p.x, p.y, p.z);
    if (closed && pts.length) flat.push(pts[0]!.x, pts[0]!.y, pts[0]!.z);
    this.edges.push(flat);
  }

  /** Smooth parametric surface grid (rows × cols vertices), triangulated. */
  grid(rows: number, cols: number, f: (i: number, j: number) => { p: Vec3; n: Vec3 }, flip = false): void {
    const start = this.positions.length / 3;
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const v = f(i, j); this.vertex(v.p, v.n); }
    for (let i = 0; i < rows - 1; i++) {
      for (let j = 0; j < cols - 1; j++) {
        const a = start + i * cols + j, b = a + 1, c = a + cols, d = c + 1;
        // (row = "north", col = "east"): east × north faces outward unless flipped.
        if (flip) this.indices.push(a, c, b, b, c, d);
        else this.indices.push(a, b, c, b, d, c);
      }
    }
  }

  done(): SolidMesh { return { positions: this.positions, normals: this.normals, indices: this.indices, edges: this.edges }; }
}

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const circle = (r: number, z: number, n: number, phase = 0): Vec3[] =>
  Array.from({ length: n }, (_, k) => v(r * Math.cos(phase + (k * TAU) / n), r * Math.sin(phase + (k * TAU) / n), z));

const faceted = (b: Builder, bottom: Vec3[], top: Vec3[], inside: Vec3, apex: Vec3 | null): void => {
  b.polygon(bottom, inside);
  b.edge(bottom, true);
  const n = bottom.length;
  if (apex) {
    for (let i = 0; i < n; i++) { b.polygon([bottom[i]!, bottom[(i + 1) % n]!, apex], inside); b.edge([bottom[i]!, apex]); }
    return;
  }
  b.polygon(top, inside);
  b.edge(top, true);
  for (let i = 0; i < n; i++) {
    b.polygon([bottom[i]!, bottom[(i + 1) % n]!, top[(i + 1) % n]!, top[i]!], inside);
    b.edge([bottom[i]!, top[i]!]);
  }
};

/** Frustum of a cone (cylinder when r0 = r1, cone when r1 = 0). */
const revolvedFrustum = (b: Builder, r0: number, r1: number, h: number, segs: number, iso: number): void => {
  const sgn = h < 0 ? -1 : 1;
  // Side normal tilts by the slope: (h, r0 - r1) in the (radial, z) plane.
  const sl = Math.hypot(h, r0 - r1) || 1;
  const nr = (h * sgn) / sl, nz = ((r0 - r1) * sgn) / sl;
  b.grid(2, segs + 1, (i, j) => {
    const a = (j * TAU) / segs, r = i === 0 ? r0 : r1;
    const c = Math.cos(a), s = Math.sin(a);
    return { p: v(r * c, r * s, i === 0 ? 0 : h), n: v(nr * c, nr * s, nz) };
  }, sgn < 0);
  const inside = v(0, 0, h / 2);
  b.polygon(circle(r0, 0, segs), inside);
  b.edge(circle(r0, 0, segs), true);
  if (r1 > 1e-12) { b.polygon(circle(r1, h, segs), inside); b.edge(circle(r1, h, segs), true); }
  for (let k = 0; k < iso; k++) {
    const a = (k * TAU) / iso;
    b.edge([v(r0 * Math.cos(a), r0 * Math.sin(a), 0), v(r1 * Math.cos(a), r1 * Math.sin(a), h)]);
  }
};

export const solidMesh = (shape: SolidShape, opts: MeshOptions = {}): SolidMesh => {
  const segs = Math.max(8, Math.round(opts.segments ?? 48));
  const iso = Math.max(0, Math.round(opts.isolines ?? 4));
  const b = new Builder();
  switch (shape.kind) {
    case 'BOX': {
      const { length: l, width: w, height: h } = shape;
      const bottom = [v(0, 0, 0), v(l, 0, 0), v(l, w, 0), v(0, w, 0)];
      faceted(b, bottom, bottom.map((p) => v(p.x, p.y, h)), v(l / 2, w / 2, h / 2), null);
      break;
    }
    case 'WEDGE': {
      // Full height along x = 0, sloping down to the x = length edge.
      const { length: l, width: w, height: h } = shape;
      const inside = v(l / 3, w / 2, h / 3);
      const p0 = v(0, 0, 0), p1 = v(l, 0, 0), p2 = v(l, w, 0), p3 = v(0, w, 0), p4 = v(0, 0, h), p5 = v(0, w, h);
      b.polygon([p0, p1, p2, p3], inside);
      b.polygon([p0, p3, p5, p4], inside);
      b.polygon([p4, p5, p2, p1], inside);
      b.polygon([p0, p1, p4], inside);
      b.polygon([p3, p2, p5], inside);
      b.edge([p0, p1, p2, p3], true);
      b.edge([p0, p4]); b.edge([p3, p5]); b.edge([p4, p5]); b.edge([p4, p1]); b.edge([p5, p2]);
      break;
    }
    case 'CYLINDER': revolvedFrustum(b, shape.radius, shape.radius, shape.height, segs, iso); break;
    case 'CONE': revolvedFrustum(b, shape.radius, Math.max(0, shape.topRadius), shape.height, segs, iso); break;
    case 'PYRAMID': {
      const n = Math.max(3, Math.min(32, Math.round(shape.sides)));
      const bottom = circle(shape.radius, 0, n, shape.rotation);
      const apex = shape.topRadius > 1e-12 ? null : v(0, 0, shape.height);
      const top = apex ? [] : circle(shape.topRadius, shape.height, n, shape.rotation);
      faceted(b, bottom, top, v(0, 0, shape.height / 3), apex);
      break;
    }
    case 'SPHERE': {
      const r = shape.radius, rows = Math.max(6, Math.round(segs / 2));
      b.grid(rows + 1, segs + 1, (i, j) => {
        const phi = -Math.PI / 2 + (i * Math.PI) / rows, th = (j * TAU) / segs;
        const n = v(Math.cos(phi) * Math.cos(th), Math.cos(phi) * Math.sin(th), Math.sin(phi));
        return { p: v(n.x * r, n.y * r, n.z * r), n };
      });
      b.edge(circle(r, 0, segs), true); // equator
      for (let k = 0; k < iso; k++) {
        const th = (k * TAU) / iso;
        b.edge(Array.from({ length: rows + 1 }, (_, i) => {
          const phi = -Math.PI / 2 + (i * Math.PI) / rows;
          return v(r * Math.cos(phi) * Math.cos(th), r * Math.cos(phi) * Math.sin(th), r * Math.sin(phi));
        }));
      }
      break;
    }
    case 'TORUS': {
      const R = shape.radius, t = Math.abs(shape.tubeRadius), tubeSegs = Math.max(8, Math.round(segs / 2));
      b.grid(segs + 1, tubeSegs + 1, (i, j) => {
        const u = (i * TAU) / segs, w = (j * TAU) / tubeSegs;
        const n = v(Math.cos(w) * Math.cos(u), Math.cos(w) * Math.sin(u), Math.sin(w));
        return { p: v((R + t * Math.cos(w)) * Math.cos(u), (R + t * Math.cos(w)) * Math.sin(u), t * Math.sin(w)), n };
      }, true);
      for (const w of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) b.edge(circle(R + t * Math.cos(w), t * Math.sin(w), segs), true);
      for (let k = 0; k < iso; k++) {
        const u = (k * TAU) / iso;
        b.edge(Array.from({ length: tubeSegs }, (_, j) => {
          const w = (j * TAU) / tubeSegs;
          return v((R + t * Math.cos(w)) * Math.cos(u), (R + t * Math.cos(w)) * Math.sin(u), t * Math.sin(w));
        }), true);
      }
      break;
    }
  }
  return b.done();
};

/** Mesh in world coordinates (positions + normals transformed; winding fixed for mirrors). */
export const transformMesh = (m: SolidMesh, matrix: Mat4): SolidMesh => {
  const positions: number[] = [], normals: number[] = [];
  for (let i = 0; i < m.positions.length; i += 3) {
    const p = mat4ApplyPoint(matrix, m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!);
    positions.push(p.x, p.y, p.z);
    // Similarity transforms only: the linear part times a scalar preserves normals' directions.
    const n = mat4ApplyDir(matrix, m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!);
    const l = Math.hypot(n.x, n.y, n.z) || 1;
    normals.push(n.x / l, n.y / l, n.z / l);
  }
  let indices = m.indices;
  if (mat4Det3(matrix) < 0) {
    indices = [];
    for (let i = 0; i < m.indices.length; i += 3) indices.push(m.indices[i]!, m.indices[i + 2]!, m.indices[i + 1]!);
  }
  const edges = m.edges.map((poly) => {
    const out: number[] = [];
    for (let i = 0; i < poly.length; i += 3) {
      const p = mat4ApplyPoint(matrix, poly[i]!, poly[i + 1]!, poly[i + 2]!);
      out.push(p.x, p.y, p.z);
    }
    return out;
  });
  return { positions, normals, indices, edges };
};

/** Signed volume by the divergence theorem (positive for an outward-wound closed mesh). */
export const meshVolume = (m: SolidMesh): number => {
  let vol = 0;
  const P = m.positions;
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = m.indices[i]! * 3, b = m.indices[i + 1]! * 3, c = m.indices[i + 2]! * 3;
    vol += P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!)
      - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!)
      + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!);
  }
  return vol / 6;
};

/** Exact analytic volume of a primitive (for MASSPROP-style readouts and tests). */
export const shapeVolume = (s: SolidShape): number => {
  switch (s.kind) {
    case 'BOX': return Math.abs(s.length * s.width * s.height);
    case 'WEDGE': return Math.abs(s.length * s.width * s.height) / 2;
    case 'CYLINDER': return Math.PI * s.radius ** 2 * Math.abs(s.height);
    case 'CONE': return (Math.PI * Math.abs(s.height) * (s.radius ** 2 + s.radius * s.topRadius + s.topRadius ** 2)) / 3;
    case 'SPHERE': return (4 / 3) * Math.PI * s.radius ** 3;
    case 'PYRAMID': {
      const area = (r: number) => (s.sides * r * r * Math.sin(TAU / s.sides)) / 2;
      const a0 = area(s.radius), a1 = area(s.topRadius);
      return (Math.abs(s.height) * (a0 + a1 + Math.sqrt(a0 * a1))) / 3;
    }
    case 'TORUS': return 2 * Math.PI ** 2 * s.radius * s.tubeRadius ** 2;
  }
};
