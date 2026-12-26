import { memo, useEffect, useRef } from 'react';
import { confirmDiscard, openDrawing, saveDrawing } from '../../state/actions';
import { runCommand, useUi, type Workspace } from '../../state/store';
import { Icon } from '../icons';
import { AccountArea } from '../dialogs/CloudDialogs';
import { useCloud } from '../../cloud/cloud';

const WORKSPACES: Workspace[] = ['Drafting & Annotation', '3D Modeling'];

const QatButton = ({ icon, title, onClick, disabled }: { icon: string; title: string; onClick: () => void; disabled?: boolean }) => (
  <button title={title} onClick={onClick} disabled={disabled} className="p-1 rounded-sm hover:bg-chrome-500 disabled:opacity-35 disabled:hover:bg-transparent">
    <Icon name={icon} size={16} />
  </button>
);

const AppMenu = () => {
  const open = useUi((s) => s.appMenuOpen);
  const set = useUi((s) => s.set);
  const newDrawing = useUi((s) => s.newDrawing);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) set('appMenuOpen', false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open, set]);
  const item = (icon: string, label: string, hint: string, fn: () => void) => (
    <button className="flex items-center gap-3 w-full px-3 py-2 hover:bg-chrome-600 text-left" onClick={() => { set('appMenuOpen', false); fn(); }}>
      <Icon name={icon} size={22} /><span className="flex-1">{label}</span><span className="text-ink-dim text-[11px]">{hint}</span>
    </button>
  );
  return (
    <div ref={ref} className="relative">
      <button title="Application menu" onClick={() => set('appMenuOpen', !open)}
        className="h-[30px] w-[42px] flex items-center justify-center bg-brand hover:brightness-110 font-bold text-white text-[15px] tracking-tight">
        OC
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 w-[300px] bg-chrome-700 border border-chrome-500 shadow-2xl py-1 text-[13px]">
          {item('newDoc', 'New', 'Ctrl+N', () => confirmDiscard() && newDrawing())}
          {item('open', 'Open…', 'Ctrl+O', () => confirmDiscard() && openDrawing())}
          {item('save', 'Save', 'Ctrl+S', () => saveDrawing())}
          {item('saveAs', 'Save As…', 'Ctrl+Shift+S', () => saveDrawing(true))}
          <div className="border-t border-chrome-500 my-1" />
          {item('open', 'Open from cloud…', '', () => runCommand('CLOUDOPEN'))}
          {item('save', 'Save to cloud…', '', () => useCloud.getState().set('dialog', useCloud.getState().user ? 'projects' : 'signin'))}
          <div className="border-t border-chrome-500 my-1" />
          {item('import', 'Import DXF…', 'DXFIN', () => runCommand('DXFIN'))}
          {item('export', 'Export DXF / PDF / SVG…', 'EXPORT', () => runCommand('EXPORT'))}
          {item('plot', 'Print', 'Ctrl+P', () => runCommand('PLOT'))}
        </div>
      )}
    </div>
  );
};

export const TitleBar = memo(function TitleBar() {
  const workspace = useUi((s) => s.workspace);
  const set = useUi((s) => s.set);
  const fileName = useUi((s) => s.fileName);
  const dirty = useUi((s) => s.dirty);
  useUi((s) => s.docVersion);
  const doc = useUi((s) => s.doc);
  const newDrawing = useUi((s) => s.newDrawing);
  return (
    <div className="flex items-center h-[30px] bg-chrome-800 border-b border-black/40">
      <AppMenu />
      <div className="flex items-center gap-0.5 px-1.5" role="toolbar" aria-label="Quick Access Toolbar">
        <QatButton icon="newDoc" title="New (Ctrl+N)" onClick={() => confirmDiscard() && newDrawing()} />
        <QatButton icon="open" title="Open (Ctrl+O)" onClick={() => confirmDiscard() && openDrawing()} />
        <QatButton icon="save" title="Save (Ctrl+S)" onClick={() => saveDrawing()} />
        <QatButton icon="saveAs" title="Save As" onClick={() => saveDrawing(true)} />
        <QatButton icon="plot" title="Plot" onClick={() => runCommand('PLOT')} />
        <span className="w-px h-4 bg-chrome-500 mx-1" />
        <QatButton icon="undo" title={`Undo ${doc.undo.peekUndoLabel() ?? ''} (Ctrl+Z)`} disabled={!doc.undo.canUndo} onClick={() => runCommand('U')} />
        <QatButton icon="redo" title={`Redo ${doc.undo.peekRedoLabel() ?? ''} (Ctrl+Y)`} disabled={!doc.undo.canRedo} onClick={() => runCommand('REDO')} />
        <span className="w-px h-4 bg-chrome-500 mx-1" />
        <select aria-label="Workspace" value={workspace} className="bg-chrome-700 border border-chrome-500 rounded-sm h-[22px] px-1 text-[12px]"
          onChange={(e) => { set('workspace', e.target.value as Workspace); set('ribbonTab', 'Home'); }}>
          {WORKSPACES.map((w) => <option key={w}>{w}</option>)}
        </select>
      </div>
      <div className="flex-1 text-center text-[12px] text-ink-dim truncate">
        OpenCAD — <span className="text-ink">{fileName}{dirty ? '*' : ''}</span>
      </div>
      <div className="min-w-[200px] flex justify-end items-center gap-1">
        <button title="Help (F1)" aria-label="Help" onClick={() => useUi.getState().set('showHelp', true)}
          className="w-6 h-6 rounded-full border border-chrome-500 text-[13px] font-semibold text-ink-dim hover:text-white hover:bg-chrome-600">?</button>
        <AccountArea />
      </div>
    </div>
  );
});

export const FileTabs = memo(function FileTabs() {
  const fileName = useUi((s) => s.fileName);
  const dirty = useUi((s) => s.dirty);
  const newDrawing = useUi((s) => s.newDrawing);
  return (
    <div className="flex items-end h-[26px] bg-chrome-900 px-1 gap-0.5 border-b border-chrome-600">
      <div className="px-3 h-[24px] flex items-center text-ink-dim text-[12px] rounded-t-sm hover:bg-chrome-700 cursor-default">Start</div>
      <div className="px-3 h-[24px] flex items-center gap-2 bg-chrome-700 text-white text-[12px] rounded-t-sm">
        {fileName.replace(/\.ocad$/, '')}{dirty ? '*' : ''}
      </div>
      <button title="New drawing" onClick={() => confirmDiscard() && newDrawing()} className="h-[22px] w-[22px] flex items-center justify-center rounded-sm hover:bg-chrome-700 mb-0.5">
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
});
