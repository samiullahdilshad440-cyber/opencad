import { aciToRgb, createSession, rgbToAci, type CadEntity, type DocumentSnapshot } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import { readDxf, writeDxf, writePdf, writeSvg } from '../src';

const sample = (): DocumentSnapshot => {
  const { doc, engine } = createSession();
  doc.addLayer('Walls', { color: { kind: 'aci', index: 1 }, linetype: 'DASHED' });
  doc.addLayer('Hidden', { on: false });
  const run = (...xs: string[]) => xs.forEach((x) => engine.submitText(x));
  run('LINE', '0,0', '100,0', '');
  run('CIRCLE', '50,50', '20');
  run('ARC', '0,0', '10,10', '20,0');
  run('PLINE', '0,100', 'A', '50,100', 'L', '100,150', '');
  run('BOX', '200,0', '240,30', '25');
  doc.addEntity({ type: 'LINE', start: { x: 0, y: 200 }, end: { x: 100, y: 200 } }, { layer: 'Walls' });
  doc.addEntity({ type: 'TEXT', position: { x: 0, y: -20 }, height: 5, rotation: 0, value: 'Ø20 %%d ü', style: 'Standard' }, { layer: 'Walls' });
  doc.addEntity({ type: 'ELLIPSE', center: { x: 300, y: 0 }, majorAxis: { x: 30, y: 0 }, ratio: 0.5, startParam: 0, endParam: Math.PI * 2 }, { color: { kind: 'rgb', r: 10, g: 200, b: 30 } });
  doc.addEntity({ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }, { layer: 'Hidden' });
  return doc.toJSON();
};

const byType = (es: CadEntity[], t: CadEntity['type']) => es.filter((e) => e.type === t);

