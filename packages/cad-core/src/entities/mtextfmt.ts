import type { Color } from './types';

/**
 * MTEXT inline formatting, in AutoCAD's format codes (what DXF stores and
 * the in-place editor writes):
 *
 *   {…}              group: formatting inside ends at the closing brace
 *   \fArial|b1|i1;   font, bold, italic (b0 / i0 turn them off)
 *   \L … \l          underline on / off      \O … \o  overline on / off
 *   \C1;             colour by ACI number    \c16711680;  true colour (0xRRGGBB)
 *   \H2.5;  \H1.5x;  text height, absolute or relative
 *   \S1/2;  \S1^2;  \S1#2;   stacked fraction (horizontal bar / tolerance / diagonal)
 *   \P               new paragraph            \~  non-breaking space
 *   \pxi-1,l1.5,t1.5;  paragraph indents in text heights: first line (i,
 *                    relative to l), left (l), tab stops (t). Lists use
 *                    "1.<tab>Item" or "•<tab>Item" with a hanging indent.
 *   tab (or ^I)      jumps to the next tab stop (the left indent first)
 *   \\  \{  \}       a literal \ { }
 */

export interface MTextStyle {
  font?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  overline?: boolean;
  color?: Color;
  /** Multiplier on the object's height. */
  scale: number;
}
export interface MTextRun extends MTextStyle {
  text: string;
  /** Stacked fraction: top over bottom (text is empty). */
  stack?: { top: string; bottom: string; kind: '/' | '^' | '#' };
}

/** A paragraph's indents and tab stops, in multiples of the text height. */
export interface ParaIndent { first: number; left: number; tabs: number[] }
/** A paragraph: its runs, and its indents when set by \p. */
export type MTextPara = MTextRun[] & { indent?: ParaIndent };

/** True when a value contains format codes (plain text takes the fast path). */
export const hasFormatting = (v: string): boolean => /[\\{}]/.test(v);

