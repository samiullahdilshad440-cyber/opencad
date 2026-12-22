import type { Redis } from 'ioredis';

/**
 * Token bucket: `capacity` is the burst allowance and tokens refill at
 * `refillPerSec`. A request costs one token. This gives
 * a smooth sustained rate with bursts (e.g. autosave after a flurry of edits)
 * and an exact Retry-After.
 */
export interface Bucket { capacity: number; refillPerSec: number }
export interface Decision { allowed: boolean; remaining: number; retryAfterSec: number; limit: number }

export interface RateLimiter {
  take(key: string, bucket: Bucket, now?: number): Promise<Decision>;
}

const decide = (tokens: number, b: Bucket): Decision =>
  tokens >= 1
    ? { allowed: true, remaining: Math.floor(tokens - 1), retryAfterSec: 0, limit: b.capacity }
    : { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((1 - tokens) / b.refillPerSec)), limit: b.capacity };

export class MemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, { tokens: number; ts: number }>();
  async take(key: string, b: Bucket, now = Date.now()): Promise<Decision> {
    if (this.buckets.size > 100_000) this.sweep(now);
    const s = this.buckets.get(key) ?? { tokens: b.capacity, ts: now };
    s.tokens = Math.min(b.capacity, s.tokens + ((now - s.ts) / 1000) * b.refillPerSec);
    s.ts = now;
    const d = decide(s.tokens, b);
    if (d.allowed) s.tokens -= 1;
    this.buckets.set(key, s);
    return d;
  }
  private sweep(now: number) { for (const [k, v] of this.buckets) if (now - v.ts > 3_600_000) this.buckets.delete(k); }
}

/** Atomic token bucket in Redis (one round trip, safe across API replicas). */
const LUA = `
local cap = tonumber(ARGV[1]); local rate = tonumber(ARGV[2]); local now = tonumber(ARGV[3])
local s = redis.call('HMGET', KEYS[1], 't', 'ts')
local tokens = tonumber(s[1]) or cap
local ts = tonumber(s[2]) or now
tokens = math.min(cap, tokens + math.max(0, now - ts) / 1000 * rate)
local allowed = 0
if tokens >= 1 then tokens = tokens - 1; allowed = 1 end
redis.call('HSET', KEYS[1], 't', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], math.ceil(cap / rate * 1000) + 1000)
return {allowed, tostring(tokens)}
`;

export class RedisRateLimiter implements RateLimiter {
  constructor(private redis: Redis, private prefix = 'rl:') {}
  async take(key: string, b: Bucket, now = Date.now()): Promise<Decision> {
    const [allowed, tokensStr] = (await this.redis.eval(LUA, 1, this.prefix + key, b.capacity, b.refillPerSec, now)) as [number, string];
    const tokens = Number(tokensStr);
    return allowed === 1
      ? { allowed: true, remaining: Math.floor(tokens), retryAfterSec: 0, limit: b.capacity }
      : decide(tokens, b);
  }
}

export type Tier = 'free' | 'pro';
export type Policy = 'auth' | 'export' | 'import' | 'autosave' | 'default' | 'public';

/** Buckets per policy; authenticated pro users get 3× on everything except auth. */
export const POLICIES: Record<Policy, Bucket> = {
  auth: { capacity: 10, refillPerSec: 10 / 60 },          // 10 / min per IP
  export: { capacity: 5, refillPerSec: 20 / 3600 },       // burst 5, 20 / hour
  import: { capacity: 5, refillPerSec: 20 / 3600 },
  autosave: { capacity: 30, refillPerSec: 120 / 60 },     // burst 30, 120 / min
  default: { capacity: 100, refillPerSec: 300 / 60 },     // burst 100, 300 / min
  public: { capacity: 20, refillPerSec: 30 / 60 },        // unauthenticated reads (signed files)
};

/** `scale` (RATE_LIMIT_SCALE) multiplies every bucket — for load-test environments, never below 1. */
export const bucketFor = (policy: Policy, tier: Tier | undefined, scale = 1): Bucket => {
  const b = POLICIES[policy];
  const k = (tier === 'pro' && policy !== 'auth' ? 3 : 1) * Math.max(1, scale);
  return k === 1 ? b : { capacity: b.capacity * k, refillPerSec: b.refillPerSec * k };
};
