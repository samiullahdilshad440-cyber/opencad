import { useEffect, useState } from 'react';
import type { TextEntity } from '@opencad/cad-core';
import { useUi } from '../../state/store';

/**
 * Multiline text editor. Opens while MTEXT asks for its text (OK sends it to
 * the command) and when you double-click or TEXTEDIT an MTEXT object (OK
 * applies text, height, width, justification and spacing as one undo step).
 * Ctrl+Enter = OK, Esc = Cancel.
 */

const btn = 'px-3 h-7 rounded-sm text-[12px] border border-chrome-500 bg-chrome-600 hover:bg-chrome-500 disabled:opacity-40';
const input = 'h-7 px-2 bg-chrome-900 border border-chrome-500 rounded-sm text-[13px] focus:outline-none focus:border-brand';
const JUSTS = ['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

export const TextEditorDialog = () => {
  const editHandle = useUi((s) => s.textEdit);
  const prompting = useUi((s) => s.engineState.prompt?.type === 'string' && !!s.engineState.prompt.multiline);
  const doc = useUi((s) => s.doc);
  const engine = useUi((s) => s.engine);
  const ent = editHandle ? doc.get(editHandle) : undefined;
  const e = ent?.type === 'TEXT' && ent.mtext ? (ent as TextEntity & { mtext: NonNullable<TextEntity['mtext']> }) : undefined;
  const open = prompting || !!e;
  const [text, setText] = useState('');
  const [height, setHeight] = useState('');
  const [width, setWidth] = useState('');
  const [just, setJust] = useState('TL');
  const [spacing, setSpacing] = useState('1');
  useEffect(() => {
    if (e) { setText(e.value); setHeight(String(e.height)); setWidth(String(e.mtext.width)); setJust(e.mtext.just ?? 'TL'); setSpacing(String(e.mtext.spacing ?? 1)); }
    else if (prompting) setText('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editHandle, prompting]);

  const cancel = () => { if (e) useUi.getState().set('textEdit', null); else engine.cancel(); };
  const ok = () => {
    if (!e) { engine.submitText(text.trim() ? text.replace(/\s+$/, '') : ''); return; }
    const h = Number(height), w = Number(width), sp = Number(spacing);
    if (text.trim()) {
      doc.undo.begin('TEXTEDIT');
      try {
        doc.modifyEntity(e.handle, (x) => (x.type === 'TEXT' && x.mtext ? {
          ...x, value: text.replace(/\s+$/, ''), height: h > 0 ? h : x.height,
          mtext: { width: w >= 0 ? w : x.mtext.width, ...(just !== 'TL' && { just }), ...(sp > 0 && sp !== 1 && { spacing: sp }) },
        } : x));
      } finally { doc.undo.end(); }
    }
    useUi.getState().set('textEdit', null);
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (k: KeyboardEvent) => {
      if (k.key === 'Escape') { k.stopPropagation(); k.preventDefault(); cancel(); }
      else if (k.key === 'Enter' && (k.ctrlKey || k.metaKey)) { k.stopPropagation(); k.preventDefault(); ok(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-start justify-center pt-[10vh]">
      <form role="dialog" aria-modal="true" aria-label="Text Editor" onSubmit={(x) => { x.preventDefault(); ok(); }}
        className="w-[560px] max-w-[94vw] bg-chrome-700 border border-chrome-500 shadow-2xl text-[13px] text-ink">
        <div className="flex items-center h-8 px-3 bg-chrome-800 border-b border-chrome-500">
          <span className="flex-1 font-semibold">Text Editor{e ? '' : ' — new multiline text'}</span>
          <button type="button" aria-label="Close" onClick={cancel} className="w-6 h-6 rounded-sm hover:bg-chrome-600">✕</button>
        </div>
        {e && (
          <div className="flex flex-wrap gap-3 px-4 pt-3 items-center">
            <label className="flex items-center gap-1">Height<input className={`${input} w-20`} value={height} onChange={(x) => setHeight(x.target.value)} aria-label="Text height" /></label>
            <label className="flex items-center gap-1">Width<input className={`${input} w-20`} value={width} onChange={(x) => setWidth(x.target.value)} aria-label="Frame width (0 = no wrapping)" title="0 = no wrapping" /></label>
            <label className="flex items-center gap-1">Justify
              <select className={input} value={just} onChange={(x) => setJust(x.target.value)} aria-label="Justification">{JUSTS.map((j) => <option key={j}>{j}</option>)}</select>
            </label>
            <label className="flex items-center gap-1">Line spacing<input className={`${input} w-14`} value={spacing} onChange={(x) => setSpacing(x.target.value)} aria-label="Line spacing factor" /></label>
          </div>
        )}
        <div className="p-4">
          <textarea autoFocus value={text} onChange={(x) => setText(x.target.value)} rows={8} spellCheck
            aria-label="Text" className="w-full p-2 bg-white text-black font-sans text-[14px] border border-chrome-500 rounded-sm focus:outline-none focus:border-brand resize-y" />
          <p className="text-[11px] text-ink-dim mt-1">Enter starts a new paragraph. Lines wrap to the frame width. Ctrl+Enter = OK.</p>
        </div>
        <div className="flex justify-end gap-2 px-3 py-2 border-t border-chrome-500">
          <button type="submit" className={btn}>OK</button>
          <button type="button" className={btn} onClick={cancel}>Cancel</button>
        </div>
      </form>
    </div>
  );
};
