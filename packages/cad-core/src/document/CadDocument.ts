import { entityBBox } from '../entities/geometry';
import {
  defaultLayer, defaultProps, type CadEntity, type EntityGeometry, type EntityProps, type Handle, type Layer,
} from '../entities/types';
import type { BBox } from '../math/bbox';
import { SpatialIndex } from '../spatial/SpatialIndex';
import { opHandle, type DocOp } from './ops';
import { UndoStack } from './UndoStack';

/** A subset of AutoCAD system variables that the core cares about. */
export interface SysVars {
  CLAYER: string;
  OSMODE: number;
  ORTHOMODE: boolean;
  SNAPMODE: boolean;
  GRIDMODE: boolean;
  POLARMODE: boolean;
  POLARANG: number; // radians
  SNAPUNIT: number;
  APERTURE: number; // osnap aperture in screen px
  PICKBOX: number;
  LUNITS: number;
  LUPREC: number;
  INSUNITS: number; // 4 = mm, 1 = inch
  FILLETRAD: number;
  OFFSETDIST: number;
  CHAMFERA: number;
  CHAMFERB: number;
  MIRRTEXT: boolean;
  [name: string]: unknown;
}

export const defaultSysVars = (): SysVars => ({
  CLAYER: '0',
  OSMODE: 4133, // END | CEN | INT | EXT — AutoCAD's out-of-box default
  ORTHOMODE: false,
  SNAPMODE: false,
  GRIDMODE: true,
  POLARMODE: true,
  POLARANG: Math.PI / 2,
  SNAPUNIT: 10,
  APERTURE: 10,
  PICKBOX: 3,
  LUNITS: 2,
  LUPREC: 4,
  INSUNITS: 4,
  FILLETRAD: 0,
  OFFSETDIST: -1, // -1 = "Through"
  CHAMFERA: 0,
  CHAMFERB: 0,
  MIRRTEXT: false,
  ELEVATION: 0,
  DELOBJ: 3,
  TEXTSIZE: 2.5,
  DIMSCALE: 1,
  DIMTXT: 2.5,
  DIMASZ: 2.5,
  DIMTSZ: 0,
  DIMEXO: 0.625,
  DIMEXE: 1.25,
  DIMGAP: 0.625,
  LTSCALE: 1,
  ISOLINES: 4,
  UCSORG: { x: 0, y: 0 },
  UCSANG: 0, // radians; UCS X axis angle in the WCS
});

export class LockedLayerError extends Error {
  constructor(layer: string) { super(`Layer "${layer}" is locked`); }
}

export type DocListener = (ops: readonly DocOp[]) => void;

/**
 * The in-memory drawing database. Lives OUTSIDE React state: the renderer and
 * UI subscribe to op batches and pull what they need.
 */
export class CadDocument {
  readonly entities = new Map<Handle, CadEntity>();
  readonly layers = new Map<string, Layer>();
  readonly index = new SpatialIndex();
  readonly sysvars: SysVars = defaultSysVars();
  readonly undo: UndoStack;

  private nextHandle = 0x100; // below 0x100 reserved for tables, like DXF
  private listeners = new Set<DocListener>();
  private pending: DocOp[] = [];
  private batchDepth = 0;

  constructor() {
    this.undo = new UndoStack((op) => this.applyOp(op));
    this.layers.set('0', defaultLayer('0'));
    this.layers.set('Defpoints', defaultLayer('Defpoints', { plot: false }));
  }

  // ─── Events ───────────────────────────────────────────────────────────────

  subscribe(fn: DocListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Coalesce change notifications (e.g. one event for a 1,000-entity ARRAY). */
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    try { return fn(); } finally {
      if (--this.batchDepth === 0) this.flush();
    }
  }

  private flush(): void {
    if (this.pending.length === 0) return;
    const ops = this.pending;
    this.pending = [];
    for (const l of this.listeners) l(ops);
  }

  // ─── Raw application (no undo recording) ─────────────────────────────────

  /** Apply an op without recording it — used by undo/redo and remote (collab) ops. */
  applyOp(op: DocOp): void {
    switch (op.op) {
      case 'entity.create':
        this.entities.set(op.entity.handle, op.entity);
        this.index.insert(op.entity.handle, entityBBox(op.entity));
        this.bumpHandle(op.entity.handle);
        break;
      case 'entity.delete':
        this.entities.delete(op.entity.handle);
        this.index.remove(op.entity.handle);
        break;
      case 'entity.modify':
        this.entities.set(op.after.handle, op.after);
        this.index.update(op.after.handle, entityBBox(op.after));
        break;
      case 'layer.create':
      case 'layer.modify': {
        const l = op.op === 'layer.create' ? op.layer : op.after;
        if (op.op === 'layer.modify' && op.before.name !== op.after.name) this.layers.delete(op.before.name);
        this.layers.set(l.name, l);
        break;
      }
      case 'layer.delete':
        this.layers.delete(op.layer.name);
        break;
      case 'sysvar.set':
        this.sysvars[op.name] = op.after;
        break;
    }
    this.pending.push(op);
    if (this.batchDepth === 0) this.flush();
  }

  /** Apply + record for undo. */
  exec(op: DocOp, label?: string): void {
    this.applyOp(op);
    this.undo.record(op, label);
  }

  // ─── Handles ─────────────────────────────────────────────────────────────

  newHandle(): Handle { return (this.nextHandle++).toString(16).toUpperCase(); }

  private bumpHandle(h: Handle): void {
    const n = parseInt(h, 16);
    if (Number.isFinite(n) && n >= this.nextHandle) this.nextHandle = n + 1;
  }

  // ─── High-level mutation API ─────────────────────────────────────────────

