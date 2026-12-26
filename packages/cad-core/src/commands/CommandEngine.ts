import { expandGroups } from '../modify/select';
import { aliasEditCommand } from './pro';
import type { CadDocument } from '../document/CadDocument';
import type { Handle } from '../entities/types';
import { deg2rad } from '../math/angle';
import { angleOf, dist, polar, type Vec2 } from '../math/vec';
import { applyOrtho, OSNAP_OVERRIDES } from '../osnap/osnap';
import { ucsFromSysvars, ucsToWorld, worldToUcs } from '../math/ucs';
import { AliasRegistry } from './aliases';
import { isSettableSysvar, setvarCommand } from './annotate';
import { CoordParseError, formatNumber, parseCoordinate, parseLength } from './coords';
import type {
  CommandContext, CommandDefinition, CommandGenerator, CommandHost, Keyword, PromptRequest, PromptResult,
} from './types';

export interface EngineState {
  /** Active command name, or null at the "Command:" prompt. */
  command: string | null;
  prompt: PromptRequest | null;
  /** Fully formatted prompt line, e.g. "Specify next point or [Close/Undo]:" */
  promptText: string;
  /** One-shot osnap override typed at a point prompt (bitmask), or null. */
  osnapOverride: number | null;
}

export type EngineListener = (s: EngineState) => void;

/** One recorded input of the action recorder: a command start, typed text, a pick, a selection. */
export type MacroStep =
  | { k: 'cmd'; v: string }
  | { k: 'text'; v: string }
  | { k: 'pt'; p: Vec2 }
  | { k: 'sel'; h: Handle[] }
  | { k: 'ent'; h: Handle; p: Vec2 };

/** Saved action macros live in the drawing (sysvar _MACROS) so they travel with it. */
export const macroList = (doc: CadDocument): Record<string, MacroStep[]> =>
  (doc.sysvars._MACROS as Record<string, MacroStep[]> | undefined) ?? {};

/** Commands the recorder never records (they control it). */
const RECORDER_CMDS = new Set(['ACTRECORD', 'ACTSTOP', 'ACTUSERMESSAGE', 'ACTUSERINPUT', 'ACTPLAY', 'ACTMANAGER']);
export type HistoryListener = (line: string) => void;

const kwDisplay = (k: Keyword | string) => (typeof k === 'string' ? k : k.display);
const kwValue = (k: Keyword | string) => (typeof k === 'string' ? k : (k.value ?? k.display));
/** Shortcut = the capital letters of the display string ("eXit" → "X", "Close" → "C"). */
const kwShortcut = (k: Keyword | string) => {
  const caps = kwDisplay(k).replace(/[^A-Z0-9]/g, '');
  return caps || kwDisplay(k).toUpperCase();
};

export const formatPrompt = (p: PromptRequest): string => {
  let s = p.message;
  if (p.keywords?.length) s += ` or [${p.keywords.map(kwDisplay).join('/')}]`;
  if (p.defaultValue !== undefined && p.defaultValue !== '') {
    s += ` <${typeof p.defaultValue === 'number' ? formatNumber(p.defaultValue) : p.defaultValue}>`;
  }
  return s + ':';
};

/**
 * Drives command generators from command-line text, mouse picks and
 * selections. Completely UI-agnostic: the React shell feeds it events and
 * renders `state` + history; tests drive it with strings.
 */
export class CommandEngine {
  readonly aliases = new AliasRegistry();
  private defs = new Map<string, CommandDefinition>();
  private gen: CommandGenerator | null = null;
  private def: CommandDefinition | null = null;
  /** Commands interrupted by a transparent one ('ZOOM during LINE); resumed when it ends. */
  private pendingPickfirst: Handle[] | null = null;
  private selectionListeners = new Set<(h: Handle[]) => void>();
  /** Called when a command leaves objects selected (QSELECT …). */
  onSelection(fn: (h: Handle[]) => void): () => void { this.selectionListeners.add(fn); return () => this.selectionListeners.delete(fn); }
  private suspended: { gen: CommandGenerator; def: CommandDefinition; state: EngineState }[] = [];
  private lastCommand: string | null = null;
  private stateListeners = new Set<EngineListener>();
  private historyListeners = new Set<HistoryListener>();

