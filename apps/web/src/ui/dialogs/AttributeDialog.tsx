import { useEffect, useState } from 'react';
import { attributeRows, setAttributes, type InsertEntity } from '@opencad/cad-core';
import { useUi } from '../../state/store';

/**
 * Edit Attributes (ATTEDIT / EATTEDIT, or double-click a block that has
 * attributes): one field per tag; OK applies every change as one undo step.
 */

const btn = 'px-3 h-7 rounded-sm text-[12px] border border-chrome-500 bg-chrome-600 hover:bg-chrome-500 disabled:opacity-40';
const input = 'w-full h-7 px-2 bg-chrome-900 border border-chrome-500 rounded-sm text-[13px] focus:outline-none focus:border-brand';
const close = () => useUi.getState().set('attribEdit', null);

export const AttributeDialog = () => {
  const handle = useUi((s) => s.attribEdit);
  const doc = useUi((s) => s.doc);
  const e = handle ? doc.get(handle) : undefined;
  const rows = e?.type === 'INSERT' ? attributeRows(e as InsertEntity) : [];
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => { setValues(Object.fromEntries(rows.map((r) => [r.tag, r.value]))); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [handle]);
  useEffect(() => {
    if (!handle) return;
    const onKey = (k: KeyboardEvent) => { if (k.key === 'Escape') { k.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [handle]);
  if (!handle || !e || e.type !== 'INSERT') return null;
  const ok = () => {
    const changed = Object.fromEntries(Object.entries(values).filter(([t, v]) => rows.find((r) => r.tag === t)?.value !== v));
    if (Object.keys(changed).length) {
      doc.undo.begin('ATTEDIT');
      try { setAttributes({ doc }, handle, changed); } finally { doc.undo.end(); }
    }
    close();
  };
  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-start justify-center pt-[10vh]" onPointerDown={(x) => { if (x.target === x.currentTarget) close(); }}>
      <form role="dialog" aria-modal="true" aria-label="Edit Attributes" onSubmit={(x) => { x.preventDefault(); ok(); }}
        className="w-[460px] max-w-[94vw] bg-chrome-700 border border-chrome-500 shadow-2xl text-[13px] text-ink">
        <div className="flex items-center h-8 px-3 bg-chrome-800 border-b border-chrome-500">
          <span className="flex-1 font-semibold">Edit Attributes — {e.block}</span>
          <button type="button" aria-label="Close" onClick={close} className="w-6 h-6 rounded-sm hover:bg-chrome-600">✕</button>
        </div>
        <div className="p-4 max-h-[60vh] overflow-y-auto">
          {rows.length === 0 && <p className="text-ink-dim">This block has no editable attributes.</p>}
          {rows.map((r, i) => (
            <label key={r.tag} className="grid grid-cols-[160px_1fr] items-center gap-2 py-1">
              <span className="text-ink-dim truncate" title={r.tag}>{r.prompt}{r.invisible ? ' (invisible)' : ''}</span>
              <input className={input} autoFocus={i === 0} value={values[r.tag] ?? ''} aria-label={r.prompt}
                onChange={(x) => setValues((v) => ({ ...v, [r.tag]: x.target.value }))} />
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2 px-3 py-2 border-t border-chrome-500">
          <button type="submit" className={btn}>OK</button>
          <button type="button" className={btn} onClick={close}>Cancel</button>
        </div>
      </form>
    </div>
  );
};
