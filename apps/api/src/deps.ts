import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  BullJobQueue, FsStore, HttpDwgConverter, InlineJobQueue, MemoryStore, S3Store, type JobQueue, type ObjectStore,
} from '@opencad/worker';
import type { Config } from './config';
import { migrate } from './db/migrations';
import { Repo } from './db/repo';
import { createPglite, createPostgres, type Sql } from './db/sql';
import { MemoryCache, NullCache, RedisCache, type Cache } from './infra/cache';
import { MemoryRateLimiter, RedisRateLimiter, type RateLimiter } from './infra/ratelimit';

export interface Deps {
  config: Config;
  sql: Sql;
  repo: Repo;
  store: ObjectStore;
  queue: JobQueue;
  limiter: RateLimiter;
  cache: Cache;
  /** For tests: Google sign-in internals can be stubbed. */
  googleFetch?: typeof fetch;
  googleKeys?: import('jose').JWTVerifyGetKey;
  close(): Promise<void>;
}

/**
 * Picks a real backend when it is configured and a local fallback when not.
 * `memory: true` (tests) keeps everything in-process with no files written.
 */
export const createDeps = async (config: Config, opts: { memory?: boolean } = {}): Promise<Deps> => {
  const dataDir = resolve(config.DATA_DIR);
  // Local folders are only for the embedded database and file store (serverless hosts have no writable disk).
  if (!opts.memory && !(config.DATABASE_URL && config.S3_BUCKET)) await mkdir(dataDir, { recursive: true });

  const sql = config.DATABASE_URL ? await createPostgres(config.DATABASE_URL, config.DATABASE_CA_CERT, config.SERVERLESS ? 3 : 10) : await createPglite(opts.memory ? undefined : join(dataDir, 'pg'));
  await migrate(sql);

  const signer = { baseUrl: config.API_PUBLIC_URL, secret: config.fileUrlSecret };
  const store: ObjectStore = config.S3_BUCKET
    ? new S3Store({ endpoint: config.S3_ENDPOINT, region: config.S3_REGION, bucket: config.S3_BUCKET, accessKeyId: config.S3_ACCESS_KEY ?? '', secretAccessKey: config.S3_SECRET_KEY ?? '' })
    : opts.memory ? new MemoryStore(signer) : new FsStore(join(dataDir, 'objects'), signer);

  let redis: import('ioredis').Redis | undefined;
  if (config.REDIS_URL) {
    const { Redis } = await import('ioredis');
    redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: false });
  }
  const dwg = config.DWG_CONVERTER_URL ? new HttpDwgConverter(config.DWG_CONVERTER_URL) : undefined;
  const queue: JobQueue = config.REDIS_URL
    ? new BullJobQueue((() => { const u = new URL(config.REDIS_URL!); return { host: u.hostname, port: Number(u.port || 6379), ...(u.password && { password: decodeURIComponent(u.password) }), ...(u.protocol === 'rediss:' && { tls: {} }) }; })())
    : new InlineJobQueue({ store, dwg }, opts.memory ? { attempts: 2, backoffMs: 10 } : undefined);

  return {
    config, sql, repo: new Repo(sql), store, queue,
    limiter: redis ? new RedisRateLimiter(redis) : new MemoryRateLimiter(),
    cache: redis ? new RedisCache(redis) : config.SERVERLESS ? new NullCache() : new MemoryCache(),
    async close() { await queue.close(); await sql.close(); redis?.disconnect(); },
  };
};
