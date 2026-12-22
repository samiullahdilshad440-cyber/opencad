import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { Keyword } from '@opencad/cad-core';
import { useUi } from '../../state/store';
import { Icon } from '../icons';
import { view } from '../../cad/viewRef';

/** Lets the global keyboard router push keystrokes into the command line. */
export const commandLineBus = {
  focus: (_append?: string) => {},
};

const kwDisplay = (k: Keyword | string) => (typeof k === 'string' ? k : k.display);

/** Split "Specify next point or [Close/Undo] <10>:" so keywords render as clickable links. */
const PromptText = ({ onKeyword }: { onKeyword: (k: string) => void }) => {
  const st = useUi((s) => s.engineState);
  const p = st.prompt;
  if (!p) return <span className="text-ink-dim">Type a command</span>;
  const kws = p.keywords ?? [];
  const [before, after] = st.promptText.split(/ or \[.*\]/);
  return (
    <span className="whitespace-nowrap">
      {st.command && <span className="text-ink-dim">{st.command} </span>}
      {kws.length ? (
        <>
          {before} or [
          {kws.map((k, i) => {
            const d = kwDisplay(k);
            const sc = d.replace(/[^A-Z0-9]/g, '') || d;
            return (
              <span key={d}>
                {i > 0 && '/'}
                <button className="text-sky-300 hover:underline" onMouseDown={(e) => { e.preventDefault(); onKeyword(sc); }}>{d}</button>
              </span>
            );
          })}
          ]{after}
        </>
      ) : st.promptText}
    </span>
  );
};

export const CommandLine = memo(function CommandLine() {
  const engine = useUi((s) => s.engine);
  const history = useUi((s) => s.history);
  const expanded = useUi((s) => s.historyExpanded);
  const set = useUi((s) => s.set);
  const st = useUi((s) => s.engineState);
  const [text, setText] = useState('');
  const [suggestIdx, setSuggestIdx] = useState(0);
  const [recallIdx, setRecallIdx] = useState(-1);
  const typed = useRef<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const histRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(
    () => (!st.command && text.trim() && !text.includes(',') ? engine.aliases.suggest(text, 10) : []),
    [text, st.command, engine],
  );

  useEffect(() => {
    commandLineBus.focus = (append) => {
      inputRef.current?.focus();
      if (append) setText((t) => t + append);
    };
  }, []);

  useEffect(() => { histRef.current?.scrollTo({ top: histRef.current.scrollHeight }); }, [history, expanded]);

  // Mirror typed text into the dynamic-input tooltip.
  useEffect(() => {
    const el = view.dynEl?.querySelector<HTMLElement>('[data-typed]');
    if (el) { el.textContent = text; el.style.display = text ? '' : 'none'; }
  }, [text]);

  const submit = (value: string) => {
    const v = value.trim();
    if (!st.command && v) {
      typed.current = [...typed.current.filter((x) => x !== v), v].slice(-50);
    }
    setText('');
    setRecallIdx(-1);
    setSuggestIdx(0);
    engine.submitText(value);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const stringPrompt = st.prompt?.type === 'string';
    if (e.key === 'Enter' || (e.key === ' ' && !stringPrompt)) {
      e.preventDefault();
      if (!text && view.exitNavMode()) return;
      const pick = suggestions.length && suggestIdx > 0 ? suggestions[suggestIdx]!.command : null;
      submit(pick ?? text);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (text) { setText(''); return; }
      if (view.cancelGesture()) return;
      if (engine.isActive) engine.cancel();
      else useUi.getState().setSelection([]);
      return;
    }
    if (e.key === 'Tab' && suggestions.length) {
      e.preventDefault();
      setText(suggestions[Math.max(0, suggestIdx)]!.command);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const up = e.key === 'ArrowUp';
      if (suggestions.length) {
        setSuggestIdx((i) => (up ? Math.max(0, i - 1) : Math.min(suggestions.length - 1, i + 1)));
        return;
      }
      const list = typed.current;
      if (!list.length) return;
      const next = up ? (recallIdx < 0 ? list.length - 1 : Math.max(0, recallIdx - 1)) : recallIdx < 0 ? -1 : recallIdx + 1;
      if (next < 0 || next >= list.length) { setRecallIdx(-1); setText(''); return; }
      setRecallIdx(next);
      setText(list[next]!);
    }
  };

  const visibleHistory = expanded ? history.slice(-300) : history.slice(-3);

  return (
    <div className="absolute left-1/2 -translate-x-1/2 bottom-3 w-[min(860px,calc(100%-120px))] z-20 select-text" onPointerDown={(e) => e.stopPropagation()}>
      {suggestions.length > 0 && (
        <ul className="absolute bottom-[calc(100%+2px)] left-8 min-w-[240px] bg-chrome-800 border border-chrome-500 shadow-xl rounded-sm py-0.5 text-[12px]" role="listbox">
          {suggestions.map((s, i) => (
            <li key={s.input + s.command} role="option" aria-selected={i === suggestIdx}
              onMouseDown={(e) => { e.preventDefault(); submit(s.command); }}
              className={`px-2 py-0.5 cursor-default flex justify-between gap-4 ${i === suggestIdx ? 'bg-accent-soft' : 'hover:bg-chrome-600'}`}>
              <span>{s.isAlias ? <><b>{s.input}</b> <span className="text-ink-dim">({s.command})</span></> : s.command}</span>
              {!engine.isImplemented(s.command) && <span className="text-ink-dim text-[10px]">coming soon</span>}
            </li>
          ))}
        </ul>
      )}
      <div ref={histRef} className={`bg-chrome-900/85 backdrop-blur-sm text-[12px] font-mono px-2 py-0.5 overflow-y-auto ${expanded ? 'max-h-[260px]' : 'max-h-[54px]'} rounded-t-sm`}>
        {visibleHistory.map((l, i) => <div key={history.length - visibleHistory.length + i} className="text-ink-dim whitespace-pre-wrap">{l}</div>)}
      </div>
      <div className="flex items-center gap-1 h-[28px] bg-chrome-800 border border-chrome-500 rounded-b-sm px-1 shadow-lg">
        <button title="Command history (F2)" onClick={() => set('historyExpanded', !expanded)} className="p-0.5 hover:bg-chrome-600 rounded-sm">
          <Icon name="chevronDown" size={14} className={expanded ? '' : 'rotate-180'} />
        </button>
        <Icon name="search" size={14} className="text-ink-dim" />
        <div className="text-[12px] font-mono shrink-0 max-w-[60%] overflow-hidden"><PromptText onKeyword={(k) => submit(k)} /></div>
        <input ref={inputRef} value={text} spellCheck={false} autoComplete="off" aria-label="Command line"
          onChange={(e) => { setText(e.target.value); setSuggestIdx(0); }}
          onKeyDown={onKeyDown}
          className="flex-1 min-w-0 bg-transparent outline-none font-mono text-[12px] text-white" />
      </div>
    </div>
  );
});
