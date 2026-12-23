import { transformEntity } from '../entities/geometry';
import type { CadEntity, Handle, PolylineVertex } from '../entities/types';
import {
  activeViewport, addViewport, currentTab, enterViewport, exitViewport, fitModelInto, getLayout, inModelSpaceViewport, inPaperTab,
  isViewport, layoutEntities, paperToModel, vportOutline, pageSetups, PLOT_STYLES, savePageSetups, layoutList, layoutViewports, nextLayoutName, PAPER_SIZES, parseScale, printableArea, saveLayouts,
  scaleLabel, switchLayout, validLayoutName, viewportAffine, vportBox, type LayoutDef, type NamedPageSetup, type PaperSize, type ViewportEntity,
} from '../layout/layouts';
import type { BBox } from '../math/bbox';
import type { Vec2 } from '../math/vec';
import { isPoint, selectObjects } from './builtins';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Paper space: LAYOUT, MVIEW, VPORTS, MSPACE, PSPACE, MODEL, VPSCALE,
 * CHSPACE, PAGESETUP.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const NOT_IN_MODEL = '** Command not allowed in Model Tab **';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Ask for a layout name, defaulting to the current one. */
function* askLayout(ctx: CommandContext, message: string, def?: string): Gen<LayoutDef | null> {
  const cur = def ?? (inPaperTab(ctx.doc) ? currentTab(ctx.doc) : layoutList(ctx.doc)[0]!.name);
  const r = yield { type: 'string', message, defaultValue: cur };
  if (r.kind !== 'string') return null;
  const l = getLayout(ctx.doc, r.value.trim() || cur);
  if (!l) ctx.print(`Layout "${r.value}" not found.`);
  return l ?? null;
}

// ─── LAYOUT ──────────────────────────────────────────────────────────────────

const LAYOUT: CommandDefinition = {
  name: 'LAYOUT',
  *run(ctx) {
    const doc = ctx.doc;
    const k = yield { type: 'keyword', message: 'Enter layout option', keywords: ['Copy', 'Delete', 'New', 'Rename', 'Set', '?'], defaultValue: 'Set' };
    if (k.kind !== 'keyword') return;
    const list = layoutList(doc);
    switch (k.value) {
      case '?':
        ctx.print(`Layouts: ${list.map((l) => `${l.name} (${l.paper.name})`).join(', ')}`);
        return;
      case 'Set': {
        const l = yield* askLayout(ctx, 'Enter layout to make current');
        if (l) switchLayout(doc, l.name);
        return;
      }
      case 'New': {
        const r = yield { type: 'string', message: 'Enter name of new layout', defaultValue: nextLayoutName(doc) };
        if (r.kind !== 'string') return;
        const name = r.value.trim() || nextLayoutName(doc);
        if (!validLayoutName(name)) { ctx.print('Invalid layout name.'); return; }
        if (getLayout(doc, name)) { ctx.print(`Layout "${name}" already exists.`); return; }
        const paper = (inPaperTab(doc) ? getLayout(doc, currentTab(doc))?.paper : undefined) ?? list[0]!.paper;
        saveLayouts(doc, [...list, { name, paper }]);
        ctx.print(`Layout "${name}" created.`);
        return;
      }
      case 'Copy': {
        const src = yield* askLayout(ctx, 'Enter name of layout to copy');
        if (!src) return;
        let def = `${src.name} (2)`, n = 2;
        while (getLayout(doc, def)) def = `${src.name} (${++n})`;
        const r = yield { type: 'string', message: 'Enter layout name for copy', defaultValue: def };
        if (r.kind !== 'string') return;
        const name = r.value.trim() || def;
        if (!validLayoutName(name) || getLayout(doc, name)) { ctx.print(`Layout "${name}" is invalid or already exists.`); return; }
        doc.batch(() => {
          saveLayouts(doc, [...list, { ...structuredClone(src), name, init: true }]);
          for (const e of layoutEntities(doc, src.name)) {
            const { handle: _h, ...rest } = structuredClone(e);
            doc.addEntity({ ...rest, space: name } as never, { ...rest, space: name });
          }
        });
        ctx.print(`Layout "${src.name}" copied to "${name}".`);
        return;
      }
      case 'Delete': {
        const l = yield* askLayout(ctx, 'Enter name of layout to delete');
        if (!l) return;
        if (list.length <= 1) { ctx.print('A drawing must keep at least one layout.'); return; }
        doc.batch(() => {
          if (currentTab(doc) === l.name) switchLayout(doc, 'Model');
          for (const e of layoutEntities(doc, l.name)) doc.deleteEntity(e.handle);
          saveLayouts(doc, list.filter((x) => x.name !== l.name));
        });
        ctx.print(`Layout "${l.name}" deleted.`);
        return;
      }
      case 'Rename': {
        const l = yield* askLayout(ctx, 'Enter layout to rename');
        if (!l) return;
        const r = yield { type: 'string', message: 'Enter new layout name', defaultValue: l.name };
        if (r.kind !== 'string') return;
        const name = r.value.trim();
        if (!name || name === l.name) return;
        if (!validLayoutName(name) || (getLayout(doc, name) && name.toLowerCase() !== l.name.toLowerCase())) { ctx.print(`Layout "${name}" is invalid or already exists.`); return; }
        const wasCurrent = currentTab(doc) === l.name;
        doc.batch(() => {
          saveLayouts(doc, list.map((x) => (x.name === l.name ? { ...x, name } : x)));
          for (const e of layoutEntities(doc, l.name)) doc.modifyEntity(e.handle, (x) => ({ ...x, space: name }));
        });
        if (wasCurrent) doc.setSysVar('CTAB', name, { record: false });
        ctx.print(`Layout "${l.name}" renamed to "${name}".`);
        return;
      }
    }
  },
};

