import { describe, expect, it } from 'vitest';
import {
  applyPolar, CadDocument, collectOsnaps, filletLines, OsnapMode, resolveOsnap, snapToGrid, type LineEntity,
} from '../src';
import { session } from './helpers';

describe('CadDocument + UndoStack', () => {
  it('undo/redo groups, rollback, and spatial index stays in sync', () => {
    const doc = new CadDocument();
    doc.undo.begin('TEST');
    const e = doc.addEntity({ type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 1 });
    doc.modifyEntity(e.handle, (x) => (x.type === 'CIRCLE' ? { ...x, center: { x: 100, y: 100 } } : x));
    doc.undo.end();
    expect(doc.index.search({ minX: 99, minY: 99, maxX: 101, maxY: 101 })).toEqual([e.handle]);
    doc.undo.undo();
    expect(doc.entities.size).toBe(0);
    expect(doc.index.size).toBe(0);
    doc.undo.redo();
    expect(doc.index.search({ minX: 99, minY: 99, maxX: 101, maxY: 101 })).toEqual([e.handle]);

    doc.undo.begin('ABORT');
    doc.addEntity({ type: 'POINT', position: { x: 1, y: 1 } });
    doc.undo.rollback();
    expect(doc.entities.size).toBe(1);
  });

  it('batch() coalesces listener notifications', () => {
    const doc = new CadDocument();
    const calls: number[] = [];
    doc.subscribe((ops) => calls.push(ops.length));
    doc.batch(() => { for (let i = 0; i < 50; i++) doc.addEntity({ type: 'POINT', position: { x: i, y: 0 } }); });
    expect(calls).toEqual([50]);
  });

  it('JSON round-trip preserves entities, layers and handle seed', () => {
    const { doc, type } = session();
    type('-LA', 'N', 'Dims', '', 'L', '0,0', '10,10', '', 'C', '5,5', '3');
    const copy = CadDocument.fromJSON(JSON.parse(JSON.stringify(doc.toJSON())));
    expect([...copy.entities.values()]).toEqual([...doc.entities.values()]);
    expect(copy.layers.has('Dims')).toBe(true);
    const next = copy.newHandle();
    expect(doc.entities.has(next)).toBe(false);
  });

  it('layer rules: 0 cannot be deleted, current cannot be frozen, in-use cannot be deleted', () => {
    const doc = new CadDocument();
    expect(() => doc.deleteLayer('0')).toThrow();
    expect(() => doc.modifyLayer('0', { frozen: true })).toThrow();
    doc.addLayer('A');
    doc.setSysVar('CLAYER', 'A');
    doc.addEntity({ type: 'POINT', position: { x: 0, y: 0 } });
    doc.setSysVar('CLAYER', '0');
    expect(() => doc.deleteLayer('A')).toThrow(/in use/);
    expect(() => doc.addLayer('bad*name')).toThrow();
  });
});

