import {
  angleOf, applyOrtho, constraintList, deleteConstraint, describeConstraint, applyPolar, bboxAround, containsBBox, dist, entityBBox, entityDistance, formatLength, formatNumber,
  activeViewport, currentTab, enterViewport, exitViewport, getLayout, isViewport, layoutViewports, vportBox, vportOutline, vpFrozen,
  GRIP_MODES, gripPoints, gripResult, hasAttributes, intersect, intersectsBBox, isDimension, leafEntities, normAngle, polar, rad2deg, resolveOsnap, segment, snapToGrid, toPrims,
  translation, ucsFromSysvars, ucsToWorld, worldToUcs,
  type BBox, type ViewportEntity, type CadDocument, type CadEntity, type CommandEngine, type Handle, type SnapCandidate, type StandardView,
  type Ucs, type Vec2, type Vec3, type VisualStyleName,
} from '@opencad/cad-core';
import {
  basisLookingFrom, CadRenderer, quatSlerp, type LayoutFrame, standardViewQuat, STANDARD_VIEW_DIRS, View3, type Rect, type ViewSnapshot,
} from '@opencad/renderer';

/** Everything the controller needs to know about chrome toggles (read each frame, no subscriptions). */
export interface ViewSettings {
  osnap: boolean; otrack: boolean; dyn: boolean; lwDisplay: boolean; transparency: boolean;
  layout: string; visualStyle: VisualStyleName;
}

/** Low-frequency view facts mirrored into the UI store (never from the pointer hot path). */
export interface ViewInfo { viewName: string; perspective: boolean }

export interface ViewCallbacks {
  onSelectionChange(handles: Handle[]): void;
  getSelection(): Handle[];
  getSettings(): ViewSettings;
  onViewInfo(info: ViewInfo): void;
  /** Cursor position on the drawing plane (null when it leaves the viewport); used for live-collaboration presence. */
  onCursor?(p: Vec2 | null): void;
}

/** Other people in a live session: where their cursors are and what they have selected. */
export interface CollabOverlay {
  cursors: { name: string; color: string; at: Vec2; command: string | null }[];
  /** Objects other people are editing, outlined in their colour. */
  locked: { handle: Handle; color: string }[];
}

const SNAP_LABEL: Record<string, string> = {
  END: 'Endpoint', MID: 'Midpoint', CEN: 'Center', GCE: 'Geometric Center', NOD: 'Node', QUA: 'Quadrant',
  INT: 'Intersection', APP: 'Apparent Intersection', EXT: 'Extension', INS: 'Insertion', PER: 'Perpendicular',
  TAN: 'Tangent', NEA: 'Nearest', PAR: 'Parallel',
};

export const VIEW_LABELS: Record<StandardView, string> = {
  top: 'Top', bottom: 'Bottom', front: 'Front', back: 'Back', left: 'Left', right: 'Right',
  swiso: 'SW Isometric', seiso: 'SE Isometric', neiso: 'NE Isometric', nwiso: 'NW Isometric',
};


/** Height of the floating command line + history that overlays the canvas bottom. */
const BOTTOM_RESERVED = 100;
const GRIPOBJLIMIT = 100;
const ANIM_MS = 300;

const COLORS = {
  crosshair: '#e8eef4', snap: '#ffd200', windowFill: 'rgba(40,110,220,0.18)', crossingFill: 'rgba(40,200,90,0.18)',
  grip: '#2f7cf6', track: '#8fb9ff',
};

const BACKGROUND: Record<'2d' | '3d' | 'layout', string> = {
  '2d': '#212830',
  '3d': 'linear-gradient(180deg, #46515f 0%, #2c343e 55%, #1c2128 100%)',
  layout: '#3a4048',
};

const v3 = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });

/**
 * The hot path. Owns the WebGL canvas (via CadRenderer), a 2D overlay canvas
 * for cursor/snap/grip graphics, the 3D camera (View3), snapping and
 * selection gestures. React never re-renders on pointer moves: the controller
 * writes the coordinate readout, dynamic-input tooltip and ViewCube transform
 * straight into DOM nodes it was handed.
 */
export class ViewController {
  private container: HTMLElement | null = null;
  private glCanvas: HTMLCanvasElement | null = null;
  private overlay: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  renderer: CadRenderer | null = null;
  private doc!: CadDocument;
  private lastClick: { t: number; s: Vec2 } | null = null;
  // ─── Paper space state ───
  /** "Model", "<layout>" (on the sheet) or "<layout>|<viewport handle>" (MSPACE). */
  private modeKey = 'Model';
  private modelSnap: ViewSnapshot | null = null;
  /** One paper view per layout (paper units → screen). In PSPACE `this.view` is the live one. */
  private paperViews = new Map<string, View3>();
  /** Sheets still at their automatic fit (refit when the window resizes, until the user zooms or pans). */
  private paperAutoFit = new Set<string>();
  /** Last viewport state the active MSPACE view was built from or written to. */
  private vpSync = '';
  private vpPending: { handle: Handle; center: Vec2; scale: number; view?: { q: { x: number; y: number; z: number; w: number }; z?: number } } | null = null;
  private vpTimer = 0;
  /** Overlay ink: white on the dark model background, near-black on paper. */
  private ink = '#ffffff';
  private lastMiddle = 0;
  private engine!: CommandEngine;
  private offDoc: (() => void) | null = null;
  private offEngine: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private raf = 0;
  private dirty = true;
  private dpr = 1;

  /** The model-space camera. Float64 throughout; the renderer re-bases geometry on its target. */
  readonly view = new View3();

  // Pointer state
  private cursorScreen: Vec2 | null = null;
  /** GRIPEDIT: the hot grip and the objects whose grips were showing. */
  private hotGrip: Vec2 | null = null;
  private gripSel: Handle[] = [];
  private cursorWorld: Vec2 | null = null;
  /** Final point after snap/ortho/polar — what a click would submit. */
  private effective: Vec2 | null = null;
  private snap: SnapCandidate | null = null;
  private polarInfo: { angle: number; distance: number } | null = null;
  private hover: Handle | null = null;
  private windowStart: Vec2 | null = null; // screen px, click-click window selection
  private panning: Vec2 | null = null;
  private orbiting: { last: Vec2; free: boolean } | null = null;
  private panMode = false;
  private orbitMode: null | 'orbit' | 'free' = null;
  private acquired: Handle[] = [];
  private acquireTimer = 0;
  private viewHistory: ViewSnapshot[] = [];
  private anim: { from: ViewSnapshot; to: ViewSnapshot; t0: number } | null = null;
  private lastInfo = '';
  private collab: CollabOverlay = { cursors: [], locked: [] };

  /** DOM nodes written directly in the hot path. */
  coordsEl: HTMLElement | null = null;
  dynEl: HTMLElement | null = null;
  private cubeElement: HTMLElement | null = null;
  /** The ViewCube's 3D stage; a newly mounted cube (e.g. back from a layout tab) gets the current orientation at once. */
  get cubeEl(): HTMLElement | null { return this.cubeElement; }
  set cubeEl(el: HTMLElement | null) {
    this.cubeElement = el;
    this.cubeKey = '';
    if (el) this.updateCube();
  }

  constructor(private cb: ViewCallbacks) {
    this.view.target = v3(150, 100);
    this.view.scale = 0.5;
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────────

  attach(glCanvas: HTMLCanvasElement, overlay: HTMLCanvasElement): void {
    this.glCanvas = glCanvas;
    this.overlay = overlay;
    this.container = overlay.parentElement!;
    this.ctx = overlay.getContext('2d');
    try {
      this.renderer = new CadRenderer(glCanvas);
      this.renderer.onNeedFrame = () => this.requestFrame();
      if (this.doc) this.renderer.setDocument(this.doc);
    } catch (err) {
      this.renderer = null;
      console.error(err);
      this.engine?.print('WebGL2 is not available in this browser; the drawing cannot be displayed.');
    }
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.container);
    overlay.addEventListener('pointermove', this.onMove);
    overlay.addEventListener('pointerdown', this.onDown);
    overlay.addEventListener('pointerup', this.onUp);
    overlay.addEventListener('pointerleave', this.onLeave);
    overlay.addEventListener('wheel', this.onWheel, { passive: false });
    overlay.addEventListener('contextmenu', this.onContext);
    this.resize();
    this.loop();
  }

  detach(): void {
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    const c = this.overlay;
    if (c) {
      c.removeEventListener('pointermove', this.onMove);
      c.removeEventListener('pointerdown', this.onDown);
      c.removeEventListener('pointerup', this.onUp);
      c.removeEventListener('pointerleave', this.onLeave);
      c.removeEventListener('wheel', this.onWheel);
      c.removeEventListener('contextmenu', this.onContext);
    }
    this.renderer?.dispose();
    this.renderer = null;
    this.overlay = this.glCanvas = this.container = null;
  }

