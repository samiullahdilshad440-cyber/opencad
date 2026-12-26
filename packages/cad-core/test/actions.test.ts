import { describe, expect, it } from 'vitest';
import { macroList } from '../src';
import { session } from './helpers';

describe('action recorder', () => {
  it('records commands, typed input and picks, then replays them by name', async () => {
    const { doc, engine, type } = session();
    type('ACTRECORD');
    expect(engine.recording).toEqual([]);
    type('RECTANG', '0,0', '@10,5');
    engine.run('CIRCLE'); engine.submitPoint({ x: 5, y: 2.5 }); type('2');
    type('ACTSTOP', 'boxhole');
    expect(engine.recording).toBeNull();
    expect(Object.keys(macroList(doc))).toEqual(['BOXHOLE']);
    const before = doc.entities.size;
    type('BOXHOLE');
    expect(doc.entities.size).toBe(before + 2);
    type('ACTPLAY', 'BOXHOLE');
    await Promise.resolve();
    expect(doc.entities.size).toBe(before + 4);
    // One undo per replayed command.
    type('U');
    expect(doc.entities.size).toBe(before + 3);
  });

  it('rejects names of existing commands and manages macros', () => {
    const { doc, engine, type } = session();
    type('ACTRECORD', 'LINE', '0,0', '1,1', '', 'ACTSTOP', 'line', 'L2');
    expect(engine.history.some((l) => l.includes('"LINE" is already a command'))).toBe(true);
    type('ACTMANAGER', 'Rename', 'L2', 'DIAG');
    expect(Object.keys(macroList(doc))).toEqual(['DIAG']);
    type('ACTMANAGER', 'Delete', 'DIAG');
    expect(macroList(doc)).toEqual({});
    type('ACTSTOP');
    expect(engine.history.at(-1)).toMatch(/not recording/);
  });
});
