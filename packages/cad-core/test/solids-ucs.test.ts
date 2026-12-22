import { describe, expect, it } from 'vitest';
import {
  entityBBox, meshVolume, shapeVolume, solidMesh, solidWorldMesh, toPrims, transformEntity, translation, rotation,
  ucsToWorld, worldToUcs, type SolidEntity, type SolidShape,
} from '../src';
import { session } from './helpers';

const solids = (doc: ReturnType<typeof session>['doc']) =>
  [...doc.entities.values()].filter((e): e is SolidEntity => e.type === '3DSOLID');

describe('solid primitives — meshes', () => {
  const shapes: SolidShape[] = [
    { kind: 'BOX', length: 10, width: 20, height: 30 },
    { kind: 'BOX', length: 10, width: 20, height: -30 },
    { kind: 'WEDGE', length: 10, width: 20, height: 30 },
    { kind: 'CYLINDER', radius: 5, height: 12 },
    { kind: 'CYLINDER', radius: 5, height: -12 },
    { kind: 'CONE', radius: 5, topRadius: 0, height: 12 },
    { kind: 'CONE', radius: 5, topRadius: 2, height: 12 },
    { kind: 'SPHERE', radius: 7 },
    { kind: 'PYRAMID', sides: 4, radius: 6, topRadius: 0, height: 9, rotation: 0.3 },
    { kind: 'PYRAMID', sides: 6, radius: 6, topRadius: 3, height: 9, rotation: 0 },
    { kind: 'TORUS', radius: 20, tubeRadius: 4 },
  ];
  for (const s of shapes) {
    it(`${s.kind} ${JSON.stringify(s)} is closed, outward-wound and the right volume`, () => {
      const m = solidMesh(s, { segments: 96 });
      const exact = shapeVolume(s);
      // Positive signed volume ⇔ every face winds outward.
      expect(meshVolume(m)).toBeGreaterThan(0);
      // Faceted shapes are exact; curved ones converge as segments grow.
      expect(Math.abs(meshVolume(m) - exact) / exact).toBeLessThan(0.01);
      expect(m.edges.length).toBeGreaterThan(0);
      expect(m.normals.length).toBe(m.positions.length);
    });
  }

  it('mirroring keeps the mesh outward-wound', () => {
    const e = { type: '3DSOLID', shape: { kind: 'BOX', length: 1, width: 2, height: 3 }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } as unknown as SolidEntity;
    const mirrored = transformEntity(e, { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(meshVolume(solidWorldMesh(mirrored))).toBeCloseTo(6, 6);
  });
});

describe('3D commands (typed like a tutorial)', () => {
  it('BOX first corner / other corner / height', () => {
    const s = session();
    s.type('BOX', '10,20', '40,60', '25');
    const [b] = solids(s.doc);
    expect(b?.shape).toEqual({ kind: 'BOX', length: 30, width: 40, height: 25 });
    expect(entityBBox(b!)).toEqual({ minX: 10, minY: 20, maxX: 40, maxY: 60 });
  });

  it('BOX Cube and Center options', () => {
    const s = session();
    s.type('BOX', 'C', '0,0', 'C', '10');
    const [b] = solids(s.doc);
    expect(b?.shape).toEqual({ kind: 'BOX', length: 10, width: 10, height: 10 });
    const P = solidWorldMesh(b!).positions;
    const zs = P.filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs)).toBeCloseTo(-5);
    expect(Math.max(...zs)).toBeCloseTo(5);
  });

  it('CYLINDER with Diameter, CONE with Top radius, SPHERE, TORUS, WEDGE, PYRAMID', () => {
    const s = session();
    s.type('CYL', '0,0', 'D', '20', '50');
    s.type('CONE', '100,0', '10', 'T', '4', '30');
    s.type('SPHERE', '200,0', '15');
    s.type('TORUS', '300,0', '40', '5');
    s.type('WEDGE', '400,0', '@50,20', '30');
    s.type('PYRAMID', '500,0', '10', '20');
    const shapes = solids(s.doc).map((e) => e.shape);
    expect(shapes).toEqual([
      { kind: 'CYLINDER', radius: 10, height: 50 },
      { kind: 'CONE', radius: 10, topRadius: 4, height: 30 },
      { kind: 'SPHERE', radius: 15 },
      { kind: 'TORUS', radius: 40, tubeRadius: 5 },
      { kind: 'WEDGE', length: 50, width: 20, height: 30 },
      expect.objectContaining({ kind: 'PYRAMID', sides: 4, height: 20 }),
    ]);
    // Circumscribed 4-sided pyramid with apothem 10 → square of side 20, axis aligned.
    const pyr = solids(s.doc).at(-1)!;
    expect(entityBBox(pyr).maxX - entityBBox(pyr).minX).toBeCloseTo(20, 6);
  });

  it('solids take part in MOVE/ROTATE/ERASE and give END snaps in plan', () => {
    const s = session();
    s.type('BOX', '0,0', '10,10', '5');
    const [b] = solids(s.doc);
    const moved = transformEntity(b!, translation(100, 0));
    expect(entityBBox(moved).minX).toBeCloseTo(100);
    const rotated = transformEntity(b!, rotation(Math.PI / 2));
    expect(entityBBox(rotated).minX).toBeCloseTo(-10);
    expect(toPrims(b!).length).toBeGreaterThan(0);
    s.type('ERASE', 'ALL', '');
    expect(s.doc.entities.size).toBe(0);
    s.type('U');
    expect(s.doc.entities.size).toBe(1);
  });
});

