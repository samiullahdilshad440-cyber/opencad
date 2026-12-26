import { useEffect, useState } from 'react';
import { macroList } from '@opencad/cad-core';
import { useUi } from '../../state/store';
import { BUILTIN_SHORTCUTS, comboOf, loadShortcuts, saveShortcuts, type ShortcutMap } from '../shell/shortcuts';

/**
 * CUI → Keyboard Shortcuts: assign key combinations (Ctrl/Alt/Shift + key,
 * or F1–F12) to any command, alias or action macro. Kept in this browser.
 */
export const ShortcutsDialog = () => {
  const open = useUi((s) => s.showShortcuts);
  const set = useUi((s) => s.set);
  const engine = useUi((s) => s.engine);
  const doc = useUi((s) => s.doc);
  const [map, setMap] = useState<ShortcutMap>(loadShortcuts);
  const [combo, setCombo] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [cmd, setCmd] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { if (open) { setMap(loadShortcuts()); setCombo(null); setCmd(''); setError(''); } }, [open]);

  // Capture the next key combination while "Press keys" is active (before the global keyboard router).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !recording) { e.stopPropagation(); set('showShortcuts', false); return; }
      if (!recording) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { setRecording(false); return; }
      const c = comboOf(e);
      if (c) { setCombo(c); setRecording(false); setError(''); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, recording, set]);

  if (!open) return null;

  const valid = (name: string) => !!engine.aliases.resolve(name) || !!macroList(doc)[name.toUpperCase()];
  const assign = () => {
    const name = cmd.trim().toUpperCase();
    if (!combo) { setError('Press "Press keys" and then the key combination.'); return; }
    if (!name) { setError('Type the command to run.'); return; }
    if (!valid(name)) { setError(`"${name}" is not a command, alias or action macro.`); return; }
    const next = { ...map, [combo]: name };
    setMap(next); saveShortcuts(next); setCombo(null); setCmd(''); setError('');
  };
  const remove = (c: string) => { const next = { ...map }; delete next[c]; setMap(next); saveShortcuts(next); };
  const input = 'bg-chrome-800 border border-chrome-500 rounded-sm px-1.5 h-[26px] outline-none';
  const builtinTaken = combo && BUILTIN_SHORTCUTS[combo] && !map[combo];

  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-start justify-center pt-[8vh]" onPointerDown={(e) => { if (e.target === e.currentTarget) set('showShortcuts', false); }}>
      <div role="dialog" aria-modal="true" aria-label="Keyboard Shortcuts" className="w-[560px] max-w-[94vw] bg-chrome-700 border border-chrome-500 shadow-2xl text-[13px] text-ink">
        <div className="flex items-center h-[30px] bg-chrome-600 px-3 font-semibold">Customize: Keyboard Shortcuts</div>
        <div className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <button className={`px-2 h-[26px] rounded-sm border border-chrome-500 ${recording ? 'bg-accent text-white' : 'hover:bg-chrome-500'}`} onClick={() => setRecording(!recording)}>
              {recording ? 'Press a key combination…' : 'Press keys'}
            </button>
            <span className="min-w-[110px] font-mono" aria-label="Key combination">{combo ?? '—'}</span>
            <input className={`${input} flex-1 min-w-[140px]`} value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Command, alias or macro" aria-label="Command"
              onKeyDown={(e) => { if (e.key === 'Enter') assign(); }} />
            <button className="px-3 h-[26px] rounded-sm bg-accent text-white" onClick={assign}>Assign</button>
          </div>
          {builtinTaken && <p className="text-[12px] text-amber-300">{combo} is the built-in shortcut for {BUILTIN_SHORTCUTS[combo!]}; yours will replace it.</p>}
          {map[combo ?? ''] && <p className="text-[12px] text-amber-300">{combo} already runs {map[combo!]}; assigning replaces it.</p>}
          {error && <p className="text-[12px] text-red-400" role="alert">{error}</p>}
          <div className="border border-chrome-500 max-h-[300px] overflow-y-auto">
            <table className="w-full text-[12px]">
              <thead className="bg-chrome-600/60 text-ink-dim sticky top-0"><tr><th className="text-left px-2 h-[22px]">Keys</th><th className="text-left px-2">Runs</th><th className="w-[70px]" /></tr></thead>
              <tbody>
                {Object.entries(map).sort().map(([c, n]) => (
                  <tr key={c} className="border-t border-chrome-600">
                    <td className="px-2 h-[24px] font-mono">{c}</td><td className="px-2">{n}</td>
                    <td><button className="px-2 rounded-sm hover:bg-chrome-500" onClick={() => remove(c)}>Remove</button></td>
                  </tr>
                ))}
                {Object.entries(BUILTIN_SHORTCUTS).filter(([c]) => !map[c]).map(([c, n]) => (
                  <tr key={c} className="border-t border-chrome-600 text-ink-dim">
                    <td className="px-2 h-[24px] font-mono">{c}</td><td className="px-2">{n} (built in)</td><td />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-ink-dim">Use Ctrl, Alt or Shift with a key, or F1–F12. Plain letters stay free for typing commands. Shortcuts are kept in this browser for every drawing.</p>
        </div>
        <div className="flex justify-end gap-2 px-4 pb-3">
          <button className="px-4 h-[28px] rounded-sm border border-chrome-500 hover:bg-chrome-500" onClick={() => set('showShortcuts', false)}>Close</button>
        </div>
      </div>
    </div>
  );
};
