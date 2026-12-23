import type { BlockDef, CadEntity, Handle, Layer } from '../entities/types';

/**
 * Atomic, invertible document operations. These are the single source of truth
 * for mutations: undo/redo, WebSocket sync (ENTITY_CREATE/MODIFY/DELETE,
 * LAYER_UPDATE) and the server's revision log all speak this vocabulary.
 * Every op carries enough data to be inverted without consulting the document.
 */
export type DocOp =
  | { op: 'entity.create'; entity: CadEntity }
  | { op: 'entity.delete'; entity: CadEntity }
  | { op: 'entity.modify'; before: CadEntity; after: CadEntity }
  | { op: 'layer.create'; layer: Layer }
  | { op: 'layer.delete'; layer: Layer }
  | { op: 'layer.modify'; before: Layer; after: Layer }
  | { op: 'sysvar.set'; name: string; before: unknown; after: unknown }
  /** Create (before = null), redefine or delete (after = null) a block definition. */
  | { op: 'block.set'; name: string; before: BlockDef | null; after: BlockDef | null };

export const invertOp = (o: DocOp): DocOp => {
  switch (o.op) {
    case 'entity.create': return { op: 'entity.delete', entity: o.entity };
    case 'entity.delete': return { op: 'entity.create', entity: o.entity };
    case 'entity.modify': return { op: 'entity.modify', before: o.after, after: o.before };
    case 'layer.create': return { op: 'layer.delete', layer: o.layer };
    case 'layer.delete': return { op: 'layer.create', layer: o.layer };
    case 'layer.modify': return { op: 'layer.modify', before: o.after, after: o.before };
    case 'sysvar.set': return { op: 'sysvar.set', name: o.name, before: o.after, after: o.before };
    case 'block.set': return { op: 'block.set', name: o.name, before: o.after, after: o.before };
  }
};

export const opHandle = (o: DocOp): Handle | undefined => {
  switch (o.op) {
    case 'entity.create':
    case 'entity.delete': return o.entity.handle;
    case 'entity.modify': return o.after.handle;
    default: return undefined;
  }
};

/**
 * The pieces of drawing state an op reads and writes, as stable keys:
 * `e:<handle>`, `l:<layer name>`, `s:<sysvar>`. Two ops with no key in common
 * commute, which is what collaboration uses to skip needless rebases.
 */
export const opKeys = (o: DocOp): string[] => {
  switch (o.op) {
    case 'entity.create':
    case 'entity.delete': return [`e:${o.entity.handle}`];
    case 'entity.modify': return [`e:${o.after.handle}`];
    case 'layer.create':
    case 'layer.delete': return [`l:${o.layer.name}`];
    case 'layer.modify': return o.before.name === o.after.name ? [`l:${o.after.name}`] : [`l:${o.before.name}`, `l:${o.after.name}`];
    case 'sysvar.set': return [`s:${o.name}`];
    case 'block.set': return [`b:${o.name.toUpperCase()}`];
  }
};
