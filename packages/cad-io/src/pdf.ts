import type { DocumentSnapshot } from '@opencad/cad-core';
import { arcToBeziers, plotList, type PlotOptions } from './plot';

/** ISO 216 / ANSI sheet sizes in mm (portrait). */
export const PAPER_SIZES = {
  A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189], LETTER: [215.9, 279.4], TABLOID: [279.4, 431.8],
} as const;
export type PaperSize = keyof typeof PAPER_SIZES;

export interface PdfOptions extends PlotOptions {
  paper?: PaperSize;
  orientation?: 'landscape' | 'portrait';
  /** Margin in mm. */
  margin?: number;
  title?: string;
}

const PT = 72 / 25.4;

/** JPEG bytes of a data: URL, as hex for an ASCIIHexDecode stream (keeps the file ASCII), or null for other formats. */
const jpegHex = (url: string): string | null => {
  const m = /^data:image\/jpe?g;base64,(.*)$/i.exec(url);
  if (!m) return null;
  const bin = atob(m[1]!);
  let hex = '';
  for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
  return hex;
};
const f = (v: number) => (Math.round(v * 1000) / 1000).toString();

/** PDF string literal, WinAnsi-encoded, ASCII-safe (octal escapes for 128–255). */
const pdfString = (s: string): string => {
  let out = '(';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (cp >= 0x20 && cp < 0x7f) out += ch;
    else if (cp >= 0xa0 && cp <= 0xff) out += `\\${cp.toString(8).padStart(3, '0')}`;
    else if (cp === 0x20ac) out += '\\200';
    else out += '?';
  }
  return `${out})`;
};

/**
 * Vector PDF export, "scale to fit" on one sheet (like PLOT with Extents +
 * Fit to paper). Hand-written PDF 1.4: one page, Helvetica for text,
 * true Bézier arcs, dashes and lineweights in real millimetres.
 * Returns the file as an ASCII string (safe to encode as latin1/UTF-8).
 */
