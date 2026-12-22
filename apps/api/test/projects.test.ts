import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, signup, tinySnapshot, waitJob, type Client } from './helpers';

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx;
let owner: Client, editor: Client, viewer: Client, stranger: Client;
let pid: string;

beforeAll(async () => {
  ctx = await setup();
  [owner, editor, viewer, stranger] = await Promise.all(['owner', 'editor', 'viewer', 'stranger'].map((n) => signup(ctx.app, n)));
});
afterAll(async () => { await ctx.app.close(); await ctx.deps.close(); });

const save = (c: Client, ifMatch: string | undefined, snapshot: unknown = tinySnapshot(), label?: string) =>
  c.req({ method: 'PUT', url: `/v1/projects/${pid}/snapshot`, headers: ifMatch ? { 'if-match': ifMatch } : {}, payload: { snapshot, ...(label && { label }) } });

describe('projects and RBAC', () => {
  it('creates, lists and sanitizes', async () => {
    const r = await owner.req({ method: 'POST', url: '/v1/projects', payload: { name: '  Floor plan‮ ', units: 'mm' } });
    expect(r.statusCode).toBe(201);
    pid = r.json().id;
    expect(r.json()).toMatchObject({ name: 'Floor plan', role: 'owner', headRevision: 0 });
    expect(r.headers.location).toBe(`/v1/projects/${pid}`);
    const list = await owner.req({ method: 'GET', url: '/v1/projects' });
    expect(list.json().items.map((p: { id: string }) => p.id)).toContain(pid);
    expect((await owner.req({ method: 'POST', url: '/v1/projects', payload: { name: '', units: 'parsecs' } })).statusCode).toBe(400);
    expect((await owner.req({ method: 'POST', url: '/v1/projects', headers: { authorization: '' }, payload: { name: 'x' } })).statusCode).toBe(401);
  });

  it('shares with roles; only the owner manages members', async () => {
    expect((await owner.req({ method: 'PUT', url: `/v1/projects/${pid}/members`, payload: { email: editor.email, role: 'editor' } })).statusCode).toBe(200);
    expect((await owner.req({ method: 'PUT', url: `/v1/projects/${pid}/members`, payload: { email: viewer.email, role: 'viewer' } })).statusCode).toBe(200);
    expect((await owner.req({ method: 'PUT', url: `/v1/projects/${pid}/members`, payload: { email: 'nobody@example.com', role: 'viewer' } })).statusCode).toBe(404);
    expect((await owner.req({ method: 'PUT', url: `/v1/projects/${pid}/members`, payload: { email: viewer.email, role: 'owner' } })).statusCode).toBe(400);
    expect((await editor.req({ method: 'PUT', url: `/v1/projects/${pid}/members`, payload: { email: stranger.email, role: 'editor' } })).statusCode).toBe(403);
    const members = (await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/members` })).json().items;
    expect(members.map((m: { role: string }) => m.role).sort()).toEqual(['editor', 'owner', 'viewer']);
  });

  it('hides projects from non-members (404, not 403)', async () => {
    expect((await stranger.req({ method: 'GET', url: `/v1/projects/${pid}` })).statusCode).toBe(404);
    expect((await stranger.req({ method: 'GET', url: `/v1/projects/${pid}/snapshot` })).statusCode).toBe(404);
    expect((await stranger.req({ method: 'GET', url: '/v1/projects/not-a-uuid' })).statusCode).toBe(400);
  });

  it('enforces the role matrix', async () => {
    expect((await viewer.req({ method: 'PATCH', url: `/v1/projects/${pid}`, payload: { name: 'Hacked' } })).statusCode).toBe(403);
    expect((await editor.req({ method: 'PATCH', url: `/v1/projects/${pid}`, payload: { name: 'Floor plan v2' } })).json().name).toBe('Floor plan v2');
    expect((await editor.req({ method: 'DELETE', url: `/v1/projects/${pid}` })).statusCode).toBe(403);
    expect((await viewer.req({ method: 'GET', url: `/v1/projects/${pid}` })).json().role).toBe('viewer');
  });
});

describe('snapshots and revisions', () => {
  it('requires If-Match, then saves revision 1', async () => {
    expect((await save(owner, undefined)).statusCode).toBe(428);
    expect((await save(viewer, `"${pid}.0"`)).statusCode).toBe(403);
    const r = await save(owner, `"${pid}.0"`, tinySnapshot(3), 'First draft');
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe(`"${pid}.1"`);
    expect(r.json().headRevision).toBe(1);
  });

  it('rejects stale writes with 412 and the current ETag', async () => {
    const ok = await save(editor, `"${pid}.1"`, tinySnapshot(4));
    expect(ok.statusCode).toBe(200);
    const stale = await save(owner, `"${pid}.1"`, tinySnapshot(5));
    expect(stale.statusCode).toBe(412);
    expect(stale.headers.etag).toBe(`"${pid}.2"`);
    expect(stale.json().error.details.headRevision).toBe(2);
  });

  it('validates the drawing schema', async () => {
    const bad = await save(owner, `"${pid}.2"`, { format: 'opencad.document', version: 1, sysvars: {}, layers: [], entities: [{ type: 'LINE', handle: '1' }] });
    expect(bad.statusCode).toBe(400);
  });

  it('serves the head with ETag / If-None-Match and gzip', async () => {
    const r = await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/snapshot` });
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe(`"${pid}.2"`);
    expect(r.json().entities).toHaveLength(4);
    const again = await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/snapshot`, headers: { 'if-none-match': `"${pid}.2"` } });
    expect(again.statusCode).toBe(304);
    const gz = await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/snapshot`, headers: { 'accept-encoding': 'gzip, br' } });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(gz.rawPayload).toString()).entities).toHaveLength(4);
  });

  it('lists revisions with authors and labels, and fetches old ones', async () => {
    const list = (await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/revisions` })).json().items;
    expect(list.map((r: { seq: number }) => r.seq)).toEqual([2, 1]);
    expect(list[1]).toMatchObject({ label: 'First draft', author: 'owner', entities: 3 });
    const old = await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/revisions/1/snapshot` });
    expect(old.json().entities).toHaveLength(3);
    expect((await viewer.req({ method: 'GET', url: `/v1/projects/${pid}/revisions/99/snapshot` })).statusCode).toBe(404);
  });

  it('autosave allows a burst of 30, then 429 with Retry-After', async () => {
    const u = await signup(ctx.app, 'saver');
    const p = (await u.req({ method: 'POST', url: '/v1/projects', payload: { name: 'Busy' } })).json().id;
    let head = 0, last;
    // Tokens refill at 2/s while we send, so allow a few extra before the 429.
    for (let i = 0; i < 60; i++) {
      last = await u.req({ method: 'PUT', url: `/v1/projects/${p}/snapshot`, headers: { 'if-match': `"${p}.${head}"` }, payload: { snapshot: tinySnapshot(1) } });
      if (last.statusCode !== 200) break;
      head++;
    }
    expect(head).toBeGreaterThanOrEqual(30);
    expect(last!.statusCode).toBe(429);
    expect(Number(last!.headers['retry-after'])).toBe(1);
  });
});

