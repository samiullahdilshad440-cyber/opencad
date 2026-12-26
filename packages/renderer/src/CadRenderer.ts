import {
  annoScale, annoVisible, entityBBox, setTextMeasure, imageData, sameScale, imageFrameMode, isClosedCage, isImage, leafEntities, mat4FromAffine2, patternUnit, solidMesh, worldToUcs, ucsToWorld,
  type Affine2, type BBox, type CadDocument, type CadEntity, type DocOp, type Handle, type SolidEntity, type SolidShape,
  type Ucs, type Vec2, type Vec3, type VisualStyleName,
} from '@opencad/cad-core';
import * as THREE from 'three';
import { colorRgb, effectiveColor, isAci7 } from './colors';
import { LT_SCREEN_DASH, patternUniforms } from './linetypes';
import { FILL_F32, FILL_U8, FillBuilder, fillEntity, hasFill } from './fill';
import { imageGeometry, ImageTextures } from './images';
import { FILL_FRAGMENT, FILL_VERTEX, LINE_FRAGMENT, LINE_VERTEX, TEXT_FRAGMENT, TEXT_VERTEX } from './shaders';
import { entityZRange, F32_STRIDE, hatchOutline, SegmentBuilder, tessellateEntity, U8_STRIDE } from './tessellate';
import { decodeText, GLYPH_CELL_EM, GlyphAtlas, TEXT_F32, TEXT_U8, TextBuilder } from './text';
import type { View3 } from './view3';

/**
 * WebGL2 renderer (three.js for context, materials, lights and meshes; custom
 * instanced shaders for all CAD linework).
 *
 * Design points (see docs/SPEC-ADDENDUM.md):
 *  - Geometry lives in spatial chunks; a DocOp touches one chunk, so edits
 *    re-tessellate a few hundred entities, not the drawing.
 *  - Floating origin: every chunk stores float32 offsets from its own origin;
 *    each frame its model matrix is (origin − view target), computed in float64.
 *    Drawings at survey coordinates (500000, 4200000) stay jitter-free.
 *  - LOD: chunks are tessellated for the zoom they were built at; once the
 *    view is idle, visible chunks that are too coarse (or wastefully fine) are
 *    rebuilt under a per-frame time budget.
 *  - Nothing here touches React; the ViewController calls render() from rAF.
 */

export interface Rect { x: number; y: number; w: number; h: number }

export interface FrameParams {
  view: View3;
  style: VisualStyleName;
  lwDisplay: boolean;
  transparency: boolean;
  grid: boolean;
  ucs: Ucs;
  /** Paper space: a sheet, its viewports onto the model, and paper-space objects. */
  layout?: LayoutFrame;
}

/**
 * A layout frame. All views are sized to the whole canvas; viewports are
 * clipped to their screen rectangle, so a viewport's View3 is the model view
 * "behind" the sheet at that viewport's scale.
 */
export interface LayoutFrame {
  /** Paper units → screen (plan view). */
  paperView: View3;
  /** Layout name: paper-space objects with this `space` are drawn on the sheet. */
  space: string;
  sheet: Rect;
  shadow: Rect;
  /** `frozen`: layers frozen in this viewport only (VPLAYER); `outline`: a non-rectangular viewport's edge in screen pixels. */
  viewports: { clip: Rect; view: View3; frozen?: string[]; /** Visual style of this viewport (default 2D wireframe). */ style?: VisualStyleName; outline?: { x: number; y: number }[]; /** Annotation scale (model units per paper unit = 1 / viewport scale). */ annoScale?: number }[];
  /** Pass that shows selection, hover and move previews: the sheet, or a viewport index. */
  active: 'paper' | number;
}

type FaceMode = 'none' | 'depth' | 'phong' | 'gooch' | 'pbr' | 'xray';
const STYLES: Record<VisualStyleName, { faces: FaceMode; solidEdges: boolean; depth: boolean; lineweights: boolean; silhouettes: boolean }> = {
  '2dwireframe': { faces: 'none', solidEdges: true, depth: false, lineweights: true, silhouettes: false },
  wireframe: { faces: 'none', solidEdges: true, depth: false, lineweights: false, silhouettes: false },
  hidden: { faces: 'depth', solidEdges: true, depth: true, lineweights: false, silhouettes: true },
  shaded: { faces: 'phong', solidEdges: false, depth: true, lineweights: false, silhouettes: false },
  shadedEdges: { faces: 'phong', solidEdges: true, depth: true, lineweights: false, silhouettes: true },
  conceptual: { faces: 'gooch', solidEdges: true, depth: true, lineweights: false, silhouettes: true },
  realistic: { faces: 'pbr', solidEdges: false, depth: true, lineweights: false, silhouettes: false },
  xray: { faces: 'xray', solidEdges: true, depth: false, lineweights: false, silhouettes: false },
};

/**
 * View-dependent silhouettes of curved solids ("inverted hull"): back faces
 * pushed outward by a constant pixel width along their screen-space normal;
 * the front faces hide everything except a thin rim at the outline.
 */
const SILHOUETTE_VERTEX = `
uniform vec2 uResolution;
uniform float uWidth;
void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  vec2 d = (projectionMatrix * vec4(n, 0.0)).xy;
  float l = length(d);
  if (l > 1e-6) clip.xy += d / l * uWidth * 2.0 / uResolution * clip.w;
  gl_Position = clip;
}`;
const SILHOUETTE_FRAGMENT = `
uniform vec3 uColor;
void main() { gl_FragColor = vec4(uColor, 1.0); }`;

interface Chunk {
  key: string;
  /** "model" or a layout name. */
  space: string;
  origin: Vec3;
  handles: Set<Handle>;
  dirty: boolean;
  /** Edit-dirty (rebuild now) vs LOD-dirty (rebuild when budget allows). */
  urgent: boolean;
  lod: number;
  segs: number;
  box: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
  lines: THREE.Mesh | null;
  text: THREE.Mesh | null;
  fill: THREE.Mesh | null;
  images: THREE.Mesh[];
}

const BUILD_BUDGET_MS = 10;
const TARGET_PER_CHUNK = 1500;
const ORDER = { grid: 0, halo: 1, hover: 2, faces: 3, image: 3.1, fill: 3.2, lines: 4, text: 5, ghost: 6 };

const quadIndex = () => new THREE.BufferAttribute(new Uint16Array([0, 2, 1, 1, 2, 3]), 1);
const lineQuad = () => new THREE.BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3);
const textQuad = () => new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0]), 3);

const lineGeometry = (d: { f32: Float32Array; u8: Uint8Array; count: number }): THREE.InstancedBufferGeometry => {
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex(quadIndex());
  g.setAttribute('position', lineQuad());
  const fb = new THREE.InstancedInterleavedBuffer(d.f32, F32_STRIDE);
  g.setAttribute('iA', new THREE.InterleavedBufferAttribute(fb, 3, 0));
  g.setAttribute('iB', new THREE.InterleavedBufferAttribute(fb, 3, 3));
  g.setAttribute('iDist', new THREE.InterleavedBufferAttribute(fb, 1, 6));
  const ub = new THREE.InstancedInterleavedBuffer(d.u8, U8_STRIDE);
  g.setAttribute('iColor', new THREE.InterleavedBufferAttribute(ub, 4, 0, true));
  g.setAttribute('iMeta', new THREE.InterleavedBufferAttribute(ub, 4, 4, false));
  g.instanceCount = d.count;
  return g;
};

const textGeometry = (d: { f32: Float32Array; u8: Uint8Array; count: number }): THREE.InstancedBufferGeometry => {
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex(quadIndex());
  g.setAttribute('position', textQuad());
  const fb = new THREE.InstancedInterleavedBuffer(d.f32, TEXT_F32);
  g.setAttribute('iOrigin', new THREE.InterleavedBufferAttribute(fb, 3, 0));
  g.setAttribute('iAxes', new THREE.InterleavedBufferAttribute(fb, 4, 3));
  g.setAttribute('iUv', new THREE.InterleavedBufferAttribute(fb, 4, 7));
  const ub = new THREE.InstancedInterleavedBuffer(d.u8, TEXT_U8);
  g.setAttribute('iColor', new THREE.InterleavedBufferAttribute(ub, 4, 0, true));
  g.setAttribute('iMeta', new THREE.InterleavedBufferAttribute(ub, 4, 4, false));
  g.instanceCount = d.count;
  return g;
};

