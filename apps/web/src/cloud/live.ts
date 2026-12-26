import { LIVE_ENABLED, LIVE_URL } from './config';
import { CollabClient, type CadDocument, type CollabState, type Handle, type PeerInfo, type Role, type ServerMessage, type Vec2 } from '@opencad/cad-core';
import { create } from 'zustand';
import { setCursorListener, view } from '../cad/viewRef';
import { useUi } from '../state/store';
import { api, ApiError } from './api';

/**
 * Live collaboration in the browser: one WebSocket per open cloud drawing,
 * driven by cad-core's CollabClient. Reconnects with backoff, carries on
 * offline (edits queue up and are sent on reconnect), shows other people's
 * cursors and selections, and locks what you have selected so others can't
 * change it under you.
 */
export interface LiveStatus {
  active: boolean;
  online: boolean;
  /** Local changes the server hasn't confirmed yet. */
  unsent: number;
  role: Role | null;
  sessionId: string | null;
  peers: PeerInfo[];
  /** Why the session stopped for good (access removed, drawing deleted…). */
  stopped: string | null;
}

export const useLive = create<LiveStatus>(() => ({ active: false, online: false, unsent: 0, role: null, sessionId: null, peers: [], stopped: null }));

const print = (s: string) => useUi.getState().engine.print(s);
const PRESENCE_MS = 66;
const PING_MS = 25_000;
/** No message for this long → the connection is presumed dead. */
const SILENT_MS = 70_000;

class LiveSession {
  readonly client: CollabClient;
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private pinger: ReturnType<typeof setInterval> | undefined;
  private lastHeard = 0;
  private cursors = new Map<string, { at: Vec2; command: string | null }>();
  private locksBySession: ReadonlyMap<Handle, string> = new Map();
  private locked = new Set<Handle>();
  private presenceTimer: ReturnType<typeof setTimeout> | undefined;
  private warnedViewer = false;
  private offUi: () => void;

  constructor(readonly projectId: string, readonly doc: CadDocument, seq: number, restore?: CollabState) {
    this.client = new CollabClient(doc, {
      projectId, seq, restore,
      events: {
        status: (s) => {
          useLive.setState({ online: s.online, unsent: s.unsent, role: s.role, sessionId: s.sessionId });
          if (s.role === 'viewer' && s.unsent > 0 && !this.warnedViewer) {
            this.warnedViewer = true;
            print('You can view this drawing but not change it. Your edits stay on this computer only.');
          }
        },
        conflict: ({ dropped, reason }) => print(`${dropped} of your change${dropped === 1 ? ' was' : 's were'} undone: ${reason}.`),
        peers: (peers) => {
          useLive.setState({ peers });
          for (const id of this.cursors.keys()) if (!peers.some((p) => p.sessionId === id)) this.cursors.delete(id);
          this.paint();
        },
        presence: (p) => {
          if (p.cursor) this.cursors.set(p.sessionId, { at: p.cursor, command: p.command }); else this.cursors.delete(p.sessionId);
          this.paint();
        },
        locks: (_foreign, bySession) => { this.locksBySession = bySession; this.paint(); },
        error: (code, message) => { if (code !== 'BAD_MESSAGE') print(`Live session: ${message}`); },
      },
    });
    useLive.setState({ active: true, online: false, unsent: this.client.unsent, role: null, sessionId: null, peers: [], stopped: null });

    // Lock what you select, so nobody changes it while you work on it.
    this.offUi = useUi.subscribe((s, prev) => { if (s.selection !== prev.selection) this.syncLocks(s.selection); });
    setCursorListener((p) => this.cursorMoved(p));
    addEventListener('online', this.onOnline);
    this.pinger = setInterval(() => {
      if (!this.ws) return;
      if (Date.now() - this.lastHeard > SILENT_MS) { this.ws.close(); return; }
      this.client.ping();
    }, PING_MS);
    void this.connect();
  }

  private onOnline = () => { if (!this.ws && !this.stopped) { clearTimeout(this.retry); this.attempt = 0; void this.connect(); } };

