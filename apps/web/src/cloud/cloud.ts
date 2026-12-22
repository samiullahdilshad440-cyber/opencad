import type { CadDocument, DocumentSnapshot } from '@opencad/cad-core';
import { create } from 'zustand';
import { useUi } from '../state/store';
import { api, ApiError, onAuthChange, refreshSession, signIn, signOut, signUp, streamJob, type PublicUser } from './api';

export type Role = 'owner' | 'editor' | 'viewer';
export interface CloudProject { id: string; name: string; units: string; role: Role; headRevision: number; updatedAt: string; ownerId: string }
export interface Revision { seq: number; label: string | null; author: string | null; bytes: number | null; entities: number | null; createdAt: string }
export interface JobStatus {
  id: string; kind: 'export' | 'import'; state: 'queued' | 'active' | 'completed' | 'failed'; progress: number;
  error?: string; warnings?: string[]; resultUrl?: string; filename?: string; projectId?: string; stats?: Record<string, number>;
}
export type Dialog = null | 'signin' | 'projects' | 'versions' | 'export' | 'share';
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
  const [, providers] = await Promise.all([
    refreshSession(),
    api<{ password: boolean; google: boolean }>('/v1/auth/providers').then((r) => r.data).catch(() => null),
  ]);
  useCloud.setState({ ready: true, providers });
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
const attach = (project: CloudProject) => {
  boundDoc = useUi.getState().doc;
  try { localStorage.setItem(LAST, project.id); } catch { /* storage disabled */ }
  useCloud.setState({ project, saveState: project.role === 'viewer' ? 'readonly' : 'saved', saveError: null });
  useUi.getState().markSaved(project.name);
};
export const detach = (forget = true) => {
  if (forget && boundDoc) { try { localStorage.removeItem(LAST); } catch { /* storage disabled */ } }
  boundDoc = null;
  clearTimeout(timer);
  useCloud.setState({ project: null, saveState: 'idle', saveError: null });
};

export const openProject = async (p: CloudProject) => {
  const fresh = (await api<CloudProject>(`/v1/projects/${p.id}`)).data;
  if (fresh.headRevision === 0) {
    useUi.getState().newDrawing();
  } else {
    const { data } = await api<DocumentSnapshot>(`/v1/projects/${p.id}/snapshot`);
    useUi.getState().loadSnapshot(data, fresh.name);
  }
  attach(fresh);
};

/** Upload the current drawing as a new cloud project. */
export const saveAsCloudProject = async (name: string) => {
  const { data: p } = await api<CloudProject>('/v1/projects', { method: 'POST', body: { name, units: 'mm' } });
  attach(p);
  await saveNow();
  print(`Saved to the cloud as "${p.name}". Changes now save automatically.`);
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
  if (!project || project.role === 'viewer' || saveState === 'conflict') return;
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
  if (useUi.getState().dirty) await saveNow();
  const { data } = await api<JobStatus>('/v1/exports', { method: 'POST', body: { projectId: p.id, format, ...(format === 'pdf' && { paper }) } });
  onStatus(data);
  await followJob(data.id, onStatus);
};

/** SSE first; falls back to polling if the stream can't be opened. */
export const followJob = async (id: string, onStatus: (s: JobStatus) => void) => {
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
  const done = await followJob(data.id, onStatus);
  if (done.state === 'completed' && done.projectId) {
    const p = (await api<CloudProject>(`/v1/projects/${done.projectId}`)).data;
    await openProject(p);
  }
  return done;
};
