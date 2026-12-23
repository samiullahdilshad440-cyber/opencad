import type { CadDocument } from '../document/CadDocument';
import { toPrims } from '../entities/geometry';
import { loopPoints, pointInRing, ringArea } from '../entities/hatch';
import type { CadEntity, PolylineVertex } from '../entities/types';
import { normAngle, TAU } from '../math/angle';
import { arcPrim, circlePrim, intersect, ray, segment, type Prim } from '../math/primitives';
import type { Vec2 } from '../math/vec';
import { entityPath, segEnd, segLength, segProject, segReverse, segSlice, segStart, segTangentAt, type Seg } from './path';

/**
 * Boundary detection for HATCH, GRADIENT and BOUNDARY "pick internal point".
 * Every visible curve is split at its intersections into a planar graph;
 * the face containing the point is traced by always taking the sharpest
 * left turn. Closed groups of curves lying inside that face become islands.
 */

const segPrim = (s: Seg): Prim => {
  if (s.kind === 'line') return segment(s.a, s.b);
  if (Math.abs(s.sweep) >= TAU - 1e-9) return circlePrim(s.c, s.r);
  const [a0, a1] = s.sweep > 0 ? [s.a0, s.a0 + s.sweep] : [s.a0 + s.sweep, s.a0];
  return arcPrim(s.c, s.r, normAngle(a0), normAngle(a1));
};

const segBox = (s: Seg) => {
  if (s.kind === 'arc') return { minX: s.c.x - s.r, minY: s.c.y - s.r, maxX: s.c.x + s.r, maxY: s.c.y + s.r };
  return { minX: Math.min(s.a.x, s.b.x), minY: Math.min(s.a.y, s.b.y), maxX: Math.max(s.a.x, s.b.x), maxY: Math.max(s.a.y, s.b.y) };
};

/** Curves of an entity as segments (ellipses as chords). */
const entitySegs = (e: CadEntity): Seg[] => {
  const p = entityPath(e);
  if (p) return p.segs;
  if (e.type === 'ELLIPSE') return toPrims(e).flatMap((q) => (q.kind === 'line' ? [{ kind: 'line' as const, a: q.p, b: { x: q.p.x + q.d.x, y: q.p.y + q.d.y } }] : []));
  return [];
};

interface HalfEdge { from: number; to: number; seg: Seg; twin: HalfEdge | null; comp: number; dead: boolean }

/** Convert traced segments into a closed bulge loop. */
export const segsToLoop = (segs: Seg[]): PolylineVertex[] => {
  const out: PolylineVertex[] = [];
  for (const s of segs) {
    if (s.kind === 'arc' && Math.abs(s.sweep) > Math.PI * 1.5) {
      // A bulge can't hold a near-full circle: split it.
      const L = segLength(s);
      for (const h of [segSlice(s, 0, L / 2), segSlice(s, L / 2, L)]) out.push({ ...segStart(h), bulge: h.kind === 'arc' ? Math.tan(h.sweep / 4) : 0 });
    } else out.push({ ...segStart(s), bulge: s.kind === 'arc' ? Math.tan(s.sweep / 4) : 0 });
  }
  return out;
};

export interface BoundaryOptions {
  /** Detect islands inside the boundary (AutoCAD's default "Normal" island detection). */
  islands?: boolean;
  /** Restrict the search to these entities (default: every visible curve). */
  entities?: Iterable<CadEntity>;
}