// ─── MVIEW / VPORTS ──────────────────────────────────────────────────────────

const split2 = (b: BBox, horizontal: boolean): BBox[] => {
  if (horizontal) { const my = (b.minY + b.maxY) / 2; return [{ ...b, minY: my }, { ...b, maxY: my }]; }
  const mx = (b.minX + b.maxX) / 2;
  return [{ ...b, maxX: mx }, { ...b, minX: mx }];
};

const split3 = (b: BBox, how: string): BBox[] => {
  const mx = (b.minX + b.maxX) / 2, my = (b.minY + b.maxY) / 2;
  const w = (b.maxX - b.minX) / 3, h = (b.maxY - b.minY) / 3;
  switch (how) {
    case 'Horizontal': return [0, 1, 2].map((i) => ({ ...b, minY: b.maxY - (i + 1) * h, maxY: b.maxY - i * h }));
    case 'Vertical': return [0, 1, 2].map((i) => ({ ...b, minX: b.minX + i * w, maxX: b.minX + (i + 1) * w }));
    case 'Above': return [{ ...b, minY: my }, { ...b, maxY: my, maxX: mx }, { ...b, maxY: my, minX: mx }];
    case 'Below': return [{ ...b, maxY: my }, { ...b, minY: my, maxX: mx }, { ...b, minY: my, minX: mx }];
    case 'Left': return [{ ...b, maxX: mx }, { ...b, minX: mx, minY: my }, { ...b, minX: mx, maxY: my }];
    default: return [{ ...b, minX: mx }, { ...b, maxX: mx, minY: my }, { ...b, maxX: mx, maxY: my }];
  }
};

const split4 = (b: BBox): BBox[] => split2(b, true).flatMap((r) => split2(r, false));

