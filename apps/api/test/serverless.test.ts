import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, signup, tinySnapshot, type Client } from './helpers';

/** SERVERLESS=1 (the API as a Vercel function): no live sockets, jobs finish inside the request. */
describe('serverless mode', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let owner: Client;
  let pid: string;
  beforeAll(async () => {
    ctx = await setup({ SERVERLESS: '1' });
    owner = await signup(ctx.app, 'owner');
    pid = (await owner.req({ method: 'POST', url: '/v1/projects', payload: { name: 'Plan', units: 'mm' } })).json().id;
    const saved = await owner.req({ method: 'PUT', url: `/v1/projects/${pid}/snapshot`, headers: { 'if-match': `"${pid}.0"` }, payload: { snapshot: tinySnapshot(2) } });
    expect(saved.statusCode).toBe(200);
  });
  afterAll(async () => { await ctx.app.close(); await ctx.deps.close(); });

  it('returns a finished export in the first response', async () => {
    const r = await owner.req({ method: 'POST', url: '/v1/exports', payload: { projectId: pid, format: 'dxf' } });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ state: 'completed', progress: 100, filename: 'Plan.dxf' });
    expect(r.json().resultUrl).toBeTruthy();
  });

  it('has no live-collaboration endpoints', async () => {
    const r = await owner.req({ method: 'POST', url: `/v1/projects/${pid}/live-ticket` });
    expect(r.statusCode).toBe(404);
  });

  it('does not cache project data between requests', () => {
    expect(ctx.deps.cache.constructor.name).toBe('NullCache');
  });
});