describe('UCS', () => {
  it('converts between UCS and WCS', () => {
    const u = { origin: { x: 100, y: 50 }, angle: Math.PI / 2 };
    const w = ucsToWorld(u, { x: 10, y: 0 });
    expect(w.x).toBeCloseTo(100);
    expect(w.y).toBeCloseTo(60);
    const back = worldToUcs(u, w);
    expect(back.x).toBeCloseTo(10);
    expect(back.y).toBeCloseTo(0);
  });

  it('typed coordinates follow the UCS; * forces WCS; World restores', () => {
    const s = session();
    s.type('UCS', '100,100', '');
    s.type('L', '0,0', '10,0', '');
    s.type('UCS', 'Z', '90');
    s.type('L', '0,0', '@10<0', '');
    s.type('L', '*0,0', '*5,5', '');
    const lines = [...s.doc.entities.values()].filter((e) => e.type === 'LINE');
    expect(lines.map((l) => l.type === 'LINE' && [l.start, l.end])).toEqual([
      [{ x: 100, y: 100 }, { x: 110, y: 100 }],
      [{ x: 100, y: 100 }, expect.objectContaining({ x: expect.closeTo(100, 9), y: expect.closeTo(110, 9) })],
      [{ x: 0, y: 0 }, { x: 5, y: 5 }],
    ]);
    s.type('UCS', 'W');
    expect(s.doc.sysvars.UCSORG).toEqual({ x: 0, y: 0 });
    s.type('UCS', 'P');
    expect(s.doc.sysvars.UCSANG).toBeCloseTo(Math.PI / 2);
    // UCS changes are undoable.
    s.type('U');
    expect(s.doc.sysvars.UCSANG).toBeCloseTo(0);
  });

  it('VSCURRENT / -VIEW / 3DORBIT go to the view host', () => {
    const calls: unknown[] = [];
    const s = session();
    (s.engine as unknown as { host: object }).host = {
      view: (a: unknown) => calls.push(a),
      viewState: () => ({ visualStyle: '2dwireframe', perspective: false }),
    };
    s.type('VS', 'C');
    s.type('-VIEW', 'SW');
    s.type('3DO');
    s.type('VSCURRENT', 'E');
    expect(calls).toEqual([
      { type: 'visualStyle', style: 'conceptual' },
      { type: 'view', name: 'swiso' },
      { type: 'orbit', free: false },
      { type: 'visualStyle', style: 'shadedEdges' },
    ]);
  });
});
