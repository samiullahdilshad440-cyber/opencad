import { useEffect, useState, type ReactNode } from 'react';
import {
  DIM_VARS, formatLength, OsnapMode, parseLength, rad2deg, deg2rad, unusedLayers, type CadDocument,
} from '@opencad/cad-core';
import { LINETYPES } from '@opencad/renderer';
import { LINEWEIGHTS, lineweightLabel } from '../../cad/colors';
import { useUi } from '../../state/store';
import { DEFAULT_OSMODE, PREF_DEFAULTS } from '../../state/prefs';

/**
 * Settings dialogs opened by OSNAP/DSETTINGS, LINETYPE, LWEIGHT, STYLE,
 * DIMSTYLE, UCSMAN and OPTIONS. One window with a page per command; every
 * change applies at once (sysvar edits, undoable where AutoCAD's are).
 */

const close = () => useUi.getState().set('settingsPanel', null);
const btn = 'px-3 h-7 rounded-sm text-[12px] border border-chrome-500 bg-chrome-600 hover:bg-chrome-500 disabled:opacity-40';
const input = 'h-7 px-2 bg-chrome-900 border border-chrome-500 rounded-sm text-[13px] focus:outline-none focus:border-brand';

const PAGES: { id: string; label: string }[] = [
  { id: 'drafting:snap', label: 'Snap and Grid' },
  { id: 'drafting:polar', label: 'Polar Tracking' },
  { id: 'drafting:osnap', label: 'Object Snap' },
  { id: 'linetype', label: 'Linetype' },
  { id: 'lineweight', label: 'Lineweight' },
  { id: 'textstyle', label: 'Text Style' },
  { id: 'dimstyle', label: 'Dimension Style' },
  { id: 'ucs', label: 'UCS' },
  { id: 'options', label: 'Options' },
];

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="grid grid-cols-[180px_1fr] items-center gap-2 py-1">
    <span className="text-ink-dim">{label}</span>
    <span>{children}</span>
  </label>
);

const Check = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) => (
  <label className="flex items-center gap-2 py-0.5 cursor-pointer">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-brand" />
    {label}
  </label>
);

/** A length field in drawing units that commits on blur / Enter. */
const LengthField = ({ doc, name, min = 0, label }: { doc: CadDocument; name: string; min?: number; label: string }) => {
  const sv = doc.sysvars;
  const cur = typeof sv[name] === 'number' ? (sv[name] as number) : 0;
  const shown = formatLength(cur, (sv.LUNITS as number) ?? 2, (sv.LUPREC as number) ?? 4);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const v = parseLength(text);
    if (Number.isFinite(v) && v >= min) doc.setSysVar(name, v); else setText(shown);
  };
  return (
    <input aria-label={label} className={`${input} w-32`} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
};

const OSNAP_ROWS: [keyof typeof OsnapMode, string][] = [
  ['END', 'Endpoint'], ['MID', 'Midpoint'], ['CEN', 'Center'], ['GCE', 'Geometric Center'], ['NOD', 'Node'],
  ['QUA', 'Quadrant'], ['INT', 'Intersection'], ['EXT', 'Extension'], ['INS', 'Insertion'], ['PER', 'Perpendicular'],
  ['TAN', 'Tangent'], ['NEA', 'Nearest'], ['APP', 'Apparent intersection'], ['PAR', 'Parallel'],
];

const OsnapPage = ({ doc }: { doc: CadDocument }) => {
  const toggles = useUi((s) => s.toggles);
  const mode = (doc.sysvars.OSMODE as number) ?? 0;
  const setMode = (m: number) => doc.setSysVar('OSMODE', m, { record: false });
  return (
    <div>
      <Check label="Object Snap On (F3)" checked={toggles.OSNAP} onChange={() => useUi.getState().toggle('OSNAP')} />
      <Check label="Object Snap Tracking On (F11)" checked={toggles.OTRACK} onChange={() => useUi.getState().toggle('OTRACK')} />
      <div className="mt-2 mb-1 text-ink-dim">Object Snap modes</div>
      <div className="grid grid-cols-2 gap-x-6">
        {OSNAP_ROWS.map(([k, label]) => (
          <Check key={k} label={label} checked={!!(mode & OsnapMode[k])} onChange={(v) => setMode(v ? mode | OsnapMode[k] : mode & ~OsnapMode[k])} />
        ))}
      </div>
      <div className="flex gap-2 mt-3">
        <button className={btn} onClick={() => setMode(OSNAP_ROWS.reduce((m, [k]) => m | OsnapMode[k], 0))}>Select All</button>
        <button className={btn} onClick={() => setMode(0)}>Clear All</button>
        <button className={btn} onClick={() => setMode(DEFAULT_OSMODE)}>Defaults</button>
      </div>
    </div>
  );
};

