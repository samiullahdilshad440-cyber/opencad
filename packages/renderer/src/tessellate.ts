import {
  ellipsePoint, hatchRings, hatchSegments, insertChildren, mtextLines, solidMesh, transformMesh, type CadEntity, type HatchEntity, type Layer, type SolidEntity, type SolidMesh,
} from '@opencad/cad-core';
import { colorRgb, effectiveColor, effectiveLineweight, effectiveTransparency, isAci7, lineweightPx } from './colors';
import { linetypeIndex } from './linetypes';

/**
 * Entity → GPU segment records.
 *
 * Every visible curve becomes straight segments packed into two typed arrays
 * (one draw call per chunk via instancing):
 *   f32 × 7: ax ay az bx by bz dist   — endpoints relative to the chunk origin
 *                                        (float64 subtraction on the CPU first,
 *                                        so float32 keeps sub-mm precision even
 *                                        at survey coordinates), and the
 *                                        distance along the curve at `a` for
 *                                        linetype patterns
 *   u8 × 8:  r g b a width×10 linetype flags 0
 */
export const F32_STRIDE = 7;
export const U8_STRIDE = 8;

export const FLAG_ACI7 = 1;       // white ⇄ black on light backgrounds
export const FLAG_SOLID_EDGE = 2; // edge of a 3D solid (hidden in shaded styles)
export const FLAG_POINT = 4;      // POINT entity: drawn as a dot of fixed pixel size

/** Chord tolerance in pixels: curves stay smooth until zoomed > 2× past their tessellation. */
const TOL_PX = 0.25;
const MAX_ARC_SEGMENTS = 4096;

export class SegmentBuilder {
  f32: Float32Array;
  u8: Uint8Array;
  count = 0;

  constructor(public ox = 0, public oy = 0, public oz = 0, capacity = 256) {
    this.f32 = new Float32Array(capacity * F32_STRIDE);
    this.u8 = new Uint8Array(capacity * U8_STRIDE);
  }

  reset(ox: number, oy: number, oz: number): void { this.ox = ox; this.oy = oy; this.oz = oz; this.count = 0; }

  private grow(): void {
    const f = new Float32Array(this.f32.length * 2); f.set(this.f32); this.f32 = f;
    const u = new Uint8Array(this.u8.length * 2); u.set(this.u8); this.u8 = u;
  }

  // Current style (set once per entity; avoids passing 6 args per segment).
  r = 255; g = 255; b = 255; a = 255; w = 10; lt = 0; flags = 0;

  seg(ax: number, ay: number, az: number, bx: number, by: number, bz: number, dist: number): void {
    if ((this.count + 1) * F32_STRIDE > this.f32.length) this.grow();
    let i = this.count * F32_STRIDE;
    const f = this.f32;
    f[i++] = ax - this.ox; f[i++] = ay - this.oy; f[i++] = az - this.oz;
    f[i++] = bx - this.ox; f[i++] = by - this.oy; f[i++] = bz - this.oz;
    f[i] = dist;
    let j = this.count * U8_STRIDE;
    const u = this.u8;
    u[j++] = this.r; u[j++] = this.g; u[j++] = this.b; u[j++] = this.a; u[j++] = this.w; u[j++] = this.lt; u[j] = this.flags;
    this.count++;
  }

  /** Polyline from flat xyz triples; returns the length walked. */
  polyline(p: ArrayLike<number>, closed: boolean, dist0 = 0): number {
    let d = dist0;
    const n = p.length / 3;
    const last = closed ? n : n - 1;
    for (let k = 0; k < last; k++) {
      const i = k * 3, j = ((k + 1) % n) * 3;
      const ax = p[i]!, ay = p[i + 1]!, az = p[i + 2]!, bx = p[j]!, by = p[j + 1]!, bz = p[j + 2]!;
      this.seg(ax, ay, az, bx, by, bz, d);
      d += Math.hypot(bx - ax, by - ay, bz - az);
    }
    return d;
  }

