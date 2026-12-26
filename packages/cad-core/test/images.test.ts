import { describe, expect, it } from 'vitest';
import { imageData, imageDefs, imageUv, isImage, setPendingImage, transformEntity, type CadEntity } from '../src';
import { session } from './helpers';

const PIX = { name: 'site.png', data: 'data:image/png;base64,AAAA', w: 200, h: 100 };
const images = (doc: { entities: Map<string, CadEntity> }) => [...doc.entities.values()].filter(isImage);

describe('raster images', () => {
  it('IMAGEATTACH places a picture at scale and rotation, sharing pixels between copies', () => {
    const { doc, type } = session();
    setPendingImage(PIX);
    type('IMAGEATTACH', '10,10', '50', '90');
    const [img] = images(doc);
    expect(img).toBeTruthy();
    expect(imageData(doc, img!.image.id)).toMatchObject({ name: 'site.png', w: 200 });
    // 50 wide (along +Y after 90°), 25 tall (along -X).
    expect(img!.image.u.y).toBeCloseTo(50);
    expect(img!.image.v.x).toBeCloseTo(-25);
    expect(img!.vertices).toHaveLength(4);
    const uv = imageUv(img!.image, { x: 10 - 12.5, y: 10 + 25 });
    expect(uv.x).toBeCloseTo(0.5); expect(uv.y).toBeCloseTo(0.5);
    // A moved copy keeps the same picture.
    type('COPY', 'ALL', '', '0,0', '100,0');
    const all = images(doc);
    expect(all).toHaveLength(2);
    expect(all[1]!.image.id).toBe(all[0]!.image.id);
    expect(all[1]!.image.origin.x).toBeCloseTo(110);
    expect(imageDefs(doc)).toHaveLength(1);
    // Scaling a placement scales its axes.
    const t = transformEntity(all[0]!, { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
    expect(t.image!.u.y).toBeCloseTo(100);
  });

  it('IMAGECLIP rectangular / delete, IMAGEADJUST fade, IMAGE detach with undo', () => {
    const { doc, engine, type } = session();
    setPendingImage(PIX);
    type('IMAGEATTACH', '0,0', '200', '0');
    const h = images(doc)[0]!.handle;
    type('IMAGECLIP'); engine.submitEntity(h, { x: 0, y: 50 }); type('', 'Rectangular', '20,20', '80,60');
    expect(images(doc)[0]!.vertices.map((v) => [v.x, v.y])).toEqual([[20, 20], [80, 20], [80, 60], [20, 60]]);
    type('IMAGECLIP'); engine.submitEntity(h, { x: 20, y: 40 }); type('', 'Delete');
    expect(images(doc)[0]!.vertices[2]).toMatchObject({ x: 200, y: 100 });
    type('IMAGEADJUST'); engine.submitEntity(h, { x: 0, y: 50 }); type('', '40');
    expect(images(doc)[0]!.image.fade).toBe(40);
    type('IMAGE', 'Detach', '');
    expect(images(doc)).toHaveLength(0);
    expect(imageDefs(doc)).toHaveLength(0);
    doc.undo.undo();
    expect(images(doc)).toHaveLength(1);
    expect(imageDefs(doc)).toHaveLength(1);
  });

  it('IMAGEATTACH without a picked file asks the host', () => {
    const { engine, type } = session();
    let asked = false;
    engine.host.pickImage = () => { asked = true; };
    type('IMAGEATTACH');
    expect(asked).toBe(true);
  });
});
