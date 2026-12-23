import {
  colorRgb, effectiveColor, effectiveTransparency, hatchRings, isAci7, loopPoints, pointInRing,
  type CadEntity, type Color, type HatchEntity, type Layer, type PolylineEntity, type Vec2,
} from '@opencad/cad-core';
import { ShapeUtils, Vector2 } from 'three';

/**
 * Filled areas: SOLID and gradient hatches, wide polylines and donuts.
 * Triangles are packed per chunk like the linework:
 *   f32 × 7 per vertex: x y z (chunk-relative), gradient kind, u, p, 0
 *   u8 × 8 per vertex:  colour 1 rgba, colour 2 rgb, flags (1 = colour 1 is ACI 7, 2 = colour 2 is ACI 7)
 * The fragment shader mixes the two colours by the gradient kind, so a
 * gradient needs no more triangles than a solid fill.
 */
export const FILL_F32 = 7;
export const FILL_U8 = 8;

export const GRADIENT_KIND: Record<string, number> = {
  LINEAR: 1, CYLINDER: 2, INVCYLINDER: 3, SPHERICAL: 4, INVSPHERICAL: 5, HEMISPHERICAL: 6, CURVED: 7,
};

export class FillBuilder {
  f32 = new Float32Array(256 * FILL_F32);
  u8 = new Uint8Array(256 * FILL_U8);
  count = 0; // vertices
  ox = 0; oy = 0;

  reset(ox: number, oy: number): void { this.ox = ox; this.oy = oy; this.count = 0; }

  private grow(): void {
    const f = new Float32Array(this.f32.length * 2); f.set(this.f32); this.f32 = f;
    const u = new Uint8Array(this.u8.length * 2); u.set(this.u8); this.u8 = u;
  }

  // Style of the entity being added.
  c1: [number, number, number, number] = [255, 255, 255, 255];
  c2: [number, number, number] = [255, 255, 255];
  flags = 0;
  kind = 0;
  /** Gradient frame: u along the gradient direction (0..1), p across it (-1..1). */
  gx = 0; gy = 0; gux = 1; guy = 0; gL = 1; gW = 1;

  vertex(x: number, y: number): void {
    if ((this.count + 1) * FILL_F32 > this.f32.length) this.grow();
    let i = this.count * FILL_F32;
    const dx = x - this.gx, dy = y - this.gy;
    const u = (dx * this.gux + dy * this.guy) / this.gL + 0.5;
    const p = (-dx * this.guy + dy * this.gux) / this.gW;
    const f = this.f32;
    f[i++] = x - this.ox; f[i++] = y - this.oy; f[i++] = 0; f[i++] = this.kind; f[i++] = u; f[i++] = p; f[i] = 0;
    let j = this.count * FILL_U8;
    const b = this.u8;
    b[j++] = this.c1[0]; b[j++] = this.c1[1]; b[j++] = this.c1[2]; b[j++] = this.c1[3];
    b[j++] = this.c2[0]; b[j++] = this.c2[1]; b[j++] = this.c2[2]; b[j] = this.flags;
    this.count++;
  }

  tri(a: Vec2, b: Vec2, c: Vec2): void { this.vertex(a.x, a.y); this.vertex(b.x, b.y); this.vertex(c.x, c.y); }

  finish(): { f32: Float32Array; u8: Uint8Array; count: number } {
    return { f32: this.f32.slice(0, this.count * FILL_F32), u8: this.u8.slice(0, this.count * FILL_U8), count: this.count };
  }
}

const setColors = (fb: FillBuilder, e: CadEntity, layers: Map<string, Layer>, c2: Color | null) => {
  const c = effectiveColor(e, layers);
  const [r, g, b] = colorRgb(c);
  fb.c1 = [r, g, b, Math.round(255 * (1 - effectiveTransparency(e, layers) / 100))];
  const second = c2 ?? c;
  fb.c2 = colorRgb(second);
  fb.flags = (isAci7(c) ? 1 : 0) | (isAci7(second) ? 2 : 0);
};

/** True when the entity contributes filled triangles. */
export const hasFill = (e: CadEntity): boolean =>
  (e.type === 'HATCH' && (e.pattern === 'SOLID' || !!e.gradient)) || (e.type === 'LWPOLYLINE' && isWide(e));

/** Global width, or any segment with its own start/end width (PLINE Width, arrows). */
export const isWide = (e: PolylineEntity): boolean =>
  e.constantWidth > 0 || e.vertices.some((v) => (v.startWidth ?? 0) > 0 || (v.endWidth ?? 0) > 0);

/** Triangulate rings with the even-odd rule (each ring's nesting depth decides hole vs outline). */
export const triangulateRings = (rings: Vec2[][], emit: (a: Vec2, b: Vec2, c: Vec2) => void): void => {
  const rs = rings.filter((r) => r.length >= 3);
  const depth = rs.map((r, i) => rs.reduce((d, o, j) => (j !== i && pointInRing(r[0]!, o) ? d + 1 : d), 0));
  rs.forEach((outer, i) => {
    if (depth[i]! % 2 !== 0) return;
    // Holes: rings one level deeper that sit inside this one.
    const holes = rs.filter((h, j) => depth[j] === depth[i]! + 1 && pointInRing(h[0]!, outer));
    const contour = outer.map((p) => new Vector2(p.x, p.y));
    const hv = holes.map((h) => h.map((p) => new Vector2(p.x, p.y)));
    const all = [...outer, ...holes.flat()];
    for (const [a, b, c] of ShapeUtils.triangulateShape(contour, hv)) emit(all[a!]!, all[b!]!, all[c!]!);
  });
};

