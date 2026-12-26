import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from './config';
import { createPostgres } from './db/sql';
import { createDeps } from './deps';
import { buildServer } from './server';

/**
 * Entry point for running the API as one serverless function (Vercel).
 * The site rewrites /v1/* here, so the API shares the site's address and
 * sign-in cookies stay same-site. Live collaboration is off in this mode.
 */

const env = process.env;
env.SERVERLESS ??= '1';
env.TRUST_PROXY ??= 'true';
// Vercel names the production address; the API and the site share it.
const site = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined;
if (site) { env.WEB_ORIGIN ??= site; env.API_PUBLIC_URL ??= site; }

/**
 * The token-signing and file-link secrets: taken from the environment when
 * set, otherwise made once and kept in the database, so every instance
 * agrees and nobody has to create and paste them.
 */
const ensureSecrets = async () => {
  const names = ['JWT_ACCESS_SECRET', 'FILE_URL_SECRET'].filter((n) => !env[n] || env[n]!.length < 32);
  if (!names.length || !env.DATABASE_URL) return;
  const sql = await createPostgres(env.DATABASE_URL, env.DATABASE_CA_CERT || undefined, 1);
  try {
    await sql.exec('CREATE TABLE IF NOT EXISTS app_secrets (name text PRIMARY KEY, value text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())');
    for (const name of names) {
      await sql.query('INSERT INTO app_secrets (name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [name, randomBytes(48).toString('base64url')]);
      const { rows } = await sql.query<{ value: string }>('SELECT value FROM app_secrets WHERE name = $1', [name]);
      env[name] = rows[0]!.value;
    }
  } finally { await sql.close(); }
};

const boot = async (): Promise<FastifyInstance> => {
  await ensureSecrets();
  const app = await buildServer(await createDeps(loadConfig()));
  await app.ready();
  return app;
};

let app: Promise<FastifyInstance> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  app ??= boot().catch((err) => { app = undefined; throw err; });
  let server: FastifyInstance;
  try { server = await app; } catch (err) {
    console.error('API failed to start', err);
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' });
    res.end(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'The server is starting up or misconfigured; try again shortly' } }));
    return;
  }
  // The rewrite passes the original path in __p (e.g. /v1?__p=/v1/projects&x=1).
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.searchParams.get('__p');
  if (path !== null && path.startsWith('/')) {
    url.searchParams.delete('__p');
    req.url = path + url.search;
  }
  server.server.emit('request', req, res);
}
