import type { CadDocument } from '../document/CadDocument';
import type { CadEntity, EntityGeometry, Handle, PolylineEntity, VportMeta } from '../entities/types';
import type { BBox } from '../math/bbox';
import type { Vec2 } from '../math/vec';

/**
 * Paper-space layouts. A layout is a named sheet (paper size in mm); objects
 * drawn on it carry `space = <layout name>`. Viewports are closed polylines
 * in paper space with `vport` metadata saying which part of the model they
 * show and at what scale.
 *
 * State lives in system variables so it saves, undoes and syncs like the rest
 * of the drawing:
 *   _LAYOUTS  layout definitions, in tab order (undoable)
 *   CTAB      current tab: "Model" or a layout name (not undoable)
 *   _MSPACE   1 while working inside a viewport (MSPACE), 0 on paper
 *   CVPORT    handle of the active viewport while in MSPACE
 */

export interface PaperSize { name: string; w: number; h: number }
export interface LayoutDef {
  name: string;
  paper: PaperSize;
  /** Title block and first viewport have been created (first visit). */
  init?: boolean;
  /** Plot style table used when this layout is plotted (PAGESETUP). */
  plotStyle?: string;
}

/**
 * Built-in plot style tables (CTB): acad.ctb plots object colours,
 * monochrome.ctb plots everything black, grayscale.ctb converts colours to
 * greys, and screening 50%.ctb lightens everything by half.
 */
export const PLOT_STYLES = ['acad.ctb', 'monochrome.ctb', 'grayscale.ctb', 'screening 50%.ctb'] as const;
export type PlotStyleName = (typeof PLOT_STYLES)[number];

/** A named page setup (PAGESETUP Save/Restore): paper, orientation and plot style, reusable across layouts. */
export interface NamedPageSetup { name: string; paper: PaperSize; plotStyle: string }

export const pageSetups = (doc: CadDocument): NamedPageSetup[] =>
  Array.isArray(doc.sysvars._PAGESETUPS) ? (doc.sysvars._PAGESETUPS as NamedPageSetup[]) : [];
export const savePageSetups = (doc: CadDocument, list: NamedPageSetup[]): void => doc.setSysVar('_PAGESETUPS', list);

/** Sheet sizes in mm, landscape (w ≥ h). */
export const PAPER_SIZES: PaperSize[] = [
  { name: 'ISO A4', w: 297, h: 210 }, { name: 'ISO A3', w: 420, h: 297 }, { name: 'ISO A2', w: 594, h: 420 },
  { name: 'ISO A1', w: 841, h: 594 }, { name: 'ISO A0', w: 1189, h: 841 },
  { name: 'ANSI A', w: 279.4, h: 215.9 }, { name: 'ANSI B', w: 431.8, h: 279.4 }, { name: 'ANSI C', w: 558.8, h: 431.8 },
  { name: 'ANSI D', w: 863.6, h: 558.8 }, { name: 'ANSI E', w: 1117.6, h: 863.6 },
  { name: 'ARCH A', w: 304.8, h: 228.6 }, { name: 'ARCH B', w: 457.2, h: 304.8 }, { name: 'ARCH C', w: 609.6, h: 457.2 },
  { name: 'ARCH D', w: 914.4, h: 609.6 }, { name: 'ARCH E', w: 1219.2, h: 914.4 },
];
export const DEFAULT_PAPER = PAPER_SIZES[1]!;
/** Paper margin (printable area inset), mm. */
export const PAPER_MARGIN = 10;
export const VPORT_LAYER = 'VIEWPORTS';