const SnapPage = ({ doc }: { doc: CadDocument }) => {
  const toggles = useUi((s) => s.toggles);
  return (
    <div>
      <Check label="Snap On (F9)" checked={toggles.SNAPMODE} onChange={() => useUi.getState().toggle('SNAPMODE')} />
      <Check label="Grid On (F7)" checked={toggles.GRIDMODE} onChange={() => useUi.getState().toggle('GRIDMODE')} />
      <Check label="Ortho On (F8)" checked={toggles.ORTHOMODE} onChange={() => useUi.getState().toggle('ORTHOMODE')} />
      <Check label="Dynamic Input On (F12)" checked={toggles.DYNMODE} onChange={() => useUi.getState().toggle('DYNMODE')} />
      <div className="mt-2" />
      <Row label="Snap spacing (X = Y)"><LengthField doc={doc} name="SNAPUNIT" min={1e-6} label="Snap spacing" /></Row>
    </div>
  );
};

const POLAR_ANGLES = [90, 60, 45, 30, 22.5, 18, 15, 10, 5];
const PolarPage = ({ doc }: { doc: CadDocument }) => {
  const toggles = useUi((s) => s.toggles);
  const cur = Math.round(rad2deg(doc.sysvars.POLARANG) * 1000) / 1000;
  return (
    <div>
      <Check label="Polar Tracking On (F10)" checked={toggles.POLARMODE} onChange={() => useUi.getState().toggle('POLARMODE')} />
      <Row label="Increment angle">
        <select aria-label="Polar increment angle" className={`${input} w-32`} value={cur} onChange={(e) => doc.setSysVar('POLARANG', deg2rad(Number(e.target.value)))}>
          {[...new Set([...POLAR_ANGLES, cur])].map((a) => <option key={a} value={a} className="bg-chrome-800">{a}°</option>)}
        </select>
      </Row>
    </div>
  );
};

const LinetypePage = ({ doc }: { doc: CadDocument }) => {
  const cur = (doc.sysvars.CELTYPE as string | undefined) ?? 'ByLayer';
  return (
    <div>
      <p className="text-ink-dim mb-2">Current linetype: <b className="text-ink">{cur}</b>. All standard linetypes are loaded. Double-click to make one current.</p>
      <div className="border border-chrome-500 max-h-[260px] overflow-y-auto">
        {['ByLayer', 'ByBlock', ...LINETYPES.map((l) => l.name)].map((n) => {
          const pat = LINETYPES.find((l) => l.name === n)?.pattern ?? [];
          return (
            <div key={n} onDoubleClick={() => doc.setSysVar('CELTYPE', n)} className={`flex items-center gap-3 px-2 h-7 cursor-default ${n === cur ? 'bg-accent-soft' : 'hover:bg-chrome-600'}`}>
              <span className="w-28">{n}</span>
              <svg width="160" height="8" aria-hidden className="text-ink">
                {pat.length === 0 ? <line x1="0" y1="4" x2="160" y2="4" stroke="currentColor" /> :
                  <line x1="0" y1="4" x2="160" y2="4" stroke="currentColor" strokeDasharray={pat.map((d) => Math.max(1, Math.abs(d) / 2)).join(' ')} />}
              </svg>
              <button className={`${btn} ml-auto h-6`} onClick={() => doc.setSysVar('CELTYPE', n)} disabled={n === cur}>Current</button>
            </div>
          );
        })}
      </div>
      <Row label="Global scale factor (LTSCALE)"><LengthField doc={doc} name="LTSCALE" min={1e-6} label="Linetype scale" /></Row>
    </div>
  );
};

