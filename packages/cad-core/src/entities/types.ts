import type { Mat4 } from '../math/mat4';
import type { Vec2 } from '../math/vec';
import type { SolidShape } from '../solids/mesh';
import type { VisualStyleName } from '../commands/types';

/**
 * Entity data model. Plain serialisable objects (no classes) so that the same
 * shape flows through undo/redo, WebSocket ops, IndexedDB, and Zod validation
 * in @opencad/protocol.
 *
 * Handles are hex strings like DXF handles ("2A") so DXF round-trips keep
 * references stable.
 */
export type Handle = string;

/** AutoCAD Color Index: 0 = ByBlock, 256 = ByLayer, 1..255 = ACI. Or true-color. */
export type Color = { kind: 'aci'; index: number } | { kind: 'rgb'; r: number; g: number; b: number };
export const BYLAYER: Color = { kind: 'aci', index: 256 };
export const BYBLOCK: Color = { kind: 'aci', index: 0 };

/** Lineweight in 1/100 mm. -1 ByLayer, -2 ByBlock, -3 Default (DXF code 370 semantics). */
export type Lineweight = number;
export const LW_BYLAYER = -1;

export interface EntityBase {
  handle: Handle;
  layer: string;
  color: Color;
  linetype: string; // "ByLayer" | "ByBlock" | name
  lineweight: Lineweight;
  /** 0..90 percent, or -1 for ByLayer. */
  transparency: number;
  /** Owner space: model or a layout name. */
  space: 'model' | string;
  /** Annotative object (text, MTEXT, dimensions): sized per annotation scale. */
  anno?: AnnoMeta;
}

/**
 * Annotation scales an annotative object supports, as model units per paper
 * unit (1:50 → 50). The stored geometry is the representation for `at`;
 * dimensions keep their other representations' pieces in `reps` (by scale).
 */
export interface AnnoMeta {
  scales: number[];
  at: number;
  reps?: Record<string, CadEntity[]>;
}

export interface LineEntity extends EntityBase { type: 'LINE'; start: Vec2; end: Vec2 }
/** Semi-infinite. */
export interface RayEntity extends EntityBase { type: 'RAY'; base: Vec2; dir: Vec2 }
/** Infinite construction line. */
export interface XlineEntity extends EntityBase { type: 'XLINE'; base: Vec2; dir: Vec2 }
export interface CircleEntity extends EntityBase { type: 'CIRCLE'; center: Vec2; radius: number }
/** CCW arc from startAngle to endAngle (radians). */
export interface ArcEntity extends EntityBase { type: 'ARC'; center: Vec2; radius: number; startAngle: number; endAngle: number }
export interface PointEntity extends EntityBase { type: 'POINT'; position: Vec2 }
export interface PolylineVertex {
  x: number; y: number;
  /** tan(sweep/4), DXF semantics; 0 = straight. */
  bulge: number;
  /** Width at the start / end of the segment leaving this vertex (PLINE Width/Halfwidth); absent = the polyline's constantWidth. */
  startWidth?: number;
  endWidth?: number;
}
export interface PolylineEntity extends EntityBase {
  type: 'LWPOLYLINE';
  vertices: PolylineVertex[];
  closed: boolean;
  constantWidth: number;
  /** Set on a paper-space layout viewport: the closed outline is the viewport's edge. */
  vport?: VportMeta;
  /** Set on a raster image (IMAGEATTACH): the closed outline is the clip boundary. */
  image?: ImageMeta;
}
/**
 * Raster image placement. Pixel (0,0) is the image's bottom-left; world =
 * origin + u*px + v*py with px,py in 0..1 across the whole picture. Pixel data
 * lives in the sysvar `_IMG_<id>` so copies share it.
 */
export interface ImageMeta {
  id: string;
  origin: Vec2;
  u: Vec2;
  v: Vec2;
  /** 0..100, IMAGEADJUST Fade. */
  fade?: number;
}
/**
 * Layout viewport (MVIEW). The outline lives in paper space; `center` is the
 * model point shown at the outline's centre and `scale` is paper units per
 * model unit (1:100 with mm on both sides = 0.01).
 */
