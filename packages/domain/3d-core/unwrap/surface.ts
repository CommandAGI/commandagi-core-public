// THE SURFACE A CHART IS CUT FROM, and the intrinsic geometry that decides whether it can be
// flattened at all.
//
// ── Why this file computes curvature instead of looking it up ───────────────────────────────────────
//
// Gauss's THEOREMA EGREGIUM says Gaussian curvature is INTRINSIC: it survives any bending that does not
// stretch. A plane has K = 0 everywhere, so a surface flattens onto a plane WITHOUT DISTORTION exactly
// when its own K vanishes. That is not a quality bar an algorithm can be improved past — it is a
// theorem, and a "flatten anything exactly" routine is a claim about mathematics, not about software.
//
// The tempting shortcut is a table: `cylinder → developable, sphere → not`. It is even correct for the
// analytic kinds. It is refused here for two reasons. First, the table cannot answer for a B-spline
// face that happens to BE a cylinder, or one that happens to be a sphere, and those are the faces the
// feature exists for. Second — and this is the one that decides it — a lookup is a DECLARATION
// checking itself. `docs/records/decisions/2026-09-02-an-unwrapped-sketch-plane-and-the-theorem-that-governs-it.md`
// is explicit that the isometric path must PROVE developability rather than assume it, and a proof that
// consults the same word the caller typed proves nothing.
//
// So K comes from the second fundamental form, K = (LN − M²)/(EG − F²), off derivatives every kind
// supplies for itself. A cylinder returns 0 because its geometry says 0.
//
// PURE DATA + PURE MATH — no kernel, no DOM, no OCC handle. This is the model tier; the kernel's job is
// to hand over which surface a face lies on, not to answer questions about it.

import type { Vec2, Vec3 } from "../kernel/geom";

// ── small vector helpers (this tier has no `V` — see kernel/geom.ts's own header) ────────────────────

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  normalize: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]);
    if (!(l > 0)) throw new Error("cannot normalize a zero-length vector");
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  dist: (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
};

/**
 * The right-handed orthonormal triad a parametric surface is written in.
 *
 * `xAxis`/`yAxis` span the "equatorial" plane and `axis` is the third. Every kind below is written in
 * this frame so one inversion, one derivative set and one curvature formula serve all of them.
 */
export interface SurfaceFrame {
  origin: Vec3;
  xAxis: Vec3;
  yAxis: Vec3;
  axis: Vec3;
}

/** A plane: `S(u,v) = origin + u·xAxis + v·yAxis`. Parameters are LENGTHS. K ≡ 0. */
export interface PlanarSurface extends SurfaceFrame {
  kind: "plane";
}

/**
 * A cylinder: `S(u,v) = origin + R(cos u·x + sin u·y) + v·axis`. `u` is an ANGLE, `v` a length —
 * OCC's own convention, and the reason "we already have uv, sketch in it" measures wrong: a step in
 * `u` is `R` millimetres, not one.
 */
export interface CylindricalSurface extends SurfaceFrame {
  kind: "cylinder";
  radius: number;
}

/**
 * A cone: `S(u,v) = origin + (R + v·sinα)(cos u·x + sin u·y) + v·cosα·axis`, `α` the half-angle.
 * `R` is the radius at `v = 0`. A constant-radius bevel between two planar faces is a portion of
 * exactly this or of a cylinder, which is why the motivating MID case is the EXACT one.
 */
export interface ConicalSurface extends SurfaceFrame {
  kind: "cone";
  radius: number;
  /** Half-angle in radians, strictly between 0 and π/2. Zero would be a cylinder; π/2 a plane. */
  halfAngle: number;
}

/** A sphere: `S(u,v) = origin + R(cos v·cos u·x + cos v·sin u·y + sin v·axis)`. K = 1/R². */
export interface SphericalSurface extends SurfaceFrame {
  kind: "sphere";
  radius: number;
}

/**
 * A torus: `S(u,v) = origin + (Rmaj + Rmin·cos v)(cos u·x + sin u·y) + Rmin·sin v·axis`.
 * K = cos v / (Rmin(Rmaj + Rmin·cos v)) — it CHANGES SIGN across the tube, which makes it the
 * sharpest doubly-curved control: no single scalar can describe its distortion.
 */
export interface ToroidalSurface extends SurfaceFrame {
  kind: "torus";
  majorRadius: number;
  minorRadius: number;
}

export type UnwrapSurface =
  | PlanarSurface
  | CylindricalSurface
  | ConicalSurface
  | SphericalSurface
  | ToroidalSurface;

