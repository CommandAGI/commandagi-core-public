/**
 * THE CONSTRAINT DECLARATIONS — pure data, and the ONE list of what a sketch constraint can be.
 *
 * The sixteen kinds moved down from `3d-core/sketch/types.ts` because a
 * `perpendicular` between two segments is a fact about 2D geometry and nothing else. Nothing about
 * them is domain-specific, so they were in the wrong package: a duct run, a seam and a toolpath all
 * want them and none of them can reach a CAD applet. Since 2026-09-11 app-3d-design RE-EXPORTS this
 * `ConstraintKind` rather than declaring its own — before that the "move" was a copy nothing imported.
 *
 * THE SOLVE NUMERICS DID NOT COME WITH THEM, and that is the line rather than an omission.
 * `@salusoft89/planegcs` is a WASM build of FreeCAD's PlaneGCS and lives beside OCCT in the 3D UI
 * kernel. The MAPPING from sketch entities to solver primitives does live here
 * (`../sketch/solve.ts`); the solver behind it is injected as a `ConstraintBackend`.
 *
 * `arity`, `operands` and `value` are what let a caller validate a constraint without a solver — the
 * check that a `radius` constraint names one circle-like segment and carries a number is not a
 * solver's job, and making it one is how an unparseable constraint reaches a WASM boundary and comes
 * back as a crash.
 *
 * ── DRIVEN DIMENSIONS ─────────────────────────────────────────────────────────────────────────────
 *
 * A dimensional kind (`value !== null`) may be marked `reference` on the constraint itself
 * (`SketchConstraint.reference`, in `../sketch/model.ts`). A reference dimension is DRIVEN: it is
 * measured from the geometry and displayed, and it is never handed to a solver. That is the CAD
 * distinction between a driving and a driven dimension, and it is what lets a user annotate a length
 * the sketch already determines without over-constraining it. A geometric kind has nothing to
 * measure, so `reference` on one is a malformed constraint (see `sketchProblems`).
 */

import type { SketchSegmentType } from "../sketch/model.js";

export type ConstraintKind =
  | "coincident"
  | "horizontal"
  | "vertical"
  | "parallel"
  | "perpendicular"
  | "tangent"
  | "equal"
  | "pointOnLine"
  | "midpoint"
  | "pointOnCircle"
  | "symmetric"
  | "distance"
  | "horizontalDistance"
  | "verticalDistance"
  | "angle"
  | "radius"
  | "concentric"
  | "collinear"
  | "diameter"
  | "pointLineDistance"
  | "arcLength"
  | "conicRho"
  | "ordinateX"
  | "ordinateY"
  | "axisAngle"
  | "chamferDistance";

/**
 * What ONE operand position of a constraint accepts.
 *
 *   point       a sketch point.
 *   line        a `line` segment.
 *   circleLike  a segment that HAS a radius: `circle` or `arc`.
 *   arc         an `arc` segment: what has a length along a circle.
 *   conic       a `spline` that is a conic: a rational quadratic of three poles (`insertConic`).
 *   curve       a segment a solver can put a tangency or an equality on: line, circle, arc, ellipse,
 *               ellipseArc. NOT a spline — PlaneGCS constrains a B-spline only at its knots, which
 *               the sketch model does not expose, so a spline operand would be a constraint the
 *               sketch says it has and does not.
 *
 * These are the classes app-3d-design's constraint palette (`constraint-defs.ts`) actually offers and
 * the solve mapping actually sends; `constraintDefsAgree.test.ts` there holds the two together.
 */
export type ConstraintOperand = "point" | "line" | "circleLike" | "curve" | "arc" | "conic";

/** The segment types each segment-operand accepts. `point` accepts a point and no segment. */
export const OPERAND_SEGMENT_TYPES: Readonly<
  Record<Exclude<ConstraintOperand, "point">, readonly SketchSegmentType[]>
> = {
  line: ["line"],
  circleLike: ["circle", "arc"],
  arc: ["arc"],
  conic: ["spline"],
  curve: ["line", "circle", "arc", "ellipse", "ellipseArc"],
};

/** Whether an entity satisfies an operand position. A segment is described by its `type`. */
export function operandAccepts(
  operand: ConstraintOperand,
  entity: { point: true } | { segment: SketchSegmentType },
): boolean {
  if (operand === "point") return "point" in entity;
  if (!("segment" in entity)) return false;
  return OPERAND_SEGMENT_TYPES[operand].includes(entity.segment);
}

export interface ConstraintKindDef {
  kind: ConstraintKind;
  /** How many entities it relates. Always `operands.length`; kept as a field for readers that count. */
  arity: number;
  /** What each position of `SketchConstraint.entities` must name, in order. */
  operands: readonly ConstraintOperand[];
  /** Whether it carries a dimension, and in what unit. `null` means it carries none. */
  value: "length" | "angle" | "ratio" | null;
  summary: string;
  /**
   * For a kind relating TWO SEGMENTS whose meaning depends on the PAIR, the unordered pairs of segment
   * types it is defined between. Absent means every pair the operands admit is fine.
   *
   * `curve, curve` admits line+line for `tangent` and line+circle for `equal`, and neither means
   * anything: two lines are not tangent, and a length is not equal to a radius. Operand CLASSES cannot
   * say that, so the pair list does. Measured against the real PlaneGCS on 2026-09-11 (every pair of
   * the five curve types, app-3d-design `sketchDiagnostics.test.ts`): the pairs listed are exactly
   * those it solves. The omitted ones threw — failing the WHOLE sketch solve — while the palette
   * offered them.
   */
  pairs?: readonly (readonly [SketchSegmentType, SketchSegmentType])[];
}

