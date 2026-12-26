import { CLOUD_ENABLED, LIVE_ENABLED } from './config';
import { diffToSnapshot, SHARED_SYSVARS, type CadDocument, type CollabState, type DocumentSnapshot } from '@opencad/cad-core';
import { create } from 'zustand';
import { useUi } from '../state/store';
import { api, ApiError, onAuthChange, refreshSession, signIn, signOut, signUp, streamJob, type PublicUser } from './api';
import { isLive, liveSession, startLive, stopLive, useLive } from './live';
import { discardRecovery, listRecovery, pauseRecoveryWriter, setRecoveryBinding, startRecoveryWriter, type RecoveryRecord } from './recovery';

export type Role = 'owner' | 'editor' | 'viewer';
export interface CloudProject { id: string; name: string; units: string; role: Role; headRevision: number; updatedAt: string; ownerId: string }
export interface Revision { seq: number; label: string | null; author: string | null; bytes: number | null; entities: number | null; createdAt: string }
export interface JobStatus {
  id: string; kind: 'export' | 'import'; state: 'queued' | 'active' | 'completed' | 'failed'; progress: number;
  error?: string; warnings?: string[]; resultUrl?: string; filename?: string; projectId?: string; stats?: Record<string, number>;
}
export type Dialog = null | 'signin' | 'projects' | 'versions' | 'export' | 'share' | 'recovery';
export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'conflict' | 'error' | 'readonly';

interface CloudState {
  user: PublicUser | null;
  ready: boolean;
  providers: { password: boolean; google: boolean } | null;
  dialog: Dialog;
  project: CloudProject | null;
  saveState: SaveState;
  saveError: string | null;
  lastSavedAt: number | null;
  set<K extends keyof CloudState>(k: K, v: CloudState[K]): void;
}

export const useCloud = create<CloudState>((set) => ({
  user: null, ready: false, providers: null, dialog: null, project: null,
  saveState: 'idle', saveError: null, lastSavedAt: null,
  set(k, v) { set({ [k]: v } as Partial<CloudState>); },
}));

const print = (s: string) => useUi.getState().engine.print(s);
const etag = (p: { id: string; headRevision: number }) => `"${p.id}.${p.headRevision}"`;

/** The CadDocument instance that belongs to the open cloud project (anything else = local drawing). */
let boundDoc: CadDocument | null = null;
setRecoveryBinding(() => ({ project: useCloud.getState().project, userId: useCloud.getState().user?.id ?? null, boundDoc }));

// ── session ──

let started = false;
export const initCloud = async () => {
  if (started) return; // React StrictMode runs effects twice in development
  started = true;
  onAuthChange((user) => {
    const was = useCloud.getState().user;
    useCloud.setState({ user });
    if (!user && was) detach();
  });
  // Google sign-in lands here with #auth=google; errors with #auth-error=…
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has('auth') || hash.has('auth-error')) history.replaceState(null, '', location.pathname + location.search);
  // A drawing-only site (VITE_CLOUD=off) has no server to ask.
  const [, providers] = CLOUD_ENABLED ? await Promise.all([
    refreshSession(),
    api<{ password: boolean; google: boolean }>('/v1/auth/providers').then((r) => r.data).catch(() => null),
  ]) : [null, null];
  useCloud.setState({ ready: true, providers });
  // Unsaved or unsynced work from last time comes first.
  const recoverable = await listRecovery();
  // "Decide later" postpones the drawings it was shown: they come back only once something newer needs recovering.
  const later = recoveryLater();
  if (recoverable.length && recoverable.every((r) => (later[r.key] ?? -1) >= r.savedAt)) {
    useUi.getState().engine.print(`${recoverable.length} recovered drawing${recoverable.length === 1 ? ' is' : 's are'} waiting. Type DRAWINGRECOVERY to open or discard ${recoverable.length === 1 ? 'it' : 'them'}.`);
  } else if (recoverable.length) {
    pauseRecoveryWriter(true);
    startRecoveryWriter();
    useCloud.setState({ dialog: 'recovery' });
    return;
  }
  startRecoveryWriter();
  // Reopen the cloud drawing that was open before the reload (only over an untouched new drawing).
  const last = (() => { try { return localStorage.getItem(LAST); } catch { return null; } })();
  const ui = useUi.getState();
  if (useCloud.getState().user && last && !ui.dirty && ui.doc.entities.size === 0) {
    try {
      const { data } = await api<CloudProject>(`/v1/projects/${last}`);
      await openProject(data);
    } catch { try { localStorage.removeItem(LAST); } catch { /* ignore */ } }
  }
  const err = hash.get('auth-error');
  if (err) print(`Google sign-in failed (${err}).`);
  else if (hash.get('auth') && useCloud.getState().user) print(`Signed in as ${useCloud.getState().user!.email}.`);
};

