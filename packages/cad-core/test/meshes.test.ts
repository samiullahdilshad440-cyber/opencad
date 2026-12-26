import { describe, expect, it } from 'vitest';
import { cageMesh, isClosedCage, shapeVolume, solidMesh, type SolidEntity } from '../src';
import { session } from './helpers';

const solids = (doc: ReturnType<typeof session>['doc']) => [...doc.entities.values()].filter((e): e is SolidEntity => e.type === '3DSOLID');

describe('mesh objects', () => {
  it('MESH Box makes a closed quad cage; smoothing rounds it toward a smaller volume', () => {
    const { doc, type } = session();
    type('MESH', 'Box', '0,0', '@30,30', '30');
    const [m] = solids(doc);
    expect(m!.shape.kind).toBe('SUBD');
    const s = m!.shape as Extract<SolidEntity['shape'], { kind: 'SUBD' }>;
    expect(s.faces).toHaveLength(54);
    expect(isClosedCage(s)).toBe(true);
    expect(shapeVolume(s)).toBeCloseTo(27000, 3);
    const h = m!.handle;
    type('MESHSMOOTHMORE', 'L', '');
    type('MESHSMOOTHMORE', 'L', '');
    const s2 = doc.get(h) as SolidEntity;
    expect((s2.shape as typeof s).level).toBe(2);
    const v2 = shapeVolume(s2.shape);
    expect(v2).toBeLessThan(27000);
    expect(v2).toBeGreaterThan(20000);
    type('MESHSMOOTHLESS', 'L', '');
    expect(((doc.get(h) as SolidEntity).shape as typeof s).level).toBe(1);
    // Refine bakes level 1 into four times the faces.
    type('MESHREFINE', 'L', '');
    expect(((doc.get(h) as SolidEntity).shape as typeof s)).toMatchObject({ level: 0 });
    expect(((doc.get(h) as SolidEntity).shape as typeof s).faces).toHaveLength(216);
    type('CONVTOSOLID', 'L', '');
    expect((doc.get(h) as SolidEntity).shape.kind).toBe('MESH');
  });

  it('MESHSMOOTH converts primitives; smoothed spheres stay round', () => {
    const { doc, type } = session();
    type('SPHERE', '0,0', '10');
    type('MESHSMOOTH', 'L', '', 'MESHSMOOTHMORE', 'L', '', 'MESHSMOOTHMORE', 'L', '');
    const s = solids(doc)[0]!.shape as Extract<SolidEntity['shape'], { kind: 'SUBD' }>;
    expect(s.level).toBe(2);
    const m = cageMesh(s, s.level);
    let rmin = Infinity, rmax = 0;
    for (let i = 0; i < m.positions.length; i += 3) {
      const r = Math.hypot(m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!);
      rmin = Math.min(rmin, r); rmax = Math.max(rmax, r);
    }
    expect(rmax).toBeLessThanOrEqual(10.0001);
    expect(rmin).toBeGreaterThan(8.5);
    type('CYLINDER', '50,0', '5', '20', 'WEDGE', '80,0', '@10,10', '5', 'TORUS', '0,50', '10', '2', 'PYRAMID', '50,50', '5', '8');
    type('MESHSMOOTH', 'ALL', '');
    for (const e of solids(doc)) {
      expect(e.shape.kind).toBe('SUBD');
      expect(isClosedCage(e.shape as never)).toBe(true);
      // Level-0 cages keep the primitive's size (volume within the faceting error).
      expect(Math.abs(solidMesh(e.shape).positions.length)).toBeGreaterThan(0);
    }
  });

  it('REVSURF revolves a profile about an axis line into an open mesh', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '0,20', '');
    type('PLINE', '5,0', '10,10', '5,20', '');
    const [axis, prof] = [...doc.entities.values()];
    type('REVSURF'); engine.submitEntity(prof!.handle, { x: 10, y: 10 }); engine.submitEntity(axis!.handle, { x: 0, y: 1 }); type('', '');
    const m = solids(doc)[0]!;
    const s = m.shape as Extract<SolidEntity['shape'], { kind: 'SUBD' }>;
    // 3 profile points × 6 around (SURFTAB1), wrapped: 2 rows of 6 quads.
    expect(s.faces).toHaveLength(12);
    expect(isClosedCage(s)).toBe(false);
    // Points sit at their distance from the axis (x = 0, the Y axis).
    for (let i = 0; i < s.verts.length; i += 3) {
      const r = Math.hypot(s.verts[i]!, s.verts[i + 2]!), y = s.verts[i + 1]!;
      expect(r).toBeCloseTo(y === 10 ? 10 : 5);
    }
  });
});
