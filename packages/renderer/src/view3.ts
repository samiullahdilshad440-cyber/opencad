import type { StandardView, Vec2, Vec3 } from '@opencad/cad-core';

/**
 * Camera model for the drawing area — pure float64 math, no WebGL.
 *
 * World is Z-up (AutoCAD WCS). The camera basis is right (screen +x), up
 * (screen +y) and back (from the target toward the eye). The plan/Top view is
 * the identity basis, so 2D drafting is just the special case
 * `back = +Z`, and every 2D formula (zoom about the cursor, pan, pick
 * tolerance = px × scale) carries over to 3D views unchanged.
 *
 * `scale` = world units per CSS pixel at the target plane, for both parallel
 * and perspective projections, so zoom level survives a projection switch.
 */
export interface Quat { x: number; y: number; z: number; w: number }

export interface ViewSnapshot { target: Vec3; q: Quat; scale: number; perspective: boolean }

const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const add3 = (a: Vec3, b: Vec3): Vec3 => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub3 = (a: Vec3, b: Vec3): Vec3 => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const mul3 = (a: Vec3, k: number): Vec3 => v3(a.x * k, a.y * k, a.z * k);
const norm3 = (a: Vec3): Vec3 => { const l = Math.hypot(a.x, a.y, a.z) || 1; return v3(a.x / l, a.y / l, a.z / l); };

// ─── Quaternions (camera → world rotation) ─────────────────────────────────

export const quatIdentity = (): Quat => ({ x: 0, y: 0, z: 0, w: 1 });

export const quatMultiply = (a: Quat, b: Quat): Quat => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});

export const quatAxisAngle = (axis: Vec3, angle: number): Quat => {
  const n = norm3(axis), s = Math.sin(angle / 2);
  return { x: n.x * s, y: n.y * s, z: n.z * s, w: Math.cos(angle / 2) };
};

export const quatRotate = (q: Quat, v: Vec3): Vec3 => {
  // v' = v + 2w(q×v) + 2 q×(q×v)
  const u = v3(q.x, q.y, q.z);
  const t = mul3(cross(u, v), 2);
  return add3(add3(v, mul3(t, q.w)), cross(u, t));
};

const quatNormalize = (q: Quat): Quat => { const l = Math.hypot(q.x, q.y, q.z, q.w) || 1; return { x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l }; };

/** Rotation whose columns are the given orthonormal basis. */
export const quatFromBasis = (r: Vec3, u: Vec3, b: Vec3): Quat => {
  const m00 = r.x, m01 = u.x, m02 = b.x, m10 = r.y, m11 = u.y, m12 = b.y, m20 = r.z, m21 = u.z, m22 = b.z;
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = { w: 0.25 * s, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s };
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = { w: (m21 - m12) / s, x: 0.25 * s, y: (m01 + m10) / s, z: (m02 + m20) / s };
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: 0.25 * s, z: (m12 + m21) / s };
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: 0.25 * s };
  }
  return quatNormalize(q);
};

export const quatSlerp = (a: Quat, b: Quat, t: number): Quat => {
  let cos = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  let bb = b;
  if (cos < 0) { cos = -cos; bb = { x: -b.x, y: -b.y, z: -b.z, w: -b.w }; }
  if (cos > 0.9995) {
    return quatNormalize({ x: a.x + (bb.x - a.x) * t, y: a.y + (bb.y - a.y) * t, z: a.z + (bb.z - a.z) * t, w: a.w + (bb.w - a.w) * t });
  }
  const th = Math.acos(cos), s = Math.sin(th);
  const ka = Math.sin((1 - t) * th) / s, kb = Math.sin(t * th) / s;
  return { x: a.x * ka + bb.x * kb, y: a.y * ka + bb.y * kb, z: a.z * ka + bb.z * kb, w: a.w * ka + bb.w * kb };
};

/** Basis looking from `toEye` (direction target→eye), keeping `upHint` up on screen. */
export const basisLookingFrom = (toEye: Vec3, upHint: Vec3 = v3(0, 0, 1)): Quat => {
  const b = norm3(toEye);
  let hint = upHint;
  if (Math.abs(dot(norm3(hint), b)) > 0.999) hint = b.z >= 0 ? v3(0, 1, 0) : v3(0, -1, 0);
  const r = norm3(cross(hint, b));
  const u = cross(b, r);
  return quatFromBasis(r, u, b);
};