export const doSignIn = async (email: string, password: string) => { const u = await signIn(email, password); print(`Signed in as ${u.email}.`); };
export const doSignUp = async (email: string, password: string, name: string) => { const u = await signUp(email, password, name); print(`Account created. Signed in as ${u.email}.`); };
export const doSignOut = async () => { await signOut(); print('Signed out. Your drawing stays open locally.'); };

// ── projects ──

export const listProjects = async () => (await api<{ items: CloudProject[] }>('/v1/projects')).data.items;

const LAST = 'opencad.lastProject';
/**
 * Bind the open drawing to a cloud project. With `live`, edits sync through a
 * live session (and other people's edits arrive) instead of REST autosave.
 */
const attach = (project: CloudProject, live?: { seq: number; restore?: CollabState }) => {
  boundDoc = useUi.getState().doc;
  try { localStorage.setItem(LAST, project.id); } catch { /* storage disabled */ }
  useCloud.setState({ project, saveState: project.role === 'viewer' ? 'readonly' : 'saved', saveError: null });
  useUi.getState().markSaved(project.name);
  if (live) startLive(project.id, boundDoc, live.seq, live.restore);
};
export const detach = (forget = true) => {
  if (forget && boundDoc) { try { localStorage.removeItem(LAST); } catch { /* storage disabled */ } }
  boundDoc = null;
  clearTimeout(timer);
  stopLive();
  useCloud.setState({ project: null, saveState: 'idle', saveError: null });
};

// A live session that ends for good (access removed, drawing deleted) leaves the drawing open locally.
useLive.subscribe((s, prev) => {
  if (prev.active && !s.active && s.stopped && useCloud.getState().project) detach(false);
  // Live drawings are "saved" once the server has confirmed every change.
  const p = useCloud.getState().project;
  if (s.active && s.online && s.unsent === 0 && p && useUi.getState().dirty && useUi.getState().doc === boundDoc) useUi.getState().markSaved(p.name);
});

/** The head snapshot plus the live-op sequence it includes. */
const fetchHead = async (id: string, headRevision: number): Promise<{ snap: DocumentSnapshot | null; seq: number }> => {
  if (headRevision === 0) return { snap: null, seq: 0 };
  const { data, res } = await api<DocumentSnapshot>(`/v1/projects/${id}/snapshot`);
  return { snap: data, seq: Number(res.headers.get('x-live-seq') ?? 0) || 0 };
};

export const openProject = async (p: CloudProject) => {
  const fresh = (await api<CloudProject>(`/v1/projects/${p.id}`)).data;
  const { snap, seq } = await fetchHead(p.id, fresh.headRevision);
  if (!snap) useUi.getState().newDrawing();
  else useUi.getState().loadSnapshot(snap, fresh.name);
  attach(fresh, { seq });
};

/** Re-open a cloud drawing from offline recovery: its unsent changes go out when the live session connects. */
export const resumeProject = (project: CloudProject, snapshot: DocumentSnapshot, collab: CollabState) => {
  useUi.getState().loadSnapshot(snapshot, project.name);
  attach(project, { seq: collab.seq, restore: collab });
  if (collab.pending.length + collab.inflight.length) useUi.getState().set('dirty', true);
};

/** Open a drawing from the recovery store. Cloud work resumes syncing when it belongs to the signed-in user. */
export const openRecovered = async (rec: RecoveryRecord) => {
  const user = useCloud.getState().user;
  if (rec.kind === 'cloud' && rec.project && rec.collab && user && user.id === rec.userId) {
    resumeProject(rec.project, rec.snapshot, rec.collab);
    const n = rec.collab.pending.length + rec.collab.inflight.reduce((k, b) => k + b.ops.length, 0);
    print(`Recovered "${rec.name}" with ${n} change${n === 1 ? '' : 's'} not yet synced. They will be sent when the connection allows.`);
    return;
  }
  detach(false);
  const name = rec.kind === 'cloud' ? `${rec.name} (recovered)` : rec.name;
  useUi.getState().loadSnapshot(rec.snapshot, name);
  useUi.getState().set('dirty', true);
  await discardRecovery(rec.key);
  print(rec.kind === 'cloud'
    ? `Recovered "${rec.name}" as a local copy (sign in as its owner to sync it back).`
    : `Recovered "${rec.name}". Save it to keep it.`);
};

export const finishRecovery = () => useCloud.setState({ dialog: null });

