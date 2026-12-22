import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { loadConfig } from '../src/config';
import { createDeps, type Deps } from '../src/deps';
import { buildServer } from '../src/server';

export const WEB = 'http://web.test';
export const API = 'http://api.test';

export const setup = async (extra: Record<string, string> = {}, patch: Partial<Deps> = {}) => {
  const config = loadConfig({ NODE_ENV: 'test', API_PUBLIC_URL: API, WEB_ORIGIN: WEB, ...extra });
  const deps = Object.assign(await createDeps(config, { memory: true }), patch);
  const app = await buildServer(deps);
  return { app, deps };
};

let ipSeq = 1;
/** Each simulated client gets its own IP so per-IP auth limits don't collide across tests. */
export const nextIp = () => `10.0.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

export interface Client {
  ip: string;
  token: string;
  userId: string;
  email: string;
  cookie: string;
  req(opts: InjectOptions): Promise<LightMyRequestResponse>;
}

export const cookieFrom = (res: LightMyRequestResponse, name = 'oc_rt') => {
  const c = res.cookies.find((x) => x.name === name);
  return c ? `${name}=${c.value}` : '';
};

export const signup = async (app: FastifyInstance, name = 'user'): Promise<Client> => {
  const ip = nextIp();
  const email = `${name}-${ip.replace(/\./g, '-')}@example.com`;
  const res = await app.inject({ method: 'POST', url: '/v1/auth/signup', remoteAddress: ip, payload: { email, password: 'correct horse battery', displayName: name } });
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.statusCode} ${res.body}`);
  const body = res.json();
  const client: Client = {
    ip, email, token: body.accessToken, userId: body.user.id, cookie: cookieFrom(res),
    req: (opts) => app.inject({ remoteAddress: ip, ...opts, headers: { authorization: `Bearer ${client.token}`, ...(opts.headers ?? {}) } }),
  };
  return client;
};

export const tinySnapshot = (n = 2) => ({
  format: 'opencad.document', version: 1, sysvars: { INSUNITS: 4 },
  layers: [{ name: '0', color: { kind: 'aci', index: 7 }, linetype: 'Continuous', lineweight: -3, transparency: 0, on: true, frozen: false, locked: false, plot: true, description: '' }],
  entities: Array.from({ length: n }, (_, i) => ({
    handle: (0x100 + i).toString(16).toUpperCase(), type: 'LINE', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1, transparency: -1, space: 'model',
    start: { x: i * 10, y: 0 }, end: { x: i * 10 + 5, y: 5 },
  })),
});

export const waitJob = async (c: Client, id: string) => {
  for (let i = 0; i < 200; i++) {
    const r = await c.req({ method: 'GET', url: `/v1/jobs/${id}` });
    const j = r.json();
    if (j.state === 'completed' || j.state === 'failed') return j;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error('job timed out');
};