const LineweightPage = ({ doc }: { doc: CadDocument }) => {
  const toggles = useUi((s) => s.toggles);
  const cur = (doc.sysvars.CELWEIGHT as number | undefined) ?? -1;
  return (
    <div>
      <Row label="Lineweight for new objects">
        <select aria-label="Current lineweight" className={`${input} w-40`} value={cur} onChange={(e) => doc.setSysVar('CELWEIGHT', Number(e.target.value))}>
          {[-1, -2, -3, ...LINEWEIGHTS].map((w) => <option key={w} value={w} className="bg-chrome-800">{lineweightLabel(w)}</option>)}
        </select>
      </Row>
      <Check label="Display Lineweight (LWDISPLAY)" checked={toggles.LWDISPLAY} onChange={() => useUi.getState().toggle('LWDISPLAY')} />
      <p className="text-ink-dim mt-2 text-[12px]">Default lineweight is 0.25 mm. Lineweights always print at their true width.</p>
    </div>
  );
};

const TextStylePage = ({ doc }: { doc: CadDocument }) => (
  <div>
    <Row label="Style"><span>Standard (sans-serif)</span></Row>
    <Check label="Annotative (height is the paper height, scaled by the annotation scale)" checked={doc.sysvars.ANNOTEXT === 1} onChange={(v) => doc.setSysVar('ANNOTEXT', v ? 1 : 0)} />
    <Row label={doc.sysvars.ANNOTEXT === 1 ? 'Paper text height (TEXTSIZE)' : 'Default text height (TEXTSIZE)'}><LengthField doc={doc} name="TEXTSIZE" min={1e-6} label="Text height" /></Row>
    <p className="text-ink-dim mt-2 text-[12px]">TEXT and MTEXT start with this height. Only the Standard style is available. Annotative text takes its size from the annotation scale on the status bar (CANNOSCALE); OBJECTSCALE adds more scales.</p>
  </div>
);

const DimStylePage = ({ doc }: { doc: CadDocument }) => (
  <div>
    <p className="text-ink-dim mb-2">Dimension style: <b className="text-ink">Standard</b>. Sizes are multiplied by the overall scale{doc.sysvars.DIMANNO === 1 ? ' — for an annotative style, the annotation scale' : ''}.</p>
    <Check label="Annotative (sizes follow the annotation scale instead of DIMSCALE)" checked={doc.sysvars.DIMANNO === 1} onChange={(v) => doc.setSysVar('DIMANNO', v ? 1 : 0)} />
    {DIM_VARS.map((v) => (
      <Row key={v.name} label={`${v.label} (${v.name})`}>
        {v.kind === 'number'
          ? <input aria-label={v.label} type="number" min={0} step="any" className={`${input} w-32`} value={(doc.sysvars[v.name] as number | undefined) ?? 1}
              onChange={(e) => { const n = Number(e.target.value); if (n > 0) doc.setSysVar(v.name, n); }} />
          : <LengthField doc={doc} name={v.name} label={v.label} />}
      </Row>
    ))}
    <div className="flex gap-2 mt-2">
      <button className={btn} onClick={() => doc.batch(() => { doc.setSysVar('DIMTSZ', 0); })}>Use arrows</button>
      <button className={btn} onClick={() => doc.batch(() => { doc.setSysVar('DIMTSZ', (doc.sysvars.DIMASZ as number) / 2 || 1); })}>Use architectural ticks</button>
    </div>
  </div>
);

