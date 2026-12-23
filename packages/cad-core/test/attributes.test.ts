import { describe, expect, it } from 'vitest';
import { createSession, insertChildren, type CadEntity, type InsertEntity } from '../src';

const setup = () => {
  const s = createSession();
  const type = (...xs: string[]) => xs.forEach((x) => s.engine.submitText(x));
  const all = () => [...s.doc.entities.values()];
  const last = () => all().at(-1)!;
  const shown = (e: CadEntity) => insertChildren(e as InsertEntity).filter((c) => c.type === 'TEXT').map((c) => (c as { value: string }).value);
  /** A DOOR block: a line, a ROOM attribute (default 101) and an invisible FIRE attribute. */
  const door = () => {
    type('LINE', '0,0', '10,0', '');
    type('ATTDEF', '', 'room', 'Room number', '101', '0,2', '2.5', '0');
    type('ATTDEF', 'I', '', 'FIRE', 'Fire rating', '30 min', '0,-4', '2.5', '0');
    type('-BLOCK', 'DOOR', '0,0', 'ALL', '');
  };
  return { ...s, type, all, last, shown, door };
};

describe('block attributes', () => {
  it('ATTDEF defines a tagged field that shows its tag until it is in a block', () => {
    const { type, last } = setup();
    type('ATTDEF', '', 'room no', 'room', 'Room number', '101', '5,5', '3', '0');
    const t = last();
    expect(t).toMatchObject({ type: 'TEXT', value: 'ROOM', height: 3, attdef: { tag: 'ROOM', prompt: 'Room number', default: '101' } });
  });

  it('INSERT asks for each value; references show their own values; invisible ones hide', () => {
    const { doc, type, last, shown, door } = setup();
    door();
    expect(doc.entities.size).toBe(0);
    type('INSERT', 'DOOR', '100,0', '', '', 'B-205', '');
    const a = last() as InsertEntity;
    expect(a.attribs).toEqual({ ROOM: 'B-205', FIRE: '30 min' });
    expect(shown(a)).toEqual(['B-205']);
    type('ATTREQ', '0');
    type('INSERT', 'DOOR', '200,0', '', '');
    expect((last() as InsertEntity).attribs).toEqual({ ROOM: '101', FIRE: '30 min' });

    type('ATTDISP', 'ON');
    expect(shown(doc.require(a.handle))).toEqual(['B-205', '30 min']);
    type('ATTDISP', 'OFF');
    expect(shown(doc.require(a.handle))).toEqual([]);
    type('U');
    expect(shown(doc.require(a.handle))).toEqual(['B-205', '30 min']);
    type('ATTDISP', 'N');
  });

  it('ATTEDIT and -ATTEDIT change values, one at a time or as a global replace', () => {
    const { doc, engine, type, last, door } = setup();
    door();
    type('ATTREQ', '0');
    type('INSERT', 'DOOR', '0,0', '', '');
    const a = last();
    type('INSERT', 'DOOR', '50,0', '', '');
    const b = last();
    type('ATTEDIT'); engine.submitEntity(a.handle, { x: 0, y: 0 }); type('A-101', '60 min');
    expect((doc.require(a.handle) as InsertEntity).attribs).toEqual({ ROOM: 'A-101', FIRE: '60 min' });
    type('-ATTEDIT', 'N', '', 'ROOM', ''); engine.submitSelection([a.handle, b.handle]); type('', '101', '202');
    expect((doc.require(a.handle) as InsertEntity).attribs!.ROOM).toBe('A-202');
    expect((doc.require(b.handle) as InsertEntity).attribs!.ROOM).toBe('202');
  });

  it('ATTSYNC adds new tags with defaults and drops removed ones; BURST keeps values, EXPLODE gives definitions back', () => {
    const { doc, engine, type, all, last, door } = setup();
    door();
    type('ATTREQ', '0');
    type('INSERT', 'DOOR', '0,0', '', '');
    const a = last();
    type('ATTEDIT'); engine.submitEntity(a.handle, { x: 0, y: 0 }); type('7', '');
    // Redefine DOOR with only a WIDTH attribute.
    type('ATTDEF', '', 'WIDTH', 'Width', '900', '0,5', '2', '0');
    const w = last();
    type('-BLOCK', 'DOOR', 'Y', '0,0'); engine.submitSelection([w.handle]); type('');
    type('ATTSYNC', 'DOOR');
    expect((doc.require(a.handle) as InsertEntity).attribs).toEqual({ WIDTH: '900' });

    type('BURST'); engine.submitSelection([a.handle]); type('');
    expect(all().map((e) => e.type === 'TEXT' && [e.value, !!e.attdef])).toEqual([['900', false]]);

    type('INSERT', 'DOOR', '0,0', '', '');
    type('EXPLODE'); engine.submitSelection([last().handle]); type('');
    expect(last()).toMatchObject({ type: 'TEXT', value: 'WIDTH', attdef: { tag: 'WIDTH' } });
  });

  it('TEXTEDIT edits an attribute definition and a reference', () => {
    const { doc, engine, type, last, door } = setup();
    type('ATTDEF', '', 'NAME', 'Name', 'x', '0,0', '2', '0');
    const d = last();
    type('TEXTEDIT'); engine.submitEntity(d.handle, { x: 0, y: 0 }); type('TITLE', 'Drawing title', 'UNTITLED', '');
    expect(doc.require(d.handle)).toMatchObject({ value: 'TITLE', attdef: { tag: 'TITLE', prompt: 'Drawing title', default: 'UNTITLED' } });
    door();
  });
});
