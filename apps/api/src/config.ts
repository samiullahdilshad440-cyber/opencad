import { z } from 'zod';

/** Fail fast on bad configuration instead of at first request. */
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().url().default('postgres://opencad:opencad@localhost:5432/opencad'),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  WEB_ORIGIN: z.string().url().default('http://localhost:5174'),
});
export const config = Env.parse(process.env);