/** "Specify first corner or [Fit] <Fit>": an area on the sheet. */
function* askArea(ctx: CommandContext, layout: LayoutDef): Gen<BBox | null> {
  const a = yield { type: 'point', message: 'Specify first corner or', keywords: ['Fit'], defaultValue: 'Fit', allowNone: true };
  if (a.kind === 'keyword' || a.kind === 'none') return printableArea(layout.paper);
  if (!isPoint(a)) return null;
  const b = yield { type: 'point', message: 'Specify opposite corner', base: a.point };
  if (!isPoint(b)) return null;
  return { minX: Math.min(a.point.x, b.point.x), minY: Math.min(a.point.y, b.point.y), maxX: Math.max(a.point.x, b.point.x), maxY: Math.max(a.point.y, b.point.y) };
}

function* pickViewports(ctx: CommandContext): Gen<ViewportEntity[]> {
  const hs = yield* selectObjects(ctx);
  return hs.map((h) => ctx.doc.get(h)).filter(isViewport);
}

function* splitViewports(ctx: CommandContext, layout: LayoutDef, n: number): Gen<number> {
  let boxes: BBox[] | null = null;
  if (n === 1) {
    const area = yield* askArea(ctx, layout);
    boxes = area ? [area] : null;
  } else if (n === 2) {
    const k = yield { type: 'keyword', message: 'Enter viewport arrangement', keywords: ['Horizontal', 'Vertical'], defaultValue: 'Vertical' };
    if (k.kind !== 'keyword') return 0;
    const area = yield* askArea(ctx, layout);
    boxes = area ? split2(area, k.value === 'Horizontal') : null;
  } else if (n === 3) {
    const k = yield { type: 'keyword', message: 'Enter viewport arrangement', keywords: ['Horizontal', 'Vertical', 'Above', 'Below', 'Left', 'Right'], defaultValue: 'Right' };
    if (k.kind !== 'keyword') return 0;
    const area = yield* askArea(ctx, layout);
    boxes = area ? split3(area, k.value) : null;
  } else {
    const area = yield* askArea(ctx, layout);
    boxes = area ? split4(area) : null;
  }
  if (!boxes) return 0;
  const bs = boxes;
  ctx.doc.batch(() => { for (const b of bs) addViewport(ctx.doc, layout.name, b); });
  return bs.length;
}

/** Paper tab required; drops out of MSPACE (MVIEW works on paper). */
const needPaper = (ctx: CommandContext): LayoutDef | null => {
  if (!inPaperTab(ctx.doc)) { ctx.print(NOT_IN_MODEL); return null; }
  if (inModelSpaceViewport(ctx.doc)) exitViewport(ctx.doc);
  return getLayout(ctx.doc, currentTab(ctx.doc)) ?? null;
};

