/**
 * 40' × 68' (10 marla) double-storey house, drafted entirely through command-line
 * input — the same keystrokes a student would type (or an AutoCAD .scr script):
 * -LAYER, UNITS, RECTANG, LINE, ARC, TEXT, DIMLINEAR, ELEVATION, EXTRUDE.
 *
 * Drawing units are inches (UNITS = Architectural) and every coordinate is typed
 * in feet-inch form (18'7-1/2",21'6"). Layout of the sheet (plan view):
 *   x 0'–40'      ground floor plan
 *   x 60'–100'    first floor plan
 *   x 120'–160'   3D model (walls, slabs, stairs, openings) on 3D-* layers
 *
 * The design follows the reference sheet's program, rationalised so it fits the
 * plot exactly. See docs/examples/house-10-marla.md for the changes and why.
 */

type R = { x0: number; y0: number; x1: number; y1: number };
const r = (x0: number, y0: number, x1: number, y1: number): R => ({ x0, y0, x1, y1 });

/** Feet-inch text for a length in inches, e.g. 223.5 → 18'7-1/2". */
export const ftin = (v: number): string => {
  const neg = v < 0;
  let a = Math.round(Math.abs(v) * 16) / 16;
  const ft = Math.floor(a / 12 + 1e-9);
  a -= ft * 12;
  const whole = Math.floor(a + 1e-9);
  let num = Math.round((a - whole) * 16), den = 16;
  while (num && num % 2 === 0) { num /= 2; den /= 2; }
  const frac = num ? `${num}/${den}` : '';
  const inch = whole && frac ? `${whole}-${frac}` : whole ? String(whole) : frac;
  return `${neg ? '-' : ''}${ft}'${inch ? `${inch}"` : ''}`;
};
const P = (x: number, y: number) => `${ftin(x)},${ftin(y)}`;

// ─── Design data (inches; plot origin at the front-left corner, +y toward the rear) ──

export const PLOT = { w: 480, d: 816 };
/** Storey heights: walls 10', slab 6". */
const WALL_H = 120, SLAB = 6, STOREY = WALL_H + SLAB;
const SILL = 36, HEAD = 84;

type Opening =
  | { kind: 'door'; at: R; hinge: 'lo' | 'hi'; swing: 1 | -1 }
  | { kind: 'window' | 'arch'; at: R };

interface Floor {
  name: string;
  walls: R[];
  openings: Opening[];
  labels: { x: number; y: number; name: string; size?: string; small?: boolean }[];
  /** Holes in this floor's ceiling slab (stair, OTS). */
  slabHoles: R[];
}

// Exterior walls are 9", interior 4.5".
const EXT = [r(48, 210, 480, 219), r(48, 687, 480, 696), r(48, 219, 57, 687), r(471, 219, 480, 687)];
const STAIR = r(336, 219, 471, 366);
const OTS = r(426, 430, 471, 502);
const STAIR_WALLS = [r(331.5, 219, 336, 370.5), r(336, 366, 471, 370.5)];
const OTS_WALLS = [r(421.5, 425.5, 426, 506.5), r(426, 425.5, 471, 430), r(426, 502, 471, 506.5)];
/** A bath carved out of the outer-left corner of a bedroom: clear x 57–141, y from y0 to y0 + 60. */
const leftBath = (y0: number) => [r(141, y0 - 4.5, 145.5, y0 + 60), r(57, y0 - 4.5, 141, y0)];
const leftBathDoor = (y0: number): Opening => ({ kind: 'door', at: r(95, y0 - 10, 119, y0 + 5), hinge: 'lo', swing: 1 });
const sideWin = (y0: number, y1: number): Opening => ({ kind: 'window', at: r(40, y0, 60, y1) });
const frontWin = (x0: number, x1: number): Opening => ({ kind: 'window', at: r(x0, 200, x1, 225) });
const rearWin = (x0: number, x1: number): Opening => ({ kind: 'window', at: r(x0, 680, x1, 700) });
const midDoor = (y0: number, y1: number, hinge: 'lo' | 'hi' = 'hi'): Opening => ({ kind: 'door', at: r(215, y0, 228, y1), hinge, swing: -1 });

