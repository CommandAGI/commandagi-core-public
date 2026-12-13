import type {
  Sketch as Sketch2D,
  SketchPoint as SketchPoint2D,
} from "@commandagi/2d-core/sketch";
import { emptySketch as emptySketch2D } from "@commandagi/2d-core/sketch";
import type { Id } from "../ids";
import type { TopoRef } from "../types";

/**
 * A parametric 2D sketch, as the 3D editor holds it.
 *
 * THE DOCUMENT IS `@commandagi/2d-core/sketch` (decided 2026-09-11 —
 * docs/records/decisions/2026-09-11-a-sketch-is-a-graphics-document-and-only-the-solver-numerics-are-a-port.md).
 * Points, the six segment kinds, constraints, the order arrays, `solveStatus` and `dof` are defined
 * there, field for field as they were defined here, so a 3D document's sketch is written field for field as before.
 * What stays here are the two 3D FACTS a sketch on a model can carry, as EXTENSIONS of that document:
 *
 *   - `pin` on a point: its (u,v) is derived from a b-rep entity every rebuild.
 *   - `projections` on the sketch: model edges flattened into the plane.
 *
 * Both are resolved BEFORE the solve, so the solver (graphics' `solveSketch`, with PlaneGCS injected as
 * its `ConstraintBackend`) never learns that a model exists — a pinned point reaches it through the
 * `fixed` set (`../../ui/model/sketch/solver.ts`).
 */

export type {
  ConstraintKind,
  DerivedFrom,
  SketchConstraint,
  SketchNurbs,
  SketchSegment,
  SketchSolveStatus,
} from "@commandagi/2d-core/sketch";

export interface SketchPoint extends SketchPoint2D {
  /**
   * PINNED TO THE MODEL. When present, this point's (u,v) is not an authored value at all — it is
   * DERIVED, every rebuild, by projecting a b-rep entity onto this sketch's plane (see
   * `resolveSketchPins`). `x`/`y` still hold the last resolved coordinates so the sketch is drawable
   * before a rebuild lands, but they are an echo, not the source.
   *
   * The solver treats a pinned point as fixed. That is the whole mechanism: the pin is resolved
   * BEFORE the solve, so PlaneGCS stays a pure 2D solver that never reaches into geometry, and the
   * rest of the sketch solves around a point the model placed.
   */
  pin?: SketchPin;
}

/**
 * WHICH b-rep thing a pin follows. Bodies are named by the FEATURE that produced them (lineage is
 * what survives a parametric edit — a signature match would drift the moment the body moves, which
 * is exactly when a pin has to keep holding). Sub-shapes reuse the document's signature-matched
 * {@link TopoRef}, the same handle every other feature uses to say "that face".
 */
export type SketchPinTarget =
  | { kind: "body"; feature: Id }
  | { kind: "face"; ref: TopoRef }
  | { kind: "edge"; ref: TopoRef }
  | { kind: "vertex"; ref: TopoRef }
  /**
   * A PAD produced by a terminal producer — a component's footprint, a via, a plated hole.
   *
   * A pad is not a b-rep sub-shape: it is DECLARED by its producer, so it has no `TopoRef` to
   * signature-match and its position is known without the kernel (`model/terminals.ts`). It gets its
   * own kind rather than borrowing `body` because a component has MANY pads and a body's projected
   * centre is not any of them — pinning a trace endpoint to "the part" would put it in the middle of
   * the footprint.
   *
   * `producer` is carried alongside the derived id so the dependency edge is readable without
   * re-parsing the id, which is what {@link import("./pins").sketchPinDependencies} does.
   */
  | { kind: "pad"; pad: string; producer: Id };

/**
 * WHICH POINT of the target, once it is flattened onto the sketch plane.
 *
 * `vertex` is the target itself (only meaningful for a vertex target). The rest read off the
 * target's PROJECTED extent — its axis-aligned bounding box in sketch (u,v) — which is what "that
 * object's bottom-left corner, as it would be when projected on the sketch plane" means: min-u,
 * min-v of the flattened silhouette, not a corner that exists in 3D.
 *
 * `centroid` is the average of the projected samples; `center` is the middle of the projected box.
 * They differ for anything that isn't symmetric, and both are asked for often enough to be worth
 * separating.
 */
export type SketchPinAnchor =
  | "vertex"
  | "centroid"
  | "center"
  | "minU"
  | "maxU"
  | "minV"
  | "maxV"
  | "minU_minV"
  | "maxU_minV"
  | "minU_maxV"
  | "maxU_maxV";

