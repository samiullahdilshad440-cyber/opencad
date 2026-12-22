import type { CadDocument, DocumentSnapshot } from '../document/CadDocument';
import { invertOp, type DocOp } from '../document/ops';
import type { Handle } from '../entities/types';
import type { Vec2 } from '../math/vec';
import { HANDLE_BLOCK_SIZE, MAX_OPS_PER_MESSAGE, type ClientMessage, type PeerInfo, type Role, type ServerMessage } from './messages';
import { conflictOf, diffToSnapshot, intersects, isSharedOp, keysOf, SHARED_SYSVARS } from './sync';

export interface Batch { clientSeq: number; ops: DocOp[] }

export interface CollabStatus {
  /** Connected and greeted by the server. */
  online: boolean;
  /** Local changes not yet confirmed by the server. */
  unsent: number;
  seq: number;
  role: Role | null;
  sessionId: string | null;
}

export interface CollabEvents {
  status?(s: CollabStatus): void;
  /** Local changes were rolled back because someone else changed the same objects first. */
  conflict?(info: { dropped: number; reason: string }): void;
  peers?(peers: PeerInfo[]): void;
  presence?(p: { sessionId: string; cursor: Vec2 | null; selection: Handle[]; command: string | null }): void;
  /** `foreign`: handle → holder's name, for objects others are editing; `bySession`: handle → holder's session id (ours included). */
  locks?(foreign: ReadonlyMap<Handle, string>, bySession: ReadonlyMap<Handle, string>): void;
  error?(code: string, message: string): void;
}

/** What has to survive a page reload for offline edits to reach the server later. */
export interface CollabState { clientId: string; nextClientSeq: number; seq: number; inflight: Batch[]; pending: DocOp[] }

export interface CollabOptions {
  projectId: string;
  /** Server sequence the document reflects (from the snapshot it was loaded from). */
  seq: number;
  events?: CollabEvents;
  /** Restore unsent work after a reload. Its ops must already be in the document. */
  restore?: Omit<CollabState, 'seq'>;
  randomId?: () => string;
}

const defaultId = () => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
};

/**
 * Keeps a CadDocument in sync with the live-collaboration server.
 * Transport-agnostic: call `connect(send)` when a socket opens, feed every
 * server message to `receive`, and `disconnect()` when it closes.
 *
 * Invariant: document = server state at `seq` + local unconfirmed ops
 * (`inflight` batches, sent and awaiting ACK, then `pending`, not sent yet).
 * Remote changes that touch other objects are applied directly; ones that
 * touch the same objects as local unconfirmed work are rebased: local work
 * is unwound, the remote change applied, and local work re-applied where it
 * still fits (the rest is dropped and reported, matching what the server
 * will decide).
 */
export class CollabClient {
  readonly clientId: string;
  readonly projectId: string;
  seq: number;
  role: Role | null = null;
  sessionId: string | null = null;
  peers: PeerInfo[] = [];

  private inflight: Batch[] = [];
  private pending: DocOp[] = [];
  private nextClientSeq: number;
  private send: ((m: ClientMessage) => void) | null = null;
  private welcomed = false;
  private serverHadClientSeq = 0;
  private applying = 0;
  private flushQueued = false;
  private handlesRequested = false;
  private holdsBlock = false;
  private locks = new Map<Handle, string>();
  private readonly events: CollabEvents;
  private readonly unsubscribe: () => void;

  constructor(readonly doc: CadDocument, opts: CollabOptions) {
    this.projectId = opts.projectId;
    this.seq = opts.seq;
    this.events = opts.events ?? {};
    this.clientId = opts.restore?.clientId ?? (opts.randomId ?? defaultId)();
    this.nextClientSeq = opts.restore?.nextClientSeq ?? 1;
    if (opts.restore) { this.inflight = opts.restore.inflight.map((b) => ({ ...b, ops: [...b.ops] })); this.pending = [...opts.restore.pending]; }
    this.unsubscribe = doc.subscribe((ops) => {
      if (this.applying) return;
      const shared = ops.filter(isSharedOp);
      if (!shared.length) return;
      this.pending.push(...shared);
      this.queueFlush();
      this.emitStatus();
    });
  }

  // ── public API ──

