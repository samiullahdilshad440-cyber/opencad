import {
  defaultLayer, hatchRings, hatchSegments, leafEntities, LINETYPES, linetypePattern, normAngle, patternUnit, rgbToAci, solidWorldMesh, toPrims,
  type CadEntity, type Color, type DocumentSnapshot, type EntityBase, type Layer, type PolylineVertex,
} from '@opencad/cad-core';

/**
 * DXF interop (clean-room, from the published DXF reference).
 *
 *  - readDxf: ASCII DXF R12 … 2018. LINE, CIRCLE, ARC, POINT, TEXT, MTEXT,
 *    LWPOLYLINE, 2D POLYLINE, ELLIPSE, SPLINE (as polyline), RAY, XLINE, and
 *    the LAYER table. Unsupported objects are counted and reported, never
 *    silently dropped.
 *  - writeDxf: AC1009 (R12) — the most widely readable flavour. Objects R12
 *    lacks are converted (ELLIPSE → polyline, 3D solid → edge lines).
 */

export class DxfError extends Error {}

export interface DxfReadResult { snapshot: DocumentSnapshot; warnings: string[]; stats: Record<string, number> }

type Pair = [number, string];

const tokenize = (text: string): Pair[] => {
  if (text.startsWith('AutoCAD Binary DXF')) throw new DxfError('Binary DXF is not supported; save as ASCII DXF.');
  const lines = text.split(/\r\n|\n|\r/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (!Number.isFinite(code)) throw new DxfError(`Malformed DXF at line ${i + 1}: expected a group code.`);
    out.push([code, lines[i + 1]!.replace(/\s+$/, '')]);
  }
  return out;
};

/** \U+XXXX escapes (AutoCAD writes non-ASCII text this way). */
const unescapeText = (s: string) => s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));

const MTEXT_FORMAT = /\\[ACcFfHhQqTtWw][^;]*;|\\[LlOoKk]|[{}]/g;
const mtextPlain = (s: string) => unescapeText(s).replace(/\\P/g, ' ').replace(/\\~/g, ' ').replace(MTEXT_FORMAT, '').replace(/\\\\/g, '\\').trim();

const KNOWN_LT = new Map(LINETYPES.map((l) => [l.name.toUpperCase(), l.name]));
const normLinetype = (n: string | undefined): string => {
  if (!n) return 'ByLayer';
  const u = n.toUpperCase();
  if (u === 'BYLAYER') return 'ByLayer';
  if (u === 'BYBLOCK') return 'ByBlock';
  return KNOWN_LT.get(u) ?? n;
};

