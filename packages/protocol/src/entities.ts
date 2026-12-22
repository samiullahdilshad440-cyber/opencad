import type { CadEntity, Layer } from '@opencad/cad-core';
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
const name = z.string().min(1).max(255);

const base = {
  handle: HandleSchema,
  layer: name,
  color: ColorSchema,
  linetype: name,
  lineweight: z.number().int().min(-3).max(211),
  transparency: z.number().int().min(-1).max(90),
  space: name,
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
  z.object({ kind: z.literal('PRISM'), profile: z.array(z.object({ x: finite, y: finite })).min(3).max(100_000), height: dim }),
]);

export const EntitySchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('LINE'), start: Vec2Schema, end: Vec2Schema }),
  z.object({ ...base, type: z.literal('RAY'), base: Vec2Schema, dir: Vec2Schema }),
  z.object({ ...base, type: z.literal('XLINE'), base: Vec2Schema, dir: Vec2Schema }),
  z.object({ ...base, type: z.literal('CIRCLE'), center: Vec2Schema, radius: positive }),
  z.object({ ...base, type: z.literal('ARC'), center: Vec2Schema, radius: positive, startAngle: finite, endAngle: finite }),
  z.object({ ...base, type: z.literal('POINT'), position: Vec2Schema }),
  z.object({
    ...base, type: z.literal('LWPOLYLINE'),
    vertices: z.array(z.object({ x: finite, y: finite, bulge: finite })).min(2).max(100_000),
    closed: z.boolean(), constantWidth: z.number().finite().min(0),
  }),
  z.object({
    ...base, type: z.literal('ELLIPSE'), center: Vec2Schema, majorAxis: Vec2Schema,
    ratio: z.number().finite().gt(0).max(1), startParam: finite, endParam: finite,
  }),
  z.object({
    ...base, type: z.literal('TEXT'), position: Vec2Schema, height: positive, rotation: finite,
    value: z.string().max(10_000), style: name,
  }),
  z.object({ ...base, type: z.literal('3DSOLID'), shape: SolidShapeSchema, matrix: z.array(finite).length(16) }),
]) satisfies z.ZodType<CadEntity>;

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
  z.object({ op: z.literal('sysvar.set'), name: z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/), before: z.unknown(), after: z.unknown() }),
]);

export const DocumentSnapshotSchema = z.object({
  format: z.literal('opencad.document'),
  version: z.literal(1),
  sysvars: z.record(z.unknown()),
  layers: z.array(LayerSchema).max(10_000),
  entities: z.array(EntitySchema).max(2_000_000),
});