const LAYOUT_NAME = /^[^<>/\\":;?*|,=`]{1,255}$/;

export const layoutList = (doc: CadDocument): LayoutDef[] => {
  const v = doc.sysvars._LAYOUTS;
  if (Array.isArray(v) && v.length) return v as LayoutDef[];
  return [{ name: 'Layout1', paper: DEFAULT_PAPER }, { name: 'Layout2', paper: DEFAULT_PAPER }];
};

export const getLayout = (doc: CadDocument, name: string): LayoutDef | undefined =>
  layoutList(doc).find((l) => l.name.toLowerCase() === name.toLowerCase());

export const saveLayouts = (doc: CadDocument, list: LayoutDef[]): void => doc.setSysVar('_LAYOUTS', list.map((l) => ({ ...l })));

/** Current tab: "Model" or a layout name. */
export const currentTab = (doc: CadDocument): string => {
  const t = doc.sysvars.CTAB;
  return typeof t === 'string' && (t === 'Model' || getLayout(doc, t)) ? t : 'Model';
};

export const inPaperTab = (doc: CadDocument): boolean => currentTab(doc) !== 'Model';
export const inModelSpaceViewport = (doc: CadDocument): boolean => inPaperTab(doc) && !!doc.sysvars._MSPACE;

// ─── Viewports ───────────────────────────────────────────────────────────────

export type ViewportEntity = PolylineEntity & { vport: VportMeta };
export const isViewport = (e: CadEntity | undefined): e is ViewportEntity => !!e && e.type === 'LWPOLYLINE' && !!e.vport;

/** Viewports on a layout, in drawing order. */
export const layoutViewports = (doc: CadDocument, layout: string): ViewportEntity[] =>
  [...doc.entities.values()].filter((e): e is ViewportEntity => isViewport(e) && e.space === layout);

export const vportBox = (e: PolylineEntity): BBox => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of e.vertices) { minX = Math.min(minX, v.x); minY = Math.min(minY, v.y); maxX = Math.max(maxX, v.x); maxY = Math.max(maxY, v.y); }
  return { minX, minY, maxX, maxY };
};

/**
 * A non-rectangular viewport's clip outline in paper units (arcs sampled), or
 * null for a plain axis-aligned rectangle.
 */
export const vportOutline = (e: PolylineEntity): Vec2[] | null => {
  const vs = e.vertices;
  if (vs.length === 4 && vs.every((v) => !v.bulge)) {
    const b = vportBox(e), eps = 1e-9 * Math.max(1, b.maxX - b.minX, b.maxY - b.minY);
    const onCorner = vs.every((v) => (Math.abs(v.x - b.minX) < eps || Math.abs(v.x - b.maxX) < eps) && (Math.abs(v.y - b.minY) < eps || Math.abs(v.y - b.maxY) < eps));
    if (onCorner) return null;
  }
  const out: Vec2[] = [];
  vs.forEach((a, i) => {
    out.push({ x: a.x, y: a.y });
    if (!a.bulge) return;
    const b = vs[(i + 1) % vs.length]!;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) return;
    const sweep = 4 * Math.atan(a.bulge), r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
    const hh = r * Math.cos(sweep / 2) * Math.sign(a.bulge);
    const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * hh, cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * hh;
    const a0 = Math.atan2(a.y - cy, a.x - cx), k = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 32)));
    for (let j = 1; j < k; j++) out.push({ x: cx + r * Math.cos(a0 + (sweep * j) / k), y: cy + r * Math.sin(a0 + (sweep * j) / k) });
  });
  return out;
};

/** Is the layer frozen in this viewport (VPLAYER)? */
export const vpFrozen = (vp: ViewportEntity, layer: string): boolean => !!vp.vport.frozen?.some((l) => l.toUpperCase() === layer.toUpperCase());

/** Camera right and up axes of a viewport's view (plan: X and Y). */
export const vportAxes = (vp: ViewportEntity): { right: [number, number, number]; up: [number, number, number] } => {
  const q = vp.vport.view?.q;
  if (!q) return { right: [1, 0, 0], up: [0, 1, 0] };
  const rot = (vx: number, vy: number, vz: number): [number, number, number] => {
    // v' = v + 2w(q×v) + 2 q×(q×v)
    const tx = 2 * (q.y * vz - q.z * vy), ty = 2 * (q.z * vx - q.x * vz), tz = 2 * (q.x * vy - q.y * vx);
    return [vx + q.w * tx + (q.y * tz - q.z * ty), vy + q.w * ty + (q.z * tx - q.x * tz), vz + q.w * tz + (q.x * ty - q.y * tx)];
  };
  return { right: rot(1, 0, 0), up: rot(0, 1, 0) };
};