/** The rectangle of parameter space a chart occupies. Half-open in the periodic direction. */
export interface ParamRect {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

/** The period of each parameter, or `null` where the surface does not close. */
export function surfacePeriods(s: UnwrapSurface): { u: number | null; v: number | null } {
  switch (s.kind) {
    case "plane":
      return { u: null, v: null };
    case "cylinder":
    case "cone":
    case "sphere":
      return { u: 2 * Math.PI, v: null };
    case "torus":
      return { u: 2 * Math.PI, v: 2 * Math.PI };
  }
}

// ── evaluation ──────────────────────────────────────────────────────────────────────────────────────

/** The equatorial radial and tangential unit vectors at angle `u`. */
function polarBasis(s: SurfaceFrame, u: number): { er: Vec3; et: Vec3 } {
  const c = Math.cos(u);
  const sn = Math.sin(u);
  return {
    er: v3.add(v3.scale(s.xAxis, c), v3.scale(s.yAxis, sn)),
    et: v3.add(v3.scale(s.xAxis, -sn), v3.scale(s.yAxis, c)),
  };
}

/** The point on the surface at parameter `(u,v)`. */
export function surfacePoint(s: UnwrapSurface, u: number, v: number): Vec3 {
  switch (s.kind) {
    case "plane":
      return v3.add(s.origin, v3.add(v3.scale(s.xAxis, u), v3.scale(s.yAxis, v)));
    case "cylinder": {
      const { er } = polarBasis(s, u);
      return v3.add(s.origin, v3.add(v3.scale(er, s.radius), v3.scale(s.axis, v)));
    }
    case "cone": {
      const { er } = polarBasis(s, u);
      const r = s.radius + v * Math.sin(s.halfAngle);
      return v3.add(s.origin, v3.add(v3.scale(er, r), v3.scale(s.axis, v * Math.cos(s.halfAngle))));
    }
    case "sphere": {
      const { er } = polarBasis(s, u);
      return v3.add(
        s.origin,
        v3.scale(v3.add(v3.scale(er, Math.cos(v)), v3.scale(s.axis, Math.sin(v))), s.radius),
      );
    }
    case "torus": {
      const { er } = polarBasis(s, u);
      const r = s.majorRadius + s.minorRadius * Math.cos(v);
      return v3.add(
        s.origin,
        v3.add(v3.scale(er, r), v3.scale(s.axis, s.minorRadius * Math.sin(v))),
      );
    }
  }
}

/** First and second parametric derivatives — everything the two fundamental forms need. */
export interface SurfaceDerivatives {
  su: Vec3;
  sv: Vec3;
  suu: Vec3;
  suv: Vec3;
  svv: Vec3;
}

export function surfaceDerivatives(s: UnwrapSurface, u: number, v: number): SurfaceDerivatives {
  const zero: Vec3 = [0, 0, 0];
  switch (s.kind) {
    case "plane":
      return { su: s.xAxis, sv: s.yAxis, suu: zero, suv: zero, svv: zero };
    case "cylinder": {
      const { er, et } = polarBasis(s, u);
      return {
        su: v3.scale(et, s.radius),
        sv: s.axis,
        suu: v3.scale(er, -s.radius),
        suv: zero,
        svv: zero,
      };
    }
    case "cone": {
      const { er, et } = polarBasis(s, u);
      const sa = Math.sin(s.halfAngle);
      const ca = Math.cos(s.halfAngle);
      const r = s.radius + v * sa;
      return {
        su: v3.scale(et, r),
        sv: v3.add(v3.scale(er, sa), v3.scale(s.axis, ca)),
        suu: v3.scale(er, -r),
        suv: v3.scale(et, sa),
        svv: zero,
      };
    }
    case "sphere": {
      const { er, et } = polarBasis(s, u);
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      return {
        su: v3.scale(et, s.radius * cv),
        sv: v3.scale(v3.add(v3.scale(er, -sv), v3.scale(s.axis, cv)), s.radius),
        suu: v3.scale(er, -s.radius * cv),
        suv: v3.scale(et, -s.radius * sv),
        svv: v3.scale(v3.add(v3.scale(er, cv), v3.scale(s.axis, sv)), -s.radius),
      };
    }
    case "torus": {
      const { er, et } = polarBasis(s, u);
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const r = s.majorRadius + s.minorRadius * cv;
      return {
        su: v3.scale(et, r),
        sv: v3.add(v3.scale(er, -s.minorRadius * sv), v3.scale(s.axis, s.minorRadius * cv)),
        suu: v3.scale(er, -r),
        suv: v3.scale(et, -s.minorRadius * sv),
        svv: v3.add(v3.scale(er, -s.minorRadius * cv), v3.scale(s.axis, -s.minorRadius * sv)),
      };
    }
  }
}

/** The FIRST fundamental form — the surface's own metric, in parameter coordinates. */
export interface FirstForm {
  E: number;
  F: number;
  G: number;
}

export function firstFundamentalForm(s: UnwrapSurface, u: number, v: number): FirstForm {
  const d = surfaceDerivatives(s, u, v);
  return { E: v3.dot(d.su, d.su), F: v3.dot(d.su, d.sv), G: v3.dot(d.sv, d.sv) };
}

/** The unit surface normal, `Su × Sv` normalized. Throws at a parametric singularity (a pole). */
export function surfaceNormal(s: UnwrapSurface, u: number, v: number): Vec3 {
  const d = surfaceDerivatives(s, u, v);
  const n = v3.cross(d.su, d.sv);
  const l = v3.len(n);
  if (!(l > 1e-12))
    throw new Error(
      `the surface parameterization is singular at (u=${u}, v=${v}) — Su x Sv vanishes there, so ` +
        `there is no tangent plane to take a normal of. A pole is not a point a chart may contain`,
    );
  return v3.scale(n, 1 / l);
}

/**
 * GAUSSIAN CURVATURE, computed rather than declared: `K = (LN − M²)/(EG − F²)`.
 *
 * This is the quantity Theorema Egregium is ABOUT. `isDevelopable` reads it and nothing else, so a
 * kind's admissibility to the isometric path is decided by its geometry and never by its name.
 */
export function gaussianCurvature(s: UnwrapSurface, u: number, v: number): number {
  const d = surfaceDerivatives(s, u, v);
  const n = surfaceNormal(s, u, v);
  const E = v3.dot(d.su, d.su);
  const F = v3.dot(d.su, d.sv);
  const G = v3.dot(d.sv, d.sv);
  const L = v3.dot(d.suu, n);
  const M = v3.dot(d.suv, n);
  const N = v3.dot(d.svv, n);
  const det = E * G - F * F;
  if (!(det > 1e-18))
    throw new Error(`the first fundamental form is degenerate at (u=${u}, v=${v})`);
  return (L * N - M * M) / det;
}

/** The area element `sqrt(EG − F²)` — what turns a parameter rectangle into a real area. */
export function areaElement(s: UnwrapSurface, u: number, v: number): number {
  const { E, F, G } = firstFundamentalForm(s, u, v);
  return Math.sqrt(Math.max(0, E * G - F * F));
}

/** Midpoint-rule quadrature over a parameter rectangle. */
function quadrature(
  rect: ParamRect,
  samples: number,
  f: (u: number, v: number) => number,
): number {
  const n = Math.max(2, Math.floor(samples));
  const du = (rect.uMax - rect.uMin) / n;
  const dv = (rect.vMax - rect.vMin) / n;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const u = rect.uMin + (i + 0.5) * du;
    for (let j = 0; j < n; j++) {
      const v = rect.vMin + (j + 0.5) * dv;
      total += f(u, v);
    }
  }
  return total * du * dv;
}

