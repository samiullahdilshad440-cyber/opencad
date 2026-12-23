import { describe, expect, it } from 'vitest';
import { createSession, isDimension, type CadEntity, type DimMeta, type InsertEntity } from '../src';

type Dim = InsertEntity & { dim: DimMeta };

const setup = () => {
  const s = createSession();
  const type = (...xs: string[]) => xs.forEach((x) => s.engine.submitText(x));
  const all = () => [...s.doc.entities.values()];
  const dims = () => all().filter(isDimension) as Dim[];
  const last = () => all().at(-1)!;
  const texts = (d: Dim) => d.entities.filter((e): e is Extract<CadEntity, { type: 'TEXT' }> => e.type === 'TEXT').map((t) => t.value);
  return { ...s, type, all, dims, last, texts };
};

describe('associative dimensions', () => {
  it('a linear dimension follows its line when it moves or stretches, in one undo step', () => {
    const { doc, engine, type, dims, last, texts } = setup();
    type('LINE', '0,0', '100,0', '');
    const ln = last();
    type('DIMLINEAR', '0,0', '100,0', '50,-20');
    const d = dims()[0]!;
    expect(d.dim.assoc).toEqual({ p1: { h: ln.handle, snap: 'start' }, p2: { h: ln.handle, snap: 'end' } });

    type('MOVE'); engine.submitSelection([ln.handle]); type('', '0,0', '10,30');
    let d2 = doc.require(d.handle) as Dim;
    expect(d2.dim.p1).toEqual({ x: 10, y: 30 });
    expect(d2.dim.loc).toEqual({ x: 60, y: 10 });
    expect(texts(d2)).toEqual(['100.0000']);

    // Grip-style edit of one end (outside a command): the value updates.
    doc.modifyEntity(ln.handle, (e) => (e.type === 'LINE' ? { ...e, end: { x: 160, y: 30 } } : e));
    d2 = doc.require(d.handle) as Dim;
    expect(d2.dim.value).toBe(150);
    expect(texts(d2)).toEqual(['150.0000']);
    expect(d2.handle).toBe(d.handle);
    expect(dims()).toHaveLength(1);

    type('U');
    expect((doc.require(d.handle) as Dim).dim.value).toBe(100);
    type('U');
    expect((doc.require(d.handle) as Dim).dim.p1).toEqual({ x: 0, y: 0 });
    expect(doc.require(ln.handle)).toMatchObject({ start: { x: 0, y: 0 } });
  });

  it('moving geometry and dimension together leaves the dimension alone; moving the dimension alone lets go', () => {
    const { doc, engine, type, dims, last } = setup();
    type('LINE', '0,0', '0,40', '');
    const ln = last();
    type('DIMALIGNED', '0,0', '0,40', '-15,20');
    const d = dims()[0]!;
    type('MOVE'); engine.submitSelection([ln.handle, d.handle]); type('', '0,0', '5,5');
    const moved = doc.require(d.handle) as Dim;
    expect(moved.block).toBe(d.block);
    expect(moved.dim.assoc).toBeDefined();
    expect(moved.dim.loc).toEqual({ x: -10, y: 25 });

    type('MOVE'); engine.submitSelection([d.handle]); type('', '0,0', '100,0');
    expect((doc.require(d.handle) as Dim).dim.assoc).toBeUndefined();
  });

  it('aligned dimensions keep their offset when the edge rotates', () => {
    const { doc, engine, type, dims, last } = setup();
    type('LINE', '0,0', '100,0', '');
    const ln = last();
    type('DIMALIGNED', '0,0', '100,0', '50,10');
    type('ROTATE'); engine.submitSelection([ln.handle]); type('', '0,0', '90');
    const d = dims()[0]!;
    expect(d.dim.p2!.x).toBeCloseTo(0);
    expect(d.dim.p2!.y).toBeCloseTo(100);
    expect(d.dim.loc!.x).toBeCloseTo(-10);
    expect(d.dim.loc!.y).toBeCloseTo(50);
  });

  it('radius and diameter dimensions follow circle edits; erasing the circle leaves a plain dimension', () => {
    const { doc, engine, type, dims, last, texts } = setup();
    type('CIRCLE', '0,0', '10');
    const c = last();
    type('DIMDIAMETER'); engine.submitEntity(c.handle, { x: 10, y: 0 }); type('20,10');
    const d = dims()[0]!;
    expect(d.dim.assoc).toEqual({ p1: { h: c.handle, snap: 'radius' } });
    doc.modifyEntity(c.handle, (e) => (e.type === 'CIRCLE' ? { ...e, radius: 15, center: { x: 5, y: 0 } } : e));
    const d2 = doc.require(d.handle) as Dim;
    expect(d2.dim.value).toBe(30);
    expect(d2.dim.p1).toEqual({ x: 5, y: 0 });
    expect(texts(d2)[0]).toContain('30');
    type('ERASE'); engine.submitSelection([c.handle]); type('');
    const d3 = doc.require(d.handle) as Dim;
    expect(d3.dim.assoc).toBeUndefined();
    expect(d3.dim.value).toBe(30);
  });

  it('angular dimensions between two lines that do not meet follow their intersection', () => {
    const { doc, engine, type, dims, last } = setup();
    type('LINE', '10,0', '100,0', '');
    const a = last();
    type('LINE', '10,10', '100,100', '');
    const b = last();
    type('DIMANGULAR'); engine.submitEntity(a.handle, { x: 50, y: 0 }); engine.submitEntity(b.handle, { x: 50, y: 50 }); type('60,20');
    const d = dims()[0]!;
    expect(d.dim.value).toBeCloseTo(Math.PI / 4);
    expect(d.dim.assoc?.vertex).toMatchObject({ snap: 'int' });
    doc.modifyEntity(b.handle, (e) => (e.type === 'LINE' ? { ...e, end: { x: 10, y: 100 } } : e));
    expect((doc.require(d.handle) as Dim).dim.value).toBeCloseTo(Math.PI / 2);
  });

  it('DIMDISASSOCIATE, DIMREASSOCIATE and DIMASSOC=1', () => {
    const { doc, engine, type, dims, last } = setup();
    type('LINE', '0,0', '50,0', '');
    const ln = last();
    type('DIMLINEAR', '0,0', '50,0', '25,-10');
    const d = dims()[0]!;
    type('DDA'); engine.submitSelection([d.handle]); type('');
    expect((doc.require(d.handle) as Dim).dim.assoc).toBeUndefined();
    doc.modifyEntity(ln.handle, (e) => (e.type === 'LINE' ? { ...e, end: { x: 80, y: 0 } } : e));
    expect((doc.require(d.handle) as Dim).dim.value).toBe(50);

    type('DRE'); engine.submitSelection([d.handle]); type('', '', '80,0');
    const d2 = doc.require(d.handle) as Dim;
    expect(d2.dim.assoc).toEqual({ p1: { h: ln.handle, snap: 'start' }, p2: { h: ln.handle, snap: 'end' } });
    expect(d2.dim.value).toBe(80);

    type('DIMASSOC', '1');
    type('DIMLINEAR', '0,0', '80,0', '40,-30');
    expect(dims().at(-1)!.dim.assoc).toBeUndefined();
  });
});
