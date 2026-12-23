import type { CadDocument } from '../document/CadDocument';
import { ellipsePoint, toPrims } from '../entities/geometry';
import type { CadEntity, Handle, PolylineEntity } from '../entities/types';
import { bboxAround } from '../math/bbox';
import {
  arcEndPoint, arcMidPoint, arcStartPoint, closestPoint, intersect, lineAt, lineParam, perpendicularFeet,
  quadrantPoints, tangentPoints, xline, type Prim,
} from '../math/primitives';
import { dist, normalize, sub, type Vec2 } from '../math/vec';

/** OSMODE bit values (AutoCAD-compatible where AutoCAD defines them). */
export const OsnapMode = {
  NONE: 0,
  END: 1,
  MID: 2,
  CEN: 4,
  NOD: 8,
  QUA: 16,
  INT: 32,
  INS: 64,
  PER: 128,
  TAN: 256,
  NEA: 512,
  /** OSMODE 1024 = "Quick"/off flag in AutoCAD; kept reserved. */
  APP: 2048,
  EXT: 4096,
  PAR: 8192,
  /** Geometric center — OpenCAD extension bit (AutoCAD stores this outside OSMODE). */
  GCE: 16384,
} as const;
export type OsnapModeName = Exclude<keyof typeof OsnapMode, 'NONE'>;

/** Typed overrides accepted at any point prompt ("END", "MID", "NON"…). */
export const OSNAP_OVERRIDES: Record<string, number> = {
  END: OsnapMode.END, ENDP: OsnapMode.END, MID: OsnapMode.MID, CEN: OsnapMode.CEN, GCE: OsnapMode.GCE,
  NOD: OsnapMode.NOD, QUA: OsnapMode.QUA, INT: OsnapMode.INT, APP: OsnapMode.APP, EXT: OsnapMode.EXT,
  INS: OsnapMode.INS, PER: OsnapMode.PER, TAN: OsnapMode.TAN, NEA: OsnapMode.NEA, PAR: OsnapMode.PAR,
  NON: OsnapMode.NONE, NONE: OsnapMode.NONE,
};

export interface SnapCandidate {
  point: Vec2;
  mode: OsnapModeName;
  handle: Handle;
  /** Second entity for intersections. */
  other?: Handle;
  /** Distance from cursor in world units. */
  distance: number;
}

export interface OsnapQuery {
  cursor: Vec2;
  /** Aperture radius in WORLD units (screen px × world-per-px, computed by the view). */
  aperture: number;
  /** Bitmask of OsnapMode values. */
  modes: number;
  /** Previous point of the active command (needed by PER, TAN, PAR). */
  lastPoint?: Vec2;
  /** Line acquired by hovering for PAR (parallel) tracking. */
  parallelTo?: Handle;
  /**
   * Entities "acquired" by pausing over them (AutoCAD's small + marker).
   * EXT tracks along these even when the cursor is far from the object itself.
   */
  acquired?: Handle[];
  /** Max candidate entities examined for INT (keeps worst case bounded in dense areas). */
  maxIntersectionEntities?: number;
}

/**
 * Lower number wins on equal distance. Mirrors AutoCAD's preference of
 * precise geometric points over Nearest.
 */
const PRIORITY: Record<OsnapModeName, number> = {
  END: 0, INT: 1, MID: 2, CEN: 3, NOD: 3, QUA: 4, INS: 4, GCE: 5, PER: 6, TAN: 6, APP: 7, EXT: 8, PAR: 9, NEA: 10,
};

const has = (mask: number, m: number) => (mask & m) !== 0;

/**
 * Object-snap resolver. Queries the R-tree with the aperture box (O(log N + K)),
 * generates candidate points per enabled mode, and returns them ranked.
 * `resolveOsnap` returns the winner; `collectOsnaps` returns all for Tab-cycling.
 */
