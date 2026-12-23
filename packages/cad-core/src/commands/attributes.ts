import type { AttDef, CadEntity, Handle, InsertEntity, TextEntity } from '../entities/types';
import { attDefs, attribDefaults } from './blocks';
import { isPoint, selectObjects } from './builtins';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Block attributes: ATTDEF defines a named text field inside a block; each
 * reference stores its own value per tag (InsertEntity.attribs). ATTEDIT and
 * -ATTEDIT change values, ATTDISP shows or hides them, ATTSYNC brings
 * references in line with a redefined block.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const num = (ctx: CommandContext, k: string, d: number) => (typeof ctx.doc.sysvars[k] === 'number' ? (ctx.doc.sysvars[k] as number) : d);

export const hasAttributes = (e: CadEntity): boolean => e.type === 'INSERT' && !e.dim && attDefs(e).length > 0;

/** Editable (non-constant) attributes of a reference, with their current values. */
export const attributeRows = (e: InsertEntity): { tag: string; prompt: string; value: string; invisible: boolean }[] =>
  attDefs(e).filter((t) => !t.attdef.constant).map((t) => ({
    tag: t.attdef.tag, prompt: t.attdef.prompt || t.attdef.tag, value: e.attribs?.[t.attdef.tag] ?? t.attdef.default, invisible: !!t.attdef.invisible,
  }));

/** Set attribute values on a reference (one undo step). */
export const setAttributes = (ctx: { doc: CommandContext['doc'] }, h: Handle, values: Record<string, string>): void => {
  ctx.doc.modifyEntity(h, (x) => (x.type === 'INSERT' ? { ...x, attribs: { ...x.attribs, ...values } } : x));
};

const validTag = (t: string) => /^[^\s!]+$/.test(t);

const ATTDEF: CommandDefinition = {
  name: 'ATTDEF',
  *run(ctx) {
    const mode: Omit<AttDef, 'tag' | 'prompt' | 'default'> = {};
    const flags = () => [mode.invisible ? 'I' : 'i', mode.constant ? 'C' : 'c', mode.preset ? 'P' : 'p'].join(' ');
    for (;;) {
      ctx.print(`Current attribute modes: Invisible=${mode.invisible ? 'Y' : 'N'} Constant=${mode.constant ? 'Y' : 'N'} Preset=${mode.preset ? 'Y' : 'N'}  (${flags()})`);
      const r = yield { type: 'keyword', message: 'Enter an option to change [Invisible/Constant/Preset]', keywords: ['Invisible', 'Constant', 'Preset'], allowNone: true };
      if (r.kind !== 'keyword') break;
      if (r.value === 'Invisible') mode.invisible = !mode.invisible;
      else if (r.value === 'Constant') mode.constant = !mode.constant;
      else mode.preset = !mode.preset;
    }
    let tag = '';
    for (;;) {
      const r = yield { type: 'string', message: 'Enter attribute tag name' };
      if (r.kind !== 'string') return;
      tag = r.value.trim().toUpperCase();
      if (tag && validTag(tag)) break;
      ctx.print('Tags cannot be empty or contain spaces or "!".');
    }
    let prompt = '';
    if (!mode.constant) {
      const p = yield { type: 'string', message: 'Enter attribute prompt', defaultValue: tag };
      if (p.kind !== 'string') return;
      prompt = p.value;
    }
    const d = yield { type: 'string', message: mode.constant ? 'Enter attribute value' : 'Enter default attribute value', allowNone: true };
    if (d.kind !== 'string' && d.kind !== 'none') return;
    const def = d.kind === 'string' ? d.value : '';
    const s = yield { type: 'point', message: 'Specify start point of text' };
    if (!isPoint(s)) return;
    const h = yield { type: 'distance', message: 'Specify text height', defaultValue: num(ctx, 'TEXTSIZE', 2.5), base: s.point };
    if (h.kind !== 'number' && h.kind !== 'none') return;
    const height = h.kind === 'number' && h.value > 0 ? h.value : num(ctx, 'TEXTSIZE', 2.5);
    const a = yield { type: 'angle', message: 'Specify rotation angle of text', defaultValue: 0, base: s.point };
    if (a.kind !== 'number' && a.kind !== 'none') return;
    const style = typeof ctx.doc.sysvars.TEXTSTYLE === 'string' ? (ctx.doc.sysvars.TEXTSTYLE as string) : 'Standard';
    ctx.doc.addEntity({
      type: 'TEXT', position: s.point, height, rotation: a.kind === 'number' ? a.value : 0, value: tag, style,
      attdef: { tag, prompt, default: def, ...mode },
    } as Omit<TextEntity, 'handle' | 'layer' | 'color' | 'linetype' | 'lineweight'>);
    ctx.print(`Attribute "${tag}" defined. Include it in a BLOCK to give each reference its own value.`);
  },
};

