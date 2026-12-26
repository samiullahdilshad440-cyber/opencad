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