/** Eye directions for the preset views (AutoCAD conventions: front looks toward +Y). */
export const STANDARD_VIEW_DIRS: Record<StandardView, Vec3> = {
  top: v3(0, 0, 1), bottom: v3(0, 0, -1), front: v3(0, -1, 0), back: v3(0, 1, 0), left: v3(-1, 0, 0), right: v3(1, 0, 0),
  swiso: v3(-1, -1, 1), seiso: v3(1, -1, 1), neiso: v3(1, 1, 1), nwiso: v3(-1, 1, 1),
};

export const standardViewQuat = (name: StandardView): Quat =>
  name === 'top' ? quatIdentity() : name === 'bottom' ? basisLookingFrom(v3(0, 0, -1), v3(0, -1, 0)) : basisLookingFrom(STANDARD_VIEW_DIRS[name]);

export interface Ray { origin: Vec3; dir: Vec3 }

export class View3 {
  width = 800;
  height = 600;
  target: Vec3 = v3(150, 100, 0);
  q: Quat = quatIdentity();
  scale = 0.5;
  perspective = false;
  /** Vertical field of view for perspective (≈ a 50 mm lens). */
  fov = (40 * Math.PI) / 180;

  get right(): Vec3 { return quatRotate(this.q, v3(1, 0, 0)); }
  get up(): Vec3 { return quatRotate(this.q, v3(0, 1, 0)); }
  get back(): Vec3 { return quatRotate(this.q, v3(0, 0, 1)); }

  /** Looking straight down the Z axis (plan view; may be twisted for a rotated UCS). */
  get isPlan(): boolean { return !this.perspective && this.back.z > 1 - 1e-9; }

  /** Eye distance for perspective (the target plane keeps `scale` world units per px). */
  get eyeDistance(): number { return (this.height * this.scale) / 2 / Math.tan(this.fov / 2); }

  snapshot(): ViewSnapshot { return { target: { ...this.target }, q: { ...this.q }, scale: this.scale, perspective: this.perspective }; }
  restore(s: ViewSnapshot): void { this.target = { ...s.target }; this.q = { ...s.q }; this.scale = s.scale; this.perspective = s.perspective; }

  /** Camera-frame coordinates of a world point (x right, y up, z toward the eye). */
  toCamera(p: Vec3): Vec3 {
    const d = sub3(p, this.target);
    return v3(dot(d, this.right), dot(d, this.up), dot(d, this.back));
  }

  /** World → CSS pixel. `z` is depth toward the eye; `visible` false when behind a perspective eye. */
  worldToScreen(p: Vec3): { x: number; y: number; z: number; visible: boolean } {
    const c = this.toCamera(p);
    let f = 1;
    if (this.perspective) {
      const D = this.eyeDistance;
      const depth = D - c.z;
      if (depth <= D * 1e-4) return { x: NaN, y: NaN, z: c.z, visible: false };
      f = D / depth;
    }
    return { x: this.width / 2 + (c.x * f) / this.scale, y: this.height / 2 - (c.y * f) / this.scale, z: c.z, visible: true };
  }

  /** Point on the target plane (through `target`, facing the camera) under a screen pixel. */
  private targetPlanePoint(sx: number, sy: number): Vec3 {
    const u = (sx - this.width / 2) * this.scale, w = (this.height / 2 - sy) * this.scale;
    return add3(this.target, add3(mul3(this.right, u), mul3(this.up, w)));
  }

  screenRay(sx: number, sy: number): Ray {
    const p = this.targetPlanePoint(sx, sy);
    if (!this.perspective) return { origin: add3(p, mul3(this.back, 1e6 * this.scale)), dir: mul3(this.back, -1) };
    const eye = add3(this.target, mul3(this.back, this.eyeDistance));
    return { origin: eye, dir: norm3(sub3(p, eye)) };
  }