  /** Current pickfirst selection (grips). */
  selection: Handle[] = [];
  previousSelection: Handle[] = [];
  /** Latest cursor position in world coords — used for direct distance entry. */
  cursor: Vec2 | null = null;
  /** Lines written to the history (also available via onHistory). */
  readonly history: string[] = [];

  state: EngineState = { command: null, prompt: null, promptText: 'Command:', osnapOverride: null };

  /** Action recorder: inputs collected since ACTRECORD, or null when not recording. */
  recording: MacroStep[] | null = null;
  private playing = false;
  /** A macro waiting for the command that asked for it (ACTPLAY) to finish. */
  private pendingMacro: MacroStep[] | null = null;
  private recordListeners = new Set<(on: boolean) => void>();
  onRecording(fn: (on: boolean) => void): () => void { this.recordListeners.add(fn); return () => this.recordListeners.delete(fn); }
  setRecording(on: boolean): void {
    this.recording = on ? [] : null;
    for (const l of this.recordListeners) l(on);
  }
  private rec(step: MacroStep): void { if (this.recording && !this.playing) this.recording.push(step); }

  /** Replay a recorded macro (after the current command, if one is running). */
  playMacro(steps: MacroStep[]): void {
    if (this.gen) { this.pendingMacro = steps; return; }
    this.playing = true;
    try {
      for (const s of steps) {
        switch (s.k) {
          case 'cmd': this.run(s.v); break;
          case 'text': this.submitText(s.v); break;
          case 'pt': this.submitPoint(s.p, { fromMouse: false }); break;
          case 'sel': this.submitSelection(s.h.filter((h) => this.doc.entities.has(h))); break;
          case 'ent': if (this.doc.entities.has(s.h)) this.submitEntity(s.h, s.p); break;
        }
      }
    } finally { this.playing = false; }
  }

  constructor(readonly doc: CadDocument, public host: CommandHost = {}) {
    this.register(aliasEditCommand(this.aliases), ...this.recorderCommands());
  }