/** Parse a value into paragraphs of styled runs. `height` resolves absolute \H heights. */
export const parseMText = (value: string, height: number): MTextPara[] => {
  const paras: MTextPara[] = [[]];
  // Paragraph indents carry on to the following paragraphs until changed.
  let indent: ParaIndent | undefined;
  const newPara = () => { const p: MTextPara = []; if (indent) p.indent = indent; paras.push(p); };
  const stack: MTextStyle[] = [];
  let st: MTextStyle = { scale: 1 };
  let buf = '';
  const flush = () => {
    if (!buf) return;
    paras.at(-1)!.push({ ...st, text: buf });
    buf = '';
  };
  const set = (patch: Partial<MTextStyle>) => { flush(); st = { ...st, ...patch }; };
  const arg = (i: number): [string, number] => {
    const end = value.indexOf(';', i);
    return end < 0 ? [value.slice(i), value.length] : [value.slice(i, end), end + 1];
  };
  let i = 0;
  while (i < value.length) {
    const ch = value[i]!;
    if (ch === '\n') { flush(); newPara(); i++; continue; }
    if (ch === '^' && value[i + 1] === 'I') { buf += '\t'; i += 2; continue; }
    if (ch === '{') { flush(); stack.push(st); st = { ...st }; i++; continue; }
    if (ch === '}') { flush(); st = stack.pop() ?? st; i++; continue; }
    if (ch !== '\\' || i + 1 >= value.length) { buf += ch; i++; continue; }
    const code = value[i + 1]!;
    i += 2;
    switch (code) {
      case '\\': case '{': case '}': buf += code; break;
      case '~': buf += ' '; break;
      case 'P': case 'n': flush(); newPara(); break;
      case 'p': {
        const [a, next] = arg(i); i = next;
        const ind: ParaIndent = { first: 0, left: 0, tabs: [] };
        for (const part of a.replace(/^x/, '').split(',')) {
          const n = Number(part.slice(1));
          if (part[0] === 'i' && Number.isFinite(n)) ind.first = n;
          else if (part[0] === 'l' && Number.isFinite(n)) ind.left = Math.max(0, n);
          else if (part[0] === 't') ind.tabs = part.slice(1).split(/[ ,]/).map(Number).filter((v) => v > 0 && Number.isFinite(v));
        }
        // "\pi0,l0;" (or an empty \p) ends the list.
        indent = ind.first || ind.left || ind.tabs.length ? ind : undefined;
        flush();
        const cur = paras.at(-1)!;
        if (indent) cur.indent = indent; else delete cur.indent;
        break;
      }
      case 'L': set({ underline: true }); break;
      case 'l': set({ underline: false }); break;
      case 'O': set({ overline: true }); break;
      case 'o': set({ overline: false }); break;
      case 'f': case 'F': {
        const [a, next] = arg(i); i = next;
        const parts = a.split('|');
        const patch: Partial<MTextStyle> = {};
        if (parts[0]) patch.font = parts[0];
        for (const p of parts.slice(1)) {
          if (p[0] === 'b') patch.bold = p[1] === '1';
          else if (p[0] === 'i') patch.italic = p[1] === '1';
        }
        set(patch);
        break;
      }
      case 'C': {
        const [a, next] = arg(i); i = next;
        const n = Number(a);
        if (Number.isInteger(n) && n >= 0 && n <= 256) set({ color: { kind: 'aci', index: n } });
        break;
      }
      case 'c': {
        const [a, next] = arg(i); i = next;
        const n = Number(a);
        if (Number.isInteger(n) && n >= 0 && n <= 0xffffff) set({ color: { kind: 'rgb', r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 } });
        break;
      }
      case 'H': {
        const [a, next] = arg(i); i = next;
        const rel = /x$/i.test(a);
        const n = Number(rel ? a.slice(0, -1) : a);
        if (n > 0 && Number.isFinite(n)) set({ scale: rel ? st.scale * n : n / height });
        break;
      }
      case 'S': {
        const [a, next] = arg(i); i = next;
        const m = /^(.*?)([/^#])(.*)$/.exec(a);
        flush();
        if (m) paras.at(-1)!.push({ ...st, text: '', stack: { top: m[1]!, bottom: m[3]!, kind: m[2] as '/' | '^' | '#' } });
        else buf += a;
        break;
      }
      // Tracking, width, oblique, alignment, … : accepted and ignored.
      case 'T': case 'W': case 'Q': case 'A': { const [, next] = arg(i); i = next; break; }
      default: buf += `\\${code}`;
    }
  }
  flush();
  return paras;
};

/** Plain text of a formatted value (no codes; fractions as a/b). For search, LIST, exports. */
export const mtextPlain = (value: string): string =>
  !hasFormatting(value) ? value
    : parseMText(value, 1).map((p) => p.map((r) => (r.stack ? `${r.stack.top}/${r.stack.bottom}` : r.text)).join('')).join('\n');

/**
 * Width of a string per unit of text height. The default is an estimate
 * (≈ 0.6 h per character); the renderer installs its font metrics so
 * multiline text lays out runs where the glyphs really end.
 */
let measure = (s: string): number => s.length * 0.6;
const listeners: (() => void)[] = [];
/** Called when the metrics change (layout caches start over). */
export const onTextMeasure = (fn: () => void): void => { listeners.push(fn); };
export const setTextMeasure = (fn: (s: string) => number): void => { measure = fn; for (const l of listeners) l(); };
export const textAdvance = (s: string, height: number): number => measure(s) * height;

/** Advance of a run, in drawing units (bold a little wider). */
export const runWidth = (r: MTextRun, height: number): number => {
  const h = height * r.scale;
  if (r.stack) return Math.max(textAdvance(r.stack.top, h * 0.45), textAdvance(r.stack.bottom, h * 0.45)) + h * 0.2;
  return textAdvance(r.text, h) * (r.bold ? 1.08 : 1);
};
