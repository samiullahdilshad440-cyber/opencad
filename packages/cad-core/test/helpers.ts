import { createSession } from '../src';
export const session = () => {
  const s = createSession();
  /** Type a sequence of command-line entries (each = text + Enter). */
  const type = (...inputs: string[]) => { for (const i of inputs) s.engine.submitText(i); };
  return { ...s, type };
};
export const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
