import { useEffect, useState } from 'react';
import { macroList } from '@opencad/cad-core';
import { useUi } from '../../state/store';
import { BUILTIN_SHORTCUTS, comboOf, loadRibbon, loadShortcuts, saveRibbon, saveShortcuts, type CustomRibbon, type ShortcutMap } from '../shell/shortcuts';

/**
 * CUI: Keyboard Shortcuts assigns key combinations (Ctrl/Alt/Shift + key, or
 * F1–F12) to any command, alias or action macro; Ribbon builds a ribbon tab
 * of your own panels and buttons. Both are kept in this browser.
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
  const [page, setPage] = useState<'keys' | 'ribbon'>('keys');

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
        <div className="flex items-center h-[30px] bg-chrome-600 px-3 font-semibold">Customize User Interface</div>
        <div className="flex gap-0.5 px-3 pt-2 border-b border-chrome-500" role="tablist">
          {([['keys', 'Keyboard Shortcuts'], ['ribbon', 'Ribbon']] as const).map(([k, n]) => (
            <button key={k} role="tab" aria-selected={page === k} onClick={() => setPage(k)}
              className={`px-3 h-[26px] rounded-t-sm ${page === k ? 'bg-chrome-600 text-white' : 'text-ink-dim hover:bg-chrome-600/50'}`}>{n}</button>
          ))}
        </div>
        {page === 'ribbon' ? <RibbonEditor valid={valid} /> : <div className="p-4 flex flex-col gap-3">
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
        </div>}
        <div className="flex justify-end gap-2 px-4 pb-3">
          <button className="px-4 h-[28px] rounded-sm border border-chrome-500 hover:bg-chrome-500" onClick={() => set('showShortcuts', false)}>Close</button>
        </div>
      </div>
    </div>
  );
};

/** CUI → Ribbon: your own ribbon tab, with panels of command buttons. */
const RibbonEditor = ({ valid }: { valid: (name: string) => boolean }) => {
  const [r, setR] = useState<CustomRibbon>(loadRibbon);
  const [panel, setPanel] = useState(r.panels[0]?.title ?? 'My Panel');
  const [cmd, setCmd] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const save = (next: CustomRibbon) => { setR(next); saveRibbon(next); };
  const input = 'bg-chrome-800 border border-chrome-500 rounded-sm px-1.5 h-[26px] outline-none';
  const add = () => {
    const c = cmd.trim().toUpperCase(), title = panel.trim() || 'My Panel';
    if (!c) { setError('Type the command the button runs.'); return; }
    if (!valid(c)) { setError(`"${c}" is not a command, alias or action macro.`); return; }
    const tool = { cmd: c, label: label.trim() || c.charAt(0) + c.slice(1).toLowerCase() };
    const has = r.panels.some((p) => p.title === title);
    save({ ...r, panels: has ? r.panels.map((p) => (p.title === title ? { ...p, tools: [...p.tools, tool] } : p)) : [...r.panels, { title, tools: [tool] }] });
    setCmd(''); setLabel(''); setError('');
  };
  const removeTool = (pi: number, ti: number) => save({ ...r, panels: r.panels.map((p, i) => (i === pi ? { ...p, tools: p.tools.filter((_, j) => j !== ti) } : p)).filter((p) => p.tools.length) });
  const move = (pi: number, ti: number, d: -1 | 1) => save({ ...r, panels: r.panels.map((p, i) => {
    if (i !== pi || !p.tools[ti + d]) return p;
    const tools = [...p.tools]; [tools[ti], tools[ti + d]] = [tools[ti + d]!, tools[ti]!];
    return { ...p, tools };
  }) });
  return (
    <div className="p-4 flex flex-col gap-3">
      <label className="flex items-center gap-2">Tab name
        <input className={`${input} w-[180px]`} value={r.name} maxLength={40} aria-label="Ribbon tab name" onChange={(e) => save({ ...r, name: e.target.value || 'My Tools' })} />
      </label>
      <div className="flex items-center gap-2 flex-wrap">
        <input className={`${input} w-[120px]`} value={panel} onChange={(e) => setPanel(e.target.value)} placeholder="Panel" aria-label="Panel" list="cui-panels" />
        <datalist id="cui-panels">{r.panels.map((p) => <option key={p.title} value={p.title} />)}</datalist>
        <input className={`${input} w-[130px]`} value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Command or macro" aria-label="Button command" onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <input className={`${input} w-[110px]`} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" aria-label="Button label" onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <button className="px-3 h-[26px] rounded-sm bg-accent text-white" onClick={add}>Add button</button>
      </div>
      {error && <p className="text-[12px] text-red-400" role="alert">{error}</p>}
      <div className="border border-chrome-500 max-h-[280px] overflow-y-auto text-[12px]">
        {!r.panels.length && <p className="p-3 text-ink-dim">No buttons yet. The tab appears on the ribbon once it has a button.</p>}
        {r.panels.map((p, pi) => (
          <div key={p.title} className="border-b border-chrome-600 last:border-b-0">
            <div className="px-2 h-[22px] flex items-center bg-chrome-600/60 font-semibold">{p.title}</div>
            {p.tools.map((t, ti) => (
              <div key={`${t.cmd}-${ti}`} className="flex items-center gap-2 px-2 h-[24px] border-t border-chrome-600">
                <span className="flex-1">{t.label}</span><span className="font-mono text-ink-dim w-[120px]">{t.cmd}</span>
                <button className="px-1 rounded-sm hover:bg-chrome-500" aria-label={`Move ${t.label} left`} onClick={() => move(pi, ti, -1)}>↑</button>
                <button className="px-1 rounded-sm hover:bg-chrome-500" aria-label={`Move ${t.label} right`} onClick={() => move(pi, ti, 1)}>↓</button>
                <button className="px-2 rounded-sm hover:bg-chrome-500" onClick={() => removeTool(pi, ti)}>Remove</button>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="text-[11px] text-ink-dim">Buttons can run any command, alias or action macro (ACTRECORD), so a recorded routine gets its own button.</p>
    </div>
  );
};
