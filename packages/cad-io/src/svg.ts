import type { DocumentSnapshot } from '@opencad/cad-core';
import { plotList, type PlotOptions, type PlotStyle } from './plot';

/** Millimetres per drawing unit, from INSUNITS (default mm). */
export const mmPerUnit = (insunits: unknown): number =>
  ({ 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 } as Record<number, number>)[Number(insunits)] ?? 1;

const n = (v: number) => String(Math.round(v * 1e6) / 1e6);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

/**
 * SVG export at 1:1 drawing scale (width/height in mm). Y is flipped so the
 * file reads like the drawing; arcs stay true arcs, linetypes become dash
 * arrays, lineweights become stroke widths.
 */
export const writeSvg = (snap: DocumentSnapshot, opts: PlotOptions & { title?: string } = {}): string => {
  const plot = plotList(snap, opts);
  // A layout is in paper millimetres and fills its sheet exactly.
  const upm = plot.sheet ? 1 : 1 / mmPerUnit(snap.sysvars.INSUNITS);
  const pad = plot.sheet ? 0 : Math.max(plot.maxX - plot.minX, plot.maxY - plot.minY) * 0.02;
  const x0 = plot.minX - pad, y0 = -(plot.maxY + pad), w = plot.maxX - plot.minX + 2 * pad, h = plot.maxY - plot.minY + 2 * pad;
  const clips = new Map<string, string>();
  const clipAttr = (c: { minX: number; minY: number; maxX: number; maxY: number; poly?: { x: number; y: number }[] } | undefined) => {
    if (!c) return '';
    const k = `${c.minX},${c.minY},${c.maxX},${c.maxY},${c.poly?.map((p) => `${p.x},${p.y}`).join(';') ?? ''}`;
    const shape = c.poly
      ? `<polygon points="${c.poly.map((p) => `${n(p.x)},${n(-p.y)}`).join(' ')}"/>`
      : `<rect x="${n(c.minX)}" y="${n(-c.maxY)}" width="${n(c.maxX - c.minX)}" height="${n(c.maxY - c.minY)}"/>`;
    if (!clips.has(k)) clips.set(k, `<clipPath id="vp${clips.size + 1}">${shape}</clipPath>`);
    return ` clip-path="url(#vp${[...clips.keys()].indexOf(k) + 1})"`;
  };
  const mmW = w / upm, mmH = h / upm;
  const stroke = (s: PlotStyle) =>
    `stroke="${hex(s.rgb)}" stroke-width="${n(Math.max(s.weight, 0.05) * upm)}"${s.dash.length ? ` stroke-dasharray="${s.dash.map((v) => n(Math.max(Math.abs(v), 0.05 * upm))).join(' ')}"` : ''}`;
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${n(mmW)}mm" height="${n(mmH)}mm" viewBox="${n(x0)} ${n(y0)} ${n(w)} ${n(h)}">`,
    `<title>${esc(opts.title ?? 'OpenCAD drawing')}</title>`,
    `<rect x="${n(x0)}" y="${n(y0)}" width="${n(w)}" height="${n(h)}" fill="#ffffff"/>`,
    '<g fill="none" stroke-linecap="round" stroke-linejoin="round">',
  ];
  for (const it of plot.items) {
    if (it.kind === 'path' || it.kind === 'fill') {
      let d = '';
      for (const c of it.cmds) {
        if (c.t === 'M' || c.t === 'L') d += `${c.t}${n(c.x)} ${n(-c.y)}`;
        else if (c.t === 'Z') d += 'Z';
        else {
          // Full circles need two half arcs (an SVG arc can't start and end at the same point).
          const parts = Math.abs(c.sweep) > Math.PI * 1.999 ? 2 : 1;
          for (let k = 1; k <= parts; k++) {
            const a = c.a0 + (c.sweep * k) / parts;
            const ex = c.cx + c.r * Math.cos(a), ey = c.cy + c.r * Math.sin(a);
            const large = Math.abs(c.sweep / parts) > Math.PI ? 1 : 0;
            // World CCW = screen CW after the Y flip → sweep-flag 0.
            d += `A${n(c.r)} ${n(c.r)} 0 ${large} ${c.sweep > 0 ? 0 : 1} ${n(ex)} ${n(-ey)}`;
          }
        }
      }
      out.push(it.kind === 'fill' ? `<path d="${d}" fill="${hex(it.rgb)}" fill-rule="evenodd" stroke="none"${clipAttr(it.clip)}/>` : `<path d="${d}" ${stroke(it)}${clipAttr(it.clip)}/>`);
    } else if (it.kind === 'image') {
      // Unit square → world (Y flipped): SVG's image row 0 is the picture's top edge.
      const { origin: o, u, v } = it;
      const m = [u.x, -u.y, -v.x, v.y, o.x + v.x, -(o.y + v.y)].map(n).join(' ');
      const clip = `img${clips.size + 1}`;
      clips.set(`img:${clips.size}`, `<clipPath id="${clip}"><polygon points="${it.poly.map((p) => `${n(p.x)},${n(-p.y)}`).join(' ')}"/></clipPath>`);
      // The clip goes on a wrapper: on the <image> itself it would be read in the picture's unit square.
      out.push(`<g${clipAttr(it.clip)}><g clip-path="url(#${clip})"><image href="${esc(it.data)}" x="0" y="0" width="1" height="1" preserveAspectRatio="none" transform="matrix(${m})"${it.opacity < 1 ? ` opacity="${n(it.opacity)}"` : ''}/></g></g>`);
    } else if (it.kind === 'dot') {
      out.push(`<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(Math.max(it.weight, 0.25) * upm)}" fill="${hex(it.rgb)}" stroke="none"${clipAttr(it.clip)}/>`);
    } else {
      // Cap height ≈ 0.72 em for sans fonts.
      const deg = (-it.rotation * 180) / Math.PI;
      out.push(`<text x="0" y="0" transform="translate(${n(it.x)} ${n(-it.y)}) rotate(${n(deg)})" font-family="Helvetica, Arial, sans-serif" font-size="${n(it.height / 0.72)}"${it.bold ? ' font-weight="bold"' : ''}${it.italic ? ' font-style="italic"' : ''} fill="${hex(it.rgb)}" stroke="none"${clipAttr(it.clip)}>${esc(it.value)}</text>`);
    }
  }
  out.push('</g>');
  if (clips.size) out.splice(4, 0, `<defs>${[...clips.values()].join('')}</defs>`);
  out.push('</svg>', '');
  return out.join('\n');
};
