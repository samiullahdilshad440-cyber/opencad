import type { CadDocument } from '../document/CadDocument';
import type { CadEntity, Handle, ImageMeta, PolylineEntity, PolylineVertex } from '../entities/types';
import { deg2rad } from '../math/angle';
import type { Vec2 } from '../math/vec';
import { isPoint, selectObjects } from './builtins';
import { formatNumber } from './coords';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Raster images (IMAGEATTACH / IMAGECLIP / IMAGEADJUST / IMAGEFRAME / IMAGE).
 * An image is a closed LWPOLYLINE whose outline is its clip boundary and whose
 * `image` meta places the picture (origin + u/v axes). The pixels are stored
 * once per picture in the sysvar `_IMG_<id>`, so copies share them, undo
 * works, and the picture travels with the drawing when it is saved or shared.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;

export interface ImageData {
  name: string;
  /** data: URL (PNG or JPEG). */
  data: string;
  /** Pixel size. */
  w: number;
  h: number;
}

export type ImageEntity = PolylineEntity & { image: ImageMeta };
export const isImage = (e: CadEntity | undefined): e is ImageEntity => e?.type === 'LWPOLYLINE' && !!e.image;

const KEY = '_IMG_';
/** Anything with drawing variables: a CadDocument or a DocumentSnapshot. */
type HasVars = { sysvars: Record<string, unknown> };
export const imageData = (doc: HasVars, id: string): ImageData | undefined => {
  const v = doc.sysvars[KEY + id];
  return v && typeof v === 'object' ? (v as ImageData) : undefined;
};
export const imageDefs = (doc: HasVars): [string, ImageData][] =>
  Object.keys(doc.sysvars).filter((k) => k.startsWith(KEY) && doc.sysvars[k]).map((k) => [k.slice(KEY.length), doc.sysvars[k] as ImageData]);

/** IMAGEFRAME: 0 = frames hidden, 1 = shown and plotted, 2 = shown but not plotted (default). */
export const imageFrameMode = (doc: HasVars): 0 | 1 | 2 => {
  const v = doc.sysvars.IMAGEFRAME;
  return v === 0 || v === 1 ? v : 2;
};

/** World point of an image's (px, py) in 0..1 picture coordinates. */
export const imagePoint = (m: ImageMeta, px: number, py: number): Vec2 => ({
  x: m.origin.x + m.u.x * px + m.v.x * py,
  y: m.origin.y + m.u.y * px + m.v.y * py,
});
/** Inverse of imagePoint: picture coordinates (0..1 inside the picture) of a world point. */
export const imageUv = (m: ImageMeta, p: Vec2): Vec2 => {
  const det = m.u.x * m.v.y - m.u.y * m.v.x;
  const dx = p.x - m.origin.x, dy = p.y - m.origin.y;
  return { x: (dx * m.v.y - dy * m.v.x) / det, y: (m.u.x * dy - m.u.y * dx) / det };
};
const fullFrame = (m: ImageMeta): PolylineVertex[] =>
  [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => ({ ...imagePoint(m, a!, b!), bulge: 0 }));

// The picture the app has loaded for the next IMAGEATTACH (a file picker is asynchronous).
let pending: ImageData | null = null;
export const setPendingImage = (img: ImageData | null): void => { pending = img; };

const newId = (doc: CadDocument, img: ImageData): string => {
  for (const [id, d] of imageDefs(doc)) if (d.data === img.data) return id;
  let n = 1;
  while (doc.sysvars[`${KEY}${n}`]) n++;
  return String(n);
};

function* pickImages(ctx: CommandContext, message = 'Select image'): Gen<ImageEntity[]> {
  const hs = yield* selectObjects(ctx, message);
  const imgs = hs.map((h) => ctx.doc.entities.get(h)).filter(isImage);
  if (hs.length && !imgs.length) ctx.print('No images selected.');
  return imgs;
}

