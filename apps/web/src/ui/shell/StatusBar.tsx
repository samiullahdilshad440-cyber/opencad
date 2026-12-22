import { memo, useEffect, useRef } from 'react';
import { unitsLabel } from '@opencad/cad-core';
import { useUi, type LayoutName, type Toggles } from '../../state/store';
import { view } from '../../cad/viewRef';

const TOGGLES: { key: keyof Toggles; label: string; tip: string }[] = [
  { key: 'GRIDMODE', label: 'GRID', tip: 'Display drawing grid (F7)' },
  { key: 'SNAPMODE', label: 'SNAP', tip: 'Snap mode (F9)' },
  { key: 'ORTHOMODE', label: 'ORTHO', tip: 'Ortho mode (F8)' },
  { key: 'POLARMODE', label: 'POLAR', tip: 'Polar tracking (F10)' },
  { key: 'OSNAP', label: 'OSNAP', tip: 'Object snap (F3)' },
  { key: 'OTRACK', label: 'OTRACK', tip: 'Object snap tracking (F11)' },
  { key: 'DYNMODE', label: 'DYN', tip: 'Dynamic input (F12)' },
  { key: 'LWDISPLAY', label: 'LWT', tip: 'Show/hide lineweight' },
  { key: 'TRANSPARENCY', label: 'TRANSP', tip: 'Show/hide transparency' },
];

const LAYOUTS: LayoutName[] = ['Model', 'Layout1', 'Layout2'];

const Toggle = memo(function Toggle({ t }: { t: (typeof TOGGLES)[number] }) {
  const on = useUi((s) => s.toggles[t.key]);
  const toggle = useUi((s) => s.toggle);
  return (
    <button title={t.tip} aria-pressed={on} onClick={() => toggle(t.key)}
      className={`px-1.5 h-[20px] rounded-sm text-[11px] font-semibold tracking-wide ${on ? 'bg-accent-soft text-white' : 'text-ink-dim hover:bg-chrome-600'}`}>
      {t.label}
    </button>
  );
});

export const StatusBar = memo(function StatusBar() {
  const coordsRef = useRef<HTMLSpanElement>(null);
  const layout = useUi((s) => s.layout);
  const set = useUi((s) => s.set);
  const selection = useUi((s) => s.selection.length);
  const workspace = useUi((s) => s.workspace);
  const units = useUi((s) => (void s.docVersion, unitsLabel(s.doc.sysvars)));
  // Hand the readout node to the controller: it is updated on pointer move without React.
  useEffect(() => { view.coordsEl = coordsRef.current; return () => { view.coordsEl = null; }; }, []);
  return (
    <div className="flex items-center h-[28px] bg-chrome-800 border-t border-black/40 px-1 gap-1 text-[12px]">
      <div className="flex items-end h-full gap-0.5" role="tablist" aria-label="Layouts">
        {LAYOUTS.map((l) => (
          <button key={l} role="tab" aria-selected={l === layout} onClick={() => set('layout', l)}
            className={`px-3 h-[24px] rounded-t-sm ${l === layout ? 'bg-chrome-600 text-white' : 'text-ink-dim hover:bg-chrome-700'}`}>{l}</button>
        ))}
      </div>
      <span className="w-px h-4 bg-chrome-500 mx-1" />
      <span ref={coordsRef} className="font-mono text-[11px] text-ink-dim w-[220px] truncate" title="Cursor coordinates">0.0000, 0.0000, 0.0000</span>
      <span className="px-2 h-[20px] leading-[20px] rounded-sm bg-chrome-600 text-[11px] font-semibold">{layout === 'Model' ? 'MODEL' : 'PAPER'}</span>
      <div className="flex items-center gap-0.5">{TOGGLES.map((t) => <Toggle key={t.key} t={t} />)}</div>
      <div className="flex-1" />
      {selection > 0 && <span className="text-ink-dim text-[11px]">{selection} selected</span>}
      <span className="text-ink-dim text-[11px] px-1" title="Annotation scale">1:1</span>
      <span className="text-ink-dim text-[11px] px-1" title="Units (UNITS)">{units}</span>
      <select aria-label="Workspace switching" value={workspace} className="bg-transparent text-ink-dim text-[11px] outline-none hover:text-ink"
        onChange={(e) => { set('workspace', e.target.value as never); set('ribbonTab', 'Home'); }}>
        <option>Drafting & Annotation</option><option>3D Modeling</option>
      </select>
    </div>
  );
});