describe('DXF', () => {
  it('round-trips 2D geometry through R12', () => {
    const snap = sample();
    const { text, warnings } = writeDxf(snap);
    expect(text).toContain('AC1009');
    expect(warnings.join()).toMatch(/3D solids/);
    const back = readDxf(text);
    const line = byType(back.snapshot.entities, 'LINE')[0]!;
    expect(line.type === 'LINE' && line.end).toEqual({ x: 100, y: 0 });
    const circle = byType(back.snapshot.entities, 'CIRCLE')[0]!;
    expect(circle.type === 'CIRCLE' && circle.radius).toBe(20);
    const arc = byType(back.snapshot.entities, 'ARC')[0]!;
    const src = byType(snap.entities, 'ARC')[0]!;
    expect(arc.type === 'ARC' && src.type === 'ARC' && Math.abs(arc.startAngle - src.startAngle)).toBeLessThan(1e-9);
    const pl = byType(back.snapshot.entities, 'LWPOLYLINE');
    const srcPl = byType(snap.entities, 'LWPOLYLINE')[0]!;
    // the PLINE plus the ellipse approximation
    expect(pl.length).toBe(2);
    expect(pl[0]!.type === 'LWPOLYLINE' && srcPl.type === 'LWPOLYLINE' && pl[0]!.vertices).toEqual(srcPl.type === 'LWPOLYLINE' && srcPl.vertices);
    const text1 = byType(back.snapshot.entities, 'TEXT')[0]!;
    expect(text1.type === 'TEXT' && text1.value).toBe('Ø20 %%d ü');
    expect(text1.layer).toBe('Walls');
    const walls = back.snapshot.layers.find((l) => l.name === 'Walls')!;
    expect(walls.color).toEqual({ kind: 'aci', index: 1 });
    expect(walls.linetype).toBe('DASHED');
    expect(back.snapshot.layers.find((l) => l.name === 'Hidden')!.on).toBe(false);
    // RGB → nearest ACI (green)
    expect(pl[1]!.color).toEqual({ kind: 'aci', index: rgbToAci(10, 200, 30) });
    expect(aciToRgb(rgbToAci(10, 200, 30))[1]).toBeGreaterThan(150);
  });

  it('reads modern DXF features: LWPOLYLINE, ELLIPSE, true color, mirrored arcs, MTEXT; reports skips', () => {
    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '1', '9', '$LTSCALE', '40', '2.5', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', 'A', '90', '3', '70', '1', '10', '0', '20', '0', '10', '10', '20', '0', '42', '0.5', '10', '10', '20', '10',
      '0', 'ELLIPSE', '8', '0', '420', '16711680', '10', '5', '20', '5', '30', '0', '11', '4', '21', '0', '31', '0', '40', '0.5', '41', '0', '42', '6.283185307179586',
      '0', 'ARC', '8', '0', '10', '5', '20', '0', '30', '0', '40', '2', '50', '0', '51', '90', '210', '0', '220', '0', '230', '-1',
      '0', 'MTEXT', '8', '0', '10', '0', '20', '20', '40', '2', '1', '{\\fArial|b0;Hello}\\PWorld',
      '0', 'INSERT', '8', '0', '2', 'B', '10', '0', '20', '0',
      '0', 'HATCH', '8', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const r = readDxf(dxf);
    expect(r.snapshot.sysvars).toEqual({ INSUNITS: 1, LTSCALE: 2.5 });
    const [pl, el, arc, tx] = r.snapshot.entities;
    expect(pl!.type === 'LWPOLYLINE' && pl!.closed && pl!.vertices[1]!.bulge).toBe(0.5);
    expect(el!.color).toEqual({ kind: 'rgb', r: 255, g: 0, b: 0 });
    // Extrusion (0,0,-1) mirrors X: center (-5, 0), quarter arc now from 90° to 180°.
    expect(arc!.type === 'ARC' && [arc!.center.x, arc!.startAngle, arc!.endAngle]).toEqual([-5, Math.PI / 2, Math.PI]);
    expect(tx!.type === 'TEXT' && tx!.value).toBe('Hello World');
    expect(r.warnings.join('\n')).toMatch(/block references/);
    expect(r.warnings.join('\n')).toMatch(/HATCH/);
    expect(r.snapshot.layers.map((l) => l.name)).toContain('A');
  });

  it('rejects binary DXF and non-DXF input; enforces the object limit', () => {
    expect(() => readDxf('AutoCAD Binary DXF\r\n\x1a\0')).toThrow(/Binary/);
    expect(() => readDxf('hello\nworld')).toThrow();
    const many = ['0', 'SECTION', '2', 'ENTITIES', ...Array.from({ length: 5 }, () => ['0', 'POINT', '10', '1', '20', '2']).flat(), '0', 'ENDSEC', '0', 'EOF'].join('\n');
    expect(() => readDxf(many, { maxEntities: 3 })).toThrow(/more than 3/);
  });
});

describe('SVG and PDF', () => {
  it('SVG: 1:1 mm size, arcs, dashes, hidden layers omitted, text escaped', () => {
    const svg = writeSvg(sample());
    expect(svg).toMatch(/<svg [^>]*width="[\d.]+mm"/);
    expect(svg).toContain('A20 20 0');
    expect(svg).toContain('stroke-dasharray="12.7 6.35"');
    expect(svg).toContain('Ø20 ° ü');
    expect(svg).not.toMatch(/M0 0L1 -1/); // object on the off layer
    expect(svg.match(/<path /g)!.length).toBeGreaterThan(4);
  });

  it('PDF: valid xref offsets, ASCII-only, fits the sheet', () => {
    const pdf = writePdf(sample(), { paper: 'A4', title: 'Test (1)' });
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(/^[\x00-\x7f]*$/.test(pdf)).toBe(true);
    const xrefAt = Number(pdf.match(/startxref\n(\d+)/)![1]);
    expect(pdf.slice(xrefAt, xrefAt + 4)).toBe('xref');
    const offsets = [...pdf.slice(xrefAt).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(pdf.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    expect(pdf).toContain('/MediaBox [0 0 841.89 595.276]');
    expect(pdf).toMatch(/\(\\33020 \\260 \\374\) Tj/); // Ø20 ° ü in WinAnsi octal
    const len = Number(pdf.match(/\/Length (\d+)/)![1]);
    const start = pdf.indexOf('stream\n') + 7;
    expect(pdf.slice(start + len, start + len + 10)).toBe('\nendstream');
  });
});