const IMAGEATTACH: CommandDefinition = {
  name: 'IMAGEATTACH',
  *run(ctx) {
    const img = pending;
    if (!img) {
      if (ctx.host.pickImage) ctx.host.pickImage();
      else ctx.print('Choosing an image file needs the app.');
      return;
    }
    pending = null;
    ctx.print(`Image ${img.name}: ${img.w} × ${img.h} pixels.`);
    const at = yield { type: 'point', message: 'Specify insertion point' };
    if (!isPoint(at)) return;
    const s = yield { type: 'distance', message: 'Specify scale factor (image width in drawing units)', base: at.point, defaultValue: img.w };
    const width = s.kind === 'number' && s.value > 0 ? s.value : s.kind === 'none' ? img.w : null;
    if (width == null) return;
    const r = yield { type: 'angle', message: 'Specify rotation angle', base: at.point, defaultValue: 0 };
    const angle = r.kind === 'number' ? r.value : r.kind === 'none' ? 0 : null;
    if (angle == null) return;
    const height = (width * img.h) / img.w;
    const c = Math.cos(angle), sn = Math.sin(angle);
    const id = newId(ctx.doc, img);
    const meta: ImageMeta = { id, origin: at.point, u: { x: c * width, y: sn * width }, v: { x: -sn * height, y: c * height } };
    ctx.doc.batch(() => {
      if (!imageData(ctx.doc, id)) ctx.doc.setSysVar(KEY + id, img);
      ctx.doc.addEntity({ type: 'LWPOLYLINE', vertices: fullFrame(meta), closed: true, constantWidth: 0, image: meta });
    });
    ctx.print(`Image ${img.name} attached (${formatNumber(width)} × ${formatNumber(height)}).`);
  },
};