  /** CCW arc in the z = 0 plane; returns distance at its end. */
  arc(cx: number, cy: number, r: number, start: number, sweep: number, lod: number, dist0 = 0): number {
    const n = arcSegments(r, Math.abs(sweep), lod);
    const step = sweep / n;
    let px = cx + r * Math.cos(start), py = cy + r * Math.sin(start);
    const segLen = Math.abs(step) * r;
    let d = dist0;
    for (let k = 1; k <= n; k++) {
      const a = start + step * k;
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
      this.seg(px, py, 0, x, y, 0, d);
      d += segLen;
      px = x; py = y;
    }
    return d;
  }

  /** Trimmed copies of the filled part (for upload). */
  finish(): { f32: Float32Array; u8: Uint8Array; count: number } {
    return { f32: this.f32.slice(0, this.count * F32_STRIDE), u8: this.u8.slice(0, this.count * U8_STRIDE), count: this.count };
  }
}

/** Segments for an arc of radius r (world) and |sweep| at `lod` world-units-per-pixel. */
export const arcSegments = (r: number, sweep: number, lod: number): number => {
  const rpx = r / Math.max(lod, 1e-300);
  if (!(rpx > 0.5)) return Math.max(2, Math.ceil((sweep / (Math.PI * 2)) * 4));
  const step = rpx <= TOL_PX ? Math.PI / 2 : 2 * Math.acos(1 - TOL_PX / rpx);
  return Math.min(MAX_ARC_SEGMENTS, Math.max(2, Math.ceil(sweep / Math.max(step, 1e-6))));
};

export interface TessContext {
  layers: Map<string, Layer>;
  /** World units per pixel the chunk is tessellated for. */
  lod: number;
  isolines: number;
  /** Drawing units per pattern millimetre (patternUnit(INSUNITS)). */
  unit?: number;
}

/** Clipped pattern lines of a hatch (memoised per entity + unit); null = too dense to draw. */
const hatchCache = new WeakMap<HatchEntity, { unit: number; segs: number[] | null }>();
export const hatchLines = (e: HatchEntity, unit: number): number[] | null => {
  const hit = hatchCache.get(e);
  if (hit && hit.unit === unit) return hit.segs;
  const segs = hatchSegments(e, hatchRings(e), unit);
  hatchCache.set(e, { unit, segs });
  return segs;
};

/** Outline of a hatch's boundary loops (selection highlight, too-dense fallback). */
export const hatchOutline = (e: HatchEntity, b: SegmentBuilder): void => {
  for (const r of hatchRings(e)) {
    const flat: number[] = [];
    for (const p of r) flat.push(p.x, p.y, 0);
    b.polyline(flat, true);
  }
};

/** Display edges of a solid in world coordinates (memoised per entity + ISOLINES). */
const edgeCache = new WeakMap<SolidEntity, { iso: number; mesh: SolidMesh }>();
export const solidDisplayMesh = (e: SolidEntity, isolines: number): SolidMesh => {
  const hit = edgeCache.get(e);
  if (hit && hit.iso === isolines) return hit.mesh;
  const mesh = transformMesh(solidMesh(e.shape, { segments: 48, isolines }), e.matrix);
  edgeCache.set(e, { iso: isolines, mesh });
  return mesh;
};

/** Load the entity's resolved display style into the builder. */
export const applyStyle = (b: SegmentBuilder, e: CadEntity, layers: Map<string, Layer>): void => {
  const c = effectiveColor(e, layers);
  const [r, g, bl] = colorRgb(c);
  b.r = r; b.g = g; b.b = bl;
  b.a = Math.round(255 * (1 - effectiveTransparency(e, layers) / 100));
  b.w = Math.min(255, Math.round(lineweightPx(effectiveLineweight(e, layers)) * 10));
  b.lt = linetypeIndex(e, layers);
  b.flags = isAci7(c) ? FLAG_ACI7 : 0;
};

/**
 * Append an entity's segments. Infinite lines (RAY/XLINE) and TEXT glyphs are
 * not handled here: the renderer clips the former to the view every frame and
 * draws the latter from a glyph atlas.
 */
