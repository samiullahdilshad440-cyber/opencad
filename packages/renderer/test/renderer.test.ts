import { createSession, type CadEntity, type Layer } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import {
  arcSegments, F32_STRIDE, FLAG_ACI7, FLAG_SOLID_EDGE, lineweightPx, segHitsRect, SegmentBuilder, tessellateEntity,
  U8_STRIDE, View3,
} from '../src';

const layers = new Map<string, Layer>([['0', {
  name: '0', color: { kind: 'aci', index: 7 }, linetype: 'Continuous', lineweight: -3, transparency: 0,
  on: true, frozen: false, locked: false, plot: true, description: '',
}]]);
const base = { handle: '1', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1, transparency: -1, space: 'model' } as const;

describe('View3 camera math', () => {
  it('plan view matches the classic 2D viewport formulas', () => {
    const v = new View3();
    v.width = 800; v.height = 600; v.target = { x: 100, y: 50, z: 0 }; v.scale = 0.5;
    const s = v.worldToScreen({ x: 110, y: 60, z: 0 });
    expect(s.x).toBeCloseTo(420);
    expect(s.y).toBeCloseTo(280);
    expect(v.screenToPlane(420, 280)).toEqual({ x: 110, y: 60 });
    expect(v.isPlan).toBe(true);
  });

  it('zoomAt keeps the point under the cursor fixed (parallel and perspective)', () => {
    for (const persp of [false, true]) {
      const v = new View3();
      v.setStandardView('swiso'); v.perspective = persp;
      const before = v.screenToPlane(200, 150);
      v.zoomAt(200, 150, 1.25);
      const after = v.screenToPlane(200, 150);
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
    }
  });

  it('standard views orient the axes like AutoCAD', () => {
    const v = new View3();
    v.setStandardView('front');
    expect(v.up.z).toBeCloseTo(1);
    expect(v.right.x).toBeCloseTo(1);
    v.setStandardView('swiso');
    // SW iso: X runs up to the right, Y up to the left, Z straight up.
    const x = v.screenDir(v.target, { x: 1, y: 0, z: 0 }, 1), y = v.screenDir(v.target, { x: 0, y: 1, z: 0 }, 1), z = v.screenDir(v.target, { x: 0, y: 0, z: 1 }, 1);
    expect(x.x).toBeGreaterThan(0); expect(x.y).toBeLessThan(0);
    expect(y.x).toBeLessThan(0); expect(y.y).toBeLessThan(0);
    expect(z.x).toBeCloseTo(0); expect(z.y).toBeLessThan(0);
    expect(x.x).toBeCloseTo(-y.x, 6);
  });

  it('screen rays hit the XY plane where the point projects', () => {
    for (const persp of [false, true]) {
      const v = new View3();
      v.setStandardView('seiso'); v.perspective = persp;
      const p = { x: 130, y: 70, z: 0 };
      const s = v.worldToScreen(p);
      const back = v.screenToPlane(s.x, s.y);
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
  });

  it('constrained orbit keeps Z up and is reversible', () => {
    const v = new View3();
    v.setStandardView('swiso');
    const q0 = { ...v.q };
    v.orbit(120, 40, false);
    expect(v.up.z).toBeGreaterThan(0);
    v.orbit(0, -40, false);
    v.orbit(-120, 0, false);
    expect(Math.abs(v.q.x * q0.x + v.q.y * q0.y + v.q.z * q0.z + v.q.w * q0.w)).toBeCloseTo(1, 6);
  });

  it('fit() frames a box and leaves room for the command line', () => {
    const v = new View3();
    v.width = 1000; v.height = 700;
    v.fit({ x: 0, y: 0, z: 0 }, { x: 200, y: 100, z: 0 }, 100);
    const a = v.worldToScreen({ x: 0, y: 0, z: 0 }), b = v.worldToScreen({ x: 200, y: 100, z: 0 });
    expect(a.x).toBeGreaterThan(0); expect(b.x).toBeLessThan(1000);
    expect(a.y).toBeLessThan(600); // above the reserved strip
  });
});

describe('tessellation', () => {
  it('lines become one segment with resolved style; circles adapt to zoom', () => {
    const b = new SegmentBuilder();
    tessellateEntity({ ...base, type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }, b, { layers, lod: 1, isolines: 4 });
    expect(b.count).toBe(1);
    expect([...b.u8.slice(0, 8)]).toEqual([255, 255, 255, 255, 10, 0, FLAG_ACI7, 0]);
    expect(arcSegments(100, Math.PI * 2, 1)).toBeGreaterThan(arcSegments(100, Math.PI * 2, 10));
    expect(arcSegments(100, Math.PI * 2, 1e6)).toBeLessThanOrEqual(4); // sub-pixel → a few chords
  });

  it('linetype distance runs continuously along polylines (incl. bulge arcs)', () => {
    const b = new SegmentBuilder();
    tessellateEntity({
      ...base, type: 'LWPOLYLINE', closed: false, constantWidth: 0,
      vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 10, y: 0, bulge: 1 }, { x: 10, y: 10, bulge: 0 }],
    }, b, { layers, lod: 0.01, isolines: 4 });
    const lastDist = b.f32[(b.count - 1) * F32_STRIDE + 6]!;
    const k = (b.count - 1) * F32_STRIDE;
    const lastLen = Math.hypot(b.f32[k + 3]! - b.f32[k]!, b.f32[k + 4]! - b.f32[k + 1]!);
    // 10 (line) + half circle of radius 5 (π·5)
    expect(lastDist + lastLen).toBeCloseTo(10 + Math.PI * 5, 2);
    // The semicircle bulges to the right of travel (bulge=1 → CCW around (10,5)): x reaches 15.
    let maxX = 0;
    for (let i = 0; i < b.count; i++) maxX = Math.max(maxX, b.f32[i * F32_STRIDE + 3]!);
    expect(maxX).toBeCloseTo(15, 2);
  });

  it('solid edges are flagged and use ISOLINES', () => {
    const { doc, engine } = createSession();
    for (const t of ['CYL', '0,0', '10', '20']) engine.submitText(t);
    const cyl = [...doc.entities.values()][0]!;
    const count = (iso: number) => { const b = new SegmentBuilder(); tessellateEntity(cyl, b, { layers: doc.layers, lod: 0.1, isolines: iso }); return b; };
    const b4 = count(4), b8 = count(8);
    expect(b8.count - b4.count).toBe(4);
    expect(b4.u8[6]! & FLAG_SOLID_EDGE).toBe(FLAG_SOLID_EDGE);
  });

  it('floating origin keeps survey coordinates precise in float32', () => {
    const X = 512_345.6789, Y = 4_212_345.4321;
    const naive = Math.fround(X + 0.001) - Math.fround(X);
    expect(Math.abs(naive - 0.001)).toBeGreaterThan(1e-4); // float32 alone loses the millimetre
    const b = new SegmentBuilder(X, Y, 0);
    tessellateEntity({ ...base, type: 'LINE', start: { x: X, y: Y }, end: { x: X + 0.001, y: Y } }, b, { layers, lod: 1e-5, isolines: 4 });
    expect(b.f32[3]! - b.f32[0]!).toBeCloseTo(0.001, 9);
  });

  it('lineweights map to pixels like LWDISPLAY', () => {
    expect(lineweightPx(25)).toBe(1);
    expect(lineweightPx(50)).toBe(2);
    expect(lineweightPx(211)).toBeCloseTo(8.4);
  });

  it('Liang–Barsky crossing test', () => {
    const r = { x0: 0, y0: 0, x1: 10, y1: 10 };
    expect(segHitsRect(-5, 5, 15, 5, r)).toBe(true);
    expect(segHitsRect(-5, -5, -1, 20, r)).toBe(false);
    expect(segHitsRect(2, 2, 3, 3, r)).toBe(true);
  });

  it('benchmark: tessellates 100k mixed entities quickly', () => {
    const es: CadEntity[] = [];
    for (let i = 0; i < 100_000; i++) {
      const x = (i % 316) * 10, y = Math.floor(i / 316) * 10;
      es.push(i % 3 === 0
        ? { ...base, handle: i.toString(16), type: 'CIRCLE', center: { x, y }, radius: 3 }
        : { ...base, handle: i.toString(16), type: 'LINE', start: { x, y }, end: { x: x + 8, y: y + 4 } });
    }
    const b = new SegmentBuilder(0, 0, 0, 1 << 16);
    const t0 = performance.now();
    for (const e of es) tessellateEntity(e, b, { layers, lod: 1, isolines: 4 }); // zoom-extents LOD
    const ms = performance.now() - t0;
    console.log(`100k entities → ${b.count} segments in ${ms.toFixed(0)} ms (${(b.count * (F32_STRIDE * 4 + U8_STRIDE) / 1e6).toFixed(1)} MB)`);
    // ~450 ms on a dev laptop; the ceiling catches order-of-magnitude regressions
    // without flaking when every package's tests run in parallel.
    expect(ms).toBeLessThan(3000);
  });
});
