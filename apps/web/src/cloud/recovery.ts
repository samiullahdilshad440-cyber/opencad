import type { CollabState, DocumentSnapshot } from '@opencad/cad-core';
import { useUi } from '../state/store';
import { liveSession, useLive } from './live';
import type { CloudProject } from './cloud';

/**
 * Drawing recovery (offline safety net), kept in IndexedDB:
 *  - a local drawing with unsaved changes,
 *  - a cloud drawing whose live changes the server hasn't confirmed yet
 *    (offline, or the tab closed before they went out), together with the
 *    sync state needed to send them later without duplicates.
 * Records are written a moment after each change and when the page is
 * hidden, and removed once the work is saved/synced. On the next start the
 * app offers them back, like AutoCAD's Drawing Recovery Manager.
 */
export interface RecoveryRecord {
  key: string;
  kind: 'local' | 'cloud';
  name: string;
  savedAt: number;
  entityCount: number;
  snapshot: DocumentSnapshot;
  /** Cloud drawings: enough to reattach and resend while offline. */
  project?: CloudProject;
  userId?: string;
  collab?: CollabState;
}

const DB_NAME = 'opencad';
const STORE = 'recovery';
const WRITE_DELAY_MS = 1200;

let dbp: Promise<IDBDatabase> | null = null;
const db = () => (dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' }); };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => { dbp = null; reject(req.error); };
}));

const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
};

export const listRecovery = async (): Promise<RecoveryRecord[]> => {
  try { return ((await tx('readonly', (s) => s.getAll())) as RecoveryRecord[]).sort((a, b) => b.savedAt - a.savedAt); } catch { return []; }
};
export const discardRecovery = async (key: string) => { try { await tx('readwrite', (s) => s.delete(key)); } catch { /* storage unavailable */ } };
const putRecord = async (r: RecoveryRecord) => { await tx('readwrite', (s) => s.put(r)); };

/** Each tab keeps one local-drawing record (survives reloads of that tab). */
const tabKey = (() => {
  const k = 'opencad.tab';
  try {
    let id = sessionStorage.getItem(k);
    if (!id) { id = Math.random().toString(36).slice(2, 10); sessionStorage.setItem(k, id); }
    return `local:${id}`;
  } catch { return `local:${Math.random().toString(36).slice(2, 10)}`; }
})();

// ── writer ──

/** Set by cloud.ts: which cloud project (if any) the open drawing belongs to, and who is signed in. */
let binding: () => { project: CloudProject | null; userId: string | null; boundDoc: unknown } = () => ({ project: null, userId: null, boundDoc: null });
export const setRecoveryBinding = (fn: typeof binding) => { binding = fn; };

let timer: ReturnType<typeof setTimeout> | undefined;
let lastKey: string | null = null;
let paused = false;

/** What should be in the store for the open drawing right now (null = nothing worth keeping). */
const currentRecord = (): RecoveryRecord | null => {
  const ui = useUi.getState();
  const { project, userId, boundDoc } = binding();
  const live = liveSession();
  if (project && boundDoc === ui.doc) {
    if (!live || live.doc !== ui.doc || live.client.unsent === 0) return null;
    const snapshot = ui.doc.toJSON();
    return {
      key: `project:${project.id}`, kind: 'cloud', name: project.name, savedAt: Date.now(), entityCount: snapshot.entities.length, snapshot,
      project, userId: userId ?? undefined, collab: live.client.state(),
    };
  }
  if (!ui.dirty || ui.doc.entities.size === 0) return null;
  const snapshot = ui.doc.toJSON();
  return { key: tabKey, kind: 'local', name: ui.fileName, savedAt: Date.now(), entityCount: snapshot.entities.length, snapshot };
};

export const writeRecoveryNow = async () => {
  clearTimeout(timer);
  timer = undefined;
  if (paused) return;
  try {
    const rec = currentRecord();
    const { project } = binding();
    const key = rec?.key ?? (project ? `project:${project.id}` : tabKey);
    if (lastKey && lastKey !== key) await discardRecovery(lastKey);
    if (rec) await putRecord(rec); else await discardRecovery(key);
    lastKey = rec ? key : null;
  } catch { /* IndexedDB unavailable (private mode, quota): recovery is best-effort */ }
};

const schedule = () => { if (!timer) timer = setTimeout(() => void writeRecoveryNow(), WRITE_DELAY_MS); };

let started = false;
export const startRecoveryWriter = () => {
  if (started || typeof indexedDB === 'undefined') return;
  started = true;
  // Work becoming safe (saved / synced) clears its record at once; new work is recorded after a short pause.
  useUi.subscribe((s, prev) => {
    if (prev.dirty && !s.dirty) void writeRecoveryNow();
    else if (s.docVersion !== prev.docVersion || s.dirty !== prev.dirty || s.doc !== prev.doc) schedule();
  });
  useLive.subscribe((s, prev) => {
    if (prev.unsent > 0 && s.unsent === 0) void writeRecoveryNow();
    else if (s.unsent !== prev.unsent || s.active !== prev.active) schedule();
  });
  addEventListener('pagehide', () => void writeRecoveryNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void writeRecoveryNow(); });
};

/** While the recovery dialog is open, don't overwrite records with the empty startup drawing. */
export const pauseRecoveryWriter = (on: boolean) => { paused = on; if (!on) schedule(); };
