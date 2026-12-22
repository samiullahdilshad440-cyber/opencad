import { CadDocument, CollabClient, deepEqual, HANDLE_BLOCK_SIZE, type DocumentSnapshot, type ServerMessage } from '@opencad/cad-core';
import { decodeSnapshot } from '@opencad/worker';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Deps } from '../src/deps';
import { LiveHub } from '../src/live/hub';
import { setup, signup, tinySnapshot, WEB, type Client } from './helpers';

let app: FastifyInstance;
let deps: Deps;
let base: string;

beforeAll(async () => {
  ({ app, deps } = await setup({ LIVE_CHECKPOINT_MS: '60000', LIVE_CHECKPOINT_OPS: '1000' }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as { port: number };
  base = `127.0.0.1:${addr.port}`;
});
afterAll(async () => { await app.close(); await deps.close(); });

const until = async (cond: () => boolean, what: string, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

const newProject = async (owner: Client, entities = 2) => {
  const p = (await owner.req({ method: 'POST', url: '/v1/projects', payload: { name: 'Live' } })).json();
  const put = await owner.req({ method: 'PUT', url: `/v1/projects/${p.id}/snapshot`, headers: { 'if-match': `"${p.id}.0"` }, payload: { snapshot: tinySnapshot(entities) } });
  expect(put.statusCode).toBe(200);
  return p.id as string;
};

const ticket = async (c: Client, projectId: string) => {
  const r = await c.req({ method: 'POST', url: `/v1/projects/${projectId}/live-ticket` });
  expect(r.statusCode).toBe(200);
  return r.json().ticket as string;
};

/** A real CollabClient on a real socket, the way the web app uses it. */
const connect = async (c: Client, projectId: string, opts: { seq?: number; doc?: CadDocument; client?: CollabClient } = {}) => {
  let doc = opts.doc, seq = opts.seq;
  if (!doc) {
    const snap = await c.req({ method: 'GET', url: `/v1/projects/${projectId}/snapshot` });
    doc = CadDocument.fromJSON(snap.json() as DocumentSnapshot);
    seq = Number(snap.headers['x-live-seq']);
  }
  const events = { conflicts: [] as { dropped: number; reason: string }[], errors: [] as string[], closed: [] as number[], received: [] as ServerMessage[] };
  const client = opts.client ?? new CollabClient(doc, {
    projectId, seq: seq ?? 0,
    events: { conflict: (x) => events.conflicts.push(x), error: (code) => events.errors.push(code) },
  });
  const ws = new WebSocket(`ws://${base}/v1/projects/${projectId}/live?ticket=${await ticket(c, projectId)}`, { headers: { origin: WEB } });
  ws.on('message', (d) => { const m = JSON.parse(d.toString()) as ServerMessage; events.received.push(m); client.receive(m); });
  ws.on('close', (code) => { events.closed.push(code); client.disconnect(); });
  await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
  client.connect((m) => ws.send(JSON.stringify(m)));
  await until(() => client.online, 'WELCOME');
  return { doc: client.doc, client, ws, events };
};

const ents = (d: CadDocument) => [...d.entities.values()].sort((a, b) => a.handle.localeCompare(b.handle));
const sameEnts = (a: CadDocument, b: CadDocument) => deepEqual(ents(a), ents(b));

describe('live collaboration', () => {
  it('refuses upgrades without a valid one-time ticket or from another origin', async () => {
    const owner = await signup(app, 'gate');
    const id = await newProject(owner);
    const status = (url: string, origin = WEB) => new Promise<number>((res) => {
      const ws = new WebSocket(`ws://${base}${url}`, { headers: { origin } });
      ws.on('unexpected-response', (_req, r) => res(r.statusCode ?? 0));
      ws.on('open', () => { ws.close(); res(101); });
      ws.on('error', () => res(-1));
    });
    expect(await status(`/v1/projects/${id}/live`)).toBe(400);
    expect(await status(`/v1/projects/${id}/live?ticket=${'x'.repeat(32)}`)).toBe(401);
    expect(await status(`/v1/projects/${id}/live?ticket=${await ticket(owner, id)}`, 'https://evil.example')).toBe(403);
    const t = await ticket(owner, id);
    expect(await status(`/v1/projects/${id}/live?ticket=${t}`)).toBe(101);
    expect(await status(`/v1/projects/${id}/live?ticket=${t}`)).toBe(401); // single use
    const stranger = await signup(app, 'stranger');
    expect((await stranger.req({ method: 'POST', url: `/v1/projects/${id}/live-ticket` })).statusCode).toBe(404);
  });

  it('syncs two editors, persists every batch and checkpoints into a revision', async () => {
    const owner = await signup(app, 'owner');
    const ed = await signup(app, 'editor');
    const id = await newProject(owner);
    await owner.req({ method: 'PUT', url: `/v1/projects/${id}/members`, payload: { email: ed.email, role: 'editor' } });
    const a = await connect(owner, id);
    const b = await connect(ed, id);
    expect(a.client.peers.length + b.client.peers.length).toBeGreaterThanOrEqual(3);

    a.doc.addEntity({ type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 });
    const line = [...b.doc.entities.values()][0]!;
    b.doc.modifyEntity(line.handle, (e) => ({ ...e, layer: '0', color: { kind: 'aci', index: 1 } }) as typeof e);
    await until(() => a.client.unsent === 0 && b.client.unsent === 0, 'acks');
    await until(() => a.doc.entities.size === 3 && b.doc.entities.size === 3 && sameEnts(a.doc, b.doc), 'sync');
    // Handles come from separate leased blocks.
    const blocks = new Set([...a.doc.entities.keys()].map((h) => Math.floor(parseInt(h, 16) / HANDLE_BLOCK_SIZE)).filter((x) => x > 0));
    expect(blocks.size).toBe(1);

    // While live, REST saves are refused (they would fork history).
    const put = await owner.req({ method: 'PUT', url: `/v1/projects/${id}/snapshot`, headers: { 'if-match': `"${id}.1"` }, payload: { snapshot: tinySnapshot(1) } });
    expect(put.statusCode).toBe(409);
    expect(put.json().error.code).toBe('LIVE_SESSION');

    // Everyone leaves → the room checkpoints a revision that includes the live edits.
    a.ws.close(); b.ws.close();
    await until(() => !app.live.isLive(id), 'room unload');
    const snap = await owner.req({ method: 'GET', url: `/v1/projects/${id}/snapshot` });
    expect(snap.json().entities).toHaveLength(3);
    expect(Number(snap.headers['x-live-seq'])).toBe(2);
    const revs = (await owner.req({ method: 'GET', url: `/v1/projects/${id}/revisions` })).json().items;
    expect(revs[0].seq).toBe(2);

    // Rejoining starts from that revision with nothing to catch up.
    const c = await connect(owner, id);
    expect(c.doc.entities.size).toBe(3);
    c.ws.close();
  });

  it('first writer wins on the same object; the other is rolled back', async () => {
    const owner = await signup(app, 'race1');
    const ed = await signup(app, 'race2');
    const id = await newProject(owner, 1);
    await owner.req({ method: 'PUT', url: `/v1/projects/${id}/members`, payload: { email: ed.email, role: 'editor' } });
    const a = await connect(owner, id), b = await connect(ed, id);
    const h = [...a.doc.entities.keys()][0]!;
    a.doc.modifyEntity(h, (e) => ({ ...e, color: { kind: 'aci', index: 1 } }) as typeof e);
    b.doc.modifyEntity(h, (e) => ({ ...e, color: { kind: 'aci', index: 5 } }) as typeof e);
    await until(() => a.client.unsent === 0 && b.client.unsent === 0, 'settle');
    await until(() => sameEnts(a.doc, b.doc), 'converge');
    expect(a.events.conflicts.length + b.events.conflicts.length).toBe(1);
    a.ws.close(); b.ws.close();
  });

  it('locks keep others off an object someone is editing', async () => {
    const owner = await signup(app, 'lock1');
    const ed = await signup(app, 'lock2');
    const id = await newProject(owner, 1);
    await owner.req({ method: 'PUT', url: `/v1/projects/${id}/members`, payload: { email: ed.email, role: 'editor' } });
    const a = await connect(owner, id), b = await connect(ed, id);
    const h = [...a.doc.entities.keys()][0]!;
    a.client.acquireLocks([h]);
    await until(() => b.doc.foreignLocks.has(h), 'lock broadcast');
    expect(b.doc.foreignLocks.get(h)).toBe('lock1');
    expect(b.doc.isSelectable(b.doc.get(h)!)).toBe(false);
    b.doc.modifyEntity(h, (e) => ({ ...e, color: { kind: 'aci', index: 3 } }) as typeof e);
    await until(() => b.client.unsent === 0, 'reject');
    expect(b.events.conflicts[0]?.reason).toMatch(/lock1 is editing/);
    a.ws.close();
    await until(() => !b.doc.foreignLocks.has(h), 'locks released on leave');
    b.ws.close();
  });

  it('viewers follow along but cannot change anything', async () => {
    const owner = await signup(app, 'vown');
    const viewer = await signup(app, 'viewer');
    const id = await newProject(owner, 1);
    await owner.req({ method: 'PUT', url: `/v1/projects/${id}/members`, payload: { email: viewer.email, role: 'viewer' } });
    const a = await connect(owner, id), v = await connect(viewer, id);
    expect(v.client.role).toBe('viewer');
    a.doc.addEntity({ type: 'POINT', position: { x: 1, y: 1 } });
    await until(() => v.doc.entities.size === 2, 'viewer receives');
    // A hand-made OPS from a viewer is refused by the server.
    v.ws.send(JSON.stringify({ type: 'OPS', clientSeq: 1, baseSeq: 0, ops: [{ op: 'entity.delete', entity: [...v.doc.entities.values()][0] }] }));
    await until(() => v.events.received.some((m) => m.type === 'REJECT' && m.code === 'READ_ONLY'), 'READ_ONLY');
    a.ws.close(); v.ws.close();
  });

  it('reconnects after a dropped socket without duplicating or losing edits', async () => {
    const owner = await signup(app, 'recon');
    const id = await newProject(owner, 1);
    const a = await connect(owner, id);
    a.doc.addEntity({ type: 'POINT', position: { x: 0, y: 0 } });
    a.client.flush();
    a.ws.terminate(); // the ACK may never arrive
    await until(() => !a.client.online, 'offline');
    a.doc.addEntity({ type: 'POINT', position: { x: 2, y: 0 } }); // offline edit
    expect(a.client.unsent).toBeGreaterThanOrEqual(1);
    const again = await connect(owner, id, { client: a.client });
    await until(() => again.client.unsent === 0, 'resent');
    again.ws.close();
    await until(() => !app.live.isLive(id), 'unload');
    const snap = (await owner.req({ method: 'GET', url: `/v1/projects/${id}/snapshot` })).json();
    expect(snap.entities).toHaveLength(3);
  });

  it('removing someone from the project disconnects them', async () => {
    const owner = await signup(app, 'kown');
    const ed = await signup(app, 'kicked');
    const id = await newProject(owner, 1);
    await owner.req({ method: 'PUT', url: `/v1/projects/${id}/members`, payload: { email: ed.email, role: 'editor' } });
    const b = await connect(ed, id);
    await owner.req({ method: 'DELETE', url: `/v1/projects/${id}/members/${ed.userId}` });
    await until(() => b.events.closed.length > 0, 'kick');
    expect(b.events.closed[0]).toBe(4403);
  });

  it('answers malformed messages with an error instead of crashing', async () => {
    const owner = await signup(app, 'bad');
    const id = await newProject(owner, 1);
    const a = await connect(owner, id);
    a.ws.send('not json');
    a.ws.send(JSON.stringify({ type: 'OPS', clientSeq: 1, baseSeq: 0, ops: [{ op: 'entity.create', entity: { handle: 'zz', type: 'LINE' } }] }));
    await until(() => a.events.errors.filter((e) => e === 'BAD_MESSAGE').length === 2, 'errors');
    expect(a.client.online).toBe(true);
    a.ws.close();
  });

  it('saves a burst of edits as a group; a failed write undoes and rejects the whole group', async () => {
    const owner = await signup(app, 'group1');
    const ed = await signup(app, 'group2');
    const id = await newProject(owner, 1);
    await owner.req({ method: 'PUT', url: `/v1/projects/${id}/members`, payload: { email: ed.email, role: 'editor' } });
    const a = await connect(owner, id), b = await connect(ed, id);
    const before = (await deps.repo.liveState(id))!.live_seq;

    // 30 quick edits are each acknowledged in order and reach the other editor.
    for (let i = 0; i < 30; i++) { a.doc.addEntity({ type: 'POINT', position: { x: i, y: 0 } }); a.client.flush(); }
    await until(() => a.client.unsent === 0, 'burst acked');
    await until(() => b.doc.entities.size === 31, 'burst arrives');
    expect((await deps.repo.liveState(id))!.live_seq).toBe(before + 30);
    const acks = a.events.received.filter((m) => m.type === 'ACK').map((m) => (m as { seq: number }).seq);
    expect(acks).toEqual([...acks].sort((x, y) => x - y));

    // The database refuses the next write: every edit waiting in that group is undone everywhere.
    const append = deps.repo.appendLiveOps.bind(deps.repo);
    let failed = 0;
    deps.repo.appendLiveOps = async (...args) => { if (!failed++) { await new Promise((r) => setTimeout(r, 50)); throw new Error('disk full'); } return append(...args); };
    try {
      for (let i = 0; i < 5; i++) { a.doc.addEntity({ type: 'POINT', position: { x: i, y: 9 } }); a.client.flush(); }
      await until(() => a.client.unsent === 0, 'failed group settles');
      expect(a.doc.entities.size).toBe(31);
      expect(a.events.received.some((m) => m.type === 'REJECT' && m.code === 'STORAGE')).toBe(true);
      expect((await deps.repo.liveState(id))!.live_seq).toBe(before + 30);
      // The room is still consistent: the next edit is saved with the next seq.
      a.doc.addEntity({ type: 'POINT', position: { x: 0, y: 99 } });
      await until(() => a.client.unsent === 0 && b.doc.entities.size === 32, 'recovered');
      expect((await deps.repo.liveState(id))!.live_seq).toBe(before + 31);
      expect(sameEnts(a.doc, b.doc)).toBe(true);
    } finally {
      deps.repo.appendLiveOps = append;
    }
    a.ws.close(); b.ws.close();
  });

  it('folds live ops left by a crash into a revision on the next start', async () => {
    const owner = await signup(app, 'crash');
    const id = await newProject(owner, 1);
    const a = await connect(owner, id);
    a.doc.addEntity({ type: 'POINT', position: { x: 9, y: 9 } });
    await until(() => a.client.unsent === 0, 'acked');
    // Simulate a fresh process over the same database (the old room never checkpointed).
    const hub = new LiveHub(deps, { checkpointMs: 60_000, checkpointOps: 1000, maxCatchUp: 5000 });
    await hub.recover({ warn: () => {} });
    const st = await deps.repo.liveState(id);
    expect(st!.head_live_seq).toBe(st!.live_seq);
    const rev = await deps.repo.revision(id, st!.head_revision);
    const snap = decodeSnapshot((await deps.store.get(rev!.snapshot_key!))!) as DocumentSnapshot;
    expect(snap.entities).toHaveLength(2);
    a.ws.close();
  });
});
