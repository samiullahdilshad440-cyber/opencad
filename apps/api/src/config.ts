import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const optionalUrl = z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional());
const optionalStr = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

/**
 * Every external dependency is optional in development: without DATABASE_URL
 * the API runs on embedded Postgres (PGlite), without REDIS_URL on in-memory
 * rate limits + an in-process job runner, without S3_BUCKET on local disk.
 * Production refuses to start without real secrets.
 */
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  /** Public base URL of the API (signed links, OAuth callback). Dev default: the web origin, via the Vite proxy. */
  API_PUBLIC_URL: optionalUrl,
  WEB_ORIGIN: z.string().url().default('http://localhost:5174'),
  DATABASE_URL: optionalUrl,
  REDIS_URL: optionalUrl,
  DATA_DIR: z.string().default('.data'),
  S3_ENDPOINT: optionalUrl,
  S3_REGION: optionalStr,
  S3_BUCKET: optionalStr,
  S3_ACCESS_KEY: optionalStr,
  S3_SECRET_KEY: optionalStr,
  JWT_ACCESS_SECRET: optionalStr,
  FILE_URL_SECRET: optionalStr,
  GOOGLE_CLIENT_ID: optionalStr,
  GOOGLE_CLIENT_SECRET: optionalStr,
  DWG_CONVERTER_URL: optionalUrl,
  TRUST_PROXY: z.preprocess((v) => v === 'true' || v === '1', z.boolean()).default(false),
});

export type Config = Omit<z.infer<typeof Env>, 'API_PUBLIC_URL'> & { API_PUBLIC_URL: string; jwtSecret: string; fileUrlSecret: string; secureCookies: boolean };

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const c = Env.parse(env);
  const prod = c.NODE_ENV === 'production';
  const secret = (v: string | undefined, name: string) => {
    if (v && v.length >= 32) return v;
    if (prod) throw new Error(`${name} must be set to at least 32 characters in production`);
    return randomBytes(32).toString('base64url');
  };
  if (prod && (!c.DATABASE_URL || !c.REDIS_URL || !c.S3_BUCKET)) throw new Error('DATABASE_URL, REDIS_URL and S3_BUCKET are required in production');
  const publicUrl = c.API_PUBLIC_URL ?? (prod ? `http://localhost:${c.API_PORT}` : c.WEB_ORIGIN);
  return {
    ...c,
    API_PUBLIC_URL: publicUrl,
    jwtSecret: secret(c.JWT_ACCESS_SECRET, 'JWT_ACCESS_SECRET'),
    fileUrlSecret: secret(c.FILE_URL_SECRET, 'FILE_URL_SECRET'),
    secureCookies: publicUrl.startsWith('https:'),
  };
};
