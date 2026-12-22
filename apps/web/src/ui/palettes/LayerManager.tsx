import { memo, useMemo, useRef, useState } from 'react';
import type { Layer } from '@opencad/cad-core';
import { colorToCss, LINEWEIGHTS, lineweightLabel, STANDARD_COLORS } from '../../cad/colors';
import { useUi } from '../../state/store';
import { Icon } from '../icons';
import { LINETYPES } from '@opencad/renderer';

const ROW_H = 24;

/** Layer Properties Manager (LA). Virtualised rows so thousand-layer DXFs stay smooth. */
export const LayerManager = memo(function LayerManager() {
  const version = useUi((s) => s.docVersion);
  const doc = useUi((s) => s.doc);
  const engine = useUi((s) => s.engine);
  const set = useUi((s) => s.set);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [pos, setPos] = useState({ x: 70, y: 40 });
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const viewportH = 300;

  const layers = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return [...doc.layers.values()].filter((l) => !f || l.name.toLowerCase().includes(f)).sort((a, b) => (a.name === '0' ? -1 : b.name === '0' ? 1 : a.name.localeCompare(b.name, undefined, { numeric: true })));
  }, [doc, filter, version]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of doc.entities.values()) m.set(e.layer, (m.get(e.layer) ?? 0) + 1);
    return m;
  }, [doc, version]);

  const guard = (fn: () => void) => { try { fn(); } catch (e) { engine.print(e instanceof Error ? e.message : String(e)); } };
  const patch = (name: string, p: Partial<Layer>) => guard(() => doc.modifyLayer(name, p));
  const current = doc.sysvars.CLAYER;

  const newLayer = () => guard(() => {
    let i = 1;
    while (doc.layers.has(`Layer${i}`)) i++;
    const l = doc.addLayer(`Layer${i}`);
    setSelected(l.name); setEditing(l.name);
  });

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 5);
  const visible = layers.slice(first, first + Math.ceil(viewportH / ROW_H) + 10);

  const cell = 'px-1.5 flex items-center justify-center';
  const iconBtn = 'p-0.5 rounded-sm hover:bg-chrome-500';

  return (
    <div className="absolute z-30 w-[820px] max-w-[calc(100%-20px)] bg-chrome-700 border border-chrome-500 shadow-2xl text-[12px]" style={{ left: pos.x, top: pos.y }}
      role="dialog" aria-label="Layer Properties Manager" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex items-center h-[26px] bg-chrome-600 px-2 cursor-move"
        onPointerDown={(e) => { drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y }; (e.target as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (drag.current) setPos({ x: e.clientX - drag.current.dx, y: e.clientY - drag.current.dy }); }}
        onPointerUp={() => { drag.current = null; }}>
        <span className="flex-1 font-semibold">Layer Properties Manager</span>
        <button title="Close" className={iconBtn} onClick={() => set('showLayers', false)} onPointerDown={(e) => e.stopPropagation()}><Icon name="close" size={14} /></button>
      </div>
      <div className="flex items-center gap-1 p-1.5 border-b border-chrome-500">
        <button title="New Layer (Alt+N)" className={`${iconBtn} flex items-center gap-1 px-1.5`} onClick={newLayer}><Icon name="plus" size={15} />New</button>
        <button title="Delete Layer" className={`${iconBtn} flex items-center gap-1 px-1.5`} disabled={!selected}
          onClick={() => selected && guard(() => { doc.deleteLayer(selected); setSelected(null); })}><Icon name="erase" size={15} />Delete</button>
        <button title="Set Current (Alt+C)" className={`${iconBtn} flex items-center gap-1 px-1.5`} disabled={!selected}
          onClick={() => selected && guard(() => doc.setSysVar('CLAYER', selected))}><Icon name="check" size={15} />Set Current</button>
        <div className="flex-1" />
        <span className="text-ink-dim">Current layer: <b className="text-ink">{current}</b></span>
        <label className="flex items-center gap-1 bg-chrome-800 border border-chrome-500 rounded-sm px-1 h-[22px] ml-2">
          <Icon name="search" size={13} className="text-ink-dim" />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search for layer" className="bg-transparent outline-none w-[140px]" />
        </label>
      </div>
      <div className="grid grid-cols-[34px_minmax(140px,1fr)_34px_42px_38px_34px_92px_90px_92px_60px_minmax(80px,1fr)] bg-chrome-600/60 h-[22px] items-center text-ink-dim text-[11px] font-semibold">
        <span className={cell}>St</span><span className="px-1.5">Name</span><span className={cell}>On</span><span className={cell}>Freeze</span>
        <span className={cell}>Lock</span><span className={cell}>Plot</span><span className="px-1.5">Color</span><span className="px-1.5">Linetype</span>
        <span className="px-1.5">Lineweight</span><span className={cell}>Transp.</span><span className="px-1.5">Description</span>
      </div>
      <div className="overflow-y-auto relative" style={{ height: viewportH }} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        <div style={{ height: layers.length * ROW_H, position: 'relative' }}>
          {visible.map((l, i) => {
            const idx = first + i;
            const isSel = l.name === selected;
            return (
              <div key={l.name} onClick={() => setSelected(l.name)} onDoubleClick={() => guard(() => doc.setSysVar('CLAYER', l.name))}
                className={`absolute left-0 right-0 grid grid-cols-[34px_minmax(140px,1fr)_34px_42px_38px_34px_92px_90px_92px_60px_minmax(80px,1fr)] items-center ${isSel ? 'bg-accent-soft' : idx % 2 ? 'bg-chrome-700' : 'bg-chrome-800/40'} hover:bg-chrome-600`}
                style={{ top: idx * ROW_H, height: ROW_H }}>
                <span className={cell} title={l.name === current ? 'Current layer' : `${counts.get(l.name) ?? 0} objects`}>
                  {l.name === current ? <Icon name="check" size={14} className="text-green-400" /> : <span className={`w-2.5 h-2.5 rounded-sm ${counts.get(l.name) ? 'bg-sky-400/80' : 'bg-chrome-500'}`} />}
                </span>
                <span className="px-1.5 truncate">
                  {editing === l.name ? (
                    <input autoFocus defaultValue={l.name} className="w-full bg-chrome-900 border border-accent px-1 outline-none"
                      onBlur={(e) => { const v = e.target.value.trim(); setEditing(null); if (v && v !== l.name) { guard(() => { if (doc.layers.has(v)) throw new Error(`Layer "${v}" already exists`); doc.modifyLayer(l.name, { name: v }); if (current === l.name) doc.setSysVar('CLAYER', v); }); setSelected(v); } }}
                      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }} />
                  ) : <span onDoubleClick={(e) => { e.stopPropagation(); if (l.name !== '0') setEditing(l.name); }}>{l.name}</span>}
                </span>
                <span className={cell}><button title={l.on ? 'On' : 'Off'} aria-label={`${l.name}: ${l.on ? 'turn off' : 'turn on'}`} className={iconBtn} onClick={() => patch(l.name, { on: !l.on })}><Icon name="bulbOn" size={15} className={l.on ? 'text-yellow-300' : 'text-chrome-400'} /></button></span>
                <span className={cell}><button title={l.frozen ? 'Frozen' : 'Thawed'} aria-label={`${l.name}: ${l.frozen ? 'thaw' : 'freeze'}`} className={iconBtn} onClick={() => patch(l.name, { frozen: !l.frozen })}><Icon name={l.frozen ? 'snow' : 'sun'} size={15} className={l.frozen ? 'text-sky-300' : 'text-yellow-200'} /></button></span>
                <span className={cell}><button title={l.locked ? 'Locked' : 'Unlocked'} aria-label={`${l.name}: ${l.locked ? 'unlock' : 'lock'}`} className={iconBtn} onClick={() => patch(l.name, { locked: !l.locked })}><Icon name={l.locked ? 'lockClosed' : 'lockOpen'} size={15} /></button></span>
                <span className={cell}><button title={l.plot ? 'Plot' : 'No plot'} aria-label={`${l.name}: ${l.plot ? 'disable plotting' : 'enable plotting'}`} className={iconBtn} onClick={() => patch(l.name, { plot: !l.plot })}><Icon name={l.plot ? 'printer' : 'noPrint'} size={15} /></button></span>
                <span className="px-1.5 flex items-center gap-1">
                  <span className="inline-block w-3 h-3 border border-black/50 shrink-0" style={{ background: colorToCss(l.color) }} />
                  <select aria-label={`Color of layer ${l.name}`} className="bg-transparent outline-none w-full" value={l.color.kind === 'aci' ? l.color.index : 7}
                    onChange={(e) => patch(l.name, { color: { kind: 'aci', index: Number(e.target.value) } })}>
                    {STANDARD_COLORS.map((c) => <option key={c} value={c} className="bg-chrome-800">{c <= 7 ? ['', 'red', 'yellow', 'green', 'cyan', 'blue', 'magenta', 'white'][c] : c}</option>)}
                  </select>
                </span>
                <span className="px-1.5">
                  <select aria-label={`Linetype of layer ${l.name}`} className="bg-transparent outline-none w-full" value={l.linetype} onChange={(e) => patch(l.name, { linetype: e.target.value })}>
                    {LINETYPES.map((l) => l.name).map((n) => <option key={n} className="bg-chrome-800">{n}</option>)}
                  </select>
                </span>
                <span className="px-1.5">
                  <select aria-label={`Lineweight of layer ${l.name}`} className="bg-transparent outline-none w-full" value={l.lineweight} onChange={(e) => patch(l.name, { lineweight: Number(e.target.value) })}>
                    {[-3, ...LINEWEIGHTS].map((w) => <option key={w} value={w} className="bg-chrome-800">{lineweightLabel(w)}</option>)}
                  </select>
                </span>
                <span className={cell}>
                  <input aria-label={`Transparency of layer ${l.name}`} type="number" min={0} max={90} value={l.transparency} className="w-[44px] bg-transparent outline-none text-center"
                    onChange={(e) => patch(l.name, { transparency: Math.max(0, Math.min(90, Number(e.target.value) || 0)) })} />
                </span>
                <span className="px-1.5">
                  <input aria-label={`Description of layer ${l.name}`} defaultValue={l.description} key={l.description} className="w-full bg-transparent outline-none" placeholder="—"
                    onBlur={(e) => e.target.value !== l.description && patch(l.name, { description: e.target.value })} />
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="px-2 h-[22px] flex items-center text-ink-dim text-[11px] border-t border-chrome-500">
        All: {doc.layers.size} layers displayed of {doc.layers.size} total layers · double-click a row to make it current, double-click a name to rename
      </div>
    </div>
  );
});
