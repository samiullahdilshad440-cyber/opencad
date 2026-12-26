import { useEffect, useRef, useState } from 'react';
import { colorRgb, parseMText, updateFields, type TextEntity } from '@opencad/cad-core';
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
const COLORS: [string, number][] = [['Red', 1], ['Yellow', 2], ['Green', 3], ['Cyan', 4], ['Blue', 5], ['Magenta', 6], ['White/Black', 7], ['ByLayer', 256]];
const tool = 'min-w-7 h-7 px-1.5 rounded-sm text-[13px] border border-chrome-500 bg-chrome-600 hover:bg-chrome-500';

/** What the formatted text will look like (format codes applied). */
const Preview = ({ value }: { value: string }) => (
  <div aria-label="Preview" className="mt-2 p-2 bg-white text-black text-[14px] border border-chrome-500 rounded-sm max-h-32 overflow-auto leading-snug">
    {parseMText(value, 1).map((p, i) => (
      <div key={i} className="min-h-[1.2em]">
        {p.map((r, j) => {
          const rgb = r.color && !(r.color.kind === 'aci' && (r.color.index === 7 || r.color.index === 256)) ? colorRgb(r.color) : null;
          const style = {
            fontWeight: r.bold ? 700 : undefined, fontStyle: r.italic ? 'italic' : undefined, fontSize: `${r.scale}em`,
            textDecoration: [r.underline && 'underline', r.overline && 'overline'].filter(Boolean).join(' ') || undefined,
            color: rgb ? `rgb(${rgb.join(',')})` : undefined, fontFamily: r.font || undefined,
          };
          return r.stack
            ? <span key={j} style={style} className="inline-flex flex-col align-middle text-[0.6em] leading-none mx-0.5 text-center">
                <span className={r.stack.kind === '/' ? 'border-b border-black' : ''}>{r.stack.top}</span><span>{r.stack.bottom}</span>
              </span>
            : <span key={j} style={style} className="whitespace-pre-wrap">{r.text}</span>;
        })}
      </div>
    ))}
  </div>
);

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
  const [cols, setCols] = useState('1');
  const [gutter, setGutter] = useState('');
  const [colH, setColH] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  /** Wrap the selection in format codes (or insert at the caret). */
  const wrap = (before: string, after: string, fallback = '') => {
    const t = area.current;
    if (!t) return;
    const a = t.selectionStart, b = t.selectionEnd;
    const sel = text.slice(a, b) || fallback;
    const next = text.slice(0, a) + before + sel + after + text.slice(b);
    setText(next);
    requestAnimationFrame(() => { t.focus(); t.setSelectionRange(a + before.length, a + before.length + sel.length); });
  };
  /**
   * Make the paragraphs the selection touches a list: each starts with a
   * bullet or its number and a tab, with a hanging indent so wrapped lines
   * line up with the text. The paragraph after the list goes back to no indent.
   */
  const list = (kind: 'bullet' | 'number' | 'letter') => {
    const t = area.current;
    if (!t) return;
    const a = text.lastIndexOf('\n', t.selectionStart - 1) + 1;
    let b = text.indexOf('\n', Math.max(t.selectionEnd, t.selectionStart));
    if (b < 0) b = text.length;
    const LIST = /^(\\pxi-?[\d.]+,l[\d.]+,t[\d.]+;)?(•|\d+\.|[a-z]\.)\t/;
    const paras = text.slice(a, b).split('\n').map((p) => p.replace(LIST, ''));
    const mark = (i: number) => (kind === 'bullet' ? '•' : kind === 'number' ? `${i + 1}.` : `${String.fromCharCode(97 + (i % 26))}.`);
    const body = paras.map((p, i) => `${i === 0 ? '\\pxi-1.5,l1.5,t1.5;' : ''}${mark(i)}\t${p}`).join('\n');
    const rest = text.slice(b);
    const after = rest.startsWith('\n') && !rest.startsWith('\n\\p') ? `\n\\pi0,l0,t0;${rest.slice(1)}` : rest;
    setText(text.slice(0, a) + body + after);
    requestAnimationFrame(() => { t.focus(); t.setSelectionRange(a, a + body.length); });
  };
  /** Stack the selection ("1/2", "+0.1^-0.1", "3#4") as a fraction, or insert 1/2. */
  const stack = () => wrap('\\S', ';', '1/2');
  useEffect(() => {
    if (e) { setText(e.value); setHeight(String(e.height)); setWidth(String(e.mtext.width)); setJust(e.mtext.just ?? 'TL'); setSpacing(String(e.mtext.spacing ?? 1));
      const c = e.mtext.columns;
      setCols(String(c?.count ?? 1)); setGutter(String(c?.gutter ?? e.height * 5)); setColH(String(c?.height ?? e.height * 10));
    }
    else if (prompting) setText('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editHandle, prompting]);

  const cancel = () => { if (e) useUi.getState().set('textEdit', null); else engine.cancel(); };
  const ok = () => {
    if (!e) { engine.submitText(text.trim() ? text.replace(/\s+$/, '') : ''); return; }
    const h = Number(height), w = Number(width), sp = Number(spacing);
    const n = Math.round(Number(cols)), g = Number(gutter), ch = Number(colH);
    const columns = n > 1 && n <= 100 && g >= 0 && ch > 0 ? { count: n, gutter: g, height: ch } : undefined;
    if (text.trim()) {
      doc.undo.begin('TEXTEDIT');
      try {
        doc.modifyEntity(e.handle, (x) => (x.type === 'TEXT' && x.mtext ? {
          ...x, value: text.replace(/\s+$/, ''), height: h > 0 ? h : x.height,
          mtext: { width: w >= 0 ? w : x.mtext.width, ...(just !== 'TL' && { just }), ...(sp > 0 && sp !== 1 && { spacing: sp }), ...(columns && { columns }) },
        } : x));
        updateFields(doc, [e.handle], { fileName: useUi.getState().fileName });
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
            <label className="flex items-center gap-1" title="Static columns: 1 = no columns. Width is each column's width.">Columns<input className={`${input} w-12`} value={cols} onChange={(x) => setCols(x.target.value)} aria-label="Number of columns" /></label>
            {Number(cols) > 1 && <>
              <label className="flex items-center gap-1">Gutter<input className={`${input} w-16`} value={gutter} onChange={(x) => setGutter(x.target.value)} aria-label="Column gutter" /></label>
              <label className="flex items-center gap-1">Column height<input className={`${input} w-16`} value={colH} onChange={(x) => setColH(x.target.value)} aria-label="Column height" /></label>
            </>}
          </div>
        )}
        <div className="flex flex-wrap gap-1 px-4 pt-3 items-center" role="toolbar" aria-label="Formatting">
          <button type="button" className={`${tool} font-bold`} title="Bold" aria-label="Bold" onClick={() => wrap('{\\f|b1;', '}')}>B</button>
          <button type="button" className={`${tool} italic`} title="Italic" aria-label="Italic" onClick={() => wrap('{\\f|i1;', '}')}>I</button>
          <button type="button" className={`${tool} underline`} title="Underline" aria-label="Underline" onClick={() => wrap('{\\L', '\\l}')}>U</button>
          <button type="button" className={`${tool} overline`} title="Overline" aria-label="Overline" onClick={() => wrap('{\\O', '\\o}')}>O</button>
          <select className={`${input} w-28`} aria-label="Colour" value="" onChange={(x) => { if (x.target.value) wrap(`{\\C${x.target.value};`, '}'); }}>
            <option value="">Colour…</option>{COLORS.map(([n, i]) => <option key={i} value={i}>{n}</option>)}
          </select>
          <select className={`${input} w-24`} aria-label="Relative height" value="" onChange={(x) => { if (x.target.value) wrap(`{\\H${x.target.value}x;`, '}'); }}>
            <option value="">Size…</option>{['0.5', '0.75', '1.5', '2'].map((v) => <option key={v} value={v}>× {v}</option>)}
          </select>
          <button type="button" className={tool} title="Stack the selection as a fraction (select e.g. 1/2)" aria-label="Stack" onClick={stack}>a/b</button>
          <button type="button" className={tool} title="Bulleted list" aria-label="Bulleted list" onClick={() => list('bullet')}>•≡</button>
          <button type="button" className={tool} title="Numbered list" aria-label="Numbered list" onClick={() => list('number')}>1≡</button>
          <button type="button" className={tool} title="Lettered list" aria-label="Lettered list" onClick={() => list('letter')}>a≡</button>
          <select className={`${input} w-24`} aria-label="Field" value="" title="Insert a field: text that fills itself in (UPDATEFIELD refreshes it)" onChange={(x) => { if (x.target.value) wrap(x.target.value, ''); }}>
            <option value="">Field…</option>
            <option value={'%<\\AcVar Date \\f "d/M/yyyy">%'}>Date</option>
            <option value={'%<\\AcVar Filename>%'}>File name</option>
            <option value={'%<\\AcVar CTab>%'}>Layout name</option>
          </select>
          <select className={`${input} w-24`} aria-label="Symbol" value="" onChange={(x) => { if (x.target.value) wrap(x.target.value, ''); }}>
            <option value="">Symbol…</option><option value="%%d">° Degrees</option><option value="%%p">± Plus/minus</option><option value="%%c">Ø Diameter</option>
          </select>
        </div>
        <div className="p-4 pt-2">
          <textarea ref={area} autoFocus value={text} onChange={(x) => setText(x.target.value)} rows={8} spellCheck
            aria-label="Text" className="w-full p-2 bg-white text-black font-sans text-[14px] border border-chrome-500 rounded-sm focus:outline-none focus:border-brand resize-y" />
          <p className="text-[11px] text-ink-dim mt-1">Enter starts a new paragraph. Lines wrap to the frame width. Ctrl+Enter = OK. Formatting is stored as MTEXT format codes ({'\\L … \\l, {\\C1;…}, \\S1/2;'}), so it survives DXF.</p>
          {/[\\{}]/.test(text) && <Preview value={text} />}
        </div>
        <div className="flex justify-end gap-2 px-3 py-2 border-t border-chrome-500">
          <button type="submit" className={btn}>OK</button>
          <button type="button" className={btn} onClick={cancel}>Cancel</button>
        </div>
      </form>
    </div>
  );
};
