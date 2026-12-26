import { describe, expect, it } from 'vitest';
import { mtextLines, mtextPlain, parseMText, type CadEntity, type TextEntity } from '../src';
import { session } from './helpers';

describe('MTEXT format codes', () => {
  it('parses fonts, bold/italic, colour, height, underline, stacks and escapes', () => {
    const [p1, p2] = parseMText('Plain {\\fArial|b1|i0;Bold} \\C1;red\\C256; \\H2x;big\\Pa\\S1/2; \\L\\{u\\}\\l', 2.5);
    expect(p1!.map((r) => [r.text, !!r.bold, r.color?.kind === 'aci' ? r.color.index : null, r.scale])).toEqual([
      ['Plain ', false, null, 1], ['Bold', true, null, 1], [' ', false, null, 1], ['red', false, 1, 1], [' ', false, 256, 1], ['big', false, 256, 2],
    ]);
    expect(p2![0]!.text).toBe('a');
    expect(p2![1]!.stack).toEqual({ top: '1', bottom: '2', kind: '/' });
    expect(p2!.at(-1)).toMatchObject({ text: '{u}', underline: true });
    expect(mtextPlain('A {\\fx|b1;B}\\PC\\S3/4;')).toBe('A B\nC3/4');
  });

  it('lays formatted MTEXT out as styled runs with underline and fraction bars', () => {
    const { doc, type } = session();
    type('MTEXT', '0,0', '200,-50', 'Width {\\fArial|b1;3} \\L\\C1;mm\\l\\P1\\S1/2;');
    const m = [...doc.entities.values()][0] as TextEntity;
    const leaves = mtextLines(m) as CadEntity[];
    const texts = leaves.filter((l): l is TextEntity => l.type === 'TEXT');
    expect(texts.map((t) => t.value)).toEqual(['Width', '3', 'mm', '1', '1', '2']);
    expect(texts[1]!.bold).toBe(true);
    expect(texts[2]!.color).toEqual({ kind: 'aci', index: 1 });
    // Runs follow each other along the baseline.
    expect(texts[1]!.position.x).toBeGreaterThan(texts[0]!.position.x);
    expect(texts[2]!.position.x).toBeGreaterThan(texts[1]!.position.x);
    expect(texts[0]!.position.y).toBeCloseTo(texts[2]!.position.y);
    // Underline under "mm" and the fraction bar are lines.
    expect(leaves.filter((l) => l.type === 'LINE')).toHaveLength(2);
    // Fraction: smaller numerals, one above the other.
    expect(texts[4]!.height).toBeLessThan(m.height);
    expect(texts[4]!.position.y).toBeGreaterThan(texts[5]!.position.y);
  });
});

describe('MTEXT columns', () => {
  it('flows lines into static columns, plain and formatted', () => {
    const { doc, type } = session();
    type('MTEXT', '0,100', 'Columns', 'Static', '2', '10', '', '40,80', 'one\\Ptwo\\Pthree\\Pfour\\Pfive\\Psix');
    const e = [...doc.entities.values()][0]!;
    expect(e).toMatchObject({ mtext: { width: 40, columns: { count: 2, gutter: 10 } } });
    expect((e as TextEntity).mtext!.columns!.height).toBeCloseTo(20);
    const xs = (e2: typeof e) => mtextLines(e2 as never).filter((l) => l.type === 'TEXT').map((l) => [(l as { value: string }).value, Math.round((l as { position: { x: number } }).position.x)]);
    // Line pitch 2.5·1.6667 ≈ 4.17: five lines (4 pitches + one height ≈ 19.2) fit in 20 units; the sixth goes to column 2 at x = 50.
    expect(xs(e)).toEqual([['one', 0], ['two', 0], ['three', 0], ['four', 0], ['five', 0], ['six', 50]]);
    const rich = { ...e, value: (e as TextEntity).value.replace('one', '{\\C1;one}') } as typeof e;
    expect(xs(rich)).toEqual([['one', 0], ['two', 0], ['three', 0], ['four', 0], ['five', 0], ['six', 50]]);
  });
});
