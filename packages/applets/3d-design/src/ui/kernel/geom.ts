/**
 * Core geometric math shared by the kernel, model, and UI layers.
 * Plain data (tuples / interfaces) — no class wrappers — so values serialize
 * cleanly into the document and cross the OCC/GCS boundaries without adapters.
 */

/** A point or vector in 3D. */
export type Vec3 = [number, number, number];
/** A point or vector in 2D (sketch space). */
export type Vec2 = [number, number];

export const V = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  dist: (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  normalize: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  negate: (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]],
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ],
  equals: (a: Vec3, b: Vec3, eps = 1e-9): boolean =>
    Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps,
};

/**
 * A coordinate frame for a sketch plane: an origin and an orthonormal basis.
 * `u` and `v` span the plane; `n = u × v` is the plane normal.
 */
export interface Frame {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  n: Vec3;
}

/** Build an orthonormal frame from origin + normal (u/v chosen deterministically). */
export function frameFromNormal(origin: Vec3, normal: Vec3): Frame {
  const n = V.normalize(normal);
  // Choose a reference axis least aligned with n to avoid degeneracy.
  const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = V.normalize(V.cross(ref, n));
  const v = V.normalize(V.cross(n, u));
  return { origin, u, v, n };
}

/** Map a 2D sketch-space point to 3D world space using a frame. */
export function pointFromPlane(frame: Frame, p: Vec2): Vec3 {
  return [
    frame.origin[0] + frame.u[0] * p[0] + frame.v[0] * p[1],
    frame.origin[1] + frame.u[1] * p[0] + frame.v[1] * p[1],
    frame.origin[2] + frame.u[2] * p[0] + frame.v[2] * p[1],
  ];
}

/** Project a 3D world point onto a frame, returning sketch-space (u,v) coords. */
export function pointToPlane(frame: Frame, p: Vec3): Vec2 {
  const d = V.sub(p, frame.origin);
  return [V.dot(d, frame.u), V.dot(d, frame.v)];
}
