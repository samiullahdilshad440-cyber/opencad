import { gzipSync } from 'node:zlib';
import { createSession } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import {
  InlineJobQueue, MemoryStore, decodeSnapshot, encodeSnapshot, safeGunzip, signLocalUrl, snapshotKey, verifyLocalUrl,
  type DwgConverter, type JobData,
} from '../src';

const signer = { baseUrl: 'http://api.test', secret: 'test-secret' };
const PID = '00000000-0000-4000-8000-000000000001';

const seed = async (store: MemoryStore) => {
  const { doc, engine } = createSession();
  engine.submitText('LINE'); engine.submitText('0,0'); engine.submitText('100,50'); engine.submitText('');
  engine.submitText('CIRCLE'); engine.submitText('20,20'); engine.submitText('5');
  const key = snapshotKey(PID, 1);
  await store.put(key, encodeSnapshot(doc.toJSON()), 'application/gzip');
  return key;
};

const exportJob = (snapshotKey: string, format: 'dxf' | 'svg' | 'pdf' | 'dwg'): JobData =>
  ({ kind: 'export', userId: 'u', projectId: PID, snapshotKey, format, title: 'My plan/v1' });

describe('export / import processors via the inline queue', () => {
  it('exports DXF, SVG and PDF and reports progress', async () => {
    const store = new MemoryStore(signer);
    const key = await seed(store);
    const q = new InlineJobQueue({ store }, { attempts: 1, backoffMs: 1 });
    for (const [fmt, type, head] of [['dxf', 'application/dxf', '0\r\nSECTION'], ['svg', 'image/svg+xml', '<?xml'], ['pdf', 'application/pdf', '%PDF']] as const) {
      const id = await q.add(exportJob(key, fmt));
      const seen: number[] = [];
      q.watch(id, (r) => seen.push(r.progress));
      const rec = await q.waitFor(id);
      expect(rec.state).toBe('completed');
      expect(rec.result!.contentType).toBe(type);
      expect(rec.result!.filename).toBe(`My plan_v1.${fmt}`);
      const body = new TextDecoder().decode((await store.get(rec.result!.key))!);
      expect(body.startsWith(head)).toBe(true);
      expect(seen).toContain(30);
    }
  });

  it('imports DXF into a gzip snapshot and deletes the upload', async () => {
    const store = new MemoryStore(signer);
    const key = await seed(store);
    const q = new InlineJobQueue({ store }, { attempts: 1, backoffMs: 1 });
    const ex = await q.waitFor(await q.add(exportJob(key, 'dxf')));
    const dxf = (await store.get(ex.result!.key))!;
    await store.put('uploads/x.dxf', gzipSync(dxf), 'application/dxf');
    const id = await q.add({ kind: 'import', userId: 'u', projectId: PID, uploadKey: 'uploads/x.dxf', filename: 'x.dxf', format: 'dxf', outKey: snapshotKey(PID, 2) });
    const rec = await q.waitFor(id);
    expect(rec.state).toBe('completed');
    expect(rec.result!.stats).toEqual({ LINE: 1, CIRCLE: 1 });
    const snap = decodeSnapshot((await store.get(snapshotKey(PID, 2)))!) as { entities: unknown[] };
    expect(snap.entities).toHaveLength(2);
    expect(await store.get('uploads/x.dxf')).toBeNull();
  });

  it('does not retry permanent failures; retries transient ones with backoff', async () => {
    const store = new MemoryStore(signer);
    const q = new InlineJobQueue({ store }, { attempts: 3, backoffMs: 5 });
    const bad = await q.waitFor(await q.add(exportJob('projects/missing/r1.json.gz', 'pdf')));
    expect(bad.state).toBe('failed');
    expect(bad.attempts).toBe(1);
    expect(bad.error).toMatch(/no longer exists/);

    const dwgOff = await q.waitFor(await q.add(exportJob(await seed(store), 'dwg')));
    expect(dwgOff.error).toMatch(/DWG conversion is not enabled/);

    let calls = 0;
    const flaky: DwgConverter = {
      toDxf: async () => '',
      fromDxf: async () => { if (++calls < 3) throw new Error('converter busy'); return new Uint8Array([1, 2, 3]); },
    };
    const q2 = new InlineJobQueue({ store, dwg: flaky }, { attempts: 3, backoffMs: 5 });
    const ok = await q2.waitFor(await q2.add(exportJob(await seed(store), 'dwg')));
    expect(ok.state).toBe('completed');
    expect(ok.attempts).toBe(3);
    expect(ok.result!.bytes).toBe(3);
  });

  it('rejects malformed DXF uploads permanently', async () => {
    const store = new MemoryStore(signer);
    await store.put('uploads/bad.dxf', 'not a dxf at all', 'application/dxf');
    const q = new InlineJobQueue({ store }, { attempts: 3, backoffMs: 1 });
    const rec = await q.waitFor(await q.add({ kind: 'import', userId: 'u', projectId: PID, uploadKey: 'uploads/bad.dxf', filename: 'bad.dxf', format: 'dxf', outKey: 'projects/p/r1.json.gz' }));
    expect(rec.state).toBe('failed');
    expect(rec.attempts).toBe(1);
  });
});

describe('storage safety', () => {
  it('signed local URLs verify, expire and bind the key and filename', () => {
    const now = Date.UTC(2026, 0, 1);
    const url = new URL(signLocalUrl(signer, 'exports/p/a.pdf', 60, 'a.pdf', now));
    const [exp, sig] = [url.searchParams.get('exp')!, url.searchParams.get('sig')!];
    expect(verifyLocalUrl(signer.secret, 'exports/p/a.pdf', exp, sig, 'a.pdf', now)).toBe('a.pdf');
    expect(verifyLocalUrl(signer.secret, 'exports/p/b.pdf', exp, sig, 'a.pdf', now)).toBeNull();
    expect(verifyLocalUrl(signer.secret, 'exports/p/a.pdf', exp, sig, 'evil.html', now)).toBeNull();
    expect(verifyLocalUrl(signer.secret, 'exports/p/a.pdf', exp, sig, 'a.pdf', now + 61_000)).toBeNull();
  });

  it('rejects path traversal keys', async () => {
    const store = new MemoryStore(signer);
    await expect(store.put('../etc/passwd', 'x', 'text/plain')).rejects.toThrow(/Invalid object key/);
    await expect(store.put('a//b', 'x', 'text/plain')).rejects.toThrow();
  });

  it('caps decompression (zip-bomb guard)', () => {
    const bomb = gzipSync(Buffer.alloc(20 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => safeGunzip(bomb, 1024 * 1024)).toThrow(/exceeds/);
    expect(() => safeGunzip(new Uint8Array([0x1f, 0x8b, 1, 2, 3]))).toThrow(/Corrupt/);
  });
});