export const tessellateEntity = (e: CadEntity, b: SegmentBuilder, ctx: TessContext): void => {
  applyStyle(b, e, ctx.layers);
  const lod = ctx.lod;
  switch (e.type) {
    case 'LINE': b.seg(e.start.x, e.start.y, 0, e.end.x, e.end.y, 0, 0); return;
    case 'CIRCLE': b.arc(e.center.x, e.center.y, e.radius, 0, Math.PI * 2, lod); return;
    case 'ARC': {
      let sweep = e.endAngle - e.startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      b.arc(e.center.x, e.center.y, e.radius, e.startAngle, sweep, lod);
      return;
    }
    case 'LWPOLYLINE': {
      const vs = e.vertices;
      const n = e.closed ? vs.length : vs.length - 1;
      let d = 0;
      for (let i = 0; i < n; i++) {
        const a = vs[i]!, c = vs[(i + 1) % vs.length]!;
        if (Math.abs(a.bulge) < 1e-12) {
          b.seg(a.x, a.y, 0, c.x, c.y, 0, d);
          d += Math.hypot(c.x - a.x, c.y - a.y);
          continue;
        }
        // Bulge arc: sweep = 4·atan(bulge), signed (negative = clockwise).
        const sweep = 4 * Math.atan(a.bulge);
        const chord = Math.hypot(c.x - a.x, c.y - a.y);
        if (chord < 1e-15) continue;
        const r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
        const mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
        const h = r * Math.cos(sweep / 2) * Math.sign(a.bulge); // signed apothem
        const nx = -(c.y - a.y) / chord, ny = (c.x - a.x) / chord;
        const cx = mx + nx * h, cy = my + ny * h;
        d = b.arc(cx, cy, r, Math.atan2(a.y - cy, a.x - cx), sweep, lod, d);
      }
      return;
    }
    case 'ELLIPSE': {
      const major = Math.hypot(e.majorAxis.x, e.majorAxis.y);
      let sweep = e.endParam - e.startParam;
      if (Math.abs(sweep) < 1e-12 || Math.abs(Math.abs(sweep) - Math.PI * 2) < 1e-12) sweep = Math.PI * 2;
      while (sweep <= 0) sweep += Math.PI * 2;
      const n = arcSegments(major, sweep, lod);
      let prev = ellipsePoint(e, e.startParam), d = 0;
      for (let k = 1; k <= n; k++) {
        const p = ellipsePoint(e, e.startParam + (sweep * k) / n);
        b.seg(prev.x, prev.y, 0, p.x, p.y, 0, d);
        d += Math.hypot(p.x - prev.x, p.y - prev.y);
        prev = p;
      }
      return;
    }
    case 'POINT':
      b.flags |= FLAG_POINT;
      b.seg(e.position.x, e.position.y, 0, e.position.x, e.position.y, 0, 0);
      return;
    case '3DSOLID': {
      b.flags |= FLAG_SOLID_EDGE;
      b.lt = 0;
      for (const poly of solidDisplayMesh(e, ctx.isolines).edges) b.polyline(poly, false);
      return;
    }
    case 'TEXT': {
      if (e.mtext) { for (const l of mtextLines(e)) tessellateEntity(l, b, ctx); return; }
      // Far zoomed out, text collapses to its baseline (AutoCAD-style LOD).
      if (e.height / lod >= 2) return;
      const w = e.value.length * e.height * 0.6;
      b.seg(e.position.x, e.position.y, 0, e.position.x + Math.cos(e.rotation) * w, e.position.y + Math.sin(e.rotation) * w, 0, 0);
      return;
    }
    case 'INSERT':
      for (const c of insertChildren(e)) tessellateEntity(c, b, ctx);
      return;
    case 'HATCH': {
      b.lt = 0;
      const segs = hatchLines(e, ctx.unit ?? 1);
      if (segs === null) { hatchOutline(e, b); return; }
      for (let i = 0; i < segs.length; i += 4) b.seg(segs[i]!, segs[i + 1]!, 0, segs[i + 2]!, segs[i + 3]!, 0, 0);
      return;
    }
    case 'RAY':
    case 'XLINE':
      return;
  }
};

/** 3D bounds (z included) of an entity, for culling and Zoom Extents in 3D views. */
export const entityZRange = (e: CadEntity, isolines: number): [number, number] => {
  if (e.type !== '3DSOLID') return [0, 0];
  const P = solidDisplayMesh(e, isolines).positions;
  let z0 = Infinity, z1 = -Infinity;
  for (let i = 2; i < P.length; i += 3) { z0 = Math.min(z0, P[i]!); z1 = Math.max(z1, P[i]!); }
  return [z0, z1];
};