/** The patch's true surface area, `∫∫ sqrt(EG − F²) du dv`. */
export function patchArea(s: UnwrapSurface, rect: ParamRect, samples = 64): number {
  return Math.abs(quadrature(rect, samples, (u, v) => areaElement(s, u, v)));
}

/**
 * THE DEVELOPABILITY MEASURE: `∫∫ |K| dA` over the patch — the TOTAL ABSOLUTE CURVATURE.
 *
 * Dimensionless (K is 1/length², dA is length²), which is what lets one tolerance mean the same thing
 * on a 2 mm fillet and a 200 mm shell. And it is anchored outside this file: by Gauss–Bonnet the
 * integral over a whole sphere is 4π and over a spherical cap of half-angle θ is 2π(1 − cos θ),
 * regardless of radius. The tests assert exactly those, so the measure is checked against a published
 * theorem rather than against its own output.
 */
export function totalAbsoluteCurvature(
  s: UnwrapSurface,
  rect: ParamRect,
  samples = 64,
): number {
  return Math.abs(
    quadrature(rect, samples, (u, v) => Math.abs(gaussianCurvature(s, u, v)) * areaElement(s, u, v)),
  );
}

/** How far a patch is from flattenable, and by how much. */
export interface DevelopabilityVerdict {
  developable: boolean;
  /** `∫∫ |K| dA`, in steradians. Exactly 0 for a plane, cylinder or cone. */
  totalAbsoluteCurvature: number;
  tolerance: number;
  /** The largest |K| found, in 1/mm² — reported so a refusal can say WHERE the problem is. */
  maxAbsCurvature: number;
  /** The patch's true surface area, in mm². Reported because a steradian is uninterpretable without it. */
  area: number;
  /** Present only on a refusal: what failed, in the terms a reader goes and fixes. */
  because?: string;
}

