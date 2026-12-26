import { describe, expect, it } from 'vitest';
import { annoVisible, entityBBox, type CadEntity, type InsertEntity, type TextEntity } from '../src';
import { session } from './helpers';

const texts = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()].filter((e): e is TextEntity => e.type === 'TEXT');
const dims = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()].filter((e): e is InsertEntity => e.type === 'INSERT' && !!e.dim);

describe('annotative scaling', () => {
  it('annotative text is sized for paper and follows CANNOSCALE when it supports the scale', () => {
    const { doc, engine, type } = session();
    type('-STYLE', 'Yes', '2.5');
    type('CANNOSCALE', '1:50');
    type('TEXT', '0,0', '2.5', '0', 'ROOM', '');
    const t = texts(doc)[0]!;
    expect(t.height).toBeCloseTo(125);
    expect(t.anno).toEqual({ scales: [50], at: 50 });
    // Add 1:100; switching CANNOSCALE resizes it (one undo step).
    type('OBJECTSCALE'); engine.submitEntity(t.handle, t.position); type('', 'Add', '1:100');
    type('CANNOSCALE', '1:100');
    expect((doc.get(t.handle) as TextEntity).height).toBeCloseTo(250);
    // A scale it doesn't support leaves it as is, and ANNOALLVISIBLE=0 hides it in views at that scale.
    type('CANNOSCALE', '1:20');
    expect((doc.get(t.handle) as TextEntity).height).toBeCloseTo(250);
    expect(annoVisible(doc, doc.get(t.handle)!, 20)).not.toBeNull();
    type('ANNOALLVISIBLE', '0');
    expect(annoVisible(doc, doc.get(t.handle)!, 20)).toBeNull();
    expect((annoVisible(doc, doc.get(t.handle)!, 50) as TextEntity).height).toBeCloseTo(125);
    // ANNOAUTOSCALE adds the new scale as CANNOSCALE changes.
    type('ANNOAUTOSCALE', '1', 'CANNOSCALE', '1:10');
    expect((doc.get(t.handle) as TextEntity).height).toBeCloseTo(25);
    expect(doc.get(t.handle)!.anno!.scales).toEqual([50, 100, 10]);
    doc.undo.undo();
    expect((doc.get(t.handle) as TextEntity).height).toBeCloseTo(250);
  });

  it('annotative dimensions keep a representation per scale', () => {
    const { doc, engine, type } = session();
    type('-DIMSTYLE', 'ANnotative', 'Yes');
    type('CANNOSCALE', '1:10');
    type('DIMLINEAR', '0,0', '1000,0', '500,200');
    const d = dims(doc)[0]!;
    expect(d.anno).toMatchObject({ scales: [10], at: 10 });
    const textOf = (e: InsertEntity) => e.entities.find((x): x is TextEntity => x.type === 'TEXT')!;
    expect(textOf(d).height).toBeCloseTo(25);
    type('OBJECTSCALE'); engine.submitEntity(d.handle, { x: 500, y: 200 }); type('', 'Add', '1:20');
    const d2 = doc.get(d.handle) as InsertEntity;
    expect(Object.keys(d2.anno!.reps!)).toEqual(['20']);
    const at20 = annoVisible(doc, d2, 20) as InsertEntity;
    expect(textOf(at20).height).toBeCloseTo(50);
    type('CANNOSCALE', '1:20');
    expect(textOf(doc.get(d.handle) as InsertEntity).height).toBeCloseTo(50);
    // Still measures the same thing.
    const b = entityBBox(doc.get(d.handle)!);
    expect(b.minX).toBeLessThan(1);
    expect(b.maxX).toBeGreaterThan(999);
    // Deleting the current scale falls back to the other one.
    type('OBJECTSCALE'); engine.submitEntity(d.handle, { x: 500, y: 200 }); type('', 'Delete', '1:20');
    expect((doc.get(d.handle) as InsertEntity).anno).toEqual({ scales: [10], at: 10 });
    expect(textOf(doc.get(d.handle) as InsertEntity).height).toBeCloseTo(25);
  });
});