/** Closed loops around `p` (outer boundary first, then islands), or null when `p` is not enclosed. */
export const findBoundary = (doc: CadDocument, p: Vec2, opts: BoundaryOptions = {}): PolylineVertex[][] | null => {
  const source = opts.entities ?? [...doc.entities.values()].filter((e) => doc.isVisible(e));
  const segs: Seg[] = [];
  for (const e of source) {
    if (e.type === 'TEXT' || e.type === 'POINT' || e.type === '3DSOLID' || e.type === 'HATCH' || e.type === 'RAY' || e.type === 'XLINE') continue;
    for (const s of entitySegs(e)) if (segLength(s) > 1e-12) segs.push(s);
  }
  if (!segs.length) return null;

  // Tolerance from the drawing size.
  let ext = 0;
  const boxes = segs.map(segBox);
  for (const b of boxes) ext = Math.max(ext, Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY), b.maxX - b.minX, b.maxY - b.minY);
  const tol = Math.max(1e-9, ext * 1e-9);

  // Split points: sweep-and-prune on x, then exact intersections.
  const cuts: number[][] = segs.map(() => []);
  const prims = segs.map(segPrim);
  const order = segs.map((_, i) => i).sort((a, b) => boxes[a]!.minX - boxes[b]!.minX);
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi]!, bi = boxes[i]!;
    for (let oj = oi + 1; oj < order.length; oj++) {
      const j = order[oj]!, bj = boxes[j]!;
      if (bj.minX > bi.maxX + tol) break;
      if (bj.minY > bi.maxY + tol || bj.maxY < bi.minY - tol) continue;
      for (const q of intersect(prims[i]!, prims[j]!)) {
        cuts[i]!.push(segProject(segs[i]!, q).d);
        cuts[j]!.push(segProject(segs[j]!, q).d);
      }
    }
  }

  // Vertices merged on a hash grid.
  const verts: Vec2[] = [];
  const grid = new Map<string, number[]>();
  const cell = tol * 1000;
  const vid = (q: Vec2): number => {
    const cx = Math.floor(q.x / cell), cy = Math.floor(q.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const k of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        if (Math.abs(verts[k]!.x - q.x) <= cell && Math.abs(verts[k]!.y - q.y) <= cell) return k;
      }
    }
    verts.push(q);
    const key = `${cx},${cy}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(verts.length - 1);
    return verts.length - 1;
  };

  const out: HalfEdge[][] = [];
  const edges: HalfEdge[] = [];
  segs.forEach((s, i) => {
    const L = segLength(s);
    const ds = [0, ...cuts[i]!.filter((d) => d > cell && d < L - cell), L].sort((a, b) => a - b);
    for (let k = 0; k + 1 < ds.length; k++) {
      if (ds[k + 1]! - ds[k]! <= cell) continue;
      const piece = segSlice(s, ds[k]!, ds[k + 1]!);
      const u = vid(segStart(piece)), v = vid(segEnd(piece));
      if (u === v && piece.kind === 'line') continue;
      const h: HalfEdge = { from: u, to: v, seg: piece, twin: null, comp: -1, dead: false };
      const t: HalfEdge = { from: v, to: u, seg: segReverse(piece), twin: h, comp: -1, dead: false };
      h.twin = t;
      edges.push(h, t);
      (out[u] ??= []).push(h);
      (out[v] ??= []).push(t);
    }
  });

  // Prune dangling edges: they can't bound a face.
  const degree = (v: number) => (out[v] ?? []).filter((h) => !h.dead).length;
  const stack = verts.map((_, i) => i).filter((v) => degree(v) === 1);
  while (stack.length) {
    const v = stack.pop()!;
    const h = (out[v] ?? []).find((x) => !x.dead);
    if (!h || degree(v) !== 1) continue;
    h.dead = h.twin!.dead = true;
    if (degree(h.to) === 1) stack.push(h.to);
  }
  const live = edges.filter((h) => !h.dead);
  if (!live.length) return null;

  // Connected components (for islands).
  let comps = 0;
  for (const h of live) {
    if (h.comp >= 0) continue;
    const todo = [h.from];
    const c = comps++;
    while (todo.length) {
      const v = todo.pop()!;
      for (const x of out[v] ?? []) if (!x.dead && x.comp < 0) { x.comp = x.twin!.comp = c; todo.push(x.to); }
    }
  }

  const tangentAt = (s: Seg, q: Vec2) => segTangentAt(s, segProject(s, q).d);

  /** Trace the face to the left of half-edge h0. */
  const trace = (h0: HalfEdge): Seg[] | null => {
    const loop: Seg[] = [];
    let h = h0;
    for (let guard = 0; guard <= live.length; guard++) {
      loop.push(h.seg);
      const back = segTangentAt(h.seg, segLength(h.seg)) + Math.PI;
      let best: HalfEdge | null = null, bestTurn = -1;
      for (const x of out[h.to] ?? []) {
        if (x.dead || x === h.twin) continue;
        const turn = normAngle(segTangentAt(x.seg, 0) - back);
        if (turn > bestTurn) { bestTurn = turn; best = x; }
      }
      h = best ?? h.twin!;
      if (h === h0) return loop;
    }
    return null;
  };

  /** First edge hit by a ray from q, oriented so that q is on its left. */
  const firstHit = (q: Vec2, pool: HalfEdge[]): HalfEdge | null => {
    // A slightly skewed ray avoids grazing vertices and horizontal edges.
    const dir = { x: 1, y: 0.000123457 };
    const r = ray(q, dir);
    let best: HalfEdge | null = null, bestT = Infinity, bestPt: Vec2 | null = null;
    for (const h of pool) {
      if (h.dead) continue;
      for (const hit of intersect(r, segPrim(h.seg))) {
        const t = (hit.x - q.x) * dir.x + (hit.y - q.y) * dir.y;
        if (t > tol && t < bestT) { bestT = t; best = h; bestPt = hit; }
      }
    }
    if (!best || !bestPt) return null;
    const a = tangentAt(best.seg, bestPt);
    // q left of the edge direction ⇔ cross(t, q - hit) > 0.
    const crossV = Math.cos(a) * (q.y - bestPt.y) - Math.sin(a) * (q.x - bestPt.x);
    return crossV > 0 ? best : best.twin;
  };

  const ringOf = (loop: Seg[]) => loopPoints(segsToLoop(loop), tol * 1e4);

  const startEdge = firstHit(p, live);
  if (!startEdge) return null;
  const outer = trace(startEdge);
  if (!outer) return null;
  const outerRing = ringOf(outer);
  // A clockwise trace is the outside of a closed shape: p is not enclosed.
  if (ringArea(outerRing) <= 0 || !pointInRing(p, outerRing)) return null;
  const loops = [segsToLoop(outer)];

  if (opts.islands !== false) {
    const outerComps = new Set<number>();
    for (const s of outer) {
      const h = live.find((x) => x.seg === s);
      if (h) outerComps.add(h.comp);
    }
    for (let c = 0; c < comps; c++) {
      if (outerComps.has(c)) continue;
      const pool = live.filter((h) => h.comp === c);
      const vs = [...new Set(pool.map((h) => h.from))];
      if (!vs.every((v) => pointInRing(verts[v]!, outerRing))) continue;
      // Outline of the island: trace from just left of its leftmost vertex.
      const left = vs.reduce((m, v) => (verts[v]!.x < verts[m]!.x ? v : m), vs[0]!);
      const q = { x: verts[left]!.x - Math.max(tol * 1e3, 1e-6), y: verts[left]!.y };
      const h = firstHit(q, pool);
      const island = h && trace(h);
      if (island) loops.push(segsToLoop(island));
    }
  }
  return loops;
};
