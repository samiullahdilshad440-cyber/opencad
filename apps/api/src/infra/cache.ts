import type { Redis } from 'ioredis';

/** Small JSON cache for hot metadata (project rows, membership roles). */
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSec: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
}

/** No caching: for serverless instances, which can't tell each other when something changes. */
export class NullCache implements Cache {
  async get<T>(_key: string): Promise<T | undefined> { return undefined; }
  async set() { /* not cached */ }
  async del() { /* nothing cached */ }
}

export class MemoryCache implements Cache {
  private m = new Map<string, { v: string; exp: number }>();
  async get<T>(key: string) {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.m.delete(key); return undefined; }
    return JSON.parse(e.v) as T;
  }
  async set(key: string, value: unknown, ttlSec: number) {
    if (this.m.size > 50_000) this.m.clear();
    this.m.set(key, { v: JSON.stringify(value), exp: Date.now() + ttlSec * 1000 });
  }
  async del(...keys: string[]) { for (const k of keys) this.m.delete(k); }
}

export class RedisCache implements Cache {
  constructor(private redis: Redis, private prefix = 'c:') {}
  async get<T>(key: string) { const v = await this.redis.get(this.prefix + key); return v === null ? undefined : (JSON.parse(v) as T); }
  async set(key: string, value: unknown, ttlSec: number) { await this.redis.set(this.prefix + key, JSON.stringify(value), 'EX', ttlSec); }
  async del(...keys: string[]) { if (keys.length) await this.redis.del(...keys.map((k) => this.prefix + k)); }
}
