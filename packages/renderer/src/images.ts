import { imageUv, type ImageEntity, type Vec2 } from '@opencad/cad-core';
import * as THREE from 'three';

/**
 * Raster images (IMAGEATTACH). Each image is drawn as a textured mesh: its
 * clip outline, cut to the picture's own edges, triangulated, with UVs from
 * the placement's inverse transform. Textures are decoded once per picture
 * and shared by every copy; materials are shared per picture and fade value.
 */

/** Cut a polygon (in picture coordinates) to the unit square — Sutherland–Hodgman. */
export const clipToUnit = (poly: Vec2[]): Vec2[] => {
  const edges: [(p: Vec2) => number][] = [[(p) => p.x], [(p) => 1 - p.x], [(p) => p.y], [(p) => 1 - p.y]];
  let out = poly;
  for (const [f] of edges) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[i]!, b = inp[(i + 1) % inp.length]!;
      const fa = f(a), fb = f(b);
      if (fa >= 0) out.push(a);
      if ((fa >= 0) !== (fb >= 0)) {
        const t = fa / (fa - fb);
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    if (out.length < 3) return [];
  }
  return out;
};

/** Triangles of an image (chunk-relative positions + UVs), or null when nothing of it is visible. */
export const imageGeometry = (e: ImageEntity, ox: number, oy: number): THREE.BufferGeometry | null => {
  const m = e.image;
  const uv = clipToUnit(e.vertices.map((v) => imageUv(m, v)));
  if (uv.length < 3) return null;
  const tris = THREE.ShapeUtils.triangulateShape(uv.map((p) => new THREE.Vector2(p.x, p.y)), []);
  if (!tris.length) return null;
  const pos = new Float32Array(uv.length * 3), uvs = new Float32Array(uv.length * 2);
  uv.forEach((p, i) => {
    pos[i * 3] = m.origin.x + m.u.x * p.x + m.v.x * p.y - ox;
    pos[i * 3 + 1] = m.origin.y + m.u.y * p.x + m.v.y * p.y - oy;
    uvs[i * 2] = p.x; uvs[i * 2 + 1] = p.y;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setIndex(tris.flat());
  return g;
};

export class ImageTextures {
  private textures = new Map<string, { data: string; tex: THREE.Texture }>();
  private materials = new Map<string, THREE.MeshBasicMaterial>();
  /** Called when a picture finishes decoding (request a frame). */
  onLoad: () => void = () => {};

  private texture(id: string, data: string): THREE.Texture {
    const hit = this.textures.get(id);
    if (hit && hit.data === data) return hit.tex;
    hit?.tex.dispose();
    const tex = new THREE.Texture();
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 4;
    if (typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => { tex.image = img; tex.needsUpdate = true; this.onLoad(); };
      img.src = data;
    }
    this.textures.set(id, { data, tex });
    return tex;
  }

  material(id: string, data: string, fade = 0): THREE.MeshBasicMaterial {
    const tex = this.texture(id, data);
    const key = `${id}:${fade}`;
    let m = this.materials.get(key);
    if (!m || m.map !== tex) {
      m?.dispose();
      m = new THREE.MeshBasicMaterial({
        map: tex, side: THREE.DoubleSide, depthWrite: false, depthTest: false,
        // Transparent pass even when opaque, so renderOrder puts it under linework and over the grid.
        transparent: true, opacity: 1 - fade / 100,
      });
      this.materials.set(key, m);
    }
    return m;
  }
}