const MVIEW: CommandDefinition = {
  name: 'MVIEW',
  *run(ctx) {
    const layout = needPaper(ctx);
    if (!layout) return;
    const r = yield {
      type: 'point', message: 'Specify corner of viewport or', keywords: ['ON', 'OFF', 'Fit', 'Lock', 'Object', 'Polygonal', '2', '3', '4'],
      defaultValue: 'Fit', allowNone: true,
    };
    if (isPoint(r)) {
      const b = yield { type: 'point', message: 'Specify opposite corner', base: r.point };
      if (!isPoint(b)) return;
      addViewport(ctx.doc, layout.name, { minX: r.point.x, minY: r.point.y, maxX: b.point.x, maxY: b.point.y });
      return;
    }
    const k = r.kind === 'keyword' ? r.value : r.kind === 'none' ? 'Fit' : null;
    switch (k) {
      case 'Fit': addViewport(ctx.doc, layout.name, printableArea(layout.paper)); return;
      case 'Polygonal': {
        const pts = yield* pickPolygon(ctx);
        if (!pts) return;
        const vp = addViewport(ctx.doc, layout.name, bboxOfPoints(pts));
        ctx.doc.modifyEntity(vp.handle, (e) => (e.type === 'LWPOLYLINE' ? { ...e, vertices: pts.map((p) => ({ x: p.x, y: p.y, bulge: 0 })) } : e));
        return;
      }
      case '2': case '3': case '4': {
        const n = yield* splitViewports(ctx, layout, Number(k));
        if (n) ctx.print(`${plural(n, 'viewport')} created.`);
        return;
      }
      case 'ON': case 'OFF': {
        const vps = yield* pickViewports(ctx);
        ctx.doc.batch(() => { for (const v of vps) ctx.doc.modifyEntity(v.handle, (e) => (isViewport(e) ? { ...e, vport: { ...e.vport, off: k === 'OFF' } } : e)); });
        ctx.print(`${plural(vps.length, 'viewport')} turned ${k}.`);
        return;
      }
      case 'Lock': {
        const s = yield { type: 'keyword', message: 'Viewport View Locking', keywords: ['ON', 'OFF'], defaultValue: 'ON' };
        if (s.kind !== 'keyword') return;
        const vps = yield* pickViewports(ctx);
        ctx.doc.batch(() => { for (const v of vps) ctx.doc.modifyEntity(v.handle, (e) => (isViewport(e) ? { ...e, vport: { ...e.vport, locked: s.value === 'ON' } } : e)); });
        ctx.print(`${plural(vps.length, 'viewport')} ${s.value === 'ON' ? 'locked' : 'unlocked'}.`);
        return;
      }
      case 'Object': {
        const p = yield { type: 'entity', message: 'Select a closed polyline to turn into a viewport' };
        if (p.kind !== 'entity') return;
        const e = ctx.doc.require(p.handle);
        if (e.type !== 'LWPOLYLINE' || !e.closed || e.vport) { ctx.print('Requires a closed polyline that is not already a viewport.'); return; }
        const b = vportBox(e);
        ctx.doc.modifyEntity(e.handle, (x) => (x.type === 'LWPOLYLINE' ? { ...x, vport: fitModelInto(ctx.doc, b) } : x));
        return;
      }
    }
  },
};

/** VPORTS on a layout: 1/2/3/4 arrangements (tiled model viewports are not supported). */
const VPORTS: CommandDefinition = {
  name: 'VPORTS',
  *run(ctx) {
    if (!inPaperTab(ctx.doc)) {
      ctx.print('Tiled viewports in the Model tab are not available. Switch to a layout tab to arrange viewports (MVIEW).');
      return;
    }
    const layout = needPaper(ctx);
    if (!layout) return;
    const k = yield { type: 'keyword', message: 'Enter number of viewports', keywords: ['1', '2', '3', '4'], defaultValue: '1' };
    if (k.kind !== 'keyword') return;
    const n = yield* splitViewports(ctx, layout, Number(k.value));
    if (n) ctx.print(`${plural(n, 'viewport')} created.`);
  },
};

// ─── MSPACE / PSPACE / MODEL ─────────────────────────────────────────────────

const MSPACE: CommandDefinition = {
  name: 'MSPACE', noUndo: true,
  // eslint-disable-next-line require-yield
  *run(ctx) {
    const doc = ctx.doc;
    if (!inPaperTab(doc)) { ctx.print('Already in model space.'); return; }
    const vps = layoutViewports(doc, currentTab(doc)).filter((v) => !v.vport.off);
    if (!vps.length) { ctx.print('There are no active model space viewports. Create one with MVIEW.'); return; }
    const prev = vps.find((v) => v.handle === doc.sysvars.CVPORT);
    enterViewport(doc, prev ?? vps[0]!);
  },
};

const PSPACE: CommandDefinition = {
  name: 'PSPACE', noUndo: true,
  // eslint-disable-next-line require-yield
  *run(ctx) {
    if (!inPaperTab(ctx.doc)) { ctx.print(NOT_IN_MODEL); return; }
    if (!inModelSpaceViewport(ctx.doc)) { ctx.print('Already in paper space.'); return; }
    exitViewport(ctx.doc);
  },
};

const MODEL: CommandDefinition = {
  name: 'MODEL', noUndo: true,
  // eslint-disable-next-line require-yield
  *run(ctx) { switchLayout(ctx.doc, 'Model'); },
};