/** Points of a clip polygon: first point, next points [Undo], Enter or Close to finish (≥ 3 points). */
function* pickPolygon(ctx: CommandContext): Gen<Vec2[] | null> {
  const first = yield { type: 'point', message: 'Specify start point' };
  if (!isPoint(first)) return null;
  const pts: Vec2[] = [first.point];
  for (;;) {
    const r: PromptResult = yield { type: 'point', message: pts.length >= 3 ? 'Specify next point or [Undo/Close]' : 'Specify next point or [Undo]', keywords: pts.length >= 3 ? ['Undo', 'Close'] : ['Undo'], base: pts.at(-1)!, allowNone: true };
    if (isPoint(r)) { pts.push(r.point); continue; }
    if (r.kind === 'keyword' && r.value === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
    if ((r.kind === 'none' || (r.kind === 'keyword' && r.value === 'Close')) && pts.length >= 3) return pts;
    if (r.kind === 'none') { ctx.print('A clip boundary needs at least 3 points.'); return null; }
    return null;
  }
}

const IMAGECLIP: CommandDefinition = {
  name: 'IMAGECLIP',
  *run(ctx) {
    const sel = yield* selectObjects(ctx, 'Select image to clip');
    const img = sel.map((h) => ctx.doc.entities.get(h)).find(isImage);
    if (!img) { if (sel.length) ctx.print('That is not an image.'); return; }
    const k = yield { type: 'keyword', message: 'Enter image clipping option', keywords: ['New boundary', 'Delete'], hiddenKeywords: ['Polygonal', 'Rectangular'], defaultValue: 'New boundary' };
    if (k.kind !== 'keyword' && k.kind !== 'none') return;
    const opt = k.kind === 'none' ? 'New boundary' : k.value;
    const set = (vertices: PolylineVertex[]) => ctx.doc.modifyEntity(img.handle, (e) => (isImage(e) ? { ...e, vertices } : e));
    if (opt === 'Delete') { set(fullFrame(img.image)); ctx.print('Clip boundary removed.'); return; }
    const t: PromptResult = opt === 'Polygonal' || opt === 'Rectangular' ? { kind: 'keyword', value: opt }
      : yield { type: 'keyword', message: 'Enter clipping type', keywords: ['Polygonal', 'Rectangular'], defaultValue: 'Rectangular' };
    let pts: Vec2[] | null = null;
    if (t.kind === 'keyword' && t.value === 'Polygonal') pts = yield* pickPolygon(ctx);
    else if (t.kind === 'keyword' || t.kind === 'none') {
      const a = yield { type: 'point', message: 'Specify first corner point' };
      if (!isPoint(a)) return;
      const b = yield { type: 'point', message: 'Specify opposite corner point', base: a.point };
      if (!isPoint(b)) return;
      pts = [a.point, { x: b.point.x, y: a.point.y }, b.point, { x: a.point.x, y: b.point.y }];
    }
    if (!pts) return;
    set(pts.map((p) => ({ ...p, bulge: 0 })));
    ctx.print('Image clipped.');
  },
};

const IMAGEADJUST: CommandDefinition = {
  name: 'IMAGEADJUST',
  *run(ctx) {
    const imgs = yield* pickImages(ctx);
    if (!imgs.length) return;
    const cur = imgs[0]!.image.fade ?? 0;
    const r = yield { type: 'integer', message: 'Enter fade value (0-100)', defaultValue: cur };
    const fade = r.kind === 'number' ? r.value : r.kind === 'none' ? cur : null;
    if (fade == null) return;
    if (fade < 0 || fade > 100) { ctx.print('Fade must be between 0 and 100.'); return; }
    ctx.doc.batch(() => {
      for (const i of imgs) ctx.doc.modifyEntity(i.handle, (e) => (isImage(e) ? { ...e, image: { ...e.image, fade } } : e));
    });
  },
};

const IMAGEFRAME: CommandDefinition = {
  name: 'IMAGEFRAME',
  *run(ctx) {
    const r = yield { type: 'integer', message: 'Enter image frame setting (0 hidden, 1 shown and plotted, 2 shown, not plotted)', defaultValue: imageFrameMode(ctx.doc) };
    if (r.kind !== 'number') return;
    if (r.value < 0 || r.value > 2) { ctx.print('Enter 0, 1 or 2.'); return; }
    ctx.doc.setSysVar('IMAGEFRAME', r.value);
  },
};

const imageRefs = (doc: CadDocument, id: string): Handle[] =>
  [...doc.entities.values()].filter((e) => isImage(e) && e.image.id === id).map((e) => e.handle);

/** IMAGE / -IMAGE: the image manager at the command line (? list, Detach, Attach). */
const IMAGE: CommandDefinition = {
  name: 'IMAGE',
  *run(ctx) {
    const defs = imageDefs(ctx.doc);
    const k = yield { type: 'keyword', message: 'Enter image option', keywords: ['?', 'Attach', 'Detach'], defaultValue: defs.length ? '?' : 'Attach' };
    if (k.kind !== 'keyword') return;
    if (k.value === 'Attach') { yield* IMAGEATTACH.run(ctx, { dash: false }); return; }
    if (!defs.length) { ctx.print('No images attached. Use IMAGEATTACH to attach one.'); return; }
    if (k.value === '?') {
      ctx.print(defs.map(([id, d]) => {
        const n = imageRefs(ctx.doc, id).length;
        return `  "${d.name}"  ${d.w} × ${d.h} px  (${n} reference${n === 1 ? '' : 's'})`;
      }).join('\n'));
      return;
    }
    const r = yield { type: 'string', message: 'Enter image name to detach', ...(defs.length === 1 && { defaultValue: defs[0]![1].name }) };
    if (r.kind !== 'string') return;
    const hit = defs.find(([, d]) => d.name.toUpperCase() === r.value.trim().toUpperCase());
    if (!hit) { ctx.print(`No image named "${r.value.trim()}".`); return; }
    const refs = imageRefs(ctx.doc, hit[0]);
    ctx.doc.batch(() => {
      for (const h of refs) ctx.doc.deleteEntity(h);
      ctx.doc.setSysVar(KEY + hit[0], undefined);
    });
    ctx.print(`"${hit[1].name}" detached (${refs.length} reference${refs.length === 1 ? '' : 's'} removed).`);
  },
};

/** Rotation of an image in degrees (for the Properties palette / LIST). */
export const imageRotation = (m: ImageMeta): number => (Math.atan2(m.u.y, m.u.x) * 180) / Math.PI;
export const rotateImageTo = (m: ImageMeta, deg: number): ImageMeta => {
  const a = deg2rad(deg) - Math.atan2(m.u.y, m.u.x);
  const c = Math.cos(a), s = Math.sin(a);
  const rot = (p: Vec2) => ({ x: c * p.x - s * p.y, y: s * p.x + c * p.y });
  return { ...m, u: rot(m.u), v: rot(m.v) };
};

export const IMAGE_COMMANDS: CommandDefinition[] = [IMAGEATTACH, IMAGECLIP, IMAGEADJUST, IMAGEFRAME, IMAGE];