export const writePdf = (snap: DocumentSnapshot, opts: PdfOptions = {}): string => {
  const plot = plotList(snap, opts);
  const [pw, ph] = PAPER_SIZES[opts.paper ?? 'A3'];
  const landscape = (opts.orientation ?? 'landscape') === 'landscape';
  let W = (landscape ? ph : pw) * PT, H = (landscape ? pw : ph) * PT;
  const m = (opts.margin ?? 10) * PT;
  const dw = plot.maxX - plot.minX, dh = plot.maxY - plot.minY;
  let s = Math.min((W - 2 * m) / dw, (H - 2 * m) / dh); // pt per drawing unit
  let ox = (W - dw * s) / 2 - plot.minX * s, oy = (H - dh * s) / 2 - plot.minY * s;
  // A layout plots 1:1 on its own sheet (paper units are mm).
  if (plot.sheet) { W = plot.sheet.w * PT; H = plot.sheet.h * PT; s = PT; ox = 0; oy = 0; }
  const X = (x: number) => f(ox + x * s), Y = (y: number) => f(oy + y * s);

  const c: string[] = ['1 J 1 j'];
  let lastStroke = '', lastWidth = '', lastDash = '';
  const style = (rgb: [number, number, number], weight: number, dash: number[]) => {
    const col = `${f(rgb[0] / 255)} ${f(rgb[1] / 255)} ${f(rgb[2] / 255)}`;
    if (col !== lastStroke) { c.push(`${col} RG ${col} rg`); lastStroke = col; }
    const w = f(Math.max(weight, 0.05) * PT);
    if (w !== lastWidth) { c.push(`${w} w`); lastWidth = w; }
    // Dashes are drawing-unit lengths; scaled with the plot like AutoCAD's PSLTSCALE=0 model plot.
    const d = dash.length ? `[${dash.map((v) => f(Math.max(Math.abs(v) * s, 0.3))).join(' ')}] 0 d` : '[] 0 d';
    if (d !== lastDash) { c.push(d); lastDash = d; }
  };

  // Viewport clipping: q … re W n … Q (restoring the state resets the cached stroke style too).
  let clipKey = '';
  const setClip = (c: { minX: number; minY: number; maxX: number; maxY: number; poly?: { x: number; y: number }[] } | undefined) => {
    const k = c ? `${c.minX},${c.minY},${c.maxX},${c.maxY},${c.poly?.map((p) => `${p.x},${p.y}`).join(';') ?? ''}` : '';
    if (k === clipKey) return;
    if (clipKey) { c0.push('Q'); lastStroke = lastWidth = lastDash = ''; }
    clipKey = k;
    if (c?.poly) c0.push(`q ${c.poly.map((p, i) => `${X(p.x)} ${Y(p.y)} ${i ? 'l' : 'm'}`).join(' ')} h W n`);
    else if (c) c0.push(`q ${X(c.minX)} ${Y(c.minY)} ${f((c.maxX - c.minX) * s)} ${f((c.maxY - c.minY) * s)} re W n`);
  };
  const c0 = c;
  // Raster images: one JPEG XObject per picture; fades use a constant-alpha graphics state.
  const images = new Map<string, { name: string; obj: string }>();
  const alphas = new Map<string, string>();
  for (const it of plot.items) {
    setClip(it.clip);
    if (it.kind === 'image') {
      let im = images.get(it.data);
      if (!im) {
        const hex = jpegHex(it.data);
        if (hex == null) continue;
        im = { name: `Im${images.size + 1}`, obj: `<< /Type /XObject /Subtype /Image /Width ${it.w} /Height ${it.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${hex.length + 1} >>\nstream\n${hex}>\nendstream` };
        images.set(it.data, im);
      }
      let gs = '';
      if (it.opacity < 1) {
        const a = f(it.opacity);
        if (!alphas.has(a)) alphas.set(a, `GS${alphas.size + 1}`);
        gs = `/${alphas.get(a)} gs `;
      }
      const { origin: o, u, v } = it;
      c.push(`q ${it.poly.map((p, i) => `${X(p.x)} ${Y(p.y)} ${i ? 'l' : 'm'}`).join(' ')} h W n ${gs}${f(u.x * s)} ${f(u.y * s)} ${f(v.x * s)} ${f(v.y * s)} ${X(o.x)} ${Y(o.y)} cm /${im.name} Do Q`);
      continue;
    }
    style(it.rgb, it.weight, it.kind === 'path' ? it.dash : []);
    if (it.kind === 'path' || it.kind === 'fill') {
      const ops: string[] = [];
      for (const cmd of it.cmds) {
        if (cmd.t === 'M') ops.push(`${X(cmd.x)} ${Y(cmd.y)} m`);
        else if (cmd.t === 'L') ops.push(`${X(cmd.x)} ${Y(cmd.y)} l`);
        else if (cmd.t === 'Z') ops.push('h');
        else for (const b of arcToBeziers(cmd.cx, cmd.cy, cmd.r, cmd.a0, cmd.sweep)) ops.push(`${X(b[0]!)} ${Y(b[1]!)} ${X(b[2]!)} ${Y(b[3]!)} ${X(b[4]!)} ${Y(b[5]!)} c`);
      }
      c.push(`${ops.join(' ')} ${it.kind === 'fill' ? 'f*' : 'S'}`);
    } else if (it.kind === 'dot') {
      const r = Math.max(it.weight, 0.25) * PT;
      c.push(`${f(ox + it.x * s - r)} ${f(oy + it.y * s - r)} ${f(2 * r)} ${f(2 * r)} re f`);
    } else {
      const size = (it.height * s) / 0.718; // Helvetica cap height
      const co = Math.cos(it.rotation), si = Math.sin(it.rotation);
      const font = it.bold ? (it.italic ? 'F4' : 'F2') : it.italic ? 'F3' : 'F1';
      c.push(`BT /${font} ${f(size)} Tf ${f(co)} ${f(si)} ${f(-si)} ${f(co)} ${X(it.x)} ${Y(it.y)} Tm ${pdfString(it.value)} Tj ET`);
    }
  }

  setClip(undefined);
  const content = c.join('\n');
  const imgs = [...images.values()];
  /** Object numbers of the bold / oblique / bold-oblique fonts (after the images). */
  const fontObj = (i: number) => 7 + imgs.length + i;
  const xobj = imgs.length ? ` /XObject << ${imgs.map((im, i) => `/${im.name} ${7 + i} 0 R`).join(' ')} >>` : '';
  const gstate = alphas.size ? ` /ExtGState << ${[...alphas].map(([a, n]) => `/${n} << /ca ${a} /CA ${a} >>`).join(' ')} >>` : '';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(W)} ${f(H)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 ${fontObj(0)} 0 R /F3 ${fontObj(1)} 0 R /F4 ${fontObj(2)} 0 R >>${xobj}${gstate} >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Producer (OpenCAD) /Title ${pdfString(opts.title ?? 'Drawing')} >>`,
    ...imgs.map((im) => im.obj),
    ...['Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'].map((b) => `<< /Type /Font /Subtype /Type1 /BaseFont /${b} /Encoding /WinAnsiEncoding >>`),
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
};
