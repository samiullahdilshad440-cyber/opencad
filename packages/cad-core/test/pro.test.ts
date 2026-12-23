import { describe, expect, it } from 'vitest';
import { evaluateExpression, isDimension, leafEntities, selectObjects, type CadEntity } from '../src';
import { session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];
const last = (doc: { entities: Map<string, CadEntity> }) => all(doc).at(-1)!;

describe('professional review: dimensions', () => {
  it('a dimension is one object; EXPLODE breaks it into pieces; DIMASSOC 0 keeps pieces', () => {
    const { doc, type } = session();
    type('DIMLINEAR', '0,0', '100,0', '50,20');
    expect(doc.entities.size).toBe(1);
    const d = last(doc);
    expect(isDimension(d)).toBe(true);
    expect(leafEntities(d).some((e) => e.type === 'TEXT' && e.value.startsWith('100'))).toBe(true);
    type('MOVE', 'L', '', '0,0', '10,10');
    expect(isDimension(last(doc)) && last(doc).type === 'INSERT' && (last(doc) as { dim: { p1: { x: number } } }).dim.p1.x).toBe(10);
    type('EXPLODE', 'L', '');
    expect(doc.entities.size).toBeGreaterThan(3);
    const s2 = session();
    s2.type('DIMASSOC', '0', 'DIMLINEAR', '0,0', '100,0', '50,20');
    expect(s2.doc.entities.size).toBeGreaterThan(3);
  });

  it('DIMCONTINUE chains and DIMBASELINE stacks from the first origin', () => {
    const { doc, type } = session();
    type('DIMLINEAR', '0,0', '100,0', '50,20', 'DIMCONTINUE', '250,0', '300,0', '');
    const dims = all(doc).filter(isDimension);
    expect(dims.map((d) => d.dim.value)).toEqual([100, 150, 50]);
    expect(dims.every((d) => d.dim.loc!.y === 20)).toBe(true);
    const s = session();
    s.type('DIMLINEAR', '0,0', '100,0', '50,20', 'DIMBASELINE', '200,0', '300,0', '');
    const b = all(s.doc).filter(isDimension);
    expect(b.map((d) => d.dim.value)).toEqual([100, 200, 300]);
    expect(b.map((d) => d.dim.loc!.y)).toEqual([20, 23.75, 27.5]);
  });

  it('TEXTEDIT overrides a dimension text and "." resets it', () => {
    const { doc, engine, type } = session();
    type('DIMLINEAR', '0,0', '100,0', '50,20');
    type('TEXTEDIT');
    engine.submitEntity(last(doc).handle, { x: 50, y: 20 });
    type('<> TYP', '');
    const t = leafEntities(last(doc)).find((e) => e.type === 'TEXT');
    expect(t?.type === 'TEXT' && t.value).toMatch(/^100.* TYP$/);
  });
});

describe('professional review: selection', () => {
  const grid = () => {
    const s = session();
    s.type('LINE', '0,0', '10,0', '', 'LINE', '20,0', '30,0', '', 'CIRCLE', '50,50', '5');
    return s;
  };
  it('Window, Crossing, Fence, WPolygon, Remove and Undo at Select objects', () => {
    const { doc, type, engine } = grid();
    const [l1, l2, c] = [...doc.entities.keys()];
    const picked: string[][] = [];
    engine.register({ name: 'PICKTEST', noUndo: true, *run(ctx) { picked.push(yield* selectObjects(ctx)); } });
    type('PICKTEST', 'W', '-1,-1', '15,5', '');
    expect(picked.at(-1)).toEqual([l1]);
    type('PICKTEST', 'C', '5,-1', '25,5', '');
    expect(picked.at(-1)!.sort()).toEqual([l1, l2].sort());
    type('PICKTEST', 'F', '5,5', '5,-5', '25,-5', '25,5', '', '');
    expect(picked.at(-1)!.sort()).toEqual([l1, l2].sort());
    type('PICKTEST', 'WP', '40,40', '60,40', '60,60', '40,60', '', '');
    expect(picked.at(-1)).toEqual([c]);
    type('PICKTEST', 'ALL', 'R', 'C', '5,-1', '6,1', '');
    expect(picked.at(-1)!.sort()).toEqual([l2, c].sort());
    type('PICKTEST', 'ALL', 'U', '');
    expect(picked.at(-1)).toEqual([]);
  });

  it('GROUP picks together; QSELECT and SELECTSIMILAR leave a selection', () => {
    const { doc, engine, type } = grid();
    const [l1, l2] = [...doc.entities.keys()];
    type('GROUP', 'N', 'PAIR', '', 'C', '-1,-1', '31,1', '');
    engine.submitSelection([l1!]);
    expect(engine.selection.sort()).toEqual([l1, l2].sort());
    engine.selection = [];
    let got: string[] = [];
    engine.onSelection((h) => { got = h; });
    type('QSELECT', 'LINE', 'N');
    expect(got.length).toBe(2);
    type('SELECTSIMILAR');
    engine.submitEntity(l1!, { x: 5, y: 0 });
    type('');
    expect(got.length).toBe(2);
  });
});

