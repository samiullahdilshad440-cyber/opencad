import {
  ALL_COMMANDS, CadDocument, setPendingImage, currentTab, expandGroups, CommandEngine, type CommandDefinition, type CommandHost, type DocumentSnapshot, type EngineState, type Handle,
  type VisualStyleName,
} from '@opencad/cad-core';
import { create } from 'zustand';
import { applyPrefs, isPrefVar, savePref } from './prefs';

/**
 * UI state only. Drawing geometry lives in CadDocument (outside React); the
 * store holds a version counter that palettes subscribe to, plus chrome state
 * (ribbon tab, palettes, toggles mirrored from sysvars). Pointer-move data
 * (cursor, coordinates, snap markers) NEVER goes through here.
 */
export type Workspace = 'Drafting & Annotation' | '3D Modeling';
/** "Model" or a layout name (mirrors the drawing's CTAB). */
export type LayoutName = string;

export interface Toggles {
  GRIDMODE: boolean; SNAPMODE: boolean; ORTHOMODE: boolean; POLARMODE: boolean;
  OSNAP: boolean; OTRACK: boolean; DYNMODE: boolean; LWDISPLAY: boolean; TRANSPARENCY: boolean;
}

export interface UiState {
  doc: CadDocument;
  engine: CommandEngine;
  fileName: string;
  dirty: boolean;
  /** Bumped on every document change batch (palettes re-read the doc). */
  docVersion: number;
  engineState: EngineState;
  history: string[];
  selection: Handle[];
  toggles: Toggles;
  workspace: Workspace;
  ribbonTab: string;
  layout: LayoutName;
  showLayers: boolean;
  showProperties: boolean;
  showToolPalettes: boolean;
  showShortcuts: boolean;
  showHelp: boolean;
  historyExpanded: boolean;
  appMenuOpen: boolean;
  /** Current viewport's visual style (VSCURRENT) and view facts reported by the ViewController. */
  visualStyle: VisualStyleName;
  viewName: string;
  perspective: boolean;
  showViewCube: boolean;
  showNavBar: boolean;
  /** Open settings dialog page ("drafting:osnap", "linetype", "dimstyle"…), or null. */
  settingsPanel: string | null;
  /** Block reference open in the Edit Attributes dialog. */
  attribEdit: string | null;
  /** MTEXT object open in the text editor. */
  textEdit: string | null;

  setSelection(h: Handle[]): void;
  toggle(k: keyof Toggles): void;
  set<K extends keyof UiState>(k: K, v: UiState[K]): void;
  newDrawing(): void;
  loadSnapshot(snap: DocumentSnapshot, name: string): void;
  markSaved(name: string): void;
}

/** Host callbacks the engine uses for view/panel commands; the ViewController fills in `view`. */
export const host: CommandHost = {
  openPanel(name) {
    if (name === 'layers') useUi.getState().set('showLayers', true);
    else if (name === 'plot') openPlotDialog();
    else if (name === 'properties') useUi.getState().set('showProperties', true);
    else if (name === 'toolpalettes') useUi.getState().set('showToolPalettes', true);
    else if (name === 'shortcuts') useUi.getState().set('showShortcuts', true);
    else if (name === 'help') useUi.getState().set('showHelp', true);
    else if (name === 'recovery') void import('../cloud/cloud').then((m) => m.showRecovery());
    else useUi.getState().set('settingsPanel', name);
  },
  editAttributes(h) { useUi.getState().set('attribEdit', h); },
  editText(h) { useUi.getState().set('textEdit', h); },
  pickImage() {
    void import('../cloud/localFiles').then(({ attachImage, pickFile }) => pickFile('image/png,image/jpeg,image/gif,image/webp,image/bmp').then(async (f) => {
      const img = f && await attachImage(f);
      if (!img) return;
      setPendingImage(img);
      runCommand('IMAGEATTACH');
    }));
  },
  attachFile(reload) { void import('../cloud/localFiles').then(({ attachDrawing, pickFile }) => pickFile('.ocad,.dxf,application/json').then((f) => f && attachDrawing(f, reload))); },
};

/** Set by the cloud layer (keeps the store free of a cloud import cycle). */
let openPlotDialog: () => void = () => {};
export const setPlotDialogOpener = (fn: () => void) => { openPlotDialog = fn; };

