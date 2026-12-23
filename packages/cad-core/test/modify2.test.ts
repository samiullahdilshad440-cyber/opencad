import { describe, expect, it } from 'vitest';
import type { ArcEntity, CadEntity, EllipseEntity, LineEntity, PolylineEntity } from '../src';
import { entityLength } from '../src';
import { session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];
const ofType = <T extends CadEntity>(doc: { entities: Map<string, CadEntity> }, t: T['type']) => all(doc).filter((e) => e.type === t) as T[];

describe('ELLIPSE / DONUT / SPLINE', () => {
  it('ELLIPSE by axis endpoints and distance; Center; longer second axis becomes major', () => {
    const { doc, type } = session();
    type('EL', '0,0', '20,0', '5');
    type('EL', 'C', '100,0', '@0,4', '10');
    const [a, b] = ofType<EllipseEntity>(doc, 'ELLIPSE');
    expect(a!.center).toEqual({ x: 10, y: 0 });
    expect(a!.ratio).toBeCloseTo(0.5);
    expect(b!.ratio).toBeCloseTo(0.4);
    expect(Math.hypot(b!.majorAxis.x, b!.majorAxis.y)).toBeCloseTo(10);
  });

  it('elliptical arc from typed start/end angles', () => {
    const { doc, type } = session();
    type('EL', 'A', '-10,0', '10,0', '5', '0', '90');
    const [e] = ofType<EllipseEntity>(doc, 'ELLIPSE');
    expect(e!.startParam).toBeCloseTo(0);
    expect(e!.endParam).toBeCloseTo(Math.PI / 2);
  });

  it('DONUT makes a closed wide polyline per center', () => {
    const { doc, type } = session();
    type('DO', '2', '6', '0,0', '20,0', '');
    const ds = ofType<PolylineEntity>(doc, 'LWPOLYLINE');
    expect(ds).toHaveLength(2);
    expect(ds[0]!.constantWidth).toBeCloseTo(2);
    expect(ds[0]!.closed).toBe(true);
    expect(ds[0]!.vertices[1]!.x - ds[0]!.vertices[0]!.x).toBeCloseTo(4); // centre-line diameter = (2+6)/2
  });

  it('SPLINE passes through its fit points', () => {
    const { doc, type } = session();
    type('SPL', '0,0', '10,10', '20,0', '30,10', '');
    const [p] = ofType<PolylineEntity>(doc, 'LWPOLYLINE');
    for (const q of [{ x: 10, y: 10 }, { x: 20, y: 0 }, { x: 30, y: 10 }]) {
      expect(p!.vertices.some((v) => Math.hypot(v.x - q.x, v.y - q.y) < 1e-9)).toBe(true);
    }
  });
});

describe('EXPLODE / JOIN / BREAK', () => {
  it('EXPLODE turns a rectangle into four lines on the same layer', () => {
    const { doc, engine, type } = session();
    type('REC', '0,0', '10,5');
    const pl = all(doc)[0]!;
    type('X');
    engine.submitSelection([pl.handle]);
    type('');
    expect(ofType<LineEntity>(doc, 'LINE')).toHaveLength(4);
    expect(doc.entities.has(pl.handle)).toBe(false);
  });

  it('JOIN merges collinear lines into one line, and a chain into a polyline', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', ''); type('L', '10,0', '25,0', '');
    type('J');
    engine.submitSelection(all(doc).map((e) => e.handle));
    type('');
    const ls = ofType<LineEntity>(doc, 'LINE');
    expect(ls).toHaveLength(1);
    expect(entityLength(ls[0]!)).toBeCloseTo(25);

    type('L', '0,50', '10,50', '10,60', '');
    const hs = all(doc).filter((e) => e.type === 'LINE' && (e as LineEntity).start.y >= 50).map((e) => e.handle);
    type('J');
    engine.submitSelection(hs);
    type('');
    const [p] = ofType<PolylineEntity>(doc, 'LWPOLYLINE');
    expect(p!.vertices).toHaveLength(3);
  });

  it('BREAK removes the part between two points; on a circle it leaves an arc', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '100,0', '');
    const l = all(doc)[0]!;
    type('BR');
    engine.submitEntity(l.handle, { x: 30, y: 0 });
    type('60,0');
    const ls = ofType<LineEntity>(doc, 'LINE');
    expect(ls.map((x) => entityLength(x)).sort((a, b) => a - b)).toEqual([30, 40]);

    type('C', '0,100', '10');
    const c = all(doc).find((e) => e.type === 'CIRCLE')!;
    type('BR');
    engine.submitEntity(c.handle, { x: 10, y: 100 });
    type('0,110');
    const a = doc.get(c.handle) as ArcEntity;
    expect(a.type).toBe('ARC');
    expect(a.startAngle).toBeCloseTo(Math.PI / 2);
    expect(a.endAngle).toBeCloseTo(0);
  });
});