  /**
   * The action recorder: ACTRECORD starts collecting every command, typed
   * answer, pick and selection; ACTSTOP saves them as a named macro, which
   * then runs by typing its name (or ACTPLAY / the Tool Palette).
   */
  private recorderCommands(): CommandDefinition[] {
    const engine = this;
    const valid = /^[A-Za-z][A-Za-z0-9_-]*$/;
    return [
      {
        name: 'ACTRECORD', noUndo: true,
        *run(ctx) {
          if (engine.recording) { ctx.print('The Action Recorder is already recording. ACTSTOP ends it.'); return; }
          engine.setRecording(true);
          ctx.print('Action Recorder: recording. Run the commands to record, then ACTSTOP to save the macro.');
        },
      },
      {
        name: 'ACTSTOP',
        *run(ctx) {
          const steps = engine.recording;
          if (!steps) { ctx.print('The Action Recorder is not recording.'); return; }
          engine.setRecording(false);
          if (!steps.length) { ctx.print('Nothing was recorded.'); return; }
          for (;;) {
            const r = yield { type: 'string', message: 'Action macro name (Enter discards the recording)', allowNone: true };
            if (r.kind !== 'string' || !r.value.trim()) { ctx.print('Recording discarded.'); return; }
            const name = r.value.trim();
            if (!valid.test(name)) { ctx.print('A name starts with a letter and uses letters, digits, - and _.'); continue; }
            if (engine.aliases.resolve(name)) { ctx.print(`"${name.toUpperCase()}" is already a command or alias.`); continue; }
            ctx.doc.setSysVar('_MACROS', { ...macroList(ctx.doc), [name.toUpperCase()]: steps });
            ctx.print(`Action macro ${name.toUpperCase()} saved (${steps.length} steps). Type its name to play it.`);
            return;
          }
        },
      },
      {
        name: 'ACTPLAY', noUndo: true,
        *run(ctx) {
          const names = Object.keys(macroList(ctx.doc));
          if (!names.length) { ctx.print('No action macros. Record one with ACTRECORD.'); return; }
          const r = yield { type: 'string', message: `Macro to play [${names.join('/')}]`, defaultValue: names[0] };
          const n = (r.kind === 'string' ? r.value : r.kind === 'none' ? names[0]! : '').trim().toUpperCase();
          const m = macroList(ctx.doc)[n];
          if (!m) { if (n) ctx.print(`No action macro "${n}".`); return; }
          engine.playMacro(m);
        },
      },
      {
        name: 'ACTMANAGER',
        *run(ctx) {
          const k = yield { type: 'keyword', message: 'Action macros', keywords: ['List', 'Rename', 'Delete'], defaultValue: 'List' };
          const opt = k.kind === 'keyword' ? k.value : k.kind === 'none' ? 'List' : null;
          if (!opt) return;
          const all = macroList(ctx.doc);
          if (opt === 'List') {
            const lines = Object.entries(all).map(([n, st]) => `  ${n}: ${st.filter((x) => x.k === 'cmd').map((x) => (x as { v: string }).v.toUpperCase()).join(', ')} (${st.length} steps)`);
            ctx.print(lines.length ? lines.join('\n') : 'No action macros.');
            return;
          }
          const r = yield { type: 'string', message: 'Macro name' };
          const n = r.kind === 'string' ? r.value.trim().toUpperCase() : '';
          if (!all[n]) { if (n) ctx.print(`No action macro "${n}".`); return; }
          const rest = { ...all };
          const steps = rest[n]!;
          delete rest[n];
          if (opt === 'Delete') { ctx.doc.setSysVar('_MACROS', rest); ctx.print(`${n} deleted.`); return; }
          const t = yield { type: 'string', message: 'New name' };
          const nn = t.kind === 'string' ? t.value.trim().toUpperCase() : '';
          if (!valid.test(nn) || engine.aliases.resolve(nn) || rest[nn]) { ctx.print('That name cannot be used.'); return; }
          ctx.doc.setSysVar('_MACROS', { ...rest, [nn]: steps });
          ctx.print(`${n} renamed to ${nn}.`);
        },
      },
    ];
  }

  // ─── Registration & subscription ─────────────────────────────────────────

  register(...defs: CommandDefinition[]): this {
    for (const d of defs) {
      this.defs.set(d.name.toUpperCase(), d);
      this.aliases.registerCommand(d.name);
    }
    return this;
  }

  isImplemented(name: string): boolean { return this.defs.has(name.toUpperCase()); }

  onState(fn: EngineListener): () => void { this.stateListeners.add(fn); return () => this.stateListeners.delete(fn); }
  onHistory(fn: HistoryListener): () => void { this.historyListeners.add(fn); return () => this.historyListeners.delete(fn); }

  print(line: string): void {
    this.history.push(line);
    for (const l of this.historyListeners) l(line);
  }

