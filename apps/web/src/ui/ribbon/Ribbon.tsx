import { memo, useMemo, useSyncExternalStore } from 'react';
import type { Layer } from '@opencad/cad-core';
import { colorLabel, colorToCss, LINEWEIGHTS, lineweightLabel, STANDARD_COLORS } from '../../cad/colors';
import { applyProp } from '../../state/actions';
import { runCommand, useUi } from '../../state/store';
import { Icon } from '../icons';
import { LINETYPES } from '@opencad/renderer';
import { ribbonFor, type RibbonPanel, type RibbonTool } from './ribbonData';
import { loadRibbon, subscribeRibbon } from '../shell/shortcuts';
import { viewActions } from '../../cad/viewRef';

const ToolButton = ({ t }: { t: RibbonTool }) => {
  const active = useUi((s) => s.engineState.command === t.cmd);
  const tip = `${t.label}${t.tip ? ` — ${t.tip}` : ''}\nCommand: ${t.cmd}`;
  if (t.size === 'large') {
    return (
      <button title={tip} onClick={() => runCommand(t.cmd)}
        className={`flex flex-col items-center justify-start gap-1 w-[54px] h-[66px] pt-1.5 rounded-sm hover:bg-chrome-500 ${active ? 'bg-accent-soft' : ''}`}>
        <Icon name={t.icon} size={30} />
        <span className="text-[11px] leading-tight text-center">{t.label}</span>
      </button>
    );
  }
  return (
    <button title={tip} onClick={() => runCommand(t.cmd)}
      className={`flex items-center gap-1.5 h-[21px] px-1 rounded-sm hover:bg-chrome-500 whitespace-nowrap ${active ? 'bg-accent-soft' : ''}`}>
      <Icon name={t.icon} size={16} />
      <span className="text-[11px]">{t.label}</span>
    </button>
  );
};

const ToolPanel = ({ tools }: { tools: RibbonTool[] }) => {
  const large = tools.filter((t) => t.size === 'large');
  const small = tools.filter((t) => t.size !== 'large');
  const cols: RibbonTool[][] = [];
  for (let i = 0; i < small.length; i += 3) cols.push(small.slice(i, i + 3));
  return (
    <div className="flex items-start gap-0.5">
      {large.map((t) => <ToolButton key={t.label} t={t} />)}
      {cols.map((c, i) => (
        <div key={i} className="flex flex-col gap-0.5 py-0.5">{c.map((t) => <ToolButton key={t.label + t.cmd} t={t} />)}</div>
      ))}
    </div>
  );
};

const LayerFlags = ({ l }: { l: Layer }) => (
  <span className="flex items-center gap-0.5 text-ink-dim">
    <Icon name="bulbOn" size={13} className={l.on ? 'text-yellow-300' : 'text-chrome-400'} />
    <Icon name={l.frozen ? 'snow' : 'sun'} size={13} className={l.frozen ? 'text-sky-300' : 'text-yellow-200'} />
    <Icon name={l.locked ? 'lockClosed' : 'lockOpen'} size={13} />
    <span className="inline-block w-3 h-3 border border-black/40" style={{ background: colorToCss(l.color) }} />
  </span>
);

const LayersPanel = () => {
  useUi((s) => s.docVersion);
  const doc = useUi((s) => s.doc);
  const selection = useUi((s) => s.selection);
  const layers = [...doc.layers.values()];
  const selLayers = new Set(selection.map((h) => doc.get(h)?.layer).filter(Boolean));
  const shown = selection.length ? (selLayers.size === 1 ? [...selLayers][0]! : '*VARIES*') : doc.sysvars.CLAYER;
  const current = doc.layers.get(shown);
  return (
    <div className="flex flex-col gap-1 py-1 w-[230px]">
      <div className="flex items-center gap-1">
        <button title="Layer Properties (LA)" onClick={() => runCommand('LAYER')} className="flex flex-col items-center w-[54px] h-[60px] pt-1 rounded-sm hover:bg-chrome-500">
          <Icon name="layers" size={28} /><span className="text-[11px] leading-tight text-center">Layer Properties</span>
        </button>
        <div className="flex-1 flex flex-col gap-1">
          <label className="flex items-center gap-1 bg-chrome-800 border border-chrome-500 rounded-sm px-1 h-[24px]" title={selection.length ? 'Move selected objects to layer' : 'Set current layer'}>
            {current && <LayerFlags l={current} />}
            <select className="flex-1 bg-transparent outline-none min-w-0" value={shown}
              onChange={(e) => applyProp('layer', e.target.value)}>
              {shown === '*VARIES*' && <option value="*VARIES*" disabled>*VARIES*</option>}
              {layers.map((l) => <option key={l.name} value={l.name} className="bg-chrome-800">{l.name}</option>)}
            </select>
          </label>
          <div className="flex gap-1">
            <button className="px-1.5 h-[20px] rounded-sm hover:bg-chrome-500 text-[11px]" title="Make the selected object's layer current"
              onClick={() => { const l = selection[0] && doc.get(selection[0])?.layer; if (l) doc.setSysVar('CLAYER', l); }}>Make Current</button>
            <button className="px-1.5 h-[20px] rounded-sm hover:bg-chrome-500 text-[11px]" title="Match layer (LAYMCH)" onClick={() => runCommand('MATCHPROP')}>Match Layer</button>
          </div>
        </div>
      </div>
    </div>
  );
};

