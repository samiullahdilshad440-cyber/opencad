import { Worker, UnrecoverableError } from 'bullmq';
import { HttpDwgConverter } from './dwg';
import { isPermanent, QUEUE_NAME, type JobData, type JobResult } from './jobs';
import { processJob } from './processors';
import { S3Store } from './storage';

/**
 * Standalone BullMQ worker process: `pnpm --filter @opencad/worker start`.
 * Scale horizontally by running more of these; BullMQ handles locking,
 * retries (attempts/backoff are set by the producer) and stalled-job recovery.
 */
const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing environment variable ${k}`);
  return v;
};

const redis = new URL(env('REDIS_URL', 'redis://localhost:6379'));
const connection = {
  host: redis.hostname, port: Number(redis.port || 6379),
  ...(redis.password && { password: decodeURIComponent(redis.password) }),
  ...(redis.username && { username: decodeURIComponent(redis.username) }),
  ...(redis.protocol === 'rediss:' && { tls: {} }),
  maxRetriesPerRequest: null,
};
const store = new S3Store({
  endpoint: process.env.S3_ENDPOINT || undefined, region: process.env.S3_REGION,
  bucket: env('S3_BUCKET'), accessKeyId: env('S3_ACCESS_KEY'), secretAccessKey: env('S3_SECRET_KEY'),
});
const dwg = process.env.DWG_CONVERTER_URL ? new HttpDwgConverter(process.env.DWG_CONVERTER_URL) : undefined;

const worker = new Worker<JobData, JobResult>(QUEUE_NAME, async (job) => {
  try {
    return await processJob(job.data, { store, dwg, progress: (p) => job.updateProgress(p) });
  } catch (err) {
    if (isPermanent(err)) throw new UnrecoverableError((err as Error).message);
    throw err;
  }
}, { connection, concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4) });

worker.on('failed', (job, err) => console.warn(`[worker] ${job?.name} ${job?.id} failed: ${err.message}`));
worker.on('completed', (job) => console.info(`[worker] ${job.name} ${job.id} done`));
console.info(`[worker] listening on "${QUEUE_NAME}" (dwg converter: ${dwg ? 'on' : 'off'})`);

const shutdown = async () => { await worker.close(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