export const GROUND: Floor = {
  name: 'GROUND FLOOR PLAN',
  walls: [
    ...EXT,
    r(219, 219, 223.5, 687), // bedrooms | family side
    r(57, 526.5, 219, 531), r(57, 366, 219, 370.5),
    ...leftBath(627), ...leftBath(466.5),
    r(117, 301.5, 121.5, 366), r(57, 301.5, 117, 306), // baithak washroom
    r(331.5, 543, 336, 687), r(331.5, 538.5, 471, 543), // kitchen
    ...STAIR_WALLS, ...OTS_WALLS,
  ],
  openings: [
    { kind: 'door', at: r(250, 200, 292, 225), hinge: 'lo', swing: 1 }, // family entrance
    { kind: 'door', at: r(150, 200, 186, 225), hinge: 'hi', swing: 1 }, // baithak's own entrance
    midDoor(250, 286, 'lo'), midDoor(480, 516), midDoor(560, 596),
    leftBathDoor(627), leftBathDoor(466.5),
    { kind: 'door', at: r(75, 295, 99, 310), hinge: 'lo', swing: 1 },
    { kind: 'door', at: r(296, 680, 326, 700), hinge: 'hi', swing: 1 }, // to backyard
    { kind: 'arch', at: r(325, 560, 340, 608) }, { kind: 'arch', at: r(405, 360, 466.5, 375) },
    rearWin(160, 208), sideWin(550, 598), rearWin(80, 104), sideWin(390, 438), sideWin(480, 504),
    frontWin(70, 118), sideWin(240, 288), sideWin(320, 344), rearWin(380, 428), rearWin(240, 288), frontWin(380, 428),
    { kind: 'window', at: r(415, 445, 430, 487) },
  ],
  labels: [
    { x: 132, y: 600, name: 'MASTER BEDROOM', size: `13'-6" x 13'-0"` },
    { x: 99, y: 657, name: 'BATH', small: true }, { x: 99, y: 496, name: 'BATH', small: true },
    { x: 150, y: 420, name: 'BEDROOM 2', size: `13'-6" x 13'-0"` },
    { x: 125, y: 290, name: 'DRAWING / BAITHAK', size: `13'-6" x 12'-3"` },
    { x: 87, y: 336, name: 'WC', small: true },
    { x: 277, y: 625, name: 'DINING', size: `9'-0" x 12'-0"` },
    { x: 403, y: 625, name: 'KITCHEN', size: `11'-3" x 12'-0"` },
    { x: 322, y: 470, name: 'FAMILY LOUNGE', size: `16'-6" x 14'-0"` },
    { x: 448, y: 470, name: 'OTS', small: true },
    { x: 277, y: 300, name: 'ENTRANCE', size: `9'-0" x 12'-3"` },
    { x: 153, y: 189, name: `TWO-CAR PORCH 21'-0" x 17'-6"`, small: true },
    { x: 390, y: 110, name: 'LAWN' },
    { x: 200, y: 760, name: 'BACKYARD' },
    { x: 430, y: 765, name: 'LAUNDRY', small: true }, { x: 357, y: 785, name: 'WASH', small: true },
  ],
  slabHoles: [STAIR, OTS],
};

