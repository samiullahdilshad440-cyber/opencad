import { describe, expect, it } from 'vitest';
import { bucketFor, MemoryRateLimiter, POLICIES } from '../src/infra/ratelimit';

describe('token bucket', () => {
  it('allows the burst, then refills at the sustained rate with exact Retry-After', async () => {
    const rl = new MemoryRateLimiter();
    const b = POLICIES.autosave; // burst 30, 2/s
    const t0 = 1_000_000;
    for (let i = 0; i < 30; i++) expect((await rl.take('k', b, t0)).allowed).toBe(true);
    const denied = await rl.take('k', b, t0);
    expect(denied).toMatchObject({ allowed: false, remaining: 0, retryAfterSec: 1 });
    expect((await rl.take('k', b, t0 + 499)).allowed).toBe(false);
    expect((await rl.take('k', b, t0 + 500)).allowed).toBe(true); // one token after 0.5 s
    expect((await rl.take('k', b, t0 + 500)).allowed).toBe(false);
  });

  it('export policy: 20 per hour after a burst of 5', async () => {
    const rl = new MemoryRateLimiter();
    const b = POLICIES.export;
    for (let i = 0; i < 5; i++) await rl.take('e', b, 0);
    const d = await rl.take('e', b, 0);
    expect(d.allowed).toBe(false);
    expect(d.retryAfterSec).toBe(180); // 3600 / 20
  });

  it('keys are independent; pro tier triples non-auth limits', async () => {
    const rl = new MemoryRateLimiter();
    await rl.take('a', { capacity: 1, refillPerSec: 0.001 }, 0);
    expect((await rl.take('a', { capacity: 1, refillPerSec: 0.001 }, 0)).allowed).toBe(false);
    expect((await rl.take('b', { capacity: 1, refillPerSec: 0.001 }, 0)).allowed).toBe(true);
    expect(bucketFor('export', 'pro').capacity).toBe(15);
    expect(bucketFor('auth', 'pro')).toEqual(POLICIES.auth);
  });
});
