import { createSession, layoutViewports, modelToPaper, paperToModel, switchLayout, vportIsPlan } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import { plotList } from '../src';

// South-west isometric camera rotation (looking from (-1,-1,1)).
const isoQ = (() => {
  const back = [-1, -1, 1].map((v) => v / Math.sqrt(3)) as [number, number, number];
  const right: [number, number, number] = [Math.SQRT1_2, -Math.SQRT1_2, 0];
  const up = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  // Rotation matrix columns right, up, back → quaternion.
  const m = [[right[0]!, up[0]!, back[0]], [right[1]!, up[1]!, back[1]], [right[2]!, up[2]!, back[2]]];
  const w = Math.sqrt(1 + m[0]![0]! + m[1]![1]! + m[2]![2]!) / 2;
  return { w, x: (m[2]![1]! - m[1]![2]!) / (4 * w), y: (m[0]![2]! - m[2]![0]!) / (4 * w), z: (m[1]![0]! - m[0]![1]!) / (4 * w) };
})();

describe('3D views in layout viewports', () => {
  it('maps the XY plane through an isometric viewport and plots circles as ellipses', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('CIRCLE', '0,0', '50');
    switchLayout(doc, 'Layout1');
    const vp = layoutViewports(doc, 'Layout1')[0]!;
    doc.modifyEntity(vp.handle, (e) => ({ ...e, vport: { ...vp.vport, center: { x: 0, y: 0 }, scale: 1, view: { q: isoQ } } }) as typeof e);
    const v = layoutViewports(doc, 'Layout1')[0]!;
    expect(vportIsPlan(v)).toBe(false);
    const p = modelToPaper(v, { x: 30, y: -20 });
    const back = paperToModel(v, p);
    expect(back.x).toBeCloseTo(30); expect(back.y).toBeCloseTo(-20);
    // The X axis runs up and to the right on the sheet in a SW isometric view.
    const o = modelToPaper(v, { x: 0, y: 0 }), xAxis = modelToPaper(v, { x: 10, y: 0 });
    expect(xAxis.x).toBeGreaterThan(o.x); expect(xAxis.y).toBeGreaterThan(o.y);

    const items = plotList(doc.toJSON(), { layout: 'Layout1' }).items.filter((i) => i.kind === 'path');
    const circle = items.find((i) => 'points' in i || 'pts' in i) ?? items[0];
    expect(circle).toBeTruthy();
    const pts = JSON.stringify(circle).match(/"x":(-?[\d.e-]+),"y":(-?[\d.e-]+)/g)!.map((s) => s.match(/-?[\d.e-]+/g)!.map(Number) as [number, number]);
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const wdt = Math.max(...xs) - Math.min(...xs), hgt = Math.max(...ys) - Math.min(...ys);
    // A circle seen isometrically: full width 100, height 100·sin(35.26°) ≈ 57.7.
    expect(wdt).toBeCloseTo(100, 0);
    expect(hgt).toBeCloseTo(57.7, 0);
  });

  it('plots solid edges projected with their height', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('BOX', '0,0', '@10,10', '10');
    switchLayout(doc, 'Layout1');
    const vp = layoutViewports(doc, 'Layout1')[0]!;
    doc.modifyEntity(vp.handle, (e) => ({ ...e, vport: { ...vp.vport, center: { x: 0, y: 0 }, scale: 1, view: { q: isoQ } } }) as typeof e);
    const o = modelToPaper(layoutViewports(doc, 'Layout1')[0]!, { x: 0, y: 0 });
    const paths = plotList(doc.toJSON(), { layout: 'Layout1' }).items.filter((i) => i.kind === 'path');
    const pts = JSON.stringify(paths).match(/"x":(-?[\d.e-]+),"y":(-?[\d.e-]+)/g)!.map((s) => s.match(/-?[\d.e-]+/g)!.map(Number) as [number, number]);
    // The vertical edge at the origin rises straight up the sheet by 10·cos(35.26°) ≈ 8.165.
    expect(pts.some(([x, y]) => Math.abs(x - o.x) < 1e-6 && Math.abs(y - o.y - 8.165) < 1e-3)).toBe(true);
  });
});