export const collectOsnaps = (doc: CadDocument, q: OsnapQuery): SnapCandidate[] => {
  if (q.modes === OsnapMode.NONE) return [];
  const { cursor, aperture, modes } = q;
  const ents = doc.queryVisible(bboxAround(cursor, aperture));
  const out: SnapCandidate[] = [];
  const push = (point: Vec2, mode: OsnapModeName, handle: Handle, other?: Handle) => {
    const d = dist(point, cursor);
    if (d <= aperture) out.push({ point, mode, handle, distance: d, ...(other && { other }) });
  };

  const primsOf = new Map<Handle, Prim[]>();
  const nearEnts: CadEntity[] = [];
  for (const e of ents) {
    const prims = toPrims(e);
    primsOf.set(e.handle, prims);
    // Entity is "hovered" if the cursor is within aperture of its geometry.
    const hovered = prims.some((p) => dist(closestPoint(p, cursor), cursor) <= aperture) ||
      (e.type === 'POINT' && dist(e.position, cursor) <= aperture) || e.type === 'TEXT';
    if (hovered) nearEnts.push(e);
  }

  for (const e of nearEnts) {
    const prims = primsOf.get(e.handle)!;
    const h = e.handle;

    if (has(modes, OsnapMode.NOD) && e.type === 'POINT') push(e.position, 'NOD', h);
    if (has(modes, OsnapMode.INS) && (e.type === 'TEXT' || e.type === 'INSERT')) push(e.position, 'INS', h);

    if (has(modes, OsnapMode.END)) {
      if (e.type === 'LWPOLYLINE') for (const v of e.vertices) push(v, 'END', h);
      else if (e.type === 'ELLIPSE') {
        if (Math.abs(e.endParam - e.startParam) % (2 * Math.PI) > 1e-9) {
          push(ellipsePoint(e, e.startParam), 'END', h);
          push(ellipsePoint(e, e.endParam), 'END', h);
        }
      } else {
        for (const p of prims) {
          if (p.kind === 'line') {
            if (Number.isFinite(p.t0)) push(lineAt(p, p.t0), 'END', h);
            if (Number.isFinite(p.t1)) push(lineAt(p, p.t1), 'END', h);
          } else if (!p.full) { push(arcStartPoint(p), 'END', h); push(arcEndPoint(p), 'END', h); }
        }
      }
    }

    if (has(modes, OsnapMode.MID) && e.type !== 'ELLIPSE') {
      for (const p of prims) {
        if (p.kind === 'line' && Number.isFinite(p.t0) && Number.isFinite(p.t1)) push(lineAt(p, (p.t0 + p.t1) / 2), 'MID', h);
        else if (p.kind === 'arc' && !p.full) push(arcMidPoint(p), 'MID', h);
      }
    }

    if (has(modes, OsnapMode.CEN)) {
      // Center is offered while hovering the curve, even though the center itself is far away.
      if (e.type === 'ELLIPSE') out.push({ point: e.center, mode: 'CEN', handle: h, distance: dist(e.center, cursor) });
      for (const p of prims) {
        if (p.kind === 'arc' && dist(closestPoint(p, cursor), cursor) <= aperture) {
          out.push({ point: p.c, mode: 'CEN', handle: h, distance: Math.max(dist(p.c, cursor), aperture * 0.5) });
        }
      }
    }

    if (has(modes, OsnapMode.GCE) && e.type === 'LWPOLYLINE' && e.closed) {
      const g = polygonCentroid(e);
      if (g) out.push({ point: g, mode: 'GCE', handle: h, distance: Math.max(dist(g, cursor), aperture * 0.5) });
    }

    if (has(modes, OsnapMode.QUA)) {
      if (e.type === 'ELLIPSE') {
        for (const t of [0, Math.PI / 2, Math.PI, 1.5 * Math.PI]) push(ellipsePoint(e, t), 'QUA', h);
      } else for (const p of prims) if (p.kind === 'arc') for (const qp of quadrantPoints(p)) push(qp, 'QUA', h);
    }

    if (q.lastPoint) {
      if (has(modes, OsnapMode.PER)) for (const p of prims) for (const f of perpendicularFeet(p, q.lastPoint)) push(f, 'PER', h);
      if (has(modes, OsnapMode.TAN)) for (const p of prims) for (const t of tangentPoints(p, q.lastPoint)) push(t, 'TAN', h);
    }

    if (has(modes, OsnapMode.NEA)) {
      let best: Vec2 | null = null;
      for (const p of prims) {
        const c = closestPoint(p, cursor);
        if (!best || dist(c, cursor) < dist(best, cursor)) best = c;
      }
      if (best) push(best, 'NEA', h);
    }
  }

  if (has(modes, OsnapMode.EXT)) {
    // Extension: cursor near the infinite continuation of an acquired (or hovered) straight segment.
    const pool = new Map<Handle, CadEntity>(nearEnts.map((e) => [e.handle, e]));
    for (const h of q.acquired ?? []) { const e = doc.get(h); if (e && doc.isVisible(e)) pool.set(h, e); }
    for (const e of pool.values()) {
      for (const p of primsOf.get(e.handle) ?? toPrims(e)) {
        if (p.kind !== 'line') continue;
        const t = lineParam(p, cursor);
        if (t < p.t0 || t > p.t1) push(lineAt(p, t), 'EXT', e.handle);
      }
    }
  }

  if (has(modes, OsnapMode.INT) || has(modes, OsnapMode.APP)) {
    const limit = q.maxIntersectionEntities ?? 64;
    const pool = nearEnts.slice(0, limit);
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const a = pool[i]!, b = pool[j]!;
        for (const pa of primsOf.get(a.handle)!) for (const pb of primsOf.get(b.handle)!) {
          if (has(modes, OsnapMode.INT)) for (const p of intersect(pa, pb)) push(p, 'INT', a.handle, b.handle);
          if (has(modes, OsnapMode.APP)) {
            for (const p of intersect(pa, pb, { extendA: true, extendB: true })) {
              if (intersect(pa, pb).some((r) => dist(r, p) < 1e-9)) continue; // real INT already
              push(p, 'APP', a.handle, b.handle);
            }
          }
        }
      }
    }
  }

  if (has(modes, OsnapMode.PAR) && q.lastPoint && q.parallelTo) {
    const ref = doc.get(q.parallelTo);
    const rp = ref && toPrims(ref).find((p) => p.kind === 'line');
    if (rp && rp.kind === 'line') {
      const path = xline(q.lastPoint, normalize(rp.d));
      push(closestPoint(path, cursor), 'PAR', q.parallelTo);
    }
  }

  return out.sort((a, b) => a.distance - b.distance || PRIORITY[a.mode] - PRIORITY[b.mode]);
};