describe('exports', () => {
  it('runs a DXF export job and serves it through a signed link', async () => {
    const r = await viewer.req({ method: 'POST', url: '/v1/exports', payload: { projectId: pid, format: 'dxf' } });
    expect(r.statusCode).toBe(202);
    const job = await waitJob(viewer, r.json().id);
    expect(job).toMatchObject({ state: 'completed', progress: 100, filename: 'Floor plan v2.dxf' });
    const url = new URL(job.resultUrl);
    const file = await ctx.app.inject({ method: 'GET', url: url.pathname + url.search });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-disposition']).toBe('attachment; filename="Floor plan v2.dxf"');
    expect(file.headers['content-security-policy']).toContain('sandbox');
    expect(file.body).toContain('AC1009');

    url.searchParams.set('name', 'evil.html');
    expect((await ctx.app.inject({ method: 'GET', url: url.pathname + url.search })).statusCode).toBe(403);
  });

  it('streams job status over SSE', async () => {
    const r = await owner.req({ method: 'POST', url: '/v1/exports', payload: { projectId: pid, format: 'pdf', paper: 'A4' } });
    const sse = await owner.req({ method: 'GET', url: `/v1/jobs/${r.json().id}/events` });
    expect(sse.headers['content-type']).toContain('text/event-stream');
    const events = sse.body.split('\n\n').filter((b) => b.startsWith('event: status')).map((b) => JSON.parse(b.split('data: ')[1]!));
    expect(events.at(-1)).toMatchObject({ state: 'completed', filename: 'Floor plan v2.pdf' });
  });

  it('keeps jobs private, refuses empty projects and disabled DWG', async () => {
    const r = await owner.req({ method: 'POST', url: '/v1/exports', payload: { projectId: pid, format: 'svg' } });
    expect((await stranger.req({ method: 'GET', url: `/v1/jobs/${r.json().id}` })).statusCode).toBe(404);
    expect((await stranger.req({ method: 'POST', url: '/v1/exports', payload: { projectId: pid, format: 'svg' } })).statusCode).toBe(404);
    expect((await owner.req({ method: 'POST', url: '/v1/exports', payload: { projectId: pid, format: 'dwg' } })).statusCode).toBe(501);
    const empty = (await owner.req({ method: 'POST', url: '/v1/projects', payload: { name: 'Empty' } })).json().id;
    expect((await owner.req({ method: 'POST', url: '/v1/exports', payload: { projectId: empty, format: 'pdf' } })).statusCode).toBe(409);
  });

  it('export limit: burst 5 per user, then 429', async () => {
    const u = await signup(ctx.app, 'exporter');
    const p = (await u.req({ method: 'POST', url: '/v1/projects', payload: { name: 'E' } })).json().id;
    await u.req({ method: 'PUT', url: `/v1/projects/${p}/snapshot`, headers: { 'if-match': `"${p}.0"` }, payload: { snapshot: tinySnapshot(1) } });
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await u.req({ method: 'POST', url: '/v1/exports', payload: { projectId: p, format: 'svg' } })).statusCode);
    expect(codes).toEqual([202, 202, 202, 202, 202, 429]);
  });
});

