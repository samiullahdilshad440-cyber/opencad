import { describe, expect, it } from 'vitest';
import { AliasRegistry, CoordParseError, parseCoordinate } from '../src';

describe('alias resolution (acad.pgp parity)', () => {
  const reg = new AliasRegistry();
  it.each([
    ['L', 'LINE'], ['pl', 'PLINE'], ['C', 'CIRCLE'], ['REC', 'RECTANG'], ['A', 'ARC'], ['EL', 'ELLIPSE'],
    ['POL', 'POLYGON'], ['CO', 'COPY'], ['M', 'MOVE'], ['RO', 'ROTATE'], ['TR', 'TRIM'], ['EX', 'EXTEND'],
    ['O', 'OFFSET'], ['MI', 'MIRROR'], ['F', 'FILLET'], ['CHA', 'CHAMFER'], ['DI', 'DIST'], ['MA', 'MATCHPROP'],
    ['LA', 'LAYER'], ['PR', 'PROPERTIES'], ['EXT', 'EXTRUDE'], ['REV', 'REVOLVE'], ['UNI', 'UNION'],
    ['SU', 'SUBTRACT'], ['IN', 'INTERSECT'], ['3DO', '3DORBIT'], ['REG', 'REGION'], ['BO', 'BOUNDARY'],
    ['H', 'HATCH'], ['Z', 'ZOOM'], ['RE', 'REGEN'], ['OS', 'OSNAP'], ['line', 'LINE'],
  ])('%s → %s', (input, cmd) => expect(reg.resolve(input)?.command).toBe(cmd));

  it('handles _ (international), - (command-line) and \' (transparent) prefixes', () => {
    expect(reg.resolve('_line')).toEqual({ command: 'LINE', transparent: false, dash: false });
    expect(reg.resolve('-LA')).toEqual({ command: 'LAYER', transparent: false, dash: true });
    expect(reg.resolve("'Z")).toEqual({ command: 'ZOOM', transparent: true, dash: false });
    expect(reg.resolve('NOTACOMMAND')).toBeNull();
  });

  it('autocomplete puts the exact alias first and learns from usage', () => {
    expect(reg.suggest('L')[0]).toMatchObject({ command: 'LINE', isAlias: true });
    const before = reg.suggest('RE').map((m) => m.command);
    reg.noteUsage('REVOLVE'); reg.noteUsage('REVOLVE');
    const after = reg.suggest('RE').map((m) => m.command);
    expect(before[0]).toBe('REGEN'); // exact alias
    expect(after.indexOf('REVOLVE')).toBeLessThan(before.indexOf('REVOLVE'));
  });
});

describe('coordinate entry', () => {
  const last = { x: 10, y: 10 };
  it('absolute, relative, polar', () => {
    expect(parseCoordinate('5,6')).toEqual({ kind: 'point', point: { x: 5, y: 6 } });
    expect(parseCoordinate('@5,-6', { lastPoint: last })).toEqual({ kind: 'point', point: { x: 15, y: 4 } });
    const p = parseCoordinate('@10<90', { lastPoint: last });
    expect(p?.kind === 'point' && p.point.x).toBeCloseTo(10);
    expect(p?.kind === 'point' && p.point.y).toBeCloseTo(20);
    const q = parseCoordinate('10<180');
    expect(q?.kind === 'point' && q.point.x).toBeCloseTo(-10);
  });
  it('3D, scientific, # override with DYN relative default', () => {
    expect(parseCoordinate('1,2,3')).toEqual({ kind: 'point', point: { x: 1, y: 2 }, z: 3 });
    expect(parseCoordinate('1e2,.5')).toEqual({ kind: 'point', point: { x: 100, y: 0.5 } });
    expect(parseCoordinate('5,5', { lastPoint: last, relativeByDefault: true })).toEqual({ kind: 'point', point: { x: 15, y: 15 } });
    expect(parseCoordinate('#5,5', { lastPoint: last, relativeByDefault: true })).toEqual({ kind: 'point', point: { x: 5, y: 5 } });
  });
  it('direct distance, @ and errors', () => {
    expect(parseCoordinate('25')).toEqual({ kind: 'distance', value: 25 });
    expect(parseCoordinate('@', { lastPoint: last })).toEqual({ kind: 'point', point: last });
    expect(() => parseCoordinate('@1,1')).toThrow(CoordParseError);
    expect(parseCoordinate('abc')).toBeNull();
  });
});