export interface VportMeta {
  center: Vec2;
  scale: number;
  locked?: boolean;
  off?: boolean;
  /** Layers frozen in this viewport only (VPLAYER / Layer Properties "VP Freeze"). */
  frozen?: string[];
  /**
   * 3D view direction (absent = plan). `q` is the camera rotation quaternion;
   * `z` the elevation of the model point shown at the viewport's centre
   * (center.x, center.y, z).
   */
  view?: { q: { x: number; y: number; z: number; w: number }; z?: number };
  /** Visual style the viewport shows and plots (absent = 2D wireframe). */
  style?: VisualStyleName;
}
/** Ellipse: majorAxis is a vector from center; ratio = minor/major; params in radians. */
export interface EllipseEntity extends EntityBase {
  type: 'ELLIPSE'; center: Vec2; majorAxis: Vec2; ratio: number; startParam: number; endParam: number;
}
export interface TextEntity extends EntityBase {
  type: 'TEXT'; position: Vec2; height: number; rotation: number; value: string; style: string;
  /** Set on an attribute definition (ATTDEF). On its own it shows the tag (`value`); in a block reference, the reference's value. */
  attdef?: AttDef;
  /**
   * Multiline text (MTEXT): `position` is the frame's top-left corner, `value`
   * holds paragraphs separated by "\n", wrapped to `width` (0 = no wrapping).
   */
  mtext?: MTextFrame;
  /** Last values of the fields (%<…>%) in `value`, in order (see entities/fields). */
  fields?: string[];
  /** Character style (set on the runs of formatted MTEXT; TEXT may carry it too). */
  bold?: boolean;
  italic?: boolean;
  font?: string;
}

/** An attribute definition: a named, fill-in text field of a block (title block fields, door numbers). */
export interface MTextFrame {
  width: number;
  /** TL TC TR ML MC MR BL BC BR: where the text block hangs from the frame. */
  just?: string;
  /** Line spacing factor (1 = 1.6667 × height). */
  spacing?: number;
  /**
   * Static columns: the text flows down a column of `height`, then into the
   * next one `width + gutter` to the right. The last column takes the rest.
   */
  columns?: { count: number; gutter: number; height: number };
}
export interface AttDef {
  /** Upper-case name the value is stored under. */
  tag: string;
  prompt: string;
  default: string;
  invisible?: boolean;
  /** Fixed value: not asked for and not editable per reference. */
  constant?: boolean;
  /** Takes the default without asking at INSERT. */
  preset?: boolean;
}

/** Gradient fill (GRADIENT command): colour 1 is the entity colour. */
export interface HatchGradient {
  name: 'LINEAR' | 'CYLINDER' | 'INVCYLINDER' | 'SPHERICAL' | 'INVSPHERICAL' | 'HEMISPHERICAL' | 'CURVED';
  color2: Color;
  /** Radians. */
  angle: number;
  /** Centred (true) or shifted towards the upper left. */
  centered: boolean;
}

/**
 * Hatch / solid fill / gradient. `loops` are closed boundary loops (outer
 * boundaries and islands); the area between them is filled with the even-odd
 * rule, which gives AutoCAD's "Normal" island style.
 */
export interface HatchEntity extends EntityBase {
  type: 'HATCH';
  loops: PolylineVertex[][];
  /** Pattern name (SOLID, ANSI31, NET…). */
  pattern: string;
  scale: number;
  /** Pattern angle, radians. */
  angle: number;
  gradient: HatchGradient | null;
}

/**
 * Parametric 3D solid primitive (DXF type 3DSOLID). `matrix` places the
 * primitive's local frame (base on z = 0) in the WCS.
 */
export interface SolidEntity extends EntityBase { type: '3DSOLID'; shape: SolidShape; matrix: Mat4 }