// ─── VPSCALE ─────────────────────────────────────────────────────────────────

/** The viewport to act on: the active one in MSPACE, a preselected one, or one picked. */
function* targetViewport(ctx: CommandContext): Gen<ViewportEntity | null> {
  const act = activeViewport(ctx.doc);
  if (act) return act;
  const pre = ctx.preselection.map((h) => ctx.doc.get(h)).filter(isViewport);
  if (pre.length === 1) return pre[0]!;
  const vps = layoutViewports(ctx.doc, currentTab(ctx.doc));
  if (vps.length === 1) return vps[0]!;
  const r = yield { type: 'entity', message: 'Select viewport' };
  if (r.kind !== 'entity') return null;
  const e = ctx.doc.get(r.handle);
  if (!isViewport(e)) { ctx.print('That object is not a viewport.'); return null; }
  return e;
}

export const setViewportScale = (ctx: CommandContext, vp: ViewportEntity, scale: number): void => {
  ctx.doc.modifyEntity(vp.handle, (e) => (isViewport(e) ? { ...e, vport: { ...e.vport, scale } } : e));
};

const VPSCALE: CommandDefinition = {
  name: 'VPSCALE',
  *run(ctx) {
    if (!inPaperTab(ctx.doc)) { ctx.print(NOT_IN_MODEL); return; }
    const vp = yield* targetViewport(ctx);
    if (!vp) return;
    if (vp.vport.locked) { ctx.print('The viewport is locked. Unlock it first (MVIEW Lock OFF).'); return; }
    const r = yield { type: 'string', message: 'Enter viewport scale (1:100, 1/4"=1\'-0", 0.01)', defaultValue: scaleLabel(ctx.doc, vp.vport.scale) };
    if (r.kind !== 'string') return;
    const s = parseScale(ctx.doc, r.value);
    if (!s) { ctx.print('Requires a scale such as 1:50, 1/8"=1\'-0" or 0.02.'); return; }
    setViewportScale(ctx, vp, s);
    ctx.print(`Viewport scale: ${scaleLabel(ctx.doc, s)}`);
  },
};

// ─── CHSPACE ─────────────────────────────────────────────────────────────────

const CHSPACE: CommandDefinition = {
  name: 'CHSPACE',
  *run(ctx) {
    const doc = ctx.doc;
    if (!inPaperTab(doc)) { ctx.print(NOT_IN_MODEL); return; }
    const layout = currentTab(doc);
    const fromModel = inModelSpaceViewport(doc);
    const hs = (yield* selectObjects(ctx)).filter((h) => !isViewport(doc.get(h)));
    if (!hs.length) return;
    const vp = fromModel ? activeViewport(doc) : yield* targetViewport(ctx);
    if (!vp) return;
    const m = viewportAffine(vp);
    // The viewport map is a uniform scale plus a shift, so its inverse is simple.
    const mm = fromModel ? m : { a: 1 / m.a, b: 0, c: 0, d: 1 / m.d, e: -m.e / m.a, f: -m.f / m.d };
    doc.batch(() => {
      for (const h of hs as Handle[]) doc.modifyEntity(h, (e) => ({ ...transformEntity(e as CadEntity, mm), space: fromModel ? layout : 'model' }));
    });
    ctx.print(`${plural(hs.length, 'object')} changed from ${fromModel ? 'MODEL space to PAPER' : 'PAPER space to MODEL'} space.`);
  },
};

// ─── PAGESETUP ───────────────────────────────────────────────────────────────

const paperKey = (s: string) => s.toUpperCase().replace(/[\s_-]+/g, '').replace(/^ISO/, '');

/**
 * PAGESETUP on a layout: paper size and orientation, plot style table, and
 * named page setups (Save / Restore / Delete / ?) shared by every layout.
 * In the Model tab it opens the Plot dialog.
 */