export const FIRST: Floor = {
  name: 'FIRST FLOOR PLAN',
  walls: [
    ...EXT,
    r(219, 219, 223.5, 687),
    r(57, 526.5, 219, 531), r(57, 366, 219, 370.5),
    ...leftBath(627), ...leftBath(466.5), ...leftBath(306),
    r(223.5, 526.5, 471, 531), r(331.5, 531, 336, 687), // rear rooms | lounge, kitchen | bedroom 4
    r(394.5, 622.5, 399, 687), r(399, 622.5, 471, 627), // bedroom 4 bath
    ...STAIR_WALLS, ...OTS_WALLS,
  ],
  openings: [
    midDoor(560, 596), midDoor(480, 516), midDoor(320, 356),
    { kind: 'door', at: r(350, 520, 386, 535), hinge: 'lo', swing: 1 },
    leftBathDoor(627), leftBathDoor(466.5), leftBathDoor(306),
    { kind: 'door', at: r(415, 615, 439, 630), hinge: 'lo', swing: 1 },
    { kind: 'door', at: r(250, 200, 298, 225), hinge: 'lo', swing: 1 }, // to balcony
    { kind: 'arch', at: r(260, 520, 302, 535) }, { kind: 'arch', at: r(340, 360, 402, 375) },
    rearWin(160, 208), sideWin(550, 598), rearWin(80, 104), sideWin(390, 438), sideWin(480, 504),
    frontWin(70, 118), sideWin(240, 288), sideWin(320, 344), rearWin(240, 288), rearWin(345, 393), rearWin(420, 444),
    frontWin(380, 428), { kind: 'window', at: r(415, 445, 430, 487) },
  ],
  labels: [
    { x: 140, y: 600, name: 'BEDROOM 3', size: `13'-6" x 13'-0"` },
    { x: 150, y: 420, name: 'BEDROOM 6', size: `13'-6" x 13'-0"` },
    { x: 125, y: 270, name: 'BEDROOM 5', size: `13'-6" x 12'-3"` },
    { x: 99, y: 657, name: 'BATH', small: true }, { x: 99, y: 496, name: 'BATH', small: true }, { x: 99, y: 336, name: 'BATH', small: true },
    { x: 277, y: 625, name: 'KITCHEN', size: `9'-0" x 13'-0"` },
    { x: 400, y: 595, name: 'BEDROOM 4', size: `11'-3" x 13'-0"` },
    { x: 435, y: 657, name: 'BATH', small: true },
    { x: 322, y: 470, name: 'FAMILY LOUNGE', size: `16'-6" x 13'-0"` },
    { x: 448, y: 470, name: 'OTS', small: true },
    { x: 277, y: 300, name: 'LOBBY', size: `9'-0" x 12'-3"` },
    { x: 190, y: 182, name: 'FRONT BALCONY', small: true },
  ],
  slabHoles: [STAIR, OTS],
};

/** Balcony slab (cantilever over the porch). */
const BALCONY = r(57, 168, 331.5, 210);
/** Backyard rooms and boundary walls (ground level only). */
const YARD_WALLS = [r(384, 708, 388.5, 807), r(388.5, 708, 471, 712.5), r(330, 744, 334.5, 807), r(334.5, 744, 384, 748.5)];
const YARD_DOORS: Opening[] = [
  { kind: 'door', at: r(400, 700, 430, 720), hinge: 'lo', swing: -1 },
  { kind: 'door', at: r(340, 736, 364, 756), hinge: 'lo', swing: -1 },
];
const BOUNDARY = [r(0, 0, 9, 816), r(0, 807, 480, 816), r(300, 0, 480, 9), r(471, 0, 480, 210), r(471, 696, 480, 816)];
const CARS = [r(66, 12, 138, 180), r(168, 12, 240, 180)];

// ─── Geometry helpers ────────────────────────────────────────────────────────

const horizontal = (w: R) => w.x1 - w.x0 >= w.y1 - w.y0;
const overlap = (a: R, b: R) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1e-6 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1e-6;
const clip = (a: R, b: R): R => r(Math.max(a.x0, b.x0), Math.max(a.y0, b.y0), Math.min(a.x1, b.x1), Math.min(a.y1, b.y1));

/** Wall pieces left after cutting the openings out along the wall's length. */
export const splitWall = (w: R, openings: Opening[]): R[] => {
  const h = horizontal(w);
  let spans: [number, number][] = [h ? [w.x0, w.x1] : [w.y0, w.y1]];
  for (const o of openings) {
    if (!overlap(w, o.at)) continue;
    const [c0, c1] = h ? [o.at.x0, o.at.x1] : [o.at.y0, o.at.y1];
    spans = spans.flatMap(([a, b]) => (c1 <= a || c0 >= b ? [[a, b]] : [[a, Math.max(a, c0)], [Math.min(b, c1), b]]) as [number, number][])
      .filter(([a, b]) => b - a > 1e-6);
  }
  return spans.map(([a, b]) => (h ? r(a, w.y0, b, w.y1) : r(w.x0, a, w.x1, b)));
};

/** An opening clipped to the wall it sits in. */
const openingsIn = (walls: R[], openings: Opening[]) => openings.flatMap((o) => {
  // The thickest wall it cuts wins (exterior over interior at corners).
  const hits = walls.filter((w) => overlap(w, o.at)).sort((a, b) => Math.min(b.x1 - b.x0, b.y1 - b.y0) - Math.min(a.x1 - a.x0, a.y1 - a.y0));
  const w = hits[0];
  return w ? [{ o, w, g: clip(w, o.at), h: horizontal(w) }] : [];
});

