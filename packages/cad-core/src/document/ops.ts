import type { CadEntity, Handle, Layer } from '../entities/types';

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
  | { op: 'sysvar.set'; name: string; before: unknown; after: unknown };

export const invertOp = (o: DocOp): DocOp => {
  switch (o.op) {
    case 'entity.create': return { op: 'entity.delete', entity: o.entity };
    case 'entity.delete': return { op: 'entity.create', entity: o.entity };
    case 'entity.modify': return { op: 'entity.modify', before: o.after, after: o.before };
    case 'layer.create': return { op: 'layer.delete', layer: o.layer };
    case 'layer.delete': return { op: 'layer.create', layer: o.layer };
    case 'layer.modify': return { op: 'layer.modify', before: o.after, after: o.before };
    case 'sysvar.set': return { op: 'sysvar.set', name: o.name, before: o.after, after: o.before };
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