const PAGESETUP: CommandDefinition = {
  name: 'PAGESETUP',
  *run(ctx) {
    if (!inPaperTab(ctx.doc)) { ctx.host.openPanel?.('plot'); return; }
    const name = currentTab(ctx.doc);
    const def = getLayout(ctx.doc, name)!;
    const update = (patch: Partial<LayoutDef>) => saveLayouts(ctx.doc, layoutList(ctx.doc).map((l) => (l.name === name ? { ...l, ...patch } : l)));
    const sizes = PAPER_SIZES.map((p) => p.name.replace('ISO ', '').replace(' ', '-')).join('/');
    ctx.print(`${name}: ${def.paper.name} ${def.paper.h > def.paper.w ? 'portrait' : 'landscape'}, plot style ${def.plotStyle ?? 'monochrome.ctb'}.`);
    const r = yield { type: 'string', message: `Enter paper size [${sizes}] or [STyle/SAve/Restore/Delete/?]`, defaultValue: def.paper.name.replace('ISO ', '') };
    if (r.kind !== 'string') return;
    const v = r.value.trim(), V = v.toUpperCase();
    const setups = pageSetups(ctx.doc);
    if (V === '?') {
      ctx.print(setups.length ? setups.map((p) => `  "${p.name}"  ${p.paper.name} ${p.paper.h > p.paper.w ? 'portrait' : 'landscape'}, ${p.plotStyle}`).join('\n') : 'No named page setups. Use SAve to keep this layout\'s setup under a name.');
      return;
    }
    if (V === 'ST' || V === 'STYLE') {
      const k = yield { type: 'keyword', message: 'Enter plot style table', keywords: PLOT_STYLES.map((p, i) => ({ display: ['ACad', 'Monochrome', 'Grayscale', 'Screening'][i]!, value: p })), defaultValue: def.plotStyle ?? 'monochrome.ctb' };
      if (k.kind !== 'keyword') return;
      update({ plotStyle: k.value });
      ctx.print(`${name} plots with ${k.value}.`);
      return;
    }
    if (V === 'SA' || V === 'SAVE' || V === 'R' || V === 'RESTORE' || V === 'D' || V === 'DELETE') {
      const n = yield { type: 'string', message: 'Enter page setup name' };
      if (n.kind !== 'string' || !n.value.trim()) return;
      const nm = n.value.trim(), found = setups.find((p) => p.name.toUpperCase() === nm.toUpperCase());
      if (V.startsWith('SA')) {
        const entry: NamedPageSetup = { name: found?.name ?? nm, paper: def.paper, plotStyle: def.plotStyle ?? 'monochrome.ctb' };
        savePageSetups(ctx.doc, found ? setups.map((p) => (p === found ? entry : p)) : [...setups, entry]);
        ctx.print(`Page setup "${entry.name}" ${found ? 'updated' : 'saved'}.`);
      } else if (!found) ctx.print(`Page setup "${nm}" not found.`);
      else if (V.startsWith('R')) { update({ paper: found.paper, plotStyle: found.plotStyle }); ctx.print(`${name} now uses page setup "${found.name}" (${found.paper.name}, ${found.plotStyle}).`); }
      else { savePageSetups(ctx.doc, setups.filter((p) => p !== found)); ctx.print(`Page setup "${found.name}" deleted.`); }
      return;
    }
    const found = PAPER_SIZES.find((p) => paperKey(p.name) === paperKey(v || def.paper.name));
    if (!found) { ctx.print(`Unknown paper size "${v}".`); return; }
    const portraitNow = def.paper.h > def.paper.w;
    const o = yield { type: 'keyword', message: 'Enter drawing orientation', keywords: ['Landscape', 'Portrait'], defaultValue: portraitNow ? 'Portrait' : 'Landscape' };
    if (o.kind !== 'keyword') return;
    const paper: PaperSize = o.value === 'Portrait' ? { name: found.name, w: found.h, h: found.w } : { ...found };
    update({ paper });
    ctx.print(`${name}: ${paper.name} ${o.value.toLowerCase()} (${paper.w} × ${paper.h} mm). Move or stretch the border and viewports to suit the new sheet.`);
  },
};