  /** (Re)bind to a document/engine — called on New/Open. */
  setSession(doc: CadDocument, engine: CommandEngine): void {
    this.offDoc?.();
    this.offEngine?.();
    this.doc = doc;
    this.engine = engine;
    this.acquired = [];
    this.offDoc = doc.subscribe(() => this.requestFrame());
    this.offEngine = engine.onState(() => { this.windowStart = null; this.panMode = false; this.updateEffective(); this.requestFrame(); });
    this.windowStart = null;
    this.renderer?.setDocument(doc);
    this.requestFrame();
  }

  requestFrame(): void { this.dirty = true; }

  setCollabOverlay(o: CollabOverlay): void { this.collab = o; this.requestFrame(); }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.anim) this.stepAnimation(performance.now());
    if (!this.dirty || !this.ctx) return;
    this.dirty = false;
    this.draw();
  };

  private resize(): void {
    const box = this.container!.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    const o = this.overlay!;
    o.width = Math.max(1, Math.round(box.width * this.dpr));
    o.height = Math.max(1, Math.round(box.height * this.dpr));
    o.style.width = this.glCanvas!.style.width = `${box.width}px`;
    o.style.height = this.glCanvas!.style.height = `${box.height}px`;
    this.view.width = Math.max(1, box.width);
    this.view.height = Math.max(1, box.height);
    for (const [tab, v] of this.paperViews) {
      v.width = this.view.width; v.height = this.view.height;
      if (this.paperAutoFit.has(tab)) { this.fitSheet(v, tab); if (this.modeKey === tab) this.view.restore(v.snapshot()); }
    }
    this.vpSync = '';
    this.renderer?.setSize(this.view.width, this.view.height, this.dpr);
    this.requestFrame();
  }

  // ─── View commands ───────────────────────────────────────────────────────

  private pushView() { this.viewHistory.push(this.view.snapshot()); if (this.viewHistory.length > 20) this.viewHistory.shift(); }

  /** Where Zoom Extents would put the camera for orientation `q`. */
  private extentsSnapshot(from: View3 = this.view): ViewSnapshot {
    const tmp = new View3();
    tmp.width = this.view.width; tmp.height = this.view.height;
    tmp.restore(from.snapshot());
    let ext = this.renderer?.visibleExtents3() ?? this.docExtents();
    const tab = currentTab(this.doc);
    if (tab !== 'Model') {
      const vp = activeViewport(this.doc);
      if (vp) {
        // Inside a viewport: fit the model into the viewport, not the whole window.
        if (ext) this.fitIntoViewport(tmp, vp, ext.min, ext.max, 0.95);
        return tmp.snapshot();
      }
      // On paper: the sheet plus anything drawn off it.
      const def = getLayout(this.doc, tab)!;
      const pad = Math.max(def.paper.w, def.paper.h) * 0.03;
      const lo = v3(-pad, -pad), hi = v3(def.paper.w + pad, def.paper.h + pad);
      ext = ext ? { min: v3(Math.min(lo.x, ext.min.x), Math.min(lo.y, ext.min.y)), max: v3(Math.max(hi.x, ext.max.x), Math.max(hi.y, ext.max.y)) } : { min: lo, max: hi };
      tmp.fit(ext.min, ext.max, BOTTOM_RESERVED, 0.96);
      return tmp.snapshot();
    }
    if (!ext) { tmp.target = v3(150, 100); tmp.scale = 0.5; return tmp.snapshot(); }
    tmp.fit(ext.min, ext.max, BOTTOM_RESERVED);
    return tmp.snapshot();
  }

  /** XY extents of visible (on, thawed) finite objects, straight from the document. */
  private docExtents(): { min: Vec3; max: Vec3 } | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of this.doc.entities.values()) {
      if (e.type === 'RAY' || e.type === 'XLINE' || !this.doc.isVisible(e)) continue;
      const b = this.doc.index.bboxOf(e.handle);
      if (!b) continue;
      x0 = Math.min(x0, b.minX); y0 = Math.min(y0, b.minY); x1 = Math.max(x1, b.maxX); y1 = Math.max(y1, b.maxY);
    }
    return Number.isFinite(x0) ? { min: v3(x0, y0), max: v3(x1, y1) } : null;
  }

  zoomExtents(): void {
    this.syncMode();
    this.pushView();
    this.anim = null;
    this.view.restore(this.extentsSnapshot());
    this.viewChanged();
  }

  /** ZOOM Window / Object: fit a world rectangle (plan view). */
  zoomWindow(a: Vec2, b: Vec2): void {
    this.syncMode();
    if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) return;
    this.pushView();
    this.anim = null;
    const lo = v3(Math.min(a.x, b.x), Math.min(a.y, b.y)), hi = v3(Math.max(a.x, b.x), Math.max(a.y, b.y));
    const vp = activeViewport(this.doc);
    if (vp) this.fitIntoViewport(this.view, vp, lo, hi, 1);
    else this.view.fit(lo, hi, BOTTOM_RESERVED, 1);
    this.viewChanged();
  }

  /** ZOOM Center: new view centre with a height (world units) or a magnification factor. */
  zoomCenter(c: Vec2, height?: number, factor?: number): void {
    this.syncMode();
    this.pushView();
    this.anim = null;
    this.view.target = v3(c.x, c.y);
    if (height && height > 0) this.view.scale = height / this.view.height;
    else if (factor && factor > 0) this.view.scale /= factor;
    this.viewChanged();
  }

  zoomPrevious(): void {
    this.syncMode();
    const v = this.viewHistory.pop();
    if (v) this.animateTo(v);
  }

  zoomBy(factor: number, aroundScreen?: Vec2): void {
    const s = aroundScreen ?? { x: this.view.width / 2, y: this.view.height / 2 };
    this.view.zoomAt(s.x, s.y, factor);
    this.viewChanged();
  }

  /** Preset views (ViewCube faces, -VIEW, ribbon) — animated, then zoomed to extents like AutoCAD. */
  setStandardView(name: StandardView): void {
    this.syncMode();
    const tmp = new View3();
    tmp.restore(this.view.snapshot());
    tmp.q = standardViewQuat(name);
    this.goTo(tmp);
  }

  /** ViewCube click on a face/edge/corner: look from that direction. */
  lookFrom(dir: Vec3): void {
    this.syncMode();
    const tmp = new View3();
    tmp.restore(this.view.snapshot());
    tmp.q = Math.abs(dir.x) < 1e-9 && Math.abs(dir.y) < 1e-9
      ? (dir.z > 0 ? standardViewQuat('top') : standardViewQuat('bottom'))
      : basisLookingFrom(dir);
    this.goTo(tmp);
  }

  /** ViewCube Home: SW isometric, zoom extents. */
  home(): void { this.setStandardView('swiso'); }

  planView(): void {
    this.syncMode();
    const tmp = new View3();
    tmp.restore(this.view.snapshot());
    tmp.setPlan(this.ucs().angle);
    this.goTo(tmp);
  }

  setPerspective(on: boolean): void {
    this.syncMode();
    if (this.view.perspective === on) return;
    this.view.perspective = on;
    this.viewChanged();
  }

  private goTo(dest: View3): void {
    // Inside a layout viewport, turn about the model point at the viewport's centre, not the canvas centre.
    const vp = activeViewport(this.doc);
    if (vp && !vp.vport.locked) {
      const pv = this.paperView(currentTab(this.doc)), b = vportBox(vp), sc = pv.scale / this.view.scale;
      const T = this.viewportPivot(this.view, pv, b, sc);
      const pcx = (b.minX + b.maxX) / 2, pcy = (b.minY + b.maxY) / 2;
      const dx = (pv.target.x - pcx) / sc, dy = (pv.target.y - pcy) / sc, r = dest.right, u = dest.up;
      dest.target = v3(T.x + r.x * dx + u.x * dy, T.y + r.y * dx + u.y * dy, T.z + r.z * dx + u.z * dy);
      dest.perspective = false;
    }
    this.pushView();
    this.animateTo(this.extentsSnapshot(dest));
  }

  private animateTo(to: ViewSnapshot): void {
    this.anim = { from: this.view.snapshot(), to, t0: performance.now() };
    this.requestFrame();
  }

  private stepAnimation(now: number): void {
    const a = this.anim!;
    const t = Math.min(1, (now - a.t0) / ANIM_MS);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const lerp = (x: number, y: number) => x + (y - x) * e;
    this.view.q = quatSlerp(a.from.q, a.to.q, e);
    this.view.target = v3(lerp(a.from.target.x, a.to.target.x), lerp(a.from.target.y, a.to.target.y), lerp(a.from.target.z, a.to.target.z));
    this.view.scale = Math.exp(lerp(Math.log(a.from.scale), Math.log(a.to.scale)));
    this.view.perspective = a.to.perspective;
    if (t >= 1) { this.view.restore(a.to); this.anim = null; }
    this.viewChanged();
  }

  private viewChanged(): void {
    this.requestFrame();
    if (this.modeKey.includes('|')) this.viewportViewChanged();
    else if (this.modeKey !== 'Model' && !this.anim) this.paperAutoFit.delete(this.modeKey);
    if (this.cursorScreen) this.syncCursor(this.cursorScreen);
    if (!this.anim && !this.orbiting) this.emitInfo();
  }

  /** Name of the current orientation ("Top", "SW Isometric", "Custom View"). */
  viewName(): string {
    const q = this.view.q;
    for (const [name, label] of Object.entries(VIEW_LABELS) as [StandardView, string][]) {
      const s = standardViewQuat(name);
      if (Math.abs(q.x * s.x + q.y * s.y + q.z * s.z + q.w * s.w) > 1 - 1e-9) return label;
    }
    if (this.view.isPlan) return 'Top';
    return 'Custom View';
  }

  private emitInfo(): void {
    const info = { viewName: this.viewName(), perspective: this.view.perspective };
    const key = `${info.viewName}|${info.perspective}`;
    if (key === this.lastInfo) return;
    this.lastInfo = key;
    this.cb.onViewInfo(info);
  }

  startPanMode(): void { this.orbitMode = null; this.panMode = true; this.engine.print('Press ESC or ENTER to exit, or right-click to display shortcut menu.'); this.requestFrame(); }

  startOrbitMode(free: boolean): void {
    this.syncMode();
    this.panMode = false;
    this.orbitMode = free ? 'free' : 'orbit';
    this.engine.print(`${free ? '3DFORBIT' : '3DORBIT'}: drag to orbit. Press ESC or ENTER to exit.`);
    this.requestFrame();
  }

  /** Leave Pan/Orbit mode (ESC or ENTER). */
  exitNavMode(): boolean {
    const was = this.panMode || this.orbitMode !== null;
    this.panMode = false; this.orbitMode = null;
    if (was) this.requestFrame();
    return was;
  }

  /** Window selection or navigation mode in progress? (Esc cancels it before anything else.) */
  cancelGesture(): boolean {
    if (this.windowStart) { this.windowStart = null; this.requestFrame(); return true; }
    return this.exitNavMode();
  }

  // ─── Pointer handling ────────────────────────────────────────────────────

  private screenPoint(e: PointerEvent | MouseEvent | WheelEvent): Vec2 {
    const r = this.overlay!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private ucs(): Ucs { return ucsFromSysvars(this.doc.sysvars); }

  /** Plan view whose screen axes are the world axes — the fast R-tree pick/select path applies. */
  private get worldAligned(): boolean { const r = this.view.right; return this.view.isPlan && r.x > 1 - 1e-9; }

  private syncCursor(s: Vec2): void {
    this.cursorScreen = s;
    this.cursorWorld = this.view.screenToPlane(s.x, s.y, 0);
    this.engine.setCursor(this.cursorWorld);
    this.cb.onCursor?.(this.cursorWorld);
    this.updateEffective();
    this.writeReadouts();
  }

  private onMove = (e: PointerEvent) => {
    const s = this.screenPoint(e);
    const hb = this.badges.length ? this.badgeAt(s)?.id ?? null : null;
    if (hb !== this.hoverBadge) { this.hoverBadge = hb; this.requestFrame(); }
    if (this.panning) {
      this.view.pan(s.x - this.panning.x, s.y - this.panning.y);
      this.panning = s;
      this.anim = null;
      this.viewChanged();
    } else if (this.orbiting) {
      this.view.orbit(s.x - this.orbiting.last.x, s.y - this.orbiting.last.y, this.orbiting.free);
      this.orbiting.last = s;
      this.anim = null;
      this.viewChanged();
    }
    this.syncCursor(s);
    this.requestFrame();
  };

  private onLeave = () => {
    this.cursorScreen = null; this.snap = null; this.hover = null;
    this.cb.onCursor?.(null);
    if (this.dynEl) this.dynEl.style.display = 'none';
    this.requestFrame();
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.anim = null;
    this.zoomBy(e.deltaY < 0 ? 1.25 : 0.8, this.screenPoint(e));
  };

  private onContext = (e: MouseEvent) => e.preventDefault();

  private onDown = (e: PointerEvent) => {
    this.overlay!.setPointerCapture(e.pointerId);
    const s = this.screenPoint(e);
    // Touch/pen or synthetic clicks may arrive without a prior move: sync the cursor first.
    this.syncCursor(s);
    // Shift+wheel-drag orbits (Ctrl+Shift = free orbit); left-drag orbits in 3DORBIT mode.
    if ((e.button === 1 && e.shiftKey) || (e.button === 0 && this.orbitMode)) {
      this.orbiting = { last: s, free: e.button === 1 ? e.ctrlKey : this.orbitMode === 'free' };
      this.pushView();
      return;
    }
    if (e.button === 1 || (e.button === 0 && this.panMode)) {
      if (e.button === 1) {
        const now = performance.now(), lm = this.lastMiddle;
        this.lastMiddle = now;
        if (lm && now - lm < 450) { this.lastMiddle = 0; this.zoomExtents(); return; }
      }
      this.panning = s; return;
    }
    if (e.button === 2) { this.onRightClick(); return; }
    if (e.button !== 0) return;
    const now = performance.now(), lc = this.lastClick;
    this.lastClick = { t: now, s };
    const dbl = !!lc && now - lc.t < 450 && Math.hypot(s.x - lc.s.x, s.y - lc.s.y) < 6;
    if (this.badgeClick(s)) { this.lastClick = null; return; }
    if (this.viewportClick(s, dbl)) { if (dbl) this.lastClick = null; return; }
    if (dbl && !this.engine.isActive && this.onDoubleClick(s)) { this.lastClick = null; return; }
    this.onLeftClick(e.shiftKey);
  };

  private onUp = (e: PointerEvent) => {
    if (this.panning) this.panning = null;
    if (this.orbiting) { this.orbiting = null; this.emitInfo(); }
    this.overlay!.releasePointerCapture?.(e.pointerId);
    this.requestFrame();
  };

  /** Right-click = Enter (AutoCAD's "Enter" right-click behaviour). */
  private onRightClick(): void {
    if (this.windowStart) { this.windowStart = null; this.requestFrame(); return; }
    if (this.exitNavMode()) return;
    this.engine.submitText('');
  }

  /** Double-click with no command: edit text and dimensions in place (TEXTEDIT), open Properties for anything else. */
  private onDoubleClick(s: Vec2): boolean {
    const h = this.pick(s);
    if (!h && currentTab(this.doc) !== 'Model' && !activeViewport(this.doc)) {
      // Double-click inside a viewport on the sheet: work in its model space (MSPACE).
      const vp = this.viewportAt(this.view.screenToPlane(s.x, s.y));
      if (vp) { this.windowStart = null; enterViewport(this.doc, vp); return true; }
    }
    if (!h || !this.cursorWorld) return false;
    const e = this.doc.get(h);
    if (!e) return false;
    if (e.type === 'TEXT' || isDimension(e) || hasAttributes(e)) {
      this.windowStart = null;
      this.engine.run('TEXTEDIT');
      this.engine.submitEntity(h, this.cursorWorld);
      return true;
    }
    this.windowStart = null;
    this.cb.onSelectionChange([h]);
    this.engine.run('PROPERTIES');
    this.cb.onSelectionChange([h]);
    this.requestFrame();
    return true;
  }

  private onLeftClick(shift: boolean): void {
    const st = this.engine.state;
    const prompt = st.prompt;
    const w = this.cursorWorld!;
    const s = this.cursorScreen!;

    // A second click completes a window/crossing selection.
    if (this.windowStart) {
      const handles = this.windowSelect(this.windowStart, s);
      this.windowStart = null;
      this.applySelection(handles, shift);
      return;
    }

    if (prompt && (prompt.type === 'point' || prompt.type === 'distance' || prompt.type === 'angle')) {
      this.engine.submitPoint(this.effective ?? w, { fromMouse: false });
      return;
    }

    if (prompt?.type === 'entity') {
      const h = this.pick(s);
      if (h) this.engine.submitEntity(h, w);
      else this.engine.print('No object found.');
      return;
    }

    // No command: a click on a grip of a selected object makes it hot (GRIPEDIT).
    if (!st.command) {
      const g = this.gripAt(s);
      if (g) { this.hotGrip = g; this.gripSel = [...this.cb.getSelection()]; this.engine.run('GRIPEDIT'); this.engine.submitPoint(g, { fromMouse: false }); this.requestFrame(); return; }
    }

    // Select objects prompt, or no command (pickfirst / grips).
    const h = this.pick(s);
    if (h) { this.applySelection([h], shift); return; }
    this.windowStart = s;
    this.requestFrame();
  }

  private applySelection(handles: Handle[], remove: boolean): void {
    if (this.engine.state.prompt?.type === 'select') {
      if (!remove) { this.engine.submitSelection(handles); return; }
      // Shift+pick removes from the selection set, as in AutoCAD.
      this.engine.submitText('R');
      this.engine.submitSelection(handles);
      this.engine.submitText('A');
      return;
    }
    const cur = new Set(this.cb.getSelection());
    for (const h of handles) remove ? cur.delete(h) : cur.add(h);
    this.cb.onSelectionChange([...cur]);
    this.requestFrame();
  }

  // ─── Snapping pipeline ───────────────────────────────────────────────────

  private promptBase(): Vec2 | undefined {
    const p = this.engine.state.prompt;
    return p && 'base' in p ? p.base : undefined;
  }

  private wantsPoint(): boolean {
    const t = this.engine.state.prompt?.type;
    return t === 'point' || t === 'distance' || t === 'angle';
  }

  /** cursor → OSNAP (or override) → ORTHO/POLAR → grid SNAP. Ortho, polar and grid follow the UCS. */
  private updateEffective(): void {
    const w = this.cursorWorld;
    this.snap = null; this.polarInfo = null; this.hover = null; this.effective = w;
    if (!w || this.panMode || this.orbitMode) return;
    const settings = this.cb.getSettings();
    const sv = this.doc.sysvars;

    if (!this.wantsPoint()) {
      // Selection mode: highlight the object under the pickbox.
      if (!this.windowStart && this.cursorScreen) this.hover = this.pick(this.cursorScreen);
      return;
    }

    const base = this.promptBase();
    const override = this.engine.state.osnapOverride;
    const modes = override !== null ? override : settings.osnap ? (sv.OSMODE as number) : 0;
    if (modes) {
      const aperture = (sv.APERTURE as number) * this.view.scale;
      this.snap = resolveOsnap(this.doc, {
        cursor: w, aperture, modes, acquired: settings.otrack ? this.acquired : [], ...(base && { lastPoint: base }),
      });
      // Object snap tracking: pausing on an endpoint acquires its object for EXT.
      if (this.snap && settings.otrack && (this.snap.mode === 'END' || this.snap.mode === 'MID')) {
        clearTimeout(this.acquireTimer);
        const h = this.snap.handle;
        this.acquireTimer = window.setTimeout(() => {
          if (!this.acquired.includes(h)) this.acquired = [...this.acquired.slice(-6), h];
        }, 400);
      }
    }
    if (this.snap) { this.effective = this.snap.point; return; }

    const ucs = this.ucs();
    const U = (p: Vec2) => worldToUcs(ucs, p), W = (p: Vec2) => ucsToWorld(ucs, p);
    let p = U(w);
    const b = base && U(base);
    if (b && sv.ORTHOMODE) p = applyOrtho(b, p);
    else if (b && sv.POLARMODE) {
      const pr = applyPolar(b, p, sv.POLARANG as number, (3 * Math.PI) / 180);
      if (pr) { p = pr.point; this.polarInfo = { angle: pr.angle + ucs.angle, distance: dist(b, p) }; }
    }
    if (sv.SNAPMODE && !this.polarInfo) p = snapToGrid(p, sv.SNAPUNIT as number);
    this.effective = W(p);
  }

  private selectable = (e: CadEntity) => this.doc.isSelectable(e) && !this.vpHidden(e);

  /** Inside a layout viewport, layers frozen in that viewport (VPLAYER) cannot be picked. */
  private vpHidden(e: CadEntity): boolean {
    const vp = activeViewport(this.doc);
    return !!vp && (e.space ?? 'model') === 'model' && vpFrozen(vp, e.layer);
  }

  /** Nearest selectable object within PICKBOX of a screen point. */
  private pick(s: Vec2): Handle | null {
    const tolPx = (this.doc.sysvars.PICKBOX as number) + 2;
    if (!this.worldAligned) return this.renderer?.pick(this.view, s.x, s.y, tolPx, this.selectable) ?? null;
    const w = this.view.screenToPlane(s.x, s.y);
    const tol = tolPx * this.view.scale;
    let best: Handle | null = null, bestD = Infinity;
    for (const e of this.doc.queryVisible(bboxAround(w, tol))) {
      if (!this.selectable(e)) continue;
      let d = entityDistance(e, w);
      // A click inside a hatch selects it only when nothing else is in the pickbox.
      if (e.type === 'HATCH' && d === 0) d = tol * 0.999;
      if (d <= tol && d < bestD) { bestD = d; best = e.handle; }
    }
    return best;
  }

  /** Left→right = Window (fully inside). Right→left = Crossing (touching). Corners in screen px. */
  private windowSelect(a: Vec2, b: Vec2): Handle[] {
    const crossing = b.x < a.x;
    if (!this.worldAligned) {
      const r = { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
      return this.renderer?.windowSelect(this.view, r, crossing, this.selectable) ?? [];
    }
    const wa = this.view.screenToPlane(a.x, a.y), wb = this.view.screenToPlane(b.x, b.y);
    const box: BBox = { minX: Math.min(wa.x, wb.x), minY: Math.min(wa.y, wb.y), maxX: Math.max(wa.x, wb.x), maxY: Math.max(wa.y, wb.y) };
    const edges = [
      segment({ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }), segment({ x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }),
      segment({ x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }), segment({ x: box.minX, y: box.maxY }, { x: box.minX, y: box.minY }),
    ];
    const out: Handle[] = [];
    for (const e of this.doc.queryVisible(box)) {
      if (!this.selectable(e)) continue;
      const eb = entityBBox(e);
      if (containsBBox(box, eb)) { out.push(e.handle); continue; }
      if (!crossing || !intersectsBBox(box, eb)) continue;
      const prims = toPrims(e);
      if (prims.length === 0 || prims.some((p) => edges.some((ed) => intersect(p, ed).length > 0))) out.push(e.handle);
    }
    return out;
  }

  // ─── Readouts (direct DOM writes) ────────────────────────────────────────

  private writeReadouts(): void {
    const pw = this.effective ?? this.cursorWorld;
    const ucs = this.ucs();
    const p = pw && worldToUcs(ucs, pw);
    const prec = this.doc.sysvars.LUPREC as number;
    const lu = this.doc.sysvars.LUNITS as number;
    const L = (v: number) => formatLength(v, lu, prec);
    if (this.coordsEl && p) this.coordsEl.textContent = `${L(p.x)}, ${L(p.y)}, ${L(0)}`;
    const dyn = this.dynEl;
    if (!dyn) return;
    const st = this.engine.state;
    if (!this.cb.getSettings().dyn || !this.cursorScreen || this.panMode || this.orbitMode) { dyn.style.display = 'none'; return; }
    dyn.style.display = 'flex';
    dyn.style.transform = `translate(${this.cursorScreen.x + 22}px, ${this.cursorScreen.y + 22}px)`;
    const base = this.promptBase();
    const msg = dyn.querySelector<HTMLElement>('[data-msg]')!;
    const f1 = dyn.querySelector<HTMLElement>('[data-f1]')!;
    const f2 = dyn.querySelector<HTMLElement>('[data-f2]')!;
    msg.textContent = st.prompt ? st.prompt.message : '';
    msg.style.display = st.prompt ? '' : 'none';
    if (pw && p && base && this.wantsPoint()) {
      f1.textContent = L(dist(base, pw));
      f2.textContent = `${formatNumber(rad2deg(normAngle(angleOf(base, pw) - ucs.angle)), 0)}°`;
      f1.style.display = f2.style.display = '';
    } else if (p && this.wantsPoint()) {
      f1.textContent = L(p.x);
      f2.textContent = L(p.y);
      f1.style.display = f2.style.display = '';
    } else {
      f1.style.display = f2.style.display = 'none';
      if (!st.prompt) dyn.style.display = 'none';
    }
  }

  // ─── Drawing ─────────────────────────────────────────────────────────────

  private toScreen(p: Vec2, z = 0) { return this.view.worldToScreen(v3(p.x, p.y, z)); }

  private draw(): void {
    this.syncMode();
    const settings = this.cb.getSettings();
    const tab = currentTab(this.doc);
    const paper = tab !== 'Model';
    const style = settings.visualStyle;
    if (this.container) {
      this.container.style.background = paper ? BACKGROUND.layout : style === '2dwireframe' && this.view.isPlan ? BACKGROUND['2d'] : BACKGROUND['3d'];
    }
    this.ink = paper ? '#1a1a1a' : '#ffffff';
    const ctx = this.ctx!;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.view.width, this.view.height);

    const r = this.renderer;
    const frame = paper ? this.layoutFrame(tab) : null;
    if (r) {
      const sel = this.cb.getSelection();
      r.setHighlight(sel.length > 20000 ? [] : sel);
      r.setHover(this.hover);
      this.syncGhost(r);
      const more = r.render({
        view: this.view, style, lwDisplay: settings.lwDisplay, transparency: settings.transparency,
        grid: !paper && !!this.doc.sysvars.GRIDMODE, ucs: this.ucs(), ...(frame && { layout: frame }),
      });
      if (more) this.dirty = true;
    }
    if (frame) this.drawSheetOverlay(ctx, frame, tab);
    // Inside a viewport, pointer feedback stays within it.
    const clip = frame && typeof frame.active === 'number' ? frame.viewports[frame.active]!.clip : null;
    ctx.save();
    if (clip) { ctx.beginPath(); ctx.rect(clip.x, clip.y, clip.w, clip.h); ctx.clip(); }
    this.drawCollab(ctx);
    this.drawGrips(ctx);
    this.drawConstraintBadges(ctx);
    this.drawPreview(ctx);
    this.drawGripPreview(ctx);
    ctx.restore();
    this.drawSelectionWindow(ctx);
    this.drawSnapMarker(ctx);
    if (this.doc.sysvars.UCSICON !== 0 && (!paper || clip)) this.drawUcsIcon(ctx);
    this.drawCrosshair(ctx);
    this.updateCube();
  }

  // ─── Paper space ─────────────────────────────────────────────────────────

  /** Paper view of a layout (created fitted to the sheet). */
  private paperView(tab: string): View3 {
    let v = this.paperViews.get(tab);
    if (!v) {
      v = new View3();
      v.width = this.view.width; v.height = this.view.height;
      this.fitSheet(v, tab);
      this.paperViews.set(tab, v);
      this.paperAutoFit.add(tab);
    }
    return v;
  }

  private fitSheet(v: View3, tab: string): void {
    const def = getLayout(this.doc, tab);
    const w = def?.paper.w ?? 420, h = def?.paper.h ?? 297, pad = Math.max(w, h) * 0.03;
    v.fit(v3(-pad, -pad), v3(w + pad, h + pad), BOTTOM_RESERVED, 0.96);
  }

  /** The live paper view: `this.view` on the sheet, the stored one while inside a viewport. */
  private livePaperView(tab: string): View3 { return this.modeKey === tab ? this.view : this.paperView(tab); }

  private static vpKey(vp: ViewportEntity): string {
    const b = vportBox(vp);
    const q = vp.vport.view?.q;
    return `${b.minX},${b.minY},${b.maxX},${b.maxY},${vp.vport.center.x},${vp.vport.center.y},${vp.vport.scale}${q ? `,${q.x},${q.y},${q.z},${q.w},${vp.vport.view!.z ?? 0}` : ''}`;
  }

  /** The model view behind the sheet that a viewport shows (canvas-sized, plan). */
  private viewportView(vp: ViewportEntity, pv: View3): View3 {
    const b = vportBox(vp), s = vp.vport.scale;
    const pcx = (b.minX + b.maxX) / 2, pcy = (b.minY + b.maxY) / 2;
    const v = new View3();
    v.width = this.view.width; v.height = this.view.height;
    v.scale = pv.scale / s;
    if (vp.vport.view) v.q = { ...vp.vport.view.q };
    // The model point at the viewport's centre, moved to the canvas centre along the view's own axes.
    const T = v3(vp.vport.center.x, vp.vport.center.y, vp.vport.view?.z ?? 0);
    const dx = (pv.target.x - pcx) / s, dy = (pv.target.y - pcy) / s, r = v.right, u = v.up;
    v.target = v3(T.x + r.x * dx + u.x * dy, T.y + r.y * dx + u.y * dy, T.z + r.z * dx + u.z * dy);
    return v;
  }

  private rectOnScreen(pv: View3, b: BBox): Rect {
    const a = pv.worldToScreen(v3(b.minX, b.minY)), c = pv.worldToScreen(v3(b.maxX, b.maxY));
    return { x: Math.round(Math.min(a.x, c.x)), y: Math.round(Math.min(a.y, c.y)), w: Math.max(1, Math.round(Math.abs(c.x - a.x))), h: Math.max(1, Math.round(Math.abs(c.y - a.y))) };
  }

  /** Viewport (on, visible layer) under a paper point. Smallest wins when they overlap. */
  private viewportAt(p: Vec2): ViewportEntity | null {
    const tab = currentTab(this.doc);
    let best: ViewportEntity | null = null, area = Infinity;
    for (const vp of layoutViewports(this.doc, tab)) {
      if (vp.vport.off || !this.doc.layerVisible(vp)) continue;
      const b = vportBox(vp);
      const a = (b.maxX - b.minX) * (b.maxY - b.minY);
      if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && a < area) { best = vp; area = a; }
    }
    return best;
  }

  /**
   * Clicks while inside a viewport (MSPACE): a click in another viewport makes
   * it current; a double-click outside every viewport returns to paper. Returns
   * true when the click was used.
   */
  private viewportClick(s: Vec2, dbl: boolean): boolean {
    const act = activeViewport(this.doc);
    if (!act) return false;
    const p = this.paperView(currentTab(this.doc)).screenToPlane(s.x, s.y);
    const b = vportBox(act);
    if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY) return false;
    const other = this.viewportAt(p);
    if (other) { this.flushViewport(); enterViewport(this.doc, other); return true; }
    if (dbl && !this.engine.isActive) { this.flushViewport(); exitViewport(this.doc); }
    return true;
  }

  /** Fit a model box into the active viewport's rectangle (ZOOM Extents/Window inside a viewport). */
  private fitIntoViewport(v: View3, vp: ViewportEntity, lo: Vec3, hi: Vec3, margin: number): void {
    const pv = this.paperView(currentTab(this.doc));
    const r = this.rectOnScreen(pv, vportBox(vp));
    // Keep the viewport's view direction: fit the box as seen along it.
    v.perspective = false;
    const R = v.right, U = v.up;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const X of [lo.x, hi.x]) for (const Y of [lo.y, hi.y]) for (const Z of [lo.z, hi.z]) {
      const px = X * R.x + Y * R.y + Z * R.z, py = X * U.x + Y * U.y + Z * U.z;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    const w = Math.max(x1 - x0, 1e-9), h = Math.max(y1 - y0, 1e-9);
    v.scale = Math.max(w / (r.w * margin), h / (r.h * margin), 1e-12);
    const sx = r.x + r.w / 2, sy = r.y + r.h / 2;
    // Camera-plane offsets of the canvas centre from the box centre, back to world along the view axes.
    const cu = (x0 + x1) / 2 - (sx - v.width / 2) * v.scale, cw = (y0 + y1) / 2 + (sy - v.height / 2) * v.scale;
    const B = v.back, c = v3((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2), cb = c.x * B.x + c.y * B.y + c.z * B.z;
    v.target = v3(R.x * cu + U.x * cw + B.x * cb, R.y * cu + U.y * cw + B.y * cb, R.z * cu + U.z * cw + B.z * cb);
  }

  /**
   * Keep `this.view` in step with the drawing's mode (CTAB / MSPACE / CVPORT):
   * save the view being left, restore or build the one being entered, and
   * follow viewport edits made by commands (VPSCALE, MOVE, undo).
   */
  private syncMode(): void {
    if (!this.doc) return;
    const tab = currentTab(this.doc);
    const vp = activeViewport(this.doc);
    const key = vp ? `${tab}|${vp.handle}` : tab;
    if (key === this.modeKey) {
      if (vp && !this.vpPending && !this.anim) {
        const k = ViewController.vpKey(vp);
        if (k !== this.vpSync) { this.view.restore(this.viewportView(vp, this.paperView(tab)).snapshot()); this.vpSync = k; }
      }
      return;
    }
    this.flushViewport();
    const [oldTab, oldVp] = this.modeKey.split('|') as [string, string | undefined];
    if (oldTab === 'Model') this.modelSnap = this.view.snapshot();
    else if (!oldVp && getLayout(this.doc, oldTab)) this.paperView(oldTab).restore(this.view.snapshot());
    this.modeKey = key;
    this.anim = null;
    this.viewHistory.length = 0;
    this.windowStart = null;
    if (tab === 'Model') this.view.restore(this.modelSnap ?? this.extentsSnapshot());
    else if (!vp) this.view.restore(this.paperView(tab).snapshot());
    else { this.view.restore(this.viewportView(vp, this.paperView(tab)).snapshot()); this.vpSync = ViewController.vpKey(vp); }
    if (oldTab !== tab) this.cb.onSelectionChange([]);
    if (this.cursorScreen) this.syncCursor(this.cursorScreen);
    this.emitInfo();
  }

  /** MSPACE zoom/pan: remember the viewport's new centre and scale (written after a pause). Locked viewports move the sheet instead. */
  private viewportViewChanged(): void {
    const vp = activeViewport(this.doc);
    if (!vp) return;
    const pv = this.paperView(currentTab(this.doc));
    const b = vportBox(vp), pcx = (b.minX + b.maxX) / 2, pcy = (b.minY + b.maxY) / 2;
    if (vp.vport.locked) {
      pv.scale = this.view.scale * vp.vport.scale;
      pv.target = v3(pcx + (this.view.target.x - vp.vport.center.x) * vp.vport.scale, pcy + (this.view.target.y - vp.vport.center.y) * vp.vport.scale);
      return;
    }
    const scale = pv.scale / this.view.scale;
    const T = this.viewportPivot(this.view, pv, b, scale);
    const center = { x: T.x, y: T.y };
    const q = this.view.q, plan = Math.abs(q.x) < 1e-9 && Math.abs(q.y) < 1e-9 && Math.abs(q.z) < 1e-9;
    const view = plan && Math.abs(T.z) < 1e-12 ? undefined : { q: { ...q }, ...(T.z && { z: T.z }) };
    this.vpPending = { handle: vp.handle, center, scale, view };
    this.vpSync = `${b.minX},${b.minY},${b.maxX},${b.maxY},${center.x},${center.y},${scale}${view ? `,${q.x},${q.y},${q.z},${q.w},${view.z ?? 0}` : ''}`;
    clearTimeout(this.vpTimer);
    this.vpTimer = window.setTimeout(() => this.flushViewport(), 350);
  }

  /** Model point shown at a viewport's centre for a model view `v` (its target is the canvas centre). */
  private viewportPivot(v: View3, pv: View3, b: BBox, scale: number): Vec3 {
    const pcx = (b.minX + b.maxX) / 2, pcy = (b.minY + b.maxY) / 2;
    const dx = (pv.target.x - pcx) / scale, dy = (pv.target.y - pcy) / scale, r = v.right, u = v.up;
    return v3(v.target.x - r.x * dx - u.x * dy, v.target.y - r.y * dx - u.y * dy, v.target.z - r.z * dx - u.z * dy);
  }

  /** Write a pending MSPACE zoom/pan to the viewport object. */
  private flushViewport(): void {
    clearTimeout(this.vpTimer);
    const p = this.vpPending;
    this.vpPending = null;
    if (!p) return;
    const e = this.doc.get(p.handle);
    if (!isViewport(e)) return;
    try {
      this.doc.modifyEntity(p.handle, (x) => {
        if (!isViewport(x)) return x;
        const { view: _old, ...rest } = x.vport;
        return { ...x, vport: { ...rest, center: p.center, scale: p.scale, ...(p.view && { view: p.view }) } };
      });
    } catch { /* locked layer: the view just isn't saved */ }
  }

  private layoutFrame(tab: string): LayoutFrame {
    const pv = this.livePaperView(tab);
    const def = getLayout(this.doc, tab)!;
    const sheet = this.rectOnScreen(pv, { minX: 0, minY: 0, maxX: def.paper.w, maxY: def.paper.h });
    const act = activeViewport(this.doc);
    const viewports: LayoutFrame['viewports'] = [];
    let active: LayoutFrame['active'] = 'paper';
    for (const vp of layoutViewports(this.doc, tab)) {
      if (vp.vport.off || !this.doc.layerVisible(vp)) continue;
      if (act && vp.handle === act.handle) active = viewports.length;
      const outline = vportOutline(vp);
      viewports.push({
        clip: this.rectOnScreen(pv, vportBox(vp)), view: act && vp.handle === act.handle ? this.view : this.viewportView(vp, pv),
        ...(vp.vport.frozen?.length && { frozen: vp.vport.frozen }),
        ...(vp.vport.style && { style: vp.vport.style }),
        annoScale: 1 / vp.vport.scale,
        ...(outline && { outline: outline.map((q) => { const sp = pv.worldToScreen(v3(q.x, q.y, 0)); return { x: sp.x, y: sp.y }; }) }),
      });
    }
    return { paperView: pv, space: tab, sheet, shadow: { ...sheet, x: sheet.x + 4, y: sheet.y + 4 }, viewports, active };
  }

  /** Printable-area outline on the sheet and the active viewport's heavy border. */
  private drawSheetOverlay(ctx: CanvasRenderingContext2D, f: LayoutFrame, tab: string): void {
    const def = getLayout(this.doc, tab)!;
    const pr = this.rectOnScreen(f.paperView, { minX: 10, minY: 10, maxX: def.paper.w - 10, maxY: def.paper.h - 10 });
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.strokeRect(pr.x + 0.5, pr.y + 0.5, pr.w, pr.h);
    ctx.setLineDash([]);
    if (typeof f.active === 'number') {
      const c = f.viewports[f.active]!.clip;
      ctx.strokeStyle = '#2f80ed'; ctx.lineWidth = 3;
      ctx.strokeRect(c.x, c.y, c.w, c.h);
    }
    ctx.restore();
  }

  /** MOVE/COPY drag the selection along as a GPU ghost (no re-tessellation per mouse move). */
  private syncGhost(r: CadRenderer): void {
    const base = this.promptBase(), p = this.effective, cmd = this.engine.state.command;
    if (base && p && this.wantsPoint() && (cmd === 'MOVE' || cmd === 'COPY')) {
      const hs = this.engine.previousSelection;
      r.setGhost(hs.length > 5000 ? [] : hs, translation(p.x - base.x, p.y - base.y));
    } else r.setGhost([], null);
  }

  /** Collaborators' selections (dashed boxes) and cursors (arrow + name tag) in their colours. */
  private drawCollab(ctx: CanvasRenderingContext2D): void {
    const { cursors, locked } = this.collab;
    if (!cursors.length && !locked.length) return;
    const W = this.view.width, H = this.view.height;
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    for (const { handle, color } of locked.slice(0, 500)) {
      const e = this.doc.get(handle);
      if (!e) continue;
      const b = entityBBox(e);
      const pts = [this.toScreen({ x: b.minX, y: b.minY }), this.toScreen({ x: b.maxX, y: b.minY }), this.toScreen({ x: b.maxX, y: b.maxY }), this.toScreen({ x: b.minX, y: b.maxY })];
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const x0 = Math.min(...xs) - 4, y0 = Math.min(...ys) - 4, x1 = Math.max(...xs) + 4, y1 = Math.max(...ys) + 4;
      if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) continue;
      ctx.strokeStyle = color;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    ctx.setLineDash([]);
    ctx.font = '11px system-ui, sans-serif';
    for (const c of cursors) {
      const p = this.toScreen(c.at);
      if (p.x < -20 || p.y < -20 || p.x > W + 20 || p.y > H + 20) continue;
      ctx.fillStyle = c.color;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 3, p.y + 14); ctx.lineTo(p.x + 6.5, p.y + 9.5); ctx.lineTo(p.x + 12, p.y + 9);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      const label = c.command ? `${c.name} · ${c.command}` : c.name;
      const w = ctx.measureText(label).width + 10;
      ctx.fillRect(p.x + 10, p.y + 14, w, 17);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, p.x + 15, p.y + 26);
    }
    ctx.restore();
  }

  /** The grip of a selected object under the cursor (within 6 px), if any. */
  private gripAt(s: { x: number; y: number }): Vec2 | null {
    const selection = this.cb.getSelection();
    if (!selection.length || selection.length > GRIPOBJLIMIT) return null;
    let best: Vec2 | null = null, bd = 6;
    for (const h of selection) {
      const e = this.doc.get(h);
      if (!e || !this.doc.isSelectable(e)) continue;
      for (const g of gripPoints(e)) {
        const q = this.toScreen(g);
        if (!q.visible) continue;
        const d = Math.max(Math.abs(q.x - s.x), Math.abs(q.y - s.y));
        if (d <= bd) { bd = d; best = g; }
      }
    }
    return best;
  }

  private drawGrips(ctx: CanvasRenderingContext2D): void {
    const editing = this.engine.state.command === 'GRIPEDIT';
    const selection = editing ? this.gripSel : this.cb.getSelection();
    if (selection.length === 0 || selection.length > GRIPOBJLIMIT) return;
    const hover = !editing && this.cursorScreen ? this.gripAt(this.cursorScreen) : null;
    const hot = editing ? this.hotGrip : null;
    ctx.strokeStyle = '#0b1a33';
    ctx.lineWidth = 1;
    for (const h of selection) {
      const e = this.doc.get(h);
      if (!e) continue;
      for (const g of gripPoints(e)) {
        const s = this.toScreen(g);
        if (!s.visible) continue;
        const isHot = hot && g.x === hot.x && g.y === hot.y, isHover = hover && g.x === hover.x && g.y === hover.y;
        ctx.fillStyle = isHot ? '#e5484d' : isHover ? '#ff8a65' : COLORS.grip;
        ctx.fillRect(s.x - 4, s.y - 4, 8, 8);
        ctx.strokeRect(s.x - 4.5, s.y - 4.5, 9, 9);
      }
    }
  }

  /** Constraint bar: a small badge per constraint on the selected objects (H, V, ∥, ⊥, ●, ◎, =, 🔒, d1 …). */
  /** Constraint badges on screen this frame (label and × parts), for clicks and hover. */
  private badges: { x: number; y: number; w: number; h: number; id: number; del: boolean }[] = [];
  private hoverBadge: number | null = null;

  private badgeAt(s: Vec2) {
    return this.badges.find((b) => s.x >= b.x && s.x <= b.x + b.w && s.y >= b.y && s.y <= b.y + b.h) ?? null;
  }

  /**
   * Click on a constraint badge: × deletes the constraint; a dimensional
   * label asks for a new value or formula at the command line; a geometric
   * label selects the objects it ties together.
   */
  private badgeClick(s: Vec2): boolean {
    const b = this.badgeAt(s);
    if (!b || this.engine.isActive) return false;
    const c = constraintList(this.doc).find((x) => x.id === b.id);
    if (!c) return false;
    if (b.del) {
      if (deleteConstraint(this.doc, c.id)) this.engine.print(`Constraint deleted: ${describeConstraint(this.doc, c)}`);
    } else if (c.name) {
      this.engine.run('PARAMETERS');
      this.engine.submitText('Edit');
      this.engine.submitText(c.name);
    } else {
      this.engine.print(describeConstraint(this.doc, c));
      this.cb.onSelectionChange([c.a.h, ...(c.b ? [c.b.h] : []), ...(c.c ? [c.c.h] : [])].filter((h, i, a) => a.indexOf(h) === i));
    }
    this.requestFrame();
    return true;
  }

  private drawConstraintBadges(ctx: CanvasRenderingContext2D): void {
    this.badges = [];
    const list = constraintList(this.doc);
    if (!list.length) return;
    const sel = new Set(this.cb.getSelection());
    if (!sel.size || sel.size > GRIPOBJLIMIT) return;
    const sym: Record<string, string> = {
      horizontal: 'H', vertical: 'V', parallel: '∥', perpendicular: '⊥', coincident: '●', concentric: '◎', equal: '=', fix: '⚲',
      tangent: 'T', collinear: 'Y', symmetric: '[]',
    };
    const perObj = new Map<string, { tag: string; id: number }[]>();
    for (const c of list) for (const r of [c.a, c.b, c.c]) {
      if (!r || !sel.has(r.h)) continue;
      const tag = c.name ? `${c.expr ? 'fx:' : ''}${c.name}=${+((c.value ?? 0).toFixed(3))}${c.kind === 'angular' ? '°' : ''}` : sym[c.kind] ?? '?';
      perObj.set(r.h, [...(perObj.get(r.h) ?? []), { tag, id: c.id }]);
    }
    ctx.save();
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (const [h, tags] of perObj) {
      const e = this.doc.get(h);
      if (!e) continue;
      const b = entityBBox(e), s = this.toScreen({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
      if (!s.visible) continue;
      let x = s.x + 10;
      const y = s.y + 14;
      for (const { tag: t, id } of tags) {
        // Label, then a × that deletes the constraint. Hovering one lights up every badge of that constraint.
        const lw = ctx.measureText(t).width + 8, w = lw + 13;
        const hot = this.hoverBadge === id;
        ctx.fillStyle = hot ? 'rgba(43,95,148,0.95)' : 'rgba(30,38,50,0.92)';
        ctx.fillRect(x, y - 8, w, 16);
        ctx.strokeStyle = hot ? '#8fc1f0' : '#6b7b90';
        ctx.strokeRect(x + 0.5, y - 7.5, w - 1, 15);
        ctx.fillStyle = '#e8eef6';
        ctx.fillText(t, x + 4, y);
        ctx.fillStyle = hot ? '#ffb4b4' : '#9aa7b8';
        ctx.fillText('×', x + lw + 1, y);
        this.badges.push({ x, y: y - 8, w: lw, h: 16, id, del: false }, { x: x + lw, y: y - 8, w: 13, h: 16, id, del: true });
        x += w + 2;
      }
    }
    ctx.restore();
  }

  /** While a grip is hot: the objects as they would end up, drawn as a rubber band. */
  private drawGripPreview(ctx: CanvasRenderingContext2D): void {
    const st = this.engine.state, p = this.effective, base = this.promptBase();
    if (st.command !== 'GRIPEDIT' || !p || !base || !this.hotGrip || !this.wantsPoint()) return;
    const m = /\*\* (\w+)/.exec(st.prompt?.message ?? '');
    const mode = (GRIP_MODES as readonly string[]).includes(m?.[1] ?? '') ? (m![1] as (typeof GRIP_MODES)[number]) : 'STRETCH';
    const ents = gripResult(this.doc, this.gripSel, mode, this.hotGrip, base, p);
    ctx.save();
    ctx.strokeStyle = this.ink;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const e of ents.slice(0, 200)) {
      for (const pr of leafEntities(e).flatMap(toPrims).slice(0, 2000)) {
        if (pr.kind === 'arc') {
          const sw = pr.full ? Math.PI * 2 : normAngle(pr.end - pr.start) || Math.PI * 2;
          const n = Math.max(8, Math.ceil(sw / (Math.PI / 32)));
          for (let i = 0; i <= n; i++) {
            const q = this.toScreen(polar(pr.c, pr.start + (sw * i) / n, pr.r));
            if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y);
          }
        } else if (Number.isFinite(pr.t0) && Number.isFinite(pr.t1)) {
          const a = this.toScreen({ x: pr.p.x + pr.d.x * pr.t0, y: pr.p.y + pr.d.y * pr.t0 });
          const b = this.toScreen({ x: pr.p.x + pr.d.x * pr.t1, y: pr.p.y + pr.d.y * pr.t1 });
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        }
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Rubber-band preview of what the active command will create (projected, so it works in 3D views). */
  private drawPreview(ctx: CanvasRenderingContext2D): void {
    const base = this.promptBase();
    const p = this.effective;
    if (!base || !p || !this.wantsPoint()) return;
    const cmd = this.engine.state.command;
    const a = this.toScreen(base), b = this.toScreen(p);
    if (!a.visible || !b.visible) return;
    ctx.save();
    ctx.strokeStyle = this.ink;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const msg = this.engine.state.prompt?.message ?? '';
    const path = (pts: Vec2[], close = false) => {
      pts.forEach((q, i) => { const s = this.toScreen(q); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
      if (close) ctx.closePath();
    };
    if ((cmd === 'CIRCLE' || cmd === 'CYLINDER' || cmd === 'CONE' || cmd === 'SPHERE' || cmd === 'TORUS') && /radius|diameter/i.test(msg)) {
      const rr = dist(base, p) * (/diameter/i.test(msg) ? 0.5 : 1);
      path(Array.from({ length: 73 }, (_, i) => polar(base, (i / 72) * Math.PI * 2, rr)));
      ctx.stroke(); ctx.beginPath(); ctx.setLineDash([4, 4]);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    } else if (cmd === 'RECTANG' || ((cmd === 'BOX' || cmd === 'WEDGE') && /corner/i.test(msg))) {
      path([base, { x: p.x, y: base.y }, p, { x: base.x, y: p.y }], true);
    } else {
      if (cmd === 'MOVE' || cmd === 'COPY' || cmd === 'ROTATE' || cmd === 'SCALE' || cmd === 'MIRROR') ctx.setLineDash([4, 4]);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    ctx.restore();

    if (this.polarInfo) {
      // Polar tracking path + tooltip.
      ctx.save();
      ctx.strokeStyle = COLORS.track; ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
      const f = this.toScreen(polar(base, this.polarInfo.angle, this.view.scale * 4000));
      if (f.visible) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(f.x, f.y); ctx.stroke(); }
      ctx.restore();
      const ang = normAngle(this.polarInfo.angle - this.ucs().angle);
      this.tooltip(ctx, b.x + 14, b.y - 18, `Polar: ${formatNumber(this.polarInfo.distance, 4)} < ${formatNumber(rad2deg(ang), 0)}°`);
    }
  }

  private drawSelectionWindow(ctx: CanvasRenderingContext2D): void {
    if (!this.windowStart || !this.cursorScreen) return;
    const a = this.windowStart, b = this.cursorScreen;
    const crossing = b.x < a.x;
    ctx.save();
    ctx.fillStyle = crossing ? COLORS.crossingFill : COLORS.windowFill;
    ctx.strokeStyle = crossing ? '#7fe39a' : '#9cc6ff';
    ctx.setLineDash(crossing ? [5, 4] : []);
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.restore();
  }

  private drawSnapMarker(ctx: CanvasRenderingContext2D): void {
    const s = this.snap;
    if (!s) return;
    const p = this.toScreen(s.point);
    if (!p.visible) return;
    const r = 6;
    ctx.save();
    ctx.strokeStyle = COLORS.snap;
    ctx.lineWidth = 2;
    ctx.beginPath();
    switch (s.mode) {
      case 'END': ctx.rect(p.x - r, p.y - r, 2 * r, 2 * r); break;
      case 'MID': ctx.moveTo(p.x, p.y - r); ctx.lineTo(p.x + r, p.y + r * 0.8); ctx.lineTo(p.x - r, p.y + r * 0.8); ctx.closePath(); break;
      case 'CEN': case 'GCE': ctx.arc(p.x, p.y, r, 0, Math.PI * 2); break;
      case 'QUA': ctx.moveTo(p.x, p.y - r); ctx.lineTo(p.x + r, p.y); ctx.lineTo(p.x, p.y + r); ctx.lineTo(p.x - r, p.y); ctx.closePath(); break;
      case 'INT': case 'APP': ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r); ctx.moveTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r); break;
      case 'PER': ctx.moveTo(p.x - r, p.y + r); ctx.lineTo(p.x + r, p.y + r); ctx.moveTo(p.x - r, p.y + r); ctx.lineTo(p.x - r, p.y - r); ctx.moveTo(p.x - r, p.y); ctx.lineTo(p.x, p.y); ctx.lineTo(p.x, p.y + r); break;
      case 'TAN': ctx.arc(p.x, p.y, r * 0.8, 0, Math.PI * 2); ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y - r); break;
      case 'NEA': ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r); ctx.lineTo(p.x + r, p.y + r); ctx.closePath(); break;
      case 'NOD': ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r); ctx.moveTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r); break;
      case 'EXT': case 'PAR': ctx.moveTo(p.x - r, p.y); ctx.lineTo(p.x + r, p.y); ctx.moveTo(p.x, p.y - r); ctx.lineTo(p.x, p.y + r); break;
      default: ctx.rect(p.x - r, p.y - r, 2 * r, 2 * r);
    }
    ctx.stroke();
    if (s.mode === 'EXT') {
      // Dotted extension path back to the object.
      const src = this.doc.get(s.handle);
      const l = (src ? toPrims(src) : []).find((q) => q.kind === 'line');
      if (l && l.kind === 'line') {
        const a = this.toScreen({ x: l.p.x + l.d.x, y: l.p.y + l.d.y }), b0 = this.toScreen(l.p);
        const near = Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b0.x - p.x, b0.y - p.y) ? a : b0;
        ctx.setLineDash([2, 4]); ctx.lineWidth = 1; ctx.strokeStyle = COLORS.track;
        ctx.beginPath(); ctx.moveTo(near.x, near.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      }
    }
    ctx.restore();
    this.tooltip(ctx, p.x + 12, p.y - 30, SNAP_LABEL[s.mode] ?? s.mode);
  }

  private tooltip(ctx: CanvasRenderingContext2D, x: number, y: number, text: string): void {
    ctx.save();
    ctx.font = '11px "Segoe UI", sans-serif';
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = 'rgba(255,255,225,0.95)';
    ctx.strokeStyle = '#555';
    ctx.fillRect(x, y, w, 17);
    ctx.strokeRect(x + 0.5, y + 0.5, w, 17);
    ctx.fillStyle = '#111';
    ctx.fillText(text, x + 5, y + 12.5);
    ctx.restore();
  }

  /** Screen directions of the UCS axes at a world point (zero length when an axis points at the eye). */
  private ucsAxes(at: Vec2) {
    const u = this.ucs(), c = Math.cos(u.angle), s = Math.sin(u.angle);
    const p = v3(at.x, at.y), len = this.view.scale * 40;
    return {
      x: this.view.screenDir(p, v3(c, s), len),
      y: this.view.screenDir(p, v3(-s, c), len),
      z: this.view.screenDir(p, v3(0, 0, 1), len),
    };
  }

  /** Crosshair lines follow the projected UCS X/Y axes, so the same code serves plan and 3D views. */
  private drawCrosshair(ctx: CanvasRenderingContext2D): void {
    const c = this.cursorScreen;
    const o = this.overlay!;
    if (this.panMode) { o.style.cursor = this.panning ? 'grabbing' : 'grab'; return; }
    if (this.orbitMode) { o.style.cursor = this.orbiting ? 'grabbing' : 'move'; return; }
    o.style.cursor = 'none';
    if (!c || !this.cursorWorld) return;
    const { width, height } = this.view;
    const selectMode = !this.wantsPoint();
    const pick = (this.doc.sysvars.PICKBOX as number) + 2;
    const crossSize = (Math.max(1, Math.min(100, (this.doc.sysvars.CURSORSIZE as number | undefined) ?? 5)) / 100) * Math.max(width, height);
    const axes = this.ucsAxes(this.cursorWorld);
    const plan = this.view.isPlan;
    const x = Math.round(c.x) + 0.5, y = Math.round(c.y) + 0.5;
    const gap = selectMode ? pick : 0;
    ctx.save();
    ctx.lineWidth = 1;
    const arm = (d: { x: number; y: number; len: number }, color: string, size: number) => {
      if (d.len < 0.5) return;
      // Clip the gap where the axis meets the pickbox square.
      const g = gap / Math.max(Math.abs(d.x), Math.abs(d.y), 1e-6);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x - d.x * size, y - d.y * size); ctx.lineTo(x - d.x * g, y - d.y * g);
      ctx.moveTo(x + d.x * g, y + d.y * g); ctx.lineTo(x + d.x * size, y + d.y * size);
      ctx.stroke();
    };
    const hair = currentTab(this.doc) === 'Model' ? COLORS.crosshair : this.ink;
    arm(axes.x, plan ? hair : '#f08080', crossSize);
    arm(axes.y, plan ? hair : '#80e090', crossSize);
    if (!plan) arm(axes.z, '#80a8ff', crossSize * 0.6);
    ctx.strokeStyle = hair;
    const t = this.engine.state.prompt?.type;
    if (selectMode && (this.engine.state.command === null || t === 'select' || t === 'entity')) {
      ctx.strokeRect(x - pick, y - pick, pick * 2, pick * 2);
    }
    ctx.restore();
  }

  /** UCS icon (bottom-left): projected axes; a "W"-less square marks the WCS like AutoCAD's 2D icon. */
  private drawUcsIcon(ctx: CanvasRenderingContext2D): void {
    const ox = 34, oy = this.view.height - 34;
    const u = this.ucs();
    const axes = this.ucsAxes({ x: this.view.target.x, y: this.view.target.y });
    const L = 40;
    ctx.save();
    ctx.lineWidth = 2;
    ctx.font = 'bold 11px "Segoe UI", sans-serif';
    const draw = (d: { x: number; y: number; len: number }, color: string, label: string, len: number) => {
      if (d.len < 0.5) return;
      const ex = ox + d.x * len, ey = oy + d.y * len;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ex, ey); ctx.stroke();
      const nx = -d.y, ny = d.x;
      ctx.beginPath(); ctx.moveTo(ex, ey);
      ctx.lineTo(ex - d.x * 7 + nx * 4, ey - d.y * 7 + ny * 4); ctx.lineTo(ex - d.x * 7 - nx * 4, ey - d.y * 7 - ny * 4); ctx.fill();
      ctx.fillText(label, ex + d.x * 6 - 3, ey + d.y * 6 + 4);
    };
    // In a 3D view the axes foreshorten with the projection.
    const k = (d: { len: number }) => (this.view.isPlan ? L : L * Math.min(1, d.len / 40));
    draw(axes.x, '#e05a5a', 'X', k(axes.x));
    draw(axes.y, '#5ccf74', 'Y', k(axes.y));
    if (!this.view.isPlan) draw(axes.z, '#6f9bff', 'Z', k(axes.z));
    ctx.fillStyle = '#d7dde3';
    if (u.angle === 0 && u.origin.x === 0 && u.origin.y === 0) ctx.fillRect(ox - 3, oy - 3, 6, 6);
    else { ctx.strokeStyle = '#d7dde3'; ctx.lineWidth = 1; ctx.strokeRect(ox - 3.5, oy - 3.5, 7, 7); }
    ctx.restore();
  }

  // ─── ViewCube (CSS 3D; the controller writes its transform directly) ─────

  private cubeKey = '';

  private updateCube(): void {
    const el = this.cubeEl;
    if (!el) return;
    const q = this.view.q;
    const key = `${q.x},${q.y},${q.z},${q.w}`;
    if (key === this.cubeKey) return;
    this.cubeKey = key;
    const r = this.view.right, u = this.view.up, b = this.view.back;
    // CSS: x right, y down, z toward the viewer → rows (r, −u, b); matrix3d is column-major.
    el.style.transform = `matrix3d(${r.x},${-u.x},${b.x},0, ${r.y},${-u.y},${b.y},0, ${r.z},${-u.z},${b.z},0, 0,0,0,1)`;
  }

  /** ViewCube drag → constrained orbit. */
  cubeDrag(dx: number, dy: number, done: boolean): void {
    if (!this.orbiting) { this.pushView(); this.orbiting = { last: { x: 0, y: 0 }, free: false }; }
    this.anim = null;
    this.view.orbit(dx, dy, false);
    if (done) this.orbiting = null;
    this.viewChanged();
  }

}

let titleGetter: () => string = () => 'Drawing1';
export const setTitleGetter = (fn: () => string) => { titleGetter = fn; };
const useTitle = () => titleGetter();


export { STANDARD_VIEW_DIRS };
