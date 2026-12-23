import { OsnapMode, type CadDocument } from '@opencad/cad-core';

/**
 * Per-user settings that AutoCAD keeps in the registry rather than in the
 * drawing: running object snaps, pickbox and aperture size, crosshair size.
 * They live in localStorage and are copied into every opened drawing.
 */
const KEY = 'opencad.prefs';

export const DEFAULT_OSMODE = OsnapMode.END | OsnapMode.MID | OsnapMode.CEN | OsnapMode.INT | OsnapMode.QUA |
  OsnapMode.PER | OsnapMode.TAN | OsnapMode.EXT | OsnapMode.NOD | OsnapMode.GCE;

export const PREF_DEFAULTS: Record<string, number> = { OSMODE: DEFAULT_OSMODE, PICKBOX: 3, APERTURE: 10, CURSORSIZE: 5 };
export const isPrefVar = (name: string) => Object.hasOwn(PREF_DEFAULTS, name);

const load = (): Record<string, number> => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>; } catch { return {}; }
};

/** Copy the user's preferences into a document's sysvars (not an undoable change). */
export const applyPrefs = (doc: CadDocument) => {
  const p = load();
  for (const [k, d] of Object.entries(PREF_DEFAULTS)) doc.sysvars[k] = typeof p[k] === 'number' ? p[k] : d;
};

export const savePref = (name: string, value: unknown) => {
  if (typeof value !== 'number' || !isPrefVar(name)) return;
  try { localStorage.setItem(KEY, JSON.stringify({ ...load(), [name]: value })); } catch { /* storage full or blocked */ }
};