/** Does the viewport look straight down (plan view, possibly twisted)? */
export const vportIsPlan = (vp: ViewportEntity): boolean => {
  const { right: r, up: u } = vportAxes(vp);
  return Math.abs(r[0] * u[1] - r[1] * u[0]) > 1 - 1e-9;
};

/**
 * Affine (a b c d e f, as in math/affine) taking model coordinates on the
 * XY plane onto the sheet through a viewport. A 3D (orthographic) view still
 * maps the XY plane affinely, so 2D geometry plots in any view direction.
 */
export const viewportAffine = (vp: ViewportEntity) => {
  const b = vportBox(vp), s = vp.vport.scale;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const { right: r, up: u } = vportAxes(vp);
  const T = { x: vp.vport.center.x, y: vp.vport.center.y, z: vp.vport.view?.z ?? 0 };
  // paper = c + s·(dot(P − T, right), dot(P − T, up)) with P = (x, y, 0)
  const tr = T.x * r[0] + T.y * r[1] + T.z * r[2], tu = T.x * u[0] + T.y * u[1] + T.z * u[2];
  return { a: s * r[0], b: s * u[0], c: s * r[1], d: s * u[1], e: cx - s * tr, f: cy - s * tu };
};

/** Model point → paper point through a viewport. */
export const modelToPaper = (vp: ViewportEntity, p: Vec2): Vec2 => {
  const m = viewportAffine(vp);
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
};

/**
 * Paper point → model point on the XY plane through a viewport. In an
 * edge-on view (Front, Left…) the plane can't be hit, so the point on the
 * plane through the viewport's centre facing the camera is used instead.
 */
export const paperToModel = (vp: ViewportEntity, p: Vec2): Vec2 => {
  const m = viewportAffine(vp);
  const det = m.a * m.d - m.b * m.c, s = vp.vport.scale;
  if (Math.abs(det) > 1e-9 * s * s) {
    const x = p.x - m.e, y = p.y - m.f;
    return { x: (m.d * x - m.c * y) / det, y: (-m.b * x + m.a * y) / det };
  }
  const b = vportBox(vp), { right: r, up: u } = vportAxes(vp);
  const dx = (p.x - (b.minX + b.maxX) / 2) / s, dy = (p.y - (b.minY + b.maxY) / 2) / s;
  return { x: vp.vport.center.x + r[0] * dx + u[0] * dy, y: vp.vport.center.y + r[1] * dx + u[1] * dy };
};

