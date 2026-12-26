import { describe, expect, it } from 'vitest';
import { createSession } from '../src';
import { editDistance } from '../src/commands/aliases';

describe('help for beginners', () => {
  it('suggests the command a typo meant', () => {
    expect(editDistance('LNIE', 'LINE')).toBe(1);
    const { engine } = createSession();
    engine.submitText('LNIE');
    expect(engine.history.at(-1)).toContain('Did you mean LINE?');
    engine.submitText('CIRCEL');
    expect(engine.history.at(-1)).toContain('CIRCLE');
    engine.submitText('QQQQQQ');
    expect(engine.history.at(-1)).not.toContain('Did you mean');
  });

  it('explains what a prompt accepts', () => {
    const { engine } = createSession();
    engine.submitText('LINE'); engine.submitText('abc');
    expect(engine.history.at(-1)).toContain('@100<45');
    expect(engine.state.command).toBe('LINE');
  });

  it('HELP prints a guide without a panel, also during a command', () => {
    const { engine } = createSession();
    engine.submitText('?');
    expect(engine.history.join('\n')).toContain('Esc cancels');
    engine.submitText('CIRCLE'); engine.submitText("'HELP");
    expect(engine.state.command).toBe('CIRCLE');
  });
});
