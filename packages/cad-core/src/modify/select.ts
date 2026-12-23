import { entityBBox, leafEntities, toPrims } from '../entities/geometry';
import { pointInRing } from '../entities/hatch';
import type { CadEntity, Handle } from '../entities/types';
import { intersect, segment } from '../math/primitives';
import type { Vec2 } from '../math/vec';

type GroupDoc = { sysvars: Record<string, unknown>; entities: Map<Handle, CadEntity> };

/** Named groups (GROUP command) live in the drawing as sysvar _GROUPS: name → handles. */
export const drawingGroups = (doc: GroupDoc): Record<string, Handle[]> => {
  const g = doc.sysvars._GROUPS;
  return g && typeof g === 'object' ? (g as Record<string, Handle[]>) : {};
};

/** Picking one member of a group picks the whole group (PICKSTYLE 1, the default). */
export const expandGroups = (doc: GroupDoc, handles: Handle[]): Handle[] => {
  if (doc.sysvars.PICKSTYLE === 0) return handles;
  const groups = Object.values(drawingGroups(doc));
  if (!groups.length) return handles;
  const out = new Set(handles);
  for (const h of handles) for (const g of groups) if (g.includes(h)) for (const m of g) if (doc.entities.has(m)) out.add(m);
  return [...out];
};



/** Does any piece of the entity cross the polyline `pts` (closed = polygon edges)? */
export const crossesPath = (e: CadEntity, pts: Vec2[], closed: boolean): boolean => {
  const edges = pts.slice(0, closed ? pts.length : pts.length - 1).map((p, i) => segment(p, pts[(i + 1) % pts.length]!));
  for (const leaf of leafEntities(e)) {
    if (leaf.type === '3DSOLID') {
      // Solids: their footprint box stands in for their edges.
      const b = entityBBox(leaf);
      const box = [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];
      if (box.some((p, i) => edges.some((ed) => intersect(segment(p, box[(i + 1) % 4]!), ed).length))) return true;
      continue;
    }
    for (const p of toPrims(leaf)) for (const ed of edges) if (intersect(p, ed).length) return true;
  }
  return false;
};

/** Fully inside the polygon: its box corners are inside and nothing crosses the edges. */
export const insidePolygon = (e: CadEntity, poly: Vec2[]): boolean => {
  const b = entityBBox(e);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return false;
  const corners = [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];
  if (!corners.every((c) => pointInRing(c, poly))) {
    // A box corner can poke outside a concave polygon while the object itself stays in: test the object instead.
    if (crossesPath(e, poly, true)) return false;
    const leaf = leafEntities(e)[0];
    const p0 = leaf && toPrims(leaf)[0];
    if (!p0) return false;
    const at = p0.kind === 'line' ? { x: p0.p.x + p0.d.x * p0.t0, y: p0.p.y + p0.d.y * p0.t0 } : { x: p0.c.x + p0.r * Math.cos(p0.start), y: p0.c.y + p0.r * Math.sin(p0.start) };
    return Number.isFinite(at.x) && pointInRing(at, poly);
  }
  return !crossesPath(e, poly, true);
};

export type SelectShape =
  | { mode: 'window' | 'crossing'; a: Vec2; b: Vec2 }
  | { mode: 'wpolygon' | 'cpolygon'; pts: Vec2[] }
  | { mode: 'fence'; pts: Vec2[] };

const rect = (a: Vec2, b: Vec2): Vec2[] => [
  { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) },
  { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) }, { x: Math.min(a.x, b.x), y: Math.max(a.y, b.y) },
];

/** Window / Crossing / WPolygon / CPolygon / Fence selection over the given entities. */
export const selectByShape = (entities: Iterable<CadEntity>, s: SelectShape): Handle[] => {
  const out: Handle[] = [];
  for (const e of entities) {
    let hit = false;
    switch (s.mode) {
      case 'window': {
        const b = entityBBox(e);
        hit = b.minX >= Math.min(s.a.x, s.b.x) && b.maxX <= Math.max(s.a.x, s.b.x) && b.minY >= Math.min(s.a.y, s.b.y) && b.maxY <= Math.max(s.a.y, s.b.y);
        break;
      }
      case 'crossing': {
        const r = rect(s.a, s.b);
        const b = entityBBox(e);
        if (b.maxX < r[0]!.x || b.minX > r[2]!.x || b.maxY < r[0]!.y || b.minY > r[2]!.y) break;
        hit = (b.minX >= r[0]!.x && b.maxX <= r[2]!.x && b.minY >= r[0]!.y && b.maxY <= r[2]!.y) || crossesPath(e, r, true)
          // A closed shape around the whole window (e.g. a big circle) doesn't cross it, but a filled hatch inside still counts.
          || (e.type === 'HATCH' && b.minX <= r[0]!.x && b.maxX >= r[2]!.x && b.minY <= r[0]!.y && b.maxY >= r[2]!.y);
        break;
      }
      case 'wpolygon': hit = s.pts.length >= 3 && insidePolygon(e, s.pts); break;
      case 'cpolygon': hit = s.pts.length >= 3 && (insidePolygon(e, s.pts) || crossesPath(e, s.pts, true)); break;
      case 'fence': hit = s.pts.length >= 2 && crossesPath(e, s.pts, false); break;
    }
    if (hit) out.push(e.handle);
  }
  return out;
};