export interface SketchPin {
  target: SketchPinTarget;
  anchor: SketchPinAnchor;
  /** Sketch-space offset applied AFTER projection, in mm. Lets a pin sit a known gap off a corner. */
  offset?: [number, number];
  /** Human label for the panel/tooltip, captured when the pin was made ("Extrude1", "Top face"). */
  label?: string;
}

/**
 * A LIVE PROJECTION of one model edge onto this sketch's plane — "use that hole's circle here".
 *
 * The record is the only authored thing; the 2D entities it produces are regenerated from it on every
 * rebuild and are not part of what the user edits. That is what makes a projected circle follow its
 * hole instead of being a copy frozen where the hole used to be — see
 * docs/records/decisions/2026-08-18-projected-geometry-must-be-driven-or-not-frozen.md.
 *
 * Distinct from a {@link SketchPin}, which drives ONE point. A projection drives whole entities, and
 * the entities it drives are constrainable and count towards closed profiles like any others. Those
 * entities carry the projection's id in their `from` field.
 */
export interface SketchProjection {
  id: Id;
  /**
   * The model edge this follows, signature-matched across rebuilds like every other reference. On a {@link section}, the
   * one FACE it cuts (the curves where that face crosses the sketch's plane), or absent: the whole body.
   */
  ref?: TopoRef;
  /** The feature that built the body — the timeline dependency, exactly as for a pin. */
  feature?: Id;
  /**
   * AN INTERSECTION, not a projection: the curves where the body `feature` built (or the face of it `ref` names) crosses
   * the sketch's plane, cut again on every rebuild. It needs `feature`.
   */
  section?: boolean;
  /** Generate as construction (reference) geometry rather than profile geometry. */
  construction?: boolean;
  /** Human label captured at creation, for the panel ("Extrude1 edge"). */
  label?: string;
}

/**
 * AN EQUATION CURVE: x(t) and y(t), arithmetic of `t` in the document's expression grammar (`../expressions.ts`: + - *
 * / ^, sin, cos, sqrt, pi …), drawn as the spline through `points` even steps of t from `from` to `to`. The record is
 * what the file holds; the spline and its points are made from it on every rebuild (their `from` names it), so editing
 * the equation redraws the curve. A curve whose last point meets its first is closed.
 */
export interface SketchEquation {
  id: Id;
  /** The horizontal coordinate as arithmetic of `t`, in millimetres. */
  x: string;
  /** The vertical coordinate as arithmetic of `t`, in millimetres. */
  y: string;
  /** The first value of t. */
  from: number;
  /** The last value of t. */
  to: number;
  /**
   * How many points the curve passes through, its ends included.
   * @integer
   * @minimum 3
   * @maximum 500
   */
  points: number;
  /** Drawn as construction (reference) geometry. */
  construction?: boolean;
}

/**
 * A TEXT: the outlines of `text` in the typeface `font`, placed by two of the sketch's own points: `anchor`, the start
 * of its baseline, and `along`, a letter height further along the baseline. The text's place, angle and size are then
 * those points' (a dimension between them is the size; one on the line between them, the angle). `contours` are the
 * outlines at a letter height of 1, baseline from the origin along +x, kept so the outlines are made again from the two
 * points on every rebuild with no font at hand; the outline lines and points are made from them (their `from` names
 * it). Changing the words or the typeface writes new contours.
 */
export interface SketchText {
  id: Id;
  /** The words. */
  text: string;
  /**
   * The typeface: a bundled face's id (`liberation-sans`, `noto-serif`, `noto-sans-mono`), or a font file in the design's
   * folder by its path from there (`.ttf`, `.otf` or `.woff`). The outlines are kept in `contours`: the face is read only
   * to make or change the text.
   */
  font: string;
  /** The point the baseline starts at. */
  anchor: Id;
  /** The point one letter height along the baseline from `anchor`. */
  along: Id;
  /** Each closed outline as flat `[x0, y0, x1, y1, …]` at a letter height of 1. */
  contours: number[][];
}

export interface Sketch extends Sketch2D {
  points: Record<Id, SketchPoint>;
  /** Live projections of model edges. Absent on a sketch that has none. */
  projections?: Record<Id, SketchProjection>;
  projectionOrder?: Id[];
  /** Equation curves. Absent on a sketch that has none. */
  equations?: Record<Id, SketchEquation>;
  equationOrder?: Id[];
  /** Texts. Absent on a sketch that has none. */
  texts?: Record<Id, SketchText>;
  textOrder?: Id[];
}

/** An empty sketch — graphics' own, which is already a valid 3D sketch (every extension is optional). */
export const emptySketch: () => Sketch = emptySketch2D;
