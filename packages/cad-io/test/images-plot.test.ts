import { createSession, setPendingImage } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import { plotList, writePdf, writeSvg } from '../src';

// A 1×1 JPEG is enough to check the PDF plumbing (the bytes are passed through, not decoded).
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z';

describe('plotting raster images', () => {
  it('emits the picture clipped to its boundary, with fade, in SVG and PDF', () => {
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    setPendingImage({ name: 'photo.jpg', data: JPEG, w: 1, h: 1 });
    t('IMAGEATTACH', '0,0', '100', '0');
    const h = [...doc.entities.keys()][0]!;
    t('IMAGEADJUST'); engine.submitEntity(h, { x: 0, y: 50 }); t('', '50');
    const snap = doc.toJSON();
    const plot = plotList(snap);
    const img = plot.items.find((i) => i.kind === 'image');
    expect(img).toMatchObject({ kind: 'image', opacity: 0.5, u: { x: 100, y: 0 } });
    // IMAGEFRAME 2 (default): the frame shows on screen but does not plot.
    expect(plot.items.filter((i) => i.kind === 'path')).toHaveLength(0);
    const svg = writeSvg(snap);
    expect(svg).toContain('<image href="data:image/jpeg;base64,');
    expect(svg).toContain('opacity="0.5"');
    const pdf = writePdf(snap);
    expect(pdf).toContain('/Subtype /Image');
    expect(pdf).toContain('/Filter [/ASCIIHexDecode /DCTDecode]');
    expect(pdf).toMatch(/\/GS1 gs .* cm \/Im1 Do Q/);
    expect(pdf).toContain('/ca 0.5');
    // IMAGEFRAME 1 plots the frame too.
    t('IMAGEFRAME', '1');
    expect(plotList(doc.toJSON()).items.filter((i) => i.kind === 'path')).toHaveLength(1);
  });
});

describe('plotting annotative objects', () => {
  it('each viewport shows annotative text at its own scale', async () => {
    const { layoutViewports, switchLayout } = await import('@opencad/cad-core');
    const { doc, engine } = createSession();
    const t = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
    t('-STYLE', 'Yes', '2.5', 'CANNOSCALE', '1:50', 'TEXT', '0,0', '2.5', '0', 'A', '');
    const h = [...doc.entities.keys()][0]!;
    t('OBJECTSCALE'); engine.submitEntity(h, { x: 0, y: 0 }); t('', 'Add', '1:100');
    switchLayout(doc, 'Layout1');
    t('VPSCALE', '1:100');
    expect(layoutViewports(doc, 'Layout1')[0]!.vport.scale).toBeCloseTo(0.01);
    const text = plotList(doc.toJSON(), { layout: 'Layout1' }).items.find((i) => i.kind === 'text');
    // 2.5 mm on paper whatever the viewport scale.
    expect(text && text.kind === 'text' && text.height).toBeCloseTo(2.5);
  });
});
