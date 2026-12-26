import { useEffect, useMemo, useState } from 'react';
import { runCommand, useUi } from '../../state/store';
import { ribbonFor } from '../ribbon/ribbonData';
import { COMMAND_HELP, GUIDE } from '../help/helpData';

/**
 * Help (F1, HELP or ?): a getting-started guide and a searchable reference of
 * every command with its aliases, what it does and where it is on the ribbon.
 * Opened during a command, it starts at that command.
 */
export const HelpDialog = () => {
  const open = useUi((s) => s.showHelp);
  const set = useUi((s) => s.set);
  const engine = useUi((s) => s.engine);
  const workspace = useUi((s) => s.workspace);
  const [page, setPage] = useState<'guide' | 'commands'>('guide');
  const [q, setQ] = useState('');

  // Start at the command in progress (HELP itself has finished by the time this renders).
  useEffect(() => {
    if (!open) return;
    const cmd = engine.state.command;
    if (cmd && cmd !== 'HELP') { setPage('commands'); setQ(cmd); } else { setQ(''); }
  }, [open, engine]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === 'F1') { e.preventDefault(); e.stopPropagation(); set('showHelp', false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, set]);

  /** Ribbon place of each command ("Home → Draw → Line"). */
  const where = useMemo(() => {
    const m = new Map<string, { path: string; tip?: string }>();
    for (const t of ribbonFor(workspace)) for (const p of t.panels) if ('tools' in p) for (const x of p.tools) {
      if (!m.has(x.cmd)) m.set(x.cmd, { path: `${t.name} → ${p.title} → ${x.label}`, ...(x.tip && x.tip.length > 4 && { tip: x.tip.replace(/\s*\([A-Z0-9]+\)$/, '') }) });
    }
    return m;
  }, [workspace]);

  const rows = useMemo(() => {
    const names = engine.aliases.commandNames().filter((n) => engine.isImplemented(n));
    const s = q.trim().toUpperCase();
    const all = names.map((n) => ({ n, aliases: engine.aliases.aliasesFor(n), text: COMMAND_HELP[n] ?? where.get(n)?.tip ?? '', at: where.get(n)?.path }));
    if (!s) return all.filter((r) => r.text);
    // A typed alias finds its command; words search the descriptions too.
    const viaAlias = engine.aliases.resolve(s)?.command;
    return all.filter((r) => r.n === viaAlias || r.n.includes(s) || r.aliases.includes(s) || r.text.toUpperCase().includes(s))
      .sort((a, b) => Number(b.n === viaAlias || b.n === s) - Number(a.n === viaAlias || a.n === s) || Number(b.n.startsWith(s)) - Number(a.n.startsWith(s)));
  }, [engine, q, where]);

  if (!open) return null;
  const close = () => set('showHelp', false);
  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-start justify-center pt-[6vh]" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-label="Help" className="w-[720px] max-w-[94vw] h-[80vh] flex flex-col bg-chrome-700 border border-chrome-500 shadow-2xl text-[13px] text-ink">
        <div className="flex items-center h-[30px] bg-chrome-600 px-3 font-semibold">
          <span className="flex-1">Help</span>
          <button aria-label="Close help" className="w-6 h-6 rounded-sm hover:bg-chrome-500" onClick={close}>✕</button>
        </div>
        <div className="flex gap-0.5 px-3 pt-2 border-b border-chrome-500" role="tablist">
          {([['guide', 'Getting started'], ['commands', 'Commands']] as const).map(([k, n]) => (
            <button key={k} role="tab" aria-selected={page === k} onClick={() => setPage(k)}
              className={`px-3 h-[26px] rounded-t-sm ${page === k ? 'bg-chrome-600 text-white' : 'text-ink-dim hover:bg-chrome-600/50'}`}>{n}</button>
          ))}
        </div>
        {page === 'guide' ? (
          <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
            {GUIDE.map((g) => (
              <section key={g.title}>
                <h3 className="font-semibold text-white mb-1">{g.title}</h3>
                <ul className="list-disc pl-5 space-y-1 text-[12.5px] leading-snug">{g.lines.map((l) => <li key={l}>{l}</li>)}</ul>
              </section>
            ))}
            <p className="text-[12px] text-ink-dim">Look up any command on the Commands tab. Press F1 during a command to jump to its help.</p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col p-4 gap-2">
            <input autoFocus className="bg-chrome-800 border border-chrome-500 rounded-sm px-2 h-[28px] outline-none" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Search a command, alias or word (e.g. circle, TR, round corner)" aria-label="Search commands" />
            <div className="flex-1 overflow-y-auto border border-chrome-500" role="list">
              {!rows.length && <p className="p-3 text-ink-dim">Nothing found. Try another word.</p>}
              {rows.map((r) => (
                <div key={r.n} role="listitem" className="px-3 py-2 border-b border-chrome-600 last:border-b-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-white">{r.n}</span>
                    {r.aliases.length > 0 && <span className="text-ink-dim text-[12px]">alias {r.aliases.slice(0, 3).join(', ')}</span>}
                    <span className="flex-1" />
                    <button className="px-2 h-[22px] rounded-sm border border-chrome-500 hover:bg-chrome-500 text-[12px]" onClick={() => { close(); runCommand(r.n); }}>Run</button>
                  </div>
                  {r.text && <p className="text-[12.5px] mt-0.5">{r.text}</p>}
                  {r.at && <p className="text-[11px] text-ink-dim mt-0.5">Ribbon: {r.at}</p>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