/**
 * Best snap: precise modes win over Nearest whenever one is inside the aperture.
 */
export const resolveOsnap = (doc: CadDocument, q: OsnapQuery): SnapCandidate | null => {
  const all = collectOsnaps(doc, q);
  return all.find((c) => c.mode !== 'NEA') ?? all[0] ?? null;
};

/** Area centroid of a straight-segment closed polyline. */
export const polygonCentroid = (pl: PolylineEntity): Vec2 | null => {
  const v = pl.vertices;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < v.length; i++) {
    const p = v[i]!, q = v[(i + 1) % v.length]!;
    const c = p.x * q.y - q.x * p.y;
    a += c; cx += (p.x + q.x) * c; cy += (p.y + q.y) * c;
  }
  if (Math.abs(a) < 1e-12) return null;
  return { x: cx / (3 * a), y: cy / (3 * a) };
};

// ─── Drafting aids (ORTHO / POLAR / SNAP) ──────────────────────────────────

/** ORTHOMODE: constrain to horizontal/vertical from base. */
export const applyOrtho = (base: Vec2, p: Vec2): Vec2 => {
  const d = sub(p, base);
  return Math.abs(d.x) >= Math.abs(d.y) ? { x: p.x, y: base.y } : { x: base.x, y: p.y };
};

/**
 * POLAR tracking: if the cursor direction is within `tolerance` of a multiple
 * of `increment`, project onto that ray. Returns null when not tracking.
 */
export const applyPolar = (base: Vec2, p: Vec2, increment: number, tolerance = (2 * Math.PI) / 180): { point: Vec2; angle: number } | null => {
  const d = sub(p, base);
  const r = Math.hypot(d.x, d.y);
  if (r < 1e-12 || increment <= 0) return null;
  const ang = Math.atan2(d.y, d.x);
  const snapped = Math.round(ang / increment) * increment;
  if (Math.abs(ang - snapped) > tolerance) return null;
  const projected = r * Math.cos(ang - snapped);
  return { point: { x: base.x + Math.cos(snapped) * projected, y: base.y + Math.sin(snapped) * projected }, angle: snapped };
};

/** SNAPMODE grid snap. */
export const snapToGrid = (p: Vec2, spacing: number, origin: Vec2 = { x: 0, y: 0 }): Vec2 => ({
  x: origin.x + Math.round((p.x - origin.x) / spacing) * spacing,
  y: origin.y + Math.round((p.y - origin.y) / spacing) * spacing,
});
