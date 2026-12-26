import {
  annoScale, annoVisible, colorRgb, effectiveColor, imageData, imageFrameMode, isImage, effectiveLineweight, effectiveLinetype, entityBBox, hatchRings, hatchSegments, INFINITE_EXTENT, leafEntities, linetypePattern,
  isWidePolyline, normAngle, patternUnit, widePolylinePolygons, toPrims, transformEntity, viewportAffine, viewportModelWindow, vportAxes, vportIsPlan, solidWorldMesh, vportBox, vportOutline, vpFrozen, DEFAULT_PAPER,
  type BBox, type CadEntity, type DocumentSnapshot, type Layer, type LayoutDef, type ViewportEntity,
} from '@opencad/cad-core';

/**
 * Format-neutral plot list shared by the SVG and PDF writers: world-space
 * paths with resolved color / lineweight / linetype, plus text runs. Only
 * plottable model-space objects are included (layer on, thawed, plot = yes).
 */
export type PathCmd =
  | { t: 'M'; x: number; y: number }
  | { t: 'L'; x: number; y: number }
  /** Arc around (cx, cy) from angle a0 by signed `sweep` (CCW positive). */
  | { t: 'A'; cx: number; cy: number; r: number; a0: number; sweep: number }
  | { t: 'Z' };

export interface PlotStyle { rgb: [number, number, number]; /** mm */ weight: number; /** world units, LTSCALE applied */ dash: number[] }
/** `clip`: draw only inside this rectangle, or inside `clip.poly` when set (model seen through a layout viewport). */
export type PlotItem = (
  | ({ kind: 'path'; cmds: PathCmd[] } & PlotStyle)
  /** Even-odd filled area (SOLID / gradient hatches; gradients plot as their first colour). */
  | ({ kind: 'fill'; cmds: PathCmd[] } & PlotStyle)
  | ({ kind: 'dot'; x: number; y: number } & PlotStyle)
  | ({ kind: 'text'; x: number; y: number; height: number; rotation: number; value: string; bold?: boolean; italic?: boolean } & PlotStyle)
  /**
   * Raster image: the picture's unit square maps to origin + u·sx + v·sy
   * (sy = 0 is the picture's bottom edge); drawn only inside `poly`.
   */
  | ({ kind: 'image'; data: string; w: number; h: number; origin: { x: number; y: number }; u: { x: number; y: number }; v: { x: number; y: number }; poly: { x: number; y: number }[]; opacity: number } & PlotStyle)
) & { clip?: BBox & { poly?: { x: number; y: number }[] } };

export interface PlotList {
  items: PlotItem[]; minX: number; minY: number; maxX: number; maxY: number;
  /** Set when plotting a layout: the sheet in mm, plotted 1:1. */
  sheet?: { name: string; w: number; h: number };
}

export interface PlotOptions {
  /** Print everything black (AutoCAD's monochrome.ctb). */
  monochrome?: boolean;
  /** Plot style table: acad.ctb, monochrome.ctb, grayscale.ctb or screening 50%.ctb (overrides `monochrome`). */
  plotStyle?: string;
  /** Plot this layout (sheet at 1:1, viewports clipped) instead of the model extents. */
  layout?: string;
}

/** %%d / %%p / %%c control codes → characters. */
export const decodeControlCodes = (s: string): string =>
  s.replace(/%%([dDpPcC%])/g, (_, c: string) => ({ d: '°', p: '±', c: 'Ø', '%': '%' })[c.toLowerCase()] ?? '');

const visibleLayer = (l: Layer | undefined) => !l || (l.on && !l.frozen && l.plot);

/** The plot style table in effect. */
const styleOf = (opts: PlotOptions, fallback?: string): string =>
  (opts.plotStyle ?? fallback ?? (opts.monochrome ? 'monochrome.ctb' : 'acad.ctb')).toLowerCase();

