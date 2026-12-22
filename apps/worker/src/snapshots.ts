import { gunzipSync, gzipSync } from 'node:zlib';

/** Upper bound on any decompressed payload (zip-bomb guard). */
export const MAX_INFLATED_BYTES = 512 * 1024 * 1024;

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** Gunzip with an output cap: a 1 MB file that inflates to 10 GB throws instead of exhausting memory. */
export const safeGunzip = (b: Uint8Array, max = MAX_INFLATED_BYTES): Uint8Array => {
  try {
    return new Uint8Array(gunzipSync(b, { maxOutputLength: max }));
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' || /larger than/i.test(String(err))) throw new Error(`Decompressed data exceeds ${max} bytes`);
    throw new Error('Corrupt gzip data');
  }
};

export const encodeSnapshot = (snap: unknown): Uint8Array => new Uint8Array(gzipSync(JSON.stringify(snap), { level: 6 }));
export const decodeSnapshot = (b: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(isGzip(b) ? safeGunzip(b) : b));

export const snapshotKey = (projectId: string, seq: number) => `projects/${projectId}/r${seq}.json.gz`;
