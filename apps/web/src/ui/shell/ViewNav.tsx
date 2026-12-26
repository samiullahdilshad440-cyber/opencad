import { activeViewport } from '@opencad/cad-core';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Vec3, VisualStyleName } from '@opencad/cad-core';
import { VISUAL_STYLE_LABELS } from '@opencad/cad-core';
import { view, viewActions } from '../../cad/viewRef';
import { VIEW_LABELS } from '../../cad/ViewController';
import { runCommand, useUi } from '../../state/store';
import { Icon } from '../icons';

/**
 * ViewCube + Navigation Bar + viewport label menus. Original designs (no
 * vendor artwork). The cube's 3D orientation is written by the ViewController
 * straight into `view.cubeEl` — React renders this once.
 */

const HALF = 30;
type Face = { label: string; n: Vec3; u: Vec3; w: Vec3 };
const V = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const FACES: Face[] = [
  { label: 'TOP', n: V(0, 0, 1), u: V(1, 0, 0), w: V(0, 1, 0) },
  { label: 'BOTTOM', n: V(0, 0, -1), u: V(1, 0, 0), w: V(0, -1, 0) },
  { label: 'FRONT', n: V(0, -1, 0), u: V(1, 0, 0), w: V(0, 0, 1) },
  { label: 'BACK', n: V(0, 1, 0), u: V(-1, 0, 0), w: V(0, 0, 1) },
  { label: 'RIGHT', n: V(1, 0, 0), u: V(0, 1, 0), w: V(0, 0, 1) },
  { label: 'LEFT', n: V(-1, 0, 0), u: V(0, -1, 0), w: V(0, 0, 1) },
];

/** Face-local CSS frame (x right, y down, z out) → world, then pushed out to the cube surface. */
const faceMatrix = ({ n, u, w }: Face, d = HALF) =>
  `matrix3d(${u.x},${u.y},${u.z},0, ${-w.x},${-w.y},${-w.z},0, ${n.x},${n.y},${n.z},0, ${n.x * d},${n.y * d},${n.z * d},1)`;

const dirOf = (f: Face, col: number, row: number): string => {
  const i = col - 1, j = 1 - row;
  return [f.n.x + i * f.u.x + j * f.w.x, f.n.y + i * f.u.y + j * f.w.y, f.n.z + i * f.u.z + j * f.w.z].join(',');
};

