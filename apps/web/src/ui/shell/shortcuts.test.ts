import { describe, expect, it } from 'vitest';
import { comboOf } from './shortcuts';

const k = (key: string, o: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  comboOf({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });

describe('shortcut combos', () => {
  it('names combinations and leaves typing keys alone', () => {
    expect(k('d', { ctrlKey: true, shiftKey: true, code: 'KeyD' })).toBe('Ctrl+Shift+D');
    expect(k('¬', { altKey: true, code: 'KeyL' })).toBe('Alt+L');
    expect(k('F5')).toBe('F5');
    expect(k('l')).toBeNull();
    expect(k('L', { shiftKey: true, code: 'KeyL' })).toBeNull();
    expect(k('Control', { ctrlKey: true })).toBeNull();
    expect(k('1', { metaKey: true, code: 'Digit1' })).toBe('Ctrl+1');
  });
});
