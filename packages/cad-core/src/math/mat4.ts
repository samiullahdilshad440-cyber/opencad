import type { Affine2 } from './affine';

import type { Vec3 } from './vec';

/**
 * 4×4 affine matrix, column-major (same layout as three.js / glTF) so it can be
 * copied straight into GPU uniforms. Plain arrays keep entities JSON-serialisable.
 */
export type Mat4 = number[];

export const mat4Identity = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export const mat4Translation = (x: number, y: number, z: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

/** a ∘ b (apply b first). */
export const mat4Multiply = (a: Mat4, b: Mat4): Mat4 => {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = s;
    }
  }
  return o;
};

export const mat4ApplyPoint = (m: Mat4, x: number, y: number, z: number): Vec3 => ({
  x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
  y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
  z: m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
});

export const mat4ApplyDir = (m: Mat4, x: number, y: number, z: number): Vec3 => ({
  x: m[0]! * x + m[4]! * y + m[8]! * z,
  y: m[1]! * x + m[5]! * y + m[9]! * z,
  z: m[2]! * x + m[6]! * y + m[10]! * z,
});

/** Determinant of the upper-left 3×3 (negative ⇒ the transform mirrors). */
export const mat4Det3 = (m: Mat4): number =>
  m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
  m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
  m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);

/**
 * Embed a 2D similarity transform (MOVE/ROTATE/SCALE/MIRROR in the XY plane)
 * into 3D. Uniform scale also scales Z — AutoCAD's SCALE scales solids in 3D.
 */
export const mat4FromAffine2 = (m: Affine2, scaleZ: number): Mat4 => [
  m.a, m.b, 0, 0,
  m.c, m.d, 0, 0,
  0, 0, scaleZ, 0,
  m.e, m.f, 0, 1,
];