  private setState(patch: Partial<EngineState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.stateListeners) l(this.state);
  }

  get isActive(): boolean { return this.gen !== null; }

  /** Called on pointer move — cheap, no notifications (hot path). */
  setCursor(p: Vec2): void { this.cursor = p; }

  // ─── Running commands ────────────────────────────────────────────────────

  /** Start a command by name or alias. Returns false if unknown. */
  run(input: string): boolean {
    let r = this.aliases.resolve(input);
    // Typing a system variable name runs SETVAR for it, as in AutoCAD.
    if (!r && isSettableSysvar(input.trim())) {
      const name = input.trim().toUpperCase();
      if (!this.defs.has(name)) this.defs.set(name, setvarCommand(name));
      r = { command: name, dash: false, transparent: true };
    }
    if (!r && !this.gen) {
      // A saved action macro runs by typing its name.
      const m = Object.entries(macroList(this.doc)).find(([n]) => n.toUpperCase() === input.trim().toUpperCase());
      if (m) { this.print(`Command: ${m[0]}`); this.playMacro(m[1]); this.print(`Action macro ${m[0]} played.`); return true; }
    }
    if (!r) {
      const near = this.aliases.closest(input).filter((c) => this.defs.has(c));
      const hint = near.length ? `  Did you mean ${near.length === 1 ? near[0] : `${near.slice(0, -1).join(', ')} or ${near.at(-1)}`}?` : '';
      this.print(`Unknown command "${input.trim().toUpperCase()}".${hint}  Type HELP or press F1 for help.`);
      return false;
    }
    const def = this.defs.get(r.command);
    if (!def) { this.print(`${r.command} is not available yet in this build.`); return false; }
    let nested = false;
    if (this.gen) {
      if (def.transparent && (r.transparent || this.state.prompt)) {
        // Suspend the running command; its undo group also collects the transparent command's changes.
        this.suspended.push({ gen: this.gen, def: this.def!, state: this.state });
        nested = true;
      } else if (r.transparent) {
        this.print('** That command may not be invoked transparently **');
        this.reprompt();
        return false;
      } else this.cancel();
    }
    if (!RECORDER_CMDS.has(def.name)) this.rec({ k: 'cmd', v: input.trim() });
    this.aliases.noteUsage(r.command);
    this.lastCommand = input.trim();
    this.print(nested ? `>>${input.trim().replace(/^'/, '').toUpperCase()}` : `Command: ${input.trim().toUpperCase()}`);

    const ctx: CommandContext = {
      doc: this.doc,
      print: (t) => this.print(t),
      preselection: [...this.selection],
      previousSelection: this.previousSelection,
      host: this.host,
      setPreviousSelection: (h) => { this.previousSelection = h; },
      setPickfirst: (h) => { this.pendingPickfirst = h; },
    };
    this.def = def;
    if (!def.noUndo && !nested) this.doc.undo.begin(def.name);
    this.gen = def.run(ctx, { dash: r.dash });
    this.selection = [];
    this.setState({ command: def.name });
    this.step({ kind: 'none' }, true);
    return true;
  }

  /** ESC: end the active command, keeping what it already created (AutoCAD behaviour). */
  cancel(): void {
    if (!this.gen) { this.selection = []; return; }
    // ESC ends a transparent command and the command it interrupted, like AutoCAD.
    try { this.gen.return(undefined); } catch { /* ignore */ }
    while (this.suspended.length) {
      const s = this.suspended.pop()!;
      try { s.gen.return(undefined); } catch { /* ignore */ }
      this.gen = s.gen; this.def = s.def;
    }
    this.print('*Cancel*');
    this.finish();
  }

  /** Back to the interrupted command after a transparent one. Returns false when nothing was suspended. */
  private resume(): boolean {
    const s = this.suspended.pop();
    if (!s) return false;
    this.gen = s.gen; this.def = s.def;
    this.print(`Resuming ${s.def.name} command.`);
    this.setState({ ...s.state, osnapOverride: null });
    return true;
  }

  private finish(): void {
    if (this.suspended.length) { this.resume(); return; }
    if (this.def && !this.def.noUndo) this.doc.undo.end();
    this.gen = null;
    this.def = null;
    this.setState({ command: null, prompt: null, promptText: 'Command:', osnapOverride: null });
    if (this.pendingMacro) { const m = this.pendingMacro; this.pendingMacro = null; queueMicrotask(() => this.playMacro(m)); }
    if (this.pendingPickfirst) {
      this.selection = this.pendingPickfirst.filter((h) => this.doc.entities.has(h));
      this.pendingPickfirst = null;
      for (const l of this.selectionListeners) l(this.selection);
    }
  }

  private step(result: PromptResult, first = false): void {
    if (!this.gen) return;
    let next: IteratorResult<PromptRequest, void>;
    try {
      next = first ? this.gen.next(undefined as unknown as PromptResult) : this.gen.next(result);
    } catch (err) {
      this.print(err instanceof Error ? err.message : String(err));
      // A failed transparent command just hands control back.
      if (this.resume()) return;
      // A failed command keeps nothing half-done.
      if (this.def && !this.def.noUndo) this.doc.undo.rollback();
      this.gen = null; this.def = null;
      this.setState({ command: null, prompt: null, promptText: 'Command:', osnapOverride: null });
      return;
    }
    if (next.done) { this.finish(); return; }
    const p = next.value;
    this.setState({ prompt: p, promptText: formatPrompt(p), osnapOverride: null });
  }

  // ─── Input ───────────────────────────────────────────────────────────────

  /**
   * Text from the command line (Enter or Space pressed). Empty string = Enter.
   */
  submitText(raw: string): void {
    const text = raw.trim();
    if (!this.gen) {
      if (!text) { if (this.lastCommand) this.run(this.lastCommand); return; }
      this.run(text);
      return;
    }
    const p = this.state.prompt!;
    this.print(`${this.state.promptText} ${text}`);
    if (!text.startsWith("'") || text.length === 1) this.rec({ k: 'text', v: raw });

    // Transparent command inside another command ('ZOOM, 'PAN, 'GRID …).
    if (text.startsWith("'") && text.length > 1) { this.run(text); return; }

    if (!text) {
      if (p.defaultValue !== undefined) return this.answerDefault(p);
      if (p.allowNone || p.type === 'select') return this.step({ kind: 'none' });
      return this.reprompt();
    }

    // Keywords take precedence (shortcut capitals or full word).
    const kw = this.matchKeyword(p, text);
    if (kw !== null) return this.step({ kind: 'keyword', value: kw });

    try {
      switch (p.type) {
        case 'point': {
          const ov = OSNAP_OVERRIDES[text.toUpperCase()];
          if (ov !== undefined) {
            this.setState({ osnapOverride: ov });
            this.print(`of`);
            return;
          }
          const r = this.parsePointText(text, p.base);
          if (!r) return p.acceptText ? this.step({ kind: 'string', value: text }) : this.invalid('Invalid point. Click in the drawing, or type x,y (10,20), @dx,dy from the last point (@50,0), or @distance<angle (@100<45).');
          return this.acceptPoint(r);
        }
        case 'distance': {
          const n = parseLength(text);
          if (Number.isFinite(n)) return this.step({ kind: 'number', value: n });
          const pt = this.parsePointText(text, p.base);
          if (pt && p.base) return this.step({ kind: 'number', value: dist(p.base, pt) });
          return this.invalid('Requires a distance (for example 25), or pick two points.');
        }
        case 'angle': {
          const n = Number(text);
          if (Number.isFinite(n)) return this.step({ kind: 'number', value: deg2rad(n) });
          return this.invalid('Requires an angle in degrees (for example 45), or pick a second point.');
        }
        case 'integer': {
          const n = Number(text);
          if (Number.isInteger(n)) return this.step({ kind: 'number', value: n });
          return this.invalid('Requires a whole number (for example 6).');
        }
        case 'string':
          return this.step({ kind: 'string', value: raw.replace(/^\s+/, '') });
        case 'keyword':
          return this.invalid(p.keywords?.length ? `Invalid option. Type one of: ${p.keywords.map((k) => (typeof k === 'string' ? k : k.display)).join(', ')} (the capital letters are enough), or press Esc.` : 'Invalid option keyword.');
        case 'select': {
          const handles = this.textSelection(text);
          if (handles === null) return this.invalid('*Invalid selection*  Click objects or drag a window around them, or type L (last), P (previous) or ALL; press Enter when done.');
          return this.step({ kind: 'selection', handles });
        }
        case 'entity':
          return this.invalid('Select an object.');
      }
    } catch (err) {
      if (err instanceof CoordParseError) return this.invalid(err.message);
      throw err;
    }
  }

  /** A pick from the canvas (already snapped by OSNAP/grid in the view). */
  submitPoint(world: Vec2, { fromMouse = true } = {}): void {
    if (!this.gen) return;
    const p = this.state.prompt!;
    let pt = world;
    if (fromMouse && this.doc.sysvars.ORTHOMODE && 'base' in p && p.base && this.state.osnapOverride === null) {
      pt = applyOrtho(p.base, pt);
    }
    this.rec({ k: 'pt', p: pt });
    switch (p.type) {
      case 'point': return this.acceptPoint(pt);
      case 'distance': return p.base ? this.step({ kind: 'number', value: dist(p.base, pt) }) : this.step({ kind: 'point', point: pt });
      case 'angle': return p.base ? this.step({ kind: 'number', value: angleOf(p.base, pt) }) : this.step({ kind: 'point', point: pt });
      default: return this.step({ kind: 'point', point: pt });
    }
  }

  /** Selection from window/crossing/pick in the view, for "Select objects:". */
  submitSelection(handles: Handle[]): void {
    if (!this.gen) { this.selection = expandGroups(this.doc, handles); return; }
    this.rec({ k: 'sel', h: handles });
    this.step({ kind: 'selection', handles });
  }

  /** Single-entity pick for "Select object:" prompts (TRIM, OFFSET, FILLET…). */
  submitEntity(handle: Handle, point: Vec2): void {
    if (!this.gen) return;
    this.rec({ k: 'ent', h: handle, p: point });
    this.step({ kind: 'entity', handle, point });
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private acceptPoint(pt: Vec2): void {
    this.doc.sysvars.LASTPOINT = pt;
    this.step({ kind: 'point', point: pt });
  }

  private parsePointText(text: string, base?: Vec2): Vec2 | null {
    const last = (this.doc.sysvars.LASTPOINT as Vec2 | undefined) ?? base;
    // Typed coordinates are in the current UCS (relative ones too: @d<a angles are UCS angles).
    const ucs = ucsFromSysvars(this.doc.sysvars);
    const c = parseCoordinate(text, last ? { lastPoint: worldToUcs(ucs, last) } : {});
    if (!c) return null;
    if (c.kind === 'point') return c.wcs ? c.point : ucsToWorld(ucs, c.point);
    // Direct distance entry: along the cursor direction from the base point.
    if (!base) return null;
    let dirTarget = this.cursor ?? { x: base.x + 1, y: base.y };
    if (this.doc.sysvars.ORTHOMODE) dirTarget = ucsToWorld(ucs, applyOrtho(worldToUcs(ucs, base), worldToUcs(ucs, dirTarget)));
    if (dist(base, dirTarget) < 1e-12) dirTarget = { x: base.x + 1, y: base.y };
    return polar(base, angleOf(base, dirTarget), c.value);
  }

  private matchKeyword(p: PromptRequest, text: string): string | null {
    const all = [...(p.keywords ?? []), ...(p.hiddenKeywords ?? [])];
    if (!all.length) return null;
    const up = text.toUpperCase();
    for (const k of all) {
      const full = kwDisplay(k).toUpperCase();
      const sc = kwShortcut(k);
      if (up === sc || up === full || (up.length >= sc.length && full.startsWith(up))) return kwValue(k);
    }
    return null;
  }

  private answerDefault(p: PromptRequest): void {
    const d = p.defaultValue!;
    if (typeof d === 'number') {
      return this.step({ kind: 'number', value: p.type === 'angle' ? deg2rad(d) : d });
    }
    const kw = this.matchKeyword(p, d);
    return this.step(kw !== null ? { kind: 'keyword', value: kw } : { kind: 'string', value: d });
  }

  private textSelection(text: string): Handle[] | null {
    const up = text.toUpperCase();
    const selectable = () => [...this.doc.entities.values()].filter((e) => this.doc.isSelectable(e));
    if (up === 'ALL') return selectable().map((e) => e.handle);
    if (up === 'L' || up === 'LAST') {
      const all = selectable();
      const last = all.reduce<typeof all[number] | null>((m, e) => (!m || parseInt(e.handle, 16) > parseInt(m.handle, 16) ? e : m), null);
      return last ? [last.handle] : [];
    }
    if (up === 'P' || up === 'PREVIOUS') return this.previousSelection.filter((h) => this.doc.entities.has(h));
    return null;
  }

  private invalid(msg: string): void { this.print(msg); this.reprompt(); }
  private reprompt(): void { this.setState({ ...this.state }); }
}