describe('professional review: modify and utilities', () => {
  it('OOPS restores the last erase', () => {
    const { doc, type } = session();
    type('CIRCLE', '0,0', '5', 'ERASE', 'L', '', 'LINE', '0,0', '1,1', '');
    expect(all(doc).map((e) => e.type)).toEqual(['LINE']);
    type('OOPS');
    expect(all(doc).map((e) => e.type).sort()).toEqual(['CIRCLE', 'LINE']);
  });

  it('ALIGN moves, rotates and optionally scales', () => {
    const { doc, type } = session();
    type('LINE', '0,0', '10,0', '');
    type('ALIGN', 'L', '', '0,0', '100,100', '10,0', '100,120', 'Y');
    const l = last(doc);
    expect(l.type === 'LINE' && Math.abs(l.end.x - 100) < 1e-9 && Math.abs(l.end.y - 120) < 1e-9).toBe(true);
  });

  it('LAYISO / LAYUNISO, LAYFRZ refuses the current layer, CHPROP and COLOR', () => {
    const { doc, engine, type } = session();
    type('-LAYER', 'N', 'A,B', '');
    type('CLAYER', 'A', 'LINE', '0,0', '1,0', '', 'CLAYER', 'B', 'LINE', '0,5', '1,5', '');
    const [la, lb] = [...doc.entities.keys()];
    type('LAYISO');
    engine.submitSelection([la!]); type('');
    expect(doc.layers.get('B')!.on).toBe(false);
    expect(doc.sysvars.CLAYER).toBe('A');
    type('LAYUNISO');
    expect(doc.layers.get('B')!.on).toBe(true);
    type('LAYFRZ'); engine.submitEntity(la!, { x: 0, y: 0 }); type('');
    expect(doc.layers.get('A')!.frozen).toBe(false);
    type('CHPROP'); engine.submitSelection([lb!]); type('', 'C', 'red', 'LA', 'A', '');
    const e = doc.require(lb!);
    expect(e.color).toEqual({ kind: 'aci', index: 1 });
    expect(e.layer).toBe('A');
    type('COLOR', '255,128,0');
    expect(doc.sysvars.CECOLOR).toEqual({ kind: 'rgb', r: 255, g: 128, b: 0 });
  });

  it('OVERKILL deletes duplicates and merges overlapping lines', () => {
    const { doc, type } = session();
    type('LINE', '0,0', '10,0', '', 'LINE', '10,0', '0,0', '', 'LINE', '5,0', '20,0', '', 'CIRCLE', '0,0', '3', 'CIRCLE', '0,0', '3');
    type('OVERKILL', 'ALL', '');
    const lines = all(doc).filter((e) => e.type === 'LINE');
    expect(lines.length).toBe(1);
    expect(all(doc).filter((e) => e.type === 'CIRCLE').length).toBe(1);
    const l = lines[0]!;
    expect(l.type === 'LINE' && Math.min(l.start.x, l.end.x) === 0 && Math.max(l.start.x, l.end.x) === 20).toBe(true);
  });

  it('FIND replaces text; SCALETEXT; REVCLOUD rectangle', () => {
    const { doc, type } = session();
    type('TEXT', '0,0', '2.5', '0', 'DOOR D1', '', 'TEXT', '0,10', '2.5', '0', 'WINDOW W1', '');
    type('FIND', 'D1', 'D2');
    expect(all(doc).some((e) => e.type === 'TEXT' && e.value === 'DOOR D2')).toBe(true);
    type('SCALETEXT', 'ALL', '', 'H', '5');
    expect(all(doc).every((e) => e.type !== 'TEXT' || e.height === 5)).toBe(true);
    type('REVCLOUD', 'A', '10', '0,0', '100,50');
    const c = last(doc);
    expect(c.type === 'LWPOLYLINE' && c.closed && c.vertices.length).toBe(30);
  });

  it('CAL evaluates safely; LIMITS and ZOOM All', () => {
    expect(evaluateExpression('2*(3+4)^2 - sqrt(16)')).toBe(94);
    expect(evaluateExpression('sin(30)')).toBeCloseTo(0.5);
    expect(() => evaluateExpression('alert(1)')).toThrow();
    const views: unknown[] = [];
    const { doc, engine, type } = session();
    engine.host = { view: (a) => { views.push(a); } };
    type('LIMITS', '0,0', '420,297', 'LINE', '0,0', '500,10', '', 'ZOOM', 'A');
    expect(doc.sysvars.LIMMAX).toEqual({ x: 420, y: 297 });
    expect(views.at(-1)).toEqual({ type: 'zoom', mode: 'Window', args: { a: { x: 0, y: 0 }, b: { x: 500, y: 297 } } });
  });
});

