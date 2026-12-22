import { describe, expect, it } from 'vitest';
import { SpatialIndex } from '../src';

describe('SpatialIndex (R-tree)', () => {
  it('insert / search / update / remove', () => {
    const idx = new SpatialIndex();
    idx.insert('A', { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    idx.insert('B', { minX: 100, minY: 100, maxX: 110, maxY: 110 });
    expect(idx.search({ minX: 5, minY: 5, maxX: 6, maxY: 6 })).toEqual(['A']);
    idx.update('A', { minX: 200, minY: 200, maxX: 201, maxY: 201 });
    expect(idx.search({ minX: 5, minY: 5, maxX: 6, maxY: 6 })).toEqual([]);
    expect(idx.remove('B')).toBe(true);
    expect(idx.size).toBe(1);
  });
  it('bulk loads 100k boxes and answers windowed queries fast', () => {
    const idx = new SpatialIndex();
    const entries: [string, { minX: number; minY: number; maxX: number; maxY: number }][] = [];
    for (let i = 0; i < 100_000; i++) {
      const x = (i % 1000) * 10, y = Math.floor(i / 1000) * 10;
      entries.push([i.toString(16).toUpperCase(), { minX: x, minY: y, maxX: x + 5, maxY: y + 5 }]);
    }
    idx.load(entries);
    const t0 = performance.now();
    let hits = 0;
    for (let q = 0; q < 1000; q++) hits += idx.search({ minX: q, minY: q, maxX: q + 50, maxY: q + 50 }).length;
    expect(hits).toBeGreaterThan(0);
    expect(performance.now() - t0).toBeLessThan(500);
  });
  it('extents ignore infinite construction lines', () => {
    const idx = new SpatialIndex();
    idx.insert('A', { minX: 0, minY: 0, maxX: 10, maxY: 5 });
    idx.insert('X', { minX: -1e12, minY: -1e12, maxX: 1e12, maxY: 1e12 });
    expect(idx.extents()).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 5 });
  });
});
