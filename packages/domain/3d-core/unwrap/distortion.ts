// THE DISTORTION FIELD — what a non-isometric unwrap owes every measurement taken in it.
//
// ── Why a FIELD and never a number ──────────────────────────────────────────────────────────────────
//
// Distortion is not uniform, and reporting one number for a patch is the lie the whole feature exists
// to prevent. The sharpest case is a torus, whose Gaussian curvature CHANGES SIGN across the tube: its
// mean distortion can be near 1 while the map is stretching on the outside and compressing on the
// inside. A mean is a summary of two opposite errors.
//
// Even the tame case says it. On a sphere flattened equirectangularly the length scale along `u` is
// exactly `sec v` — 1 at the equator, 2 at 60° latitude. A trace length-matched in the flat view at
// one latitude and read at another is out by a factor of two, with nothing anywhere reporting a
// problem. That is this repository's most-hunted failure shape (a plausible wrong answer with no
// error), and here it is guaranteed by a theorem rather than caused by a bug.
//
// ── What the numbers mean ───────────────────────────────────────────────────────────────────────────
//
// The map `φ: (u,v) → (x,y)` has Jacobian `J`; the surface has first fundamental form `I = [[E,F],[F,G]]`.
// A tangent direction `d` in parameter space has SURFACE length `√(dᵀ I d)` and DOMAIN length
// `√(dᵀ JᵀJ d)`. Their ratio's extremes over all `d` are the square roots of the generalized
// eigenvalues of `(JᵀJ, I)`. So:
//
//   • `scaleMin` / `scaleMax` — domain-per-surface length factors along the principal directions.
//     Both exactly 1 ⇒ an isometry ⇒ a ruler in the flat view is a ruler on the part.
//   • `areaScale` = `√(λ₁λ₂)` = `|det J| / √(det I)`.
//   • `dilatation` = `scaleMax / scaleMin` ≥ 1 — the QUASICONFORMAL dilatation. A map is conformal
//     (angle-preserving) exactly when it is 1. Reported instead of an invented "angle error in
//     degrees" because the dilatation is the published invariant and needs no convention.
//
// The chart's rigid PLACEMENT is deliberately not in any of this: a rotation, a translation and a
// reflection are isometries, so they cannot change a length, an angle or an area. Distortion is a
// property of the chart's own map and of nothing else.

import type { Vec2 } from "../kernel/geom";
import type { Id } from "../ids";
import type { UnwrapChart } from "./chart";
import { chartLocal, chartLocalJacobian, sampleChart } from "./chart";
import { firstFundamentalForm } from "./surface";

/** The distortion of the map at ONE point. */
export interface DistortionSample {
  /** Surface parameters. */
  uv: Vec2;
  /** Chart-local flat coordinates, in millimetres. */
  xy: Vec2;
  /** Smallest domain-per-surface length factor at this point. */
  scaleMin: number;
  /** Largest domain-per-surface length factor at this point. */
  scaleMax: number;
  /** Domain-per-surface area factor. */
  areaScale: number;
  /** `scaleMax / scaleMin`. 1 ⇔ conformal at this point. */
  dilatation: number;
}

/**
 * How far from 1 a scale factor may sit and still be called an isometry.
 *
 * A part tolerance, not a numerical one: 1e-9 relative on a 100 mm run is 0.1 nanometres, which no
 * process reaches and no measurement resolves. It is deliberately far below anything a real
 * non-developable surface produces — the gentlest interesting case, a 1000 mm-radius sphere, already
 * distorts by 5e-7 over a 1 mm patch.
 */
export const ISOMETRY_TOLERANCE = 1e-9;

