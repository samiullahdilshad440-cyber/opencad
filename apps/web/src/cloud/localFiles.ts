import { readDxf, writeDxf, writePdf, writeSvg, type PaperSize } from '@opencad/cad-io';
import { useUi } from '../state/store';

/**
 * In-browser import/export (no server needed, works offline). The same
 * cad-io code runs in the export worker for cloud jobs.
 */
const download = (data: BlobPart, type: string, name: string) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};

const baseName = () => useUi.getState().fileName.replace(/\.(ocad|dxf)$/i, '') || 'drawing';

export const exportLocal = (format: 'dxf' | 'svg' | 'pdf', opts: { paper?: PaperSize; monochrome?: boolean } = {}) => {
  const { doc, engine } = useUi.getState();
  const snap = doc.toJSON();
  const name = `${baseName()}.${format}`;
  if (format === 'dxf') {
    const r = writeDxf(snap);
    download(r.text, 'application/dxf', name);
    for (const w of r.warnings) engine.print(`DXFOUT: ${w}`);
  } else if (format === 'svg') download(writeSvg(snap, { title: baseName() }), 'image/svg+xml', name);
  else {
    const pdf = writePdf(snap, { title: baseName(), paper: opts.paper ?? 'A3', monochrome: opts.monochrome ?? true });
    // The writer emits pure ASCII, so a byte-per-char copy is exact.
    download(Uint8Array.from(pdf, (c: string) => c.charCodeAt(0)), 'application/pdf', name);
  }
  engine.print(`Exported ${name} (${snap.entities.length} objects).`);
};

export const MAX_LOCAL_DXF = 100 * 1024 * 1024;

export const importDxfLocal = async (file: File) => {
  const { engine, loadSnapshot } = useUi.getState();
  if (file.size > MAX_LOCAL_DXF) { engine.print('DXFIN: file is larger than 100 MB.'); return; }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  try {
    const r = readDxf(text);
    loadSnapshot(r.snapshot, file.name.replace(/\.dxf$/i, '.ocad'));
    useUi.setState({ dirty: true });
    for (const w of r.warnings) engine.print(`DXFIN: skipped ${w}`);
  } catch (e) {
    engine.print(`DXFIN: ${e instanceof Error ? e.message : String(e)}`);
  }
};

export const pickFile = (accept: string): Promise<File | null> =>
  new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept });
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
