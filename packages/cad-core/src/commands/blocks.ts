import type { CadDocument } from '../document/CadDocument';
import { insertAffine, transformEntity } from '../entities/geometry';
import type { AttDef, BlockDef, CadEntity, EntityBase, Handle, InsertEntity, TextEntity } from '../entities/types';
import type { Affine2 } from '../math/affine';
import { rad2deg } from '../math/angle';
import type { Vec2 } from '../math/vec';
import { isPoint, selectObjects } from './builtins';
import { formatNumber } from './coords';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Blocks: BLOCK (-BLOCK), INSERT (-INSERT), BEDIT / BCLOSE, plus the helpers
 * XREF uses to attach another drawing as a block. A block reference stores
 * a copy of its definition (see InsertEntity), so every redefinition also
 * updates the references — one undoable step, shared with collaborators.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;

const translate = (dx: number, dy: number): Affine2 => ({ a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
export const invertAffine = (m: Affine2): Affine2 => {
  const det = m.a * m.d - m.b * m.c;
  const a = m.d / det, b = -m.b / det, c = -m.c / det, d = m.a / det;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
};

/** Strip an entity to block-definition form (document-only fields stay, handle kept for identity). */
const toBlockCoords = (e: CadEntity, m: Affine2): CadEntity => transformEntity(e, m);

const listBlocks = (ctx: CommandContext) => {
  const defs = [...ctx.doc.blocks.values()].filter((b) => !b.name.startsWith('*'));
  if (!defs.length) { ctx.print('No blocks defined in this drawing.'); return; }
  ctx.print('Defined blocks:');
  for (const b of defs) {
    const refs = [...ctx.doc.entities.values()].filter((e) => e.type === 'INSERT' && e.block.toUpperCase() === b.name.toUpperCase()).length;
    ctx.print(`  "${b.name}"  ${b.entities.length} object${b.entities.length === 1 ? '' : 's'}, ${refs} reference${refs === 1 ? '' : 's'}${b.description ? ` — ${b.description}` : ''}`);
  }
};

/** Define or redefine a block and bring every reference up to date. */
export const defineBlock = (doc: CadDocument, def: BlockDef): number => {
  let updated = 0;
  doc.batch(() => {
    doc.setBlock(def);
    for (const e of [...doc.entities.values()]) {
      if (e.type !== 'INSERT' || e.block.toUpperCase() !== def.name.toUpperCase()) continue;
      doc.modifyEntity(e.handle, (x) => ({ ...(x as InsertEntity), block: def.name, entities: def.entities }));
      updated++;
    }
  });
  return updated;
};

/** A block's attribute definitions, in drawing order. */
export const attDefs = (def: { entities: CadEntity[] }): (TextEntity & { attdef: AttDef })[] =>
  def.entities.filter((e): e is TextEntity & { attdef: AttDef } => e.type === 'TEXT' && !!e.attdef);

/** Values for a new reference: the given ones, defaults for the rest (constants are never stored). */
export const attribDefaults = (def: { entities: CadEntity[] }, given: Record<string, string> = {}): Record<string, string> | undefined => {
  const out: Record<string, string> = {};
  for (const t of attDefs(def)) if (!t.attdef.constant) out[t.attdef.tag] = given[t.attdef.tag] ?? t.attdef.default;
  return Object.keys(out).length ? out : undefined;
};

/** Place a reference to a defined block. */
export const insertBlock = (
  doc: CadDocument, name: string, at: Vec2, scale = 1, rotation = 0, props: Partial<EntityBase> = {}, attribs?: Record<string, string>,
): InsertEntity => {
  const def = doc.getBlock(name);
  if (!def) throw new Error(`Block "${name}" not found`);
  const c = Math.cos(rotation), s = Math.sin(rotation), k = Math.abs(scale), sx = scale;
  const values = attribDefaults(def, attribs);
  return doc.addEntity({
    type: 'INSERT', block: def.name, position: { x: at.x, y: at.y },
    xAxis: { x: c * sx, y: s * sx }, yAxis: { x: -s * k, y: c * k }, entities: def.entities, ...(values && { attribs: values }),
  } as Omit<InsertEntity, keyof EntityBase>, props) as InsertEntity;
};

/** INSERT's "Enter attribute values" prompts (ATTREQ=1). Preset and constant attributes take their defaults. */
export function* askAttributes(ctx: CommandContext, def: { entities: CadEntity[] }): Gen<Record<string, string> | null> {
  const out: Record<string, string> = {};
  const ask = attDefs(def).filter((t) => !t.attdef.constant && !t.attdef.preset);
  if (!ask.length || ctx.doc.sysvars.ATTREQ === 0) return out;
  ctx.print('Enter attribute values');
  for (const t of ask) {
    const d = t.attdef;
    const r = yield { type: 'string', message: d.prompt || d.tag, allowNone: true, ...(d.default ? { defaultValue: d.default } : {}) };
    if (r.kind === 'string') out[d.tag] = r.value;
    else if (r.kind === 'none') out[d.tag] = d.default;
    else return null;
  }
  return out;
}

/** Block from drawing contents (XREF attach / insert a file): base point at the origin. */
export const blockFromEntities = (name: string, entities: CadEntity[], description = ''): BlockDef => ({
  name, description, entities: entities.filter((e) => (e.space ?? 'model') === 'model').map((e) => structuredClone(e)),
});

function* askName(ctx: CommandContext, message: string, def?: string): Gen<string | null> {
  for (;;) {
    const r = yield { type: 'string', message, ...(def ? { defaultValue: def } : {}) };
    if (r.kind !== 'string') return null;
    const v = r.value.trim();
    if (v === '?') { listBlocks(ctx); continue; }
    if (!v) return def ?? null;
    return v;
  }
}

const BLOCK: CommandDefinition = {
  name: 'BLOCK',
  *run(ctx, { dash }) {
    const name = yield* askName(ctx, 'Enter block name or [?]');
    if (!name) return;
    if (!/^[^<>/\\":;?*|,=`]{1,255}$/.test(name)) { ctx.print(`Invalid block name "${name}".`); return; }
    const existing = ctx.doc.getBlock(name);
    if (existing) {
      const r = yield { type: 'keyword', message: `Block "${existing.name}" already exists. Redefine it?`, keywords: ['Yes', 'No'], defaultValue: 'No' };
      if (r.kind !== 'keyword' || r.value !== 'Yes') return;
    }
    const b = yield { type: 'point', message: 'Specify insertion base point' };
    if (!isPoint(b)) return;
    const hs = yield* selectObjects(ctx);
    if (!hs.length) { ctx.print('No objects selected: the block was not defined.'); return; }
    const ents = hs.map((h) => ctx.doc.require(h));
    if (ents.some((e) => e.type === 'INSERT' && e.block.toUpperCase() === name.toUpperCase())) { ctx.print('A block cannot contain a reference to itself.'); return; }
    const toLocal = translate(-b.point.x, -b.point.y);
    const def: BlockDef = { name: existing?.name ?? name, description: existing?.description ?? '', entities: ents.map((e) => toBlockCoords(e, toLocal)) };
    let updated = 0;
    ctx.doc.batch(() => {
      updated = defineBlock(ctx.doc, def);
      for (const h of hs) ctx.doc.deleteEntity(h);
      // BLOCK converts the selection into a reference (the dialog's default); -BLOCK just removes it, like AutoCAD.
      if (!dash) insertBlock(ctx.doc, def.name, b.point, 1, 0, { layer: ents[0]!.layer });
    });
    ctx.print(existing ? `Block "${def.name}" redefined (${updated} reference${updated === 1 ? '' : 's'} updated).` : `Block "${def.name}" defined with ${ents.length} object${ents.length === 1 ? '' : 's'}.`);
  },
};

const INSERT: CommandDefinition = {
  name: 'INSERT',
  *run(ctx) {
    const last = ctx.doc.sysvars.INSNAME as string | undefined;
    const name = yield* askName(ctx, 'Enter block name or [?]', last && ctx.doc.getBlock(last) ? last : undefined);
    if (!name) return;
    const def = ctx.doc.getBlock(name);
    if (!def) { ctx.print(`Block "${name}" not found. Use BLOCK to define it, or XREF to attach a drawing file.`); return; }
    ctx.doc.sysvars.INSNAME = def.name;
    let scale = 1, rot = 0, preset = false;
    let at: Vec2 | null = null;
    for (;;) {
      const r = yield { type: 'point', message: 'Specify insertion point or [Scale/Rotate]', keywords: ['Scale', 'Rotate'] };
      if (r.kind === 'keyword') {
        if (r.value === 'Scale') {
          const s = yield { type: 'distance', message: 'Specify scale factor for XYZ axes', defaultValue: scale };
          if (s.kind === 'number' && s.value !== 0) { scale = s.value; preset = true; }
        } else {
          const a = yield { type: 'angle', message: 'Specify rotation angle', defaultValue: rad2deg(rot) };
          if (a.kind === 'number') { rot = a.value; preset = true; }
        }
        continue;
      }
      if (!isPoint(r)) return;
      at = r.point;
      break;
    }
    if (!preset) {
      const s = yield { type: 'distance', message: 'Enter scale factor (negative mirrors)', defaultValue: 1 };
      if (s.kind === 'number' && s.value !== 0) scale = s.value;
      else if (s.kind !== 'none' && s.kind !== 'string') return;
      const a = yield { type: 'angle', message: 'Specify rotation angle', defaultValue: 0, base: at };
      if (a.kind === 'number') rot = a.value;
      else if (a.kind !== 'none' && a.kind !== 'string') return;
    }
    const values = yield* askAttributes(ctx, def);
    if (!values) return;
    insertBlock(ctx.doc, def.name, at, scale, rot, {}, values);
    ctx.print(`Inserted "${def.name}" at scale ${formatNumber(scale, 4)}, rotation ${formatNumber(rad2deg(rot), 0)}°.`);
  },
};

// ─── Block editor ──────────────────────────────────────────────────────────

interface EditSession { name: string; affine: Affine2; before: Set<Handle>; copies: Set<Handle>; removed: InsertEntity | null }
const sessions = new WeakMap<CadDocument, EditSession>();
export const blockEditSession = (doc: CadDocument) => sessions.get(doc) ?? null;

const BEDIT: CommandDefinition = {
  name: 'BEDIT',
  *run(ctx) {
    if (sessions.get(ctx.doc)) { ctx.print(`Already editing block "${sessions.get(ctx.doc)!.name}". Type BCLOSE first.`); return; }
    let ref: InsertEntity | null = null;
    const pre = ctx.preselection.map((h) => ctx.doc.get(h)).find((e): e is InsertEntity => e?.type === 'INSERT');
    if (pre) ref = pre;
    let name = ref?.block ?? null;
    if (!name) {
      if (![...ctx.doc.blocks.keys()].some((n) => !n.startsWith('*'))) { ctx.print('No blocks defined. Use BLOCK to create one first.'); return; }
      const r = yield { type: 'string', message: 'Enter block name to edit, or press Enter to select a block reference' };
      if (r.kind !== 'string' && r.kind !== 'none') return;
      const typed = r.kind === 'string' ? r.value.trim() : '';
      if (typed === '?') { listBlocks(ctx); return; }
      if (typed) name = typed;
      else {
        const p = yield { type: 'entity', message: 'Select a block reference' };
        if (p.kind !== 'entity') return;
        const e = ctx.doc.require(p.handle);
        if (e.type !== 'INSERT') { ctx.print('That is not a block reference.'); return; }
        ref = e; name = e.block;
      }
    }
    const def = ctx.doc.getBlock(name);
    if (!def) { ctx.print(`Block "${name}" not found.`); return; }
    if (def.xref) { ctx.print(`"${def.name}" is an external reference to ${def.xref}. Edit that drawing and use XREF Reload, or XREF Bind to make it a normal block.`); return; }
    const affine = ref ? insertAffine(ref) : translate(0, 0);
    const before = new Set(ctx.doc.entities.keys());
    const copies = new Set<Handle>();
    ctx.doc.batch(() => {
      if (ref) ctx.doc.deleteEntity(ref.handle);
      // addEntity keeps the copy's own properties and gives it a fresh handle.
      for (const c of def.entities) copies.add(ctx.doc.addEntity({ ...transformEntity(c, affine), space: ref?.space ?? 'model' } as never).handle);
    });
    sessions.set(ctx.doc, { name: def.name, affine, before, copies, removed: ref });
    ctx.doc.sysvars.BLOCKEDITOR = 1;
    ctx.print(`Editing block "${def.name}" in place (${def.entities.length} objects). Change, add or erase objects, then type BCLOSE to save or discard.`);
  },
};

const BCLOSE: CommandDefinition = {
  name: 'BCLOSE',
  *run(ctx) {
    const s = sessions.get(ctx.doc);
    if (!s) { ctx.print('The block editor is not open (use BEDIT).'); return; }
    const r = yield { type: 'keyword', message: `Save changes to block "${s.name}"?`, keywords: ['Save', 'Discard'], defaultValue: 'Save' };
    if (r.kind !== 'keyword' && r.kind !== 'none' && r.kind !== 'string') return;
    const save = r.kind !== 'keyword' || r.value === 'Save';
    const edited = [...ctx.doc.entities.values()].filter((e) => s.copies.has(e.handle) || !s.before.has(e.handle));
    const toLocal = invertAffine(s.affine);
    let updated = 0;
    ctx.doc.batch(() => {
      for (const e of edited) ctx.doc.deleteEntity(e.handle);
      if (save) {
        const def: BlockDef = { name: s.name, description: ctx.doc.getBlock(s.name)?.description ?? '', entities: edited.map((e) => toBlockCoords(e, toLocal)) };
        updated = defineBlock(ctx.doc, def);
      }
      if (s.removed) {
        const def = ctx.doc.getBlock(s.name);
        ctx.doc.addEntity({ ...s.removed, entities: def?.entities ?? s.removed.entities } as never);
        updated++;
      }
    });
    sessions.delete(ctx.doc);
    ctx.doc.sysvars.BLOCKEDITOR = 0;
    ctx.print(save ? `Block "${s.name}" saved (${edited.length} objects, ${updated} reference${updated === 1 ? '' : 's'} updated).` : `Changes to block "${s.name}" discarded.`);
  },
};

export const BLOCK_COMMANDS: CommandDefinition[] = [BLOCK, INSERT, BEDIT, BCLOSE];

/**
 * XREF: external references — drawings attached from files (XATTACH / XREF
 * Attach, which the app handles). Options: ? lists them, Reload re-reads a
 * file (every reference updates), Detach removes it and its references,
 * Bind turns it into an ordinary block.
 */
const XREF: CommandDefinition = {
  name: 'XREF',
  *run(ctx) {
    const xrefs = () => [...ctx.doc.blocks.values()].filter((b) => b.xref);
    const k = yield { type: 'keyword', message: 'Enter an option', keywords: ['?', 'Attach', 'Reload', 'Detach', 'Bind'], defaultValue: xrefs().length ? '?' : 'Attach' };
    if (k.kind !== 'keyword') return;
    if (k.value === 'Attach') {
      if (ctx.host.attachFile) ctx.host.attachFile(); else ctx.print('Attaching files needs the app (XATTACH).');
      return;
    }
    if (k.value === '?') {
      const list = xrefs();
      const uses = (n: string) => [...ctx.doc.entities.values()].filter((e) => e.type === 'INSERT' && e.block.toUpperCase() === n.toUpperCase()).length;
      ctx.print(list.length ? list.map((b) => `  "${b.name}"  ${b.xref}  (${uses(b.name)} reference${uses(b.name) === 1 ? '' : 's'})`).join('\n') : 'No external references. Use XATTACH to attach a drawing.');
      return;
    }
    const list = xrefs();
    if (!list.length) { ctx.print('No external references.'); return; }
    const r = yield { type: 'string', message: 'Enter xref name', ...(list.length === 1 && { defaultValue: list[0]!.name }) };
    if (r.kind !== 'string') return;
    const def = list.find((b) => b.name.toUpperCase() === r.value.trim().toUpperCase());
    if (!def) { ctx.print(`"${r.value.trim()}" is not an external reference.`); return; }
    if (k.value === 'Reload') {
      if (ctx.host.attachFile) { ctx.print(`Pick ${def.xref} (or its newer copy) to reload "${def.name}".`); ctx.host.attachFile(def.name); }
      else ctx.print('Reloading needs the app.');
      return;
    }
    if (k.value === 'Bind') {
      const { xref: _x, ...plain } = def;
      ctx.doc.setBlock({ ...plain, description: plain.description || `Bound from ${def.xref}` });
      ctx.print(`"${def.name}" is now an ordinary block.`);
      return;
    }
    const refs = [...ctx.doc.entities.values()].filter((e) => e.type === 'INSERT' && e.block.toUpperCase() === def.name.toUpperCase());
    ctx.doc.batch(() => {
      for (const e of refs) ctx.doc.deleteEntity(e.handle);
      ctx.doc.deleteBlock(def.name);
    });
    ctx.print(`"${def.name}" detached (${refs.length} reference${refs.length === 1 ? '' : 's'} removed).`);
  },
};

export const XREF_COMMANDS: CommandDefinition[] = [XREF];