const def = (
  kind: ConstraintKind,
  operands: readonly ConstraintOperand[],
  value: ConstraintKindDef["value"],
  summary: string,
  pairs?: ConstraintKindDef["pairs"],
): ConstraintKindDef => ({ kind, arity: operands.length, operands, value, summary, ...(pairs ? { pairs } : {}) });

/**
 * Tangency: a line or a circle-like against a curve. Ellipse against circle/arc/ellipse is geometry
 * FreeCAD expresses through an angle-via-point helper, which the sketch model does not carry.
 */
const TANGENT_PAIRS = [
  ["line", "circle"],
  ["line", "arc"],
  ["line", "ellipse"],
  ["line", "ellipseArc"],
  ["circle", "circle"],
  ["circle", "arc"],
  ["arc", "arc"],
] as const;

/**
 * Equality: two lengths, or two radii. Two ELLIPSES are absent on purpose: PlaneGCS's `equal_radii_ee`
 * in the build this repo ships (`@salusoft89/planegcs` 1.1.7) faults inside the WASM ("null function or
 * function signature mismatch") and the solve comes back inconsistent. Offering it would be a button
 * that breaks the sketch.
 */
const EQUAL_PAIRS = [
  ["line", "line"],
  ["circle", "circle"],
  ["circle", "arc"],
  ["arc", "arc"],
] as const;

/**
 * All of them, the first sixteen in the order they were declared in app-3d-design so a diff between the two is readable.
 */
export const CONSTRAINT_KINDS: readonly ConstraintKindDef[] = [
  def("coincident", ["point", "point"], null, "Two points occupy the same place."),
  def("horizontal", ["line"], null, "A segment runs along +x."),
  def("vertical", ["line"], null, "A segment runs along +y."),
  def("parallel", ["line", "line"], null, "Two segments share a direction."),
  def("perpendicular", ["line", "line"], null, "Two segments meet at a right angle."),
  def("tangent", ["curve", "curve"], null, "A curve and a segment touch without crossing.", TANGENT_PAIRS),
  def("equal", ["curve", "curve"], null, "Two lengths, or two radii, are the same.", EQUAL_PAIRS),
  def("pointOnLine", ["point", "line"], null, "A point lies on a segment's infinite line."),
  def("midpoint", ["point", "line"], null, "A point lies halfway along a segment."),
  def("pointOnCircle", ["point", "circleLike"], null, "A point lies on a circle."),
  def("symmetric", ["point", "point", "line"], null, "Two points mirror across a segment."),
  def("distance", ["point", "point"], "length", "Two entities are a stated distance apart."),
  def("horizontalDistance", ["point", "point"], "length", "A stated separation along x."),
  def("verticalDistance", ["point", "point"], "length", "A stated separation along y."),
  def("angle", ["line", "line"], "angle", "Two segments meet at a stated angle."),
  def("radius", ["circleLike"], "length", "A circle or arc has a stated radius."),
  def("concentric", ["circleLike", "circleLike"], null, "Two circles or arcs share a centre."),
  def("collinear", ["line", "line"], null, "Two segments lie on one infinite line."),
  def("diameter", ["circleLike"], "length", "A circle or arc has a stated diameter."),
  def("pointLineDistance", ["point", "line"], "length", "A point is a stated distance from a segment's infinite line."),
  def("arcLength", ["arc"], "length", "An arc has a stated length along its circle."),
  def("conicRho", ["conic"], "ratio", "A conic's shape, rho in (0, 1): 0.5 a parabola, less an ellipse's arc, more a hyperbola's."),
  // An ordinate is a point's x (or y) measured from a datum point, signed: the point first, the datum second, so its
  // value is the point's coordinate less the datum's (a horizontal or vertical distance, drawn as an ordinate).
  def("ordinateX", ["point", "point"], "length", "A point's x from a datum point (an ordinate dimension)."),
  def("ordinateY", ["point", "point"], "length", "A point's y from a datum point (an ordinate dimension)."),
  def("axisAngle", ["line"], "angle", "A segment's direction, from its first point to its second, at a stated angle from the sketch's x axis."),
  // The chamfer line first, then the line it cuts back: the value is how far along that line the chamfer starts from
  // the corner the two lines beside the chamfer would meet at (the second one is the line at the chamfer's other end).
  def("chamferDistance", ["line", "line"], "length", "A chamfer starts a stated distance along a line from the corner it cuts off."),
];

const BY_KIND = new Map(CONSTRAINT_KINDS.map((c) => [c.kind, c]));

export function constraintKind(kind: string): ConstraintKindDef | null {
  return BY_KIND.get(kind as ConstraintKind) ?? null;
}

/**
 * Whether a two-segment kind is defined between these two segment types, in either order. `true` for
 * a kind with no `pairs` list — its operand classes already say everything.
 */
export function segmentPairAccepted(def: ConstraintKindDef, a: SketchSegmentType, b: SketchSegmentType): boolean {
  if (!def.pairs) return true;
  return def.pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}