const UcsPage = ({ doc }: { doc: CadDocument }) => {
  const o = (doc.sysvars.UCSORG as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
  const a = (doc.sysvars.UCSANG as number | undefined) ?? 0;
  const world = Math.abs(o.x) < 1e-12 && Math.abs(o.y) < 1e-12 && Math.abs(a) < 1e-12;
  const fmt = (n: number) => formatLength(n, (doc.sysvars.LUNITS as number) ?? 2, (doc.sysvars.LUPREC as number) ?? 4);
  const set = (org: { x: number; y: number }, ang: number) => doc.batch(() => { doc.setSysVar('UCSORG', org); doc.setSysVar('UCSANG', ang); });
  return (
    <div>
      <div className="border border-chrome-500">
        <div className={`flex items-center px-2 h-7 ${world ? 'bg-accent-soft' : ''}`}>World {world && <span className="ml-auto text-ink-dim">current</span>}</div>
        {!world && <div className="flex items-center px-2 h-7 bg-accent-soft">Unnamed <span className="ml-auto text-ink-dim">current</span></div>}
      </div>
      <p className="mt-2">Origin: {fmt(o.x)}, {fmt(o.y)} · X axis: {Math.round(rad2deg(a) * 100) / 100}°</p>
      <div className="flex gap-2 mt-3">
        <button className={btn} disabled={world} onClick={() => set({ x: 0, y: 0 }, 0)}>Set World Current</button>
        <button className={btn} onClick={() => { close(); useUi.getState().engine.run('UCS'); }}>Define new UCS…</button>
      </div>
    </div>
  );
};

const OptionsPage = ({ doc }: { doc: CadDocument }) => {
  const num = (k: string) => (doc.sysvars[k] as number | undefined) ?? PREF_DEFAULTS[k]!;
  const slider = (k: string, label: string, min: number, max: number) => (
    <Row label={label}>
      <span className="flex items-center gap-2">
        <input aria-label={label} type="range" min={min} max={max} value={num(k)} onChange={(e) => doc.setSysVar(k, Number(e.target.value), { record: false })} className="accent-brand" />
        <span className="w-8 text-right">{num(k)}</span>
      </span>
    </Row>
  );
  const unused = unusedLayers({ doc });
  return (
    <div>
      <div className="text-ink-dim mb-1">Display</div>
      {slider('CURSORSIZE', 'Crosshair size (%)', 1, 100)}
      <div className="text-ink-dim mt-3 mb-1">Selection and drafting</div>
      {slider('PICKBOX', 'Pickbox size (px)', 0, 20)}
      {slider('APERTURE', 'AutoSnap aperture (px)', 1, 30)}
      <div className="text-ink-dim mt-3 mb-1">Drawing</div>
      <p className="text-[12px]">{doc.entities.size} objects, {doc.layers.size} layers{unused.length ? `, ${unused.length} unused (PURGE removes them)` : ''}.</p>
      <p className="text-ink-dim mt-3 text-[12px]">These settings are saved for you in this browser and apply to every drawing.</p>
    </div>
  );
};

export const SettingsDialog = () => {
  const panel = useUi((s) => s.settingsPanel);
  const doc = useUi((s) => s.doc);
  useUi((s) => s.docVersion); // re-render on sysvar changes
  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [panel]);
  if (!panel) return null;
  const page = PAGES.find((p) => p.id === panel) ?? (panel.startsWith('drafting') ? PAGES[2]! : PAGES[0]!);
  const go = (id: string) => useUi.getState().set('settingsPanel', id);
  const body: Record<string, ReactNode> = {
    'drafting:snap': <SnapPage doc={doc} />, 'drafting:polar': <PolarPage doc={doc} />, 'drafting:osnap': <OsnapPage doc={doc} />,
    linetype: <LinetypePage doc={doc} />, lineweight: <LineweightPage doc={doc} />, textstyle: <TextStylePage doc={doc} />,
    dimstyle: <DimStylePage doc={doc} />, ucs: <UcsPage doc={doc} />, options: <OptionsPage doc={doc} />,
  };
  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-start justify-center pt-[8vh]" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-label={page.label} className="w-[680px] max-w-[94vw] bg-chrome-700 border border-chrome-500 shadow-2xl text-[13px] text-ink">
        <div className="flex items-center h-8 px-3 bg-chrome-800 border-b border-chrome-500">
          <span className="flex-1 font-semibold">{page.id.startsWith('drafting') ? 'Drafting Settings' : page.label}</span>
          <button aria-label="Close" onClick={close} className="w-6 h-6 rounded-sm hover:bg-chrome-600">✕</button>
        </div>
        <div className="flex min-h-[360px]">
          <nav className="w-[160px] border-r border-chrome-500 py-1 bg-chrome-800/50">
            {PAGES.map((p) => (
              <button key={p.id} onClick={() => go(p.id)} className={`block w-full text-left px-3 h-7 ${p.id === page.id ? 'bg-accent-soft text-ink' : 'text-ink-dim hover:bg-chrome-600'}`}>{p.label}</button>
            ))}
          </nav>
          <div className="flex-1 p-4">{body[page.id]}</div>
        </div>
        <div className="flex justify-end gap-2 px-3 py-2 border-t border-chrome-500">
          <button className={btn} onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
};
