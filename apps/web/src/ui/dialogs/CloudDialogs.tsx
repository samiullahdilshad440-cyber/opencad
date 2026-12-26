import { CLOUD_ENABLED } from '../../cloud/config';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { PaperSize } from '@opencad/cad-io';
import { getLayout, PLOT_STYLES } from '@opencad/cad-core';
import {
  deleteProject, doSignIn, doSignOut, doSignUp, finishRecovery, listMembers, postponeRecovery, listProjects, listRevisions, openProject, openRecovered, reloadLatest, renameProject,
  restoreRevision, saveAsCloudProject, shareWith, startServerExport, unshare, uploadForImport, useCloud,
  type CloudProject, type JobStatus, type Member, type Revision,
} from '../../cloud/cloud';
import { exportLocal, importDxfLocal, pickFile } from '../../cloud/localFiles';
import { useLive } from '../../cloud/live';
import { discardRecovery, listRecovery, type RecoveryRecord } from '../../cloud/recovery';
import { confirmDiscard } from '../../state/actions';
import { useUi } from '../../state/store';

const close = () => useCloud.getState().set('dialog', null);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const btn = 'px-3 h-7 rounded-sm text-[12px] border border-chrome-500 bg-chrome-600 hover:bg-chrome-500 disabled:opacity-40';
const primary = 'px-3 h-7 rounded-sm text-[12px] bg-brand text-white hover:brightness-110 disabled:opacity-40';
const input = 'w-full h-7 px-2 bg-chrome-900 border border-chrome-500 rounded-sm text-[13px] focus:outline-none focus:border-brand';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const size = (n: number | null | undefined) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const Modal = ({ title, children, width = 440 }: { title: string; children: ReactNode; width?: number }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-start justify-center pt-[10vh]" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} style={{ width }} className="max-w-[94vw] bg-chrome-700 border border-chrome-500 shadow-2xl text-[13px] text-ink">
        <div className="flex items-center h-8 px-3 bg-chrome-800 border-b border-chrome-500">
          <span className="flex-1 font-semibold">{title}</span>
          <button aria-label="Close" onClick={close} className="w-6 h-6 rounded-sm hover:bg-chrome-600">✕</button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
};

const ErrorLine = ({ error }: { error: string | null }) => (error ? <p role="alert" className="text-[12px] text-red-300 mt-2">{error}</p> : null);

// ── Sign in ──

const SignInDialog = () => {
  const providers = useCloud((s) => s.providers);
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!providers) return <Modal title="Sign in"><p>The OpenCAD server is not reachable. You can keep drawing and saving files locally.</p></Modal>;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (mode === 'in') await doSignIn(email, password); else await doSignUp(email, password, name || email.split('@')[0]!);
      close();
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  return (
    <Modal title={mode === 'in' ? 'Sign in to OpenCAD' : 'Create a free account'} width={380}>
      <form onSubmit={submit} className="flex flex-col gap-2">
        {mode === 'up' && <label className="flex flex-col gap-1">Name<input className={input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={100} /></label>}
        <label className="flex flex-col gap-1">E-mail<input className={input} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus /></label>
        <label className="flex flex-col gap-1">Password
          <input className={input} type="password" required minLength={mode === 'up' ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} />
        </label>
        {mode === 'up' && <p className="text-[11px] text-ink-dim">At least 10 characters.</p>}
        <ErrorLine error={error} />
        <button className={`${primary} mt-1 h-8`} disabled={busy}>{busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create account'}</button>
      </form>
      {providers.google && (
        <>
          <div className="flex items-center gap-2 my-3 text-ink-dim text-[11px]"><span className="flex-1 h-px bg-chrome-500" />or<span className="flex-1 h-px bg-chrome-500" /></div>
          <a href="/v1/auth/google" className={`${btn} h-8 w-full flex items-center justify-center`}>Continue with Google</a>
        </>
      )}
      <p className="mt-3 text-[12px] text-ink-dim">
        {mode === 'in' ? 'New here? ' : 'Already have an account? '}
        <button className="text-brand hover:underline" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setError(null); }}>{mode === 'in' ? 'Create an account' : 'Sign in'}</button>
      </p>
    </Modal>
  );
};

