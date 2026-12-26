import { memo, useEffect, useRef } from 'react';
import {
  activeViewport, annoScale, ANNO_SCALES, currentTab, scaleName, isViewport, layoutList, scaleLabel, standardScales, switchLayout, unitsLabel, type ViewportEntity,
} from '@opencad/cad-core';
import { useUi, type Toggles } from '../../state/store';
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

/** Layout tabs from the drawing, plus "+" for a new layout. Double-click a layout tab to rename it. */
const LayoutTabs = memo(function LayoutTabs() {
  const layout = useUi((s) => s.layout);
  const names = useUi((s) => (void s.docVersion, layoutList(s.doc).map((l) => l.name).join('\u0000')));
  const go = (name: string) => {
    const { doc, engine } = useUi.getState();
    if (engine.isActive) engine.cancel();
    try { switchLayout(doc, name); } catch (e) { engine.print(String((e as Error).message)); }
  };
  const run = (...inputs: string[]) => {
    const { engine } = useUi.getState();
    if (engine.isActive) engine.cancel();
    for (const i of inputs) engine.submitText(i);
  };
  return (
    <div className="flex items-end h-full gap-0.5 shrink-0 max-w-[40%] overflow-x-auto" role="tablist" aria-label="Layouts">
      {['Model', ...names.split('\u0000')].map((l) => (
        <button key={l} role="tab" aria-selected={l === layout} onClick={() => go(l)}
          onDoubleClick={() => { if (l === 'Model') return; const n = window.prompt('Rename layout', l); if (n && n.trim() && n.trim() !== l) run('LAYOUT', 'R', l, n.trim()); }}
          title={l === 'Model' ? 'Model space' : `${l} (double-click to rename)`}
          className={`px-3 h-[24px] shrink-0 rounded-t-sm whitespace-nowrap ${l === layout ? 'bg-chrome-600 text-white' : 'text-ink-dim hover:bg-chrome-700'}`}>{l}</button>
      ))}
      <button title="New layout" aria-label="New layout" onClick={() => run('LAYOUT', 'N', '')}
        className="px-2 h-[24px] rounded-t-sm text-ink-dim hover:bg-chrome-700">+</button>
    </div>
  );
});

/** MODEL / PAPER button (toggles MSPACE ↔ PSPACE on a layout) and the viewport scale list. */
const SpaceControls = memo(function SpaceControls() {
  const info = useUi((s) => {
    void s.docVersion;
    const tab = currentTab(s.doc);
    if (tab === 'Model') return 'model';
    const act = activeViewport(s.doc);
    const sel = s.selection.length === 1 ? s.doc.get(s.selection[0]!) : undefined;
    const vp = act ?? (isViewport(sel) ? sel : null);
    return `${act ? 'ms' : 'ps'}|${vp ? `${vp.handle}|${vp.vport.scale}|${vp.vport.locked ? 1 : 0}` : ''}`;
  });
  if (info === 'model') return <span className="px-2 h-[20px] leading-[20px] rounded-sm bg-chrome-600 text-[11px] font-semibold">MODEL</span>;
  const [mode, handle] = info.split('|');
  const { doc, engine } = useUi.getState();
  const vp = handle ? (doc.get(handle) as ViewportEntity | undefined) : undefined;
  const toggle = () => { if (engine.isActive) engine.cancel(); engine.submitText(mode === 'ms' ? 'PSPACE' : 'MSPACE'); };
  const scales = vp ? standardScales(doc) : [];
  const cur = vp ? scaleLabel(doc, vp.vport.scale) : '';
  return (
    <>
      <button onClick={toggle} title={mode === 'ms' ? 'Working inside a viewport — click for paper space (PSPACE)' : 'Working on paper — click to work inside a viewport (MSPACE)'}
        className="px-2 h-[20px] leading-[20px] rounded-sm bg-chrome-600 hover:bg-chrome-500 text-[11px] font-semibold">{mode === 'ms' ? 'MODEL' : 'PAPER'}</button>
      {vp && (
        <select aria-label="Viewport scale" title={vp.vport.locked ? 'Viewport scale (locked)' : 'Viewport scale'} value={cur} disabled={vp.vport.locked}
          className="bg-transparent text-ink text-[11px] outline-none max-w-[110px] disabled:text-ink-dim"
          onChange={(e) => {
            const s = scales.find(([, l]) => l === e.target.value);
            if (!s) return;
            if (engine.isActive) engine.cancel();
            doc.modifyEntity(vp.handle, (x) => (isViewport(x) ? { ...x, vport: { ...x.vport, scale: s[0] } } : x));
          }}>
          {!scales.some(([, l]) => l === cur) && <option value={cur} className="bg-chrome-800">{cur}</option>}
          {scales.map(([, l]) => <option key={l} value={l} className="bg-chrome-800">{l}</option>)}
        </select>
      )}
    </>
  );
});