/**
 * The default developability tolerance, in steradians of total absolute curvature.
 *
 * It is not "small enough that nothing fails" — it is small enough that a REAL doubly-curved patch
 * cannot pass. A 100 mm-radius sphere sampled over a 1 mm × 1 mm patch integrates |K| dA to
 * 1 mm² / (100 mm)² = 1e-4 steradians, FIVE orders of magnitude above this; a plane, cylinder or cone
 * integrates to exactly 0 because their K is identically zero, not merely small. (This said "three
 * orders" until a verifier did the subtraction — the sentence is the stated reasoning for the one
 * threshold the whole developability guard turns on, so the arithmetic in it is load-bearing.)
 */
export const DEVELOPABLE_TOLERANCE = 1e-9;

/**
 * PROVE the patch can be flattened without distortion, or say why not.
 *
 * This is the precondition of the isometric path. `docs/records/decisions/…-an-unwrapped-sketch-plane-…` calls
 * it out by name: *"the isometric path is the closed form; it must prove developability (K ≈ 0 within a
 * stated tolerance), not assume it."*
 */
export function isDevelopable(
  s: UnwrapSurface,
  rect: ParamRect,
  tolerance = DEVELOPABLE_TOLERANCE,
  samples = 64,
): DevelopabilityVerdict {
  let maxAbs = 0;
  const n = Math.max(2, Math.floor(samples));
  for (let i = 0; i <= n; i++) {
    const u = rect.uMin + ((rect.uMax - rect.uMin) * i) / n;
    for (let j = 0; j <= n; j++) {
      const v = rect.vMin + ((rect.vMax - rect.vMin) * j) / n;
      maxAbs = Math.max(maxAbs, Math.abs(gaussianCurvature(s, u, v)));
    }
  }
  const total = totalAbsoluteCurvature(s, rect, samples);
  const area = patchArea(s, rect, samples);
  const developable = total <= tolerance;
  return {
    developable,
    totalAbsoluteCurvature: total,
    tolerance,
    maxAbsCurvature: maxAbs,
    area,
    ...(developable
      ? {}
      : {
          because:
            `this patch integrates |K| dA = ${total.toExponential(3)} steradians over ` +
            `${area.toFixed(3)} mm² (max |K| = ${maxAbs.toExponential(3)} /mm²) against a tolerance ` +
            `of ${tolerance.toExponential(3)}. ` +
            `By Gauss's Theorema Egregium a surface with non-zero Gaussian curvature CANNOT be ` +
            `flattened without distortion — no algorithm fixes this, so an isometric unwrap of it ` +
            `would be a claim about mathematics rather than about geometry`,
        }),
  };
}

// ── inversion: 3D point → surface parameters ────────────────────────────────────────────────────────

/**
 * The parameters of the surface point CLOSEST to `p`.
 *
 * Analytic per kind — there is no iteration here and no seed to get wrong. The caller decides whether
 * the answer is close enough to be a point ON the surface; this only answers where it projects.
 */
export function invertSurface(s: UnwrapSurface, p: Vec3): Vec2 {
  const d = v3.sub(p, s.origin);
  switch (s.kind) {
    case "plane":
      return [v3.dot(d, s.xAxis), v3.dot(d, s.yAxis)];
    case "cylinder": {
      const v = v3.dot(d, s.axis);
      return [Math.atan2(v3.dot(d, s.yAxis), v3.dot(d, s.xAxis)), v];
    }
    case "cone": {
      const t = v3.dot(d, s.axis);
      const x = v3.dot(d, s.xAxis);
      const y = v3.dot(d, s.yAxis);
      const r = Math.hypot(x, y);
      // [sinα, cosα] is a unit vector, so the least-squares v against BOTH the radial and the axial
      // statement is one projection — not a choice between two disagreeing answers.
      const v = (r - s.radius) * Math.sin(s.halfAngle) + t * Math.cos(s.halfAngle);
      return [Math.atan2(y, x), v];
    }
    case "sphere": {
      const t = Math.max(-1, Math.min(1, v3.dot(d, s.axis) / s.radius));
      return [Math.atan2(v3.dot(d, s.yAxis), v3.dot(d, s.xAxis)), Math.asin(t)];
    }
    case "torus": {
      const t = v3.dot(d, s.axis);
      const x = v3.dot(d, s.xAxis);
      const y = v3.dot(d, s.yAxis);
      const rho = Math.hypot(x, y) - s.majorRadius;
      return [Math.atan2(y, x), Math.atan2(t, rho)];
    }
  }
}

/** Orthonormalize a triad, so a surface written by hand still has an exact frame. */
export function orthonormalFrame(origin: Vec3, axis: Vec3, xHint: Vec3): SurfaceFrame {
  const a = v3.normalize(axis);
  let x = v3.sub(xHint, v3.scale(a, v3.dot(xHint, a)));
  if (v3.len(x) < 1e-9) {
    const alt: Vec3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    x = v3.sub(alt, v3.scale(a, v3.dot(alt, a)));
  }
  const xAxis = v3.normalize(x);
  return { origin, xAxis, yAxis: v3.cross(a, xAxis), axis: a };
}