const LATER = 'opencad.recovery.later';
const recoveryLater = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(LATER) ?? '{}') as Record<string, number>; } catch { return {}; } };
/** "Decide later": don't ask about these drawings again on the next start (DRAWINGRECOVERY still opens them). */
export const postponeRecovery = async () => {
  const map: Record<string, number> = {};
  for (const r of await listRecovery()) map[r.key] = r.savedAt;
  try { localStorage.setItem(LATER, JSON.stringify(map)); } catch { /* storage blocked: it asks again next time */ }
  finishRecovery();
};
/** DRAWINGRECOVERY: show the recovery list (or say there is nothing to recover). */
export const showRecovery = async () => {
  const items = await listRecovery();
  if (!items.length) { useUi.getState().engine.print('No drawings to recover.'); return; }
  pauseRecoveryWriter(true);
  useCloud.setState({ dialog: 'recovery' });
};
// However the recovery dialog closes, recording resumes.
useCloud.subscribe((s, prev) => { if (prev.dialog === 'recovery' && s.dialog !== 'recovery') pauseRecoveryWriter(false); });

/** Upload the current drawing as a new cloud project. */
export const saveAsCloudProject = async (name: string) => {
  const { data: p } = await api<CloudProject>('/v1/projects', { method: 'POST', body: { name, units: 'mm' } });
  attach(p);
  await saveNow();
  const cur = useCloud.getState().project;
  if (cur?.id === p.id && boundDoc) startLive(p.id, boundDoc, 0);
  print(LIVE_ENABLED
    ? `Saved to the cloud as "${p.name}". Changes now save automatically, and people you share it with can edit it with you live.`
    : `Saved to the cloud as "${p.name}". Changes now save automatically, and people you share it with can open and edit it.`);
};

export const renameProject = async (name: string) => {
  const p = useCloud.getState().project;
  if (!p) return;
  const { data } = await api<CloudProject>(`/v1/projects/${p.id}`, { method: 'PATCH', body: { name } });
  useCloud.setState({ project: { ...p, name: data.name } });
  useUi.getState().set('fileName', data.name);
};

export const deleteProject = async (id: string) => {
  await api(`/v1/projects/${id}`, { method: 'DELETE' });
  if (useCloud.getState().project?.id === id) detach();
};

// ── saving ──

let timer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<void> | null = null;
const AUTOSAVE_MS = 2500;

export const saveNow = async (label?: string): Promise<void> => {
  if (inflight) { await inflight; return saveNow(label); }
  const { project } = useCloud.getState();
  const ui = useUi.getState();
  if (!project || project.role === 'viewer' || ui.doc !== boundDoc) return;
  const live = liveSession();
  if (live && live.doc === ui.doc) {
    // Live: edits are already on the server once confirmed; a save just names a version.
    if (!(await live.settle())) { print('Not saved: you are offline. Your changes are kept and will sync when the connection is back.'); return; }
    const { data } = await api<{ headRevision: number }>(`/v1/projects/${project.id}/checkpoint`, { method: 'POST', body: { ...(label && { label }) } });
    const cur = useCloud.getState().project;
    if (cur?.id === project.id) useCloud.setState({ project: { ...cur, headRevision: data.headRevision }, saveState: 'saved', lastSavedAt: Date.now(), saveError: null });
    useUi.getState().markSaved(project.name);
    return;
  }
  const version = ui.docVersion;
  useCloud.setState({ saveState: 'saving' });
  inflight = (async () => {
    try {
      const { data, res } = await api<{ headRevision: number }>(`/v1/projects/${project.id}/snapshot`, {
        method: 'PUT', headers: { 'If-Match': etag(project) }, body: { snapshot: ui.doc.toJSON(), ...(label && { label }) },
      });
      const cur = useCloud.getState().project;
      if (cur?.id === project.id) useCloud.setState({ project: { ...cur, headRevision: data.headRevision }, saveState: 'saved', lastSavedAt: Date.now(), saveError: null });
      if (useUi.getState().docVersion === version) useUi.getState().markSaved(project.name);
      void res;
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        useCloud.setState({ saveState: 'conflict', saveError: 'Someone else saved this drawing. Reload it or save yours as a copy.' });
        print('Cloud save stopped: the drawing was changed elsewhere. Open Versions to reload it, or use Save to cloud as a copy.');
      } else if (e instanceof ApiError && e.status === 429) {
        const wait = Number(e.headers?.get('retry-after') ?? 5);
        useCloud.setState({ saveState: 'pending' });
        clearTimeout(timer);
        timer = setTimeout(() => void saveNow(), wait * 1000);
      } else {
        useCloud.setState({ saveState: 'error', saveError: e instanceof Error ? e.message : String(e) });
        clearTimeout(timer);
        timer = setTimeout(() => void saveNow(), 15_000); // offline / server error: retry
      }
    } finally { inflight = null; }
  })();
  await inflight;
  // Edits made while the request was in flight still need saving.
  if (useUi.getState().dirty && useCloud.getState().saveState === 'saved') schedule();
};

