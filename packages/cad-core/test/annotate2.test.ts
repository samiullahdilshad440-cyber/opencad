import { describe, expect, it } from 'vitest';
import { leafEntities, type CadEntity, type TextEntity } from '../src';
import { session } from './helpers';

/** Dimensions are single objects: look at their pieces too. */
const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()].flatMap(leafEntities);
const texts = (doc: { entities: Map<string, CadEntity> }) => all(doc).filter((e): e is TextEntity => e.type === 'TEXT').map((t) => t.value);

describe('dimensions', () => {
  it('DIMALIGNED measures the true length of a sloped line', () => {
    const { doc, type } = session();
    type('DIMALIGNED', '0,0', '30,40', '-10,20');
    expect(texts(doc)).toEqual(['50.0000']);
  });

  it('DIMRADIUS / DIMDIAMETER', () => {
    const { doc, engine, type } = session();
    type('C', '0,0', '12.5');
    const c = all(doc)[0]!;
    type('DIMRADIUS'); engine.submitEntity(c.handle, { x: 12.5, y: 0 }); type('30,10');
    type('DIMDIAMETER'); engine.submitEntity(c.handle, { x: 12.5, y: 0 }); type('5,5');
    expect(texts(doc)).toEqual(['R12.5000', 'Ø25.0000']);
  });

  it('DIMANGULAR by vertex and two lines', () => {
    const { doc, engine, type } = session();
    type('DIMANGULAR', '', '0,0', '10,0', '0,10', '5,5');
    expect(texts(doc).at(-1)).toBe('90°');
    type('L', '0,0', '100,0', ''); type('L', '0,0', '100,100', '');
    const [l1, l2] = all(doc).filter((e) => e.type === 'LINE').slice(-2);
    type('DIMANGULAR');
    engine.submitEntity(l1!.handle, { x: 50, y: 0 });
    engine.submitEntity(l2!.handle, { x: 50, y: 50 });
    type('40,10');
    expect(texts(doc).at(-1)).toBe('45°');
  });

  it('DIMORDINATE shows X for a vertical leader and Y for a horizontal one', () => {
    const { doc, type } = session();
    type('DIMORDINATE', '25,10', '25,40');
    type('DIMORDINATE', '25,10', '60,10');
    expect(texts(doc)).toEqual(['25.0000', '10.0000']);
  });

  it('DIM repeats, and its Undo removes the last dimension only', () => {
    const { doc, type } = session();
    type('DIM', '0,0', '10,0', '5,5', '0,0', '0,20', '-5,10');
    expect(texts(doc)).toEqual(['10.0000', '20.0000']);
    type('U');
    expect(texts(doc)).toEqual(['10.0000']);
    type('');
    expect(texts(doc)).toEqual(['10.0000']);
  });
});

describe('leaders and MTEXT', () => {
  it('QLEADER and MLEADER add a leader with text', () => {
    const { doc, type } = session();
    type('QLEADER', '0,0', '10,10', '', '', 'NOTE A', '');
    type('MLEADER', '50,0', '60,10', 'NOTE B', '');
    expect(texts(doc)).toEqual(['NOTE A', 'NOTE B']);
  });

  it('MTEXT wraps words to the frame width', () => {
    const { doc, type } = session();
    type('MTEXT', '0,100', 'H', '2', '30,80', 'one two three four five six seven');
    const objs = [...doc.entities.values()];
    expect(objs).toHaveLength(1);
    expect(objs[0]).toMatchObject({ type: 'TEXT', value: 'one two three four five six seven', mtext: { width: 30 } });
    const lines = texts(doc);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe('one two three four five six seven');
    const ys = (all(doc) as TextEntity[]).map((l) => l.position.y);
    expect(ys[1]).toBeLessThan(ys[0]!);
  });

  it('MTEXT is one object with paragraphs; \\P starts a new one; TEXTEDIT edits it', () => {
    const { doc, engine, type } = session();
    type('MTEXT', '0,0', 'W', '0', 'First line\\PSecond line');
    const m = [...doc.entities.values()][0]!;
    expect(m).toMatchObject({ value: 'First line\nSecond line', mtext: { width: 0 } });
    expect(texts(doc)).toEqual(['First line', 'Second line']);
    type('TEXTEDIT'); engine.submitEntity(m.handle, { x: 0, y: 0 }); type('A\\PB\\PC', '');
    expect(texts(doc)).toEqual(['A', 'B', 'C']);
  });
});

describe('inquiry', () => {
  it('AREA by points, by Object, and Add/Subtract totals', () => {
    const { doc, engine, type } = session();
    type('AREA', '0,0', '10,0', '10,10', '0,10', '');
    expect(engine.history.some((l) => l.startsWith('Area = 100.0000, Perimeter = 40.0000'))).toBe(true);
    type('REC', '0,0', '20,10'); type('C', '50,50', '1');
    const [rect, circ] = all(doc);
    type('AREA', 'A', 'O');
    engine.submitEntity(rect!.handle, { x: 0, y: 0 });
    type('', 'S', 'O');
    engine.submitEntity(circ!.handle, { x: 51, y: 50 });
    expect(engine.history.some((l) => /^Total area = 196\.858/.test(l))).toBe(true);
  });

  it('LIST prints geometry; MEASUREGEOM radius', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '3,4', '');
    type('LIST'); engine.submitSelection([all(doc)[0]!.handle]); type('');
    expect(engine.history.some((l) => l.includes('Length = 5.0000'))).toBe(true);
    type('C', '0,0', '7');
    type('MEASUREGEOM', 'R');
    engine.submitEntity(all(doc)[1]!.handle, { x: 7, y: 0 });
    expect(engine.history.some((l) => l === 'Radius = 7.0000')).toBe(true);
  });
});
