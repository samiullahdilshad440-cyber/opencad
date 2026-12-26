import { confirmDiscard, openDrawing, saveDrawing } from '../../state/actions';
import { runCommand, useUi, type Toggles } from '../../state/store';
import { view } from '../../cad/viewRef';
import { commandLineBus } from './CommandLine';
import { comboOf, userShortcuts } from './shortcuts';

/** Standard function-key toggles. */
const FKEYS: Record<string, keyof Toggles> = {
  F3: 'OSNAP', F7: 'GRIDMODE', F8: 'ORTHOMODE', F9: 'SNAPMODE', F10: 'POLARMODE', F11: 'OTRACK', F12: 'DYNMODE',
};

const isTextField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

/**
 * Global keyboard router: typing anywhere goes to the command line (so
 * "L ⏎" works without clicking it first); F-keys and Ctrl shortcuts work everywhere.
 */
export const installKeyboard = () => {
  const onKey = (e: KeyboardEvent) => {
    const s = useUi.getState();
    // Your own shortcuts (CUI) come first, except while typing in a dialog field.
    const combo = comboOf(e);
    const mine = combo ? userShortcuts()[combo] : undefined;
    if (mine && !(isTextField(e.target) && (e.target as HTMLElement).getAttribute('aria-label') !== 'Command line')) {
      e.preventDefault();
      runCommand(mine);
      return;
    }
    if (FKEYS[e.key]) { e.preventDefault(); s.toggle(FKEYS[e.key]!); return; }
    if (e.key === 'F1') { e.preventDefault(); s.set('showHelp', !s.showHelp); return; }
    if (e.key === 'F2') { e.preventDefault(); s.set('historyExpanded', !s.historyExpanded); return; }

    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      const k = e.key.toLowerCase();
      const map: Record<string, () => void> = {
        z: () => runCommand('U'),
        y: () => runCommand('REDO'),
        s: () => saveDrawing(e.shiftKey),
        o: () => { if (confirmDiscard()) openDrawing(); },
        n: () => { if (confirmDiscard()) s.newDrawing(); },
        '1': () => s.set('showProperties', !s.showProperties),
        '3': () => s.set('showToolPalettes', !s.showToolPalettes),
        c: () => { if (!isTextField(e.target) && s.selection.length) runCommand('COPYCLIP'); },
        x: () => { if (!isTextField(e.target) && s.selection.length) runCommand('CUTCLIP'); },
        v: () => { if (!isTextField(e.target)) runCommand('PASTECLIP'); },
        a: () => { if (!isTextField(e.target)) s.setSelection([...s.doc.entities.values()].filter((x) => s.doc.isSelectable(x)).map((x) => x.handle)); },
      };
      if (map[k] && !('acxv'.includes(k) && isTextField(e.target))) { e.preventDefault(); map[k](); }
      return;
    }

    // In another text field (layer name, properties value): leave it alone.
    if (isTextField(e.target) && (e.target as HTMLElement).getAttribute('aria-label') !== 'Command line') return;
    if (isTextField(e.target)) return; // command line handles its own keys

    if (e.key === 'Delete' && s.selection.length && !s.engine.isActive) { e.preventDefault(); runCommand('ERASE'); return; }
    if (e.key === 'Escape') {
      if (view.cancelGesture()) return;
      if (s.engine.isActive) s.engine.cancel(); else s.setSelection([]);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (view.exitNavMode()) return; s.engine.submitText(''); return; }
    if (e.key.length === 1 && !e.altKey) { e.preventDefault(); commandLineBus.focus(e.key); }
  };
  window.addEventListener('keydown', onKey);
  const onBeforeUnload = (e: BeforeUnloadEvent) => { if (useUi.getState().dirty) e.preventDefault(); };
  window.addEventListener('beforeunload', onBeforeUnload);
  return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', onBeforeUnload); };
};
