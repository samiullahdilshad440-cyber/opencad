import { describe, expect, it } from 'vitest';
import {
  applyBatch, CadDocument, CollabClient, CommandEngine, BUILTIN_COMMANDS, deepEqual, diffToSnapshot, HANDLE_BLOCK_SIZE,
  type ClientMessage, type DocOp, type ServerMessage,
} from '../src';

/**
 * A minimal stand-in for the API's live room: one authoritative document,
 * a global seq, per-client dedup and broadcast. Messages are queued so tests
 * can control delivery order and simulate races and dropped connections.
 */
class FakeServer {
  doc = new CadDocument();
  seq = 0;
  log: { seq: number; clientId: string; clientSeq: number; ops: DocOp[] }[] = [];
  lastClientSeq = new Map<string, number>();
  nextBlock = 1;
  minRetainedSeq = 0;
  conns: Conn[] = [];

  connect(client: CollabClient): Conn {
    const conn = new Conn(this, client);
    this.conns.push(conn);
    client.connect((m) => conn.toServer.push(m));
    return conn;
  }

  handle(conn: Conn, m: ClientMessage) {
    switch (m.type) {
      case 'HELLO': {
        conn.clientId = m.clientId;
        conn.sessionId = `s${this.conns.indexOf(conn)}`;
        conn.welcomed = true;
        const handles = m.wantHandles ? this.block() : null;
        conn.toClient.push({ type: 'WELCOME', sessionId: conn.sessionId, userId: 'u', role: 'editor', headSeq: this.seq, lastClientSeq: this.lastClientSeq.get(m.clientId) ?? 0, handles, peers: [] });
        if (m.lastSeq < this.minRetainedSeq) conn.toClient.push({ type: 'SNAPSHOT', seq: this.seq, snapshot: structuredClone(this.doc.toJSON()) });
        else for (const r of this.log) if (r.seq > m.lastSeq) conn.toClient.push({ type: 'OPS', seq: r.seq, sessionId: 'x', clientId: r.clientId, clientSeq: r.clientSeq, ops: structuredClone(r.ops) });
        break;
      }
      case 'OPS': {
        if (m.clientSeq <= (this.lastClientSeq.get(conn.clientId) ?? 0)) return; // duplicate after reconnect
        const res = applyBatch(this.doc, structuredClone(m.ops));
        if (!res.ok) { conn.toClient.push({ type: 'REJECT', clientSeq: m.clientSeq, code: 'CONFLICT', reason: res.reason }); return; }
        const seq = ++this.seq;
        this.lastClientSeq.set(conn.clientId, m.clientSeq);
        this.log.push({ seq, clientId: conn.clientId, clientSeq: m.clientSeq, ops: res.applied });
        for (const c of this.conns) {
          if (!c.welcomed) continue;
          if (c === conn) c.toClient.push({ type: 'ACK', clientSeq: m.clientSeq, seq });
          else c.toClient.push({ type: 'OPS', seq, sessionId: conn.sessionId, clientId: conn.clientId, clientSeq: m.clientSeq, ops: structuredClone(res.applied) });
        }
        break;
      }
      case 'HANDLES': { const b = this.block(); conn.toClient.push({ type: 'HANDLES', ...b }); break; }
      default: break;
    }
  }

  block() { const start = this.nextBlock++ * HANDLE_BLOCK_SIZE; return { start, end: start + HANDLE_BLOCK_SIZE }; }

  /** Deliver everything until quiet. */
  pump() {
    for (let guard = 0; guard < 1000; guard++) {
      let moved = false;
      for (const c of this.conns) {
        if (c.dropped) continue;
        while (c.toServer.length) { moved = true; this.handle(c, c.toServer.shift()!); }
        while (c.toClient.length) { moved = true; c.client.receive(c.toClient.shift()!); }
      }
      if (!moved) return;
    }
    throw new Error('pump did not settle');
  }
}

class Conn {
  toServer: ClientMessage[] = [];
  toClient: ServerMessage[] = [];
  clientId = '';
  sessionId = '';
  welcomed = false;
  dropped = false;
  constructor(readonly server: FakeServer, readonly client: CollabClient) {}
  /** The socket dies: undelivered messages in both directions are lost. */
  drop() { this.dropped = true; this.welcomed = false; this.toServer = []; this.toClient = []; this.client.disconnect(); }
}

