import { describe, expect, it } from 'vitest';
import type { CadEntity } from '../src';
import { entityAreaPerimeter } from '../src/commands/annotate2';
import { session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];
const last = (doc: { entities: Map<string, CadEntity> }) => all(doc).at(-1)!;

describe('half-done options now implemented', () => {
  it('CIRCLE Ttr is tangent to two lines', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '100,0', '');
    type('LINE', '0,0', '0,100', '');
    const [h1, h2] = [...doc.entities.keys()];
    type('CIRCLE', 'T');
    engine.submitEntity(h1!, { x: 30, y: 0 });
    engine.submitEntity(h2!, { x: 0, y: 30 });
    type('10');
    const c = last(doc);
    expect(c.type).toBe('CIRCLE');
    if (c.type === 'CIRCLE') { expect(c.center.x).toBeCloseTo(10); expect(c.center.y).toBeCloseTo(10); expect(c.radius).toBe(10); }
  });

  it('PLINE Width tapers segments; uniform widths become the global width', () => {
    const { doc, type } = session();
    type('PLINE', '0,0', 'W', '0', '10', '100,0', '');
    const p = last(doc);
    expect(p.type === 'LWPOLYLINE' && p.vertices[0]!.startWidth === 0 && p.vertices[0]!.endWidth === 10).toBe(true);
    type('PLINE', '0,50', 'W', '2', '', '50,50', '100,50', '');
    const q = last(doc);
    expect(q.type === 'LWPOLYLINE' && q.constantWidth === 2 && q.vertices[0]!.startWidth === undefined).toBe(true);
  });

  it('RECTANG Fillet / Chamfer / Rotation / Area', () => {
    const { doc, type } = session();
    type('RECTANG', 'F', '5', '0,0', '100,50');
    const f = last(doc);
    expect(f.type === 'LWPOLYLINE' && f.vertices.length).toBe(8);
    expect(entityAreaPerimeter(f)!.area).toBeCloseTo(5000 - (4 - Math.PI) * 25, 6);
    type('RECTANG', 'C', '5', '5', '0,0', '100,50');
    expect(entityAreaPerimeter(last(doc))!.area).toBeCloseTo(5000 - 4 * 12.5, 6);
    type('RECTANG', 'C', '0', '0', '0,0', 'R', '90', 'D', '40', '20', '-1,1');
    const r = last(doc);
    expect(entityAreaPerimeter(r)!.area).toBeCloseTo(800, 6);
    type('RECTANG', '0,0', 'A', '200', 'L', '20');
    expect(entityAreaPerimeter(last(doc))!.area).toBeCloseTo(200, 6);
  });

  it('OFFSET a filleted rectangle keeps its arcs', () => {
    const { doc, engine, type } = session();
    type('RECTANG', 'F', '5', '0,0', '100,50');
    type('RECTANG', 'F', '0', '200,200', '201,201'); // reset mode for later tests
    const h = [...doc.entities.keys()][0]!;
    type('OFFSET', '2');
    engine.submitEntity(h, { x: 50, y: 0 });
    type('50,-10', '');
    const o = last(doc);
    expect(o.type).toBe('LWPOLYLINE');
    // Outward by 2: corners radius 7, sides 104 x 54.
    expect(entityAreaPerimeter(o)!.area).toBeCloseTo(104 * 54 - (4 - Math.PI) * 49, 4);
  });

  it('FILLET Polyline rounds every corner; Multiple and Trim options', () => {
    const { doc, engine, type } = session();
    type('RECTANG', '0,0', '100,50');
    const h = [...doc.entities.keys()][0]!;
    type('FILLET', 'R', '10', 'P');
    engine.submitEntity(h, { x: 50, y: 0 });
    expect(entityAreaPerimeter(doc.require(h))!.area).toBeCloseTo(5000 - (4 - Math.PI) * 100, 6);
    type('LINE', '0,100', '100,100', '');
    type('LINE', '0,100', '0,200', '');
    type('LINE', '200,100', '300,100', '');
    type('LINE', '200,100', '200,200', '');
    const ls = [...doc.entities.keys()].slice(1);
    type('FILLET', 'M');
    engine.submitEntity(ls[0]!, { x: 50, y: 100 }); engine.submitEntity(ls[1]!, { x: 0, y: 150 });
    engine.submitEntity(ls[2]!, { x: 250, y: 100 }); engine.submitEntity(ls[3]!, { x: 200, y: 150 });
    type('');
    expect(all(doc).filter((e) => e.type === 'ARC').length).toBe(2);
  });

  it('COPY Array places n items, Fit spreads them', () => {
    const { doc, type } = session();
    type('CIRCLE', '0,0', '1');
    type('COPY', 'ALL', '', '0,0', 'A', '4', '10,0', '');
    const xs = all(doc).map((e) => (e.type === 'CIRCLE' ? e.center.x : NaN)).sort((a, b) => a - b);
    expect(xs).toEqual([0, 10, 20, 30]);
    type('COPY', 'L', '', '0,0', 'A', '3', 'F', '0,100', '');
    const ys = all(doc).filter((e) => e.type === 'CIRCLE' && e.center.x === 30).map((e) => (e.type === 'CIRCLE' ? e.center.y : 0)).sort((a, b) => a - b);
    expect(ys).toEqual([0, 50, 100]);
  });

  it("transparent 'ZOOM resumes the interrupted LINE", () => {
    const views: string[] = [];
    const { doc, engine, type } = session();
    engine.host = { view: (a) => { views.push(a.type === 'zoom' ? a.mode : a.type); } };
    type('LINE', '0,0', "'Z", 'E', '10,0', '');
    expect(views).toContain('Extents');
    expect(all(doc).length).toBe(1);
    expect(engine.history).toContain('Resuming LINE command.');
  });

  it('TEXT Justify MC centres the text on the point', () => {
    const { doc, type } = session();
    type('TEXT', 'J', 'MC', '100,100', '10', '0', 'ABCD', '');
    const t = last(doc);
    expect(t.type === 'TEXT' && Math.abs(t.position.x - (100 - 12)) < 1e-9 && Math.abs(t.position.y - 95) < 1e-9).toBe(true);
  });

  it('PYRAMID Edge and CYLINDER Elliptical build solids; UCS OBject aligns to a line', () => {
    const { doc, engine, type } = session();
    type('PYRAMID', 'E', '0,0', '10,0', '20');
    expect(last(doc).type).toBe('3DSOLID');
    type('CYLINDER', 'E', '0,0', '20,0', '5', '10');
    const c = last(doc);
    expect(c.type === '3DSOLID' && c.shape.kind).toBe('MESH');
    type('LINE', '5,5', '15,15', '');
    const ln = last(doc);
    type('UCS', 'OB');
    engine.submitEntity(ln.handle, { x: 6, y: 6 });
    expect(doc.sysvars.UCSORG).toEqual({ x: 5, y: 5 });
    expect(doc.sysvars.UCSANG as number).toBeCloseTo(Math.PI / 4);
  });
});