/** The distortion at one parameter point of a chart. */
export function distortionAt(chart: UnwrapChart, u: number, v: number): DistortionSample {
  const J = chartLocalJacobian(chart, u, v);
  const { E, F, G } = firstFundamentalForm(chart.surface, u, v);
  const xu = J[0][0];
  const xv = J[0][1];
  const yu = J[1][0];
  const yv = J[1][1];
  if (!(E * G - F * F > 0))
    throw new Error(
      `the first fundamental form is degenerate at (u=${u}, v=${v}); there is no metric to compare ` +
        `the flattened map against`,
    );

  // ── the scale factors, as SINGULAR VALUES rather than as generalized eigenvalues ────────────────
  //
  // The direct route — solve det(JᵀJ − λ·I) = 0 — is a quadratic whose discriminant is EXACTLY ZERO
  // wherever the map is locally conformal, and every isometry is conformal everywhere. Round-off then
  // leaves a discriminant around 1e-16, whose square root is 1e-8: the answer for a perfect cylinder
  // came out as 1 ± 6.6e-9, which is 1e7 times the isometry tolerance and would have made every
  // developable atlas refuse its own isometry claim. Cancellation at a double root is the textbook
  // way to lose half the mantissa, and the fix is the textbook one.
  //
  // So: Cholesky the metric, `I = LLᵀ`, express the map in the resulting ORTHONORMAL tangent basis as
  // `M = J·L⁻ᵀ`, and take M's singular values with the stable 2×2 closed form. At a double root the
  // two agree exactly instead of straddling it.
  const a = Math.sqrt(E);
  const b = F / a;
  const c = Math.sqrt(G - (F * F) / E);
  const m11 = xu / a;
  const m12 = (-xu * b) / (a * c) + xv / c;
  const m21 = yu / a;
  const m22 = (-yu * b) / (a * c) + yv / c;
  const e1 = (m11 + m22) / 2;
  const e2 = (m11 - m22) / 2;
  const e3 = (m12 + m21) / 2;
  const e4 = (m12 - m21) / 2;
  const sum = Math.hypot(e1, e4);
  const diff = Math.hypot(e2, e3);
  const scaleMax = sum + diff;
  const scaleMin = Math.abs(sum - diff);
  const areaScale = Math.abs(m11 * m22 - m12 * m21);
  return {
    uv: [u, v],
    xy: chartLocal(chart, u, v),
    scaleMin,
    scaleMax,
    areaScale,
    dilatation: scaleMin > 0 ? scaleMax / scaleMin : Number.POSITIVE_INFINITY,
  };
}

/** The distortion of a chart's map, sampled across its whole parameter rectangle. */
export interface DistortionField {
  chart: Id;
  /**
   * The samples themselves. A field, not a summary — a caller that wants the worst case takes it from
   * here, and a caller that wants the value AT A POINT calls {@link distortionAt} for the exact one.
   */
  samples: DistortionSample[];
  scaleMin: number;
  scaleMax: number;
  areaScaleMin: number;
  areaScaleMax: number;
  maxDilatation: number;
  /** True only when EVERY sample is within `tolerance` of unit scale. */
  isometric: boolean;
  tolerance: number;
}

/**
 * Sample a chart's distortion over its parameter rectangle.
 *
 * `resolution` is an AUTHORED sampling density, not a display tolerance. Nothing in this file, and
 * nothing downstream of it, reads a tessellation setting — see chart.ts's header for why that
 * distinction is load-bearing rather than pedantic.
 */
export function distortionField(chart: UnwrapChart, resolution = 16): DistortionField {
  const grid = sampleChart(chart, resolution, resolution);
  const samples = grid.map((g) => distortionAt(chart, g.uv[0], g.uv[1]));
  let scaleMin = Number.POSITIVE_INFINITY;
  let scaleMax = 0;
  let areaScaleMin = Number.POSITIVE_INFINITY;
  let areaScaleMax = 0;
  let maxDilatation = 1;
  for (const s of samples) {
    scaleMin = Math.min(scaleMin, s.scaleMin);
    scaleMax = Math.max(scaleMax, s.scaleMax);
    areaScaleMin = Math.min(areaScaleMin, s.areaScale);
    areaScaleMax = Math.max(areaScaleMax, s.areaScale);
    maxDilatation = Math.max(maxDilatation, s.dilatation);
  }
  const isometric =
    Math.abs(scaleMin - 1) <= ISOMETRY_TOLERANCE && Math.abs(scaleMax - 1) <= ISOMETRY_TOLERANCE;
  return {
    chart: chart.id,
    samples,
    scaleMin,
    scaleMax,
    areaScaleMin,
    areaScaleMax,
    maxDilatation,
    isometric,
    tolerance: ISOMETRY_TOLERANCE,
  };
}