const addHatch = (fb: FillBuilder, e: HatchEntity, layers: Map<string, Layer>, lod: number) => {
  setColors(fb, e, layers, e.gradient?.color2 ?? null);
  const rings = e.loops.map((l) => loopPoints(l, Math.max(lod * 0.25, 1e-9)));
  const exact = hatchRings(e);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of exact) for (const p of r) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  fb.kind = e.gradient ? GRADIENT_KIND[e.gradient.name] ?? 1 : 0;
  const a = e.gradient?.angle ?? 0;
  fb.gux = Math.cos(a); fb.guy = Math.sin(a);
  fb.gx = (minX + maxX) / 2; fb.gy = (minY + maxY) / 2;
  // Extent of the box along and across the gradient direction.
  const w = maxX - minX, h = maxY - minY;
  fb.gL = Math.max(1e-12, Math.abs(w * fb.gux) + Math.abs(h * fb.guy));
  fb.gW = Math.max(1e-12, (Math.abs(w * fb.guy) + Math.abs(h * fb.gux)) / 2);
  triangulateRings(rings, (p, q, r) => fb.tri(p, q, r));
};

/** Wide polyline / donut as a triangle strip per segment, with bevel joins. */
const addWide = (fb: FillBuilder, e: PolylineEntity, layers: Map<string, Layer>, lod: number) => {
  setColors(fb, e, layers, null);
  fb.kind = 0;
  const vs = e.vertices, n = e.closed ? vs.length : vs.length - 1;
  let prevL: Vec2 | null = null, prevR: Vec2 | null = null;
  let firstL: Vec2 | null = null, firstR: Vec2 | null = null;
  for (let i = 0; i < n; i++) {
    const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) continue;
    // Half-width tapers linearly along the segment.
    const hw0 = (a.startWidth ?? e.constantWidth) / 2, hw1 = (a.endWidth ?? e.constantWidth) / 2;
    const hw = Math.max(hw0, hw1);
    // Sample the centre line of the segment with its normals.
    const pts: { p: Vec2; nx: number; ny: number }[] = [];
    if (Math.abs(a.bulge) < 1e-12) {
      const nx = -(b.y - a.y) / chord, ny = (b.x - a.x) / chord;
      pts.push({ p: a, nx, ny }, { p: b, nx, ny });
    } else {
      const sweep = 4 * Math.atan(a.bulge);
      const r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
      const hh = r * Math.cos(sweep / 2) * Math.sign(a.bulge);
      const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * hh, cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * hh;
      const a0 = Math.atan2(a.y - cy, a.x - cx);
      const step = r + hw > lod ? 2 * Math.acos(Math.max(-1, 1 - (lod * 0.25) / (r + hw))) : Math.PI / 4;
      const k = Math.min(1024, Math.max(4, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-3))));
      const sg = Math.sign(sweep);
      for (let j = 0; j <= k; j++) {
        const t = a0 + (sweep * j) / k;
        // Left normal of a CCW arc points to the centre.
        pts.push({ p: { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) }, nx: -Math.cos(t) * sg, ny: -Math.sin(t) * sg });
      }
    }
    const last = pts.length - 1;
    for (let j = 0; j + 1 < pts.length; j++) {
      const s = pts[j]!, t = pts[j + 1]!;
      const ws = hw0 + ((hw1 - hw0) * j) / last, wt = hw0 + ((hw1 - hw0) * (j + 1)) / last;
      const sl = { x: s.p.x + s.nx * ws, y: s.p.y + s.ny * ws }, sr = { x: s.p.x - s.nx * ws, y: s.p.y - s.ny * ws };
      const tl = { x: t.p.x + t.nx * wt, y: t.p.y + t.ny * wt }, tr = { x: t.p.x - t.nx * wt, y: t.p.y - t.ny * wt };
      if (j === 0) {
        if (prevL && prevR && ws > 0) { fb.tri(a, prevL, sl); fb.tri(a, prevR, sr); }
        if (!firstL) { firstL = sl; firstR = sr; }
      }
      fb.tri(sl, sr, tl); fb.tri(sr, tr, tl);
      prevL = tl; prevR = tr;
    }
  }
  if (e.closed && prevL && prevR && firstL && firstR) { const v = vs[0]!; fb.tri(v, prevL, firstL); fb.tri(v, prevR, firstR); }
};

export const fillEntity = (fb: FillBuilder, e: CadEntity, layers: Map<string, Layer>, lod: number): void => {
  if (e.type === 'HATCH' && (e.pattern === 'SOLID' || e.gradient)) addHatch(fb, e, layers, lod);
  else if (e.type === 'LWPOLYLINE' && isWide(e)) addWide(fb, e, layers, lod);
};