  private async connect(): Promise<void> {
    if (this.stopped || this.ws) return;
    if (!navigator.onLine) return; // the 'online' event brings us back
    let url: string;
    try {
      const { data } = await api<{ url: string }>(`/v1/projects/${this.projectId}/live-ticket`, { method: 'POST' });
      url = data.url;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) { this.stop('You no longer have access to this drawing.'); return; }
      if (e instanceof ApiError && e.status === 401) { this.stop('Signed out. Sign in again to keep collaborating.'); return; }
      this.reconnectLater();
      return;
    }
    if (this.stopped) return;
    const ws = new WebSocket(LIVE_URL ? `${LIVE_URL}${url}` : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${url}`);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.lastHeard = Date.now();
      this.client.connect((m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); });
    };
    ws.onmessage = (ev) => {
      this.lastHeard = Date.now();
      let m: ServerMessage;
      try { m = JSON.parse(String(ev.data)) as ServerMessage; } catch { return; }
      const wasOnline = this.client.online;
      this.client.receive(m);
      if (m.type === 'WELCOME' && !wasOnline) {
        this.syncLocks(useUi.getState().selection, true);
        if (this.reconnects > 0) print('Back online. Your changes are synced.');
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      const wasOnline = this.client.online;
      this.client.disconnect();
      this.cursors.clear();
      this.locked.clear();
      this.paint();
      if (ev.code === 4404) { this.stop('This drawing was deleted.'); return; }
      if (ev.code === 1008 || ev.code === 4429) { this.stop(ev.reason || 'The live session was closed.'); return; }
      if (wasOnline && ev.code !== 4403) print('Connection lost. Keep working; your changes will sync when it comes back.');
      this.reconnectLater(ev.code === 4403 ? 0 : undefined);
    };
  }

  private reconnects = 0;

  private reconnectLater(delay?: number) {
    if (this.stopped) return;
    this.reconnects++;
    const ms = delay ?? Math.min(30_000, 1000 * 2 ** this.attempt) * (0.5 + Math.random() / 2);
    this.attempt++;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.connect(), ms);
  }

  private syncLocks(selection: Handle[], force = false) {
    if (!this.client.online || this.client.role === 'viewer') return;
    const want = new Set(selection.slice(0, 10_000));
    const add = [...want].filter((h) => force || !this.locked.has(h));
    const drop = [...this.locked].filter((h) => !want.has(h));
    this.locked = want;
    if (drop.length) this.client.releaseLocks(drop);
    if (add.length) this.client.acquireLocks(add);
  }

  private cursorMoved(p: Vec2 | null) {
    if (this.presenceTimer) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = undefined;
      const ui = useUi.getState();
      this.client.sendPresence({ cursor: this.lastCursor, selection: ui.selection.slice(0, 1000), command: ui.engine.state.command });
    }, PRESENCE_MS);
    this.lastCursor = p;
  }
  private lastCursor: Vec2 | null = null;

  private paint() {
    const bySession = new Map(useLive.getState().peers.map((p) => [p.sessionId, p]));
    const me = this.client.sessionId;
    view.setCollabOverlay({
      cursors: [...this.cursors].flatMap(([id, c]) => { const p = bySession.get(id); return p && id !== me ? [{ name: p.displayName, color: p.color, at: c.at, command: c.command }] : []; }),
      locked: [...this.locksBySession].flatMap(([handle, id]) => { const p = bySession.get(id); return p && id !== me ? [{ handle, color: p.color }] : []; }),
    });
  }

  /** Wait until the server has everything (or give up after `ms`). */
  async settle(ms = 10_000): Promise<boolean> {
    this.client.flush();
    const t0 = Date.now();
    while (this.client.unsent > 0) {
      if (!this.client.online || Date.now() - t0 > ms) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  stop(reason?: string) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.pinger);
    clearTimeout(this.presenceTimer);
    removeEventListener('online', this.onOnline);
    setCursorListener(null);
    this.offUi();
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'bye');
    this.client.dispose();
    view.setCollabOverlay({ cursors: [], locked: [] });
    useLive.setState({ active: false, online: false, peers: [], sessionId: null, stopped: reason ?? null });
    if (reason) print(reason);
  }
}

let session: LiveSession | null = null;

export const startLive = (projectId: string, doc: CadDocument, seq: number, restore?: CollabState) => {
  session?.stop();
  // Without live collaboration the drawing autosaves through the REST API instead.
  if (!LIVE_ENABLED) { session = null; return null; }
  session = new LiveSession(projectId, doc, seq, restore);
  return session;
};
export const stopLive = () => { session?.stop(); session = null; };
export const liveSession = () => session;
/** True when the open drawing is synced through a live session (REST autosave stays off). */
export const isLive = (doc?: CadDocument) => !!session && (!doc || session.doc === doc);