  get online(): boolean { return this.welcomed; }
  get unsent(): number { return this.pending.length + this.inflight.reduce((n, b) => n + b.ops.length, 0); }
  status(): CollabStatus { return { online: this.welcomed, unsent: this.unsent, seq: this.seq, role: this.role, sessionId: this.sessionId }; }
  /** Snapshot of unconfirmed work, for offline persistence. */
  state(): CollabState {
    return { clientId: this.clientId, nextClientSeq: this.nextClientSeq, seq: this.seq, inflight: this.inflight.map((b) => ({ ...b, ops: [...b.ops] })), pending: [...this.pending] };
  }

  connect(send: (m: ClientMessage) => void): void {
    this.send = send;
    this.welcomed = false;
    send({ type: 'HELLO', projectId: this.projectId, clientId: this.clientId, lastSeq: this.seq, wantHandles: !this.holdsBlock });
  }

  disconnect(): void {
    this.send = null;
    this.welcomed = false;
    this.handlesRequested = false;
    this.emitStatus();
  }

  /** Stop syncing: unsubscribes from the document and hands handles back to sequential numbering. */
  dispose(): void {
    this.disconnect();
    this.unsubscribe();
    this.doc.foreignLocks.clear();
    if (this.holdsBlock) this.doc.releaseHandleBlock();
  }

  acquireLocks(handles: Handle[]): void { if (this.welcomed && handles.length) this.send!({ type: 'LOCK_ACQUIRE', handles }); }
  releaseLocks(handles: Handle[]): void { if (this.welcomed && handles.length) this.send!({ type: 'LOCK_RELEASE', handles }); }
  sendPresence(p: { cursor: Vec2 | null; selection: Handle[]; command: string | null }): void { if (this.welcomed) this.send!({ type: 'PRESENCE', ...p }); }
  ping(): void { if (this.send) this.send({ type: 'PING', t: Date.now() }); }

  /** Send anything waiting now (otherwise it goes at the end of the current task). */
  flush(): void {
    this.flushQueued = false;
    if (!this.send || !this.welcomed || this.role === 'viewer') return;
    while (this.pending.length) {
      const batch: Batch = { clientSeq: this.nextClientSeq++, ops: this.pending.splice(0, MAX_OPS_PER_MESSAGE) };
      this.inflight.push(batch);
      this.send({ type: 'OPS', clientSeq: batch.clientSeq, baseSeq: this.seq, ops: batch.ops });
    }
    this.maybeRequestHandles();
  }

  receive(msg: ServerMessage): void {
    switch (msg.type) {
      case 'WELCOME': {
        this.role = msg.role;
        this.sessionId = msg.sessionId;
        this.peers = msg.peers;
        this.serverHadClientSeq = msg.lastClientSeq;
        if (msg.handles) this.takeHandles(msg.handles.start, msg.handles.end);
        this.welcomed = true;
        // Batches the server never saw go again; ones it applied come back in the catch-up stream as our own OPS.
        for (const b of this.inflight) if (b.clientSeq > msg.lastClientSeq) this.send!({ type: 'OPS', clientSeq: b.clientSeq, baseSeq: this.seq, ops: b.ops });
        this.events.peers?.(this.peers);
        this.flush();
        this.emitStatus();
        break;
      }
      case 'OPS':
        if (msg.clientId === this.clientId) this.ack(msg.clientSeq, msg.seq);
        else this.applyRemote(msg.ops, msg.seq);
        break;
      case 'ACK': this.ack(msg.clientSeq, msg.seq); break;
      case 'REJECT': this.reject(msg.clientSeq, msg.reason); break;
      case 'SNAPSHOT': this.resync(msg.snapshot, msg.seq); break;
      case 'HANDLES': this.handlesRequested = false; this.takeHandles(msg.start, msg.end); break;
      case 'LOCKS': {
        this.locks = new Map(Object.entries(msg.held));
        this.applyLocks();
        break;
      }
      case 'PEERS':
        this.peers = msg.peers;
        this.applyLocks();
        this.events.peers?.(this.peers);
        break;
      case 'PRESENCE': this.events.presence?.(msg); break;
      case 'PONG': break;
      case 'ERROR': this.events.error?.(msg.code, msg.message); break;
    }
  }

  // ── internals ──

