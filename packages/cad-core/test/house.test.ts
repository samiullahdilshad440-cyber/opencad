import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatLength, meshVolume, parseCoordinate, parseLength, shapeVolume, solidWorldMesh, leafEntities, type SolidEntity } from '../src';
import { session } from './helpers';
import { ftin, houseScr, houseScript, MODEL_DX, splitWall, subtractRects } from './house/house10marla';

describe('feet-inch (architectural) input and output', () => {
  it('parses the forms AutoCAD accepts', () => {
    expect([`40'`, `13'6"`, `13'-6"`, `13'-6 1/2"`, `18'7-1/2"`, `6"`, `3/4"`, `-2'`, `10`, `1'0.5"`].map(parseLength))
      .toEqual([480, 162, 162, 162.5, 223.5, 6, 0.75, -24, 10, 12.5]);
    for (const bad of ['abc', '"', "'", "5'6", '1/0"']) expect(parseLength(bad), bad).toBeNaN();
    expect(parseCoordinate(`40',68'`)).toEqual({ kind: 'point', point: { x: 480, y: 816 } });
    expect(parseCoordinate(`@13'6"<90`, { lastPoint: { x: 0, y: 0 } })).toMatchObject({ kind: 'point', point: { y: 162 } });
    expect(parseCoordinate(`",5`)).toBeNull();
  });
  it('formats architectural and engineering lengths', () => {
    expect(formatLength(480, 4, 4)).toBe(`40'-0"`);
    expect(formatLength(162.5, 4, 4)).toBe(`13'-6 1/2"`);
    expect(formatLength(143.99, 4, 4)).toBe(`12'-0"`);
    expect(formatLength(162.5, 3, 2)).toBe(`13'-6.50"`);
    for (const v of [0, 6, 57, 223.5, 816, 1440.25]) expect(parseLength(ftin(v))).toBeCloseTo(v, 6);
  });
});

describe('drafting commands', () => {
  it('TEXT writes lines until an empty entry', () => {
    const s = session();
    s.type('TEXT', '0,0', '5', '0', 'FIRST', 'SECOND', '');
    const t = [...s.doc.entities.values()].filter((e) => e.type === 'TEXT');
    expect(t.map((e) => e.type === 'TEXT' && e.value)).toEqual(['FIRST', 'SECOND']);
    expect(t[1]!.type === 'TEXT' && t[1]!.position.y).toBeCloseTo(-5 * 1.6667, 3);
  });
  it('DIMLINEAR measures in the current units', () => {
    const s = session();
    s.type('UNITS', 'Architectural', '4', 'DIMLINEAR', `0,0`, `13'6",0`, `6',-2'`);
    expect(s.engine.history.some((l) => l.includes(`Dimension text = 13'-6"`))).toBe(true);
    const txt = [...s.doc.entities.values()].flatMap(leafEntities).find((e) => e.type === 'TEXT');
    expect(txt?.type === 'TEXT' && txt.value).toBe(`13'-6"`);
  });
  it('typing a system variable name sets it (SETVAR)', () => {
    const s = session();
    s.type('ELEVATION', `10'6"`, 'DIMSCALE', '48');
    expect(s.doc.sysvars.ELEVATION).toBe(126);
    expect(s.doc.sysvars.DIMSCALE).toBe(48);
  });
  it('EXTRUDE turns closed profiles into solids at ELEVATION and deletes the profile (DELOBJ)', () => {
    const s = session();
    s.type('ELEVATION', '10', 'PLINE', '0,0', '30,0', '30,10', '10,10', '10,30', '0,30', 'C', 'EXTRUDE', 'L', '', '12');
    const sol = [...s.doc.entities.values()];
    expect(sol).toHaveLength(1);
    const e = sol[0] as SolidEntity;
    expect(e.shape.kind).toBe('PRISM');
    expect(shapeVolume(e.shape)).toBeCloseTo((30 * 10 + 10 * 20) * 12, 6); // L-shape, non-convex
    const m = solidWorldMesh(e);
    expect(meshVolume(m)).toBeCloseTo(shapeVolume(e.shape), 6);
    const zs = m.positions.filter((_, i) => i % 3 === 2);
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([10, 22]);
    s.type('DELOBJ', '0', 'CIRCLE', '0,0', '5', 'EXTRUDE', 'L', '', '3');
    expect([...s.doc.entities.values()].map((x) => x.type)).toEqual(['3DSOLID', 'CIRCLE', '3DSOLID']);
  });
  it('wall splitting and slab holes', () => {
    expect(splitWall({ x0: 0, y0: 0, x1: 100, y1: 9 }, [{ kind: 'arch', at: { x0: 20, y0: -5, x1: 40, y1: 15 } }]))
      .toEqual([{ x0: 0, y0: 0, x1: 20, y1: 9 }, { x0: 40, y0: 0, x1: 100, y1: 9 }]);
    const pieces = subtractRects({ x0: 0, y0: 0, x1: 10, y1: 10 }, [{ x0: 2, y0: 2, x1: 4, y1: 4 }]);
    expect(pieces.reduce((a, p) => a + (p.x1 - p.x0) * (p.y1 - p.y0), 0)).toBe(96);
  });
});