/** Edit one reference's values at the command line: one prompt per attribute. */
export function* editValues(ctx: CommandContext, e: InsertEntity): Gen<boolean> {
  const rows = attributeRows(e);
  if (!rows.length) { ctx.print('That block has no editable attributes.'); return true; }
  const out: Record<string, string> = {};
  for (const r of rows) {
    const v = yield { type: 'string', message: `${r.prompt} (${r.tag})`, defaultValue: r.value, allowNone: true };
    if (v.kind === 'string') out[r.tag] = v.value;
    else if (v.kind !== 'none') return false;
  }
  setAttributes(ctx, e.handle, out);
  return true;
}

function* pickAttributed(ctx: CommandContext): Gen<InsertEntity | null> {
  for (;;) {
    const r = yield { type: 'entity', message: 'Select block reference' };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle);
    if (hasAttributes(e)) return e as InsertEntity;
    ctx.print((e as CadEntity).type === 'INSERT' ? 'That block has no attributes.' : 'Object is not a block reference.');
  }
}

/** ATTEDIT / EATTEDIT: the Edit Attributes dialog in the app, value prompts at the command line otherwise. */
const ATTEDIT: CommandDefinition = {
  name: 'ATTEDIT',
  *run(ctx, { dash }) {
    if (dash) { yield* attEditDash(ctx); return; }
    const e = yield* pickAttributed(ctx);
    if (!e) return;
    if (ctx.host.editAttributes) { ctx.host.editAttributes(e.handle); return; }
    yield* editValues(ctx, e);
  },
};