describe('CHAMFER / LENGTHEN / STRETCH', () => {
  it('CHAMFER with distances trims both lines and adds the bevel', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '100,0', ''); type('L', '0,0', '0,100', '');
    const [h, v] = all(doc);
    type('CHA', 'D', '10', '20');
    type('CHA');
    engine.submitEntity(h!.handle, { x: 50, y: 0 });
    engine.submitEntity(v!.handle, { x: 0, y: 50 });
    expect((doc.get(h!.handle) as LineEntity).end).toEqual({ x: 10, y: 0 });
    expect((doc.get(v!.handle) as LineEntity).end).toEqual({ x: 0, y: 20 });
    expect(ofType<LineEntity>(doc, 'LINE')).toHaveLength(3);
  });

  it('CHAMFER Polyline bevels every corner of a rectangle', () => {
    const { doc, engine, type } = session();
    type('REC', '0,0', '100,50');
    const pl = all(doc)[0]!;
    type('CHA', 'D', '5', '5');
    type('CHA', 'P');
    engine.submitEntity(pl.handle, { x: 50, y: 0 });
    expect((doc.get(pl.handle) as PolylineEntity).vertices).toHaveLength(8);
  });

  it('LENGTHEN DElta and Total change the picked end', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '100,0', '');
    const l = all(doc)[0]!;
    type('LEN', 'DE', '20');
    engine.submitEntity(l.handle, { x: 90, y: 0 });
    type('');
    expect((doc.get(l.handle) as LineEntity).end.x).toBeCloseTo(120);
    type('LEN', 'T', '50');
    engine.submitEntity(l.handle, { x: 1, y: 0 });
    type('');
    const r = doc.get(l.handle) as LineEntity;
    expect(r.end.x).toBeCloseTo(120);
    expect(r.start.x).toBeCloseTo(70);
  });

  it('STRETCH moves only the vertices inside the crossing window', () => {
    const { doc, type } = session();
    type('REC', '0,0', '100,50');
    const pl = all(doc)[0]!;
    type('S', '90,-10', '110,60', '0,0', '@20,0');
    const vs = (doc.get(pl.handle) as PolylineEntity).vertices;
    expect(vs.map((v) => v.x)).toEqual([0, 120, 120, 0]);
  });
});

describe('ARRAY / DIVIDE / MEASURE', () => {
  it('rectangular and polar arrays', () => {
    const { doc, engine, type } = session();
    type('C', '0,0', '1');
    const c = all(doc)[0]!;
    type('AR');
    engine.submitSelection([c.handle]); type('');
    type('R', '2', '3', '10', '20');
    expect(ofType(doc, 'CIRCLE')).toHaveLength(6);

    type('L', '10,0', '12,0', '');
    const l = all(doc).find((e) => e.type === 'LINE')!;
    type('ARRAYPOLAR');
    engine.submitSelection([l.handle]); type('');
    type('0,0', '4', '360', 'Y');
    expect(ofType(doc, 'LINE')).toHaveLength(4);
    const ys = ofType<LineEntity>(doc, 'LINE').map((x) => Math.round(x.start.y));
    expect(ys.sort((a, b) => a - b)).toEqual([-10, 0, 0, 10]);
  });

  it('DIVIDE places n-1 points on an open object; MEASURE every distance', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '100,0', '');
    const l = all(doc)[0]!;
    type('DIV');
    engine.submitEntity(l.handle, { x: 50, y: 0 });
    type('4');
    expect(ofType(doc, 'POINT')).toHaveLength(3);
    type('ME');
    engine.submitEntity(l.handle, { x: 99, y: 0 });
    type('30');
    expect(ofType(doc, 'POINT')).toHaveLength(6);
  });
});

describe('PEDIT / MATCHPROP', () => {
  it('PEDIT converts a line, joins, sets width, closes and undoes', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', ''); type('L', '10,0', '10,10', '');
    const [a, b] = all(doc);
    type('PE');
    engine.submitEntity(a!.handle, { x: 5, y: 0 });
    type('Y', 'J');
    engine.submitSelection([b!.handle]); type('');
    type('W', '2', 'C');
    let p = doc.get(a!.handle) as PolylineEntity;
    expect(p.type).toBe('LWPOLYLINE');
    expect(p.vertices).toHaveLength(3);
    expect(p.constantWidth).toBe(2);
    expect(p.closed).toBe(true);
    type('U', '');
    p = doc.get(a!.handle) as PolylineEntity;
    expect(p.closed).toBe(false);
    expect(doc.entities.has(b!.handle)).toBe(false);
  });

  it('MATCHPROP copies layer and color', () => {
    const { doc, engine, type } = session();
    doc.addLayer('WALLS');
    type('L', '0,0', '10,0', '');
    const src = all(doc)[0]!;
    doc.modifyEntity(src.handle, (e) => ({ ...e, layer: 'WALLS', color: { kind: 'aci', index: 1 } }));
    type('L', '0,10', '10,10', '');
    const dst = all(doc)[1]!;
    type('MA');
    engine.submitEntity(src.handle, { x: 5, y: 0 });
    engine.submitSelection([dst.handle]);
    type('');
    expect(doc.get(dst.handle)!.layer).toBe('WALLS');
    expect(doc.get(dst.handle)!.color).toEqual({ kind: 'aci', index: 1 });
  });
});
