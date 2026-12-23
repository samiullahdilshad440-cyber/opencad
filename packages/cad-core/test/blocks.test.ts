import { describe, expect, it } from 'vitest';
import type { CadEntity, InsertEntity } from '../src';
import { CadDocument, entityBBox, insertChildren } from '../src';
import { session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];
const inserts = (doc: { entities: Map<string, CadEntity> }) => all(doc).filter((e): e is InsertEntity => e.type === 'INSERT');

describe('blocks', () => {
  it('BLOCK converts the selection into a reference; INSERT places scaled, rotated copies', () => {
    const { doc, engine, type } = session();
    type('REC', '0,0', '10,5'); type('C', '5,2.5', '1');
    type('BLOCK', 'DOOR', '0,0');
    engine.submitSelection(all(doc).map((e) => e.handle)); type('');
    expect(doc.getBlock('door')?.entities).toHaveLength(2);
    expect(inserts(doc)).toHaveLength(1);
    expect(all(doc)).toHaveLength(1);
    type('I', 'DOOR', '100,100', '2', '90');
    const r = inserts(doc)[1]!;
    const b = entityBBox(r);
    // 10×5 rotated 90° and doubled: x ∈ [90,100], y ∈ [100,120].
    expect(b.minX).toBeCloseTo(90); expect(b.maxX).toBeCloseTo(100);
    expect(b.minY).toBeCloseTo(100); expect(b.maxY).toBeCloseTo(120);
    expect(insertChildren(r).find((c) => c.type === 'CIRCLE')).toMatchObject({ radius: 2 });
  });

  it('references move, mirror and explode; undo restores them', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', '');
    type('-BLOCK', 'BAR', '0,0'); engine.submitSelection(all(doc).map((e) => e.handle)); type('');
    expect(all(doc)).toHaveLength(0); // -BLOCK removes the originals
    type('I', 'BAR', '5,5', '', '');
    const r = inserts(doc)[0]!;
    type('M'); engine.submitSelection([r.handle]); type('', '0,0', '1,1');
    expect((doc.get(r.handle) as InsertEntity).position).toEqual({ x: 6, y: 6 });
    type('X'); engine.submitSelection([r.handle]); type('');
    const line = all(doc)[0]!;
    expect(line).toMatchObject({ type: 'LINE', start: { x: 6, y: 6 }, end: { x: 16, y: 6 } });
    type('U');
    expect(inserts(doc)).toHaveLength(1);
  });

  it('BEDIT edits in place and BCLOSE updates every reference', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', '');
    type('-BLOCK', 'BAR', '0,0'); engine.submitSelection(all(doc).map((e) => e.handle)); type('');
    type('I', 'BAR', '0,0', '', ''); type('I', 'BAR', '0,50', '', '');
    type('BEDIT', 'BAR');
    expect(all(doc).filter((e) => e.type === 'LINE')).toHaveLength(1);
    type('C', '5,0', '2');
    type('BCLOSE', '');
    expect(doc.getBlock('BAR')!.entities).toHaveLength(2);
    for (const r of inserts(doc)) expect(r.entities).toHaveLength(2);
    expect(all(doc).filter((e) => e.type !== 'INSERT')).toHaveLength(0);
  });

  it('block table survives save/load', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', '');
    type('BLOCK', 'B1', '0,0'); engine.submitSelection(all(doc).map((e) => e.handle)); type('');
    const back = CadDocument.fromJSON(JSON.parse(JSON.stringify(doc.toJSON())));
    expect(back.getBlock('B1')?.entities).toHaveLength(1);
    expect(inserts(back)).toHaveLength(1);
  });
});
