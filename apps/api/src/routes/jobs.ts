import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isGzip, verifyLocalUrl, type JobQueue, type JobRecord } from '@opencad/worker';
import { z } from 'zod';
import type { Deps } from '../deps';
import { cleanText, HttpError, notFound, parse, requireUser } from '../http';
import type { projectRoutes } from './projects';

type ProjectHelpers = Awaited<ReturnType<typeof projectRoutes>>;

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const RESULT_URL_TTL = 15 * 60;

const ExportBody = z.object({
  projectId: z.string().uuid(),
  format: z.enum(['dxf', 'svg', 'pdf', 'dwg']),
  paper: z.enum(['A4', 'A3', 'A2', 'A1', 'A0', 'LETTER', 'TABLOID']).optional(),
  monochrome: z.boolean().optional(),
});

/**
 * Upload sniffing: never trust the extension or Content-Type alone.
 * Returns the detected format or null.
 */
export const sniffUpload = (b: Uint8Array): 'dxf' | 'dwg' | 'gzip' | null => {
  if (isGzip(b)) return 'gzip';
  const head = new TextDecoder('latin1').decode(b.subarray(0, 64));
  if (/^AC10\d\d/.test(head)) return 'dwg';
  if (head.startsWith('AutoCAD Binary DXF')) return null; // unsupported, rejected with a clear message
  // ASCII DXF: optional BOM/whitespace, then group code 0 (SECTION) or 999 (comment).
  if (/^﻿?\s*(0|999)\s*\r?\n/.test(new TextDecoder('utf-8').decode(b.subarray(0, 64)))) {
    // No NUL bytes in a text file.
    const probe = b.subarray(0, Math.min(b.length, 64 * 1024));
    return probe.includes(0) ? null : 'dxf';
  }
  return null;
};