describe('imports', () => {
  const upload = (c: Client, filename: string, body: Buffer, type = 'application/octet-stream') =>
    c.req({ method: 'POST', url: `/v1/imports?filename=${encodeURIComponent(filename)}`, headers: { 'content-type': type }, payload: body });

  it('imports a DXF into a new project with revision 1', async () => {
    const u = await signup(ctx.app, 'importer');
    const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', 'Walls', '10', '0', '20', '0', '11', '10', '21', '0', '0', 'CIRCLE', '8', '0', '10', '5', '20', '5', '40', '2', '0', 'INSERT', '8', '0', '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n');
    const r = await upload(u, 'site plan.dxf', Buffer.from(dxf));
    expect(r.statusCode).toBe(202);
    const job = await waitJob(u, r.json().id);
    expect(job).toMatchObject({ state: 'completed', stats: { LINE: 1, CIRCLE: 1 } });
    expect(job.warnings[0]).toMatch(/block references/);
    const p = (await u.req({ method: 'GET', url: `/v1/projects/${job.projectId}` })).json();
    expect(p).toMatchObject({ name: 'site plan', headRevision: 1, role: 'owner' });
    const snap = (await u.req({ method: 'GET', url: `/v1/projects/${job.projectId}/snapshot` })).json();
    expect(snap.layers.map((l: { name: string }) => l.name)).toContain('Walls');
    const revs = (await u.req({ method: 'GET', url: `/v1/projects/${job.projectId}/revisions` })).json().items;
    expect(revs).toHaveLength(1);
    expect(revs[0].label).toBe('Imported site plan.dxf');
  });

  it('sniffs content instead of trusting names and types', async () => {
    const u = await signup(ctx.app, 'sniff');
    expect((await upload(u, 'evil.dxf', Buffer.from('<html><script>alert(1)</script>'))).statusCode).toBe(415);
    expect((await upload(u, 'bin.dxf', Buffer.from('AutoCAD Binary DXF\r\n\x1a\x00'))).statusCode).toBe(415);
    expect((await upload(u, 'x.dxf', Buffer.from('0\nSECTION\n'), 'text/html')).statusCode).toBe(415);
    expect((await upload(u, 'empty.dxf', Buffer.alloc(0))).statusCode).toBe(400);
    expect((await upload(u, 'drawing.dwg', Buffer.from('AC1032\0\0\0\0'))).statusCode).toBe(501);
  });

  it('rejects oversized uploads (413) and zip bombs (job fails safely)', async () => {
    const u = await signup(ctx.app, 'bomb');
    const big = await upload(u, 'big.dxf', Buffer.alloc(51 * 1024 * 1024, 0x20));
    expect(big.statusCode).toBe(413);
    // 300 concatenated gzip members of 1 MB each: ~300 KB on the wire, 300 MB inflated.
    const member = gzipSync(Buffer.alloc(1024 * 1024, 0x20), { level: 9 });
    const bomb = Buffer.concat(Array.from({ length: 300 }, () => member));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const r = await upload(u, 'bomb.dxf.gz', bomb);
    expect(r.statusCode).toBe(202);
    const job = await waitJob(u, r.json().id);
    expect(job.state).toBe('failed');
    expect(job.error).toMatch(/exceeds|Decompressed/);
  }, 30_000);
});

describe('deletion', () => {
  it('owner deletes the project and its stored snapshots', async () => {
    const before = [...(ctx.deps.store as unknown as { objects: Map<string, unknown> }).objects.keys()].filter((k) => k.startsWith(`projects/${pid}/`));
    expect(before.length).toBeGreaterThan(0);
    expect((await owner.req({ method: 'DELETE', url: `/v1/projects/${pid}` })).statusCode).toBe(204);
    const after = [...(ctx.deps.store as unknown as { objects: Map<string, unknown> }).objects.keys()].filter((k) => k.startsWith(`projects/${pid}/`));
    expect(after).toEqual([]);
    expect((await editor.req({ method: 'GET', url: `/v1/projects/${pid}` })).statusCode).toBe(404);
  });
});
