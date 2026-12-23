import { transformEntity } from '../entities/geometry';
import type { CadEntity, DimMeta, InsertEntity } from '../entities/types';
import { normAngle } from '../math/angle';
import { add, angleOf, dist, mid, polar, sub, type Vec2 } from '../math/vec';

/**
 * Grips: the small squares on selected objects. Clicking one makes it hot;
 * the next point stretches that grip (GRIPEDIT, run by the viewport). These
 * are the pure geometry parts, shared by the editor's preview and the command.
 */

const close = (a: Vec2, b: Vec2, tol: number) => dist(a, b) <= tol;

const dimGrips = (d: DimMeta): Vec2[] => [d.p1, d.p2, d.loc].filter((p): p is Vec2 => !!p);

/** Grip locations: endpoints, midpoints, centres, quadrants, vertices and segment midpoints. */
export const gripPoints = (e: CadEntity): Vec2[] => {
  switch (e.type) {
    case 'LINE': return [e.start, mid(e.start, e.end), e.end];
    case 'CIRCLE': return [e.center, ...[0, 1, 2, 3].map((k) => polar(e.center, (k * Math.PI) / 2, e.radius))];
    case 'ARC': return [e.center, polar(e.center, e.startAngle, e.radius), polar(e.center, e.startAngle + normAngle(e.endAngle - e.startAngle) / 2, e.radius), polar(e.center, e.endAngle, e.radius)];
    case 'LWPOLYLINE': {
      const v = e.vertices.map((p) => ({ x: p.x, y: p.y }));
      if (e.vport) return v;
      const n = e.closed ? v.length : v.length - 1;
      const mids: Vec2[] = [];
      for (let i = 0; i < n; i++) if (!e.vertices[i]!.bulge) mids.push(mid(v[i]!, v[(i + 1) % v.length]!));
      return [...v, ...mids];
    }
    case 'POINT': return [e.position];
    case 'TEXT': return [e.position];
    case 'ELLIPSE': {
      const minor = { x: -e.majorAxis.y * e.ratio, y: e.majorAxis.x * e.ratio };
      return [e.center, add(e.center, e.majorAxis), sub(e.center, e.majorAxis), add(e.center, minor), sub(e.center, minor)];
    }
    case 'RAY': case 'XLINE': return [e.base];
    case '3DSOLID': return [{ x: e.matrix[12]!, y: e.matrix[13]! }];
    case 'HATCH': return [];
    case 'INSERT': return e.dim ? dimGrips(e.dim) : [e.position];
  }
};

/** Three-point arc (start, a point on it, end), or null when the points are in line. */
const arcThrough = (a: Vec2, m: Vec2, b: Vec2): { center: Vec2; radius: number; startAngle: number; endAngle: number } | null => {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a.x * a.x + a.y * a.y, m2 = m.x * m.x + m.y * m.y, b2 = b.x * b.x + b.y * b.y;
  const c = { x: (a2 * (m.y - b.y) + m2 * (b.y - a.y) + b2 * (a.y - m.y)) / d, y: (a2 * (b.x - m.x) + m2 * (a.x - b.x) + b2 * (m.x - a.x)) / d };
  // Counter-clockwise from start to end must pass through m; otherwise swap.
  const s = angleOf(c, a), e = angleOf(c, b), mm = angleOf(c, m);
  const ccw = normAngle(mm - s) <= normAngle(e - s);
  return { center: c, radius: dist(c, a), startAngle: ccw ? s : e, endAngle: ccw ? e : s };
};

const move = (e: CadEntity, d: Vec2): CadEntity => transformEntity(e, { a: 1, b: 0, c: 0, d: 1, e: d.x, f: d.y });

/**
 * Stretch one grip of an object to a new point. Endpoints and vertices move on
 * their own; centres, midpoints of lines and insertion points move the whole
 * object; circle quadrants set the radius; arc grips keep the arc through the
 * other two of start/middle/end. Returns null when the grip isn't on the object
 * or the result would be degenerate. Dimensions are handled by the command.
 */
export const gripStretch = (e: CadEntity, grip: Vec2, to: Vec2, tol = 1e-9): CadEntity | null => {
  const d = sub(to, grip);
  switch (e.type) {
    case 'LINE':
      if (close(grip, e.start, tol)) return close(to, e.end, tol) ? null : { ...e, start: to };
      if (close(grip, e.end, tol)) return close(to, e.start, tol) ? null : { ...e, end: to };
      if (close(grip, mid(e.start, e.end), tol)) return move(e, d);
      return null;
    case 'CIRCLE':
      if (close(grip, e.center, tol)) return move(e, d);
      if (Math.abs(dist(grip, e.center) - e.radius) <= tol) {
        const r = dist(e.center, to);
        return r > tol ? { ...e, radius: r } : null;
      }
      return null;
    case 'ARC': {
      if (close(grip, e.center, tol)) return move(e, d);
      const [, s, m, en] = gripPoints(e) as [Vec2, Vec2, Vec2, Vec2];
      const pts = close(grip, s, tol) ? [to, m, en] : close(grip, m, tol) ? [s, to, en] : close(grip, en, tol) ? [s, m, to] : null;
      if (!pts) return null;
      const a = arcThrough(pts[0]!, pts[1]!, pts[2]!);
      return a ? { ...e, ...a } : null;
    }
    case 'LWPOLYLINE': {
      const v = e.vertices;
      const i = v.findIndex((p) => close(grip, p, tol));
      if (i >= 0) return { ...e, vertices: v.map((p, k) => (k === i ? { ...p, x: to.x, y: to.y } : p)) };
      // A straight segment's midpoint moves both its ends.
      const n = e.closed ? v.length : v.length - 1;
      for (let k = 0; k < n; k++) {
        const a = v[k]!, b = v[(k + 1) % v.length]!;
        if (!a.bulge && close(grip, mid(a, b), tol)) {
          const j = (k + 1) % v.length;
          return { ...e, vertices: v.map((p, q) => (q === k || q === j ? { ...p, x: p.x + d.x, y: p.y + d.y } : p)) };
        }
      }
      return null;
    }
    case 'ELLIPSE': {
      if (close(grip, e.center, tol)) return move(e, d);
      const g = gripPoints(e);
      const k = g.findIndex((p) => close(grip, p, tol));
      if (k < 1) return null;
      const L = dist(e.center, to);
      if (L < tol) return null;
      const major = Math.hypot(e.majorAxis.x, e.majorAxis.y), minor = major * e.ratio;
      if (k <= 2) {
        // A major-axis end: new length (and direction), same minor length.
        const sgn = k === 1 ? 1 : -1;
        const axis = { x: (to.x - e.center.x) * sgn, y: (to.y - e.center.y) * sgn };
        if (minor > L) return { ...e, majorAxis: { x: (-axis.y / L) * minor, y: (axis.x / L) * minor }, ratio: L / minor };
        return { ...e, majorAxis: axis, ratio: minor / L };
      }
      // A minor-axis end: new minor length.
      if (L > major) return { ...e, majorAxis: { x: (-e.majorAxis.y / major) * L, y: (e.majorAxis.x / major) * L }, ratio: major / L };
      return { ...e, ratio: L / major };
    }
    case 'POINT': case 'TEXT': case 'RAY': case 'XLINE': case '3DSOLID':
      return gripPoints(e).some((p) => close(p, grip, tol)) ? move(e, d) : null;
    case 'INSERT':
      if (e.dim) return null;
      return close(grip, e.position, tol) ? move(e, d) as InsertEntity : null;
    case 'HATCH':
      return null;
  }
};