const safeLayerName = (n: string) => (n || '0').replace(/[<>/\\":;?*|,=`]/g, '_').slice(0, 255);

/** One record = the group pairs between two code-0 markers. */
class Rec {
  constructor(readonly type: string, readonly pairs: Pair[]) {}
  str(code: number): string | undefined { return this.pairs.find((p) => p[0] === code)?.[1]; }
  num(code: number, dflt = 0): number {
    const v = this.str(code);
    const n = v === undefined ? NaN : Number(v);
    return Number.isFinite(n) ? n : dflt;
  }
  has(code: number): boolean { return this.pairs.some((p) => p[0] === code); }
  all(code: number): string[] { return this.pairs.filter((p) => p[0] === code).map((p) => p[1]); }
}

const records = (pairs: Pair[], from: number, to: number): Rec[] => {
  const out: Rec[] = [];
  let cur: Rec | null = null;
  for (let i = from; i < to; i++) {
    const [c, v] = pairs[i]!;
    if (c === 0) { cur = new Rec(v.trim().toUpperCase(), []); out.push(cur); } else cur?.pairs.push([c, v]);
  }
  return out;
};

const readColor = (r: Rec): Color => {
  if (r.has(420)) {
    const v = r.num(420) >>> 0;
    return { kind: 'rgb', r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
  }
  if (!r.has(62)) return { kind: 'aci', index: 256 };
  const i = Math.abs(Math.trunc(r.num(62)));
  return { kind: 'aci', index: i >= 0 && i <= 256 ? i : 256 };
};

const readTransparency = (r: Rec): number => {
  if (!r.has(440)) return -1;
  const v = r.num(440) >>> 0;
  if ((v & 0x02000000) === 0) return -1;
  return Math.max(0, Math.min(90, Math.round(((255 - (v & 255)) / 255) * 100)));
};

export interface ReadOptions { maxEntities?: number }

export const readDxf = (text: string, opts: ReadOptions = {}): DxfReadResult => {
  const maxEntities = opts.maxEntities ?? 2_000_000;
  const pairs = tokenize(text.replace(/^﻿/, ''));
  const warnings: string[] = [];
  const skipped = new Map<string, number>();
  const skip = (what: string) => skipped.set(what, (skipped.get(what) ?? 0) + 1);

  // Locate sections.
  const sections = new Map<string, [number, number]>();
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i]![0] === 0 && pairs[i]![1].trim() === 'SECTION' && pairs[i + 1]?.[0] === 2) {
      const name = pairs[i + 1]![1].trim().toUpperCase();
      let j = i + 2;
      while (j < pairs.length && !(pairs[j]![0] === 0 && pairs[j]![1].trim() === 'ENDSEC')) j++;
      sections.set(name, [i + 2, j]);
      i = j;
    }
  }
  if (!sections.has('ENTITIES')) throw new DxfError('No ENTITIES section found — is this a DXF file?');

  const sysvars: DocumentSnapshot['sysvars'] = {};
  const header = sections.get('HEADER');
  if (header) {
    for (let i = header[0]; i < header[1]; i++) {
      if (pairs[i]![0] !== 9) continue;
      const name = pairs[i]![1].trim(), val = pairs[i + 1]?.[1];
      const num = Number(val);
      if (name === '$INSUNITS' && Number.isFinite(num)) sysvars.INSUNITS = num;
      if (name === '$LTSCALE' && num > 0) sysvars.LTSCALE = num;
      if (name === '$LUPREC' && Number.isInteger(num) && num >= 0 && num <= 8) sysvars.LUPREC = num;
    }
  }

  const layers = new Map<string, Layer>([['0', defaultLayer('0')]]);
  const tables = sections.get('TABLES');
  if (tables) {
    for (const r of records(pairs, tables[0], tables[1])) {
      if (r.type !== 'LAYER') continue;
      const name = safeLayerName(r.str(2) ?? '0');
      const aci = Math.trunc(r.num(62, 7));
      const flags = r.num(70);
      const color: Color = r.has(420) ? readColor(r) : { kind: 'aci', index: Math.min(255, Math.max(1, Math.abs(aci) || 7)) };
      const lw = r.has(370) ? r.num(370) : -3;
      layers.set(name, defaultLayer(name, {
        color, on: aci >= 0, frozen: (flags & 1) !== 0, locked: (flags & 4) !== 0,
        linetype: normLinetype(r.str(6) ?? 'Continuous').replace(/^By(Layer|Block)$/, 'Continuous'),
        lineweight: lw >= 0 || lw === -3 ? lw : -3,
        plot: r.has(290) ? r.str(290)?.trim() !== '0' : true,
        transparency: Math.max(0, readTransparency(r)),
      }));
    }
  }

  const entities: CadEntity[] = [];
  let handle = 0x100;
  const ents = records(pairs, sections.get('ENTITIES')![0], sections.get('ENTITIES')![1]);
  const base = (r: Rec): EntityBase => {
    const layer = safeLayerName(r.str(8) ?? '0');
    if (!layers.has(layer)) layers.set(layer, defaultLayer(layer));
    const lw = r.has(370) ? r.num(370) : -1;
    return {
      handle: (handle++).toString(16).toUpperCase(), layer, color: readColor(r), linetype: normLinetype(r.str(6)),
      lineweight: lw >= -3 ? lw : -1, transparency: readTransparency(r), space: 'model',
    };
  };
  const push = (e: CadEntity) => {
    if (entities.length >= maxEntities) throw new DxfError(`Drawing has more than ${maxEntities} objects.`);
    entities.push(e);
  };
  /** OCS with extrusion (0,0,-1): mirrored in X (common in files from mirrored arcs/blocks). */
  const flipped = (r: Rec) => r.num(230, 1) < -0.999999;
  const nonPlanar = (r: Rec) => r.has(230) && Math.abs(Math.abs(r.num(230, 1)) - 1) > 1e-6;
  const fin = (...v: number[]) => v.every(Number.isFinite);

  for (let i = 0; i < ents.length; i++) {
    const r = ents[i]!;
    if (r.num(67) === 1) { skip('paper-space objects'); if (r.type === 'POLYLINE') while (i + 1 < ents.length && ents[i + 1]!.type !== 'SEQEND') i++; continue; }
    if (nonPlanar(r)) { skip(`${r.type} (not in the XY plane)`); continue; }
    const sx = flipped(r) ? -1 : 1;
    switch (r.type) {
      case 'LINE': {
        const g = [r.num(10), r.num(20), r.num(11), r.num(21)];
        if (fin(...g)) push({ ...base(r), type: 'LINE', start: { x: g[0]!, y: g[1]! }, end: { x: g[2]!, y: g[3]! } });
        break;
      }
      case 'POINT': push({ ...base(r), type: 'POINT', position: { x: r.num(10), y: r.num(20) } }); break;
      case 'CIRCLE': {
        const rad = r.num(40);
        if (rad > 0) push({ ...base(r), type: 'CIRCLE', center: { x: sx * r.num(10), y: r.num(20) }, radius: rad });
        break;
      }
      case 'ARC': {
        const rad = r.num(40);
        if (!(rad > 0)) break;
        let a0 = (r.num(50) * Math.PI) / 180, a1 = (r.num(51) * Math.PI) / 180;
        if (sx < 0) [a0, a1] = [Math.PI - a1, Math.PI - a0];
        push({ ...base(r), type: 'ARC', center: { x: sx * r.num(10), y: r.num(20) }, radius: rad, startAngle: normAngle(a0), endAngle: normAngle(a1) });
        break;
      }
      case 'TEXT': case 'MTEXT': {
        const raw = r.type === 'MTEXT' ? [...r.all(3), r.str(1) ?? ''].join('') : (r.str(1) ?? '');
        const value = r.type === 'MTEXT' ? mtextPlain(raw) : unescapeText(raw);
        const height = r.num(40, 2.5);
        if (!value || !(height > 0)) break;
        let rot = (r.num(50) * Math.PI) / 180;
        if (r.type === 'MTEXT' && r.has(11)) rot = Math.atan2(r.num(21), r.num(11));
        // MTEXT anchors at its top-left by default; place the baseline one height below.
        const attach = r.type === 'MTEXT' ? r.num(71, 1) : 0;
        const drop = attach >= 1 && attach <= 3 ? height : 0;
        push({
          ...base(r), type: 'TEXT', position: { x: sx * r.num(10) + Math.sin(rot) * drop, y: r.num(20) - Math.cos(rot) * drop },
          height, rotation: rot, value: value.slice(0, 5000), style: r.str(7) ?? 'Standard',
        });
        if (r.type === 'MTEXT' && raw.includes('\\P')) skip('MTEXT line breaks (joined into one line)');
        break;
      }
      case 'LWPOLYLINE': {
        const xs = r.pairs.filter((p) => p[0] === 10).length;
        const verts: PolylineVertex[] = [];
        let cur: PolylineVertex | null = null;
        for (const [c, v] of r.pairs) {
          if (c === 10) { cur = { x: sx * Number(v), y: 0, bulge: 0 }; verts.push(cur); }
          else if (c === 20 && cur) cur.y = Number(v);
          else if (c === 42 && cur) cur.bulge = sx * Number(v);
          else if (c === 40 && cur && Number(v) > 0) cur.startWidth = Number(v);
          else if (c === 41 && cur && Number(v) > 0) cur.endWidth = Number(v);
        }
        if (xs >= 2 && verts.every((v) => fin(v.x, v.y, v.bulge))) {
          push({ ...base(r), type: 'LWPOLYLINE', vertices: verts, closed: (r.num(70) & 1) !== 0, constantWidth: Math.max(0, r.num(43)) });
        }
        break;
      }
      case 'POLYLINE': {
        const flags = r.num(70);
        const verts: PolylineVertex[] = [];
        while (i + 1 < ents.length && ents[i + 1]!.type === 'VERTEX') {
          const v = ents[++i]!;
          if (v.num(70) & 16) continue; // spline frame control point
          const w0 = v.num(40), w1 = v.num(41);
          verts.push({ x: sx * v.num(10), y: v.num(20), bulge: sx * v.num(42), ...((w0 > 0 || w1 > 0) && { startWidth: Math.max(0, w0), endWidth: Math.max(0, w1) }) });
        }
        if (ents[i + 1]?.type === 'SEQEND') i++;
        if (flags & (16 | 64)) { skip('polyface/polygon meshes'); break; }
        if (verts.length >= 2) {
          push({ ...base(r), type: 'LWPOLYLINE', vertices: flags & 8 ? verts.map((v) => ({ ...v, bulge: 0 })) : verts, closed: (flags & 1) !== 0, constantWidth: Math.max(0, r.num(40)) });
          if (flags & 8) skip('3D polylines (flattened to 2D)');
        }
        break;
      }
      case 'ELLIPSE': {
        const ratio = r.num(40, 1);
        const maj = { x: sx * r.num(11), y: r.num(21) };
        if (!(ratio > 0 && ratio <= 1) || Math.hypot(maj.x, maj.y) === 0) break;
        let p0 = r.num(41), p1 = r.num(42, Math.PI * 2);
        if (sx < 0) [p0, p1] = [Math.PI - p1, Math.PI - p0];
        push({ ...base(r), type: 'ELLIPSE', center: { x: sx * r.num(10), y: r.num(20) }, majorAxis: maj, ratio, startParam: p0, endParam: p1 });
        break;
      }
      case 'RAY': case 'XLINE': {
        const dir = { x: r.num(11), y: r.num(21) };
        if (Math.hypot(dir.x, dir.y) > 0) push({ ...base(r), type: r.type, base: { x: r.num(10), y: r.num(20) }, dir });
        break;
      }
      case 'SPLINE': {
        // Fit points if present (the curve passes through them), otherwise control points.
        const fitX = r.all(11).map(Number), fitY = r.all(21).map(Number);
        const ctlX = r.all(10).map(Number), ctlY = r.all(20).map(Number);
        const [xs, ys] = fitX.length >= 2 ? [fitX, fitY] : [ctlX, ctlY];
        const verts = xs.map((x, k) => ({ x, y: ys[k] ?? 0, bulge: 0 })).filter((v) => fin(v.x, v.y));
        if (verts.length >= 2) { push({ ...base(r), type: 'LWPOLYLINE', vertices: verts, closed: (r.num(70) & 1) !== 0, constantWidth: 0 }); skip('splines (approximated as polylines)'); }
        break;
      }
      case 'VERTEX': case 'SEQEND': break;
      case 'INSERT': skip('block references (blocks arrive in a later phase)'); break;
      case 'DIMENSION': skip('dimensions (dimensions arrive in a later phase)'); break;
      default: skip(r.type);
    }
  }

  for (const [what, n] of skipped) warnings.push(`${n} × ${what}`);
  const stats: Record<string, number> = {};
  for (const e of entities) stats[e.type] = (stats[e.type] ?? 0) + 1;
  return { snapshot: { format: 'opencad.document', version: 1, sysvars, layers: [...layers.values()], entities }, warnings, stats };
};

