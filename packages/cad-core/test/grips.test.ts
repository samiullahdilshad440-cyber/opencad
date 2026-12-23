import { describe, expect, it } from 'vitest';
import { createSession, isDimension, type CadEntity, type Handle, type InsertEntity } from '../src';

const setup = () => {
  const s = createSession();
  const type = (...xs: string[]) => xs.forEach((x) => s.engine.submitText(x));
  const all = () => [...s.doc.entities.values()];
  const last = () => all().at(-1)!;
  const grip = (hs: Handle[], ...xs: string[]) => { s.engine.selection = hs; type('GRIPEDIT', ...xs); };
  const get = (h: Handle) => s.doc.require(h) as CadEntity & Record<string, unknown>;
  return { ...s, type, all, last, grip, get };
};

describe('grip editing', () => {
  it('stretches endpoints and vertices, moves by midpoints and centres, resizes circles by quadrants', () => {
    const { type, last, grip, get, engine } = setup();
    type('LINE', '0,0', '10,0', ''); const ln = last().handle;
    grip([ln], '10,0', '20,5');
    expect(get(ln)).toMatchObject({ start: { x: 0, y: 0 }, end: { x: 20, y: 5 } });
    expect(engine.selection).toEqual([ln]);
    grip([ln], '10,2.5', '10,12.5');
    expect(get(ln)).toMatchObject({ start: { x: 0, y: 10 }, end: { x: 20, y: 15 } });

    type('CIRCLE', '0,0', '5'); const c = last().handle;
    grip([c], '0,5', '0,8');
    expect(get(c).radius).toBe(8);
    grip([c], '0,0', '3,3');
    expect(get(c).center).toEqual({ x: 3, y: 3 });

    type('REC', '0,0', '10,10'); const r = last().handle;
    grip([r], '10,10', '15,12');
    expect((get(r).vertices as { x: number; y: number }[])[2]).toMatchObject({ x: 15, y: 12 });
    grip([r], '5,0', '5,-5');
    expect((get(r).vertices as { x: number; y: number }[]).slice(0, 2).map((v) => v.y)).toEqual([-5, -5]);

    type('ARC', '0,0', '5,5', '10,0'); const a = last().handle;
    grip([a], '5,5', '5,2');
    const arc = get(a) as unknown as { center: { x: number; y: number }; radius: number };
    expect(arc.center.x).toBeCloseTo(5);
    expect(Math.hypot(arc.center.x, arc.center.y)).toBeCloseTo(arc.radius);
  });

  it('Enter cycles MOVE / ROTATE / SCALE / MIRROR; Copy keeps the original; Undo steps back', () => {
    const { type, all, last, grip, get } = setup();
    type('LINE', '0,0', '10,0', ''); const ln = last().handle;
    grip([ln], '0,0', '', '5,5');
    expect(get(ln)).toMatchObject({ start: { x: 5, y: 5 }, end: { x: 15, y: 5 } });
    grip([ln], '5,5', '', '', '90');
    expect((get(ln).end as { x: number; y: number }).x).toBeCloseTo(5);
    expect((get(ln).end as { x: number; y: number }).y).toBeCloseTo(15);
    grip([ln], '5,5', '', '', '', '2');
    expect((get(ln).end as { x: number; y: number }).y).toBeCloseTo(25);
    grip([ln], '5,5', '', '', '', '', '0,0');
    expect((get(ln).end as { x: number; y: number }).x).toBeCloseTo(25);
    expect((get(ln).end as { x: number; y: number }).y).toBeCloseTo(5);

    grip([ln], '5,5', '', 'C', '10,10', '20,20', 'U', '30,30', '');
    expect(all()).toHaveLength(3);
    type('U');
    expect(all()).toHaveLength(1);
  });

  it('dimension grips move the dimension line or a defining point, attaching it to what it lands on', () => {
    const { doc, type, last, grip, all } = setup();
    type('LINE', '0,0', '100,0', ''); const ln = last().handle;
    type('LINE', '0,0', '0,30', '');
    type('DIMLINEAR', '0,0', '100,0', '50,-20');
    const d = all().find(isDimension)! as InsertEntity;
    grip([d.handle], '50,-20', '50,-40');
    expect((doc.require(d.handle) as InsertEntity).dim!.loc).toEqual({ x: 50, y: -40 });
    // Drop the first point on the other line's end: still associative, now to that line.
    type('LINE', '-30,0', '-30,10', ''); const other = last().handle;
    grip([d.handle], '0,0', '-30,10');
    const dd = (doc.require(d.handle) as InsertEntity).dim!;
    expect(dd.value).toBe(130);
    expect(dd.assoc).toEqual({ p1: { h: other, snap: 'end' }, p2: { h: ln, snap: 'end' } });
  });
});