/** ACI 7 and near-white colors plot black on white paper; then the plot style table applies. */
const paperRgb = (rgb: [number, number, number], style: string): [number, number, number] => {
  if (style === 'monochrome.ctb') return [0, 0, 0];
  let [r, g, b] = rgb;
  if (r > 235 && g > 235 && b > 235) [r, g, b] = [0, 0, 0];
  if (style === 'grayscale.ctb') { const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b); return [y, y, y]; }
  if (style.startsWith('screening')) { const k = (Number(/(\d+)%/.exec(style)?.[1]) || 50) / 100; return [r, g, b].map((v) => Math.round(255 - (255 - v) * k)) as [number, number, number]; }
  return [r, g, b];
};

const bulgeArc = (ax: number, ay: number, bx: number, by: number, bulge: number): PathCmd => {
  const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
  const sweep = 4 * Math.atan(bulge);
  const k = (1 - bulge * bulge) / (4 * bulge);
  const cx = (ax + bx) / 2 - dy * k, cy = (ay + by) / 2 + dx * k;
  const r = d / 2 / Math.abs(Math.sin(sweep / 2));
  return { t: 'A', cx, cy, r, a0: Math.atan2(ay - cy, ax - cx), sweep };
};

/** Entity → path commands (world coordinates). `clip` bounds infinite lines. */
export const entityPath = (e: CadEntity, clip: { minX: number; minY: number; maxX: number; maxY: number }): PathCmd[] => {
  switch (e.type) {
    case 'LINE': return [{ t: 'M', x: e.start.x, y: e.start.y }, { t: 'L', x: e.end.x, y: e.end.y }];
    case 'CIRCLE': return [{ t: 'M', x: e.center.x + e.radius, y: e.center.y }, { t: 'A', cx: e.center.x, cy: e.center.y, r: e.radius, a0: 0, sweep: Math.PI * 2 }];
    case 'ARC': {
      const sweep = normAngle(e.endAngle - e.startAngle) || Math.PI * 2;
      return [
        { t: 'M', x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) },
        { t: 'A', cx: e.center.x, cy: e.center.y, r: e.radius, a0: e.startAngle, sweep },
      ];
    }
    case 'LWPOLYLINE': {
      const v = e.vertices;
      if (!v.length) return [];
      const out: PathCmd[] = [{ t: 'M', x: v[0]!.x, y: v[0]!.y }];
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const a = v[i]!, b = v[(i + 1) % v.length]!;
        if (Math.abs(a.bulge) < 1e-12 || (a.x === b.x && a.y === b.y)) out.push({ t: 'L', x: b.x, y: b.y });
        else out.push(bulgeArc(a.x, a.y, b.x, b.y, a.bulge));
      }
      if (e.closed) out.push({ t: 'Z' });
      return out;
    }
    case 'RAY': case 'XLINE': {
      const l = Math.hypot(e.dir.x, e.dir.y) || 1, dx = e.dir.x / l, dy = e.dir.y / l;
      const R = Math.hypot(clip.maxX - clip.minX, clip.maxY - clip.minY) + Math.hypot(e.base.x - (clip.minX + clip.maxX) / 2, e.base.y - (clip.minY + clip.maxY) / 2);
      const t0 = e.type === 'RAY' ? 0 : -R;
      return [{ t: 'M', x: e.base.x + dx * t0, y: e.base.y + dy * t0 }, { t: 'L', x: e.base.x + dx * R, y: e.base.y + dy * R }];
    }
    case 'ELLIPSE': case '3DSOLID': {
      // Line-segment prims; merge consecutive ones into polylines.
      const out: PathCmd[] = [];
      let px = NaN, py = NaN;
      for (const p of toPrims(e)) {
        if (p.kind !== 'line') continue;
        const ax = p.p.x, ay = p.p.y, bx = p.p.x + p.d.x, by = p.p.y + p.d.y;
        if (!(Math.abs(ax - px) <= 1e-9 && Math.abs(ay - py) <= 1e-9)) out.push({ t: 'M', x: ax, y: ay });
        out.push({ t: 'L', x: bx, y: by });
        px = bx; py = by;
      }
      return out;
    }
    case 'HATCH': {
      // Pattern hatches plot their pattern lines (boundaries aren't drawn, like AutoCAD).
      const segs = hatchSegments(e, hatchRings(e), 1) ?? [];
      const out: PathCmd[] = [];
      for (let i = 0; i < segs.length; i += 4) out.push({ t: 'M', x: segs[i]!, y: segs[i + 1]! }, { t: 'L', x: segs[i + 2]!, y: segs[i + 3]! });
      return out;
    }
    case 'INSERT': return leafEntities(e).flatMap((k) => entityPath(k, clip));
    case 'POINT': case 'TEXT': return [];
  }
};