export const ViewCube = memo(function ViewCube() {
  const stageRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const perspective = useUi((s) => s.perspective);
  useEffect(() => {
    view.cubeEl = stageRef.current;
    view.requestFrame();
    return () => { view.cubeEl = null; };
  }, []);

  // Click a face/edge/corner cell to look from there; drag anywhere on the cube to orbit.
  const drag = useRef<{ x: number; y: number; moved: boolean; dir: string | null } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false, dir: (e.target as HTMLElement).dataset.dir ?? null };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    view.cubeDrag(dx, dy, false);
    d.x = e.clientX; d.y = e.clientY;
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) { view.cubeDrag(0, 0, true); return; }
    if (d.dir) { const [x, y, z] = d.dir.split(',').map(Number) as [number, number, number]; view.lookFrom(V(x, y, z)); }
  };

  return (
    <div className="absolute right-3 top-3 z-10 w-[132px] h-[132px] select-none" onContextMenu={(e) => { e.preventDefault(); setMenu((m) => !m); }}>
      <button title="Home (SW Isometric)" aria-label="ViewCube Home" onClick={() => viewActions.home()}
        className="absolute left-1 top-1 z-20 p-0.5 rounded-sm text-ink-dim hover:text-ink hover:bg-chrome-600/80"><Icon name="home" size={15} /></button>
      <button title="ViewCube menu" aria-label="ViewCube menu" onClick={() => setMenu((m) => !m)}
        className="absolute right-0 bottom-1 z-20 px-1 rounded-sm text-ink-dim hover:text-ink hover:bg-chrome-600/80"><Icon name="chevronDown" size={11} /></button>
      {menu && (
        <div className="absolute right-0 top-[132px] z-30 w-44 bg-chrome-700 border border-chrome-500 shadow-xl py-1 text-[12px]" onMouseLeave={() => setMenu(false)}>
          <MenuItem onClick={() => { viewActions.home(); setMenu(false); }}>Home</MenuItem>
          <MenuItem checked={!perspective} onClick={() => { viewActions.setPerspective(false); setMenu(false); }}>Parallel</MenuItem>
          <MenuItem checked={perspective} onClick={() => { viewActions.setPerspective(true); setMenu(false); }}>Perspective</MenuItem>
          <MenuItem onClick={() => { runCommand('PLAN'); setMenu(false); }}>Plan View (current UCS)</MenuItem>
        </div>
      )}
      <div className="absolute inset-0" style={{ perspective: 'none' }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} aria-label="ViewCube" role="group">
        <div ref={stageRef} className="absolute left-1/2 top-[56px] w-0 h-0" style={{ transformStyle: 'preserve-3d' }}>
          {/* Compass ring in the XY plane, just under the cube. */}
          <div className="absolute rounded-full border-[5px] border-chrome-500/80 pointer-events-none"
            style={{ left: -54, top: -54, width: 108, height: 108, transform: `matrix3d(1,0,0,0, 0,-1,0,0, 0,0,1,0, 0,0,${-HALF - 1},1)` }}>
            {[['N', 50, -1], ['E', 101, 50], ['S', 50, 101], ['W', -1, 50]].map(([l, x, y]) => (
              <span key={l} className="absolute text-[10px] font-bold text-ink" style={{ left: `${x}%`, top: `${y}%`, transform: `translate(-50%,-50%) scaleY(-1)` }}>{l}</span>
            ))}
          </div>
          {FACES.map((f) => (
            <div key={f.label} className="absolute grid grid-cols-3 grid-rows-3 border border-[#8b96a3] bg-[#d9dee4] text-[#3a4450]"
              style={{ left: -HALF, top: -HALF, width: 2 * HALF, height: 2 * HALF, transform: faceMatrix(f), backfaceVisibility: 'hidden' }}>
              {[0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => (
                <div key={`${row}${col}`} data-dir={dirOf(f, col, row)} className="hover:bg-[#7fb2ff]/70 cursor-pointer" />
              )))}
              <span className="absolute inset-0 flex items-center justify-center text-[9.5px] font-semibold tracking-wide pointer-events-none">{f.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

const MenuItem = ({ children, onClick, checked, disabled, title }: { children: ReactNode; onClick?: () => void; checked?: boolean; disabled?: boolean; title?: string }) => (
  <button onClick={onClick} disabled={disabled} title={title}
    className="w-full flex items-center gap-2 px-2 h-6 text-left hover:bg-chrome-500 disabled:opacity-40 disabled:hover:bg-transparent">
    <span className="w-3">{checked && <Icon name="check" size={12} />}</span>{children}
  </button>
);

export const NavigationBar = memo(function NavigationBar() {
  const B = ({ icon, title, cmd, onClick, disabled }: { icon: string; title: string; cmd?: string; onClick?: () => void; disabled?: boolean }) => (
    <button title={title} aria-label={title} disabled={disabled} onClick={onClick ?? (() => cmd && runCommand(cmd))}
      className="w-8 h-8 flex items-center justify-center rounded-sm hover:bg-chrome-500 disabled:opacity-35 disabled:hover:bg-transparent"><Icon name={icon} size={18} /></button>
  );
  return (
    <div className="absolute right-[46px] top-[150px] z-10 flex flex-col items-center gap-0.5 p-0.5 rounded bg-chrome-700/85 border border-chrome-500/70 shadow" role="toolbar" aria-label="Navigation bar">
      <B icon="pan" title="Pan (PAN)" cmd="PAN" />
      <B icon="zoomExt" title="Zoom Extents" onClick={() => viewActions.zoomExtents()} />
      <B icon="orbit" title="Orbit (3DORBIT) — Shift+wheel-drag" cmd="3DORBIT" />
      <B icon="freeOrbit" title="Free Orbit (3DFORBIT) — Ctrl+Shift+wheel-drag" cmd="3DFORBIT" />
      <B icon="walk" title="Walk / Fly — coming in a later phase" disabled />
    </div>
  );
});

const VIEW_MENU: [string, keyof typeof VIEW_LABELS][] = [
  ['Top', 'top'], ['Bottom', 'bottom'], ['Left', 'left'], ['Right', 'right'], ['Front', 'front'], ['Back', 'back'],
  ['SW Isometric', 'swiso'], ['SE Isometric', 'seiso'], ['NE Isometric', 'neiso'], ['NW Isometric', 'nwiso'],
];

/** Viewport label, top-left — "[-][Top][2D Wireframe]"; each bracket opens a menu. */
export const ViewportControls = memo(function ViewportControls() {
  const [open, setOpen] = useState<null | 'vp' | 'view' | 'style'>(null);
  const viewName = useUi((st) => st.viewName);
  // Inside a layout viewport the label shows that viewport's own style.
  const style = useUi((st) => {
    const vp = st.layout !== 'Model' ? activeViewport(st.doc) : null;
    return vp ? vp.vport.style ?? '2dwireframe' : st.visualStyle;
  });
  const persp = useUi((st) => st.perspective);
  const cube = useUi((st) => st.showViewCube);
  const nav = useUi((st) => st.showNavBar);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const pick = (fn: () => void) => () => { fn(); setOpen(null); };
  const Label = ({ id, children }: { id: 'vp' | 'view' | 'style'; children: ReactNode }) => (
    <button onClick={() => setOpen(open === id ? null : id)} className={`px-px hover:text-[#7fb2ff] ${open === id ? 'text-[#7fb2ff]' : ''}`}>[{children}]</button>
  );
  return (
    <div ref={ref} className="absolute left-2 top-1.5 z-10 text-[12px] text-ink-dim font-mono">
      <Label id="vp">-</Label><Label id="view">{viewName}{persp ? ' Perspective' : ''}</Label><Label id="style">{VISUAL_STYLE_LABELS[style]}</Label>
      {open && (
        <div className="absolute left-0 top-5 w-52 bg-chrome-700 border border-chrome-500 shadow-xl py-1 font-sans text-ink">
          {open === 'vp' && <>
            <MenuItem checked={cube} onClick={pick(() => useUi.setState({ showViewCube: !cube }))}>ViewCube</MenuItem>
            <MenuItem checked={nav} onClick={pick(() => useUi.setState({ showNavBar: !nav }))}>Navigation Bar</MenuItem>
            <MenuItem onClick={pick(() => viewActions.zoomExtents())}>Zoom Extents</MenuItem>
          </>}
          {open === 'view' && <>
            {VIEW_MENU.map(([label, name]) => (
              <MenuItem key={name} checked={viewName === VIEW_LABELS[name]} onClick={pick(() => viewActions.setView(name))}>{label}</MenuItem>
            ))}
            <div className="my-1 border-t border-chrome-500" />
            <MenuItem checked={!persp} onClick={pick(() => viewActions.setPerspective(false))}>Parallel</MenuItem>
            <MenuItem checked={persp} onClick={pick(() => viewActions.setPerspective(true))}>Perspective</MenuItem>
          </>}
          {open === 'style' && (Object.keys(VISUAL_STYLE_LABELS) as VisualStyleName[]).map((v) => (
            <MenuItem key={v} checked={style === v} onClick={pick(() => viewActions.setVisualStyle(v))}>{VISUAL_STYLE_LABELS[v]}</MenuItem>
          ))}
        </div>
      )}
    </div>
  );
});
