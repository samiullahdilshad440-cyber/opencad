import { readDxf, writeDxf, writePdf, writeSvg, DxfError } from '@opencad/cad-io';
import type { DocumentSnapshot } from '@opencad/cad-core';
import { dwgNotConfigured, type DwgConverter } from './dwg';
import { PermanentJobError, type ExportJobData, type ImportJobData, type JobData, type JobResult } from './jobs';
import { decodeSnapshot, encodeSnapshot, isGzip, safeGunzip } from './snapshots';
import type { ObjectStore } from './storage';

export interface ProcessContext {
  store: ObjectStore;
  progress(pct: number): void | Promise<void>;
  dwg?: DwgConverter;
  /** Max objects accepted from an imported file. */
  maxImportEntities?: number;
}

const safeFilename = (s: string) => s.replace(/[^\w .()-]+/g, '_').replace(/^[ .]+/, '').slice(0, 120) || 'drawing';

/** DXF files are UTF-8 since 2007 and the ANSI code page before; try strict UTF-8 first. */
export const decodeText = (bytes: Uint8Array): string => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};

const isSnapshot = (v: unknown): v is DocumentSnapshot =>
  !!v && typeof v === 'object' && (v as DocumentSnapshot).format === 'opencad.document' && Array.isArray((v as DocumentSnapshot).entities);

export const processExport = async (job: ExportJobData, ctx: ProcessContext): Promise<JobResult> => {
  const raw = await ctx.store.get(job.snapshotKey);
  if (!raw) throw new PermanentJobError('The saved drawing for this export no longer exists.');
  const snap = decodeSnapshot(raw);
  if (!isSnapshot(snap)) throw new PermanentJobError('Stored snapshot is not a drawing.');
  await ctx.progress(30);
  const base = safeFilename(job.title);
  let body: Uint8Array | string, contentType: string, ext: string, warnings: string[] = [];
  switch (job.format) {
    case 'dxf': { const r = writeDxf(snap); body = r.text; warnings = r.warnings; contentType = 'application/dxf'; ext = 'dxf'; break; }
    case 'svg': body = writeSvg(snap, { title: job.title }); contentType = 'image/svg+xml'; ext = 'svg'; break;
    case 'pdf': body = writePdf(snap, { title: job.title, paper: job.paper ?? 'A3', monochrome: job.monochrome ?? true }); contentType = 'application/pdf'; ext = 'pdf'; break;
    case 'dwg': {
      if (!ctx.dwg) throw dwgNotConfigured();
      const r = writeDxf(snap); warnings = r.warnings;
      body = await ctx.dwg.fromDxf(r.text); contentType = 'application/acad'; ext = 'dwg';
      break;
    }
  }
  await ctx.progress(80);
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const key = `exports/${job.projectId}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  await ctx.store.put(key, bytes, contentType);
  return { key, filename: `${base}.${ext}`, contentType, bytes: bytes.length, warnings };
};

export const processImport = async (job: ImportJobData, ctx: ProcessContext): Promise<JobResult> => {
  let bytes = await ctx.store.get(job.uploadKey);
  if (!bytes) throw new PermanentJobError('Uploaded file is missing.');
  if (isGzip(bytes)) bytes = safeGunzip(bytes, 256 * 1024 * 1024);
  await ctx.progress(20);
  let text: string;
  if (job.format === 'dwg') {
    if (!ctx.dwg) throw dwgNotConfigured();
    text = await ctx.dwg.toDxf(bytes);
  } else text = decodeText(bytes);
  await ctx.progress(40);
  let parsed;
  try {
    parsed = readDxf(text, { maxEntities: ctx.maxImportEntities ?? 1_000_000 });
  } catch (e) {
    if (e instanceof DxfError) throw new PermanentJobError(e.message);
    throw new PermanentJobError(`Could not read this DXF file: ${(e as Error).message}`);
  }
  await ctx.progress(80);
  const gz = encodeSnapshot(parsed.snapshot);
  await ctx.store.put(job.outKey, gz, 'application/gzip');
  await ctx.store.delete(job.uploadKey).catch(() => {});
  return { key: job.outKey, filename: job.filename, contentType: 'application/json', bytes: gz.length, warnings: parsed.warnings, stats: parsed.stats };
};

export const processJob = (data: JobData, ctx: ProcessContext): Promise<JobResult> =>
  data.kind === 'export' ? processExport(data, ctx) : processImport(data, ctx);