/** Rectangle minus holes, as a few rectangles (for slabs with stair/OTS openings). */
export const subtractRects = (a: R, holes: R[]): R[] => {
  const xs = [...new Set([a.x0, a.x1, ...holes.flatMap((h) => [h.x0, h.x1]).filter((x) => x > a.x0 && x < a.x1)])].sort((p, q) => p - q);
  const ys = [...new Set([a.y0, a.y1, ...holes.flatMap((h) => [h.y0, h.y1]).filter((y) => y > a.y0 && y < a.y1)])].sort((p, q) => p - q);
  const out: R[] = [];
  for (let j = 0; j < ys.length - 1; j++) {
    let run: R | null = null;
    for (let i = 0; i < xs.length - 1; i++) {
      const cell = r(xs[i]!, ys[j]!, xs[i + 1]!, ys[j + 1]!);
      const inHole = holes.some((h) => overlap(h, cell));
      if (!inHole && run) run.x1 = cell.x1;
      else if (!inHole) run = cell;
      else if (run) { out.push(run); run = null; }
    }
    if (run) out.push(run);
  }
  return out;
};

// ─── Script writer ───────────────────────────────────────────────────────────

class Script {
  lines: string[] = [];
  private layer = '';
  private elev = NaN;
  cmd(...entries: string[]) { this.lines.push(...entries); return this; }
  setLayer(name: string) { if (name !== this.layer) { this.cmd('-LAYER', 'Set', name, ''); this.layer = name; } }
  rect(b: R, dx = 0) { this.cmd('RECTANG', P(b.x0 + dx, b.y0), P(b.x1 + dx, b.y1)); }
  line(x0: number, y0: number, x1: number, y1: number) { this.cmd('LINE', P(x0, y0), P(x1, y1), ''); }
  text(x: number, y: number, h: number, value: string, rot = 0) { this.cmd('TEXT', P(x, y), ftin(h), String(rot), value, ''); }
  /** Centred text (TEXT is left-justified; the built-in font averages 0.6 × height per character). */
  ctext(x: number, y: number, h: number, value: string) { this.text(x - (value.length * h * 0.6) / 2, y, h, value); }
  dim(a: [number, number], b: [number, number], loc: [number, number], orient: 'H' | 'V') {
    this.cmd('DIMLINEAR', P(...a), P(...b), orient, P(...loc));
  }
  /** RECTANG at the current ELEVATION, then EXTRUDE the last object. */
  box(b: R, z: number, h: number, dx: number) {
    if (z !== this.elev) { this.cmd('ELEVATION', ftin(z)); this.elev = z; }
    this.rect(b, dx);
    this.cmd('EXTRUDE', 'L', '', ftin(h));
  }
}

