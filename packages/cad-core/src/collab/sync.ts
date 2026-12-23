import type { CadDocument, DocumentSnapshot } from '../document/CadDocument';
import { invertOp, opKeys, type DocOp } from '../document/ops';

/**
 * Shared rules for real-time collaboration, used by both the browser client
 * and the server's authoritative copy of the drawing.
 *
 * Ops replace whole objects, so concurrency control is optimistic and per
 * object: an op applies only if the object still looks exactly like the op's
 * `before`. Whoever reaches the server first wins; the other person's change
 * to that same object is rolled back on their screen. Changes to different
 * objects never conflict.
 */

/** Structural equality for JSON-like values. Keys holding `undefined` count as absent (JSON drops them). */
export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], bb[i])) return false;
    return true;
  }
  const ao = a as Record<string, unknown>, bo = b as Record<string, unknown>;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  if (ak.length !== bk.length) return false;
  for (const k of ak) if (!deepEqual(ao[k], bo[k])) return false;
  return true;
};

/** Why `op` can't be applied to `doc` right now, or null when it can. */
export const conflictOf = (doc: CadDocument, op: DocOp): string | null => {
  switch (op.op) {
    case 'entity.create':
      return doc.entities.has(op.entity.handle) ? `object ${op.entity.handle} already exists` : null;
    case 'entity.delete': {
      const cur = doc.entities.get(op.entity.handle);
      if (!cur) return `object ${op.entity.handle} was already erased`;
      return deepEqual(cur, op.entity) ? null : `object ${op.entity.handle} was changed by someone else`;
    }
    case 'entity.modify': {
      if (op.before.handle !== op.after.handle) return 'an object cannot change its handle';
      const cur = doc.entities.get(op.after.handle);
      if (!cur) return `object ${op.after.handle} was erased by someone else`;
      return deepEqual(cur, op.before) ? null : `object ${op.after.handle} was changed by someone else`;
    }
    case 'layer.create':
      return doc.layers.has(op.layer.name) ? `layer "${op.layer.name}" already exists` : null;
    case 'layer.delete': {
      const cur = doc.layers.get(op.layer.name);
      if (!cur) return `layer "${op.layer.name}" was already deleted`;
      if (!deepEqual(cur, op.layer)) return `layer "${op.layer.name}" was changed by someone else`;
      for (const e of doc.entities.values()) if (e.layer === op.layer.name) return `layer "${op.layer.name}" has objects on it again`;
      return null;
    }
    case 'layer.modify': {
      const cur = doc.layers.get(op.before.name);
      if (!cur) return `layer "${op.before.name}" was deleted by someone else`;
      if (!deepEqual(cur, op.before)) return `layer "${op.before.name}" was changed by someone else`;
      if (op.before.name !== op.after.name && doc.layers.has(op.after.name)) return `layer "${op.after.name}" already exists`;
      return null;
    }
    case 'sysvar.set':
      return null; // last writer wins
    case 'block.set': {
      const cur = doc.getBlock(op.name) ?? null;
      if (!deepEqual(cur, op.before)) return `block "${op.name}" was changed by someone else`;
      if (!op.after) for (const e of doc.entities.values()) if (e.type === 'INSERT' && e.block.toUpperCase() === op.name.toUpperCase()) return `block "${op.name}" is in use again`;
      return null;
    }
  }
};

/** Sysvar ops record the value they replace; re-base that on what the document holds now. */
const current = (doc: CadDocument, op: DocOp): DocOp =>
  op.op === 'sysvar.set' ? { ...op, before: doc.sysvars[op.name] } : op;

/**
 * Apply a batch all-or-nothing. Returns the ops as applied (sysvar `before`
 * values re-based) or, on a conflict, rolls back and returns the reason.
 */
