import { describe, expect, it } from 'vitest';
import type { CadEntity, HatchEntity, PolylineEntity } from '../src';
import { hatchArea, hatchRings, hatchSegments, findBoundary } from '../src';
import { session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];
const hatches = (doc: { entities: Map<string, CadEntity> }) => all(doc).filter((e): e is HatchEntity => e.type === 'HATCH');

describe('boundary detection', () => {
  it('finds a rectangle made of separate lines, with a circle island', () => {
    const { doc, type } = session();
    type('L', '0,0', '100,0', '100,50', '0,50', 'C');
    type('C', '50,25', '10');
    const loops = findBoundary(doc, { x: 10, y: 10 });
    expect(loops).toHaveLength(2);
    type('H', '10,10', '');
    const [h] = hatches(doc);
    expect(hatchArea(hatchRings(h!))).toBeCloseTo(5000 - Math.PI * 100, 1);
  });

  it('picks the right face when lines cross and overshoot', () => {
    const s = session();
    s.type('L', '-10,0', '110,0', ''); s.type('L', '-10,50', '110,50', '');
    s.type('L', '0,-10', '0,60', ''); s.type('L', '50,-10', '50,60', ''); s.type('L', '100,-10', '100,60', '');
    const loops = findBoundary(s.doc, { x: 75, y: 25 })!;
    expect(loops).toHaveLength(1);
    const xs = loops[0]!.map((v) => Math.round(v.x)).sort((a, b) => a - b);
    expect(xs).toEqual([50, 50, 100, 100]);
    expect(findBoundary(s.doc, { x: 200, y: 25 })).toBeNull();
  });

  it('HATCH by Select objects; BOUNDARY makes polylines; pattern lines are clipped inside', () => {
    const { doc, engine, type } = session();
    type('REC', '0,0', '20,10');
    const r = all(doc)[0]!;
    type('H', 'S');
    engine.submitSelection([r.handle]); type('', '');
    const [h] = hatches(doc);
    expect(h!.loops).toHaveLength(1);
    const segs = hatchSegments(h!, hatchRings(h!), 1)!;
    expect(segs.length).toBeGreaterThan(8);
    for (let i = 0; i < segs.length; i += 2) {
      expect(segs[i]!).toBeGreaterThanOrEqual(-1e-6); expect(segs[i]!).toBeLessThanOrEqual(20 + 1e-6);
    }
    type('BO', '5,5', '');
    expect(all(doc).filter((e) => e.type === 'LWPOLYLINE')).toHaveLength(2);
  });

  it('REGION joins a closed chain of lines into one closed polyline', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', '10,10', 'C');
    type('REG');
    engine.submitSelection(all(doc).map((e) => e.handle)); type('');
    const ps = all(doc).filter((e): e is PolylineEntity => e.type === 'LWPOLYLINE');
    expect(ps).toHaveLength(1);
    expect(ps[0]!.closed).toBe(true);
    expect(all(doc)).toHaveLength(1);
  });

  it('a hatch moves and scales with its pattern', () => {
    const { doc, engine, type } = session();
    type('REC', '0,0', '10,10'); type('H', '5,5', '');
    const h = hatches(doc)[0]!;
    type('SC'); engine.submitSelection([h.handle]); type('', '0,0', '2');
    const h2 = doc.get(h.handle) as HatchEntity;
    expect(h2.scale).toBeCloseTo(2);
    expect(hatchArea(hatchRings(h2))).toBeCloseTo(400);
  });
});