export const jobRoutes = async (app: FastifyInstance, deps: Deps, projects: ProjectHelpers) => {
  const { repo, queue, store, config } = deps;

  const statusDto = async (rec: JobRecord) => ({
    id: rec.id,
    kind: rec.data.kind,
    state: rec.state,
    progress: rec.progress,
    attempts: rec.attempts,
    ...(rec.error && rec.state === 'failed' && { error: rec.error }),
    ...(rec.result && {
      warnings: rec.result.warnings,
      ...(rec.data.kind === 'export'
        ? { resultUrl: await store.signedUrl(rec.result.key, RESULT_URL_TTL, rec.result.filename), filename: rec.result.filename, bytes: rec.result.bytes }
        : { projectId: rec.data.projectId, stats: rec.result.stats }),
    }),
  });

  /** Import → first revision. Idempotent: called from the completion event and lazily from status reads. */
  const finalizeImport = async (rec: JobRecord) => {
    if (rec.state !== 'completed' || rec.data.kind !== 'import' || !rec.result) return;
    if (!(await repo.claimFinalize(rec.id))) return;
    const seq = await repo.commitRevision(rec.data.projectId, 0, rec.data.userId, rec.result.key, rec.result.bytes, Object.values(rec.result.stats ?? {}).reduce((a, b) => a + b, 0), `Imported ${rec.data.filename}`);
    await projects.invalidate(rec.data.projectId);
    await repo.audit(rec.data.userId, 'project.import', rec.data.projectId, { seq, warnings: rec.result.warnings.length }, null);
  };
  queue.onCompleted((rec) => { void finalizeImport(rec).catch((e) => app.log.error(e, 'import finalize failed')); });

  /**
   * Serverless: the job runs to the end inside this request (the instance may
   * stop once the response is sent, and the next request may reach another one).
   */
  const settle = async (id: string): Promise<JobRecord> => {
    const rec = config.SERVERLESS && 'waitFor' in queue
      ? await (queue as JobQueue & { waitFor(id: string): Promise<JobRecord> }).waitFor(id)
      : (await queue.get(id))!;
    await finalizeImport(rec);
    return rec;
  };

  const ownedJob = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params, 'job id');
    const row = await repo.job(id);
    if (!row || row.user_id !== user.id) throw notFound('Job');
    const rec = await queue.get(id);
    if (!rec) throw new HttpError(410, 'GONE', 'This job has expired');
    return rec;
  };

  app.post('/v1/exports', { config: { rateLimit: 'export' } }, async (req, reply) => {
    const body = parse(ExportBody, req.body, 'export request');
    const { user } = await projects.access(req, body.projectId, 'viewer');
    await app.live.flush(body.projectId); // export what people see, including live edits not yet checkpointed
    const p = await projects.loadProject(body.projectId);
    if (p.head_revision === 0) throw new HttpError(409, 'EMPTY', 'Save the drawing before exporting it');
    if (body.format === 'dwg' && !config.DWG_CONVERTER_URL) throw new HttpError(501, 'DWG_UNAVAILABLE', 'DWG export is not enabled on this server; export DXF instead');
    const rev = await repo.revision(p.id, p.head_revision);
    if (!rev?.snapshot_key) throw new HttpError(410, 'GONE', 'Snapshot data is missing');
    const id = await queue.add({
      kind: 'export', userId: user.id, projectId: p.id, snapshotKey: rev.snapshot_key, format: body.format, title: p.name,
      ...(body.paper && { paper: body.paper }), ...(body.monochrome !== undefined && { monochrome: body.monochrome }),
    });
    await repo.recordJob(id, user.id, p.id, 'export', body.format);
    await repo.audit(user.id, 'project.export', p.id, { format: body.format, seq: p.head_revision }, req.ip);
    return reply.code(202).header('Location', `/v1/jobs/${id}`).send(await statusDto(await settle(id)));
  });

  // Raw upload bodies: DXF/DWG bytes, optionally gzip-compressed.
  app.addContentTypeParser(
    ['application/octet-stream', 'application/dxf', 'image/vnd.dxf', 'application/acad', 'image/vnd.dwg', 'application/gzip'],
    { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES },
    (_req, body, done) => done(null, body),
  );

  app.post('/v1/imports', { config: { rateLimit: 'import' }, bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    const user = requireUser(req);
    const q = parse(z.object({ filename: z.string().max(200).transform(cleanText).pipe(z.string().min(1)) }), req.query, 'upload');
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload the file as application/octet-stream');
    const bytes = new Uint8Array(req.body);
    if (bytes.length === 0) throw new HttpError(400, 'VALIDATION', 'The file is empty');
    let kind = sniffUpload(bytes);
    const ext = /\.(dxf|dwg)(\.gz)?$/i.exec(q.filename)?.[1]?.toLowerCase();
    if (kind === 'gzip') kind = ext === 'dwg' ? 'dwg' : ext === 'dxf' ? 'dxf' : null; // decompressed (with a size cap) by the worker
    if (!kind) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only ASCII DXF files (and DWG when enabled) can be imported');
    if (kind === 'dwg' && !config.DWG_CONVERTER_URL) throw new HttpError(501, 'DWG_UNAVAILABLE', 'DWG import is not enabled on this server. Save as DXF in your CAD program and import that.');
    const name = q.filename.replace(/\.(dxf|dwg)(\.gz)?$/i, '') || 'Imported drawing';
    const p = await repo.createProject(user.id, name.slice(0, 200), 'mm');
    const uploadKey = `uploads/${randomUUID()}`;
    await store.put(uploadKey, bytes, 'application/octet-stream');
    const id = await queue.add({ kind: 'import', userId: user.id, projectId: p.id, uploadKey, filename: q.filename, format: kind, outKey: `projects/${p.id}/r1-import.json.gz` });
    await repo.recordJob(id, user.id, p.id, 'import', kind);
    return reply.code(202).header('Location', `/v1/jobs/${id}`).send({ ...(await statusDto(await settle(id))), projectId: p.id });
  });

  app.get('/v1/jobs/:id', async (req) => {
    const rec = await ownedJob(req);
    await finalizeImport(rec);
    return statusDto(rec);
  });

  /** Server-Sent Events: one `status` event per change, closed after a terminal state. */
  app.get('/v1/jobs/:id/events', async (req, reply) => {
    const first = await ownedJob(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      ...(req.headers.origin === config.WEB_ORIGIN && { 'Access-Control-Allow-Origin': config.WEB_ORIGIN, 'Access-Control-Allow-Credentials': 'true' }),
    });
    let closed = false;
    const send = async (rec: JobRecord) => {
      if (closed) return;
      await finalizeImport(rec).catch(() => {});
      res.write(`event: status\ndata: ${JSON.stringify(await statusDto(rec))}\n\n`);
      if (rec.state === 'completed' || rec.state === 'failed') stop();
    };
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    const off = queue.watch(first.id, (rec) => { void send(rec); });
    const timeout = setTimeout(() => stop(), 10 * 60_000);
    function stop() { if (closed) return; closed = true; off(); clearInterval(ping); clearTimeout(timeout); res.end(); }
    req.raw.on('close', stop);
    // Re-read after subscribing so a change between the two is not missed.
    await send((await queue.get(first.id)) ?? first);
  });

  /** Downloads for the local/dev object store (S3 deployments use presigned S3 URLs instead). */
  app.get('/v1/files/*', { config: { rateLimit: 'public' } }, async (req, reply) => {
    if (store.kind === 's3') throw notFound('File');
    const key = (req.params as { '*': string })['*'];
    const q = parse(z.object({ exp: z.string().max(20), sig: z.string().max(100), name: z.string().max(200).optional() }), req.query, 'link');
    const name = verifyLocalUrl(config.fileUrlSecret, key, q.exp, q.sig, q.name ?? '');
    if (name === null) throw new HttpError(403, 'LINK_EXPIRED', 'This download link is invalid or has expired');
    const body = await store.get(key);
    if (!body) throw notFound('File');
    const type = ({ dxf: 'application/dxf', svg: 'image/svg+xml', pdf: 'application/pdf', dwg: 'application/acad' } as Record<string, string>)[key.split('.').pop() ?? ''] ?? 'application/octet-stream';
    const safe = (name || key.split('/').pop()!).replace(/[^\w .()-]/g, '_');
    return reply
      .header('Content-Type', type)
      .header('Content-Disposition', `attachment; filename="${safe}"`)
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cache-Control', 'private, max-age=300')
      .send(Buffer.from(body));
  });
};
