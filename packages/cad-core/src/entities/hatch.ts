import type { HatchEntity, PolylineVertex } from './types';
import type { Vec2 } from '../math/vec';

/**
 * Hatch patterns, boundary-loop helpers and pattern-line generation shared by
 * the renderer, plotting and DXF export.
 *
 * Pattern definitions follow the open .pat format: each family is a set of
 * parallel lines through `origin` at `angle`, repeated every `offset`
 * (x = shift along the line, y = perpendicular spacing), with an optional
 * dash list (positive = dash, negative = gap, 0 = dot). Sizes are millimetres
 * at scale 1; drawings in inches divide them by 25.4, like acad.pat vs acadiso.pat.
 */
export interface PatternLine { angle: number; origin: [number, number]; offset: [number, number]; dashes: number[] }
export interface HatchPattern { name: string; description: string; lines: PatternLine[] }

const deg = (d: number) => (d * Math.PI) / 180;
const L = (angle: number, ox: number, oy: number, dx: number, dy: number, dashes: number[] = []): PatternLine =>
  ({ angle: deg(angle), origin: [ox, oy], offset: [dx, dy], dashes });

export const HATCH_PATTERNS: HatchPattern[] = [
  { name: 'SOLID', description: 'Solid fill', lines: [] },
  { name: 'ANSI31', description: 'ANSI iron, brick, stone masonry', lines: [L(45, 0, 0, 0, 3.175)] },
  { name: 'ANSI32', description: 'ANSI steel', lines: [L(45, 0, 0, 0, 9.525), L(45, 4.49, 0, 0, 9.525)] },
  { name: 'ANSI33', description: 'ANSI bronze, brass, copper', lines: [L(45, 0, 0, 0, 6.35), L(45, 4.49, 0, 0, 6.35, [3.175, -1.5875])] },
  { name: 'ANSI37', description: 'ANSI lead, zinc, magnesium, insulation', lines: [L(45, 0, 0, 0, 3.175), L(135, 0, 0, 0, 3.175)] },
  { name: 'ANSI38', description: 'ANSI aluminium', lines: [L(45, 0, 0, 0, 3.175), L(135, 0, 0, 6.35, 3.175, [7.9375, -4.7625])] },
  { name: 'LINE', description: 'Parallel horizontal lines', lines: [L(0, 0, 0, 0, 3.175)] },
  { name: 'NET', description: 'Horizontal / vertical grid', lines: [L(0, 0, 0, 0, 3.175), L(90, 0, 0, 0, 3.175)] },
  { name: 'NET3', description: 'Network pattern 0-60-120', lines: [L(0, 0, 0, 0, 3.175), L(60, 0, 0, 0, 3.175), L(120, 0, 0, 0, 3.175)] },
  { name: 'DASH', description: 'Dashed lines', lines: [L(0, 0, 0, 3.175, 3.175, [3.175, -3.175])] },
  { name: 'DOTS', description: 'Series of dots', lines: [L(0, 0, 0, 0.79375, 1.5875, [0, -1.5875])] },
  { name: 'BRICK', description: 'Brick or masonry-type surface', lines: [L(0, 0, 0, 0, 6.35), L(90, 0, 0, 0, 12.7, [6.35, -6.35]), L(90, 6.35, 0, 0, 12.7, [-6.35, 6.35])] },
  { name: 'SQUARE', description: 'Small aligned squares', lines: [L(0, 0, 0, 0, 3.175, [3.175, -3.175]), L(90, 0, 0, 0, 3.175, [3.175, -3.175])] },
  { name: 'CROSS', description: 'A series of crosses', lines: [L(0, 0, 0, 6.35, 6.35, [3.175, -9.525]), L(90, 1.5875, -1.5875, 6.35, 6.35, [3.175, -9.525])] },
  { name: 'EARTH', description: 'Earth or ground (subterranean)', lines: [
    L(0, 0, 0, 6.35, 6.35, [6.35, -6.35]), L(0, 0, 2.38125, 6.35, 6.35, [6.35, -6.35]), L(0, 0, 4.7625, 6.35, 6.35, [6.35, -6.35]),
    L(90, 0.79375, 5.55625, 6.35, 6.35, [6.35, -6.35]), L(90, 3.175, 5.55625, 6.35, 6.35, [6.35, -6.35]), L(90, 5.55625, 5.55625, 6.35, 6.35, [6.35, -6.35]),
  ] },
  { name: 'AR-CONC', description: 'Random dot and stone pattern (concrete)', lines: [
    L(50, 0, 0, 104.896, -149.807, [19.05, -209.55]), L(355, 0, 0, -51.82, 187.258, [15.24, -167.64]),
    L(100.4514, 15.182, -1.3282, 145.4, -176.27, [16.19, -178.09]), L(46.1842, 0, 50.8, 157.343, -224.71, [28.575, -314.325]),
    L(96.6356, 22.7736, 48.8176, 218.1, -264.41, [24.29, -267.16]), L(351.1842, 0, 50.8, 196.679, 280.887, [22.86, -251.46]),
    L(21, 25.4, 38.1, 104.896, -149.807, [19.05, -209.55]), L(326, 25.4, 38.1, -51.82, 187.258, [15.24, -167.64]),
    L(71.4514, 38.0345, 29.5779, 145.4, -176.27, [16.19, -178.09]), L(37.5, 0, 0, 3.6, 72.7, [0, -79.4, 0, -100, 0, -91.5]),
    L(7.5, 0, 0, 72.15, 46.7, [0, -79.4, 0, -76.8, 0, -88.2]), L(-32.5, -56.9, 79.6, 53.2, 74.8, [0, -78.5, 0, -100.5, 0, -88.4]),
  ] },
  { name: 'HONEY', description: 'Honeycomb pattern', lines: [L(0, 0, 0, 4.7625, 2.749630645, [3.175, -6.35]), L(120, 0, 0, 4.7625, 2.749630645, [3.175, -6.35]), L(60, 0, 0, 4.7625, 2.749630645, [-6.35, 3.175])] },
  { name: 'GRASS', description: 'Grass area', lines: [L(90, 0, 0, 17.9605, 17.9605, [4.7625, -31.159]), L(45, 0, 0, 0, 25.4, [4.7625, -20.6375]), L(135, 0, 0, 0, 25.4, [4.7625, -20.6375])] },
];

