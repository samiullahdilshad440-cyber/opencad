/** Angle helpers. Internally all angles are radians, CCW from +X (AutoCAD ANGBASE=0, ANGDIR=0). */
export const TAU = Math.PI * 2;
export const deg2rad = (d: number): number => (d * Math.PI) / 180;
export const rad2deg = (r: number): number => (r * 180) / Math.PI;

/** Normalize to [0, 2π). */
export const normAngle = (a: number): number => {
  const r = a % TAU;
  return r < 0 ? r + TAU : r;
};

/** CCW sweep from start to end in (0, 2π]. Equal angles = full circle. */
export const ccwSweep = (start: number, end: number): number => {
  const s = normAngle(end - start);
  return s === 0 ? TAU : s;
};

/** True if angle `a` lies on the CCW arc from `start` to `end` (inclusive, with tolerance). */
export const angleOnArc = (a: number, start: number, end: number, eps = 1e-9): boolean => {
  const sweep = ccwSweep(start, end);
  const rel = normAngle(a - start);
  return rel <= sweep + eps || rel >= TAU - eps;
};