const bboxOfPoints = (pts: Vec2[]): BBox => ({
  minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)),
  maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)),
});

/** Points of a clip polygon: first point, next points [Undo], Enter or Close to finish (≥ 3 points). */
function* pickPolygon(ctx: CommandContext): Gen<Vec2[] | null> {
  const first = yield { type: 'point', message: 'Specify start point' };
  if (!isPoint(first)) return null;
  const pts: Vec2[] = [first.point];
  for (;;) {
    const r: PromptResult = yield { type: 'point', message: pts.length >= 3 ? 'Specify next point or [Undo/Close]' : 'Specify next point or [Undo]', keywords: pts.length >= 3 ? ['Undo', 'Close'] : ['Undo'], base: pts.at(-1)!, allowNone: true };
    if (isPoint(r)) { pts.push(r.point); continue; }
    if (r.kind === 'keyword' && r.value === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
    if ((r.kind === 'none' || (r.kind === 'keyword' && r.value === 'Close')) && pts.length >= 3) return pts;
    if (r.kind === 'none') { ctx.print('A clip boundary needs at least 3 points.'); return null; }
    return null;
  }
}

/** Give a viewport a new outline (paper units) while the model stays exactly where it is on the sheet. */
const reshapeViewport = (ctx: CommandContext, vp: ViewportEntity, vertices: PolylineVertex[]): void => {
  const b = bboxOfPoints(vertices);
  const center = paperToModel(vp, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
  ctx.doc.modifyEntity(vp.handle, (e) => (isViewport(e) ? { ...e, vertices, vport: { ...e.vport, center } } : e));
};

/**
 * VPCLIP: clip a viewport to a polygon you pick or to a closed polyline
 * (the polyline becomes the viewport's edge), or Delete to go back to the
 * rectangle around the clip.
 */
const VPCLIP: CommandDefinition = {
  name: 'VPCLIP',
  *run(ctx) {
    const layout = needPaper(ctx);
    if (!layout) return;
    const p = yield { type: 'entity', message: 'Select viewport to clip' };
    if (p.kind !== 'entity') return;
    const vp = ctx.doc.get(p.handle);
    if (!vp || !isViewport(vp)) { ctx.print('That object is not a viewport.'); return; }
    const k = yield { type: 'entity', message: 'Select clipping object or', keywords: ['Polygonal', 'Delete'], defaultValue: 'Polygonal', allowNone: true };
    if (k.kind === 'keyword' && k.value === 'Delete') {
      if (!vportOutline(vp)) { ctx.print('The viewport is not clipped.'); return; }
      const b = vportBox(vp);
      reshapeViewport(ctx, vp, [{ x: b.minX, y: b.minY, bulge: 0 }, { x: b.maxX, y: b.minY, bulge: 0 }, { x: b.maxX, y: b.maxY, bulge: 0 }, { x: b.minX, y: b.maxY, bulge: 0 }]);
      ctx.print('Viewport clipping removed.');
      return;
    }
    if (k.kind === 'entity') {
      const o = ctx.doc.require(k.handle);
      if (o.type !== 'LWPOLYLINE' || !o.closed || o.vport || o.vertices.length < 3) { ctx.print('Select a closed polyline (or use Polygonal).'); return; }
      ctx.doc.batch(() => {
        reshapeViewport(ctx, vp, o.vertices.map((v) => ({ x: v.x, y: v.y, bulge: v.bulge })));
        ctx.doc.deleteEntity(o.handle);
      });
      ctx.print('Viewport clipped to the polyline.');
      return;
    }
    if (k.kind !== 'none' && !(k.kind === 'keyword' && k.value === 'Polygonal')) return;
    const pts = yield* pickPolygon(ctx);
    if (!pts) return;
    reshapeViewport(ctx, vp, pts.map((q) => ({ x: q.x, y: q.y, bulge: 0 })));
    ctx.print('Viewport clipped.');
  },
};

const layerMatcher = (spec: string) => {
  const parts = spec.split(',').map((x) => x.trim()).filter(Boolean)
    .map((x) => new RegExp(`^${x.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'));
  return (name: string) => parts.some((re) => re.test(name));
};

/**
 * VPLAYER: freeze or thaw layers in chosen viewports only, so one sheet can
 * show the same model with different layers (e.g. furniture in one view,
 * structure in another). Options: ?/Freeze/Thaw/Reset.
 */
const VPLAYER: CommandDefinition = {
  name: 'VPLAYER',
  *run(ctx) {
    const layout = needPaper(ctx);
    if (!layout) return;
    for (;;) {
      const o = yield { type: 'keyword', message: 'Enter an option', keywords: ['?', 'Freeze', 'Thaw', 'Reset'], allowNone: true };
      if (o.kind !== 'keyword') return;
      if (o.value === '?') {
        const act = activeViewport(ctx.doc);
        let vp: ViewportEntity | null = act;
        if (!vp) {
          const s = yield { type: 'entity', message: 'Select a viewport' };
          if (s.kind !== 'entity') return;
          const e = ctx.doc.get(s.handle);
          vp = e && isViewport(e) ? e : null;
        }
        if (!vp) { ctx.print('That object is not a viewport.'); continue; }
        ctx.print(vp.vport.frozen?.length ? `Layers frozen in this viewport: ${vp.vport.frozen.join(', ')}` : 'No layers are frozen in this viewport.');
        continue;
      }
      const verb = o.value === 'Freeze' ? 'freeze' : o.value === 'Thaw' ? 'thaw' : 'reset';
      const n = yield { type: 'string', message: `Enter layer name(s) to ${verb} (comma-separated, wildcards * ? allowed)` };
      if (n.kind !== 'string' || !n.value.trim()) continue;
      const match = layerMatcher(n.value);
      const names = [...ctx.doc.layers.keys()].filter(match);
      if (!names.length) { ctx.print(`No layer matches "${n.value}".`); continue; }
      const act = activeViewport(ctx.doc);
      const w = yield { type: 'keyword', message: 'Enter an option', keywords: ['All', 'Select', 'Current', 'eXcept current'], defaultValue: act ? 'Current' : 'Select' };
      if (w.kind !== 'keyword') return;
      const all = layoutViewports(ctx.doc, layout.name);
      let vps: ViewportEntity[];
      if (w.value === 'All') vps = all;
      else if (w.value === 'Current') { if (!act) { ctx.print('No viewport is current; double-click inside one, or use Select.'); continue; } vps = [act]; }
      else if (w.value === 'eXcept current') vps = all.filter((v) => v.handle !== act?.handle);
      else vps = yield* pickViewports(ctx);
      if (!vps.length) continue;
      ctx.doc.batch(() => {
        for (const v of vps) ctx.doc.modifyEntity(v.handle, (e) => {
          if (!isViewport(e)) return e;
          const cur = new Set(e.vport.frozen ?? []);
          for (const l of names) { if (verb === 'freeze') cur.add(l); else cur.delete(l); }
          const { frozen: _f, ...rest } = e.vport;
          return { ...e, vport: cur.size ? { ...rest, frozen: [...cur] } : rest };
        });
      });
      ctx.print(`${names.join(', ')} ${verb === 'freeze' ? 'frozen' : 'thawed'} in ${plural(vps.length, 'viewport')}.`);
    }
  },
};

export const LAYOUT_COMMANDS: CommandDefinition[] = [LAYOUT, MVIEW, VPORTS, MSPACE, PSPACE, MODEL, VPSCALE, CHSPACE, PAGESETUP, VPCLIP, VPLAYER];