/** Model area a viewport shows (on the XY plane; everything for a non-plan view). */
export const viewportModelWindow = (vp: ViewportEntity): BBox => {
  if (!vportIsPlan(vp)) return { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
  const b = vportBox(vp);
  const pts = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(([x, y]) => paperToModel(vp, { x: x!, y: y! }));
  return { minX: Math.min(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxX: Math.max(...pts.map((q) => q.x)), maxY: Math.max(...pts.map((q) => q.y)) };
};

// ─── Scales ──────────────────────────────────────────────────────────────────

/** Millimetres per drawing unit (INSUNITS). */
export const mmPerDrawingUnit = (insunits: unknown): number =>
  ({ 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 } as Record<number, number>)[Number(insunits)] ?? 1;

export const isImperial = (doc: { sysvars: Record<string, unknown> }): boolean => [1, 2].includes(Number(doc.sysvars.INSUNITS));

/** Standard scales as real ratios (paper length / real length). */
const METRIC_RATIOS = [10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 25, 1 / 50, 1 / 100, 1 / 200, 1 / 250, 1 / 500, 1 / 1000, 1 / 2000, 1 / 5000];
const ARCH_SCALES: [number, string][] = [
  [1, '1:1'], [1 / 4, '3"=1\'-0"'], [1 / 8, '1-1/2"=1\'-0"'], [1 / 12, '1"=1\'-0"'], [1 / 16, '3/4"=1\'-0"'], [1 / 24, '1/2"=1\'-0"'],
  [1 / 32, '3/8"=1\'-0"'], [1 / 48, '1/4"=1\'-0"'], [1 / 64, '3/16"=1\'-0"'], [1 / 96, '1/8"=1\'-0"'], [1 / 128, '3/32"=1\'-0"'], [1 / 192, '1/16"=1\'-0"'],
];

const ratioLabel = (r: number): string => {
  if (r >= 1) { const n = Math.round(r * 1000) / 1000; return `${n}:1`; }
  const n = Math.round((1 / r) * 1000) / 1000;
  return `1:${n}`;
};

/** Viewport scale (paper mm per model unit) → readable label ("1:100", "1/4\"=1'-0\""). */
export const scaleLabel = (doc: CadDocument, scale: number): string => {
  const r = scale / mmPerDrawingUnit(doc.sysvars.INSUNITS);
  if (isImperial(doc)) for (const [v, l] of ARCH_SCALES) if (Math.abs(v / r - 1) < 1e-6) return l;
  return ratioLabel(r);
};

/** The standard scale list for the drawing's units: [scale, label][]. */
export const standardScales = (doc: CadDocument): [number, string][] => {
  const mm = mmPerDrawingUnit(doc.sysvars.INSUNITS);
  return isImperial(doc) ? ARCH_SCALES.map(([r, l]) => [r * mm, l]) : METRIC_RATIOS.map((r) => [r * mm, ratioLabel(r)]);
};

/**
 * Parse a scale as typed: "1:100", "1/100", "0.01", "1/100xp",
 * "1/4\"=1'", "1/4\"=1'-0\"", "3\"=1'-0\"". Returns paper mm per model unit.
 */
export const parseScale = (doc: { sysvars: Record<string, unknown> }, text: string): number | null => {
  const t = text.trim().toLowerCase().replace(/xp$/, '').trim();
  const mm = mmPerDrawingUnit(doc.sysvars.INSUNITS);
  const num = (s: string): number => {
    const m = /^(\d+)-(\d+)\/(\d+)$/.exec(s.trim());
    if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
    const f = /^(\d*\.?\d+)\/(\d*\.?\d+)$/.exec(s.trim());
    if (f) return Number(f[1]) / Number(f[2]);
    return Number(s.trim());
  };
  const arch = /^(.+?)"\s*=\s*(\d+(?:\.\d+)?)'(?:\s*-?\s*(\d+(?:\.\d+)?)")?$/.exec(t);
  if (arch) {
    const paperIn = num(arch[1]!), realIn = Number(arch[2]) * 12 + Number(arch[3] ?? 0);
    const r = paperIn / realIn;
    return r > 0 && Number.isFinite(r) ? r * mm : null;
  }
  const ratio = /^(\d*\.?\d+)\s*:\s*(\d*\.?\d+)$/.exec(t);
  if (ratio) { const r = Number(ratio[1]) / Number(ratio[2]); return r > 0 && Number.isFinite(r) ? r * mm : null; }
  const n = num(t);
  // A bare number or fraction is a ZOOM-style XP factor: paper units per model unit.
  return n > 0 && Number.isFinite(n) ? n : null;
};

/** Largest standard scale that fits `model` into `paper` (both sizes). */
export const fitScale = (doc: CadDocument, modelW: number, modelH: number, paperW: number, paperH: number): number => {
  const exact = Math.min(paperW / Math.max(modelW, 1e-9), paperH / Math.max(modelH, 1e-9));
  const fits = standardScales(doc).map(([s]) => s).filter((s) => s <= exact * 1.0000001).sort((a, b) => b - a);
  return fits[0] ?? exact;
};

// ─── Model extents ───────────────────────────────────────────────────────────

/** Extents of visible model-space objects (null when the model is empty). */
export const modelExtents = (doc: CadDocument): BBox | null => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of doc.entities.values()) {
    if ((e.space ?? 'model') !== 'model' || e.type === 'XLINE' || e.type === 'RAY' || !doc.layerVisible(e)) continue;
    const b = doc.index.bboxOf(e.handle);
    if (!b) continue;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
};