const ringsPath = (rings: { x: number; y: number }[][]): PathCmd[] =>
  rings.flatMap((r) => [{ t: 'M' as const, x: r[0]!.x, y: r[0]!.y }, ...r.slice(1).map((p) => ({ t: 'L' as const, x: p.x, y: p.y })), { t: 'Z' as const }]);

/** Plot items for already-filtered leaf entities. */
const emitItems = (
  snap: DocumentSnapshot, ents: CadEntity[], layers: Map<string, Layer>, opts: PlotOptions,
  clip: { minX: number; minY: number; maxX: number; maxY: number }, items: PlotItem[], itemClip?: PlotItem['clip'],
): void => {
  const ltscale = Number(snap.sysvars.LTSCALE) || 1;
  const frames = imageFrameMode(snap) === 1;
  for (const e of ents) {
    const style: PlotStyle = {
      rgb: paperRgb(colorRgb(effectiveColor(e, layers)), styleOf(opts)),
      weight: effectiveLineweight(e, layers) / 100,
      dash: linetypePattern(effectiveLinetype(e, layers)).map((v) => v * ltscale),
    };
    if (isImage(e)) {
      const img = imageData(snap, e.image.id);
      if (img) {
        const { origin, u, v, fade } = e.image;
        items.push({ ...(itemClip && { clip: itemClip }), kind: 'image', data: img.data, w: img.w, h: img.h, origin, u, v, poly: e.vertices.map((p) => ({ x: p.x, y: p.y })), opacity: 1 - (fade ?? 0) / 100, ...style });
        if (!frames) continue;
      }
    }
    if (e.type === 'HATCH') {
      if (e.pattern === 'SOLID' || e.gradient) items.push({ ...(itemClip && { clip: itemClip }), kind: 'fill', cmds: ringsPath(hatchRings(e)), ...style, dash: [] });
      else {
        const segs = hatchSegments(e, hatchRings(e), patternUnit(snap.sysvars.INSUNITS)) ?? [];
        const cmds: PathCmd[] = [];
        for (let i = 0; i < segs.length; i += 4) cmds.push({ t: 'M', x: segs[i]!, y: segs[i + 1]! }, { t: 'L', x: segs[i + 2]!, y: segs[i + 3]! });
        if (cmds.length) items.push({ ...(itemClip && { clip: itemClip }), kind: 'path', cmds, ...style, dash: [] });
      }
    } else if (e.type === 'LWPOLYLINE' && isWidePolyline(e)) {
      // Wide polylines plot as filled outlines, like their on-screen fill.
      const tol = Math.max(clip.maxX - clip.minX, clip.maxY - clip.minY) / 4000 || 1e-6;
      for (const poly of widePolylinePolygons(e, tol)) items.push({ ...(itemClip && { clip: itemClip }), kind: 'fill', cmds: ringsPath([poly]), ...style, dash: [] });
    } else if (e.type === 'POINT') items.push({ ...(itemClip && { clip: itemClip }), kind: 'dot', x: e.position.x, y: e.position.y, ...style });
    else if (e.type === 'TEXT') {
      const value = decodeControlCodes(e.value);
      if (value.trim()) items.push({ ...(itemClip && { clip: itemClip }), kind: 'text', x: e.position.x, y: e.position.y, height: e.height, rotation: e.rotation, value, ...(e.bold && { bold: true }), ...(e.italic && { italic: true }), ...style });
    } else {
      const cmds = entityPath(e, clip);
      if (cmds.length) items.push({ ...(itemClip && { clip: itemClip }), kind: 'path', cmds, ...style });
    }
  }
};

