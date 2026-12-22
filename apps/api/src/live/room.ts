import { randomBytes } from 'node:crypto';
import {
  applyBatch, CadDocument, HANDLE_BLOCK_SIZE, invertOp, opHandle, type ClientMessage, type DocOp, type DocumentSnapshot, type Handle, type PeerInfo,
  type Role, type ServerMessage,
} from '@opencad/cad-core';
import { decodeSnapshot, encodeSnapshot } from '@opencad/worker';
import type { Deps } from '../deps';

export interface Session {
  id: string;
  userId: string;
  displayName: string;
  role: Role;
  color: string;
  clientId: string | null;
  send(msg: ServerMessage): void;
  close(code: number, reason: string): void;
  /** Presence messages allowed in the current second (simple rate cap). */
  presenceBudget: { second: number; used: number };
}

export interface RoomOptions {
  /** Save a revision this long after the first unsaved change… */
  checkpointMs: number;
  /** …or after this many batches, whichever comes first. */
  checkpointOps: number;
  /** Catch-ups longer than this send the whole drawing instead. */
  maxCatchUp: number;
  /** Where background write failures are reported. */
  onError?: (err: unknown, projectId: string) => void;
}

const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#9a6324'];
export const colorFor = (userId: string) => PALETTE[parseInt(userId.replace(/-/g, '').slice(0, 8), 16) % PALETTE.length]!;
const MAX_LOCKS_PER_SESSION = 10_000;
const MAX_SESSIONS = 50;

/**
 * One project's live session on this API instance: the authoritative copy of
 * the drawing, the op order, object locks and who is connected. Every message
 * runs on one promise chain, so batches are checked and numbered strictly in
 * arrival order. A batch is written to the database before it is ACKed or
 * broadcast, so an accepted edit survives a crash; checkpoints turn the op log
 * into a normal revision (what REST, exports and Versions read).
 *
 * Group commit: batches are validated and applied in order as they arrive, then
 * a single writer persists everything waiting in one transaction. Throughput is
 * bounded by transactions per second, not by edits per second. If a write fails,
 * that group and everything applied after it are undone and rejected.
 *
 * Scaling note: rooms are per process. With several API instances, route a
 * project's WebSocket to one instance (consistent hashing on the project id);
 * the live_seq guard in appendLiveOps refuses a second writer.
 */
interface Unsaved { seq: number; s: Session; clientId: string; clientSeq: number; prevClientSeq: number; ops: DocOp[] }

const MAX_GROUP = 1000;

export class Room {
  readonly sessions = new Map<string, Session>();
  private locks = new Map<Handle, string>();
  private clientSeqs = new Map<string, number>();
  private chain: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastAuthor: string | null = null;
  /** Applied to `doc` but not yet in the database (seq order). */
  private unsaved: Unsaved[] = [];
  private writing: Promise<void> | null = null;
  closed = false;

  private constructor(
    private readonly deps: Deps,
    readonly projectId: string,
    private readonly opts: RoomOptions,
    readonly doc: CadDocument,
    public seq: number,
    private headRevision: number,
    /** live_seq the head revision includes. */
    private checkpointSeq: number,
    /** Ops at or below this were pruned; older clients get a SNAPSHOT. */
    private prunedThrough: number,
  ) {}

  static async load(deps: Deps, projectId: string, opts: RoomOptions): Promise<Room> {
    const st = await deps.repo.liveState(projectId);
    if (!st) throw new Error('project not found');
    let doc = new CadDocument();
    if (st.head_revision > 0) {
      const rev = await deps.repo.revision(projectId, st.head_revision);
      const gz = rev?.snapshot_key ? await deps.store.get(rev.snapshot_key) : null;
      if (!gz) throw new Error(`head snapshot of ${projectId} is missing`);
      doc = CadDocument.fromJSON(decodeSnapshot(gz) as DocumentSnapshot);
    }
    const room = new Room(deps, projectId, opts, doc, st.head_live_seq, st.head_revision, st.head_live_seq,
      st.oldest_op === null ? st.live_seq : Math.min(st.oldest_op - 1, st.head_live_seq));
    // Replay ops that came after the head revision (the server stopped before checkpointing).
    for (const r of await deps.repo.liveOpsSince(projectId, st.head_live_seq)) {
      const res = applyBatch(doc, r.ops as DocOp[]);
      if (!res.ok) throw new Error(`live op ${r.seq} of ${projectId} does not replay: ${res.reason}`);
      room.seq = r.seq;
      room.lastAuthor = r.author_id;
    }
    if (room.seq !== st.live_seq) throw new Error(`live op log of ${projectId} has a gap (${room.seq} ≠ ${st.live_seq})`);
    for (const r of await deps.repo.liveClientSeqs(projectId)) room.clientSeqs.set(r.client_id, r.client_seq);
    return room;
  }