describe('OSNAP', () => {
  const setup = () => {
    const { doc, type } = session();
    type('L', '0,0', '100,0', '');
    type('L', '50,-50', '50,50', '');
    type('C', '200,0', '20');
    return doc;
  };
  const all = Object.values(OsnapMode).reduce<number>((a, b) => a | b, 0);

  it('END beats NEA, MID, INT, CEN, QUA', () => {
    const doc = setup();
    const r = (x: number, y: number, modes = all) => resolveOsnap(doc, { cursor: { x, y }, aperture: 3, modes });
    expect(r(99, 1)).toMatchObject({ mode: 'END', point: { x: 100, y: 0 } });
    expect(r(51, 1)).toMatchObject({ mode: 'INT', point: { x: 50, y: 0 } });
    expect(r(48, 1, OsnapMode.MID | OsnapMode.NEA)).toMatchObject({ mode: 'MID', point: { x: 50, y: 0 } });
    expect(r(26, 1, OsnapMode.MID | OsnapMode.NEA)).toMatchObject({ mode: 'NEA' }); // MID marker outside aperture
    expect(r(201, 19)).toMatchObject({ mode: 'QUA', point: { x: 200, y: 20 } });
    expect(r(186, 14, OsnapMode.CEN)).toMatchObject({ mode: 'CEN', point: { x: 200, y: 0 } });
    expect(r(30, 1, OsnapMode.NEA)).toMatchObject({ mode: 'NEA', point: { x: 30, y: 0 } });
    expect(r(500, 500)).toBeNull();
  });

  it('PER and TAN use the previous point', () => {
    const doc = setup();
    const per = resolveOsnap(doc, { cursor: { x: 71, y: 1 }, aperture: 3, modes: OsnapMode.PER, lastPoint: { x: 70, y: 40 } });
    expect(per).toMatchObject({ mode: 'PER', point: { x: 70, y: 0 } });
    const tan = collectOsnaps(doc, { cursor: { x: 190, y: 17 }, aperture: 5, modes: OsnapMode.TAN, lastPoint: { x: 160, y: 0 } });
    expect(tan[0]?.mode).toBe('TAN');
  });

  it('EXT tracks the extension of an acquired line', () => {
    const doc = setup();
    const line = [...doc.entities.keys()][0]!;
    expect(resolveOsnap(doc, { cursor: { x: 130, y: 1 }, aperture: 3, modes: OsnapMode.EXT })).toBeNull();
    const r = resolveOsnap(doc, { cursor: { x: 130, y: 1 }, aperture: 3, modes: OsnapMode.EXT, acquired: [line] });
    expect(r).toMatchObject({ mode: 'EXT', point: { x: 130, y: 0 } });
  });

  it('collectOsnaps returns ranked candidates for Tab cycling', () => {
    const doc = setup();
    const c = collectOsnaps(doc, { cursor: { x: 50, y: 1 }, aperture: 3, modes: all });
    expect(c.length).toBeGreaterThan(1);
    expect(c[0]!.distance).toBeLessThanOrEqual(c[1]!.distance);
  });

  it('typed override at a point prompt ("END") is exposed to the view', () => {
    const { engine, type } = session();
    type('L', 'END');
    expect(engine.state.osnapOverride).toBe(OsnapMode.END);
  });

  it('polar tracking and grid snap', () => {
    const p = applyPolar({ x: 0, y: 0 }, { x: 10, y: 10.2 }, Math.PI / 4);
    expect(p?.angle).toBeCloseTo(Math.PI / 4);
    expect(applyPolar({ x: 0, y: 0 }, { x: 10, y: 5 }, Math.PI / 4)).toBeNull();
    expect(snapToGrid({ x: 14, y: 26 }, 10)).toEqual({ x: 10, y: 30 });
  });
});

describe('fillet solver edge cases', () => {
  const L = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
    handle: 'A', type: 'LINE', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1, transparency: -1, space: 'model',
    start: { x: x1, y: y1 }, end: { x: x2, y: y2 },
  });
  it('radius 0 makes a sharp corner from non-touching lines', () => {
    const r = filletLines(L(0, 0, 8, 0), { x: 4, y: 0 }, L(10, 2, 10, 20), { x: 10, y: 10 }, 0);
    expect(r.line1.end).toEqual({ x: 10, y: 0 });
    expect(r.line2.end).toEqual({ x: 10, y: 0 });
    expect(r.arc).toBeUndefined();
  });
  it('rejects parallel lines and too-large radius', () => {
    expect(() => filletLines(L(0, 0, 10, 0), { x: 1, y: 0 }, L(0, 5, 10, 5), { x: 1, y: 5 }, 1)).toThrow(/parallel/);
    expect(() => filletLines(L(0, 0, 10, 0), { x: 5, y: 0 }, L(0, 0, 0, 10), { x: 0, y: 5 }, 50)).toThrow(/too large/);
  });
});