export const findPattern = (name: string) => HATCH_PATTERNS.find((p) => p.name === name.toUpperCase());

/** Gradient names offered by the GRADIENT command. */
export const GRADIENT_NAMES = ['LINEAR', 'CYLINDER', 'INVCYLINDER', 'SPHERICAL', 'INVSPHERICAL', 'HEMISPHERICAL', 'CURVED'] as const;

/** Sample a closed bulge loop into points (arcs split to `chord` tolerance). */
export const loopPoints = (loop: PolylineVertex[], chordTol = 0.01): Vec2[] => {
  const out: Vec2[] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i]!, b = loop[(i + 1) % n]!;
    out.push({ x: a.x, y: a.y });
    if (Math.abs(a.bulge) < 1e-12) continue;
    const sweep = 4 * Math.atan(a.bulge);
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-15) continue;
    const r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
    const h = r * Math.cos(sweep / 2) * Math.sign(a.bulge);
    const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * h, cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * h;
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    const step = r > chordTol ? 2 * Math.acos(Math.max(-1, 1 - chordTol / r)) : Math.PI / 2;
    const k = Math.min(512, Math.max(2, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-3))));
    for (let j = 1; j < k; j++) { const t = a0 + (sweep * j) / k; out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) }); }
  }
  return out;
};

/** Signed area (CCW positive) of a point ring. */
export const ringArea = (pts: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i]!, q = pts[(i + 1) % pts.length]!; a += p.x * q.y - q.x * p.y; }
  return a / 2;
};