// ── Projects ──

const ProjectsDialog = () => {
  const current = useCloud((s) => s.project);
  const [items, setItems] = useState<CloudProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(() => useUi.getState().fileName.replace(/\.(ocad|dxf)$/i, ''));
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobStatus | null>(null);
  const reload = () => listProjects().then(setItems, (e) => setError(errText(e)));
  useEffect(() => { void reload(); }, []);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(false); } };
  return (
    <Modal title="Cloud drawings" width={560}>
      <form className="flex gap-2 mb-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { await saveAsCloudProject(name); close(); }); }}>
        <input className={input} aria-label="Drawing name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required />
        <button className={`${primary} whitespace-nowrap`} disabled={busy}>Save current drawing to cloud</button>
      </form>
      <div className="max-h-[50vh] overflow-auto border border-chrome-500 bg-chrome-800">
        {!items && !error && <p className="p-3 text-ink-dim">Loading…</p>}
        {items?.length === 0 && <p className="p-3 text-ink-dim">No cloud drawings yet.</p>}
        {items?.map((p) => (
          <div key={p.id} className={`flex items-center gap-2 px-3 py-2 border-b border-chrome-600 ${current?.id === p.id ? 'bg-chrome-600' : 'hover:bg-chrome-700'}`}>
            <div className="flex-1 min-w-0">
              <div className="truncate font-medium">{p.name}</div>
              <div className="text-[11px] text-ink-dim">{p.role} · version {p.headRevision} · {when(p.updatedAt)}</div>
            </div>
            <button className={btn} disabled={busy} onClick={() => confirmDiscard() && void run(async () => { await openProject(p); close(); })}>Open</button>
            {p.role === 'owner' && (
              <button className={btn} disabled={busy} aria-label={`Delete ${p.name}`}
                onClick={() => window.confirm(`Delete "${p.name}" and all its versions? This cannot be undone.`) && void run(async () => { await deleteProject(p.id); await reload(); })}>Delete</button>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 mt-3">
        <button className={btn} disabled={busy} onClick={() => void run(async () => {
          const f = await pickFile('.dxf,.dwg,.gz');
          if (!f || !confirmDiscard()) return;
          await uploadForImport(f, setJob);
          close();
        })}>Import DXF to cloud…</button>
        {job && <span className="text-[12px] text-ink-dim">Import: {job.state} {job.state === 'active' ? `${job.progress}%` : ''}{job.error ? ` — ${job.error}` : ''}</span>}
      </div>
      <ErrorLine error={error} />
    </Modal>
  );
};

// ── Versions ──

const VersionsDialog = () => {
  const project = useCloud((s) => s.project);
  const saveState = useCloud((s) => s.saveState);
  const [items, setItems] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (project) listRevisions(project.id).then(setItems, (e) => setError(errText(e))); }, [project?.id, project?.headRevision]);
  if (!project) return <Modal title="Versions"><p>Open or save a cloud drawing to see its versions.</p></Modal>;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); close(); } catch (e) { setError(errText(e)); } finally { setBusy(false); } };
  return (
    <Modal title={`Versions — ${project.name}`} width={520}>
      {saveState === 'conflict' && (
        <div className="mb-3 p-2 border border-amber-500/60 bg-amber-500/10 text-[12px]">
          This drawing was saved from somewhere else. <button className="text-brand hover:underline" disabled={busy} onClick={() => confirmDiscard() && void run(reloadLatest)}>Load the latest version</button> (your unsaved edits are discarded).
        </div>
      )}
      <div className="max-h-[50vh] overflow-auto border border-chrome-500 bg-chrome-800">
        {!items && !error && <p className="p-3 text-ink-dim">Loading…</p>}
        {items?.map((r) => (
          <div key={r.seq} className="flex items-center gap-2 px-3 py-2 border-b border-chrome-600">
            <div className="flex-1 min-w-0">
              <div className="truncate">
                Version {r.seq}{r.label ? ` — ${r.label}` : ''}
                {r.seq === items[0]?.seq && <span className="ml-2 text-[11px] text-brand">latest</span>}
                {r.seq === project.headRevision && <span className="ml-2 text-[11px] text-ink-dim">open here</span>}
              </div>
              <div className="text-[11px] text-ink-dim">{when(r.createdAt)} · {r.author ?? 'unknown'} · {r.entities ?? 0} objects · {size(r.bytes)}</div>
            </div>
            {r.seq === items[0]?.seq
              ? r.seq !== project.headRevision && <button className={btn} disabled={busy} onClick={() => confirmDiscard() && void run(reloadLatest)}>Open</button>
              : project.role !== 'viewer' && <button className={btn} disabled={busy} onClick={() => confirmDiscard() && void run(() => restoreRevision(r.seq))}>Restore</button>}
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-ink-dim">Restoring saves the old version as a new one, so nothing is ever lost.</p>
      <ErrorLine error={error} />
    </Modal>
  );
};

// ── Share ──

const ShareDialog = () => {
  const project = useCloud((s) => s.project);
  const me = useCloud((s) => s.user);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'editor' | 'viewer'>('viewer');
  const [error, setError] = useState<string | null>(null);
  const reload = () => project && listMembers(project.id).then(setMembers, (e) => setError(errText(e)));
  useEffect(() => { void reload(); }, [project?.id]);
  if (!project) return <Modal title="Share"><p>Save the drawing to the cloud before sharing it.</p></Modal>;
  const owner = project.role === 'owner';
  return (
    <Modal title={`Share — ${project.name}`} width={480}>
      {owner && (
        <form className="flex gap-2 mb-3" onSubmit={async (e) => { e.preventDefault(); setError(null); try { await shareWith(project.id, email, role); setEmail(''); await reload(); } catch (err) { setError(errText(err)); } }}>
          <input className={input} type="email" required placeholder="name@example.com" aria-label="E-mail to share with" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select aria-label="Role" className="bg-chrome-900 border border-chrome-500 rounded-sm px-1" value={role} onChange={(e) => setRole(e.target.value as 'editor' | 'viewer')}>
            <option value="viewer">Can view</option><option value="editor">Can edit</option>
          </select>
          <button className={primary}>Share</button>
        </form>
      )}
      <div className="border border-chrome-500 bg-chrome-800">
        {members?.map((m) => (
          <div key={m.userId} className="flex items-center gap-2 px-3 py-2 border-b border-chrome-600">
            <div className="flex-1 min-w-0"><div className="truncate">{m.displayName}{m.userId === me?.id ? ' (you)' : ''}</div><div className="text-[11px] text-ink-dim truncate">{m.email}</div></div>
            <span className="text-[12px] text-ink-dim">{m.role}</span>
            {m.role !== 'owner' && (owner || m.userId === me?.id) && (
              <button className={btn} onClick={async () => { try { await unshare(project.id, m.userId); await reload(); } catch (e) { setError(errText(e)); } }}>{m.userId === me?.id ? 'Leave' : 'Remove'}</button>
            )}
          </div>
        ))}
      </div>
      <ErrorLine error={error} />
    </Modal>
  );
};

// ── Export ──

const ExportDialog = () => {
  const project = useCloud((s) => s.project);
  const [format, setFormat] = useState<'dxf' | 'svg' | 'pdf'>('pdf');
  const [paper, setPaper] = useState<PaperSize>('A3');
  const [where, setWhere] = useState<'browser' | 'server'>('browser');
  const [job, setJob] = useState<JobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // On a layout tab, SVG/PDF plot that sheet 1:1 by default (like PLOT "Layout").
  const tab = useUi((s) => s.layout);
  const layoutDef = tab !== 'Model' ? getLayout(useUi.getState().doc, tab) : undefined;
  const sheet = layoutDef?.paper;
  const [plotStyle, setPlotStyle] = useState<string>(layoutDef?.plotStyle ?? 'monochrome.ctb');
  const [what, setWhat] = useState<'layout' | 'extents'>(sheet ? 'layout' : 'extents');
  const plotLayout = format !== 'dxf' && sheet && what === 'layout';
  const go = async () => {
    setError(null);
    if (where === 'browser' || plotLayout) { exportLocal(format, { paper, plotStyle, ...(plotLayout && { layout: tab }) }); close(); return; }
    try { await startServerExport(format, paper, setJob); } catch (e) { setError(errText(e)); }
  };
  return (
    <Modal title="Export drawing" width={420}>
      <fieldset className="flex gap-3 mb-3">
        <legend className="text-ink-dim text-[12px] mb-1">Format</legend>
        {(['dxf', 'svg', 'pdf'] as const).map((f) => (
          <label key={f} className="flex items-center gap-1"><input type="radio" name="fmt" checked={format === f} onChange={() => setFormat(f)} />{f.toUpperCase()}</label>
        ))}
      </fieldset>
      {format !== 'dxf' && sheet && (
        <fieldset className="flex flex-col gap-1 mb-3">
          <legend className="text-ink-dim text-[12px] mb-1">What to plot</legend>
          <label className="flex items-center gap-2"><input type="radio" name="what" checked={what === 'layout'} onChange={() => setWhat('layout')} />Layout “{tab}” — {sheet.name} {sheet.w > sheet.h ? 'landscape' : 'portrait'}, 1:1</label>
          <label className="flex items-center gap-2"><input type="radio" name="what" checked={what === 'extents'} onChange={() => setWhat('extents')} />Model extents, fit to paper</label>
        </fieldset>
      )}
      {format === 'pdf' && !plotLayout && (
        <label className="flex items-center gap-2 mb-3">Paper
          <select className="bg-chrome-900 border border-chrome-500 rounded-sm px-1 h-6" value={paper} onChange={(e) => setPaper(e.target.value as PaperSize)}>
            {['A4', 'A3', 'A2', 'A1', 'A0', 'LETTER', 'TABLOID'].map((p) => <option key={p}>{p}</option>)}
          </select>
          <span className="text-[11px] text-ink-dim">landscape · fit to paper</span>
        </label>
      )}
      {format !== 'dxf' && (
        <label className="flex items-center gap-2 mb-3">Plot style table
          <select className="bg-chrome-900 border border-chrome-500 rounded-sm px-1 h-6" value={plotStyle} onChange={(e) => setPlotStyle(e.target.value)}>
            {PLOT_STYLES.map((p) => <option key={p}>{p}</option>)}
          </select>
        </label>
      )}
      <fieldset className="flex flex-col gap-1 mb-3">
        <legend className="text-ink-dim text-[12px] mb-1">Where</legend>
        <label className="flex items-center gap-2"><input type="radio" name="where" checked={where === 'browser'} onChange={() => setWhere('browser')} />In this browser (instant, works offline)</label>
        <label className={`flex items-center gap-2 ${project ? '' : 'opacity-40'}`}>
          <input type="radio" name="where" disabled={!project} checked={where === 'server'} onChange={() => setWhere('server')} />On the server (export queue{project ? '' : ' — save to cloud first'})
        </label>
      </fieldset>
      {job && (
        <div className="mb-3 text-[12px]">
          <div className="h-1.5 bg-chrome-900 rounded overflow-hidden mb-1"><div className="h-full bg-brand transition-all" style={{ width: `${job.state === 'completed' ? 100 : job.progress}%` }} /></div>
          {job.state === 'completed' && job.resultUrl
            ? <a className="text-brand hover:underline" href={job.resultUrl} download={job.filename}>Download {job.filename}</a>
            : job.state === 'failed' ? <span className="text-red-300">Failed: {job.error}</span> : <span className="text-ink-dim">{job.state}…</span>}
          {job.warnings?.map((w) => <div key={w} className="text-ink-dim">{w}</div>)}
        </div>
      )}
      <ErrorLine error={error} />
      <div className="flex justify-end gap-2">
        <button className={btn} onClick={close}>Close</button>
        <button className={primary} onClick={() => void go()} disabled={!!job && job.state !== 'completed' && job.state !== 'failed'}>Export</button>
      </div>
    </Modal>
  );
};

/** Shown at start-up when unsaved or unsynced work was found (IndexedDB). */
const RecoveryDialog = () => {
  const [items, setItems] = useState<RecoveryRecord[] | null>(null);
  const [busy, setBusy] = useState(false);
  const user = useCloud((s) => s.user);
  useEffect(() => { void listRecovery().then(setItems); }, []);
  const refresh = async () => { const r = await listRecovery(); setItems(r); if (!r.length) finishRecovery(); };
  const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : new Date(t).toLocaleString(); };
  return (
    <Modal title="Drawing Recovery" width={520}>
      <p className="text-[12px] text-ink-dim mb-3">These drawings have work that was not saved or not yet synced when the app last closed.</p>
      <ul className="max-h-[300px] overflow-auto mb-3 divide-y divide-chrome-600" data-testid="recovery-list">
        {(items ?? []).map((r) => {
          const unsent = r.collab ? r.collab.pending.length + r.collab.inflight.reduce((k, b) => k + b.ops.length, 0) : 0;
          const resumable = r.kind === 'cloud' && user?.id === r.userId;
          return (
            <li key={r.key} className="py-2 flex items-center gap-3 text-[12px]">
              <div className="flex-1 min-w-0">
                <div className="truncate font-medium">{r.name}</div>
                <div className="text-ink-dim">
                  {r.kind === 'cloud' ? `Cloud drawing · ${unsent} change${unsent === 1 ? '' : 's'} not synced` : 'Local drawing · unsaved'} · {r.entityCount} objects · {ago(r.savedAt)}
                </div>
              </div>
              <button className={primary} disabled={busy} onClick={async () => { setBusy(true); try { await openRecovered(r); finishRecovery(); } finally { setBusy(false); } }}>
                {r.kind === 'local' ? 'Open' : resumable ? 'Restore & sync' : 'Open as copy'}
              </button>
              <button className={btn} disabled={busy} onClick={async () => { if (window.confirm(`Discard the recovered work in "${r.name}"? This cannot be undone.`)) { await discardRecovery(r.key); await refresh(); } }}>Discard</button>
            </li>
          );
        })}
      </ul>
      <div className="flex justify-end"><button className={btn} onClick={() => void postponeRecovery()} title="Keep these for now and don't ask on every start. Type DRAWINGRECOVERY to come back to them.">Decide later</button></div>
    </Modal>
  );
};

export const CloudDialogs = () => {
  const dialog = useCloud((s) => s.dialog);
  switch (dialog) {
    case 'recovery': return <RecoveryDialog />;
    case 'signin': return <SignInDialog />;
    case 'projects': return <ProjectsDialog />;
    case 'versions': return <VersionsDialog />;
    case 'share': return <ShareDialog />;
    case 'export': return <ExportDialog />;
    default: return null;
  }
};

/** Title-bar account button + save status. */
export const AccountArea = () => (CLOUD_ENABLED ? <Account /> : null);

const Account = () => {
  const user = useCloud((s) => s.user);
  const ready = useCloud((s) => s.ready);
  const project = useCloud((s) => s.project);
  const saveState = useCloud((s) => s.saveState);
  const saveError = useCloud((s) => s.saveError);
  const set = useCloud((s) => s.set);
  const [menu, setMenu] = useState(false);
  const live = useLive();
  const restStatus = project && ({
    idle: '', pending: 'Unsaved changes…', saving: 'Saving…', saved: `Saved · v${project.headRevision}`, conflict: 'Save conflict', error: 'Offline — will retry', readonly: 'View only',
  } as const)[saveState];
  const others = live.peers.filter((p) => p.sessionId !== live.sessionId);
  const status = project && live.active
    ? !live.online
      ? live.unsent ? `Offline — ${live.unsent} change${live.unsent === 1 ? '' : 's'} waiting` : 'Offline — reconnecting…'
      : live.unsent ? 'Syncing…' : live.role === 'viewer' ? 'View only · live' : 'Saved · live'
    : restStatus;
  const warn = live.active ? !live.online : saveState === 'conflict' || saveState === 'error';
  if (!ready) return <div className="w-[200px]" />;
  return (
    <div className="flex items-center gap-2 pr-2 text-[11px]">
      {project && live.active && others.length > 0 && (
        <div className="flex -space-x-1" aria-label={`${others.length} other ${others.length === 1 ? 'person' : 'people'} in this drawing`}>
          {others.slice(0, 5).map((p) => (
            <span key={p.sessionId} title={`${p.displayName} (${p.role})`} style={{ background: p.color }}
              className="w-[20px] h-[20px] rounded-full border border-chrome-800 text-white text-[10px] font-semibold grid place-items-center">{p.displayName.slice(0, 1).toUpperCase()}</span>
          ))}
          {others.length > 5 && <span className="w-[20px] h-[20px] rounded-full bg-chrome-500 text-[10px] grid place-items-center">+{others.length - 5}</span>}
        </div>
      )}
      {status && (
        <button title={(live.active ? undefined : saveError) ?? 'Versions'} onClick={() => set('dialog', 'versions')} data-testid="save-status"
          className={`px-1.5 rounded-sm hover:bg-chrome-600 ${warn ? 'text-amber-300' : 'text-ink-dim'}`}>{status}</button>
      )}
      {!user ? (
        <button onClick={() => set('dialog', 'signin')} className="px-2 h-[22px] rounded-sm bg-brand text-white hover:brightness-110">Sign in</button>
      ) : (
        <div className="relative">
          <button aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} title={user.email}
            className="w-[22px] h-[22px] rounded-full bg-brand text-white font-semibold">{user.displayName.slice(0, 1).toUpperCase()}</button>
          {menu && (
            <div role="menu" onPointerLeave={() => setMenu(false)} className="absolute right-0 top-full mt-1 z-50 w-[220px] bg-chrome-700 border border-chrome-500 shadow-2xl py-1 text-[12px]">
              <div className="px-3 py-1.5 text-ink-dim truncate">{user.email}</div>
              {([['projects', 'Cloud drawings…'], ['versions', 'Versions…'], ['share', 'Share…']] as const).map(([d, label]) => (
                <button key={d} role="menuitem" className="block w-full text-left px-3 py-1.5 hover:bg-chrome-600" onClick={() => { setMenu(false); set('dialog', d); }}>{label}</button>
              ))}
              {project?.role !== 'viewer' && project && (
                <button role="menuitem" className="block w-full text-left px-3 py-1.5 hover:bg-chrome-600"
                  onClick={() => { setMenu(false); const n = window.prompt('Rename drawing', project.name); if (n) void renameProject(n); }}>Rename…</button>
              )}
              <div className="border-t border-chrome-500 my-1" />
              <button role="menuitem" className="block w-full text-left px-3 py-1.5 hover:bg-chrome-600" onClick={() => { setMenu(false); void doSignOut(); }}>Sign out</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export { importDxfLocal };