const PropertiesPanel = () => {
  useUi((s) => s.docVersion);
  const doc = useUi((s) => s.doc);
  const selection = useUi((s) => s.selection);
  const first = selection[0] ? doc.get(selection[0]) : undefined;
  const color = first?.color ?? (doc.sysvars.CECOLOR as Layer['color'] | undefined) ?? { kind: 'aci' as const, index: 256 };
  const lw = first?.lineweight ?? (doc.sysvars.CELWEIGHT as number | undefined) ?? -1;
  const lt = first?.linetype ?? (doc.sysvars.CELTYPE as string | undefined) ?? 'ByLayer';
  const colorKey = color.kind === 'aci' ? String(color.index) : 'rgb';
  return (
    <div className="flex items-start gap-1 py-1">
      <button title="Match Properties (MA)" onClick={() => runCommand('MATCHPROP')} className="flex flex-col items-center w-[54px] h-[60px] pt-1 rounded-sm hover:bg-chrome-500">
        <Icon name="matchprop" size={28} /><span className="text-[11px] leading-tight text-center">Match Properties</span>
      </button>
      <div className="flex flex-col gap-0.5 w-[150px]">
        <select className="h-[21px] bg-chrome-800 border border-chrome-500 rounded-sm" value={colorKey} title="Object color"
          onChange={(e) => applyProp('color', { kind: 'aci', index: Number(e.target.value) })}>
          {[256, 0, ...STANDARD_COLORS].map((i) => <option key={i} value={i}>{colorLabel({ kind: 'aci', index: i })}</option>)}
        </select>
        <select className="h-[21px] bg-chrome-800 border border-chrome-500 rounded-sm" value={lw} title="Lineweight"
          onChange={(e) => applyProp('lineweight', Number(e.target.value))}>
          {[-1, -2, -3, ...LINEWEIGHTS].map((w) => <option key={w} value={w}>{lineweightLabel(w)}</option>)}
        </select>
        <select className="h-[21px] bg-chrome-800 border border-chrome-500 rounded-sm" value={lt} title="Linetype"
          onChange={(e) => applyProp('linetype', e.target.value)}>
          {['ByLayer', 'ByBlock', ...LINETYPES.map((l) => l.name)].map((n) => <option key={n}>{n}</option>)}
        </select>
      </div>
    </div>
  );
};

const ViewPanel = () => (
  <div className="flex items-start gap-0.5">
    <button title="Zoom Extents (Z ⏎ E)" onClick={() => viewActions.zoomExtents()} className="flex flex-col items-center w-[54px] h-[66px] pt-1.5 rounded-sm hover:bg-chrome-500">
      <Icon name="zoomExt" size={30} /><span className="text-[11px] leading-tight">Extents</span>
    </button>
    <div className="flex flex-col gap-0.5 py-0.5">
      <ToolButton t={{ cmd: 'PAN', label: 'Pan', icon: 'pan' }} />
      <button className="flex items-center gap-1.5 h-[21px] px-1 rounded-sm hover:bg-chrome-500 text-[11px]" onClick={() => viewActions.zoomPrevious()}><Icon name="undo" />Previous</button>
      <ToolButton t={{ cmd: 'REGEN', label: 'Regen', icon: 'rotate' }} />
    </div>
  </div>
);

const Panel = memo(function Panel({ p }: { p: RibbonPanel }) {
  return (
    <div className="flex flex-col border-r border-chrome-500/70 px-1.5 h-full">
      <div className="flex-1 flex items-start">
        {'tools' in p ? <ToolPanel tools={p.tools} />
          : p.custom === 'layers' ? <LayersPanel />
          : p.custom === 'properties' ? <PropertiesPanel />
          : <ViewPanel />}
      </div>
      <div className="text-center text-[11px] text-ink-dim h-[17px] leading-[17px] flex items-center justify-center gap-1 bg-chrome-600/60 -mx-1.5">
        {p.title}<Icon name="chevronDown" size={10} />
      </div>
    </div>
  );
});

export const Ribbon = memo(function Ribbon() {
  const workspace = useUi((s) => s.workspace);
  const tab = useUi((s) => s.ribbonTab);
  const set = useUi((s) => s.set);
  const custom = useSyncExternalStore(subscribeRibbon, loadRibbon);
  const tabs = useMemo(() => ribbonFor(workspace, custom), [workspace, custom]);
  const active = tabs.find((t) => t.name === tab) ?? tabs[0]!;
  return (
    <div className="bg-chrome-700 border-b border-black/40 select-none">
      <div className="flex items-end h-[26px] bg-chrome-800 px-1 gap-0.5" role="tablist">
        {tabs.map((t) => (
          <button key={t.name} role="tab" aria-selected={t.name === active.name} onClick={() => set('ribbonTab', t.name)}
            className={`px-3 h-[24px] text-[12px] rounded-t-sm ${t.name === active.name ? 'bg-chrome-700 text-white' : 'text-ink-dim hover:text-ink hover:bg-chrome-600/50'}`}>
            {t.name}
          </button>
        ))}
      </div>
      <div className="flex h-[92px] overflow-x-auto overflow-y-hidden" role="tabpanel">
        {active.panels.map((p, i) => <Panel key={`${active.name}-${i}`} p={p} />)}
      </div>
    </div>
  );
});