/** A viewport meta that frames the model extents inside a paper rectangle at a standard scale. */
export const fitModelInto = (doc: CadDocument, box: BBox): VportMeta => {
  const ext = modelExtents(doc);
  const pw = box.maxX - box.minX, ph = box.maxY - box.minY;
  if (!ext) return { center: { x: pw / 2, y: ph / 2 }, scale: 1 };
  const mw = (ext.maxX - ext.minX) * 1.08, mh = (ext.maxY - ext.minY) * 1.08;
  return { center: { x: (ext.minX + ext.maxX) / 2, y: (ext.minY + ext.maxY) / 2 }, scale: fitScale(doc, mw, mh, pw, ph) };
};

// ─── Creating viewports and title blocks ─────────────────────────────────────

const ensureVportLayer = (doc: CadDocument): string => {
  if (!doc.layers.has(VPORT_LAYER)) doc.addLayer(VPORT_LAYER, { color: { kind: 'aci', index: 8 }, plot: false });
  return VPORT_LAYER;
};

const rect = (b: BBox) => [
  { x: b.minX, y: b.minY, bulge: 0 }, { x: b.maxX, y: b.minY, bulge: 0 }, { x: b.maxX, y: b.maxY, bulge: 0 }, { x: b.minX, y: b.maxY, bulge: 0 },
];

/** Add a rectangular viewport on a layout. `meta` defaults to "fit the model at a standard scale". */
export const addViewport = (doc: CadDocument, layout: string, box: BBox, meta?: VportMeta): ViewportEntity => {
  const layer = ensureVportLayer(doc);
  const b = { minX: Math.min(box.minX, box.maxX), minY: Math.min(box.minY, box.maxY), maxX: Math.max(box.minX, box.maxX), maxY: Math.max(box.minY, box.maxY) };
  return doc.addEntity(
    { type: 'LWPOLYLINE', vertices: rect(b), closed: true, constantWidth: 0, vport: meta ?? fitModelInto(doc, b) } as EntityGeometry,
    { space: layout, layer },
  ) as ViewportEntity;
};

/** Printable area of a sheet (inside the margin). */
export const printableArea = (paper: PaperSize): BBox =>
  ({ minX: PAPER_MARGIN, minY: PAPER_MARGIN, maxX: paper.w - PAPER_MARGIN, maxY: paper.h - PAPER_MARGIN });

/** Border and title block in paper space (plain lines and text, so they plot and can be edited). */
export const addTitleBlock = (doc: CadDocument, layout: LayoutDef): Handle[] => {
  const p = printableArea(layout.paper);
  const add = (g: EntityGeometry) => doc.addEntity(g, { space: layout.name, layer: '0' }).handle;
  const line = (x0: number, y0: number, x1: number, y1: number) => add({ type: 'LINE', start: { x: x0, y: y0 }, end: { x: x1, y: y1 } } as EntityGeometry);
  const text = (x: number, y: number, h: number, value: string) => add({ type: 'TEXT', position: { x, y }, height: h, rotation: 0, value, style: 'Standard' } as EntityGeometry);
  const hs = [add({ type: 'LWPOLYLINE', vertices: rect(p), closed: true, constantWidth: 0 } as EntityGeometry)];
  const tw = Math.min(180, (p.maxX - p.minX) * 0.5), th = 32;
  const x0 = p.maxX - tw, y0 = p.minY, xm = x0 + tw * 0.62;
  hs.push(line(x0, y0, x0, y0 + th), line(x0, y0 + th, p.maxX, y0 + th), line(x0, y0 + th / 2, p.maxX, y0 + th / 2), line(xm, y0, xm, y0 + th));
  const s = Math.min(1, tw / 180);
  hs.push(
    text(x0 + 3, y0 + th - 6 * s, 2 * s, 'PROJECT'), text(x0 + 3, y0 + th / 2 + 3, 3.5 * s, 'PROJECT NAME'),
    text(x0 + 3, y0 + th / 2 - 6 * s, 2 * s, 'DRAWING TITLE'), text(x0 + 3, y0 + 3, 3.5 * s, layout.name.toUpperCase()),
    text(xm + 3, y0 + th - 6 * s, 2 * s, 'DRAWN BY'), text(xm + 3, y0 + th / 2 + 3, 3 * s, '-'),
    text(xm + 3, y0 + th / 2 - 6 * s, 2 * s, 'SHEET / DATE'), text(xm + 3, y0 + 3, 3 * s, '1 OF 1'),
  );
  return hs;
};

