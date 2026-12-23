import { describe, expect, it } from 'vitest';
import { constraintList, type CadEntity, type LineEntity } from '../src';
import { session } from './helpers';

const lines = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()].filter((e): e is LineEntity => e.type === 'LINE');

describe('parametric constraints', () => {
  it('horizontal holds through edits; coincident keeps a corner joined; undo is one step', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '10,1', ''); type('LINE', '10,1', '10,10', '');
    const [a, b] = lines(doc);
    type('GCHORIZONTAL'); engine.submitEntity(a!.handle, { x: 5, y: 0.5 });
    expect(doc.get(a!.handle)).toMatchObject({ start: { x: 0, y: 0 } });
    expect((doc.get(a!.handle) as LineEntity).end.y).toBeCloseTo(0);
    type('GCCOINCIDENT'); engine.submitEntity(a!.handle, { x: 10, y: 0 }); engine.submitEntity(b!.handle, { x: 10, y: 1 });
    expect((doc.get(b!.handle) as LineEntity).start.y).toBeCloseTo(0);
    expect(constraintList(doc)).toHaveLength(2);
    // Drag the line's start up: it stays horizontal and the corner follows.
    doc.undo.begin('STRETCH');
    doc.modifyEntity(a!.handle, (e) => ({ ...e, start: { x: 0, y: 5 } }) as CadEntity);
    doc.undo.end();
    const a2 = doc.get(a!.handle) as LineEntity, b2 = doc.get(b!.handle) as LineEntity;
    expect(a2.end.y).toBeCloseTo(5);
    expect(b2.start.x).toBeCloseTo(a2.end.x);
    expect(b2.start.y).toBeCloseTo(5);
    doc.undo.undo();
    expect((doc.get(a!.handle) as LineEntity).start.y).toBeCloseTo(0);
    expect((doc.get(b!.handle) as LineEntity).start.y).toBeCloseTo(0);
  });

  it('parallel, perpendicular, equal and fix', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '10,0', ''); type('LINE', '0,5', '8,9', ''); type('LINE', '20,0', '22,3', '');
    const [a, b, c] = lines(doc);
    type('GCFIX'); engine.submitEntity(a!.handle, { x: 0, y: 0 });
    type('GCPARALLEL'); engine.submitEntity(a!.handle, { x: 5, y: 0 }); engine.submitEntity(b!.handle, { x: 4, y: 7 });
    const b2 = doc.get(b!.handle) as LineEntity;
    expect(b2.end.y - b2.start.y).toBeCloseTo(0);
    type('GCPERPENDICULAR'); engine.submitEntity(a!.handle, { x: 5, y: 0 }); engine.submitEntity(c!.handle, { x: 21, y: 1 });
    const c2 = doc.get(c!.handle) as LineEntity;
    expect(c2.end.x - c2.start.x).toBeCloseTo(0);
    type('GCEQUAL'); engine.submitEntity(a!.handle, { x: 5, y: 0 }); engine.submitEntity(c!.handle, { x: 21, y: 1 });
    const c3 = doc.get(c!.handle) as LineEntity;
    expect(Math.hypot(c3.end.x - c3.start.x, c3.end.y - c3.start.y)).toBeCloseTo(10);
    // The fixed start cannot move: MOVE pulls it back.
    doc.undo.begin('MOVE');
    doc.modifyEntity(a!.handle, (e) => ({ ...e, start: { x: 3, y: 3 } }) as CadEntity);
    doc.undo.end();
    expect((doc.get(a!.handle) as LineEntity).start).toEqual({ x: 0, y: 0 });
  });

  it('dimensional constraints drive size; PARAMETERS edits them; erasing drops constraints', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '10,0', ''); type('C', '50,0', '5');
    const [l] = lines(doc);
    const c = [...doc.entities.values()].find((e) => e.type === 'CIRCLE')!;
    type('DCALIGNED'); engine.submitEntity(l!.handle, { x: 5, y: 0 }); type('25');
    expect((doc.get(l!.handle) as LineEntity).end.x).toBeCloseTo(25);
    type('DCDIAMETER'); engine.submitEntity(c.handle, { x: 55, y: 0 }); type('30');
    expect(doc.get(c.handle)).toMatchObject({ radius: 15 });
    type('PARAMETERS', 'E', 'd1', '40');
    expect((doc.get(l!.handle) as LineEntity).end.x).toBeCloseTo(40);
    expect(constraintList(doc).map((k) => k.name)).toEqual(['d1', 'dia1']);
    doc.undo.begin('ERASE'); doc.deleteEntity(c.handle); doc.undo.end();
    expect(constraintList(doc)).toHaveLength(1);
  });
});

describe('customisation', () => {
  it('ALIASEDIT changes are reported for saving and can be reset', () => {
    const { engine, type } = session();
    let saved = 0;
    engine.aliases.onUserChange = () => { saved++; };
    type('ALIASEDIT', 'A', 'QQ', 'CIRCLE');
    expect(engine.aliases.resolve('QQ')?.command).toBe('CIRCLE');
    type('ALIASEDIT', 'R', 'L');
    expect(engine.aliases.resolve('L')).toBeNull();
    expect(engine.aliases.userAliases()).toEqual({ QQ: 'CIRCLE', L: '' });
    expect(saved).toBe(2);
    type('ALIASEDIT', 'RESET');
    expect(engine.aliases.resolve('L')?.command).toBe('LINE');
    expect(engine.aliases.resolve('QQ')).toBeNull();
    engine.aliases.applyUserAliases({ ZZ: 'ZOOM' });
    expect(engine.aliases.resolve('ZZ')?.command).toBe('ZOOM');
  });
});

describe('external references', () => {
  it('XREF lists, binds and detaches; BEDIT refuses an xref', () => {
    const { doc, engine, type } = session();
    const line = { type: 'LINE', start: { x: 0, y: 0 }, end: { x: 5, y: 0 }, handle: 'X1', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1 } as unknown as CadEntity;
    doc.setBlock({ name: 'SITE', description: '', entities: [line], xref: 'site.dxf' });
    type('-INSERT', 'SITE', '0,0', '1', '0');
    type('-INSERT', 'SITE', '20,0', '1', '0');
    type('XREF', '?');
    expect(engine.history.some((l) => l.includes('"SITE"  site.dxf  (2 references)'))).toBe(true);
    type('BEDIT', 'SITE');
    expect(engine.history.some((l) => l.includes('is an external reference'))).toBe(true);
    type('XREF', 'B', '');
    expect(doc.getBlock('SITE')!.xref).toBeUndefined();
    doc.setBlock({ ...doc.getBlock('SITE')!, xref: 'site.dxf' });
    type('XREF', 'D', 'site');
    expect(doc.getBlock('SITE')).toBeUndefined();
    expect([...doc.entities.values()].filter((e) => e.type === 'INSERT')).toHaveLength(0);
  });
});
