import type { CadDocument } from '../document/CadDocument';
import type { CadEntity, DimAssoc, DimMeta, DimRef } from '../entities/types';
import { normAngle } from '../math/angle';
import { add, cross, dist, mid, polar, scale, sub, type Vec2 } from '../math/vec';

/** Two points count as the same when they agree to about a millionth (osnapped points are exact copies). */
export const samePoint = (a: Vec2, b: Vec2): boolean => dist(a, b) <= 1e-6 * Math.max(1, Math.abs(a.x), Math.abs(a.y));

type Snap = Omit<DimRef, 'h'>;

/** Snap points of an object that a dimension can attach to, in order of preference. */
const keyPoints = (e: CadEntity): [Snap, Vec2][] => {
  switch (e.type) {
    case 'LINE': return [[{ snap: 'start' }, e.start], [{ snap: 'end' }, e.end], [{ snap: 'mid' }, mid(e.start, e.end)]];
    case 'ARC': {
      const sw = normAngle(e.endAngle - e.startAngle);
      return [
        [{ snap: 'start' }, polar(e.center, e.startAngle, e.radius)], [{ snap: 'end' }, polar(e.center, e.endAngle, e.radius)],
        [{ snap: 'center' }, e.center], [{ snap: 'mid' }, polar(e.center, e.startAngle + sw / 2, e.radius)],
      ];
    }
    case 'CIRCLE': return [[{ snap: 'center' }, e.center]];
    case 'LWPOLYLINE': return e.vport ? [] : e.vertices.map((v, i) => [{ snap: 'vertex', i }, { x: v.x, y: v.y }] as [Snap, Vec2]);
    case 'POINT': return [[{ snap: 'node' }, e.position]];
    default: return [];
  }
};

const lineIntersection = (a: CadEntity, b: CadEntity): Vec2 | null => {
  if (a.type !== 'LINE' || b.type !== 'LINE') return null;
  const u = sub(a.end, a.start), v = sub(b.end, b.start);
  const den = cross(u, v);
  if (Math.abs(den) < 1e-12) return null;
  return add(a.start, scale(u, cross(sub(b.start, a.start), v) / den));
};

/** Where an attached defining point is now, or null when the object is gone or no longer fits. */
export const refPoint = (doc: CadDocument, r: DimRef): Vec2 | null => {
  const e = doc.entities.get(r.h);
  if (!e) return null;
  if (r.snap === 'int') { const e2 = r.h2 ? doc.entities.get(r.h2) : undefined; return e2 ? lineIntersection(e, e2) : null; }
  if (r.snap === 'radius') return e.type === 'CIRCLE' || e.type === 'ARC' ? e.center : null;
  const k = keyPoints(e).find(([s]) => s.snap === r.snap && s.i === r.i);
  return k ? k[1] : null;
};

export const refRadius = (doc: CadDocument, r: DimRef): number | null => {
  const e = doc.entities.get(r.h);
  return e && (e.type === 'CIRCLE' || e.type === 'ARC') ? e.radius : null;
};

const candidates = (doc: CadDocument, p: Vec2): CadEntity[] => {
  const t = 1e-6 * Math.max(1, Math.abs(p.x), Math.abs(p.y));
  return doc.index.search({ minX: p.x - t, minY: p.y - t, maxX: p.x + t, maxY: p.y + t })
    .map((h) => doc.entities.get(h)!)
    .filter((e) => e && e.type !== 'INSERT' && doc.isVisible(e));
};

/** The object snap a point sits on, if any. */
export const findRef = (doc: CadDocument, p: Vec2): DimRef | undefined => {
  for (const e of candidates(doc, p)) {
    const k = keyPoints(e).find(([, q]) => samePoint(p, q));
    if (k) return { h: e.handle, ...k[0] };
  }
  return undefined;
};

/** The intersection of two lines through a point (an angle's vertex when the lines don't meet). */
const findIntersection = (doc: CadDocument, p: Vec2, lines: CadEntity[]): DimRef | undefined => {
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const x = lineIntersection(lines[i]!, lines[j]!);
    if (x && samePoint(x, p)) return { h: lines[i]!.handle, snap: 'int', h2: lines[j]!.handle };
  }
  return undefined;
};

/** Attach a new dimension's defining points to the objects they were picked on. */
export const associate = (doc: CadDocument, meta: DimMeta): DimAssoc | undefined => {
  const a: DimAssoc = {};
  if (meta.kind === 'radial' || meta.kind === 'diameter') {
    const r = meta.value !== undefined ? (meta.kind === 'diameter' ? meta.value / 2 : meta.value) : NaN;
    if (meta.p1) {
      for (const h of doc.index.search({ minX: meta.p1.x - r, minY: meta.p1.y - r, maxX: meta.p1.x + r, maxY: meta.p1.y + r })) {
        const e = doc.entities.get(h);
        if (e && (e.type === 'CIRCLE' || e.type === 'ARC') && doc.isVisible(e) && samePoint(e.center, meta.p1) && Math.abs(e.radius - r) <= 1e-6 * Math.max(1, r)) {
          a.p1 = { h: e.handle, snap: 'radius' };
          break;
        }
      }
    }
  } else if (meta.kind !== 'leader') {
    if (meta.p1) { const r = findRef(doc, meta.p1); if (r) a.p1 = r; }
    if (meta.p2 && meta.kind !== 'ordinate') { const r = findRef(doc, meta.p2); if (r) a.p2 = r; }
    if (meta.kind === 'angular' && meta.vertex) {
      const r = findRef(doc, meta.vertex);
      if (r) a.vertex = r;
      else {
        // Two lines that don't meet: keep the vertex at their (moving) intersection.
        const lines = [a.p1, a.p2].map((x) => (x ? doc.entities.get(x.h) : undefined)).filter((e): e is CadEntity => e?.type === 'LINE');
        const x = findIntersection(doc, meta.vertex, lines);
        if (x) a.vertex = x;
      }
    }
  }
  return a.p1 || a.p2 || a.vertex ? a : undefined;
};