// ─── Writer ──────────────────────────────────────────────────────────────

const num = (v: number): string => {
  if (!Number.isFinite(v)) return '0.0';
  const s = String(Number(v.toPrecision(15)));
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};
const deg = (rad: number) => (normAngle(rad) * 180) / Math.PI;

/** Non-ASCII → \U+XXXX (AutoCAD's own escape); newlines are not allowed in TEXT. */
const escapeText = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, (ch) => `\\U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
const dxfName = (s: string) => s.replace(/[^\x20-\x7e]/g, '_');

const aciOf = (c: Color): number => (c.kind === 'rgb' ? rgbToAci(c.r, c.g, c.b) : c.index);

export interface WriteResult { text: string; warnings: string[] }

export const writeDxf = (snap: DocumentSnapshot): WriteResult => {
  const out: string[] = [];
  const g = (code: number, value: string | number) => { out.push(String(code), typeof value === 'number' ? (Number.isInteger(value) && code >= 60 && code < 100 ? String(value) : num(value)) : value); };
  const warnings: string[] = [];
  let infinite = 0, solids = 0, hatches = 0, inserts = 0;

  const usedLt = new Set<string>(['CONTINUOUS']);
  for (const l of snap.layers) usedLt.add(l.linetype.toUpperCase());
  for (const e of snap.entities) if (!/^by(layer|block)$/i.test(e.linetype)) usedLt.add(e.linetype.toUpperCase());

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const ext = (x: number, y: number) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };

  const e0 = (type: string, e: CadEntity) => {
    const save = out.length;
    g(0, type); g(8, dxfName(e.layer));
    if (/^byblock$/i.test(e.linetype)) g(6, 'BYBLOCK');
    else if (!/^bylayer$/i.test(e.linetype)) g(6, dxfName(e.linetype).toUpperCase());
    const aci = aciOf(e.color);
    if (aci !== 256) g(62, aci);
    return save;
  };

  // R12 export writes block references as their (exploded) contents.
  const flatEntities = snap.entities.flatMap((e) => (e.type === 'INSERT' ? (inserts++, leafEntities(e)) : leafEntities(e)));
  for (const e of flatEntities) {
    if ((e.space ?? 'model') !== 'model') continue;
    switch (e.type) {
      case 'LINE': e0('LINE', e); g(10, e.start.x); g(20, e.start.y); g(30, 0); g(11, e.end.x); g(21, e.end.y); g(31, 0); ext(e.start.x, e.start.y); ext(e.end.x, e.end.y); break;
      case 'POINT': e0('POINT', e); g(10, e.position.x); g(20, e.position.y); g(30, 0); ext(e.position.x, e.position.y); break;
      case 'CIRCLE': e0('CIRCLE', e); g(10, e.center.x); g(20, e.center.y); g(30, 0); g(40, e.radius); ext(e.center.x - e.radius, e.center.y - e.radius); ext(e.center.x + e.radius, e.center.y + e.radius); break;
      case 'ARC': e0('ARC', e); g(10, e.center.x); g(20, e.center.y); g(30, 0); g(40, e.radius); g(50, deg(e.startAngle)); g(51, deg(e.endAngle)); ext(e.center.x - e.radius, e.center.y - e.radius); ext(e.center.x + e.radius, e.center.y + e.radius); break;
      case 'TEXT': e0('TEXT', e); g(10, e.position.x); g(20, e.position.y); g(30, 0); g(40, e.height); g(1, escapeText(e.value)); if (e.rotation) g(50, deg(e.rotation)); g(7, 'STANDARD'); ext(e.position.x, e.position.y); break;
      case 'LWPOLYLINE': {
        e0('POLYLINE', e); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, e.closed ? 1 : 0);
        if (e.constantWidth > 0) { g(40, e.constantWidth); g(41, e.constantWidth); }
        for (const v of e.vertices) {
          g(0, 'VERTEX'); g(8, dxfName(e.layer)); g(10, v.x); g(20, v.y); g(30, 0);
          if (v.startWidth !== undefined || v.endWidth !== undefined) { g(40, v.startWidth ?? 0); g(41, v.endWidth ?? 0); }
          if (v.bulge) g(42, v.bulge); ext(v.x, v.y);
        }
        g(0, 'SEQEND'); g(8, dxfName(e.layer));
        break;
      }
      case 'ELLIPSE': {
        // R12 has no ELLIPSE: write the same 64-segment polyline the kernel uses.
        const pts: [number, number][] = [];
        for (const p of toPrims(e)) if (p.kind === 'line') { if (!pts.length) pts.push([p.p.x, p.p.y]); pts.push([p.p.x + p.d.x, p.p.y + p.d.y]); }
        e0('POLYLINE', e); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, 0);
        for (const [x, y] of pts) { g(0, 'VERTEX'); g(8, dxfName(e.layer)); g(10, x); g(20, y); g(30, 0); ext(x, y); }
        g(0, 'SEQEND'); g(8, dxfName(e.layer));
        break;
      }
      case '3DSOLID': {
        // No ACIS in R12: export the display edges as 3D lines.
        for (const poly of solidWorldMesh(e).edges) {
          for (let k = 0; k + 5 < poly.length; k += 3) {
            e0('LINE', e);
            g(10, poly[k]!); g(20, poly[k + 1]!); g(30, poly[k + 2]!); g(11, poly[k + 3]!); g(21, poly[k + 4]!); g(31, poly[k + 5]!);
            ext(poly[k]!, poly[k + 1]!);
          }
        }
        solids++;
        break;
      }
      case 'RAY': case 'XLINE': infinite++; break;
      case 'HATCH': {
        // R12 has no HATCH entity: write the boundary loops, plus the pattern lines for non-solid hatches.
        const segs = e.pattern === 'SOLID' || e.gradient ? [] : hatchSegments(e, hatchRings(e), patternUnit(snap.sysvars.INSUNITS)) ?? [];
        for (let i = 0; i < segs.length; i += 4) { e0('LINE', e); g(10, segs[i]!); g(20, segs[i + 1]!); g(30, 0); g(11, segs[i + 2]!); g(21, segs[i + 3]!); g(31, 0); ext(segs[i]!, segs[i + 1]!); }
        for (const l of e.loops) {
          e0('POLYLINE', e); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, 1);
          for (const v of l) { g(0, 'VERTEX'); g(8, dxfName(e.layer)); g(10, v.x); g(20, v.y); g(30, 0); if (v.bulge) g(42, v.bulge); ext(v.x, v.y); }
          g(0, 'SEQEND'); g(8, dxfName(e.layer));
        }
        hatches++;
        break;
      }
    }
  }
  if (inserts) warnings.push(`${inserts} × block references were exported as their individual objects.`);
  if (hatches) warnings.push(`${hatches} × hatches were exported as boundary polylines plus pattern lines (R12 DXF has no HATCH entity).`);
  if (solids) warnings.push(`${solids} × 3D solids were exported as edge lines (R12 DXF cannot store solids).`);
  if (infinite) warnings.push(`${infinite} × rays/construction lines were skipped (not part of R12 DXF).`);
  const body = out.splice(0);
  if (!(minX <= maxX)) { minX = minY = 0; maxX = maxY = 0; }

  // HEADER
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1009');
  g(9, '$INSBASE'); g(10, 0); g(20, 0); g(30, 0);
  g(9, '$EXTMIN'); g(10, minX); g(20, minY); g(30, 0);
  g(9, '$EXTMAX'); g(10, maxX); g(20, maxY); g(30, 0);
  g(9, '$LTSCALE'); g(40, Number(snap.sysvars.LTSCALE) || 1);
  g(9, '$INSUNITS'); g(70, Number(snap.sysvars.INSUNITS) || 4);
  g(0, 'ENDSEC');
  // TABLES
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, usedLt.size);
  for (const name of usedLt) {
    const pat = linetypePattern(name);
    g(0, 'LTYPE'); g(2, dxfName(name)); g(70, 0); g(3, name === 'CONTINUOUS' ? 'Solid line' : name); g(72, 65); g(73, pat.length);
    g(40, pat.reduce((s, v) => s + Math.abs(v), 0));
    for (const v of pat) g(49, v);
  }
  g(0, 'ENDTAB');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, snap.layers.length);
  for (const l of snap.layers) {
    const aci = aciOf(l.color) || 7;
    g(0, 'LAYER'); g(2, dxfName(l.name)); g(70, (l.frozen ? 1 : 0) | (l.locked ? 4 : 0)); g(62, l.on ? aci : -aci); g(6, dxfName(l.linetype).toUpperCase());
  }
  g(0, 'ENDTAB');
  g(0, 'TABLE'); g(2, 'STYLE'); g(70, 1);
  g(0, 'STYLE'); g(2, 'STANDARD'); g(70, 0); g(40, 0); g(41, 1); g(50, 0); g(71, 0); g(42, 2.5); g(3, 'txt'); g(4, '');
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'BLOCKS'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  for (const line of body) out.push(line);
  g(0, 'ENDSEC'); g(0, 'EOF');
  return { text: `${out.join('\r\n')}\r\n`, warnings };
};
