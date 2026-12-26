import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { macroList } from '@opencad/cad-core';
import { runCommand, useUi } from '../../state/store';
import { Icon } from '../icons';

/** A tool on a palette: runs a command (or an action macro) when clicked. */
interface Tool { cmd: string; label: string; icon: string }

const TABS: Record<string, Tool[]> = {
  Draw: [
    { cmd: 'LINE', label: 'Line', icon: 'line' }, { cmd: 'PLINE', label: 'Polyline', icon: 'polyline' },
    { cmd: 'CIRCLE', label: 'Circle', icon: 'circle' }, { cmd: 'ARC', label: 'Arc', icon: 'arc' },
    { cmd: 'RECTANG', label: 'Rectangle', icon: 'rectangle' }, { cmd: 'POLYGON', label: 'Polygon', icon: 'polygon' },
    { cmd: 'ELLIPSE', label: 'Ellipse', icon: 'ellipse' }, { cmd: 'SPLINE', label: 'Spline', icon: 'spline' },
    { cmd: 'HATCH', label: 'Hatch', icon: 'hatch' }, { cmd: 'XLINE', label: 'Construction Line', icon: 'xline' },
    { cmd: 'REVCLOUD', label: 'Revision Cloud', icon: 'cloud' }, { cmd: 'POINT', label: 'Point', icon: 'point' },
  ],
  Modify: [
    { cmd: 'MOVE', label: 'Move', icon: 'move' }, { cmd: 'COPY', label: 'Copy', icon: 'copy' },
    { cmd: 'ROTATE', label: 'Rotate', icon: 'rotate' }, { cmd: 'MIRROR', label: 'Mirror', icon: 'mirror' },
    { cmd: 'SCALE', label: 'Scale', icon: 'scale' }, { cmd: 'STRETCH', label: 'Stretch', icon: 'stretch' },
    { cmd: 'TRIM', label: 'Trim', icon: 'trim' }, { cmd: 'EXTEND', label: 'Extend', icon: 'extend' },
    { cmd: 'OFFSET', label: 'Offset', icon: 'offset' }, { cmd: 'FILLET', label: 'Fillet', icon: 'fillet' },
    { cmd: 'CHAMFER', label: 'Chamfer', icon: 'chamfer' }, { cmd: 'ARRAY', label: 'Array', icon: 'array' },
  ],
  Annotate: [
    { cmd: 'MTEXT', label: 'Multiline Text', icon: 'mtext' }, { cmd: 'TEXT', label: 'Single Line Text', icon: 'text' },
    { cmd: 'DIMLINEAR', label: 'Linear Dimension', icon: 'dimlinear' }, { cmd: 'DIMALIGNED', label: 'Aligned Dimension', icon: 'dimaligned' },
    { cmd: 'DIMRADIUS', label: 'Radius Dimension', icon: 'dimradius' }, { cmd: 'MLEADER', label: 'Multileader', icon: 'leader' },
    { cmd: 'TABLE', label: 'Table', icon: 'table' }, { cmd: 'DCLINEAR', label: 'Linear Constraint', icon: 'constraint' },
  ],
};

const MY_KEY = 'opencad.toolpalette.mine';
const loadMine = (): Tool[] => { try { return JSON.parse(localStorage.getItem(MY_KEY) ?? '[]') as Tool[]; } catch { return []; } };

/**
 * Tool Palettes (TOOLPALETTES / Ctrl+3): tabs of one-click tools, the
 * drawing's blocks, its recorded action macros, and a "My Tools" tab you fill
 * with your own commands (kept in this browser).
 */