  /** Properties for new objects: CLAYER, CECOLOR, CELTYPE, CELWEIGHT (all default ByLayer). */
  currentProps(): EntityProps {
    const p = defaultProps(this.sysvars.CLAYER);
    if (this.sysvars.CECOLOR) p.color = this.sysvars.CECOLOR as EntityProps['color'];
    if (typeof this.sysvars.CELTYPE === 'string') p.linetype = this.sysvars.CELTYPE;
    if (typeof this.sysvars.CELWEIGHT === 'number') p.lineweight = this.sysvars.CELWEIGHT;
    return p;
  }

  addEntity(geom: EntityGeometry, props: Partial<EntityProps> = {}): CadEntity {
    const entity = { ...this.currentProps(), ...props, ...geom, handle: this.newHandle() } as CadEntity;
    this.assertUnlocked(entity.layer);
    this.exec({ op: 'entity.create', entity });
    return entity;
  }

  modifyEntity(handle: Handle, update: (e: CadEntity) => CadEntity): CadEntity {
    const before = this.require(handle);
    this.assertUnlocked(before.layer);
    const after = { ...update(structuredClone(before)), handle };
    this.assertUnlocked(after.layer);
    this.exec({ op: 'entity.modify', before, after });
    return after;
  }

  deleteEntity(handle: Handle): void {
    const entity = this.require(handle);
    this.assertUnlocked(entity.layer);
    this.exec({ op: 'entity.delete', entity });
  }

  /**
   * Set a system variable. Status-bar toggles (F3/F8/F9...) pass `record: false`
   * because, as in AutoCAD, they are not part of the undo history.
   */
  setSysVar<K extends keyof SysVars>(name: K & string, value: SysVars[K], { record = true } = {}): void {
    const before = this.sysvars[name];
    if (before === value) return;
    const op: DocOp = { op: 'sysvar.set', name, before, after: value };
    if (record) this.exec(op); else this.applyOp(op);
  }

  addLayer(name: string, overrides: Partial<Layer> = {}): Layer {
    if (this.layers.has(name)) throw new Error(`Layer "${name}" already exists`);
    if (!/^[^<>/\\":;?*|,=`]{1,255}$/.test(name)) throw new Error(`Invalid layer name "${name}"`);
    const layer = defaultLayer(name, overrides);
    this.exec({ op: 'layer.create', layer });
    return layer;
  }

  modifyLayer(name: string, patch: Partial<Layer>): Layer {
    const before = this.layers.get(name);
    if (!before) throw new Error(`Unknown layer "${name}"`);
    if (name === '0' && patch.name && patch.name !== '0') throw new Error('Layer 0 cannot be renamed');
    if (patch.frozen && this.sysvars.CLAYER === name) throw new Error('Cannot freeze the current layer');
    const after = { ...before, ...patch };
    this.exec({ op: 'layer.modify', before, after });
    return after;
  }

  deleteLayer(name: string): void {
    const layer = this.layers.get(name);
    if (!layer) throw new Error(`Unknown layer "${name}"`);
    if (name === '0' || name === 'Defpoints') throw new Error(`Layer "${name}" cannot be deleted`);
    if (name === this.sysvars.CLAYER) throw new Error('Cannot delete the current layer');
    for (const e of this.entities.values()) if (e.layer === name) throw new Error(`Layer "${name}" is in use`);
    this.exec({ op: 'layer.delete', layer });
  }

  // ─── Queries ─────────────────────────────────────────────────────────────

  get(handle: Handle): CadEntity | undefined { return this.entities.get(handle); }

  require(handle: Handle): CadEntity {
    const e = this.entities.get(handle);
    if (!e) throw new Error(`No entity with handle ${handle}`);
    return e;
  }

  /** Entities whose bbox hits `box`, skipping off/frozen layers (what the user can see/select). */
  queryVisible(box: BBox): CadEntity[] {
    const out: CadEntity[] = [];
    for (const h of this.index.search(box)) {
      const e = this.entities.get(h);
      if (e && this.isVisible(e)) out.push(e);
    }
    return out;
  }

  isVisible(e: CadEntity): boolean {
    const l = this.layers.get(e.layer);
    return !l || (l.on && !l.frozen);
  }

  isSelectable(e: CadEntity): boolean {
    const l = this.layers.get(e.layer);
    return this.isVisible(e) && !l?.locked;
  }

  private assertUnlocked(layer: string): void {
    if (this.layers.get(layer)?.locked) throw new LockedLayerError(layer);
  }

  // ─── Serialisation ───────────────────────────────────────────────────────

  toJSON(): DocumentSnapshot {
    return {
      format: 'opencad.document',
      version: 1,
      sysvars: { ...this.sysvars },
      layers: [...this.layers.values()],
      entities: [...this.entities.values()],
    };
  }

  static fromJSON(snap: DocumentSnapshot): CadDocument {
    const doc = new CadDocument();
    Object.assign(doc.sysvars, snap.sysvars);
    doc.layers.clear();
    for (const l of snap.layers) doc.layers.set(l.name, l);
    for (const e of snap.entities) {
      doc.entities.set(e.handle, e);
      doc.bumpHandle(e.handle);
    }
    doc.index.load(snap.entities.map((e) => [e.handle, entityBBox(e)] as [Handle, BBox]));
    return doc;
  }

  /** Handles touched by a batch of ops — handy for incremental renderer updates. */
  static touchedHandles(ops: readonly DocOp[]): Set<Handle> {
    const s = new Set<Handle>();
    for (const o of ops) { const h = opHandle(o); if (h) s.add(h); }
    return s;
  }
}

export interface DocumentSnapshot {
  format: 'opencad.document';
  version: 1;
  sysvars: Partial<SysVars>;
  layers: Layer[];
  entities: CadEntity[];
}
