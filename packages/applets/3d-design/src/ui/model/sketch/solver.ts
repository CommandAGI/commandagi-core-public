/**
 * Solve and diagnose a 3D editor sketch — thin calls into graphics' `solveSketch` / `sketchFreedom`.
 *
 * The entity→constraint mapping that used to live here (`@ts-nocheck`, verbatim cad-x) is
 * `solveSketch` in `@commandagi/2d-core/sketch` now: the one place a sketch becomes solver
 * primitives, typed, with PlaneGCS injected as its `ConstraintBackend`. What is left here is the one
 * 3D fact the solve needs: PINNED points are fixed. Their (u,v) was derived from the b-rep by
 * `resolveSketchPins` before this runs, so they reach the solver as the `fixed` set and PlaneGCS never
 * learns that a model exists.
 *
 * `solveSketch` mutates `sketch` (points, radii, `solveStatus`, `dof`), exactly as before;
 * `sketchFreedom` does not.
 */
import {
  sketchFreedom as sketchFreedom2D,
  solveSketch as solveSketch2D,
  type ConstraintBackend,
  type SketchFreedom,
  type SketchSolveResult,
} from "@commandagi/2d-core/sketch";
import { pinnedPointIds } from "@commandagi/3d-core/sketch/pins";
import type { Sketch } from "@commandagi/3d-core/sketch/types";

export type { SketchFreedom, SketchSolveResult } from "@commandagi/2d-core/sketch";

/**
 * `fixed` defaults to the pinned points. The rebuild passes the mount's whole fixed set instead
 * (`prepareMountedSketch` over the pin AND projection fixers), which contains them.
 */
export function solveSketch(
  sketch: Sketch,
  gcs: ConstraintBackend,
  fixed: ReadonlySet<string> = pinnedPointIds(sketch),
): SketchSolveResult {
  return solveSketch2D(sketch, gcs, { fixed });
}

/**
 * How many degrees of freedom each of `entities` still has — "fully defined" is 0. A pinned point is
 * held exactly as the solve holds it, so a point the model places reads as defined.
 */
export function sketchFreedom(
  sketch: Sketch,
  gcs: ConstraintBackend,
  entities?: readonly string[],
): SketchFreedom {
  return sketchFreedom2D(sketch, gcs, { fixed: pinnedPointIds(sketch), ...(entities ? { entities } : {}) });
}