const match = (spec: string, v: string) => {
  if (spec === '*' || !spec) return true;
  const re = new RegExp(`^${spec.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  return re.test(v);
};

/** -ATTEDIT: one at a time, or a global find-and-replace across many references. */
function* attEditDash(ctx: CommandContext): Gen<void> {
  {
    const one = yield { type: 'keyword', message: 'Edit attributes one at a time?', keywords: ['Yes', 'No'], defaultValue: 'Yes' };
    if (one.kind !== 'keyword') return;
    const specs: string[] = [];
    for (const m of ['Enter block name specification', 'Enter attribute tag specification', 'Enter attribute value specification']) {
      const r = yield { type: 'string', message: m, defaultValue: '*' };
      if (r.kind !== 'string') return;
      specs.push(r.value.trim() || '*');
    }
    const [bSpec, tSpec, vSpec] = specs as [string, string, string];
    const hs = yield* selectObjects(ctx);
    const refs = hs.map((h) => ctx.doc.require(h)).filter((e): e is InsertEntity => hasAttributes(e)).filter((e) => match(bSpec, e.block));
    const hits = refs.flatMap((e) => attributeRows(e).filter((r) => match(tSpec, r.tag) && match(vSpec, r.value)).map((r) => ({ e, r })));
    ctx.print(`${plural(hits.length, 'attribute')} selected.`);
    if (!hits.length) return;
    if (one.value === 'Yes') {
      for (const { e, r } of hits) {
        const v = yield { type: 'string', message: `New value for ${r.tag} in "${e.block}"`, defaultValue: r.value, allowNone: true };
        if (v.kind === 'string') setAttributes(ctx, e.handle, { [r.tag]: v.value });
        else if (v.kind !== 'none') return;
      }
      return;
    }
    const from = yield { type: 'string', message: 'Enter string to change' };
    if (from.kind !== 'string' || !from.value) return;
    const to = yield { type: 'string', message: 'Enter new string', allowNone: true };
    if (to.kind !== 'string' && to.kind !== 'none') return;
    const repl = to.kind === 'string' ? to.value : '';
    let n = 0;
    ctx.doc.batch(() => {
      for (const { e, r } of hits) {
        if (!r.value.includes(from.value)) continue;
        setAttributes(ctx, e.handle, { [r.tag]: r.value.split(from.value).join(repl) });
        n++;
      }
    });
    ctx.print(`${plural(n, 'attribute')} changed.`);
  }
}

/** ATTDISP: Normal shows attributes as defined, ON shows invisible ones too, OFF hides them all (ATTMODE 1/2/0). */
const ATTDISP: CommandDefinition = {
  name: 'ATTDISP',
  *run(ctx) {
    const cur = num(ctx, 'ATTMODE', 1);
    const names = ['OFF', 'Normal', 'ON'];
    const r = yield { type: 'keyword', message: 'Enter attribute visibility setting', keywords: ['Normal', 'ON', 'OFF'], defaultValue: names[cur] ?? 'Normal' };
    if (r.kind !== 'keyword') return;
    ctx.doc.setSysVar('ATTMODE', names.indexOf(r.value));
  },
};

/** ATTSYNC: give references of a block the attributes its definition has now (new tags get defaults, removed tags go). */
const ATTSYNC: CommandDefinition = {
  name: 'ATTSYNC',
  *run(ctx) {
    let name: string | null = null;
    for (;;) {
      const r = yield { type: 'string', message: 'Enter name of block to synchronize or [?/Select]', allowNone: true };
      if (r.kind !== 'string') return;
      const v = r.value.trim();
      if (v === '?') { ctx.print([...ctx.doc.blocks.values()].filter((b) => attDefs(b).length).map((b) => `  ${b.name}`).join('\n') || 'No blocks have attributes.'); continue; }
      if (/^s(elect)?$/i.test(v)) {
        const e = yield { type: 'entity', message: 'Select a block' };
        if (e.kind !== 'entity') return;
        const x = ctx.doc.require(e.handle);
        if (x.type !== 'INSERT') { ctx.print('Object is not a block reference.'); continue; }
        name = x.block;
      } else name = v;
      break;
    }
    const def = ctx.doc.getBlock(name);
    if (!def) { ctx.print(`Block "${name}" not found.`); return; }
    if (!attDefs(def).length) { ctx.print(`Block "${def.name}" has no attributes.`); return; }
    const refs = [...ctx.doc.entities.values()].filter((e): e is InsertEntity => e.type === 'INSERT' && e.block.toUpperCase() === def.name.toUpperCase());
    ctx.doc.batch(() => {
      for (const e of refs) {
        const values = attribDefaults(def, e.attribs);
        ctx.doc.modifyEntity(e.handle, (x) => {
          const { attribs: _a, ...rest } = x as InsertEntity;
          return { ...rest, entities: def.entities, ...(values && { attribs: values }) } as InsertEntity;
        });
      }
    });
    ctx.print(`ATTSYNC block ${def.name}: ${plural(refs.length, 'reference')} synchronized.`);
  },
};

/** Describe an attribute definition for TEXTEDIT / LIST. */
export const describeAttDef = (d: AttDef) =>
  `Tag: ${d.tag}  Prompt: ${d.prompt}  Default: ${d.default}${d.invisible ? '  Invisible' : ''}${d.constant ? '  Constant' : ''}${d.preset ? '  Preset' : ''}`;

const EATTEDIT: CommandDefinition = { ...ATTEDIT, name: 'EATTEDIT' };

export const ATTRIBUTE_COMMANDS: CommandDefinition[] = [ATTDEF, ATTEDIT, EATTEDIT, ATTDISP, ATTSYNC];
