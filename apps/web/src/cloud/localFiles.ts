import { blockFromEntities, defineBlock, type DocumentSnapshot, type ImageData as RasterImage } from '@opencad/cad-core';
import { readDxf, writeDxf, writePdf, writeSvg, type PaperSize } from '@opencad/cad-io';
import { DocumentSnapshotSchema } from '@opencad/protocol';
import { runCommand, useUi } from '../state/store';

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

export const exportLocal = (format: 'dxf' | 'svg' | 'pdf', opts: { paper?: PaperSize; monochrome?: boolean; layout?: string; plotStyle?: string } = {}) => {
  const { doc, engine } = useUi.getState();
  const snap = doc.toJSON();
  const name = `${baseName()}.${format}`;
  if (format === 'dxf') {
    const r = writeDxf(snap);
    download(r.text, 'application/dxf', name);
    for (const w of r.warnings) engine.print(`DXFOUT: ${w}`);
  } else if (format === 'svg') download(writeSvg(snap, { title: baseName(), ...(opts.plotStyle && { plotStyle: opts.plotStyle }), ...(opts.layout && { layout: opts.layout }) }), 'image/svg+xml', name);
  else {
    const pdf = writePdf(snap, { title: baseName(), paper: opts.paper ?? 'A3', monochrome: opts.monochrome ?? true, ...(opts.plotStyle && { plotStyle: opts.plotStyle }), ...(opts.layout && { layout: opts.layout }) });
    // The writer emits pure ASCII, so a byte-per-char copy is exact.
    download(Uint8Array.from(pdf, (c: string) => c.charCodeAt(0)), 'application/pdf', name);
  }
  engine.print(`Exported ${name}${opts.layout ? ` (layout ${opts.layout}, 1:1)` : ` (${snap.entities.length} objects)`}.`);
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

/**
 * IMAGEATTACH: read a picture, re-encode it as JPEG (at most 4096 px on its
 * long side, transparency on white) so it embeds in PDF plots and keeps the
 * drawing small, then hand it to the core command for placement.
 */
export const attachImage = async (file: File): Promise<RasterImage | null> => {
  const { engine } = useUi.getState();
  if (file.size > 50 * 1024 * 1024) { engine.print('IMAGEATTACH: image is larger than 50 MB.'); return null; }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('not a picture this browser can read'));
      i.src = url;
    });
    const k = Math.min(1, 4096 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    return { name: file.name, data: canvas.toDataURL('image/jpeg', 0.9), w, h };
  } catch (e) {
    engine.print(`IMAGEATTACH: could not read ${file.name} (${e instanceof Error ? e.message : String(e)}).`);
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};

/**
 * XREF / XATTACH: bring another drawing (.ocad or .dxf) in as an external
 * reference named after the file, then place it with INSERT. The browser
 * can't watch the file, so XREF Reload asks for it again; `reload` names the
 * xref to replace (every reference to it updates, nothing new is placed).
 */
export const attachDrawing = async (file: File, reload?: string) => {
  const { engine, doc } = useUi.getState();
  if (file.size > MAX_LOCAL_DXF) { engine.print('XREF: file is larger than 100 MB.'); return; }
  let snap: DocumentSnapshot;
  try {
    if (/\.dxf$/i.test(file.name)) snap = readDxf(await file.text()).snapshot;
    else {
      const parsed = DocumentSnapshotSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) { engine.print(`XREF: ${file.name} is not a valid OpenCAD drawing.`); return; }
      snap = parsed.data as DocumentSnapshot;
    }
  } catch (e) {
    engine.print(`XREF: could not read ${file.name} (${e instanceof Error ? e.message : String(e)}).`);
    return;
  }
  const name = reload ?? (file.name.replace(/\.(ocad|dxf|json)$/i, '').replace(/[<>/\\":;?*|,=`]/g, '_').slice(0, 255) || 'XREF');
  if (!reload && doc.getBlock(name) && !doc.getBlock(name)!.xref) { engine.print(`XREF: a block named "${name}" already exists; rename the file or the block first.`); return; }
  doc.undo.begin(reload ? 'XREF Reload' : 'XATTACH');
  try {
    doc.batch(() => {
      // Blocks the attached drawing uses come along (existing names are kept as they are).
      for (const b of snap.blocks ?? []) if (!doc.getBlock(b.name)) doc.setBlock(b);
      for (const l of snap.layers) if (!doc.layers.has(l.name)) doc.addLayer(l.name, l);
      defineBlock(doc, { ...blockFromEntities(name, snap.entities, `External reference: ${file.name}`), xref: file.name });
    });
  } finally { doc.undo.end(); }
  if (reload) { engine.print(`XREF: "${name}" reloaded from ${file.name} (${snap.entities.length} objects).`); return; }
  engine.print(`XREF: attached "${file.name}" as "${name}" (${snap.entities.length} objects). Specify where to place it.`);
  runCommand('-INSERT');
  engine.submitText(name);
};