const flush = () => new Promise<void>((r) => queueMicrotask(r));
let ids = 0;
const join = (server: FakeServer, seq = server.seq) => {
  const doc = CadDocument.fromJSON(structuredClone(server.doc.toJSON()));
  const conflicts: { dropped: number; reason: string }[] = [];
  const client = new CollabClient(doc, { projectId: 'p', seq, randomId: () => `c${++ids}`, events: { conflict: (c) => conflicts.push(c) } });
  const conn = server.connect(client);
  server.pump();
  const engine = new CommandEngine(doc, {}).register(...BUILTIN_COMMANDS);
  return { doc, client, conn, engine, conflicts, type: (...t: string[]) => { for (const x of t) engine.submitText(x); } };
};
const same = (a: CadDocument, b: CadDocument) => deepEqual(a.toJSON().entities.sort((x, y) => x.handle.localeCompare(y.handle)), b.toJSON().entities.sort((x, y) => x.handle.localeCompare(y.handle)))
  && deepEqual([...a.layers.values()], [...b.layers.values()]);

describe('live collaboration sync', () => {
  it('shares edits both ways and gives each person their own handles', async () => {
    const server = new FakeServer();
    const a = join(server), b = join(server);
    a.type('LINE', '0,0', '100,0', '');
    b.type('CIRCLE', '50,50', '10');
    await flush(); server.pump();
    expect(a.doc.entities.size).toBe(2);
    expect(same(a.doc, server.doc) && same(b.doc, server.doc)).toBe(true);
    const handles = [...server.doc.entities.keys()].map((h) => parseInt(h, 16));
    expect(new Set(handles.map((h) => Math.floor(h / HANDLE_BLOCK_SIZE))).size).toBe(2);
    expect(a.client.unsent + b.client.unsent).toBe(0);
  });

  it('does not share personal settings such as ORTHO or the current layer', async () => {
    const server = new FakeServer();
    const a = join(server), b = join(server);
    a.doc.setSysVar('ORTHOMODE', true);
    a.type('-LAYER', 'M', 'WALLS', '');
    a.doc.setSysVar('DIMSCALE', 48);
    await flush(); server.pump();
    expect(b.doc.sysvars.ORTHOMODE).toBe(false);
    expect(b.doc.layers.has('WALLS')).toBe(true);
    expect(b.doc.sysvars.CLAYER).toBe('0');
    expect(b.doc.sysvars.DIMSCALE).toBe(48);
  });

  it('first writer wins a same-object race; the loser is rolled back and told', async () => {
    const server = new FakeServer();
    const a = join(server);
    a.type('CIRCLE', '0,0', '10');
    await flush(); server.pump();
    const b = join(server);
    const h = [...a.doc.entities.keys()][0]!;
    a.doc.modifyEntity(h, (e) => ({ ...e, radius: 20 }) as typeof e);
    b.doc.modifyEntity(h, (e) => ({ ...e, radius: 30 }) as typeof e);
    await flush();
    server.pump();
    expect((server.doc.get(h) as { radius: number }).radius).toBe(20);
    expect((b.doc.get(h) as { radius: number }).radius).toBe(20);
    expect(b.conflicts).toHaveLength(1);
    expect(b.conflicts[0]!.reason).toMatch(/changed by someone else/);
    expect(same(a.doc, server.doc) && same(b.doc, server.doc)).toBe(true);
    // B's undo history for that circle is gone, so UNDO can't overwrite A's change.
    expect(b.doc.undo.canUndo).toBe(false);
  });

  it('rebases local unsent work over remote edits to other objects', async () => {
    const server = new FakeServer();
    const a = join(server), b = join(server);
    a.type('LINE', '0,0', '10,0', '');
    await flush();
    b.type('LINE', '0,5', '10,5', '');
    await flush();
    // Deliver A's batch to the server first, then B's; B hears about A's line while its own is in flight.
    server.pump();
    expect(server.doc.entities.size).toBe(2);
    expect(same(a.doc, server.doc) && same(b.doc, server.doc)).toBe(true);
    expect(a.conflicts.length + b.conflicts.length).toBe(0);
  });

  it('keeps editing offline and catches up after reconnecting without applying anything twice', async () => {
    const server = new FakeServer();
    const a = join(server), b = join(server);
    a.type('LINE', '0,0', '10,0', '');
    await flush();
    // A's message reaches the server, but the ACK is lost with the connection.
    server.handle(a.conn, a.conn.toServer.shift()!);
    a.conn.toClient = [];
    a.conn.drop();
    b.conn.client.receive(b.conn.toClient.shift()!);
    a.type('CIRCLE', '5,5', '2');            // offline edit
    b.type('LINE', '0,9', '10,9', '');        // someone else keeps working
    await flush(); server.pump();
    expect(a.client.online).toBe(false);
    expect(a.client.unsent).toBe(2);         // the un-ACKed line + the circle

    const conn2 = server.connect(a.client);
    a.conn = conn2;
    server.pump();
    expect(server.doc.entities.size).toBe(3);
    expect(same(a.doc, server.doc) && same(b.doc, server.doc)).toBe(true);
    expect(a.client.unsent).toBe(0);
  });

  it('resyncs from a full snapshot after being away too long, keeping unsent work', async () => {
    const server = new FakeServer();
    const a = join(server), b = join(server);
    a.type('LINE', '0,0', '10,0', '');
    await flush(); server.pump();
    a.conn.drop();
    b.type('CIRCLE', '0,0', '3');
    const erased = [...b.doc.entities.keys()][0]!;
    b.doc.deleteEntity(erased);
    await flush(); server.pump();
    a.type('LINE', '0,1', '10,1', '');
    server.minRetainedSeq = server.seq + 1; // the op log was compacted
    a.conn = server.connect(a.client);
    server.pump();
    expect(same(a.doc, server.doc) && same(b.doc, server.doc)).toBe(true);
    expect(server.doc.entities.has(erased)).toBe(false);
    expect(server.doc.entities.size).toBe(2); // the circle + A's offline line
  });

  it('rolls back a rejected batch and anything later that depended on it', async () => {
    const server = new FakeServer();
    const a = join(server), b = join(server);
    a.type('CIRCLE', '0,0', '10');
    await flush(); server.pump();
    const h = [...a.doc.entities.keys()][0]!;
    b.doc.deleteEntity(h);                                        // B erases it
    await flush();
    a.doc.modifyEntity(h, (e) => ({ ...e, radius: 11 }) as typeof e); // A edits it, unaware
    await flush();
    a.doc.modifyEntity(h, (e) => ({ ...e, radius: 12 }) as typeof e); // and again, in a second batch
    await flush();
    // Server takes B first.
    server.handle(b.conn, b.conn.toServer.shift()!);
    server.pump();
    expect(server.doc.entities.has(h)).toBe(false);
    expect(a.doc.entities.has(h)).toBe(false);
    expect(a.client.unsent).toBe(0);
    expect(a.conflicts.reduce((n, c) => n + c.dropped, 0)).toBeGreaterThanOrEqual(2);
  });

  it('asks for a new handle block when half of the current one is used', async () => {
    const server = new FakeServer();
    const a = join(server);
    const sent: ClientMessage[] = [];
    const send = (m: ClientMessage) => { sent.push(m); a.conn.toServer.push(m); };
    a.client.disconnect();
    a.client.connect(send);
    server.pump();
    a.doc.releaseHandleBlock();
    a.doc.useHandleBlock(5 * HANDLE_BLOCK_SIZE, 5 * HANDLE_BLOCK_SIZE + 10);
    a.type('LINE', '0,0', '1,0', '');
    await flush();
    expect(sent.some((m) => m.type === 'HANDLES')).toBe(true);
    server.pump();
    expect(a.doc.handleBlockState().queued).toBe(true);
    for (let i = 0; i < 20; i++) a.doc.addEntity({ type: 'POINT', position: { x: i, y: 0 } });
    expect(parseInt([...a.doc.entities.keys()].at(-1)!, 16)).toBeGreaterThanOrEqual(2 * HANDLE_BLOCK_SIZE);
  });

  it('objects someone else is editing cannot be selected', () => {
    const doc = new CadDocument();
    const e = doc.addEntity({ type: 'POINT', position: { x: 0, y: 0 } });
    doc.foreignLocks.set(e.handle, 'Ayesha');
    expect(doc.isSelectable(e)).toBe(false);
  });

  it('diffToSnapshot turns one drawing into another with valid, ordered ops', () => {
    const a = new CadDocument();
    a.addLayer('OLD');
    a.addEntity({ type: 'POINT', position: { x: 0, y: 0 } }, { layer: 'OLD' });
    const target = new CadDocument();
    target.addLayer('NEW');
    target.addEntity({ type: 'CIRCLE', center: { x: 1, y: 1 }, radius: 2 }, { layer: 'NEW' });
    const ops = diffToSnapshot(a, target.toJSON());
    expect(applyBatch(a, ops).ok).toBe(true);
    expect(same(a, target)).toBe(true);
  });

  it('deepEqual ignores key order and undefined-valued keys', () => {
    expect(deepEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(deepEqual({ a: 1, x: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
  });
});