const drawPlan = (s: Script, f: Floor, dx: number, ground: boolean) => {
  const walls = ground ? [...f.walls, ...YARD_WALLS] : f.walls;
  const openings = ground ? [...f.openings, ...YARD_DOORS] : f.openings;
  s.setLayer('A-SITE');
  s.rect(r(0, 0, PLOT.w, PLOT.d), dx);
  if (ground) {
    for (const b of BOUNDARY) s.rect(b, dx);
    s.rect(r(48, 9, 300, 210), dx); // porch paving
    s.setLayer('A-CAR');
    for (const c of CARS) s.rect(c, dx);
  } else {
    s.rect(BALCONY, dx);
    s.setLayer('A-TEXT');
    s.ctext(150 + dx, 100, 7, 'PORCH BELOW (OPEN TO SKY)');
  }
  s.setLayer('A-WALL');
  for (const w of walls) for (const piece of splitWall(w, openings)) s.rect(piece, dx);
  for (const { o, w, g, h } of openingsIn(walls, openings)) {
    if (o.kind === 'arch') continue;
    if (o.kind === 'window') {
      s.setLayer('A-GLAZ');
      const t0 = h ? w.y0 : w.x0, t1 = h ? w.y1 : w.x1, tm = (t0 + t1) / 2;
      for (const t of [t0, tm, t1]) {
        if (h) s.line(g.x0 + dx, t, g.x1 + dx, t);
        else s.line(t + dx, g.y0, t + dx, g.y1);
      }
      continue;
    }
    if (o.kind !== 'door') continue;
    // Door: leaf at the hinge jamb on the swing face, 90° swing arc to the far jamb.
    s.setLayer('A-DOOR');
    const width = h ? g.x1 - g.x0 : g.y1 - g.y0;
    const face = o.swing > 0 ? (h ? w.y1 : w.x1) : (h ? w.y0 : w.x0);
    const hinge = o.hinge === 'lo' ? (h ? g.x0 : g.y0) : (h ? g.x1 : g.y1);
    const other = o.hinge === 'lo' ? (h ? g.x1 : g.y1) : (h ? g.x0 : g.y0);
    const c: [number, number] = h ? [hinge, face] : [face, hinge];
    const leaf: [number, number] = h ? [hinge, face + o.swing * width] : [face + o.swing * width, hinge];
    const jamb: [number, number] = h ? [other, face] : [face, other];
    s.line(c[0] + dx, c[1], leaf[0] + dx, leaf[1]);
    const cr = (leaf[0] - c[0]) * (jamb[1] - c[1]) - (leaf[1] - c[1]) * (jamb[0] - c[0]);
    const [st, en] = cr > 0 ? [leaf, jamb] : [jamb, leaf];
    s.cmd('ARC', 'C', P(c[0] + dx, c[1]), P(st[0] + dx, st[1]), P(en[0] + dx, en[1]));
  }
  // Stair: treads every 10", centre line, direction note.
  s.setLayer('A-STAIR');
  for (let y = 276; y <= 366; y += 10) { s.line(405 + dx, y, 471 + dx, y); s.line(336 + dx, y, 402 + dx, y); }
  s.rect(r(402, 276, 405, 366), dx);
  s.setLayer('A-TEXT');
  s.ctext(438 + dx, 330, 6, ground ? 'UP' : 'DN');
  s.ctext(369 + dx, 330, 6, ground ? 'UP' : 'UP');
  for (const l of f.labels) {
    s.ctext(l.x + dx, l.y, l.small ? 6 : 9, l.name);
    if (l.size) s.ctext(l.x + dx, l.y - 14, 6, l.size);
  }
  if (ground) s.text(24 + dx, 260, 7, `4'-0" OPEN SIDEWAY (FRONT TO BACKYARD)`, 90);
  s.text(486 + dx, 300, 7, 'ZERO SETBACK - SHARED BOUNDARY', 90);
  s.ctext(240 + dx, -150, 16, f.name);
  s.ctext(240 + dx, -176, 8, `SCALE 1/8" = 1'-0"   PLOT 40'-0" x 68'-0" (10 MARLA)`);
  // Dimensions.
  s.setLayer('A-DIMS');
  s.dim([dx, 0], [480 + dx, 0], [240 + dx, -60], 'H');
  s.dim([dx, 0], [dx, 816], [-60 + dx, 408], 'V');
  s.dim([dx, 0], [48 + dx, 0], [24 + dx, -30], 'H');
  s.dim([48 + dx, 0], [219 + dx, 0], [130 + dx, -30], 'H');
  s.dim([219 + dx, 0], [480 + dx, 0], [350 + dx, -30], 'H');
  s.dim([480 + dx, 0], [480 + dx, 210], [530 + dx, 105], 'V');
  s.dim([480 + dx, 210], [480 + dx, 696], [530 + dx, 450], 'V');
  s.dim([480 + dx, 696], [480 + dx, 816], [530 + dx, 756], 'V');
};

