import type { BlockDef, CadEntity, Layer } from '@opencad/cad-core';
import { z } from 'zod';

/**
 * Wire schemas for drawing data. Every payload crossing a trust boundary
 * (WebSocket, REST, file import) is validated with these before it touches a
 * CadDocument. `satisfies z.ZodType<CadEntity>` keeps them in lock-step with
 * the cad-core types at compile time.
 */
const finite = z.number().finite();
export const Vec2Schema = z.object({ x: finite, y: finite });

export const ColorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('aci'), index: z.number().int().min(0).max(256) }),
  z.object({ kind: z.literal('rgb'), r: z.number().int().min(0).max(255), g: z.number().int().min(0).max(255), b: z.number().int().min(0).max(255) }),
]);

export const HandleSchema = z.string().regex(/^[0-9A-F]{1,16}$/, 'handle must be uppercase hex');
const DimRefSchema = z.object({
  h: HandleSchema,
  snap: z.enum(['start', 'end', 'mid', 'center', 'vertex', 'node', 'int', 'radius']),
  i: z.number().int().nonnegative().optional(),
  h2: HandleSchema.optional(),
});
const name = z.string().min(1).max(255);

const base = {
  handle: HandleSchema,
  layer: name,
  color: ColorSchema,
  linetype: name,
  lineweight: z.number().int().min(-3).max(211),
  transparency: z.number().int().min(-1).max(90),
  space: name,
  anno: z.object({
    scales: z.array(z.number().finite().positive()).min(1).max(100),
    at: z.number().finite().positive(),
    reps: z.record(z.lazy((): z.ZodTypeAny => z.array(EntitySchema).max(10_000))).optional(),
  }).optional(),
};
const positive = z.number().finite().positive();

/** Bounded sizes keep a hostile file from asking for absurd tessellations. */
const dim = z.number().finite().refine((v) => Math.abs(v) > 1e-12 && Math.abs(v) < 1e12, 'must be nonzero and < 1e12');
const radius = z.number().finite().gt(0).lt(1e12);
export const SolidShapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('BOX'), length: dim, width: dim, height: dim }),
  z.object({ kind: z.literal('WEDGE'), length: dim, width: dim, height: dim }),
  z.object({ kind: z.literal('CYLINDER'), radius, height: dim }),
  z.object({ kind: z.literal('CONE'), radius, topRadius: z.number().finite().min(0).lt(1e12), height: dim }),
  z.object({ kind: z.literal('SPHERE'), radius }),
  z.object({
    kind: z.literal('PYRAMID'), sides: z.number().int().min(3).max(32), radius,
    topRadius: z.number().finite().min(0).lt(1e12), height: dim, rotation: finite,
  }),
  z.object({ kind: z.literal('TORUS'), radius, tubeRadius: radius }),
  z.object({
    kind: z.literal('MESH'),
    positions: z.array(finite).max(6_000_000), normals: z.array(finite).max(6_000_000),
    indices: z.array(z.number().int().nonnegative()).max(6_000_000), edges: z.array(z.array(finite).max(1_000_000)).max(200_000),
  }),
  z.object({
    kind: z.literal('SUBD'), verts: z.array(finite).max(3_000_000),
    faces: z.array(z.array(z.number().int().nonnegative()).min(3).max(64)).max(1_000_000), level: z.number().int().min(0).max(4),
  }),
  z.object({ kind: z.literal('PRISM'), profile: z.array(z.object({ x: finite, y: finite })).min(3).max(100_000), height: dim }),
]);