const fillGeometry = (d: { f32: Float32Array; u8: Uint8Array; count: number }): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  const fb = new THREE.InterleavedBuffer(d.f32, FILL_F32);
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(fb, 3, 0));
  g.setAttribute('aGrad', new THREE.InterleavedBufferAttribute(fb, 4, 3));
  const ub = new THREE.InterleavedBuffer(d.u8, FILL_U8);
  g.setAttribute('aColor1', new THREE.InterleavedBufferAttribute(ub, 4, 0, true));
  g.setAttribute('aColor2', new THREE.InterleavedBufferAttribute(ub, 4, 4, true));
  return g;
};

const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

const intersectRect = (a: Rect, b: Rect): Rect | null => {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) } : null;
};

export class CadRenderer {
  readonly gl: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private persp = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.2);
  private sun = new THREE.DirectionalLight(0xffffff, 2.2);

  private doc: CadDocument | null = null;
  private offDoc: (() => void) | null = null;
  private chunks = new Map<string, Chunk>();
  private entityChunk = new Map<Handle, Chunk>();
  /**
   * Model space as seen by viewports that freeze layers (VPLAYER): extra chunk
   * sets ("model#<layers>") that skip those layers, kept in step with edits.
   */
  private variants = new Map<string, { exclude: Set<string>; anno?: number; chunkOf: Map<Handle, Chunk> }>();
  /** Annotative objects in the drawing (viewports at other scales need their own chunk sets only when there are some). */
  private annoHandles = new Set<Handle>();
  private infinite = new Set<Handle>();
  private solids = new Map<Handle, THREE.Mesh>();
  private solidZ = new Map<Handle, [number, number]>();
  private dirtySolids = new Set<Handle>();
  private cellSize = 1000;
  private rechunkSuppressedUntil = 0;

  private builder = new SegmentBuilder();
  private fillBuilder = new FillBuilder();
  private fillMat: THREE.RawShaderMaterial;
  private imageTex = new ImageTextures();
  private atlas: GlyphAtlas;
  private atlasTex: THREE.CanvasTexture;
  private atlasVersion = -1;
  private textBuilder: TextBuilder;

  private shared: Record<string, THREE.IUniform>;
  private lineMat: THREE.RawShaderMaterial;
  private gridMat: THREE.RawShaderMaterial;
  private haloMat: THREE.RawShaderMaterial;
  private hoverMat: THREE.RawShaderMaterial;
  private ghostMat: THREE.RawShaderMaterial;
  private textMat: THREE.RawShaderMaterial;
  private faceMats = new Map<string, THREE.Material>();
  private faceGeoms = new Map<string, THREE.BufferGeometry>();

  private grid: { mesh: THREE.Mesh | null; key: string } = { mesh: null, key: '' };
  private inf: { mesh: THREE.Mesh | null; key: string } = { mesh: null, key: '' };
  private halo: { mesh: THREE.Mesh | null; handles: Handle[]; origin: Vec3; dirty: boolean } = { mesh: null, handles: [], origin: v3(0, 0, 0), dirty: false };
  private hoverB: { mesh: THREE.Mesh | null; handle: Handle | null; origin: Vec3; dirty: boolean } = { mesh: null, handle: null, origin: v3(0, 0, 0), dirty: false };
  private ghost: { mesh: THREE.Mesh | null; handles: Handle[]; origin: Vec3; m: Affine2 | null; dirty: boolean } = { mesh: null, handles: [], origin: v3(0, 0, 0), m: null, dirty: false };

  private width = 1;
  private height = 1;
  private viewKey = '';
  private viewChangedAt = 0;
  private lodCheckPending = false;
  private docVersion = 0;

  /** Frame statistics for the performance HUD / benchmarks. */
  stats = { chunks: 0, visibleChunks: 0, segments: 0, glyphs: 0, buildMs: 0, frameMs: 0 };

  constructor(canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: false, powerPreference: 'high-performance', stencil: true });
    this.gl.autoClear = false;
    this.gl.setClearColor(0x000000, 0);
    this.atlas = new GlyphAtlas();
    this.textBuilder = new TextBuilder(this.atlas);
    // Multiline text lays its runs out with this font's real advances.
    setTextMeasure((s) => this.atlas.measure(decodeText(s)) / this.atlas.capRatio);
    this.atlasTex = new THREE.CanvasTexture(this.atlas.canvas);
    this.atlasTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.atlasTex.anisotropy = 4;

    const pat = patternUniforms();
    this.shared = {
      uResolution: { value: new THREE.Vector2(1, 1) },
      uWidthScale: { value: 1 },
      uPointSize: { value: 3 },
      uPattern: { value: pat.data },
      uPeriod: { value: pat.periods },
      uLtScale: { value: 1 },
      uWorldPerPx: { value: 1 },
      uUseAlpha: { value: 0 },
      uInvert7: { value: 0 },
      uHideSolidEdges: { value: 0 },
    };
    this.lineMat = this.makeLineMaterial();
    this.gridMat = this.makeLineMaterial();
    this.haloMat = this.makeLineMaterial({ extra: 4, override: [0.36, 0.62, 1, 0.6] });
    this.hoverMat = this.makeLineMaterial({ extra: 2, override: [1, 1, 1, 0.35] });
    this.ghostMat = this.makeLineMaterial({ alpha: 0.6 });
    for (const m of [this.haloMat, this.hoverMat, this.ghostMat]) m.depthTest = false;
    this.textMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TEXT_VERTEX, fragmentShader: TEXT_FRAGMENT, transparent: true, depthWrite: false,
      uniforms: {
        uAtlas: { value: this.atlasTex }, uCell: { value: new THREE.Vector4(...GLYPH_CELL_EM) },
        uInvert7: this.shared.uInvert7!, uUseAlpha: this.shared.uUseAlpha!,
      },
    });
    this.fillMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FILL_VERTEX, fragmentShader: FILL_FRAGMENT, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uInvert7: this.shared.uInvert7!, uUseAlpha: this.shared.uUseAlpha!, uAlpha: { value: 1 } },
    });
    this.imageTex.onLoad = () => this.onNeedFrame();
    this.hemi.position.set(0, 0, 1); // CAD world is Z-up (three defaults to Y-up)
    this.scene.add(this.hemi, this.sun, this.sun.target);
  }

  private makeLineMaterial(o: { extra?: number; override?: [number, number, number, number]; alpha?: number } = {}): THREE.RawShaderMaterial {
    return new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT,
      transparent: true, depthWrite: false,
      uniforms: {
        ...this.shared,
        uExtraWidth: { value: o.extra ?? 0 },
        uOverride: { value: new THREE.Vector4(...(o.override ?? [0, 0, 0, 0])) },
        uAlpha: { value: o.alpha ?? 1 },
      },
    });
  }

  // ─── Document binding ─────────────────────────────────────────────────────

  setDocument(doc: CadDocument): void {
    this.offDoc?.();
    this.doc = doc;
    this.offDoc = doc.subscribe((ops) => this.onOps(ops));
    this.rechunkAll();
    this.halo.handles = []; this.halo.dirty = true;
    this.hoverB.handle = null; this.hoverB.dirty = true;
    this.ghost.handles = []; this.ghost.m = null; this.ghost.dirty = true;
  }

  /** Called whenever the renderer has more work queued (progressive builds). */
  onNeedFrame: () => void = () => {};

  private isVisible(e: CadEntity): boolean { return this.doc!.layerVisible(e); }

  private chunkKey(space: string, x: number, y: number): string {
    return `${space}|${Math.floor(x / this.cellSize)},${Math.floor(y / this.cellSize)}`;
  }

  private place(e: CadEntity): void {
    if (e.type === 'RAY' || e.type === 'XLINE') { if ((e.space ?? 'model') === 'model') { this.infinite.add(e.handle); this.inf.key = ''; } return; }
    const space = e.space ?? 'model';
    if (e.anno) this.annoHandles.add(e.handle);
    this.entityChunk.set(e.handle, this.placeIn(space, e));
    if (space === 'model' && e.type !== '3DSOLID') for (const [k, v] of this.variants) v.chunkOf.set(e.handle, this.placeIn(k, e));
    if (e.type === '3DSOLID') this.dirtySolids.add(e.handle);
  }

  private placeIn(space: string, e: CadEntity): Chunk {
    const b = this.doc!.index.bboxOf(e.handle) ?? entityBBox(e);
    const key = this.chunkKey(space, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
    let c = this.chunks.get(key);
    if (!c) {
      const [ix, iy] = key.slice(key.lastIndexOf('|') + 1).split(',').map(Number) as [number, number];
      c = {
        key, space, origin: v3((ix + 0.5) * this.cellSize, (iy + 0.5) * this.cellSize, 0), handles: new Set(), dirty: true, urgent: true,
        lod: 1, segs: 0, box: { minX: Infinity, minY: Infinity, minZ: 0, maxX: -Infinity, maxY: -Infinity, maxZ: 0 }, lines: null, text: null, fill: null, images: [],
      };
      this.chunks.set(key, c);
    }
    c.handles.add(e.handle);
    c.dirty = c.urgent = true;
    return c;
  }

  /** The chunk set a viewport draws from: plain model space, or a variant without its frozen layers. */
  private variantSpace(frozen: string[] | undefined, anno?: number): string {
    const k = anno !== undefined && this.annoHandles.size && !sameScale(anno, annoScale(this.doc!)) ? anno : undefined;
    if (!frozen?.length && k === undefined) return 'model';
    const key = `model#${[...(frozen ?? [])].sort().join('\u0001')}${k !== undefined ? `@${k}` : ''}`;
    if (!this.variants.has(key)) {
      const v = { exclude: new Set(frozen), ...(k !== undefined && { anno: k }), chunkOf: new Map<Handle, Chunk>() };
      this.variants.set(key, v);
      for (const e of this.doc!.entities.values()) {
        if ((e.space ?? 'model') === 'model' && e.type !== 'RAY' && e.type !== 'XLINE' && e.type !== '3DSOLID') v.chunkOf.set(e.handle, this.placeIn(key, e));
      }
    }
    return key;
  }

  /** Drop variant chunk sets no viewport on screen uses. */
  private pruneVariants(used: Set<string>): void {
    for (const k of [...this.variants.keys()]) {
      if (used.has(k)) continue;
      this.variants.delete(k);
      for (const c of [...this.chunks.values()]) if (c.space === k) { this.disposeChunk(c); this.chunks.delete(c.key); }
    }
  }

  private unplace(h: Handle): void {
    this.annoHandles.delete(h);
    if (this.infinite.delete(h)) { this.inf.key = ''; return; }
    const c = this.entityChunk.get(h);
    if (c) { c.handles.delete(h); c.dirty = c.urgent = true; this.entityChunk.delete(h); }
    for (const v of this.variants.values()) {
      const vc = v.chunkOf.get(h);
      if (vc) { vc.handles.delete(h); vc.dirty = vc.urgent = true; v.chunkOf.delete(h); }
    }
    if (this.solidZ.delete(h) || this.solids.has(h)) this.dirtySolids.add(h);
  }

  private onOps(ops: readonly DocOp[]): void {
    this.docVersion++;
    let all = false;
    const touched = new Set<Handle>();
    for (const op of ops) {
      switch (op.op) {
        case 'entity.create': this.place(op.entity); touched.add(op.entity.handle); break;
        case 'entity.delete': this.unplace(op.entity.handle); touched.add(op.entity.handle); break;
        case 'entity.modify': this.unplace(op.before.handle); this.place(op.after); touched.add(op.after.handle); break;
        case 'layer.create': case 'layer.modify': case 'layer.delete': all = true; break;
        case 'sysvar.set':
          if (op.name === 'ISOLINES' || op.name === 'ATTMODE' || op.name === 'IMAGEFRAME' || op.name.startsWith('_IMG_') || op.name === 'CANNOSCALE' || op.name === 'ANNOALLVISIBLE' || op.name === 'INSUNITS') all = true;
          if (op.name === 'UCSORG' || op.name === 'UCSANG' || op.name === 'GRIDMODE') this.grid.key = '';
          break;
      }
    }
    if (all) {
      for (const c of this.chunks.values()) c.dirty = c.urgent = true;
      for (const h of this.solids.keys()) this.dirtySolids.add(h);
      this.inf.key = '';
    }
    if (all || this.halo.handles.some((h) => touched.has(h))) this.halo.dirty = true;
    if (this.hoverB.handle && (all || touched.has(this.hoverB.handle))) this.hoverB.dirty = true;
    if (all || this.ghost.handles.some((h) => touched.has(h))) this.ghost.dirty = true;
    this.maybeRechunk();
    this.onNeedFrame();
  }

  private maybeRechunk(): void {
    const n = this.doc!.entities.size;
    if (n < this.rechunkSuppressedUntil) return;
    let biggest = 0;
    for (const c of this.chunks.values()) biggest = Math.max(biggest, c.handles.size);
    if (this.chunks.size > 4000 || (biggest > TARGET_PER_CHUNK * 20 && this.chunks.size < 500)) {
      this.rechunkAll();
      this.rechunkSuppressedUntil = n * 2; // avoid thrashing on pathological layouts
    }
  }

  private disposeChunk(c: Chunk): void {
    for (const m of [c.lines, c.text, c.fill, ...c.images]) if (m) { this.scene.remove(m); m.geometry.dispose(); }
    c.lines = c.text = c.fill = null;
    c.images = [];
  }

  private rechunkAll(): void {
    for (const c of this.chunks.values()) this.disposeChunk(c);
    this.chunks.clear();
    this.entityChunk.clear();
    this.variants.clear();
    this.infinite.clear();
    for (const m of this.solids.values()) this.scene.remove(m);
    this.solids.clear();
    this.solidZ.clear();
    this.extCache = null;
    const doc = this.doc!;
    const ext = doc.index.extents();
    const n = doc.entities.size;
    if (!ext || n <= TARGET_PER_CHUNK * 2) {
      this.cellSize = ext ? Math.max(ext.maxX - ext.minX, ext.maxY - ext.minY, 1) * 4 : 1e4;
    } else {
      const w = Math.max(ext.maxX - ext.minX, 1e-6), h = Math.max(ext.maxY - ext.minY, 1e-6);
      const area = Math.max(w * h, Math.max(w, h) ** 2 / 64);
      this.cellSize = Math.max(Math.sqrt(area / (n / TARGET_PER_CHUNK)), 1e-6);
    }
    for (const e of doc.entities.values()) this.place(e);
    this.inf.key = '';
    this.grid.key = '';
  }

  // ─── Highlight / hover / ghost ────────────────────────────────────────────

  setHighlight(handles: Handle[]): void {
    if (handles.length === this.halo.handles.length && handles.every((h, i) => h === this.halo.handles[i])) return;
    this.halo.handles = handles; this.halo.dirty = true;
  }

  setHover(h: Handle | null): void {
    if (h === this.hoverB.handle) return;
    this.hoverB.handle = h; this.hoverB.dirty = true;
  }

  /** Transformed preview of entities (MOVE/COPY/ROTATE/SCALE/MIRROR rubber-banding). */
  setGhost(handles: Handle[], m: Affine2 | null): void {
    const same = handles.length === this.ghost.handles.length && handles.every((h, i) => h === this.ghost.handles[i]);
    if (!same) { this.ghost.handles = handles; this.ghost.dirty = true; }
    this.ghost.m = m;
  }

  private buildBatch(handles: Iterable<Handle>, lod: number, screenDash: boolean): { data: ReturnType<SegmentBuilder['finish']>; origin: Vec3 } | null {
    const doc = this.doc!;
    const es: CadEntity[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const h of handles) {
      const e = doc.entities.get(h);
      if (!e || !this.isVisible(e)) continue;
      es.push(e);
      const b = doc.index.bboxOf(h);
      if (b && Number.isFinite(b.minX) && Math.abs(b.minX) < 1e11) {
        minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
      }
    }
    if (!es.length) return null;
    const origin = Number.isFinite(minX) ? v3((minX + maxX) / 2, (minY + maxY) / 2, 0) : v3(0, 0, 0);
    const b = new SegmentBuilder(origin.x, origin.y, origin.z, 64);
    const ctx = { layers: doc.layers, lod, isolines: (doc.sysvars.ISOLINES as number) ?? 4, unit: patternUnit(doc.sysvars.INSUNITS) };
    for (const e of es) {
      if (e.type === 'RAY' || e.type === 'XLINE') {
        // Previews of infinite lines: a long finite stand-in around the entity's base.
        const r = lod * 4000;
        const l = Math.hypot(e.dir.x, e.dir.y) || 1, dx = e.dir.x / l, dy = e.dir.y / l;
        b.seg(e.base.x - (e.type === 'XLINE' ? dx * r : 0), e.base.y - (e.type === 'XLINE' ? dy * r : 0), 0, e.base.x + dx * r, e.base.y + dy * r, 0, 0);
      } else for (const leaf of leafEntities(e)) {
        tessellateEntity(leaf, b, ctx);
        if (leaf.type === 'HATCH') hatchOutline(leaf, b);
        if (leaf.type === 'TEXT') {
          // Selection shows the text's box.
          const tb = entityBBox(leaf);
          b.polyline([tb.minX, tb.minY, 0, tb.maxX, tb.minY, 0, tb.maxX, tb.maxY, 0, tb.minX, tb.maxY, 0], true);
        }
      }
    }
    if (screenDash) for (let i = 0; i < b.count; i++) b.u8[i * U8_STRIDE + 5] = LT_SCREEN_DASH;
    return { data: b.finish(), origin };
  }

  private refreshBatch(slot: { mesh: THREE.Mesh | null; origin: Vec3 }, handles: Iterable<Handle>, lod: number, mat: THREE.Material, order: number, dash = false): void {
    if (slot.mesh) { this.scene.remove(slot.mesh); slot.mesh.geometry.dispose(); slot.mesh = null; }
    const r = this.buildBatch(handles, lod, dash);
    if (!r) return;
    slot.origin = r.origin;
    slot.mesh = this.addMesh(lineGeometry(r.data), mat, order);
  }

  private addMesh(g: THREE.BufferGeometry, mat: THREE.Material, order: number): THREE.Mesh {
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.renderOrder = order;
    this.scene.add(m);
    return m;
  }

  // ─── Chunk building ───────────────────────────────────────────────────────

  private rebuildChunk(c: Chunk, lod: number): void {
    const doc = this.doc!;
    const b = this.builder, tb = this.textBuilder, fb = this.fillBuilder;
    b.reset(c.origin.x, c.origin.y, c.origin.z);
    tb.reset(c.origin.x, c.origin.y, c.origin.z);
    fb.reset(c.origin.x, c.origin.y);
    const ctx = { layers: doc.layers, lod, isolines: (doc.sysvars.ISOLINES as number) ?? 4, unit: patternUnit(doc.sysvars.INSUNITS) };
    const box = { minX: Infinity, minY: Infinity, minZ: 0, maxX: -Infinity, maxY: -Infinity, maxZ: 0 };
    const variant = this.variants.get(c.space);
    const exclude = variant?.exclude;
    // Model space shows annotative objects at the current annotation scale; a viewport variant at its own.
    const modelish = c.space === 'model' || c.space.startsWith('model#');
    const annoK = variant?.anno ?? annoScale(doc);
    const frames = imageFrameMode(doc) !== 0;
    const images: [THREE.BufferGeometry, THREE.Material][] = [];
    for (const h of c.handles) {
      let e = doc.entities.get(h);
      if (!e) continue;
      let bb = doc.index.bboxOf(h);
      if (e.anno && modelish) {
        const r = annoVisible(doc, e, annoK);
        if (!r) continue;
        if (r !== e) { e = r; bb = entityBBox(r); }
      }
      if (bb) {
        box.minX = Math.min(box.minX, bb.minX); box.minY = Math.min(box.minY, bb.minY);
        box.maxX = Math.max(box.maxX, bb.maxX); box.maxY = Math.max(box.maxY, bb.maxY);
      }
      if (e.type === '3DSOLID') {
        const z = entityZRange(e, ctx.isolines);
        this.solidZ.set(h, z);
        this.extCache = null;
        box.minZ = Math.min(box.minZ, z[0]); box.maxZ = Math.max(box.maxZ, z[1]);
      }
      if (!this.isVisible(e) || exclude?.has(e.layer)) continue;
      // Block references draw their contents (nested ones too); each piece obeys its own layer.
      for (const leaf of leafEntities(e)) {
        if (leaf !== e && (!this.isVisible(leaf) || exclude?.has(leaf.layer))) continue;
        if (isImage(leaf)) {
          const data = imageData(doc, leaf.image.id);
          const g = data && imageGeometry(leaf, c.origin.x, c.origin.y);
          if (g) images.push([g, this.imageTex.material(leaf.image.id, data.data, leaf.image.fade)]);
          if (!frames && data) continue;
        }
        tessellateEntity(leaf, b, ctx);
        if (hasFill(leaf)) fillEntity(fb, leaf, doc.layers, lod);
        if (leaf.type === 'TEXT' && leaf.height / lod >= 2) tb.add(leaf, doc.layers);
      }
    }
    this.disposeChunk(c);
    c.images = images.map(([g, m]) => this.addMesh(g, m, ORDER.image));
    if (fb.count) c.fill = this.addMesh(fillGeometry(fb.finish()), this.fillMat, ORDER.fill);
    if (b.count) c.lines = this.addMesh(lineGeometry(b.finish()), this.lineMat, ORDER.lines);
    if (tb.count) c.text = this.addMesh(textGeometry(tb.finish()), this.textMat, ORDER.text);
    c.box = box;
    c.segs = b.count;
    c.lod = lod;
    c.dirty = c.urgent = false;
    if (c.handles.size === 0) this.chunks.delete(c.key);
  }

  private chunkOnScreen(c: Chunk, view: View3): boolean {
    const b = c.box;
    if (!(b.minX <= b.maxX)) return false;
    if (view.isPlan) {
      const r = view.viewRadius, t = view.target;
      return b.maxX >= t.x - r && b.minX <= t.x + r && b.maxY >= t.y - r && b.minY <= t.y + r;
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, any = false;
    for (const x of [b.minX, b.maxX]) for (const y of [b.minY, b.maxY]) for (const z of [b.minZ, b.maxZ]) {
      const s = view.worldToScreen(v3(x, y, z));
      if (!s.visible) { any = true; x0 = -Infinity; x1 = Infinity; y0 = -Infinity; y1 = Infinity; continue; }
      any = true;
      x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
    }
    return any && x1 >= 0 && x0 <= view.width && y1 >= 0 && y0 <= view.height;
  }

  /** Rebuild dirty chunks: urgent ones always, the rest within the frame budget. Returns true if work remains. */
  private buildDirty(view: View3, space = 'model'): boolean {
    const t0 = performance.now();
    const lod = view.scale;
    const queue = [...this.chunks.values()].filter((c) => c.dirty && c.space === space);
    if (!queue.length) return false;
    queue.sort((a, b) => Number(b.urgent) - Number(a.urgent) || Number(this.chunkOnScreen(b, view)) - Number(this.chunkOnScreen(a, view)));
    let i = 0;
    for (; i < queue.length; i++) {
      const c = queue[i]!;
      if (!c.urgent && i > 0 && performance.now() - t0 > BUILD_BUDGET_MS) break;
      // First load of a big drawing: keep frames flowing while chunks stream in.
      if (c.urgent && i > 0 && performance.now() - t0 > BUILD_BUDGET_MS * 3) break;
      this.rebuildChunk(c, lod);
    }
    this.stats.buildMs = performance.now() - t0;
    return i < queue.length;
  }

  /** Idle LOD pass: re-tessellate visible chunks whose curves are now too coarse or too dense. */
  private checkLod(view: View3, space = 'model'): void {
    const lod = view.scale;
    for (const c of this.chunks.values()) {
      if (c.space !== space || c.dirty || !this.chunkOnScreen(c, view)) continue;
      const ratio = c.lod / lod;
      if (ratio > 2 || (ratio < 0.25 && c.segs > 2000)) c.dirty = true;
    }
  }

  // ─── Solids (faces) ───────────────────────────────────────────────────────

  private faceMaterial(mode: FaceMode, rgb: [number, number, number], aci7: boolean): THREE.Material {
    const key = `${mode}:${rgb.join(',')}:${aci7}`;
    let m = this.faceMats.get(key);
    if (m) return m;
    const color = new THREE.Color().setRGB(...(aci7 ? [0.86, 0.87, 0.89] as [number, number, number] : rgb.map((v) => v / 255) as [number, number, number]), THREE.SRGBColorSpace);
    const common = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2, side: THREE.FrontSide };
    switch (mode) {
      case 'depth': m = new THREE.MeshBasicMaterial({ ...common, colorWrite: false }); break;
      case 'phong': m = new THREE.MeshPhongMaterial({ ...common, color, shininess: 40, specular: 0x222222 }); break;
      case 'gooch': m = new THREE.MeshLambertMaterial({ ...common, color: color.clone().lerp(new THREE.Color(0xffffff), 0.15) }); break;
      case 'pbr': m = new THREE.MeshStandardMaterial({ ...common, color, roughness: 0.45, metalness: 0.15 }); break;
      case 'xray': m = new THREE.MeshLambertMaterial({ ...common, color, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }); break;
      default: m = new THREE.MeshBasicMaterial({ visible: false });
    }
    this.faceMats.set(key, m);
    return m;
  }

  private faceGeometry(shape: SolidShape): THREE.BufferGeometry {
    const key = JSON.stringify(shape);
    let g = this.faceGeoms.get(key);
    if (g) return g;
    const m = solidMesh(shape, { segments: 48, isolines: 0 });
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(m.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(m.normals, 3));
    g.setIndex(m.indices);
    if (this.faceGeoms.size > 2000) { for (const old of this.faceGeoms.values()) old.dispose(); this.faceGeoms.clear(); }
    this.faceGeoms.set(key, g);
    return g;
  }

  private silhouetteMaterial(rgb: [number, number, number], aci7: boolean): THREE.Material {
    const key = `sil:${rgb.join(',')}:${aci7}`;
    let m = this.faceMats.get(key);
    if (m) return m;
    const color = aci7 ? new THREE.Color(1, 1, 1) : new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
    m = new THREE.ShaderMaterial({
      vertexShader: SILHOUETTE_VERTEX, fragmentShader: SILHOUETTE_FRAGMENT, side: THREE.BackSide,
      uniforms: { uResolution: this.shared.uResolution!, uWidth: { value: 1.25 }, uColor: { value: color } },
    });
    this.faceMats.set(key, m);
    return m;
  }

  private syncSolids(build: boolean): void {
    const doc = this.doc!;
    if (build !== this.facesBuilt) {
      this.facesBuilt = build;
      for (const m of this.solids.values()) this.scene.remove(m);
      this.solids.clear();
      if (build) for (const e of doc.entities.values()) if (e.type === '3DSOLID') this.dirtySolids.add(e.handle);
    }
    if (!build) { this.dirtySolids.clear(); return; }
    for (const h of this.dirtySolids) {
      const old = this.solids.get(h);
      if (old) { this.scene.remove(old); this.solids.delete(h); }
      const e = doc.entities.get(h);
      if (!e || e.type !== '3DSOLID' || !this.isVisible(e) || (e.space ?? 'model') !== 'model') continue;
      const c = effectiveColor(e, doc.layers);
      // Open mesh surfaces (REVSURF of an open profile) are seen from both sides.
      const open = e.shape.kind === 'SUBD' && !isClosedCage(e.shape);
      const mesh = this.addMesh(this.faceGeometry(e.shape), this.faceMaterial('phong', colorRgb(c), isAci7(c)), ORDER.faces);
      mesh.userData.solid = e;
      mesh.userData.look = { rgb: colorRgb(c), aci7: isAci7(c), open };
      const faceted = e.shape.kind === 'BOX' || e.shape.kind === 'WEDGE' || e.shape.kind === 'PYRAMID' || e.shape.kind === 'PRISM' || (e.shape.kind === 'SUBD' && e.shape.level === 0);
      if (!faceted && !open) {
        const hull = new THREE.Mesh(mesh.geometry, this.silhouetteMaterial(colorRgb(c), isAci7(c)));
        hull.matrixAutoUpdate = false;
        hull.frustumCulled = false;
        hull.renderOrder = ORDER.faces + 0.5;
        mesh.add(hull);
      }
      this.solids.set(h, mesh);
    }
    this.dirtySolids.clear();
  }

  private facesBuilt = false;

  /** Give every solid the faces of one pass's visual style (or hide them). */
  private applyFaceStyle(mode: FaceMode, silhouettes: boolean): void {
    for (const mesh of this.solids.values()) {
      if (mode === 'none') { mesh.visible = false; continue; }
      const look = mesh.userData.look as { rgb: [number, number, number]; aci7: boolean; open: boolean };
      let mat = this.faceMaterial(mode, look.rgb, look.aci7);
      if (look.open) {
        const k = `${mode}|${look.rgb.join(',')}|${look.aci7}|double`;
        let dm = this.faceMats.get(k);
        if (!dm) { dm = mat.clone(); dm.side = THREE.DoubleSide; this.faceMats.set(k, dm); }
        mat = dm;
      }
      (mesh as THREE.Mesh).material = mat;
      for (const ch of mesh.children) ch.visible = silhouettes;
    }
  }

  /** Line, text and lighting settings of one pass's visual style. */
  private applyPassStyle(st: (typeof STYLES)[VisualStyleName], p: FrameParams): void {
    const s = this.shared;
    s.uWidthScale!.value = p.lwDisplay && st.lineweights ? 1 : 0;
    s.uHideSolidEdges!.value = st.solidEdges ? 0 : 1;
    for (const m of [this.lineMat, this.gridMat, this.textMat, this.fillMat]) m.depthTest = st.depth;
    const gooch = st.faces === 'gooch';
    this.hemi.color.set(gooch ? 0xfff0d0 : 0xffffff);
    this.hemi.groundColor.set(gooch ? 0x56688a : 0x555555);
    this.hemi.intensity = gooch ? 1.6 : st.faces === 'pbr' ? 1.1 : 1.0;
    this.sun.intensity = gooch ? 1.2 : 2.2;
  }

  // ─── Dynamic batches ──────────────────────────────────────────────────────

  private buildGrid(view: View3, ucs: Ucs, depth: boolean): void {
    const key = `${this.viewKey}|${ucs.origin.x},${ucs.origin.y},${ucs.angle}|${depth}`;
    if (key === this.grid.key && this.grid.mesh) return;
    this.grid.key = key;
    if (this.grid.mesh) { this.scene.remove(this.grid.mesh); this.grid.mesh.geometry.dispose(); this.grid.mesh = null; }
    const scale = view.scale;
    let step = 10 ** Math.ceil(Math.log10(scale * 10));
    if (step / scale > 50) step /= 5;
    // Visible region in UCS coordinates.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    if (view.isPlan) {
      for (const [sx, sy] of [[0, 0], [view.width, 0], [0, view.height], [view.width, view.height]] as const) {
        const u = worldToUcs(ucs, view.screenToPlane(sx, sy));
        x0 = Math.min(x0, u.x); x1 = Math.max(x1, u.x); y0 = Math.min(y0, u.y); y1 = Math.max(y1, u.y);
      }
    } else {
      const c = worldToUcs(ucs, { x: view.target.x, y: view.target.y });
      const r = view.viewRadius * 2.5;
      x0 = c.x - r; x1 = c.x + r; y0 = c.y - r; y1 = c.y + r;
    }
    while ((x1 - x0) / step > 400 || (y1 - y0) / step > 400) step *= 5;
    const o = view.target;
    const b = new SegmentBuilder(o.x, o.y, 0, 512);
    b.w = 10; b.lt = 0; b.flags = 0;
    const line = (a: Vec2, c: Vec2) => { const p = ucsToWorld(ucs, a), q = ucsToWorld(ucs, c); b.seg(p.x, p.y, 0, q.x, q.y, 0, 0); };
    for (const major of [false, true]) {
      const s = major ? step * 5 : step;
      [b.r, b.g, b.b, b.a] = major ? [120, 135, 150, 56] : [120, 135, 150, 26];
      for (let x = Math.ceil(x0 / s) * s; x <= x1; x += s) {
        if (!major && Math.abs(Math.round(x / step) % 5) === 0) continue;
        if (Math.abs(x) < step * 1e-6) continue;
        line({ x, y: y0 }, { x, y: y1 });
      }
      for (let y = Math.ceil(y0 / s) * s; y <= y1; y += s) {
        if (!major && Math.abs(Math.round(y / step) % 5) === 0) continue;
        if (Math.abs(y) < step * 1e-6) continue;
        line({ x: x0, y }, { x: x1, y });
      }
    }
    // Axes through the UCS origin (X red, Y green), like AutoCAD's grid axis lines.
    [b.r, b.g, b.b, b.a] = [220, 80, 80, 150];
    if (y0 <= 0 && y1 >= 0) line({ x: Math.max(0, x0), y: 0 }, { x: Math.max(0, x1), y: 0 });
    [b.r, b.g, b.b, b.a] = [80, 200, 110, 150];
    if (x0 <= 0 && x1 >= 0) line({ x: 0, y: Math.max(0, y0) }, { x: 0, y: Math.max(0, y1) });
    this.grid.mesh = this.addMesh(lineGeometry(b.finish()), this.gridMat, ORDER.grid);
    this.grid.mesh.userData.origin = v3(o.x, o.y, 0);
  }

  /** RAY / XLINE clipped to a sphere around the view each time the view changes. */
  private buildInfinite(view: View3): void {
    const key = `${this.viewKey}|${this.docVersion}`;
    if (key === this.inf.key) return;
    this.inf.key = key;
    if (this.inf.mesh) { this.scene.remove(this.inf.mesh); this.inf.mesh.geometry.dispose(); this.inf.mesh = null; }
    if (!this.infinite.size) return;
    const doc = this.doc!, t = view.target;
    const R = view.viewRadius * 4 + Math.abs(t.z);
    const b = new SegmentBuilder(t.x, t.y, 0, 64);
    for (const h of this.infinite) {
      const e = doc.entities.get(h);
      if (!e || (e.type !== 'RAY' && e.type !== 'XLINE') || !this.isVisible(e)) continue;
      tessellateEntity(e, b, { layers: doc.layers, lod: 1, isolines: 0 }); // loads style only
      const l = Math.hypot(e.dir.x, e.dir.y) || 1, dx = e.dir.x / l, dy = e.dir.y / l;
      const tc = (t.x - e.base.x) * dx + (t.y - e.base.y) * dy;
      let a = tc - R;
      const c = tc + R;
      if (e.type === 'RAY') { if (c <= 0) continue; a = Math.max(a, 0); }
      // Distance origin at the base point keeps linetype dashes anchored while panning.
      b.seg(e.base.x + dx * a, e.base.y + dy * a, 0, e.base.x + dx * c, e.base.y + dy * c, 0, a);
    }
    if (b.count) this.inf.mesh = this.addMesh(lineGeometry(b.finish()), this.lineMat, ORDER.lines);
    if (this.inf.mesh) this.inf.mesh.userData.origin = v3(t.x, t.y, 0);
  }

  // ─── Frame ────────────────────────────────────────────────────────────────

  setSize(w: number, h: number, dpr: number): void {
    this.width = w; this.height = h;
    this.gl.setPixelRatio(dpr);
    this.gl.setSize(w, h, false);
  }

  /** Scene radius around the view target (for camera near/far). */
  private sceneRadius(view: View3): number {
    const ext = this.extents3();
    let r = view.viewRadius * 3;
    if (ext) {
      for (const x of [ext.min.x, ext.max.x]) for (const y of [ext.min.y, ext.max.y]) for (const z of [ext.min.z, ext.max.z]) {
        r = Math.max(r, Math.hypot(x - view.target.x, y - view.target.y, z - view.target.z));
      }
    }
    return r;
  }

  // Non-rectangular viewports: the outline is written to the stencil buffer and the pass drawn only inside it.
  private maskScene = new THREE.Scene();
  private maskCam = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
  private maskMat = new THREE.MeshBasicMaterial({
    colorWrite: false, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilRef: 1, stencilZPass: THREE.ReplaceStencilOp,
  });

  private renderClipped(outline: { x: number; y: number }[], cam: THREE.Camera): void {
    const gl = this.gl, W = this.width, H = this.height;
    const tris = THREE.ShapeUtils.triangulateShape(outline.map((p) => new THREE.Vector2(p.x, p.y)), []);
    const pos = new Float32Array(tris.length * 9);
    tris.forEach((t, i) => t.forEach((k, j) => { const p = outline[k]!; pos.set([p.x, p.y, 0], i * 9 + j * 3); }));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mask = new THREE.Mesh(geo, this.maskMat);
    mask.frustumCulled = false;
    this.maskScene.add(mask);
    Object.assign(this.maskCam, { left: 0, right: W, top: 0, bottom: H });
    this.maskCam.updateProjectionMatrix();
    gl.clear(false, false, true);
    gl.render(this.maskScene, this.maskCam);
    this.maskScene.remove(mask);
    geo.dispose();
    const mats = new Set<THREE.Material>();
    this.scene.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const x of Array.isArray(m) ? m : [m]) mats.add(x); });
    for (const m of mats) Object.assign(m, { stencilWrite: true, stencilFunc: THREE.EqualStencilFunc, stencilRef: 1, stencilZPass: THREE.KeepStencilOp, stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp });
    try { gl.render(this.scene, cam); } finally { for (const m of mats) m.stencilWrite = false; }
  }

  private setupCamera(view: View3, w: number, h: number): THREE.Camera {
    const R = this.sceneRadius(view);
    const b = view.back;
    if (view.perspective) {
      const D = view.eyeDistance;
      const cam = this.persp;
      cam.fov = (view.fov * 180) / Math.PI;
      cam.aspect = w / Math.max(h, 1);
      cam.near = Math.max(D * 1e-3, D - R);
      cam.far = D + R + D;
      cam.position.set(b.x * D, b.y * D, b.z * D);
      cam.quaternion.set(view.q.x, view.q.y, view.q.z, view.q.w);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      return cam;
    }
    const cam = this.ortho;
    const hw = (w / 2) * view.scale, hh = (h / 2) * view.scale;
    cam.left = -hw; cam.right = hw; cam.top = hh; cam.bottom = -hh;
    const D = R * 2;
    cam.near = D - R * 1.5;
    cam.far = D + R * 1.5;
    cam.position.set(b.x * D, b.y * D, b.z * D);
    cam.quaternion.set(view.q.x, view.q.y, view.q.z, view.q.w);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    return cam;
  }

  private place3(m: THREE.Object3D, origin: Vec3, target: Vec3): void {
    m.matrix.makeTranslation(origin.x - target.x, origin.y - target.y, origin.z - target.z);
    m.matrixWorldNeedsUpdate = true;
  }

  /** Draw a frame. Returns true when more work is queued (call again next frame). */
  render(p: FrameParams): boolean {
    if (!this.doc) return false;
    const t0 = performance.now();
    const L = p.layout;
    // The view whose zoom drives model-chunk LOD: the main view, or the first viewport on a sheet.
    const lodView = L ? (typeof L.active === 'number' ? L.viewports[L.active]!.view : L.viewports[0]?.view ?? L.paperView) : p.view;
    const st = STYLES[L ? '2dwireframe' : p.style];
    // Faces are built when any pass shades them; each pass then picks its own look.
    const passStyles = L ? L.viewports.map((vp) => STYLES[vp.style ?? '2dwireframe']) : [st];
    const q = lodView.q;
    const key = `${lodView.target.x},${lodView.target.y},${lodView.target.z},${q.x},${q.y},${q.z},${q.w},${lodView.scale},${lodView.width},${lodView.height},${lodView.perspective}`;
    if (key !== this.viewKey) { this.viewKey = key; this.viewChangedAt = t0; this.lodCheckPending = true; }
    const vpSpaces = L ? L.viewports.map((vp) => this.variantSpace(vp.frozen, vp.annoScale)) : [];
    this.pruneVariants(new Set(vpSpaces));
    const variantViews = new Map<string, View3>();
    vpSpaces.forEach((k, i) => { if (k !== 'model' && !variantViews.has(k)) variantViews.set(k, L!.viewports[i]!.view); });
    if (this.lodCheckPending && t0 - this.viewChangedAt > 150) {
      this.lodCheckPending = false;
      this.checkLod(lodView);
      if (L) this.checkLod(L.paperView, L.space);
      for (const [k, v] of variantViews) this.checkLod(v, k);
    }

    let pending = (!L || vpSpaces.includes('model')) ? this.buildDirty(lodView) : false;
    if (L) pending = this.buildDirty(L.paperView, L.space) || pending;
    for (const [k, v] of variantViews) pending = this.buildDirty(v, k) || pending;
    this.syncSolids(passStyles.some((x) => x.faces !== 'none'));
    if (this.atlas.version !== this.atlasVersion) { this.atlasVersion = this.atlas.version; this.atlasTex.needsUpdate = true; }

    // Overlays are built for the pass that shows them.
    const overlayView = !L ? p.view : L.active === 'paper' ? L.paperView : L.viewports[L.active]!.view;
    const lod = overlayView.scale;
    if (this.halo.dirty) { this.halo.dirty = false; this.refreshBatch(this.halo, this.halo.handles, lod, this.haloMat, ORDER.halo); }
    if (this.hoverB.dirty) { this.hoverB.dirty = false; this.refreshBatch(this.hoverB, this.hoverB.handle ? [this.hoverB.handle] : [], lod, this.hoverMat, ORDER.hover); }
    if (this.ghost.dirty) { this.ghost.dirty = false; this.refreshBatch(this.ghost, this.ghost.handles, lod, this.ghostMat, ORDER.ghost); }

    const s = this.shared;
    s.uUseAlpha!.value = p.transparency ? 1 : 0;
    s.uLtScale!.value = (this.doc.sysvars.LTSCALE as number) || 1;
    s.uInvert7!.value = L ? 1 : 0;
    this.applyPassStyle(st, p);
    // Lights follow the camera (key light from the upper left, like a viewer's headlamp).
    const aimSun = (v: View3) => {
      const r = v.right, u = v.up, b = v.back;
      this.sun.position.set(b.x * 2 + u.x * 1.5 - r.x, b.y * 2 + u.y * 1.5 - r.y, b.z * 2 + u.z * 1.5 - r.z);
      this.sun.target.position.set(0, 0, 0);
      this.sun.updateMatrixWorld(); this.sun.target.updateMatrixWorld();
    };
    aimSun(p.view);

    const gl = this.gl;
    const W = this.width, H = this.height;
    s.uResolution!.value.set(W, H);
    gl.setScissorTest(false);
    gl.setViewport(0, 0, W, H);
    this.stats.visibleChunks = 0; this.stats.segments = 0; this.stats.glyphs = 0;

    if (!L) {
      gl.setClearColor(0x000000, 0);
      gl.clear(true, true, false);
      this.preparePass(p.view, 'model', true, p.grid, p.ucs, st.depth);
      this.applyFaceStyle(st.faces, st.silhouettes);
      gl.render(this.scene, this.setupCamera(p.view, W, H));
    } else {
      const scissor = (rect: Rect) => {
        gl.setScissorTest(true);
        gl.setScissor(rect.x, H - rect.y - rect.h, rect.w, rect.h);
      };
      const fill = (rect: Rect, color: number) => { scissor(rect); gl.setClearColor(color, 1); gl.clear(true, true, false); };
      gl.setClearColor(0x3a4048, 1);
      gl.clear(true, true, false);
      fill(L.shadow, 0x1d2126);
      fill(L.sheet, 0xffffff);
      gl.setScissorTest(false);
      L.viewports.forEach((vp, i) => {
        const c = intersectRect(vp.clip, L.sheet);
        if (!c) return;
        scissor(c);
        gl.clear(false, true, false);
        const vst = passStyles[i]!;
        this.applyPassStyle(vst, p);
        aimSun(vp.view);
        this.preparePass(vp.view, vpSpaces[i]!, L.active === i, false, p.ucs, vst.depth);
        this.applyFaceStyle(vst.faces, vst.silhouettes);
        if (vp.outline && vp.outline.length >= 3) this.renderClipped(vp.outline, this.setupCamera(vp.view, W, H));
        else gl.render(this.scene, this.setupCamera(vp.view, W, H));
      });
      gl.setScissorTest(false);
      gl.clear(false, true, false);
      this.applyPassStyle(st, p);
      this.preparePass(L.paperView, L.space, L.active === 'paper', false, p.ucs, false);
      gl.render(this.scene, this.setupCamera(L.paperView, W, H));
      gl.setClearColor(0x000000, 0);
    }
    this.stats.chunks = this.chunks.size;
    this.stats.frameMs = performance.now() - t0;
    const spaces = new Set(L ? [L.space, ...vpSpaces] : ['model']);
    pending ||= this.lodCheckPending || [...this.chunks.values()].some((c) => c.dirty && spaces.has(c.space));
    return pending;
  }

  /**
   * Show only one space's chunks, placed for `view` (floating origin); solids,
   * infinite lines and the grid belong to model space; selection/hover/ghost
   * show in the active pass only.
   */
  private preparePass(view: View3, space: string, overlays: boolean, grid: boolean, ucs: Ucs, depth: boolean): void {
    this.shared.uWorldPerPx!.value = view.scale;
    const t = view.target;
    for (const c of this.chunks.values()) {
      const on = c.space === space && this.chunkOnScreen(c, view);
      for (const m of [c.lines, c.text, c.fill, ...c.images]) {
        if (!m) continue;
        m.visible = on;
        if (on) this.place3(m, c.origin, t);
      }
      if (on) { this.stats.visibleChunks++; this.stats.segments += c.segs; this.stats.glyphs += c.text ? (c.text.geometry as THREE.InstancedBufferGeometry).instanceCount : 0; }
    }
    const model = space === 'model' || space.startsWith('model#');
    for (const [, mesh] of this.solids) {
      mesh.visible = model;
      if (!model) continue;
      const e = mesh.userData.solid as SolidEntity;
      mesh.matrix.fromArray(e.matrix).premultiply(new THREE.Matrix4().makeTranslation(-t.x, -t.y, -t.z));
      mesh.matrixWorldNeedsUpdate = true;
    }
    if (grid) this.buildGrid(view, ucs, depth);
    if (this.grid.mesh) {
      this.grid.mesh.visible = grid;
      if (grid) this.place3(this.grid.mesh, this.grid.mesh.userData.origin as Vec3, t);
    }
    if (model) this.buildInfinite(view);
    if (this.inf.mesh) {
      this.inf.mesh.visible = model;
      if (model) this.place3(this.inf.mesh, this.inf.mesh.userData.origin as Vec3, t);
    }
    for (const slot of [this.halo, this.hoverB] as { mesh: THREE.Mesh | null; origin: Vec3 }[]) {
      if (!slot.mesh) continue;
      slot.mesh.visible = overlays;
      if (overlays) this.place3(slot.mesh, slot.origin, t);
    }
    if (this.ghost.mesh) {
      const g = this.ghost;
      g.mesh!.visible = !!g.m && overlays;
      if (g.m && overlays) {
        const o = g.origin;
        g.mesh!.matrix.fromArray(mat4FromAffine2(g.m, 1))
          .premultiply(new THREE.Matrix4().makeTranslation(-t.x, -t.y, -t.z))
          .multiply(new THREE.Matrix4().makeTranslation(o.x, o.y, o.z));
        g.mesh!.matrixWorldNeedsUpdate = true;
      }
    }
  }

  // ─── Queries for 3D views ─────────────────────────────────────────────────

  /** World extents including solids' Z range (Zoom Extents in 3D). */
  extents3(): { min: Vec3; max: Vec3 } | null {
    // The index scan is O(N); the camera needs extents every frame, so cache per document change.
    if (this.extCache && this.extCache.version === this.docVersion && this.extCache.doc === this.doc) return this.extCache.value;
    const value = this.computeExtents3();
    this.extCache = { version: this.docVersion, doc: this.doc, value };
    return value;
  }

  private extCache: { version: number; doc: CadDocument | null; value: { min: Vec3; max: Vec3 } | null } | null = null;

  /**
   * Extents of what is drawn (layers on and thawed, no RAY/XLINE), for Zoom
   * Extents. Computed from the document, so it is current even while chunks
   * are still being rebuilt after a large edit.
   */
  visibleExtents3(): { min: Vec3; max: Vec3 } | null {
    const doc = this.doc;
    if (!doc) return null;
    const isolines = (doc.sysvars.ISOLINES as number) ?? 4;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const e of doc.entities.values()) {
      // Zoom Extents fits what the user is working on: the current space only.
      if (e.type === 'RAY' || e.type === 'XLINE' || !doc.isVisible(e)) continue;
      const b = doc.index.bboxOf(e.handle);
      if (!b) continue;
      const [a, c] = e.type === '3DSOLID' ? (this.solidZ.get(e.handle) ?? entityZRange(e, isolines)) : [0, 0];
      x0 = Math.min(x0, b.minX); y0 = Math.min(y0, b.minY); z0 = Math.min(z0, a);
      x1 = Math.max(x1, b.maxX); y1 = Math.max(y1, b.maxY); z1 = Math.max(z1, c);
    }
    return Number.isFinite(x0) ? { min: v3(x0, y0, z0), max: v3(x1, y1, z1) } : null;
  }

  private computeExtents3(): { min: Vec3; max: Vec3 } | null {
    const ext = this.doc?.index.extents();
    if (!ext) return null;
    let z0 = 0, z1 = 0;
    for (const [, [a, b]] of this.solidZ) { z0 = Math.min(z0, a); z1 = Math.max(z1, b); }
    return { min: v3(ext.minX, ext.minY, z0), max: v3(ext.maxX, ext.maxY, z1) };
  }

  /** Projected screen box of an entity (null when behind the eye). */
  private screenBox(view: View3, h: Handle): { x0: number; y0: number; x1: number; y1: number } | null {
    const b = this.doc!.index.bboxOf(h);
    if (!b) return null;
    const [z0, z1] = this.solidZ.get(h) ?? [0, 0];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const x of [b.minX, b.maxX]) for (const y of [b.minY, b.maxY]) for (const z of [z0, z1]) {
      const s = view.worldToScreen(v3(x, y, z));
      if (!s.visible) return null;
      x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
    }
    return { x0, y0, x1, y1 };
  }

  /** Screen-space segments of an entity (tessellated at the current zoom). */
  private screenSegments(view: View3, e: CadEntity, cb: (ax: number, ay: number, bx: number, by: number) => boolean | void): void {
    const b = new SegmentBuilder(0, 0, 0, 64);
    if (e.type === 'RAY' || e.type === 'XLINE') {
      const r = view.viewRadius * 4, l = Math.hypot(e.dir.x, e.dir.y) || 1;
      const t = view.target, dx = e.dir.x / l, dy = e.dir.y / l;
      const tc = (t.x - e.base.x) * dx + (t.y - e.base.y) * dy;
      const a = e.type === 'RAY' ? Math.max(0, tc - r) : tc - r;
      b.seg(e.base.x + dx * a, e.base.y + dy * a, 0, e.base.x + dx * (tc + r), e.base.y + dy * (tc + r), 0, 0);
    } else {
      tessellateEntity(e, b, { layers: this.doc!.layers, lod: view.scale, isolines: (this.doc!.sysvars.ISOLINES as number) ?? 4 });
      if (e.type === 'TEXT') {
        const tb = entityBBox(e);
        b.polyline([tb.minX, tb.minY, 0, tb.maxX, tb.minY, 0, tb.maxX, tb.maxY, 0, tb.minX, tb.maxY, 0], true);
      }
    }
    const f = b.f32;
    for (let i = 0; i < b.count; i++) {
      const k = i * F32_STRIDE;
      const a = view.worldToScreen(v3(f[k]!, f[k + 1]!, f[k + 2]!)), c = view.worldToScreen(v3(f[k + 3]!, f[k + 4]!, f[k + 5]!));
      if (!a.visible || !c.visible) continue;
      if (cb(a.x, a.y, c.x, c.y)) return;
    }
  }

  private candidates(view: View3, filter: (e: CadEntity) => boolean): CadEntity[] {
    const doc = this.doc!;
    const out: CadEntity[] = [];
    for (const c of this.chunks.values()) {
      if (!this.chunkOnScreen(c, view)) continue;
      for (const h of c.handles) { const e = doc.entities.get(h); if (e && filter(e)) out.push(e); }
    }
    for (const h of this.infinite) { const e = doc.entities.get(h); if (e && filter(e)) out.push(e); }
    return out;
  }

  /** Nearest entity within `tolPx` of a screen point (3D views; plan views use the R-tree). */
  pick(view: View3, sx: number, sy: number, tolPx: number, filter: (e: CadEntity) => boolean): Handle | null {
    let best: Handle | null = null, bestD = tolPx;
    for (const e of this.candidates(view, filter)) {
      if (e.type !== 'RAY' && e.type !== 'XLINE') {
        const sb = this.screenBox(view, e.handle);
        if (!sb || sx < sb.x0 - tolPx || sx > sb.x1 + tolPx || sy < sb.y0 - tolPx || sy > sb.y1 + tolPx) continue;
      }
      this.screenSegments(view, e, (ax, ay, bx, by) => {
        const d = distToSeg(sx, sy, ax, ay, bx, by);
        if (d <= bestD) { bestD = d; best = e.handle; }
      });
    }
    return best;
  }

  /** Window (fully inside) / crossing (touching) selection in screen space. */
  windowSelect(view: View3, r: { x0: number; y0: number; x1: number; y1: number }, crossing: boolean, filter: (e: CadEntity) => boolean): Handle[] {
    const out: Handle[] = [];
    for (const e of this.candidates(view, filter)) {
      const infinite = e.type === 'RAY' || e.type === 'XLINE';
      const sb = infinite ? null : this.screenBox(view, e.handle);
      if (!infinite && !sb) continue;
      if (sb && sb.x0 >= r.x0 && sb.x1 <= r.x1 && sb.y0 >= r.y0 && sb.y1 <= r.y1) { out.push(e.handle); continue; }
      if (!crossing || (sb && (sb.x1 < r.x0 || sb.x0 > r.x1 || sb.y1 < r.y0 || sb.y0 > r.y1))) continue;
      let hit = false;
      this.screenSegments(view, e, (ax, ay, bx, by) => (hit = segHitsRect(ax, ay, bx, by, r)));
      if (hit) out.push(e.handle);
    }
    return out;
  }

  dispose(): void {
    this.offDoc?.();
    for (const c of this.chunks.values()) this.disposeChunk(c);
    for (const g of this.faceGeoms.values()) g.dispose();
    for (const m of this.faceMats.values()) m.dispose();
    for (const m of [this.lineMat, this.gridMat, this.haloMat, this.hoverMat, this.ghostMat, this.textMat]) m.dispose();
    this.atlasTex.dispose();
    this.gl.dispose();
  }
}

const distToSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
};

/** Liang–Barsky: does segment AB touch the rectangle? */
export const segHitsRect = (ax: number, ay: number, bx: number, by: number, r: { x0: number; y0: number; x1: number; y1: number }): boolean => {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const clip = (p: number, q: number) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return clip(-dx, ax - r.x0) && clip(dx, r.x1 - ax) && clip(-dy, ay - r.y0) && clip(dy, r.y1 - ay) && t0 <= t1;
};

export type { BBox };