export const pointInRing = (p: Vec2, ring: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

/** Even-odd containment against all loops of a hatch. */
export const pointInHatch = (p: Vec2, rings: Vec2[][]): boolean => rings.reduce((acc, r) => (pointInRing(p, r) ? !acc : acc), false);

/** Filled area of a hatch (even-odd: each nesting level flips the sign). */
export const hatchArea = (rings: Vec2[][]): number => {
  let total = 0;
  rings.forEach((r, i) => {
    const probe = r[0]!;
    let depth = 0;
    rings.forEach((o, j) => { if (j !== i && pointInRing(probe, o)) depth++; });
    total += (depth % 2 === 0 ? 1 : -1) * Math.abs(ringArea(r));
  });
  return Math.abs(total);
};

/** Unit length of the pattern for this drawing (mm patterns in inch drawings shrink by 25.4). */
export const patternUnit = (insunits: unknown) => (insunits === 1 ? 1 / 25.4 : insunits === 2 ? 1 / 304.8 : 1);

/**
 * Pattern lines of a hatch clipped to its loops (even-odd), as [ax, ay, bx, by]
 * runs. Returns null when the pattern would need more than `maxLines` lines
 * (too dense to draw at this scale — AutoCAD refuses those too).
 */
export const hatchSegments = (h: HatchEntity, rings: Vec2[][], unit: number, maxLines = 20000): number[] | null => {
  const pat = findPattern(h.pattern);
  if (!pat || !pat.lines.length || h.gradient) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rings) for (const p of r) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  if (!Number.isFinite(minX)) return [];
  const k = h.scale * unit;
  const out: number[] = [];
  let lines = 0;
  // Edges of every ring, for clipping.
  const edges: [number, number, number, number][] = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) { const a = r[i]!, b = r[(i + 1) % r.length]!; edges.push([a.x, a.y, b.x, b.y]); }
  for (const pl of pat.lines) {
    const ang = pl.angle + h.angle;
    const ux = Math.cos(ang), uy = Math.sin(ang), vx = -uy, vy = ux;
    // Pattern-local offset vector rotated with the line family; origin rotated by the hatch angle.
    const cA = Math.cos(h.angle), sA = Math.sin(h.angle);
    const ox = (pl.origin[0] * cA - pl.origin[1] * sA) * k, oy = (pl.origin[0] * sA + pl.origin[1] * cA) * k;
    const shift = pl.offset[0] * k, spacing = pl.offset[1] * k;
    if (Math.abs(spacing) < 1e-12) continue;
    // Range of line indices covering the bbox (project corners on the normal).
    const corners = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]] as const;
    let lo = Infinity, hi = -Infinity;
    for (const [x, y] of corners) { const t = ((x - ox) * vx + (y - oy) * vy) / spacing; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    const n0 = Math.floor(lo), n1 = Math.ceil(hi);
    if (n1 - n0 + lines > maxLines) return null;
    const period = pl.dashes.reduce((a, d) => a + Math.abs(d), 0) * k;
    for (let n = n0; n <= n1; n++) {
      lines++;
      // Line n passes through o + n·(shift·u + spacing·v).
      const px = ox + n * (shift * ux + spacing * vx), py = oy + n * (shift * uy + spacing * vy);
      // Intersections with the boundary, as parameters along u.
      const ts: number[] = [];
      for (const [ax, ay, bx, by] of edges) {
        const da = (ax - px) * vx + (ay - py) * vy, db = (bx - px) * vx + (by - py) * vy;
        if ((da > 0) === (db > 0) || da === db) continue;
        const f = da / (da - db);
        const ix = ax + (bx - ax) * f, iy = ay + (by - ay) * f;
        ts.push((ix - px) * ux + (iy - py) * uy);
      }
      if (ts.length < 2) continue;
      ts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < ts.length; i += 2) {
        const t0 = ts[i]!, t1 = ts[i + 1]!;
        if (!pl.dashes.length || period < 1e-12) { out.push(px + ux * t0, py + uy * t0, px + ux * t1, py + uy * t1); continue; }
        // Walk the dash pattern from the line's own origin so dashes line up across runs.
        let t = Math.floor(t0 / period) * period;
        for (let guard = 0; t < t1 && guard < 100000; guard++) {
          for (const d of pl.dashes) {
            const len = Math.abs(d) * k;
            if (d >= 0) {
              const a = Math.max(t, t0), b = Math.min(t + len, t1);
              if (d === 0 ? t >= t0 && t <= t1 : b > a) out.push(px + ux * a, py + uy * a, px + ux * (d === 0 ? a : b), py + uy * (d === 0 ? a : b));
            }
            t += len;
            if (t >= t1) break;
          }
        }
      }
    }
  }
  return out;
};