  /** Serialize work on this room. Errors are logged, never break the chain. */
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  get empty() { return this.sessions.size === 0; }
  get dirty() { return this.seq !== this.checkpointSeq; }

  peers(): PeerInfo[] {
    return [...this.sessions.values()].map((s) => ({ sessionId: s.id, userId: s.userId, displayName: s.displayName, role: s.role, color: s.color }));
  }

  private broadcast(msg: ServerMessage, except?: Session) {
    for (const s of this.sessions.values()) if (s !== except) s.send(msg);
  }
  private sendLocks(to?: Session) {
    const msg: ServerMessage = { type: 'LOCKS', held: Object.fromEntries(this.locks) };
    if (to) to.send(msg); else this.broadcast(msg);
  }

  // ── messages ──

  async hello(s: Session, m: Extract<ClientMessage, { type: 'HELLO' }>) {
    if (this.sessions.size >= MAX_SESSIONS) { s.close(4429, 'This drawing has too many people in it'); return; }
    s.clientId = m.clientId;
    await this.drain(); // newcomers only ever see what is durable
    this.sessions.set(s.id, s);
    const handles = m.wantHandles && s.role !== 'viewer' ? await this.lease() : null;
    s.send({ type: 'WELCOME', sessionId: s.id, userId: s.userId, role: s.role, headSeq: this.seq, lastClientSeq: this.clientSeqs.get(m.clientId) ?? 0, handles, peers: this.peers() });
    const behind = this.seq - m.lastSeq;
    if (m.lastSeq > this.seq || m.lastSeq < this.prunedThrough || behind > this.opts.maxCatchUp) {
      s.send({ type: 'SNAPSHOT', seq: this.seq, snapshot: this.doc.toJSON() });
    } else if (behind > 0) {
      for (const r of await this.deps.repo.liveOpsSince(this.projectId, m.lastSeq)) {
        s.send({ type: 'OPS', seq: r.seq, sessionId: 'log', clientId: r.client_id, clientSeq: r.client_seq, ops: r.ops as DocOp[] });
      }
    }
    this.sendLocks(s);
    this.broadcast({ type: 'PEERS', peers: this.peers() }, s);
  }

  async ops(s: Session, m: Extract<ClientMessage, { type: 'OPS' }>) {
    const reject = (code: string, reason: string) => s.send({ type: 'REJECT', clientSeq: m.clientSeq, code, reason });
    if (s.role === 'viewer') return reject('READ_ONLY', 'You can view this drawing but not change it');
    const clientId = s.clientId!;
    if (m.clientSeq <= (this.clientSeqs.get(clientId) ?? 0)) return; // a resend of something already applied
    for (const op of m.ops) {
      const h = opHandle(op);
      const holder = h && this.locks.get(h);
      if (holder && holder !== s.id) {
        const who = this.sessions.get(holder)?.displayName ?? 'someone';
        return reject('LOCKED', `${who} is editing object ${h}`);
      }
    }
    const res = applyBatch(this.doc, m.ops);
    if (!res.ok) return reject('CONFLICT', res.reason);
    const seq = ++this.seq;
    this.unsaved.push({ seq, s, clientId, clientSeq: m.clientSeq, prevClientSeq: this.clientSeqs.get(clientId) ?? 0, ops: res.applied });
    this.clientSeqs.set(clientId, m.clientSeq);
    if (!this.writing) this.writing = this.write().finally(() => { this.writing = null; });
  }

  /** Wait until everything applied so far is in the database (or was undone). */
  async drain() { while (this.writing) await this.writing; }

  private async write() {
    while (this.unsaved.length) {
      const group = this.unsaved.slice(0, MAX_GROUP);
      try {
        await this.deps.repo.appendLiveOps(this.projectId, group.map((u) => ({ seq: u.seq, authorId: u.s.userId, clientId: u.clientId, clientSeq: u.clientSeq, ops: u.ops })));
      } catch (err) {
        this.undoUnsaved('STORAGE', 'The change could not be saved. Try again.');
        (this.opts.onError ?? ((e) => console.error('live ops could not be saved', e)))(err, this.projectId);
        return;
      }
      this.unsaved.splice(0, group.length);
      let unlocked = false;
      for (const u of group) {
        this.lastAuthor = u.s.userId;
        u.s.send({ type: 'ACK', clientSeq: u.clientSeq, seq: u.seq });
        this.broadcast({ type: 'OPS', seq: u.seq, sessionId: u.s.id, clientId: u.clientId, clientSeq: u.clientSeq, ops: u.ops }, u.s);
        // Locks on objects that no longer exist are dropped.
        for (const op of u.ops) if (op.op === 'entity.delete' && this.locks.delete(op.entity.handle)) unlocked = true;
      }
      if (unlocked) this.sendLocks();
      this.scheduleCheckpoint();
    }
  }