const plotLayers = (snap: DocumentSnapshot) => new Map(snap.layers.map((l) => [l.name, l]));
const leaves = (e: CadEntity, layers: Map<string, Layer>) =>
  e.type === 'INSERT' || (e.type === 'TEXT' && e.mtext) ? leafEntities(e).filter((k) => visibleLayer(layers.get(k.layer))) : [e];

/**
 * A layout plotted at 1:1 on its sheet: paper-space objects, plus the model
 * seen through each viewport (scaled onto the sheet and clipped to the
 * viewport). Viewport edges plot only if their layer plots (VIEWPORTS doesn't).
 */
const layoutPlotList = (snap: DocumentSnapshot, layout: string, opts: PlotOptions): PlotList => {
  const layers = plotLayers(snap);
  const list = Array.isArray(snap.sysvars._LAYOUTS) ? (snap.sysvars._LAYOUTS as LayoutDef[]) : [];
  const def = list.find((l) => l.name === layout);
  const paper = def?.paper ?? DEFAULT_PAPER;
  // The layout's own plot style table (PAGESETUP) unless the plot asks for another.
  const style = opts.plotStyle ?? def?.plotStyle;
  opts = { ...opts, ...(style && { plotStyle: style }) };
  const items: PlotItem[] = [];
  const shown = (l: Layer | undefined) => !l || (l.on && !l.frozen);
  const vps = snap.entities.filter((e): e is ViewportEntity => e.type === 'LWPOLYLINE' && !!e.vport && e.space === layout && !e.vport.off && shown(layers.get(e.layer)));
  const model = snap.entities.filter((e) => (e.space ?? 'model') === 'model' && visibleLayer(layers.get(e.layer)));
  for (const vp of vps) {
    const win = viewportModelWindow(vp), box = vportBox(vp), m = viewportAffine(vp);
    const outline = vportOutline(vp);
    const clipTo = outline ? { ...box, poly: outline } : box;
    const inside = model.filter((e) => {
      if (vpFrozen(vp, e.layer)) return false;
      if (e.type === 'XLINE' || e.type === 'RAY') return true;
      const b = entityBBox(e);
      return b.maxX >= win.minX && b.minX <= win.maxX && b.maxY >= win.minY && b.minY <= win.maxY;
    });
    // Annotative objects at this viewport's scale (or hidden: ANNOALLVISIBLE = 0).
    // A 3D view maps circles to ellipses: curves are flattened first so the projection stays exact.
    const skew = !vportIsPlan(vp);
    const placed = inside.map((e) => annoVisible(snap, e, 1 / vp.vport.scale)).filter((e): e is CadEntity => !!e).flatMap((e) => leaves(e, layers))
      .filter((e) => !vpFrozen(vp, e.layer)).flatMap((e) => (skew && e.type === '3DSOLID' ? projectSolid(e, vp) : [transformEntity(skew ? flattenCurves(e) : e, m)]));
    emitItems(snap, placed, layers, opts, box, items, clipTo);
  }
  const paperEnts = snap.entities.filter((e) => e.space === layout && visibleLayer(layers.get(e.layer))).flatMap((e) => leaves(e, layers));
  emitItems(snap, paperEnts, layers, opts, { minX: 0, minY: 0, maxX: paper.w, maxY: paper.h }, items);
  return { items, minX: 0, minY: 0, maxX: paper.w, maxY: paper.h, sheet: { name: paper.name, w: paper.w, h: paper.h } };
};

/** A solid's display edges projected through a 3D viewport onto the sheet (Z included). */
const projectSolid = (e: Extract<CadEntity, { type: '3DSOLID' }>, vp: ViewportEntity): CadEntity[] => {
  const b = vportBox(vp), s = vp.vport.scale, { right: r, up: u } = vportAxes(vp);
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const T = [vp.vport.center.x, vp.vport.center.y, vp.vport.view?.z ?? 0];
  const P = (x: number, y: number, z: number) => {
    const d = [x - T[0]!, y - T[1]!, z - T[2]!];
    return { x: cx + s * (d[0]! * r[0] + d[1]! * r[1] + d[2]! * r[2]), y: cy + s * (d[0]! * u[0] + d[1]! * u[1] + d[2]! * u[2]) };
  };
  const { handle, layer, color, linetype, lineweight } = e;
  const out: CadEntity[] = [];
  for (const poly of solidWorldMesh(e).edges) {
    for (let k = 0; k + 5 < poly.length; k += 3) {
      out.push({ handle, layer, color, linetype, lineweight, type: 'LINE', start: P(poly[k]!, poly[k + 1]!, poly[k + 2]!), end: P(poly[k + 3]!, poly[k + 4]!, poly[k + 5]!) } as CadEntity);
    }
  }
  return out;
};