  private queueFlush(): void {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => { if (this.flushQueued) this.flush(); });
  }

  private takeHandles(start: number, end: number): void {
    this.doc.useHandleBlock(start, end);
    this.holdsBlock = true;
  }

  private maybeRequestHandles(): void {
    if (!this.holdsBlock || this.handlesRequested || !this.welcomed || this.role === 'viewer') return;
    const { remaining, queued } = this.doc.handleBlockState();
    if (!queued && remaining < HANDLE_BLOCK_SIZE / 2) { this.handlesRequested = true; this.send!({ type: 'HANDLES' }); }
  }

  private applyLocks(): void {
    this.doc.foreignLocks.clear();
    const names = new Map(this.peers.map((p) => [p.sessionId, p.displayName]));
    for (const [h, s] of this.locks) if (s !== this.sessionId) this.doc.foreignLocks.set(h, names.get(s) ?? 'someone');
    this.events.locks?.(this.doc.foreignLocks, this.locks);
  }

  private emitStatus(): void { this.events.status?.(this.status()); }

  private ack(clientSeq: number, seq: number): void {
    while (this.inflight.length && this.inflight[0]!.clientSeq <= clientSeq) this.inflight.shift();
    this.seq = Math.max(this.seq, seq);
    this.emitStatus();
  }

  private localOps(): DocOp[] { return [...this.inflight.flatMap((b) => b.ops), ...this.pending]; }

  /** Run `fn` with document events marked as not-ours. */
  private remote<T>(fn: () => T): T {
    this.applying++;
    try { return this.doc.batch(fn); } finally { this.applying--; }
  }

  private unwind(ops: readonly DocOp[]): void {
    for (let i = ops.length - 1; i >= 0; i--) this.doc.applyOp(invertOp(ops[i]!));
  }

  /** Re-apply local work where it still fits; returns how many ops were dropped and the first reason. */
  private replay(batches: Batch[], pending: DocOp[]): { dropped: number; reason: string } {
    let dropped = 0, reason = '';
    const keep = (ops: DocOp[]) => ops.filter((op) => {
      const why = conflictOf(this.doc, op);
      if (why) { dropped++; reason ||= why; return false; }
      const now = op.op === 'sysvar.set' ? { ...op, before: this.doc.sysvars[op.name] } : op;
      this.doc.applyOp(now);
      Object.assign(op, now);
      return true;
    });
    for (const b of batches) b.ops = keep(b.ops);
    this.pending = keep(pending);
    return { dropped, reason };
  }

  private applyRemote(ops: DocOp[], seq: number): void {
    const local = this.localOps();
    const remoteKeys = keysOf(ops);
    let lost = { dropped: 0, reason: '' };
    this.remote(() => {
      if (!local.length || !intersects(remoteKeys, keysOf(local))) {
        for (const op of ops) this.doc.applyOp(op);
        return;
      }
      this.unwind(local);
      for (const op of ops) this.doc.applyOp(op);
      lost = this.replay(this.inflight, this.pending);
    });
    this.doc.undo.invalidate(remoteKeys);
    this.seq = Math.max(this.seq, seq);
    if (lost.dropped) this.events.conflict?.(lost);
    this.emitStatus();
  }

  private reject(clientSeq: number, reason: string): void {
    const i = this.inflight.findIndex((b) => b.clientSeq === clientSeq);
    if (i < 0) return;
    const rejected = this.inflight[i]!;
    const later = this.inflight.slice(i + 1);
    let lost = { dropped: 0, reason: '' };
    this.remote(() => {
      this.unwind([...later.flatMap((b) => b.ops), ...this.pending]);
      this.unwind(rejected.ops);
      lost = this.replay(later, this.pending);
    });
    this.inflight.splice(i, 1);
    this.doc.undo.invalidate(keysOf(rejected.ops));
    // Ops already dropped while rebasing were reported then.
    if (rejected.ops.length + lost.dropped) this.events.conflict?.({ dropped: rejected.ops.length + lost.dropped, reason });
    this.emitStatus();
  }

  /** The server sent the whole drawing (we were away too long for a catch-up). */
  private resync(snapshot: DocumentSnapshot, seq: number): void {
    const keep = this.inflight.filter((b) => b.clientSeq > this.serverHadClientSeq);
    let lost = { dropped: 0, reason: '' };
    let changed: DocOp[] = [];
    this.remote(() => {
      this.unwind(this.localOps());
      changed = diffToSnapshot(this.doc, snapshot, { sysvars: [...SHARED_SYSVARS] });
      for (const op of changed) this.doc.applyOp(op);
      lost = this.replay(keep, this.pending);
    });
    this.inflight = keep;
    this.doc.undo.invalidate(keysOf(changed));
    this.seq = seq;
    if (lost.dropped) this.events.conflict?.(lost);
    this.emitStatus();
  }
}