export const applyBatch = (doc: CadDocument, ops: readonly DocOp[]): { ok: true; applied: DocOp[] } | { ok: false; reason: string; index: number } => {
  const applied: DocOp[] = [];
  let failure: { reason: string; index: number } | null = null;
  doc.batch(() => {
    for (let i = 0; i < ops.length; i++) {
      const reason = conflictOf(doc, ops[i]!);
      if (reason) { failure = { reason, index: i }; break; }
      const op = current(doc, ops[i]!);
      doc.applyOp(op);
      applied.push(op);
    }
    if (failure) for (let i = applied.length - 1; i >= 0; i--) doc.applyOp(invertOp(applied[i]!));
  });
  return failure ? { ok: false, ...(failure as { reason: string; index: number }) } : { ok: true, applied };
};

export const keysOf = (ops: readonly DocOp[]): Set<string> => {
  const s = new Set<string>();
  for (const o of ops) for (const k of opKeys(o)) s.add(k);
  return s;
};

export const intersects = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const k of small) if (big.has(k)) return true;
  return false;
};

/**
 * Ops that turn `doc` into `target`, for whole-drawing replacement while
 * keeping everything undoable and shareable (restore an old version, resync
 * after a long time offline). Layers are created before objects and deleted
 * after them so every op is valid when applied in order.
 */
export const diffToSnapshot = (doc: CadDocument, target: DocumentSnapshot, { sysvars = [] as readonly string[] } = {}): DocOp[] => {
  const ops: DocOp[] = [];
  const targetLayers = new Map(target.layers.map((l) => [l.name, l]));
  const targetEntities = new Map(target.entities.map((e) => [e.handle, e]));
  const targetBlocks = new Map((target.blocks ?? []).map((b) => [b.name.toUpperCase(), b]));
  for (const b of targetBlocks.values()) {
    const cur = doc.getBlock(b.name) ?? null;
    if (!deepEqual(cur, b)) ops.push({ op: 'block.set', name: b.name, before: cur, after: b });
  }
  for (const l of target.layers) {
    const cur = doc.layers.get(l.name);
    if (!cur) ops.push({ op: 'layer.create', layer: l });
    else if (!deepEqual(cur, l)) ops.push({ op: 'layer.modify', before: cur, after: l });
  }
  for (const e of doc.entities.values()) if (!targetEntities.has(e.handle)) ops.push({ op: 'entity.delete', entity: e });
  for (const e of target.entities) {
    const cur = doc.entities.get(e.handle);
    if (!cur) ops.push({ op: 'entity.create', entity: e });
    else if (!deepEqual(cur, e)) ops.push({ op: 'entity.modify', before: cur, after: e });
  }
  for (const l of doc.layers.values()) if (!targetLayers.has(l.name)) ops.push({ op: 'layer.delete', layer: l });
  for (const [k, b] of doc.blocks) if (!targetBlocks.has(k)) ops.push({ op: 'block.set', name: b.name, before: b, after: null });
  for (const name of sysvars) {
    if (name in target.sysvars && !deepEqual(doc.sysvars[name], target.sysvars[name])) {
      ops.push({ op: 'sysvar.set', name, before: doc.sysvars[name], after: target.sysvars[name] });
    }
  }
  return ops;
};

/**
 * System variables that belong to the drawing and are shared with
 * collaborators. Everything else (current layer, ortho, snap, osnap modes…)
 * is personal, as in AutoCAD where those live in each user's session.
 */
export const SHARED_SYSVARS: ReadonlySet<string> = new Set([
  'LUNITS', 'LUPREC', 'INSUNITS', 'LTSCALE', 'TEXTSIZE',
  'DIMSCALE', 'DIMTXT', 'DIMASZ', 'DIMTSZ', 'DIMEXO', 'DIMEXE', 'DIMGAP',
]);

/** Whether a local op should be sent to collaborators. */
export const isSharedOp = (op: DocOp): boolean => op.op !== 'sysvar.set' || SHARED_SYSVARS.has(op.name);
