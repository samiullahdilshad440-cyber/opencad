import { describe, expect, it } from 'vitest';
import {
  angleOnArc, arcFrom3Points, bulgeToPrim, circlePrim, closestPoint, compose, deg2rad, intersect, isReflection,
  reflection, rotation, segment, tangentPoints, translation, apply, arcPrim, xline,
} from '../src';

describe('intersections', () => {
  it('line × line (bounded and extended)', () => {
    const a = segment({ x: 0, y: 0 }, { x: 10, y: 10 });
    const b = segment({ x: 0, y: 10 }, { x: 10, y: 0 });
    expect(intersect(a, b)).toEqual([{ x: 5, y: 5 }]);
    const c = segment({ x: 20, y: 0 }, { x: 20, y: 1 });
    expect(intersect(a, c)).toEqual([]);
    const [p] = intersect(a, c, { extendA: true, extendB: true });
    expect(p!.x).toBeCloseTo(20); expect(p!.y).toBeCloseTo(20);
  });
  it('parallel lines do not intersect', () => {
    expect(intersect(segment({ x: 0, y: 0 }, { x: 1, y: 0 }), segment({ x: 0, y: 1 }, { x: 1, y: 1 }), { extendA: true, extendB: true })).toEqual([]);
  });
  it('line × circle: secant, tangent, miss', () => {
    const c = circlePrim({ x: 0, y: 0 }, 5);
    expect(intersect(segment({ x: -10, y: 0 }, { x: 10, y: 0 }), c)).toHaveLength(2);
    const t = intersect(segment({ x: -10, y: 5 }, { x: 10, y: 5 }), c);
    expect(t).toHaveLength(1); expect(t[0]!.x).toBeCloseTo(0);
    expect(intersect(segment({ x: -10, y: 6 }, { x: 10, y: 6 }), c)).toHaveLength(0);
  });
  it('line × arc respects arc extent', () => {
    const upper = arcPrim({ x: 0, y: 0 }, 5, 0, Math.PI);
    const pts = intersect(xline({ x: 0, y: -10 }, { x: 0, y: 1 }), upper);
    expect(pts).toHaveLength(1); expect(pts[0]!.y).toBeCloseTo(5);
  });
  it('circle × circle', () => {
    const pts = intersect(circlePrim({ x: 0, y: 0 }, 5), circlePrim({ x: 8, y: 0 }, 5));
    expect(pts).toHaveLength(2);
    for (const p of pts) { expect(p.x).toBeCloseTo(4); expect(Math.abs(p.y)).toBeCloseTo(3); }
  });
});

describe('arcs & bulges', () => {
  it('bulge 1 = semicircle, CCW', () => {
    const p = bulgeToPrim({ x: 1, y: 0 }, { x: -1, y: 0 }, 1);
    expect(p.kind).toBe('arc');
    if (p.kind !== 'arc') return;
    expect(p.r).toBeCloseTo(1); expect(p.c.x).toBeCloseTo(0); expect(p.c.y).toBeCloseTo(0);
    expect(closestPoint(p, { x: 0, y: 5 }).y).toBeCloseTo(1); // passes through the top
  });
  it('negative bulge goes clockwise (through the bottom)', () => {
    const p = bulgeToPrim({ x: 1, y: 0 }, { x: -1, y: 0 }, -1);
    if (p.kind !== 'arc') throw new Error();
    expect(closestPoint(p, { x: 0, y: -5 }).y).toBeCloseTo(-1);
  });
  it('3-point arc orientation', () => {
    const a = arcFrom3Points({ x: 1, y: 0 }, { x: 0, y: -1 }, { x: -1, y: 0 })!;
    expect(angleOnArc(-Math.PI / 2, a.start, a.end)).toBe(true);
    expect(angleOnArc(Math.PI / 2, a.start, a.end)).toBe(false);
  });
  it('tangent points from external point', () => {
    const t = tangentPoints(circlePrim({ x: 0, y: 0 }, 1), { x: 2, y: 0 });
    expect(t).toHaveLength(2);
    for (const p of t) expect(p.x).toBeCloseTo(0.5);
  });
});

describe('affine', () => {
  it('rotation about a center', () => {
    const p = apply(rotation(deg2rad(90), { x: 1, y: 1 }), { x: 2, y: 1 });
    expect(p.x).toBeCloseTo(1); expect(p.y).toBeCloseTo(2);
  });
  it('reflection detects handedness and composes', () => {
    const m = reflection({ x: 0, y: 0 }, { x: 0, y: 1 });
    expect(isReflection(m)).toBe(true);
    const p = apply(compose(translation(1, 0), m), { x: 3, y: 2 });
    expect(p.x).toBeCloseTo(-2); expect(p.y).toBeCloseTo(2);
  });
});