/**
 * Block reference (INSERT). `entities` is a copy of the block definition's
 * contents in block coordinates (base point at the origin), kept in step
 * with the definition by BLOCK/BEDIT redefinitions; the reference places
 * them with the affine frame position + x·xAxis + y·yAxis (xAxis ⟂ yAxis,
 * equal lengths: a similarity, so arcs stay arcs). On children, layer "0"
 * and ByBlock properties take the reference's values, as in AutoCAD.
 */
export interface InsertEntity extends EntityBase {
  type: 'INSERT';
  block: string;
  position: Vec2;
  xAxis: Vec2;
  yAxis: Vec2;
  entities: CadEntity[];
  /** Set when this reference is a dimension (anonymous *D block). */
  dim?: DimMeta;
  /** Attribute values by tag (blocks with ATTDEFs). */
  attribs?: Record<string, string>;
}

/** What a dimension measured: DIMBASELINE/DIMCONTINUE and Properties read it. */
export interface DimMeta {
  kind: 'linear' | 'aligned' | 'radial' | 'diameter' | 'angular' | 'ordinate' | 'leader';
  /** Extension line origins (linear/aligned), or centre and rim point (radial). */
  p1?: Vec2;
  p2?: Vec2;
  /** Dimension line location. */
  loc?: Vec2;
  vertical?: boolean;
  /** Measured value as shown (before text override). */
  value?: number;
  text?: string;
  /** Angular dimensions: the angle's vertex. */
  vertex?: Vec2;
  /** Associative dimensions: the objects each defining point is attached to (DIMASSOC=2). */
  assoc?: DimAssoc;
}

/** Where a dimension's defining point sits on an object (an object snap kept by handle). */
export interface DimRef {
  h: Handle;
  snap: 'start' | 'end' | 'mid' | 'center' | 'vertex' | 'node' | 'int' | 'radius';
  /** Polyline vertex index. */
  i?: number;
  /** Second line for an intersection. */
  h2?: Handle;
}

export interface DimAssoc {
  p1?: DimRef;
  p2?: DimRef;
  vertex?: DimRef;
}

/** Block table entry. Contents are in block coordinates (the base point is the origin). */
export interface BlockDef {
  name: string; description: string; entities: CadEntity[];
  /** External reference: the drawing file this block was attached from (XREF Reload re-reads it). */
  xref?: string;
}

export type CadEntity =
  | LineEntity | RayEntity | XlineEntity | CircleEntity | ArcEntity
  | PointEntity | PolylineEntity | EllipseEntity | TextEntity | SolidEntity | HatchEntity | InsertEntity;

export type EntityType = CadEntity['type'];

export interface Layer {
  name: string;
  color: Color;
  linetype: string;
  lineweight: Lineweight;
  transparency: number;
  on: boolean;
  frozen: boolean;
  locked: boolean;
  plot: boolean;
  description: string;
}

export const defaultLayer = (name: string, overrides: Partial<Layer> = {}): Layer => ({
  name,
  color: { kind: 'aci', index: 7 },
  linetype: 'Continuous',
  lineweight: -3,
  transparency: 0,
  on: true,
  frozen: false,
  locked: false,
  plot: true,
  description: '',
  ...overrides,
});

/** Properties every new entity inherits from the drawing's "current" settings (CLAYER, CECOLOR, ...). */
export type EntityProps = Omit<EntityBase, 'handle'>;
export const defaultProps = (layer = '0'): EntityProps => ({
  layer,
  color: BYLAYER,
  linetype: 'ByLayer',
  lineweight: LW_BYLAYER,
  transparency: -1,
  space: 'model',
});

/** Distributive Omit so `NewEntity` keeps the discriminated union intact. */
export type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewEntity = DistOmit<CadEntity, 'handle'>;
/** Geometry-only shape — used by commands which then merge in current props. */
export type EntityGeometry = DistOmit<CadEntity, keyof EntityBase>;