const schedule = () => {
  clearTimeout(timer);
  useCloud.setState({ saveState: 'pending' });
  timer = setTimeout(() => void saveNow(), AUTOSAVE_MS);
};

// Autosave: any document change on a cloud-bound drawing schedules a save; a different document detaches.
useUi.subscribe((s, prev) => {
  if (s.doc !== prev.doc && boundDoc && s.doc !== boundDoc) detach();
  const { project, saveState } = useCloud.getState();
  if (!project || project.role === 'viewer' || saveState === 'conflict' || isLive(s.doc)) return;
  if (s.dirty && s.docVersion !== prev.docVersion && s.doc === boundDoc) schedule();
});

// ── versions ──

export const listRevisions = async (id: string) => (await api<{ items: Revision[] }>(`/v1/projects/${id}/revisions?limit=100`)).data.items;

/** Load an older revision; it becomes the new head on the next save (history is never rewritten). */
export const restoreRevision = async (seq: number) => {
  const p = useCloud.getState().project;
  if (!p) return;
  const fresh = (await api<CloudProject>(`/v1/projects/${p.id}`)).data;
  const { data } = await api<DocumentSnapshot>(`/v1/projects/${p.id}/revisions/${seq}/snapshot`);
  const live = liveSession();
  if (live && live.doc === useUi.getState().doc && fresh.role !== 'viewer') {
    // Live: turn the drawing into that version with ordinary (shared, undoable) edits.
    const { doc, engine } = useUi.getState();
    if (engine.isActive) engine.cancel();
    const ops = diffToSnapshot(doc, data, { sysvars: [...SHARED_SYSVARS] });
    doc.undo.begin('RESTORE');
    try { doc.batch(() => { for (const op of ops) doc.exec(op); }); } finally { doc.undo.end(); }
    await saveNow(`Restored version ${seq}`);
    print(`Version ${seq} restored (${ops.length} changes) for everyone in this drawing. UNDO reverses it.`);
    return;
  }
  useUi.getState().loadSnapshot(data, fresh.name);
  attach(fresh);
  if (seq !== fresh.headRevision && fresh.role !== 'viewer') { await saveNow(`Restored version ${seq}`); print(`Version ${seq} restored as version ${useCloud.getState().project?.headRevision}.`); }
};

export const reloadLatest = async () => {
  const p = useCloud.getState().project;
  if (p) await openProject(p);
};

// ── sharing ──

export interface Member { userId: string; email: string; displayName: string; role: Role }
export const listMembers = async (id: string) => (await api<{ items: Member[] }>(`/v1/projects/${id}/members`)).data.items;
export const shareWith = async (id: string, email: string, role: 'editor' | 'viewer') => (await api<Member>(`/v1/projects/${id}/members`, { method: 'PUT', body: { email, role } })).data;
export const unshare = async (id: string, userId: string) => { await api(`/v1/projects/${id}/members/${userId}`, { method: 'DELETE' }); };

// ── server jobs ──

export const startServerExport = async (format: 'dxf' | 'svg' | 'pdf' | 'dwg', paper: string, onStatus: (s: JobStatus) => void) => {
  const p = useCloud.getState().project;
  if (!p) throw new Error('Save the drawing to the cloud first');
  if (isLive(useUi.getState().doc)) await liveSession()!.settle();
  else if (useUi.getState().dirty) await saveNow();
  const { data } = await api<JobStatus>('/v1/exports', { method: 'POST', body: { projectId: p.id, format, ...(format === 'pdf' && { paper }) } });
  onStatus(data);
  await followJob(data, onStatus);
};

const finished = (s: JobStatus) => s.state === 'completed' || s.state === 'failed';

/** SSE first; falls back to polling if the stream can't be opened. A job that already finished (serverless API) needs neither. */
export const followJob = async (first: JobStatus, onStatus: (s: JobStatus) => void) => {
  if (finished(first)) return first;
  const id = first.id;
  let last: JobStatus | undefined;
  try {
    await streamJob<JobStatus>(id, (s) => { last = s; onStatus(s); });
  } catch { /* fall through to polling */ }
  while (!last || (last.state !== 'completed' && last.state !== 'failed')) {
    await new Promise((r) => setTimeout(r, 800));
    last = (await api<JobStatus>(`/v1/jobs/${id}`)).data;
    onStatus(last);
  }
  return last;
};

export const uploadForImport = async (file: File, onStatus: (s: JobStatus) => void) => {
  const { data } = await api<JobStatus>(`/v1/imports?filename=${encodeURIComponent(file.name)}`, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
  onStatus(data);
  const done = await followJob(data, onStatus);
  if (done.state === 'completed' && done.projectId) {
    const p = (await api<CloudProject>(`/v1/projects/${done.projectId}`)).data;
    await openProject(p);
  }
  return done;
};