export const ToolPalettes = memo(function ToolPalettes() {
  const doc = useUi((s) => s.doc);
  const engine = useUi((s) => s.engine);
  const version = useUi((s) => s.docVersion);
  const set = useUi((s) => s.set);
  const [tab, setTab] = useState('Draw');
  const [mine, setMine] = useState<Tool[]>(loadMine);
  const [adding, setAdding] = useState('');
  const [recording, setRecording] = useState(!!engine.recording);
  const [pos, setPos] = useState({ x: 8, y: 8 });
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  useEffect(() => { setRecording(!!engine.recording); return engine.onRecording(setRecording); }, [engine]);
  useEffect(() => { try { localStorage.setItem(MY_KEY, JSON.stringify(mine)); } catch { /* storage blocked */ } }, [mine]);

  const blocks = useMemo(() => [...doc.blocks.values()].filter((b) => !b.name.startsWith('*') && !b.xref).map((b) => b.name).sort(), [doc, version]);
  const macros = useMemo(() => Object.entries(macroList(doc)), [doc, version]);

  const addMine = () => {
    const cmd = adding.trim().toUpperCase();
    if (!cmd) return;
    if (!engine.aliases.resolve(cmd) && !macroList(doc)[cmd]) { engine.print(`Tool Palettes: "${cmd}" is not a command or action macro.`); return; }
    if (!mine.some((t) => t.cmd === cmd)) setMine([...mine, { cmd, label: cmd, icon: macroList(doc)[cmd] ? 'star' : 'select' }]);
    setAdding('');
  };

  const btn = 'flex items-center gap-2 w-full px-2 h-[30px] text-left rounded-sm hover:bg-chrome-500';
  const tabs = ['Draw', 'Modify', 'Annotate', 'Blocks', 'Actions', 'My Tools'];

  return (
    <div className="absolute z-30 w-[236px] bg-chrome-700 border border-chrome-500 shadow-2xl text-[12px] flex flex-col max-h-[calc(100%-60px)]"
      style={{ left: pos.x, top: pos.y }} role="dialog" aria-label="Tool Palettes" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex items-center h-[26px] bg-chrome-600 px-2 cursor-move"
        onPointerDown={(e) => {
          const r = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
          const box = (e.currentTarget.parentElement!.offsetParent as HTMLElement).getBoundingClientRect();
          drag.current = { dx: e.clientX - (r.left - box.left), dy: e.clientY - (r.top - box.top) };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => { if (drag.current) setPos({ x: Math.max(1, e.clientX - drag.current.dx), y: Math.max(0, e.clientY - drag.current.dy) }); }}
        onPointerUp={() => { drag.current = null; }}>
        <span className="flex-1 font-semibold">Tool Palettes</span>
        <button title="Close (Ctrl+3)" className="p-0.5 rounded-sm hover:bg-chrome-500" onPointerDown={(e) => e.stopPropagation()} onClick={() => set('showToolPalettes', false)}><Icon name="close" size={14} /></button>
      </div>
      <div className="flex flex-wrap gap-0.5 p-1 border-b border-chrome-500" role="tablist">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`px-1.5 h-[22px] rounded-sm ${tab === t ? 'bg-accent text-white' : 'hover:bg-chrome-500'}`}>{t}</button>
        ))}
      </div>
      <div className="overflow-y-auto p-1 min-h-[120px]">
        {TABS[tab]?.map((t) => (
          <button key={t.cmd} className={btn} title={t.cmd} onClick={() => runCommand(t.cmd)}><Icon name={t.icon} size={18} />{t.label}</button>
        ))}

        {tab === 'Blocks' && (blocks.length
          ? blocks.map((b) => (
            <button key={b} className={btn} title={`Insert ${b}`} onClick={() => { runCommand('INSERT'); engine.submitText(b); }}><Icon name="insert" size={18} />{b}</button>
          ))
          : <p className="p-2 text-ink-dim">No blocks in this drawing. Make one with BLOCK, then click it here to insert it.</p>)}

        {tab === 'Actions' && <>
          <div className="flex gap-1 p-1">
            <button className={`flex-1 h-[26px] rounded-sm border border-chrome-500 flex items-center justify-center gap-1 ${recording ? 'bg-red-700 text-white' : 'hover:bg-chrome-500'}`}
              onClick={() => runCommand(recording ? 'ACTSTOP' : 'ACTRECORD')}>
              <span className={`inline-block w-2.5 h-2.5 rounded-full ${recording ? 'bg-white animate-pulse' : 'bg-red-500'}`} />{recording ? 'Stop' : 'Record'}
            </button>
          </div>
          {recording && <p className="px-2 pb-1 text-ink-dim">Recording: run your commands, then press Stop and name the macro.</p>}
          {macros.length
            ? macros.map(([n, steps]) => (
              <div key={n} className="flex items-center">
                <button className={btn} title={`Play ${n} (${steps.length} steps)`} onClick={() => runCommand(n)}><Icon name="star" size={18} />{n}</button>
                <button title={`Delete ${n}`} className="p-1 rounded-sm hover:bg-chrome-500" onClick={() => { runCommand('ACTMANAGER'); engine.submitText('Delete'); engine.submitText(n); }}><Icon name="erase" size={14} /></button>
              </div>
            ))
            : !recording && <p className="p-2 text-ink-dim">No action macros yet. Press Record, draw or edit as usual, then Stop: the steps replay with one click or by typing the macro's name.</p>}
        </>}

        {tab === 'My Tools' && <>
          {mine.map((t, i) => (
            <div key={t.cmd} className="flex items-center">
              <button className={btn} title={t.cmd} onClick={() => runCommand(t.cmd)}><Icon name={t.icon} size={18} />{t.label}</button>
              <button title="Move up" className="p-1 rounded-sm hover:bg-chrome-500 disabled:opacity-30" disabled={!i} onClick={() => { const m = [...mine]; [m[i - 1], m[i]] = [m[i]!, m[i - 1]!]; setMine(m); }}>▲</button>
              <button title={`Remove ${t.label}`} className="p-1 rounded-sm hover:bg-chrome-500" onClick={() => setMine(mine.filter((x) => x !== t))}><Icon name="close" size={12} /></button>
            </div>
          ))}
          <form className="flex gap-1 p-1" onSubmit={(e) => { e.preventDefault(); addMine(); }}>
            <input value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Command or macro name" aria-label="Command to add"
              className="flex-1 min-w-0 bg-chrome-800 border border-chrome-500 rounded-sm px-1 h-[24px] outline-none" />
            <button type="submit" className="px-2 h-[24px] rounded-sm border border-chrome-500 hover:bg-chrome-500">Add</button>
          </form>
          {!mine.length && <p className="px-2 text-ink-dim">Add the commands you use most (OFFSET, DIMSTYLE, a macro…). They stay in this browser for every drawing.</p>}
        </>}
      </div>
    </div>
  );
});