  /**
   * Screen → point on the horizontal plane z = `elevation` (the UCS XY plane).
   * When the view is edge-on to that plane, falls back to the target-plane
   * point projected onto it, so input keeps working in Front/Left views.
   */
  screenToPlane(sx: number, sy: number, elevation = 0): Vec2 {
    if (this.isPlan) {
      const p = this.targetPlanePoint(sx, sy);
      return { x: p.x, y: p.y };
    }
    const r = this.screenRay(sx, sy);
    if (Math.abs(r.dir.z) > 1e-6) {
      const t = (elevation - r.origin.z) / r.dir.z;
      if (t > 0) return { x: r.origin.x + r.dir.x * t, y: r.origin.y + r.dir.y * t };
    }
    const p = this.targetPlanePoint(sx, sy);
    return { x: p.x, y: p.y };
  }

  /** Screen direction (unit, y down) of a world direction at a world point. */
  screenDir(at: Vec3, dir: Vec3, worldLen: number): { x: number; y: number; len: number } {
    const a = this.worldToScreen(at), b = this.worldToScreen(add3(at, mul3(dir, worldLen)));
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
    return l < 1e-9 || !Number.isFinite(l) ? { x: 0, y: 0, len: 0 } : { x: dx / l, y: dy / l, len: l };
  }

  pan(dxPx: number, dyPx: number): void {
    this.target = sub3(this.target, add3(mul3(this.right, dxPx * this.scale), mul3(this.up, -dyPx * this.scale)));
  }

  /** Zoom by `factor` (>1 = in) keeping the point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.targetPlanePoint(sx, sy);
    this.scale = Math.min(1e9, Math.max(1e-9, this.scale / factor));
    const after = this.targetPlanePoint(sx, sy);
    this.target = add3(this.target, sub3(before, after));
  }

  /**
   * Constrained orbit (3DORBIT): horizontal drag spins about the world Z axis,
   * vertical drag tilts about the screen's horizontal axis. Free orbit
   * (3DFORBIT) uses the screen's own axes instead, allowing roll.
   */
  orbit(dxPx: number, dyPx: number, free: boolean, pivot: Vec3 = this.target): void {
    const k = Math.PI / 300; // 300 px ≈ 180°
    const yaw = quatAxisAngle(free ? this.up : v3(0, 0, 1), -dxPx * k);
    const pitch = quatAxisAngle(this.right, -dyPx * k);
    // Tilt about the current screen axis first, then spin about Z (order matters for reversibility).
    let rot = quatMultiply(yaw, pitch);
    let q = quatNormalize(quatMultiply(rot, this.q));
    if (!free) {
      // Keep the world Z axis pointing up the screen (no tumbling over the pole).
      const up = quatRotate(q, v3(0, 1, 0));
      if (up.z < 1e-3) { rot = yaw; q = quatNormalize(quatMultiply(yaw, this.q)); }
    }
    this.target = add3(pivot, quatRotate(rot, sub3(this.target, pivot)));
    this.q = q;
  }

  setStandardView(name: StandardView): void { this.q = standardViewQuat(name); }

  /** Plan view of a UCS whose X axis is at `ucsAngle`. */
  setPlan(ucsAngle = 0): void { this.q = quatAxisAngle(v3(0, 0, 1), ucsAngle); this.perspective = false; }

  /**
   * Fit a 3D box. `bottomReserved` px at the bottom stay clear (the floating
   * command line covers them).
   */
  fit(min: Vec3, max: Vec3, bottomReserved = 0, margin = 0.92): void {
    const corners: Vec3[] = [];
    for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) corners.push(v3(x, y, z));
    const center = v3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const r = this.right, u = this.up;
    for (const c of corners) {
      const d = sub3(c, center);
      const x = dot(d, r), y = dot(d, u);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const w = Math.max(x1 - x0, 1e-9), h = Math.max(y1 - y0, 1e-9);
    const usableH = Math.max(50, this.height - bottomReserved);
    let scale = Math.max(w / (this.width * margin), h / (usableH * margin), 1e-9);
    if (this.perspective) scale *= 1.25; // near corners loom larger
    this.scale = scale;
    this.target = add3(center, add3(mul3(r, (x0 + x1) / 2), mul3(u, (y0 + y1) / 2 - (bottomReserved / 2) * scale)));
  }

  /** World-space radius the view covers (for grid / infinite-line clipping). */
  get viewRadius(): number { return (Math.hypot(this.width, this.height) / 2) * this.scale; }
}
