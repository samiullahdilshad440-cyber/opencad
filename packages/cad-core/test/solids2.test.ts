import { describe, expect, it } from 'vitest';
import type { CadEntity, SolidEntity } from '../src';
import { meshVolume, solidWorldMesh, shapeVolume } from '../src';
import { session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];
const solids = (doc: { entities: Map<string, CadEntity> }) => all(doc).filter((e): e is SolidEntity => e.type === '3DSOLID');
const vol = (s: SolidEntity) => meshVolume(solidWorldMesh(s));

describe('REVOLVE / LOFT / SWEEP / PRESSPULL', () => {
  it('revolves a rectangle about an axis into a tube (washer)', () => {
    const { doc, engine, type } = session();
    type('REC', '10,0', '20,5');
    const r = all(doc)[0]!;
    type('REV'); engine.submitSelection([r.handle]); type('', '0,0', '0,10', '');
    const [s] = solids(doc);
    expect(s).toBeDefined();
    // Washer: π(20² − 10²)·5, faceted at 48 segments.
    expect(vol(s!) / (Math.PI * 300 * 5)).toBeCloseTo((48 / (2 * Math.PI)) * Math.sin((2 * Math.PI) / 48), 6);
    expect(all(doc)).toHaveLength(1); // DELOBJ removes the profile
  });

  it('revolves part-way with a partial angle', () => {
    const { doc, engine, type } = session();
    type('REC', '10,0', '20,5');
    type('REV'); engine.submitSelection([all(doc)[0]!.handle]); type('', 'Y', '90');
    expect(vol(solids(doc)[0]!) / ((Math.PI * 300 * 5) / 4)).toBeCloseTo(1, 2);
  });

  it('lofts a square to a smaller square (frustum)', () => {
    const { doc, engine, type } = session();
    type('REC', '0,0', '10,10'); type('REC', '2.5,2.5', '7.5,7.5');
    type('LOFT'); engine.submitSelection(all(doc).map((e) => e.handle)); type('', '6');
    // Frustum of a square pyramid: h/3·(A1 + A2 + √(A1A2)).
    expect(vol(solids(doc)[0]!)).toBeCloseTo((6 / 3) * (100 + 25 + 50), 3);
  });

  it('sweeps a circle along an L-shaped polyline', () => {
    const { doc, engine, type } = session();
    type('C', '0,0', '1');
    const c = all(doc)[0]!;
    type('PL', '0,0', '10,0', '10,10', '');
    const p = all(doc)[1]!;
    type('SWEEP'); engine.submitSelection([c.handle]); type('');
    engine.submitEntity(p.handle, { x: 5, y: 0 });
    const v = vol(solids(doc)[0]!);
    expect(v).toBeGreaterThan(Math.PI * 18 * 0.95);
    expect(v).toBeLessThan(Math.PI * 22);
  });

  it('PRESSPULL turns an area with an island into a solid with a hole', () => {
    const { doc, type } = session();
    type('REC', '0,0', '10,10'); type('C', '5,5', '2');
    type('PRESSPULL', '1,1', '3', '');
    const s = solids(doc)[0]!;
    expect(vol(s)).toBeCloseTo(300 - Math.PI * 4 * 3, 0);
  });
});

describe('booleans', () => {
  const boxes = () => {
    const s = session();
    s.type('BOX', '0,0', '10,10', '10');
    s.type('BOX', '5,5', '15,15', '10');
    return s;
  };
  it('UNION of two overlapping boxes', () => {
    const { doc, engine, type } = boxes();
    type('UNI'); engine.submitSelection(solids(doc).map((s) => s.handle)); type('');
    expect(solids(doc)).toHaveLength(1);
    expect(vol(solids(doc)[0]!)).toBeCloseTo(2000 - 250, 4);
  });
  it('SUBTRACT one box from the other', () => {
    const { doc, engine, type } = boxes();
    const [a, b] = solids(doc);
    type('SU'); engine.submitSelection([a!.handle]); type('');
    engine.submitSelection([b!.handle]); type('');
    expect(solids(doc)).toHaveLength(1);
    expect(vol(solids(doc)[0]!)).toBeCloseTo(750, 4);
    expect(shapeVolume(solids(doc)[0]!.shape)).toBeCloseTo(750, 4);
  });
  it('INTERSECT keeps the common part; a cylinder hole through a box', () => {
    const { doc, engine, type } = boxes();
    type('IN'); engine.submitSelection(solids(doc).map((s) => s.handle)); type('');
    expect(vol(solids(doc)[0]!)).toBeCloseTo(250, 4);
    const s2 = session();
    s2.type('BOX', '0,0', '10,10', '4');
    s2.type('CYL', '5,5', '2', '4');
    const [bx, cy] = solids(s2.doc);
    s2.type('SU'); s2.engine.submitSelection([bx!.handle]); s2.type('');
    s2.engine.submitSelection([cy!.handle]); s2.type('');
    const res = solids(s2.doc)[0]!;
    expect(vol(res)).toBeCloseTo(400 - Math.PI * 4 * 4, 0);
    // Display edges: the box outline plus the hole circles, not every BSP fragment.
    const shape = res.shape as Extract<SolidEntity['shape'], { kind: 'MESH' }>;
    expect(shape.edges.length).toBeLessThan(200);
  });
});
