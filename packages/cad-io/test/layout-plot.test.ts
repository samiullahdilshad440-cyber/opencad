import { createSession, layoutViewports, switchLayout } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import { plotList, writePdf, writeSvg } from '../src';

describe('layout plotting', () => {
  it('plots the sheet 1:1 with model content scaled and clipped to each viewport', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('LINE', '0,0', '10000,0', '');
    switchLayout(doc, 'Layout1');
    t('VPSCALE', '1:100');
    const vp = layoutViewports(doc, 'Layout1')[0]!;
    const snap = doc.toJSON();
    const plot = plotList(snap, { layout: 'Layout1' });
    expect(plot.sheet).toMatchObject({ name: 'ISO A3', w: 420, h: 297 });
    const clipped = plot.items.filter((i) => i.clip);
    expect(clipped.length).toBe(1);
    // 10 m at 1:100 = 100 mm on paper.
    const path = clipped[0]!;
    expect(path.kind).toBe('path');
    if (path.kind === 'path') {
      const xs = path.cmds.filter((c) => c.t === 'M' || c.t === 'L').map((c) => (c as { x: number }).x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100);
    }
    // The viewport edge is on the no-plot VIEWPORTS layer; the border and title block plot.
    expect(plot.items.filter((i) => !i.clip && i.kind === 'path').length).toBeGreaterThan(3);
    expect(vp.layer).toBe('VIEWPORTS');
    const pdf = writePdf(snap, { layout: 'Layout1' });
    expect(pdf).toContain(`/MediaBox [0 0 ${(420 * 72 / 25.4).toFixed(3).replace(/\.?0+$/, '')}`);
    expect(pdf).toMatch(/ re W n/);
    const svg = writeSvg(snap, { layout: 'Layout1' });
    expect(svg).toContain('width="420mm" height="297mm"');
    expect(svg).toContain('<clipPath id="vp1">');
  });
});