/** Annotation scale (CANNOSCALE) and "show all annotative objects" (ANNOALLVISIBLE). */
const AnnoScale = memo(function AnnoScale() {
  const cur = useUi((s) => (void s.docVersion, scaleName(s.doc, annoScale(s.doc))));
  const all = useUi((s) => (void s.docVersion, s.doc.sysvars.ANNOALLVISIBLE !== 0));
  const run = (...inputs: string[]) => {
    const { engine } = useUi.getState();
    if (engine.isActive) engine.cancel();
    for (const i of inputs) engine.submitText(i);
  };
  return (
    <>
      <button title={all ? 'Annotation visibility: showing all annotative objects (click to show only the current scale)' : 'Annotation visibility: current scale only (click to show all)'}
        aria-pressed={all} onClick={() => run('ANNOALLVISIBLE', all ? '0' : '1')}
        className={`px-1 h-[20px] rounded-sm text-[11px] font-semibold ${all ? 'text-ink' : 'text-ink-dim'} hover:bg-chrome-600`}>A</button>
      <select aria-label="Annotation scale" title="Annotation scale (CANNOSCALE)" value={cur}
        className="bg-transparent text-ink-dim text-[11px] outline-none hover:text-ink max-w-[80px]"
        onChange={(e) => run('CANNOSCALE', e.target.value)}>
        {!ANNO_SCALES.includes(cur) && <option value={cur} className="bg-chrome-800">{cur}</option>}
        {ANNO_SCALES.map((l) => <option key={l} value={l} className="bg-chrome-800">{l}</option>)}
      </select>
    </>
  );
});

export const StatusBar = memo(function StatusBar() {
  const coordsRef = useRef<HTMLSpanElement>(null);
  const set = useUi((s) => s.set);
  const selection = useUi((s) => s.selection.length);
  const workspace = useUi((s) => s.workspace);
  const units = useUi((s) => (void s.docVersion, unitsLabel(s.doc.sysvars)));
  // Hand the readout node to the controller: it is updated on pointer move without React.
  useEffect(() => { view.coordsEl = coordsRef.current; return () => { view.coordsEl = null; }; }, []);
  return (
    <div className="flex items-center h-[28px] bg-chrome-800 border-t border-black/40 px-1 gap-1 text-[12px]">
      <LayoutTabs />
      <span className="w-px h-4 bg-chrome-500 mx-1" />
      <span ref={coordsRef} className="font-mono text-[11px] text-ink-dim w-[220px] min-w-[90px] shrink truncate" title="Cursor coordinates">0.0000, 0.0000, 0.0000</span>
      <SpaceControls />
      <div className="flex items-center gap-0.5">{TOGGLES.map((t) => <Toggle key={t.key} t={t} />)}</div>
      <div className="flex-1" />
      {selection > 0 && <span className="text-ink-dim text-[11px]">{selection} selected</span>}
      <AnnoScale />
      <span className="text-ink-dim text-[11px] px-1" title="Units (UNITS)">{units}</span>
      <select aria-label="Workspace switching" value={workspace} className="bg-transparent text-ink-dim text-[11px] outline-none hover:text-ink"
        onChange={(e) => { set('workspace', e.target.value as never); set('ribbonTab', 'Home'); }}>
        <option>Drafting & Annotation</option><option>3D Modeling</option>
      </select>
    </div>
  );
});