describe('10 marla house drafted from the command line', () => {
  const s = session();
  const script = houseScript();
  s.type(...script);
  const all = [...s.doc.entities.values()].flatMap(leafEntities);
  const on = (layer: string) => all.filter((e) => e.layer === layer);

  it('runs every entry without an error or rejected input', () => {
    const bad = s.engine.history.filter((l) => /invalid|unknown|not available|requires|error|cannot|must be|skipped/i.test(l));
    expect(bad).toEqual([]);
    expect(s.engine.isActive).toBe(false);
    expect(script.length).toBeGreaterThan(3000);
  });

  it('produces the two plans and the model on their layers', () => {
    expect(on('A-WALL').length).toBeGreaterThan(80);
    expect(on('A-DOOR').length).toBe(2 * (11 + 9)); // leaf + swing arc per door
    expect(on('A-GLAZ').length).toBe(3 * (12 + 13));
    expect(on('A-DIMS').filter((e) => e.type === 'TEXT').map((e) => e.type === 'TEXT' && e.value).slice(0, 2)).toEqual([`40'-0"`, `68'-0"`]);
    const labels = on('A-TEXT').map((e) => (e.type === 'TEXT' ? e.value : ''));
    for (const n of ['MASTER BEDROOM', 'BEDROOM 2', 'DRAWING / BAITHAK', 'KITCHEN', 'BEDROOM 3', 'BEDROOM 4', 'BEDROOM 5', 'BEDROOM 6', 'FIRST FLOOR PLAN']) expect(labels).toContain(n);
    // EXTRUDE consumed every profile: only solids on the 3D layers.
    const model = all.filter((e) => e.layer.startsWith('3D-'));
    expect(model.length).toBeGreaterThan(250);
    expect(model.every((e) => e.type === '3DSOLID')).toBe(true);
  });

  it('the model is watertight, sits on the site and reaches the stair tower roof', () => {
    const solids = all.filter((e): e is SolidEntity => e.type === '3DSOLID');
    let zMin = Infinity, zMax = -Infinity, xMin = Infinity;
    for (const e of solids) {
      const m = solidWorldMesh(e);
      expect(meshVolume(m)).toBeCloseTo(shapeVolume(e.shape), 3);
      for (let i = 0; i < m.positions.length; i += 3) {
        xMin = Math.min(xMin, m.positions[i]!);
        zMin = Math.min(zMin, m.positions[i + 2]!); zMax = Math.max(zMax, m.positions[i + 2]!);
      }
    }
    expect(xMin).toBe(MODEL_DX);
    expect(zMin).toBe(-6);
    expect(zMax).toBe(2 * 126 + 96 + 6); // roof + 8' stair tower + slab = 29'6"
    // Walls: 2 storeys of 10' each.
    const wallTops = new Set(on('3D-WALL').map((e) => { const m = solidWorldMesh(e as SolidEntity); return Math.max(...m.positions.filter((_, i) => i % 3 === 2)); }));
    expect(wallTops.has(120)).toBe(true);
    expect(wallTops.has(246)).toBe(true);
  });

  it('examples/house-10-marla.scr is up to date with the generator', () => {
    const file = readFileSync(new URL('../../../examples/house-10-marla.scr', import.meta.url), 'utf8');
    expect(file.split('\n').filter((l) => !l.startsWith(';')).join('\n')).toBe(houseScr());
  });

  it('round-trips through the document snapshot', () => {
    const snap = JSON.parse(JSON.stringify(s.doc.toJSON()));
    expect(snap.entities.length).toBe(s.doc.entities.size);
    // Dimension blocks travel with the drawing.
    expect(snap.blocks.length).toBe([...s.doc.entities.values()].filter((e) => e.type === 'INSERT').length);
  });
});

describe('-LAYER wildcards', () => {
  it('OFF with A-* turns off every matching layer', () => {
    const s = session();
    s.type('-LAYER', 'New', 'A-WALL,A-DOOR,3D-WALL', '', '-LAYER', 'OFF', 'A-*', '');
    expect([...s.doc.layers.values()].filter((l) => !l.on).map((l) => l.name).sort()).toEqual(['A-DOOR', 'A-WALL']);
  });
});