  /** Roll back every applied-but-unsaved batch, newest first, and tell each author. */
  private undoUnsaved(code: string, reason: string) {
    const all = this.unsaved.splice(0);
    this.doc.batch(() => {
      for (let j = all.length - 1; j >= 0; j--) {
        const u = all[j]!;
        for (let i = u.ops.length - 1; i >= 0; i--) this.doc.applyOp(invertOp(u.ops[i]!));
        this.clientSeqs.set(u.clientId, u.prevClientSeq);
      }
    });
    if (all.length) this.seq = all[0]!.seq - 1;
    for (const u of all) u.s.send({ type: 'REJECT', clientSeq: u.clientSeq, code, reason });
  }

  async handles(s: Session) {
    if (s.role === 'viewer') return;
    const b = await this.lease();
    s.send({ type: 'HANDLES', ...b });
  }

  lock(s: Session, handles: Handle[]) {
    let mine = 0;
    for (const holder of this.locks.values()) if (holder === s.id) mine++;
    let changed = false;
    for (const h of handles) {
      if (mine >= MAX_LOCKS_PER_SESSION) break;
      if (!this.doc.entities.has(h) || this.locks.has(h)) continue;
      this.locks.set(h, s.id);
      mine++;
      changed = true;
    }
    if (changed) this.sendLocks();
  }

  unlock(s: Session, handles: Handle[] | 'all') {
    let changed = false;
    if (handles === 'all') { for (const [h, holder] of this.locks) if (holder === s.id) { this.locks.delete(h); changed = true; } }
    else for (const h of handles) if (this.locks.get(h) === s.id) { this.locks.delete(h); changed = true; }
    if (changed) this.sendLocks();
  }

  presence(s: Session, m: Extract<ClientMessage, { type: 'PRESENCE' }>) {
    const sec = Math.floor(Date.now() / 1000);
    if (s.presenceBudget.second !== sec) s.presenceBudget = { second: sec, used: 0 };
    if (++s.presenceBudget.used > 30) return;
    this.broadcast({ type: 'PRESENCE', sessionId: s.id, cursor: m.cursor, selection: m.selection, command: m.command }, s);
  }

  leave(s: Session) {
    if (!this.sessions.delete(s.id)) return;
    this.unlock(s, 'all');
    this.broadcast({ type: 'PEERS', peers: this.peers() });
  }

  /** Disconnect someone (membership removed or downgraded). */
  kick(userId: string, code: number, reason: string) {
    for (const s of [...this.sessions.values()]) if (s.userId === userId) { this.leave(s); s.close(code, reason); }
  }

  // ── persistence ──

  private async lease() {
    let max = 0;
    for (const h of this.doc.entities.keys()) { const n = parseInt(h, 16); if (n > max) max = n; }
    return this.deps.repo.leaseHandles(this.projectId, max + 1, HANDLE_BLOCK_SIZE);
  }

  private scheduleCheckpoint() {
    if (this.seq - this.checkpointSeq >= this.opts.checkpointOps) { void this.run(() => this.checkpoint()).catch(() => {}); return; }
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; void this.run(() => this.checkpoint()).catch(() => {}); }, this.opts.checkpointMs);
  }

  /** Save the live drawing as a revision and prune the op log (keeping one checkpoint's worth for reconnects). */
  async checkpoint(label?: string) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.drain(); // only durable state goes into a revision
    if (!this.dirty && !label) return;
    const { store, repo } = this.deps;
    const snap = this.doc.toJSON();
    const gz = encodeSnapshot(snap);
    const key = `projects/${this.projectId}/r${this.headRevision + 1}-${randomBytes(4).toString('hex')}.json.gz`;
    await store.put(key, gz, 'application/gzip');
    const seq = this.seq;
    const head = await repo.commitRevision(this.projectId, this.headRevision, this.lastAuthor, key, gz.length, snap.entities.length, label ?? null, seq);
    if (head === null) {
      await store.delete(key).catch(() => {});
      throw new Error(`head revision of ${this.projectId} moved during a live session`);
    }
    await this.deps.cache.del(`project:${this.projectId}`);
    const previous = this.checkpointSeq;
    this.headRevision = head;
    this.checkpointSeq = seq;
    if (previous > this.prunedThrough) {
      await repo.pruneLiveOps(this.projectId, previous);
      this.prunedThrough = previous;
    }
  }

  async shutdown(code = 1012, reason = 'Server restarting') {
    this.closed = true;
    for (const s of [...this.sessions.values()]) { this.sessions.delete(s.id); s.close(code, reason); }
    await this.run(() => this.checkpoint());
  }
}
