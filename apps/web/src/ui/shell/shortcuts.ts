/**
 * Keyboard shortcuts you assign yourself (CUI → Keyboard Shortcuts). Each maps
 * a key combination to a command, alias or action macro. They are kept in
 * this browser and take precedence over the built-in shortcuts.
 */
const KEY = 'opencad.shortcuts';

export type ShortcutMap = Record<string, string>;

/** Built-in shortcuts, for the list and for "replaces …" warnings. */
export const BUILTIN_SHORTCUTS: Record<string, string> = {
  'Ctrl+Z': 'Undo', 'Ctrl+Y': 'Redo', 'Ctrl+S': 'Save', 'Ctrl+Shift+S': 'Save As', 'Ctrl+O': 'Open', 'Ctrl+N': 'New',
  'Ctrl+1': 'Properties', 'Ctrl+3': 'Tool Palettes', 'Ctrl+C': 'Copy', 'Ctrl+X': 'Cut', 'Ctrl+V': 'Paste', 'Ctrl+A': 'Select all',
  F2: 'Command history', F3: 'Object snap', F7: 'Grid', F8: 'Ortho', F9: 'Snap', F10: 'Polar', F11: 'Object snap tracking', F12: 'Dynamic input',
};

export const loadShortcuts = (): ShortcutMap => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as ShortcutMap; } catch { return {}; }
};

export const saveShortcuts = (m: ShortcutMap): void => {
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage blocked */ }
  cache = m;
};

let cache: ShortcutMap | null = null;
export const userShortcuts = (): ShortcutMap => (cache ??= loadShortcuts());

/**
 * "Ctrl+Shift+D", "Alt+L", "F5". Null for keys that can't be a shortcut:
 * bare letters and digits are for typing commands, and modifier keys alone.
 */
export const comboOf = (e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): string | null => {
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Escape', 'Enter', ' ', 'Backspace', 'Delete'].includes(e.key)) return null;
  const fkey = /^F([1-9]|1[0-2])$/.test(e.key);
  const mods = [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : ''].filter(Boolean);
  if (!fkey && !mods.length) return null;
  if (!fkey && mods.length === 1 && mods[0] === 'Shift') return null; // Shift+letter is typing
  // With Alt or Shift the key may be a symbol (Alt+L → "¬"): use the physical key when it is a letter or digit.
  let k = e.key;
  if (e.code && /^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
  else if (e.code && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (k.length === 1) k = k.toUpperCase();
  return [...mods, k].join('+');
};

// ─── Custom ribbon tab ──────────────────────────────────────────────────────

/** One ribbon tab of the user's own panels and command buttons (CUI → Ribbon). */
export interface CustomRibbon { name: string; panels: { title: string; tools: { cmd: string; label: string }[] }[] }
const RIBBON_KEY = 'opencad.ribbon';
const EMPTY_RIBBON: CustomRibbon = { name: 'My Tools', panels: [] };
let ribbonCache: CustomRibbon | null = null;
const ribbonListeners = new Set<() => void>();

export const loadRibbon = (): CustomRibbon => {
  if (ribbonCache) return ribbonCache;
  try {
    const r = JSON.parse(localStorage.getItem(RIBBON_KEY) ?? 'null') as CustomRibbon | null;
    ribbonCache = r && typeof r.name === 'string' && Array.isArray(r.panels)
      ? { name: r.name.slice(0, 40) || 'My Tools', panels: r.panels.filter((p) => p && typeof p.title === 'string' && Array.isArray(p.tools)).map((p) => ({ title: p.title.slice(0, 40), tools: p.tools.filter((t) => t && typeof t.cmd === 'string').map((t) => ({ cmd: t.cmd.slice(0, 80), label: String(t.label ?? t.cmd).slice(0, 40) })) })) }
      : EMPTY_RIBBON;
  } catch { ribbonCache = EMPTY_RIBBON; }
  return ribbonCache;
};
export const saveRibbon = (r: CustomRibbon): void => {
  ribbonCache = r;
  try { localStorage.setItem(RIBBON_KEY, JSON.stringify(r)); } catch { /* storage full or blocked: keep it for this session */ }
  for (const l of ribbonListeners) l();
};
/** For useSyncExternalStore. */
export const subscribeRibbon = (fn: () => void): (() => void) => { ribbonListeners.add(fn); return () => ribbonListeners.delete(fn); };