const PROPERTIES_COMMAND = { name: 'PROPERTIES', noUndo: true, *run() { host.openPanel?.('properties'); } };
const TOOLPALETTES_COMMAND = { name: 'TOOLPALETTES', noUndo: true, *run() { host.openPanel?.('toolpalettes'); } };
/** CUI: the customisable parts of the interface are keyboard shortcuts, tool palettes, aliases and action macros. */
const DRAWINGRECOVERY_COMMAND = { name: 'DRAWINGRECOVERY', noUndo: true, *run() { host.openPanel?.('recovery'); } };
const CUI_COMMAND = { name: 'CUI', noUndo: true, *run() { host.openPanel?.('shortcuts'); } };
const TOOLPALETTESCLOSE_COMMAND = { name: 'TOOLPALETTESCLOSE', noUndo: true, *run() { useUi.getState().set('showToolPalettes', false); } };
/** Viewport chrome toggles (View tab → Viewport Tools). */
const toggleCommand = (name: string, key: 'showViewCube' | 'showNavBar', label: string) => ({
  name, noUndo: true,
  *run(ctx: { print(s: string): void }) {
    const on = !useUi.getState()[key];
    useUi.setState({ [key]: on } as Partial<UiState>);
    ctx.print(`${label} ${on ? 'on' : 'off'}.`);
  },
});

let unbind: (() => void) | null = null;

/** Commands contributed by UI modules (file I/O, cloud); re-registered on every new engine. */
const uiCommands: CommandDefinition[] = [];
export const registerUiCommands = (...defs: CommandDefinition[]) => {
  uiCommands.push(...defs);
  useUi.getState().engine.register(...defs);
};

const ALIAS_KEY = 'opencad.aliases';

const createEngine = (doc: CadDocument) => {
  const engine = new CommandEngine(doc, host).register(...ALL_COMMANDS);
  // ALIASEDIT changes are yours: kept in this browser across drawings and sessions.
  try { engine.aliases.applyUserAliases(JSON.parse(localStorage.getItem(ALIAS_KEY) ?? '{}') as Record<string, string>); } catch { /* ignore bad data */ }
  engine.aliases.onUserChange = () => { try { localStorage.setItem(ALIAS_KEY, JSON.stringify(engine.aliases.userAliases())); } catch { /* storage full or blocked */ } };
  // LAYER without dash opens the palette; -LAYER keeps the command-line version.
  const builtinLayer = ALL_COMMANDS.find((c) => c.name === 'LAYER')!;
  engine.register({
    ...builtinLayer,
    *run(ctx, opts) {
      if (!opts.dash) { host.openPanel?.('layers'); return; }
      yield* builtinLayer.run(ctx, opts);
    },
  }, PROPERTIES_COMMAND, TOOLPALETTES_COMMAND, TOOLPALETTESCLOSE_COMMAND, CUI_COMMAND, DRAWINGRECOVERY_COMMAND, toggleCommand('NAVVCUBE', 'showViewCube', 'ViewCube'), toggleCommand('NAVBAR', 'showNavBar', 'Navigation bar'));
  if (uiCommands.length) engine.register(...uiCommands);
  return engine;
};

const togglesFrom = (doc: CadDocument, prev?: Toggles): Toggles => ({
  GRIDMODE: !!doc.sysvars.GRIDMODE,
  SNAPMODE: !!doc.sysvars.SNAPMODE,
  ORTHOMODE: !!doc.sysvars.ORTHOMODE,
  POLARMODE: !!doc.sysvars.POLARMODE,
  OSNAP: prev?.OSNAP ?? true,
  OTRACK: prev?.OTRACK ?? true,
  DYNMODE: prev?.DYNMODE ?? true,
  LWDISPLAY: prev?.LWDISPLAY ?? false,
  TRANSPARENCY: prev?.TRANSPARENCY ?? false,
});

