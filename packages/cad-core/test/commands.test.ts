import { describe, expect, it } from 'vitest';
import type { ArcEntity, CircleEntity, LineEntity, PolylineEntity } from '../src';
import { close, session } from './helpers';

const all = <T>(doc: { entities: Map<string, unknown> }) => [...doc.entities.values()] as T[];

describe('LINE', () => {
  it('draws a closed triangle with relative / polar input and Close', () => {
    const { doc, engine, type } = session();
    type('L', '0,0');
    expect(engine.state.promptText).toBe('Specify next point or [Undo]:');
    type('@100,0', '@50<90');
    expect(engine.state.promptText).toBe('Specify next point or [Close/Undo]:');
    type('C');
    const lines = all<LineEntity>(doc);
    expect(lines).toHaveLength(3);
    expect(lines[1]!.end.x).toBeCloseTo(100); expect(lines[1]!.end.y).toBeCloseTo(50);
    expect(lines[2]!.end).toEqual({ x: 0, y: 0 });
    expect(engine.isActive).toBe(false);
  });

  it('in-command Undo removes the last segment; whole command is one UNDO step', () => {
    const { doc, type } = session();
    type('L', '0,0', '10,0', '10,10', 'U', '0,10', '');
    expect(doc.entities.size).toBe(2);
    type('U');
    expect(doc.entities.size).toBe(0);
    type('REDO');
    expect(doc.entities.size).toBe(2);
  });

  it('direct distance entry follows the cursor direction; ORTHO constrains picks', () => {
    const { doc, engine, type } = session();
    type('L', '0,0');
    engine.setCursor({ x: 0, y: 30 });
    type('25', '');
    const [l] = all<LineEntity>(doc);
    expect(l!.end.x).toBeCloseTo(0); expect(l!.end.y).toBeCloseTo(25);

    doc.setSysVar('ORTHOMODE', true, { record: false });
    type('L', '0,0');
    engine.submitPoint({ x: 40, y: 3 });
    type('');
    expect(all<LineEntity>(doc)[1]!.end).toEqual({ x: 40, y: 0 });
  });

  it('ESC keeps drawn segments; Enter at Command: repeats last command', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '5,0');
    engine.cancel();
    expect(doc.entities.size).toBe(1);
    type('');
    expect(engine.state.command).toBe('LINE');
  });

  it('invalid input re-prompts without advancing', () => {
    const { engine, type } = session();
    type('L', 'hello');
    expect(engine.history.some((l) => l.startsWith('Invalid point.'))).toBe(true);
    expect(engine.state.promptText).toBe('Specify first point:');
  });

  it('unknown and unimplemented commands are reported', () => {
    const { engine, type } = session();
    type('FOO');
    expect(engine.history.at(-1)).toMatch(/Unknown command "FOO"/);
    engine.aliases.registerCommand('ZZFUTURE'); // known name without an implementation
    type('ZZFUTURE');
    expect(engine.history.at(-1)).toMatch(/ZZFUTURE is not available yet/);
  });
});

describe('CIRCLE / ARC / RECTANG / POLYGON / PLINE', () => {
  it('CIRCLE center-radius, Diameter, 2P, 3P and remembered default radius', () => {
    const { doc, engine, type } = session();
    type('C', '0,0', '10');
    type('C', '50,0', 'D', '30');
    type('C', '2P', '0,100', '20,100');
    type('C', '3P', '1,0', '0,1', '-1,0');
    type('C', '0,0');
    expect(engine.state.promptText).toBe('Specify radius of circle or [Diameter] <15.0000>:');
    type('');
    const radii = all<CircleEntity>(doc).map((c) => c.radius);
    expect(radii).toEqual([10, 15, 10, expect.closeTo(1, 9), 15]);
  });

  it('ARC through three points', () => {
    const { doc, type } = session();
    type('A', '10,0', '0,10', '-10,0');
    const [a] = all<ArcEntity>(doc);
    expect(a!.radius).toBeCloseTo(10);
    expect(a!.startAngle).toBeCloseTo(0); expect(a!.endAngle).toBeCloseTo(Math.PI);
  });

  it('RECTANG with @ dimensions makes a closed 4-vertex polyline', () => {
    const { doc, type } = session();
    type('REC', '10,10', '@40,20');
    const [r] = all<PolylineEntity>(doc);
    expect(r!.closed).toBe(true);
    expect(r!.vertices.map((v) => [v.x, v.y])).toEqual([[10, 10], [50, 10], [50, 30], [10, 30]]);
  });

  it('POLYGON inscribed hexagon has vertices on the circle', () => {
    const { doc, type } = session();
    type('POL', '6', '0,0', 'I', '10');
    const [p] = all<PolylineEntity>(doc);
    expect(p!.vertices).toHaveLength(6);
    for (const v of p!.vertices) expect(Math.hypot(v.x, v.y)).toBeCloseTo(10);
    // bottom edge horizontal
    const ys = p!.vertices.map((v) => v.y).sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(ys[1]!);
  });

  it('PLINE with a tangent arc segment and Close', () => {
    const { doc, type } = session();
    type('PL', '0,0', '10,0', 'A', '10,10', 'L', '0,10', 'C');
    const [p] = all<PolylineEntity>(doc);
    expect(p!.closed).toBe(true);
    expect(p!.vertices).toHaveLength(4);
    expect(p!.vertices[1]!.bulge).toBeCloseTo(1); // semicircle continuing tangent to +X
  });
});

