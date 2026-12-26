import type { Layer, TextEntity } from '@opencad/cad-core';
import { colorRgb, effectiveColor, effectiveTransparency, isAci7 } from './colors';
import { FLAG_ACI7 } from './tessellate';

/**
 * Glyph atlas for TEXT. Glyphs are rasterised once (on demand, so any Unicode
 * character works) into a 2048² canvas and drawn as instanced quads lying in
 * the text's plane — they rotate, scale and orbit with the drawing.
 *
 * Fonts: an open sans-serif stack stands in for SHX fonts (see
 * docs/SPEC-ADDENDUM.md — SHX fonts are Autodesk assets).
 */
const FONT_PX = 48;
const CELL = 64;
const PAD_X = 8;
const BASELINE = 50;
const ATLAS = 2048;
const FONT = `${FONT_PX}px "Liberation Sans", Arial, Helvetica, sans-serif`;

/** Glyph quad in em units relative to the pen position (x0, y0, x1, y1). */
export const GLYPH_CELL_EM: [number, number, number, number] = [
  -PAD_X / FONT_PX, -(CELL - BASELINE) / FONT_PX, (CELL - PAD_X) / FONT_PX, BASELINE / FONT_PX,
];

interface Glyph { u0: number; v0: number; u1: number; v1: number; advance: number }

/** AutoCAD control codes: %%d degree, %%p plus/minus, %%c diameter, %%% percent. */
export const decodeText = (s: string): string =>
  s.replace(/%%([dpc%])/gi, (_, c: string) => ({ d: '°', p: '±', c: 'Ø', '%': '%' })[c.toLowerCase()] ?? '');

export class GlyphAtlas {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private glyphs = new Map<string, Glyph>();
  private next = 0;
  /** Bumped whenever a glyph is added (texture must be re-uploaded). */
  version = 0;
  /** Cap height as a fraction of the em (TEXT height is cap height). */
  readonly capRatio: number;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = ATLAS;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: false })!;
    this.ctx.font = FONT;
    this.ctx.textBaseline = 'alphabetic';
    this.ctx.fillStyle = '#fff';
    const m = this.ctx.measureText('H');
    this.capRatio = (m.actualBoundingBoxAscent || FONT_PX * 0.716) / FONT_PX;
    for (let c = 32; c < 127; c++) this.get(String.fromCharCode(c));
  }

  get(ch: string): Glyph {
    let g = this.glyphs.get(ch);
    if (g) return g;
    const perRow = ATLAS / CELL;
    if (this.next >= perRow * perRow) return this.glyphs.get('?')!;
    const col = this.next % perRow, row = Math.floor(this.next / perRow);
    this.next++;
    const x = col * CELL, y = row * CELL;
    this.ctx.fillText(ch, x + PAD_X, y + BASELINE);
    // Texture v runs bottom-up (flipY), so v0 is the cell's bottom edge.
    g = {
      u0: x / ATLAS, u1: (x + CELL) / ATLAS,
      v0: 1 - (y + CELL) / ATLAS, v1: 1 - y / ATLAS,
      advance: this.ctx.measureText(ch).width / FONT_PX,
    };
    this.glyphs.set(ch, g);
    this.version++;
    return g;
  }

  /** Width of a string in em units. */
  measure(s: string): number {
    let w = 0;
    for (const ch of s) w += this.get(ch).advance;
    return w;
  }
}

/** Per-glyph instance records: f32 × 11 (origin xyz, axes, uv), u8 × 8 (rgba, flags). */
export const TEXT_F32 = 11;
export const TEXT_U8 = 8;

export class TextBuilder {
  f32 = new Float32Array(64 * TEXT_F32);
  u8 = new Uint8Array(64 * TEXT_U8);
  count = 0;
  constructor(public atlas: GlyphAtlas, public ox = 0, public oy = 0, public oz = 0) {}

  reset(ox: number, oy: number, oz: number): void { this.ox = ox; this.oy = oy; this.oz = oz; this.count = 0; }

  private ensure(n: number): void {
    if ((this.count + n) * TEXT_F32 <= this.f32.length) return;
    let cap = this.f32.length / TEXT_F32;
    while (cap < this.count + n) cap *= 2;
    const f = new Float32Array(cap * TEXT_F32); f.set(this.f32); this.f32 = f;
    const u = new Uint8Array(cap * TEXT_U8); u.set(this.u8); this.u8 = u;
  }

  add(e: TextEntity, layers: Map<string, Layer>): void {
    const text = decodeText(e.value);
    const em = e.height / this.atlas.capRatio;
    const c = Math.cos(e.rotation), s = Math.sin(e.rotation);
    const color = effectiveColor(e, layers);
    const [r, g, b] = colorRgb(color);
    const a = Math.round(255 * (1 - effectiveTransparency(e, layers) / 100));
    const flags = isAci7(color) ? FLAG_ACI7 : 0;
    // Italic: the glyph's up axis leans forward; bold: each glyph drawn twice, a hair apart (faux bold).
    const lean = e.italic ? 0.21 : 0;
    const passes = e.bold ? [0, 0.045] : [0];
    this.ensure(text.length * passes.length);
    let pen = 0;
    for (const ch of text) {
      const gl = this.atlas.get(ch);
      if (ch !== ' ') {
        for (const dx of passes) {
          const px = e.position.x + c * (pen + dx) * em, py = e.position.y + s * (pen + dx) * em;
          let i = this.count * TEXT_F32;
          const f = this.f32;
          f[i++] = px - this.ox; f[i++] = py - this.oy; f[i++] = -this.oz;
          f[i++] = c * em; f[i++] = s * em; f[i++] = (-s + c * lean) * em; f[i++] = (c + s * lean) * em;
          f[i++] = gl.u0; f[i++] = gl.v0; f[i++] = gl.u1; f[i] = gl.v1;
          let j = this.count * TEXT_U8;
          this.u8[j++] = r; this.u8[j++] = g; this.u8[j++] = b; this.u8[j++] = a; this.u8[j] = flags;
          this.count++;
        }
      }
      pen += gl.advance * (e.bold ? 1.08 : 1);
    }
  }

  finish(): { f32: Float32Array; u8: Uint8Array; count: number } {
    return { f32: this.f32.slice(0, this.count * TEXT_F32), u8: this.u8.slice(0, this.count * TEXT_U8), count: this.count };
  }
}