/** Wire document + engine events into the store. */
const bind = (doc: CadDocument, engine: CommandEngine) => {
  unbind?.();
  const offDoc = doc.subscribe((ops) => {
    const s = useUi.getState();
    const sel = s.selection.filter((h) => doc.entities.has(h));
    const sysvarChanged = ops.some((o) => o.op === 'sysvar.set');
    for (const o of ops) if (o.op === 'sysvar.set' && isPrefVar(o.name)) savePref(o.name, o.after);
    useUi.setState({
      docVersion: s.docVersion + 1,
      dirty: s.dirty || ops.some((o) => o.op !== 'sysvar.set'),
      ...(sel.length !== s.selection.length && { selection: sel }),
      ...(sysvarChanged && { toggles: togglesFrom(doc, s.toggles), layout: currentTab(doc) }),
    });
    if (sel.length !== s.selection.length) engine.selection = sel;
  });
  const offState = engine.onState((st) => useUi.setState({ engineState: st }));
  const offSel = engine.onSelection((h) => useUi.setState({ selection: h }));
  const offHist = engine.onHistory((line) => {
    const h = useUi.getState().history;
    useUi.setState({ history: h.length > 2000 ? [...h.slice(-1500), line] : [...h, line] });
  });
  unbind = () => { offDoc(); offState(); offHist(); offSel(); };
};

const fresh = (doc = new CadDocument()) => {
  applyPrefs(doc);
  const engine = createEngine(doc);
  bind(doc, engine);
  return { doc, engine, layout: currentTab(doc) };
};

const initial = fresh();

export const useUi = create<UiState>((set, get) => ({
  ...initial,
  fileName: 'Drawing1.ocad',
  dirty: false,
  docVersion: 0,
  engineState: initial.engine.state,
  history: [],
  selection: [],
  toggles: togglesFrom(initial.doc),
  workspace: 'Drafting & Annotation',
  ribbonTab: 'Home',
  showLayers: false,
  showProperties: true,
  showToolPalettes: false,
  showShortcuts: false,
  showHelp: false,
  historyExpanded: false,
  appMenuOpen: false,
  visualStyle: '2dwireframe',
  viewName: 'Top',
  perspective: false,
  showViewCube: true,
  showNavBar: true,
  settingsPanel: null,
  attribEdit: null,
  textEdit: null,

  setSelection(h) {
    // Picking one member of a group picks the whole group.
    const hs = expandGroups(get().doc, h);
    get().engine.selection = hs;
    set({ selection: hs });
  },

  toggle(k) {
    const { doc, toggles } = get();
    const next = !toggles[k];
    if (k === 'GRIDMODE' || k === 'SNAPMODE' || k === 'ORTHOMODE' || k === 'POLARMODE') {
      doc.setSysVar(k, next, { record: false });
      // ORTHO and POLAR are mutually exclusive, as in AutoCAD.
      if (k === 'ORTHOMODE' && next) doc.setSysVar('POLARMODE', false, { record: false });
      if (k === 'POLARMODE' && next) doc.setSysVar('ORTHOMODE', false, { record: false });
    }
    set({ toggles: { ...togglesFrom(doc, toggles), [k]: next } });
    get().engine.print(`<${labelOf(k)} ${next ? 'on' : 'off'}>`);
  },

  set(k, v) { set({ [k]: v } as Partial<UiState>); },

  newDrawing() {
    get().engine.cancel();
    const n = fresh();
    set({ ...n, fileName: nextDrawingName(), dirty: false, docVersion: get().docVersion + 1, selection: [], history: [], engineState: n.engine.state, toggles: togglesFrom(n.doc, get().toggles) });
  },

  loadSnapshot(snap, name) {
    get().engine.cancel();
    const n = fresh(CadDocument.fromJSON(snap));
    set({ ...n, fileName: name, dirty: false, docVersion: get().docVersion + 1, selection: [], engineState: n.engine.state, toggles: togglesFrom(n.doc, get().toggles) });
    n.engine.print(`Opened ${name}: ${n.doc.entities.size} objects, ${n.doc.layers.size} layers.`);
  },

  markSaved(name) { set({ fileName: name, dirty: false }); },
}));

let drawingCounter = 1;
const nextDrawingName = () => `Drawing${++drawingCounter}.ocad`;

const labelOf = (k: keyof Toggles) => ({
  GRIDMODE: 'Grid', SNAPMODE: 'Snap', ORTHOMODE: 'Ortho', POLARMODE: 'Polar', OSNAP: 'Osnap',
  OTRACK: 'Object Snap Tracking', DYNMODE: 'Dynamic Input', LWDISPLAY: 'Lineweight', TRANSPARENCY: 'Transparency',
}[k]);

/** Run a command from a button: cancels the active one first (like clicking a ribbon tool). */
export const runCommand = (name: string) => {
  const { engine } = useUi.getState();
  if (engine.isActive) engine.cancel();
  engine.run(name);
};