describe('modify commands', () => {
  it('MOVE / COPY / ROTATE / SCALE / MIRROR on a selection', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', '');
    const h = [...doc.entities.keys()][0]!;
    type('M'); engine.submitSelection([h]); type('', '0,0', '5,5');
    expect((doc.get(h) as LineEntity).start).toEqual({ x: 5, y: 5 });

    type('CO'); engine.submitSelection([h]); type('', '0,0', '0,100', '0,200', '');
    expect(doc.entities.size).toBe(3);

    type('RO'); engine.submitSelection([h]); type('', '5,5', '90');
    const r = doc.get(h) as LineEntity;
    expect(r.end.x).toBeCloseTo(5); expect(r.end.y).toBeCloseTo(15);

    type('SC'); engine.submitSelection([h]); type('', '5,5', '2');
    expect((doc.get(h) as LineEntity).end.y).toBeCloseTo(25);

    type('MI'); engine.submitSelection([h]); type('', '0,0', '0,10', 'Y');
    expect((doc.get(h) as LineEntity).start.x).toBeCloseTo(-5);
  });

  it('noun/verb: preselection skips the Select objects prompt; ERASE ALL', () => {
    const { doc, engine, type } = session();
    type('C', '0,0', '5', 'C', '20,0', '5');
    engine.selection = [[...doc.entities.keys()][0]!];
    type('E');
    expect(doc.entities.size).toBe(1);
    type('E', 'ALL', '');
    expect(doc.entities.size).toBe(0);
  });

  it('OFFSET a line by distance toward the picked side', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '10,0', '');
    const h = [...doc.entities.keys()][0]!;
    type('O', '5');
    engine.submitEntity(h, { x: 5, y: 0 });
    type('3,-1', '');
    const ls = all<LineEntity>(doc);
    expect(ls).toHaveLength(2);
    expect(ls[1]!.start).toEqual({ x: 0, y: -5 });
  });

  it('TRIM (quick mode) a line crossing two others', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '30,0', '');
    type('L', '10,-5', '10,5', '');
    type('L', '20,-5', '20,5', '');
    const h = [...doc.entities.keys()][0]!;
    type('TR');
    engine.submitEntity(h, { x: 15, y: 0 });
    type('');
    const ls = all<LineEntity>(doc).filter((l) => l.start.y === 0 && l.end.y === 0);
    expect(ls.map((l) => [l.start.x, l.end.x]).sort()).toEqual([[0, 10], [20, 30]]);
    type('U');
    expect((doc.get(h) as LineEntity).end.x).toBe(30);
    expect(doc.entities.size).toBe(3);
  });

  it('TRIM turns a circle into an arc', () => {
    const { doc, engine, type } = session();
    type('C', '0,0', '10');
    type('L', '-20,0', '20,0', '');
    const c = [...doc.entities.keys()][0]!;
    type('TR'); engine.submitEntity(c, { x: 0, y: 10 }); type('');
    const a = doc.get(c) as ArcEntity;
    expect(a.type).toBe('ARC');
    expect(a.startAngle).toBeCloseTo(Math.PI); expect(a.endAngle).toBeCloseTo(0, 6);
  });

  it('EXTEND a line to a boundary', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '5,0', '');
    type('L', '20,-5', '20,5', '');
    const h = [...doc.entities.keys()][0]!;
    type('EX'); engine.submitEntity(h, { x: 4, y: 0 }); type('');
    expect((doc.get(h) as LineEntity).end.x).toBeCloseTo(20);
  });

  it('FILLET two perpendicular lines with radius 5', () => {
    const { doc, engine, type } = session();
    type('L', '0,0', '20,0', '');
    type('L', '0,0', '0,20', '');
    const [h1, h2] = [...doc.entities.keys()];
    type('F', 'R', '5');
    expect(doc.sysvars.FILLETRAD).toBe(5);
    engine.submitEntity(h1!, { x: 15, y: 0 });
    engine.submitEntity(h2!, { x: 0, y: 15 });
    const arc = all<ArcEntity>(doc).find((e) => e.type === 'ARC')!;
    expect(arc.radius).toBe(5);
    expect(arc.center.x).toBeCloseTo(5); expect(arc.center.y).toBeCloseTo(5);
    const l1 = doc.get(h1!) as LineEntity;
    expect(Math.min(l1.start.x, l1.end.x)).toBeCloseTo(5);
  });
});

describe('-LAYER and locking', () => {
  it('Make sets current layer; new entities go on it; locked layers block edits', () => {
    const { doc, engine, type } = session();
    type('-LA', 'M', 'Walls', '');
    expect(doc.sysvars.CLAYER).toBe('Walls');
    type('L', '0,0', '10,0', '');
    const [l] = all<LineEntity>(doc);
    expect(l!.layer).toBe('Walls');
    type('-LA', 'LO', 'Walls', '');
    type('E', 'ALL', '');
    expect(doc.entities.size).toBe(1); // locked → not selectable
    expect(() => doc.deleteEntity(l!.handle)).toThrow(/locked/);
    expect(engine.isActive).toBe(false);
  });
});