export const EntitySchema: z.ZodType<CadEntity> = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('LINE'), start: Vec2Schema, end: Vec2Schema }),
  z.object({ ...base, type: z.literal('RAY'), base: Vec2Schema, dir: Vec2Schema }),
  z.object({ ...base, type: z.literal('XLINE'), base: Vec2Schema, dir: Vec2Schema }),
  z.object({ ...base, type: z.literal('CIRCLE'), center: Vec2Schema, radius: positive }),
  z.object({ ...base, type: z.literal('ARC'), center: Vec2Schema, radius: positive, startAngle: finite, endAngle: finite }),
  z.object({ ...base, type: z.literal('POINT'), position: Vec2Schema }),
  z.object({
    ...base, type: z.literal('LWPOLYLINE'),
    vertices: z.array(z.object({ x: finite, y: finite, bulge: finite, startWidth: finite.min(0).optional(), endWidth: finite.min(0).optional() })).min(2).max(100_000),
    closed: z.boolean(), constantWidth: z.number().finite().min(0),
    vport: z.object({ center: Vec2Schema, scale: z.number().finite().positive(), locked: z.boolean().optional(), off: z.boolean().optional(), frozen: z.array(z.string().max(255)).max(10_000).optional(),
      view: z.object({ q: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite(), w: z.number().finite() }), z: z.number().finite().optional() }).optional(),
      style: z.enum(['2dwireframe', 'wireframe', 'hidden', 'shaded', 'shadedEdges', 'conceptual', 'realistic', 'xray']).optional() }).optional(),
    image: z.object({ id: z.string().max(64), origin: Vec2Schema, u: Vec2Schema, v: Vec2Schema, fade: z.number().finite().min(0).max(100).optional() }).optional(),
  }),
  z.object({
    ...base, type: z.literal('ELLIPSE'), center: Vec2Schema, majorAxis: Vec2Schema,
    ratio: z.number().finite().gt(0).max(1), startParam: finite, endParam: finite,
  }),
  z.object({
    ...base, type: z.literal('TEXT'), position: Vec2Schema, height: positive, rotation: finite,
    value: z.string().max(10_000), style: name,
    attdef: z.object({
      tag: z.string().min(1).max(255), prompt: z.string().max(2000), default: z.string().max(10_000),
      invisible: z.boolean().optional(), constant: z.boolean().optional(), preset: z.boolean().optional(),
    }).optional(),
    mtext: z.object({
      width: z.number().finite().nonnegative(), just: z.enum(['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR']).optional(),
      spacing: z.number().finite().positive().max(10).optional(),
      columns: z.object({ count: z.number().int().min(1).max(100), gutter: z.number().finite().nonnegative(), height: z.number().finite().positive() }).optional(),
    }).optional(),
    fields: z.array(z.string().max(1000)).max(100).optional(),
    bold: z.boolean().optional(), italic: z.boolean().optional(), font: z.string().max(255).optional(),
  }),
  z.object({ ...base, type: z.literal('3DSOLID'), shape: SolidShapeSchema, matrix: z.array(finite).length(16) }),
  z.object({
    ...base, type: z.literal('HATCH'),
    loops: z.array(z.array(z.object({ x: finite, y: finite, bulge: finite })).min(2).max(100_000)).min(1).max(10_000),
    pattern: z.string().min(1).max(64), scale: positive, angle: finite,
    gradient: z.object({
      name: z.enum(['LINEAR', 'CYLINDER', 'INVCYLINDER', 'SPHERICAL', 'INVSPHERICAL', 'HEMISPHERICAL', 'CURVED']),
      color2: ColorSchema, angle: finite, centered: z.boolean(),
    }).nullable(),
  }),
  z.object({
    ...base, type: z.literal('INSERT'), block: name, position: Vec2Schema, xAxis: Vec2Schema, yAxis: Vec2Schema,
    entities: z.array(z.lazy(() => EntitySchema)).max(500_000),
    attribs: z.record(z.string().max(255), z.string().max(10_000)).optional(),
    dim: z.object({
      kind: z.enum(['linear', 'aligned', 'radial', 'diameter', 'angular', 'ordinate', 'leader']),
      p1: Vec2Schema.optional(), p2: Vec2Schema.optional(), loc: Vec2Schema.optional(),
      vertical: z.boolean().optional(), value: finite.optional(), text: z.string().max(5000).optional(),
      vertex: Vec2Schema.optional(),
      assoc: z.object({ p1: DimRefSchema.optional(), p2: DimRefSchema.optional(), vertex: DimRefSchema.optional() }).optional(),
    }).optional(),
  }),
]);

export const BlockDefSchema = z.object({
  name, description: z.string().max(1024), entities: z.array(EntitySchema).max(500_000),
  xref: z.string().max(1024).optional(),
}) satisfies z.ZodType<BlockDef>;

export const LayerSchema = z.object({
  name, color: ColorSchema, linetype: name, lineweight: z.number().int().min(-3).max(211),
  transparency: z.number().int().min(0).max(90), on: z.boolean(), frozen: z.boolean(), locked: z.boolean(),
  plot: z.boolean(), description: z.string().max(1024),
}) satisfies z.ZodType<Layer>;

export const DocOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('entity.create'), entity: EntitySchema }),
  z.object({ op: z.literal('entity.delete'), entity: EntitySchema }),
  z.object({ op: z.literal('entity.modify'), before: EntitySchema, after: EntitySchema }),
  z.object({ op: z.literal('layer.create'), layer: LayerSchema }),
  z.object({ op: z.literal('layer.delete'), layer: LayerSchema }),
  z.object({ op: z.literal('layer.modify'), before: LayerSchema, after: LayerSchema }),
  z.object({ op: z.literal('block.set'), name, before: BlockDefSchema.nullable(), after: BlockDefSchema.nullable() }),
  z.object({ op: z.literal('sysvar.set'), name: z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/), before: z.unknown(), after: z.unknown() }),
]);

export const DocumentSnapshotSchema = z.object({
  format: z.literal('opencad.document'),
  version: z.literal(1),
  sysvars: z.record(z.unknown()),
  layers: z.array(LayerSchema).max(10_000),
  entities: z.array(EntitySchema).max(2_000_000),
  blocks: z.array(BlockDefSchema).max(100_000).optional(),
});
