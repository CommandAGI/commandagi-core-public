/**
 * NURBS evaluation, over the kernel's `[x, y]` tuples.
 *
 * THE MATH IS `@commandagi/2d-core/geometry/curves/nurbs` (moved 2026-09-11, S2): de Boor on
 * homogeneous coordinates, the knot vectors, validation and the exact circle. This is the tuple
 * adapter for the kernel-side callers (`ops/build.ts` hands the same numbers to OCCT's
 * `makeNurbsEdge`, `loops.ts`, `path.ts`, `edit.ts`, the viewport), so they are unchanged.
 */
import {
  circleAsNurbs as circleAsNurbs2D,
  evalNurbs as evalNurbs2D,
  sampleNurbs as sampleNurbs2D,
} from "@commandagi/2d-core/geometry/curves";
import type { Vec2 } from "../../kernel/geom";
import type { SketchNurbs } from "@commandagi/3d-core/sketch/types";
import { fromXY, toXY } from "./curve-adapter";

export {
  clampedUniformKnots,
  expandKnots,
  knotVectorFor,
  nurbsProblem,
  periodicUniformKnots,
  type KnotVector,
} from "@commandagi/2d-core/geometry/curves";

/** Evaluate a sketch NURBS at normalized arc parameter `s` in [0, 1]. */
export function evalNurbs(poles: Vec2[], nurbs: SketchNurbs, s: number): Vec2 {
  return fromXY(evalNurbs2D(poles.map(toXY), nurbs, s));
}

/** Tessellate a sketch NURBS into a polyline (`perSpan` samples per knot span). */
export function sampleNurbs(poles: Vec2[], nurbs: SketchNurbs, perSpan = 16): Vec2[] {
  return sampleNurbs2D(poles.map(toXY), nurbs, perSpan).map(fromXY);
}

/** The exact NURBS for a full circle: a rational quadratic, 9 poles. */
export function circleAsNurbs(center: Vec2, radius: number): { poles: Vec2[]; nurbs: SketchNurbs } {
  const { poles, nurbs } = circleAsNurbs2D(toXY(center), radius);
  return { poles: poles.map(fromXY), nurbs };
}