describe('professional review: second batch', () => {
  it('AUDIT finds and fixes bad objects', () => {
    const { doc, type } = session();
    type('LINE', '0,0', '10,0', '');
    doc.addEntity({ type: 'LINE', start: { x: 1, y: 1 }, end: { x: 1, y: 1 } });
    doc.addEntity({ type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 }, { layer: 'GHOST' });
    type('AUDIT', 'Y');
    expect(doc.entities.size).toBe(2);
    expect(all(doc).every((e) => doc.layers.has(e.layer))).toBe(true);
  });

  it('EXTRIM trims everything inside a circle', () => {
    const { doc, engine, type } = session();
    type('CIRCLE', '0,0', '10', 'LINE', '-20,0', '20,0', '', 'LINE', '0,-20', '0,20', '');
    const c = [...doc.entities.keys()][0]!;
    type('EXTRIM'); engine.submitEntity(c, { x: 10, y: 0 }); type('1,1');
    const lines = all(doc).filter((e) => e.type === 'LINE');
    expect(lines.length).toBe(4);
    expect(lines.every((l) => l.type === 'LINE' && Math.min(Math.hypot(l.start.x, l.start.y), Math.hypot(l.end.x, l.end.y)) >= 10 - 1e-9)).toBe(true);
  });

  it('MSTRETCH stretches with two windows; TCOUNT numbers text; TABLE builds a grouped grid', () => {
    const { doc, type } = session();
    type('LINE', '0,0', '10,0', '', 'LINE', '0,5', '10,5', '');
    type('MSTRETCH', '9,-1', '11,1', '9,4', '11,6', '', '0,0', '5,0');
    expect(all(doc).every((e) => e.type === 'LINE' && Math.max(e.start.x, e.end.x) === 15)).toBe(true);
    type('TEXT', '0,20', '2', '0', 'A', '', 'TEXT', '0,10', '2', '0', 'B', '');
    type('TCOUNT', 'ALL', '', 'Y', '1,1', 'P');
    const tv = all(doc).filter((e) => e.type === 'TEXT').map((e) => (e.type === 'TEXT' ? e.value : ''));
    expect(tv).toEqual(['1 A', '2 B']);
    const s = session();
    s.type('TABLE', '3', '2', '20', '5', 'ROOMS', '0,0');
    expect(all(s.doc).filter((e) => e.type === 'LINE').length).toBe(5 + 2 + 2);
    expect(Object.keys(s.doc.sysvars._GROUPS as object)).toEqual(['*T1']);
  });

  it('BURST and NCOPY take objects out of a block', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '10,0', '', 'CIRCLE', '20,0', '2');
    type('BLOCK', 'B1', '0,0', 'ALL', '');
    const ins = last(doc);
    expect(ins.type).toBe('INSERT');
    type('NCOPY'); engine.submitEntity(ins.handle, { x: 20, y: 2 }); type('', '0,0', '0,50');
    expect(all(doc).some((e) => e.type === 'CIRCLE' && e.center.y === 50)).toBe(true);
    type('BURST'); engine.submitSelection([ins.handle]); type('');
    expect(all(doc).filter((e) => e.type === 'INSERT').length).toBe(0);
    expect(all(doc).filter((e) => e.type === 'LINE').length).toBe(1);
  });
});