/** 3D model on 3D-* layers: walls with real openings, lintels/sills, glazing, slabs, stairs, parapet, site. */
const drawModel = (s: Script, dx: number) => {
  s.setLayer('3D-SITE');
  s.box(r(0, 0, PLOT.w, PLOT.d), -6, 6, dx);
  s.setLayer('3D-LAWN');
  s.box(r(300, 9, 471, 210), 0, 2, dx);
  s.box(r(9, 696, 330, 807), 0, 2, dx);
  s.setLayer('3D-WALL');
  for (const b of BOUNDARY) s.box(b, 0, 72, dx);
  for (const [i, f] of [GROUND, FIRST].entries()) {
    const z = i * STOREY;
    const walls = i === 0 ? [...f.walls, ...YARD_WALLS] : f.walls;
    const openings = i === 0 ? [...f.openings, ...YARD_DOORS] : f.openings;
    s.setLayer('3D-WALL');
    for (const w of walls) for (const piece of splitWall(w, openings)) s.box(piece, z, WALL_H, dx);
    for (const { o, g, h, w } of openingsIn(walls, openings)) {
      s.setLayer('3D-WALL');
      s.box(g, z + HEAD, WALL_H - HEAD, dx); // lintel
      if (o.kind !== 'window') continue;
      s.box(g, z, SILL, dx); // sill wall
      s.setLayer('3D-GLASS');
      const m = h ? (w.y0 + w.y1) / 2 : (w.x0 + w.x1) / 2;
      s.box(h ? r(g.x0, m - 0.5, g.x1, m + 0.5) : r(m - 0.5, g.y0, m + 0.5, g.y1), z + SILL, HEAD - SILL, dx);
    }
    // Ceiling slab with stair + OTS holes (the roof slab keeps the stair hole for the stair tower).
    s.setLayer('3D-SLAB');
    for (const piece of subtractRects(r(48, 210, 480, 696), f.slabHoles)) s.box(piece, z + WALL_H, SLAB, dx);
    // Dog-legged stair: 9 + 9 risers of 7", landing at the front.
    s.setLayer('3D-STAIR');
    for (let k = 0; k < 9; k++) {
      s.box(r(405, 366 - (k + 1) * 10, 471, 366 - k * 10), z, (k + 1) * 7, dx);
      s.box(r(336, 276 + k * 10, 402, 276 + (k + 1) * 10), z, 63 + (k + 1) * 7, dx);
    }
    s.box(r(336, 219, 471, 276), z, 63, dx);
  }
  s.setLayer('3D-SLAB');
  s.box(BALCONY, WALL_H, SLAB, dx);
  s.setLayer('3D-GLASS');
  s.box(r(57, 168, 331.5, 171), STOREY, 42, dx);
  // Roof: parapet, stair tower (mumty) with its own slab.
  const roof = 2 * STOREY;
  s.setLayer('3D-WALL');
  for (const w of EXT) s.box(w, roof, 36, dx);
  const tower = [r(331.5, 210, 471, 219), r(331.5, 219, 336, 370.5), r(331.5, 366, 340, 370.5), r(376, 366, 471, 370.5)];
  for (const w of tower) s.box(w, roof, 96, dx);
  s.box(r(340, 366, 376, 370.5), roof + 84, 12, dx);
  s.setLayer('3D-SLAB');
  s.box(r(331.5, 210, 480, 370.5), roof + 96, SLAB, dx);
  s.setLayer('3D-CAR');
  for (const c of CARS) s.box(c, 0, 54, dx);
  s.cmd('ELEVATION', ftin(0));
};

export const MODEL_DX = 1440;

/** The whole drawing as command-line entries (one entry per line, "" = Enter). */
export const houseScript = (): string[] => {
  const s = new Script();
  s.cmd('UNITS', 'Architectural', '4');
  s.cmd('DIMSCALE', '3', 'DIMTSZ', '1', 'DIMTXT', `2.5`, 'DELOBJ', '3');
  const layers: [string, number][] = [
    ['A-WALL', 7], ['A-DOOR', 3], ['A-GLAZ', 4], ['A-TEXT', 2], ['A-DIMS', 1], ['A-SITE', 8], ['A-STAIR', 6], ['A-CAR', 9],
    ['3D-WALL', 254], ['3D-SLAB', 8], ['3D-GLASS', 151], ['3D-STAIR', 32], ['3D-SITE', 252], ['3D-LAWN', 96], ['3D-CAR', 1],
  ];
  for (const [n, c] of layers) s.cmd('-LAYER', 'New', n, 'Color', n, String(c), '');
  drawPlan(s, GROUND, 0, true);
  drawPlan(s, FIRST, 720, false);
  drawModel(s, MODEL_DX);
  s.setLayer('0');
  s.cmd('ZOOM', 'E');
  return s.lines;
};

/** AutoCAD-style script text (.scr): one entry per line. */
export const houseScr = () => `${houseScript().join('\n')}\n`;