/** Default viewport rectangle: the printable area above the title block, with a small gap. */
export const defaultViewportBox = (paper: PaperSize): BBox => {
  const p = printableArea(paper);
  return { minX: p.minX + 5, minY: p.minY + 32 + 5, maxX: p.maxX - 5, maxY: p.maxY - 5 };
};

/** First visit to a layout: border, title block and one viewport showing the whole model. */
export const initLayout = (doc: CadDocument, name: string): void => {
  const list = layoutList(doc);
  const i = list.findIndex((l) => l.name === name);
  if (i < 0 || list[i]!.init) return;
  doc.batch(() => {
    const def = list[i]!;
    const hasPaper = [...doc.entities.values()].some((e) => e.space === name);
    if (!hasPaper) {
      addTitleBlock(doc, def);
      addViewport(doc, name, defaultViewportBox(def.paper));
    }
    saveLayouts(doc, list.map((l, k) => (k === i ? { ...l, init: true } : l)));
  });
};

/** Switch tabs ("Model" or a layout name). Creates the layout's first viewport on the first visit. */
export const switchLayout = (doc: CadDocument, name: string): void => {
  if (name !== 'Model' && !getLayout(doc, name)) throw new Error(`Layout "${name}" not found`);
  const real = name === 'Model' ? 'Model' : getLayout(doc, name)!.name;
  doc.setSysVar('_MSPACE', 0, { record: false });
  doc.setSysVar('CVPORT', null, { record: false });
  doc.setSysVar('CTAB', real, { record: false });
  if (real !== 'Model') initLayout(doc, real);
};

/** Enter a viewport (MSPACE). */
export const enterViewport = (doc: CadDocument, vp: ViewportEntity): void => {
  doc.setSysVar('CVPORT', vp.handle, { record: false });
  doc.setSysVar('_MSPACE', 1, { record: false });
};

/** Back to paper (PSPACE). */
export const exitViewport = (doc: CadDocument): void => {
  doc.setSysVar('_MSPACE', 0, { record: false });
  doc.setSysVar('CVPORT', null, { record: false });
};

/** Active viewport in MSPACE, if any. */
export const activeViewport = (doc: CadDocument): ViewportEntity | null => {
  if (!inModelSpaceViewport(doc)) return null;
  const e = doc.get(doc.sysvars.CVPORT as Handle);
  return isViewport(e) && e.space === currentTab(doc) ? e : null;
};

export const validLayoutName = (name: string): boolean => LAYOUT_NAME.test(name) && name.toLowerCase() !== 'model';

/** Next free "LayoutN" name. */
export const nextLayoutName = (doc: CadDocument): string => {
  const names = new Set(layoutList(doc).map((l) => l.name.toLowerCase()));
  let n = 1; while (names.has(`layout${n}`)) n++;
  return `Layout${n}`;
};

/** Paper-space objects of a layout. */
export const layoutEntities = (doc: CadDocument, layout: string): CadEntity[] =>
  [...doc.entities.values()].filter((e) => e.space === layout);
