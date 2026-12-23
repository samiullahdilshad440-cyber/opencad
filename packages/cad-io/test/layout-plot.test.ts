import { createSession, layoutViewports, switchLayout } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import { plotList, writePdf, writeSvg, type PlotItem } from '../src';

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

describe('plot fidelity', () => {
  it('wide polylines plot as filled outlines; plot style tables recolour', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('PLINE', '0,0', 'W', '2', '2', '50,0', '');
    t('COLOR', '1');
    t('LINE', '0,10', '50,10', '');
    const snap = doc.toJSON();
    const fills = plotList(snap, {}).items.filter((i) => i.kind === 'fill');
    expect(fills.length).toBe(1);
    const xs = fills[0]!.cmds.filter((c) => c.t === 'L' || c.t === 'M').map((c) => (c as { y: number }).y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2);
    const red = (style: string) => plotList(snap, { plotStyle: style }).items.find((i) => i.kind === 'path')!.rgb;
    expect(red('acad.ctb')).toEqual([255, 0, 0]);
    expect(red('monochrome.ctb')).toEqual([0, 0, 0]);
    expect(red('grayscale.ctb')).toEqual([76, 76, 76]);
    expect(red('screening 50%.ctb')).toEqual([255, 128, 128]);
  });

  it('a layout plots with its own page setup style; named setups save and restore', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('COLOR', '1'); t('LINE', '0,0', '100,0', '');
    switchLayout(doc, 'Layout1');
    t('PAGESETUP', 'STyle', 'Grayscale');
    t('PAGESETUP', 'SAve', 'Client A1');
    const path = plotList(doc.toJSON(), { layout: 'Layout1' }).items.find((i) => i.clip)!;
    expect(path.rgb).toEqual([76, 76, 76]);
    t('PAGESETUP', 'A1', 'P');
    switchLayout(doc, 'Layout2');
    t('PAGESETUP', 'R', 'client a1');
    const l2 = (doc.sysvars._LAYOUTS as { name: string; paper: { name: string; w: number }; plotStyle?: string }[]).find((l) => l.name === 'Layout2')!;
    expect(l2).toMatchObject({ paper: { name: 'ISO A3', w: 420 }, plotStyle: 'grayscale.ctb' });
  });
});

describe('viewport layer freeze and clipping', () => {
  it('VPLAYER freezes a layer in one viewport only; VPCLIP clips to a polygon without moving the view', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('-LAYER', 'M', 'FURN', '');
    t('LINE', '0,0', '100,0', '');
    switchLayout(doc, 'Layout1');
    t('MVIEW', '2', 'Vertical', 'Fit');
    const [a, b] = layoutViewports(doc, 'Layout1').slice(-2);
    t('VPLAYER', 'Freeze', 'FURN', 'Select');
    engine.submitSelection([a!.handle]); t('', '');
    expect(doc.get(a!.handle)).toMatchObject({ vport: { frozen: ['FURN'] } });
    expect((doc.get(b!.handle) as typeof b)!.vport.frozen).toBeUndefined();
    const clipsOf = (h: string) => {
      const xs = (doc.get(h) as typeof a)!.vertices.map((v) => v.x);
      return plotList(doc.toJSON(), { layout: 'Layout1' }).items.filter((i) => i.kind === 'path' && i.clip && i.clip.minX === Math.min(...xs) && i.clip.maxX === Math.max(...xs)).length;
    };
    expect(clipsOf(a!.handle)).toBe(0);
    expect(clipsOf(b!.handle)).toBe(1);
    // Polygon clip keeps the model where it was on the sheet.
    type PathItem = Extract<PlotItem, { kind: 'path' }>;
    const before = JSON.stringify((plotList(doc.toJSON(), { layout: 'Layout1' }).items.find((i) => i.kind === 'path' && i.clip && i.clip.minX === Math.min(...(doc.get(b!.handle) as typeof b)!.vertices.map((v) => v.x)))! as PathItem).cmds);
    const bb = (doc.get(b!.handle) as typeof b)!.vertices;
    const x0 = Math.min(...bb.map((v) => v.x)), x1 = Math.max(...bb.map((v) => v.x)), y0 = Math.min(...bb.map((v) => v.y)), y1 = Math.max(...bb.map((v) => v.y));
    t('VPCLIP');
    engine.submitEntity(b!.handle, { x: 0, y: 0 });
    t('', `${x0},${y0}`, `${x1},${y0}`, `${(x0 + x1) / 2},${y1 - 1}`, '');
    const vb = doc.get(b!.handle) as typeof b;
    expect(vb!.vertices.length).toBe(3);
    const item = plotList(doc.toJSON(), { layout: 'Layout1' }).items.find((i) => i.kind === 'path' && i.clip && i.clip.minX === Math.min(...(doc.get(b!.handle) as typeof b)!.vertices.map((v) => v.x)))!;
    expect(item.clip!.poly).toHaveLength(3);
    expect(JSON.stringify((item as PathItem).cmds)).toBe(before);
    expect(writeSvg(doc.toJSON(), { layout: 'Layout1' })).toContain('<polygon points=');
    expect(writePdf(doc.toJSON(), { layout: 'Layout1' })).toMatch(/ m .* l .* l h W n/);
    t('VPCLIP'); engine.submitEntity(b!.handle, { x: 0, y: 0 }); t('D');
    expect((doc.get(b!.handle) as typeof b)!.vertices.length).toBe(4);
  });
});
