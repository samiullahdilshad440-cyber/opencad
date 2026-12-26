import { annoScale } from '../entities/annoscale';
import type { CadEntity, DimMeta, InsertEntity } from '../entities/types';
import { associate } from './dimrefs';
import type { CommandContext } from './types';

/** Set while an associative dimension is being rebuilt, so it keeps its existing attachments. */
let regenerating = false;
export const whileRegenerating = <T>(fn: () => T): T => {
  regenerating = true;
  try { return fn(); } finally { regenerating = false; }
};

/** Next free anonymous block name with the given prefix (*D1, *D2 … for dimensions). */
export const nextAnonName = (doc: CommandContext['doc'], prefix: string): string => {
  let n = 0;
  for (const name of doc.blocks.keys()) {
    if (name.startsWith(prefix.toUpperCase())) { const k = Number(name.slice(prefix.length)); if (Number.isFinite(k)) n = Math.max(n, k); }
  }
  return `${prefix}${n + 1}`;
};

/** True for the anonymous blocks that hold a dimension's pieces. */
export const isDimension = (e: CadEntity): e is InsertEntity & { dim: DimMeta } => e.type === 'INSERT' && !!e.dim;

/**
 * Run `draw` (which adds a dimension's lines, arrows and text) and gather what
 * it added into one dimension object: an anonymous block (*Dn) referenced at
 * the origin, like AutoCAD's dimension blocks. It selects, moves and erases as
 * one object, EXPLODE breaks it up, and DIMBASELINE/DIMCONTINUE read `meta`.
 * DIMASSOC=0 keeps the pieces separate (AutoCAD's exploded dimensions).
 */
export const asDimension = <T>(ctx: CommandContext, meta: DimMeta, draw: () => T): T => {
  const doc = ctx.doc;
  // DIMASSOC=2 (the default): attach the defining points to the objects they sit on.
  const mode = doc.sysvars.DIMASSOC;
  if (!regenerating && mode !== 0 && mode !== 1) {
    const a = associate(doc, meta);
    if (a || meta.assoc) meta.assoc = { ...a, ...meta.assoc };
  }
  const before = new Set(doc.entities.keys());
  const result = draw();
  ctx.doc.sysvars._LASTDIM = meta;
  if (doc.sysvars.DIMASSOC === 0) return result;
  const added = [...doc.entities.values()].filter((e) => !before.has(e.handle));
  if (added.length < 2) return result;
  const props = { layer: added[0]!.layer, color: added[0]!.color, linetype: added[0]!.linetype, lineweight: added[0]!.lineweight };
  // Pieces go on layer 0 with ByBlock properties, so the dimension follows its own layer and colour.
  const pieces = added.map((e) => ({ ...structuredClone(e), layer: '0', color: { kind: 'aci', index: 0 }, linetype: 'ByBlock', lineweight: -2 }) as CadEntity);
  const name = nextAnonName(doc, '*D');
  doc.batch(() => {
    for (const e of added) doc.deleteEntity(e.handle);
    doc.setBlock({ name, description: 'Dimension', entities: pieces });
    doc.addEntity({
      type: 'INSERT', block: name, position: { x: 0, y: 0 }, xAxis: { x: 1, y: 0 }, yAxis: { x: 0, y: 1 }, entities: pieces, dim: meta,
      // Annotative dimension style: drawn at CANNOSCALE (dimScale) and tagged with it.
      ...(doc.sysvars.DIMANNO === 1 && !regenerating && { anno: { scales: [annoScale(doc)], at: annoScale(doc) } }),
    } as Omit<InsertEntity, 'handle' | 'layer' | 'color' | 'linetype' | 'lineweight'>, props);
  });
  return result;
};