/** Circles, arcs, ellipses and bulged polylines as straight-segment polylines (for a skewing transform). */
const flattenCurves = (e: CadEntity): CadEntity => {
  if (!(e.type === 'CIRCLE' || e.type === 'ARC' || e.type === 'ELLIPSE' || (e.type === 'LWPOLYLINE' && !isWidePolyline(e) && !e.image && e.vertices.some((v) => v.bulge)))) return e;
  const pts: { x: number; y: number }[] = [];
  const push = (q: { x: number; y: number }) => { const l = pts[pts.length - 1]; if (!l || Math.hypot(l.x - q.x, l.y - q.y) > 1e-12) pts.push(q); };
  for (const p of toPrims(e)) {
    if (p.kind === 'line') { push({ x: p.p.x + p.d.x * p.t0, y: p.p.y + p.d.y * p.t0 }); push({ x: p.p.x + p.d.x * p.t1, y: p.p.y + p.d.y * p.t1 }); continue; }
    const sweep = p.full ? Math.PI * 2 : ((p.end - p.start) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
    const n = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 96));
    for (let i = 0; i <= n; i++) { const t = p.start + (sweep * i) / n; push({ x: p.c.x + p.r * Math.cos(t), y: p.c.y + p.r * Math.sin(t) }); }
  }
  const closed = e.type === 'CIRCLE' || (e.type === 'LWPOLYLINE' && e.closed) || (e.type === 'ELLIPSE' && Math.abs(Math.abs(e.endParam - e.startParam) - Math.PI * 2) < 1e-9);
  const { handle, layer, color, linetype, lineweight } = e;
  return { ...e, handle, layer, color, linetype, lineweight, type: 'LWPOLYLINE', vertices: pts.map((q) => ({ x: q.x, y: q.y, bulge: 0 })), closed } as unknown as CadEntity;
};

export const plotList = (snap: DocumentSnapshot, opts: PlotOptions = {}): PlotList => {
  if (opts.layout && opts.layout !== 'Model') return layoutPlotList(snap, opts.layout, opts);
  const layers = plotLayers(snap);
  // Block references plot their contents; each piece obeys its own layer's visibility.
  const k = annoScale(snap);
  const ents = snap.entities
    .filter((e) => (e.space ?? 'model') === 'model' && visibleLayer(layers.get(e.layer)))
    .map((e) => annoVisible(snap, e, k)).filter((e): e is CadEntity => !!e)
    .flatMap((e) => leaves(e, layers));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of ents) {
    const b = entityBBox(e);
    if (Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY)) >= INFINITE_EXTENT / 10) continue;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  }
  if (!(minX <= maxX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }
  if (maxX - minX < 1e-9) { minX -= 1; maxX += 1; }
  if (maxY - minY < 1e-9) { minY -= 1; maxY += 1; }
  const items: PlotItem[] = [];
  emitItems(snap, ents, layers, opts, { minX, minY, maxX, maxY }, items);
  return { items, minX, minY, maxX, maxY };
};

/** Split an arc into ≤ 90° cubic Bézier pieces: [x1,y1,x2,y2,x,y] per piece. */
export const arcToBeziers = (cx: number, cy: number, r: number, a0: number, sweep: number): number[][] => {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const d = sweep / n, k = (4 / 3) * Math.tan(d / 4);
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const s = a0 + d * i, e = s + d;
    const cs = Math.cos(s), ss = Math.sin(s), ce = Math.cos(e), se = Math.sin(e);
    out.push([cx + r * (cs - k * ss), cy + r * (ss + k * cs), cx + r * (ce + k * se), cy + r * (se - k * ce), cx + r * ce, cy + r * se]);
  }
  return out;
};
