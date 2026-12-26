import { describe, expect, it } from 'vitest';
import { createSession, fieldText, formatFieldDate, leafEntities, type TextEntity } from '../src';

describe('MTEXT fields', () => {
  it('formats dates and finds nested codes', () => {
    expect(formatFieldDate(new Date(2026, 0, 5, 14, 7), 'dd/MM/yyyy HH:mm')).toBe('05/01/2026 14:07');
    expect(formatFieldDate(new Date(2026, 0, 5), 'MMMM d, yyyy')).toBe('January 5, 2026');
    expect(fieldText('Area: %<\\AcObjProp Object(%<\\_ObjId 2A>%).Area>% m', ['12'])).toBe('Area: 12 m');
    expect(fieldText('A %<\\AcVar Date>% B')).toBe('A #### B');
  });

  it('shows an object area that follows UPDATEFIELD', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('RECTANG', '0,0', '10,20');
    const rect = [...doc.entities.values()][0]!;
    t('FIELD', 'Object');
    engine.submitEntity(rect.handle, { x: 0, y: 5 });
    t('Area', '', '50,50', '2.5');
    const txt = [...doc.entities.values()].find((e) => e.type === 'TEXT') as TextEntity;
    expect(txt.fields).toEqual(['200.0000']);
    expect((leafEntities(txt)[0] as TextEntity).value).toBe('200.0000');
    engine.submitText('SCALE'); engine.submitEntity(rect.handle, { x: 0, y: 5 }); t('', '0,0', '2');
    // Until updated, the field keeps its value (like AutoCAD); UPDATEFIELD refreshes it.
    expect((doc.get(txt.handle) as TextEntity).fields).toEqual(['200.0000']);
    t('UPDATEFIELD', 'L', '');
    expect((doc.get(txt.handle) as TextEntity).fields).toEqual(['800.0000']);
  });
});

describe('MTEXT lists', () => {
  it('hangs the number and wraps to the text column', () => {
    const { doc, engine } = createSession();
    engine.submitText('MTEXT'); engine.submitText('0,0'); engine.submitText('40,-20');
    engine.submitText('\\pxi-2,l2,t2;1.\tfirst item that is long enough to wrap\n2.\tsecond');
    const e = [...doc.entities.values()][0] as TextEntity;
    const parts = leafEntities(e).filter((x): x is TextEntity => x.type === 'TEXT');
    const num1 = parts.find((p) => p.value === '1.')!, item = parts.find((p) => p.value.startsWith('first'))!;
    expect(num1.position.x).toBeCloseTo(0);
    expect(item.position.x).toBeCloseTo(2 * e.height);
    // Wrapped lines of item 1 start in the text column too.
    const wrapped = parts.filter((p) => p !== item && p !== num1 && !/^\d\.$/.test(p.value) && p.value !== 'second');
    expect(wrapped.length).toBeGreaterThan(0);
    for (const w of wrapped) expect(w.position.x).toBeCloseTo(2 * e.height);
  });
});
