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
