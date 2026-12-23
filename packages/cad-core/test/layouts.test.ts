import { describe, expect, it } from 'vitest';
import {
  activeViewport, currentTab, isViewport, layoutList, layoutViewports, modelToPaper, paperToModel, parseScale, scaleLabel, switchLayout,
  type CadEntity, type ViewportEntity,
} from '../src';
import { close, session } from './helpers';

const all = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()];

describe('paper space layouts', () => {
  it('first visit creates a title block and a viewport framing the model at a standard scale', () => {
    const { doc, type } = session();
    type('RECTANG', '0,0', '12000,8000');
    switchLayout(doc, 'Layout1');
    expect(currentTab(doc)).toBe('Layout1');
    const vps = layoutViewports(doc, 'Layout1');
    expect(vps.length).toBe(1);
    const vp = vps[0]!;
    // 12 m × 8 m into ~390 × 226 mm → 1:50 is the largest standard scale that fits.
    expect(scaleLabel(doc, vp.vport.scale)).toBe('1:50');
    expect(vp.layer).toBe('VIEWPORTS');
    expect(doc.layers.get('VIEWPORTS')!.plot).toBe(false);
    expect(all(doc).filter((e) => e.space === 'Layout1').length).toBeGreaterThan(5);
    expect(layoutList(doc).find((l) => l.name === 'Layout1')!.init).toBe(true);
    // A second visit adds nothing.
    const n = doc.entities.size;
    switchLayout(doc, 'Model'); switchLayout(doc, 'Layout1');
    expect(doc.entities.size).toBe(n);
  });

  it('objects drawn on paper belong to the layout; only current-space objects are selectable', () => {
    const { doc, type } = session();
    type('LINE', '0,0', '100,0', '');
    switchLayout(doc, 'Layout1');
    type('CIRCLE', '50,50', '10');
    const c = all(doc).at(-1)!;
    expect(c.space).toBe('Layout1');
    expect(doc.isVisible(c)).toBe(true);
    expect(doc.isVisible(all(doc)[0]!)).toBe(false);
    switchLayout(doc, 'Model');
    expect(doc.isVisible(c)).toBe(false);
  });

  it('MVIEW 2/4/corners/Fit, MSPACE draws into the model, PSPACE returns to paper', () => {
    const { doc, type } = session();
    type('LAYOUT', 'N', 'Sheet A', 'LAYOUT', 'S', 'Sheet A');
    expect(currentTab(doc)).toBe('Sheet A');
    const before = layoutViewports(doc, 'Sheet A').length;
    type('MVIEW', '4', '');
    expect(layoutViewports(doc, 'Sheet A').length).toBe(before + 4);
    type('MV', '2', 'H', '20,20', '120,120');
    expect(layoutViewports(doc, 'Sheet A').length).toBe(before + 6);
    type('MV', '200,200', '250,250');
    expect(layoutViewports(doc, 'Sheet A').length).toBe(before + 7);
    type('MS');
    expect(activeViewport(doc)).not.toBeNull();
    type('LINE', '0,0', '10,10', '');
    expect(all(doc).at(-1)!.space).toBe('model');
    type('PS');
    expect(activeViewport(doc)).toBeNull();
    type('MODEL');
    expect(currentTab(doc)).toBe('Model');
    type('MVIEW');
    expect(doc.entities.size).toBeGreaterThan(0);
  });

  it('VPSCALE and ZOOM nXP set the scale; locked viewports refuse; viewport maths round-trip', () => {
    const { doc, type } = session();
    type('LINE', '0,0', '5000,3000', '');
    switchLayout(doc, 'Layout1');
    const vp = () => layoutViewports(doc, 'Layout1')[0]!;
    type('VPSCALE', '1:20');
    expect(close(vp().vport.scale, 0.05)).toBe(true);
    type('MS', 'ZOOM', '1/100xp', 'PS');
    expect(close(vp().vport.scale, 0.01)).toBe(true);
    const p = modelToPaper(vp(), { x: 1234, y: 567 });
    const q = paperToModel(vp(), p);
    expect(close(q.x, 1234) && close(q.y, 567)).toBe(true);
    type('MVIEW', 'L', 'ON', 'ALL', '');
    expect(vp().vport.locked).toBe(true);
    type('VPSCALE', '1:5');
    expect(close(vp().vport.scale, 0.01)).toBe(true);
  });

  it('moving a viewport moves the window; SCALE scales its view; CHSPACE moves objects between spaces', () => {
    const { doc, engine, type } = session();
    type('LINE', '0,0', '1000,0', '');
    switchLayout(doc, 'Layout1');
    const vp = layoutViewports(doc, 'Layout1')[0]!;
    const center = { ...vp.vport.center }, s0 = vp.vport.scale;
    type('MOVE'); engine.submitSelection([vp.handle]); type('', '0,0', '10,10');
    const moved = doc.get(vp.handle) as ViewportEntity;
    expect(moved.vport.center).toEqual(center);
    type('SCALE'); engine.submitSelection([vp.handle]); type('', '0,0', '0.5');
    expect(close((doc.get(vp.handle) as ViewportEntity).vport.scale, s0 * 0.5)).toBe(true);
    // A 10 mm paper line pushed into the model through a 1:50 viewport becomes 500 units long.
    type('VPSCALE', '1:50', 'LINE', '100,100', '110,100', '');
    const ln = all(doc).at(-1)!;
    type('CHSPACE'); engine.submitSelection([ln.handle]); type('');
    const after = doc.get(ln.handle)!;
    expect(after.space).toBe('model');
    expect(after.type === 'LINE' && close(Math.hypot(after.end.x - after.start.x, after.end.y - after.start.y), 500)).toBe(true);
  });

  it('LAYOUT copy, rename and delete carry paper objects; scales parse in metric and architectural forms', () => {
    const { doc, type } = session();
    switchLayout(doc, 'Layout1');
    const n1 = all(doc).filter((e) => e.space === 'Layout1').length;
    type('LAYOUT', 'C', 'Layout1', 'Copy1');
    expect(all(doc).filter((e) => e.space === 'Copy1').length).toBe(n1);
    type('LAYOUT', 'R', 'Copy1', 'Plans');
    expect(all(doc).filter((e) => e.space === 'Plans').length).toBe(n1);
    type('LAYOUT', 'D', 'Plans');
    expect(all(doc).some((e) => e.space === 'Plans')).toBe(false);
    expect(layoutList(doc).map((l) => l.name)).toEqual(['Layout1', 'Layout2']);
    type('PAGESETUP', 'A1', 'P');
    expect(layoutList(doc)[0]!.paper).toMatchObject({ name: 'ISO A1', w: 594, h: 841 });
    expect(parseScale(doc, '1:100')).toBeCloseTo(0.01);
    doc.setSysVar('INSUNITS', 1);
    const quarter = parseScale(doc, '1/4"=1\'-0"')!;
    expect(quarter).toBeCloseTo((0.25 / 12) * 25.4);
    expect(scaleLabel(doc, quarter)).toBe('1/4"=1\'-0"');
    expect(isViewport(layoutViewports(doc, 'Layout1')[0])).toBe(true);
  });
});
