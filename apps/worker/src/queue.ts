import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, type Job, type ConnectionOptions } from 'bullmq';
import { isPermanent, QUEUE_NAME, type JobData, type JobRecord, type JobResult, type JobState } from './jobs';
import { processJob, type ProcessContext } from './processors';

/**
 * Producer-side queue used by the API. `BullJobQueue` is the production path
 * (Redis + separate worker processes); `InlineJobQueue` runs the same
 * processors in-process for local development without Redis and for tests.
 * Both retry transient failures with exponential backoff and never retry
 * permanent ones.
 */
export interface JobQueue {
  readonly kind: 'bullmq' | 'inline';
  add(data: JobData): Promise<string>;
  get(id: string): Promise<JobRecord | null>;
  /** Called on every state/progress change of `id`. Returns an unsubscribe function. */
  watch(id: string, cb: (rec: JobRecord) => void): () => void;
  /** Called once per job when it completes (any job). */
  onCompleted(cb: (rec: JobRecord) => void): void;
  close(): Promise<void>;
}

export interface RetryPolicy { attempts: number; backoffMs: number }
export const DEFAULT_RETRY: RetryPolicy = { attempts: 3, backoffMs: 2000 };

export class InlineJobQueue implements JobQueue {
  readonly kind = 'inline' as const;
  private jobs = new Map<string, JobRecord>();
  private events = new EventEmitter();
  private running = 0;
  private pending: string[] = [];
  private closed = false;

  constructor(
    private ctx: Omit<ProcessContext, 'progress'>,
    private retry: RetryPolicy = DEFAULT_RETRY,
    private concurrency = 2,
  ) { this.events.setMaxListeners(0); }

  async add(data: JobData): Promise<string> {
    const id = randomUUID();
    this.jobs.set(id, { id, data, state: 'queued', progress: 0, attempts: 0, createdAt: Date.now() });
    this.pending.push(id);
    setImmediate(() => this.pump());
    return id;
  }
  async get(id: string) { const j = this.jobs.get(id); return j ? structuredClone(j) : null; }
  watch(id: string, cb: (rec: JobRecord) => void) {
    const fn = (rec: JobRecord) => { if (rec.id === id) cb(rec); };
    this.events.on('change', fn);
    return () => { this.events.off('change', fn); };
  }
  onCompleted(cb: (rec: JobRecord) => void) { this.events.on('completed', cb); }
  async close() { this.closed = true; this.events.removeAllListeners(); }

  /** Test helper: resolves when `id` reaches a terminal state. */
  waitFor(id: string): Promise<JobRecord> {
    return new Promise((resolve) => {
      const check = (rec?: JobRecord) => { if (rec && (rec.state === 'completed' || rec.state === 'failed')) { off(); resolve(structuredClone(rec)); } };
      const off = this.watch(id, check);
      check(this.jobs.get(id));
    });
  }

  private emit(rec: JobRecord) { this.events.emit('change', structuredClone(rec)); }

  private pump() {
    while (!this.closed && this.running < this.concurrency && this.pending.length) {
      const id = this.pending.shift()!;
      this.running++;
      void this.run(id).finally(() => { this.running--; this.pump(); });
    }
  }

  private async run(id: string) {
    const rec = this.jobs.get(id);
    if (!rec) return;
    rec.state = 'active'; rec.attempts++; this.emit(rec);
    try {
      const result = await processJob(rec.data, { ...this.ctx, progress: (p) => { rec.progress = Math.max(rec.progress, Math.min(99, p)); this.emit(rec); } });
      Object.assign(rec, { state: 'completed', progress: 100, result, finishedAt: Date.now() });
      delete rec.error;
      this.emit(rec);
      this.events.emit('completed', structuredClone(rec));
    } catch (err) {
      rec.error = (err as Error).message;
      if (!isPermanent(err) && rec.attempts < this.retry.attempts) {
        rec.state = 'queued'; this.emit(rec);
        const delay = this.retry.backoffMs * 2 ** (rec.attempts - 1);
        setTimeout(() => { this.pending.push(id); this.pump(); }, delay).unref?.();
      } else {
        rec.state = 'failed'; rec.finishedAt = Date.now(); this.emit(rec);
      }
    }
  }
}

const bullState = (s: string): JobState =>
  s === 'completed' ? 'completed' : s === 'failed' ? 'failed' : s === 'active' ? 'active' : 'queued';

const toRecord = async (job: Job<JobData, JobResult>): Promise<JobRecord> => {
  const state = bullState(await job.getState());
  return {
    id: job.id!, data: job.data, state,
    progress: state === 'completed' ? 100 : typeof job.progress === 'number' ? job.progress : 0,
    attempts: job.attemptsMade,
    ...(job.returnvalue && { result: job.returnvalue }),
    ...(job.failedReason && { error: job.failedReason }),
    createdAt: job.timestamp,
    ...(job.finishedOn && { finishedAt: job.finishedOn }),
  };
};

export class BullJobQueue implements JobQueue {
  readonly kind = 'bullmq' as const;
  private queue: Queue<JobData, JobResult>;
  private events: QueueEvents;
  private emitter = new EventEmitter();

  constructor(connection: ConnectionOptions, private retry: RetryPolicy = DEFAULT_RETRY) {
    this.queue = new Queue(QUEUE_NAME, { connection });
    this.events = new QueueEvents(QUEUE_NAME, { connection });
    this.emitter.setMaxListeners(0);
    const fire = async (jobId: string) => {
      const job = await this.queue.getJob(jobId);
      if (!job) return;
      const rec = await toRecord(job);
      this.emitter.emit('change', rec);
      if (rec.state === 'completed') this.emitter.emit('completed', rec);
    };
    for (const ev of ['active', 'progress', 'completed', 'failed', 'waiting'] as const) {
      this.events.on(ev, (args: { jobId: string }) => { void fire(args.jobId).catch(() => {}); });
    }
  }

  async add(data: JobData) {
    const job = await this.queue.add(data.kind, data, {
      jobId: randomUUID(),
      attempts: this.retry.attempts,
      backoff: { type: 'exponential', delay: this.retry.backoffMs },
      removeOnComplete: { age: 24 * 3600, count: 5000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    });
    return job.id!;
  }
  async get(id: string) { const job = await this.queue.getJob(id); return job ? toRecord(job) : null; }
  watch(id: string, cb: (rec: JobRecord) => void) {
    const fn = (rec: JobRecord) => { if (rec.id === id) cb(rec); };
    this.emitter.on('change', fn);
    return () => { this.emitter.off('change', fn); };
  }
  onCompleted(cb: (rec: JobRecord) => void) { this.emitter.on('completed', cb); }
  async close() { await this.events.close(); await this.queue.close(); }
}
