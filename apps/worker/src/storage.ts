import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Object storage for snapshots, uploads and export results. Production uses
 * S3/MinIO with presigned URLs; local development and tests use the
 * filesystem (or memory) with HMAC-signed URLs served by the API's
 * /v1/files route — the same contract either way.
 */
export interface ObjectStore {
  readonly kind: 's3' | 'fs' | 'memory';
  put(key: string, body: Uint8Array | string, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  /** Time-limited download URL. `filename` sets Content-Disposition. */
  signedUrl(key: string, ttlSeconds: number, filename?: string): Promise<string>;
}

const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,511}$/;
export const assertKey = (key: string) => {
  if (!SAFE_KEY.test(key) || key.includes('..') || key.includes('//')) throw new Error(`Invalid object key: ${key}`);
};

const toBytes = (b: Uint8Array | string) => (typeof b === 'string' ? new TextEncoder().encode(b) : b);

// ─── Local signed URLs ─────────────────────────────────────────────────────

export interface LocalUrlSigner { baseUrl: string; secret: string }

const sig = (secret: string, key: string, exp: number, filename: string) =>
  createHmac('sha256', secret).update(`${key}\n${exp}\n${filename}`).digest('base64url');

export const signLocalUrl = (s: LocalUrlSigner, key: string, ttlSeconds: number, filename = '', now = Date.now()): string => {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const q = new URLSearchParams({ exp: String(exp), sig: sig(s.secret, key, exp, filename) });
  if (filename) q.set('name', filename);
  return `${s.baseUrl.replace(/\/$/, '')}/v1/files/${key}?${q}`;
};

/** Returns the filename (possibly '') when valid, null when the signature or expiry is bad. */
export const verifyLocalUrl = (secret: string, key: string, exp: string, signature: string, filename = '', now = Date.now()): string | null => {
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < now) return null;
  const want = Buffer.from(sig(secret, key, e, filename));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got) ? filename : null;
};

export class MemoryStore implements ObjectStore {
  readonly kind = 'memory' as const;
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  constructor(private signer: LocalUrlSigner) {}
  async put(key: string, body: Uint8Array | string, contentType: string) { assertKey(key); this.objects.set(key, { body: toBytes(body), contentType }); }
  async get(key: string) { assertKey(key); return this.objects.get(key)?.body ?? null; }
  async delete(key: string) { this.objects.delete(key); }
  async signedUrl(key: string, ttl: number, filename?: string) { return signLocalUrl(this.signer, key, ttl, filename); }
}

export class FsStore implements ObjectStore {
  readonly kind = 'fs' as const;
  constructor(private root: string, private signer: LocalUrlSigner) {}
  private path(key: string) {
    assertKey(key);
    const p = normalize(join(this.root, key));
    if (!p.startsWith(normalize(this.root))) throw new Error('Path escapes storage root');
    return p;
  }
  async put(key: string, body: Uint8Array | string) { const p = this.path(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, toBytes(body)); }
  async get(key: string) { try { return new Uint8Array(await readFile(this.path(key))); } catch { return null; } }
  async delete(key: string) { await rm(this.path(key), { force: true }); }
  async signedUrl(key: string, ttl: number, filename?: string) { return signLocalUrl(this.signer, key, ttl, filename); }
}

export interface S3Config { endpoint?: string; region?: string; bucket: string; accessKeyId: string; secretAccessKey: string; forcePathStyle?: boolean }

export class S3Store implements ObjectStore {
  readonly kind = 's3' as const;
  private client: S3Client;
  constructor(private cfg: S3Config) {
    this.client = new S3Client({
      region: cfg.region ?? 'us-east-1',
      ...(cfg.endpoint && { endpoint: cfg.endpoint }),
      forcePathStyle: cfg.forcePathStyle ?? !!cfg.endpoint,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }
  async put(key: string, body: Uint8Array | string, contentType: string) {
    assertKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.cfg.bucket, Key: key, Body: toBytes(body), ContentType: contentType }));
  }
  async get(key: string) {
    assertKey(key);
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
      return r.Body ? new Uint8Array(await r.Body.transformToByteArray()) : null;
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchKey') return null;
      throw err;
    }
  }
  async delete(key: string) { await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key })); }
  async signedUrl(key: string, ttl: number, filename?: string) {
    const cmd = new GetObjectCommand({
      Bucket: this.cfg.bucket, Key: key,
      ...(filename && { ResponseContentDisposition: `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"` }),
    });
    return getSignedUrl(this.client, cmd, { expiresIn: ttl });
  }
}
