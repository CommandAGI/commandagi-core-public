/**
 * THE SIXTEEN CONSTRAINT KINDS, moved down as pure data.
 *
 * The list is asserted against the names as they stand in
 * `packages/domain/3d-core/sketch/types.ts:176-192`, which is where they came from and which
 * is not this code. The SOLVE did not come with them: `@salusoft89/planegcs` is a WASM build of
 * FreeCAD's PlaneGCS and stays a class-C implementation behind the resolver.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONSTRAINT_KINDS,
  OPERAND_SEGMENT_TYPES,
  constraintKind,
  operandAccepts,
  segmentPairAccepted,
} from "./constraints.js";

test("every kind, exactly, the first sixteen in the order app-3d-design declared them", () => {
  assert.deepEqual(
    CONSTRAINT_KINDS.map((c) => c.kind),
    [
      "coincident",
      "horizontal",
      "vertical",
      "parallel",
      "perpendicular",
      "tangent",
      "equal",
      "pointOnLine",
      "midpoint",
      "pointOnCircle",
      "symmetric",
      "distance",
      "horizontalDistance",
      "verticalDistance",
      "angle",
      "radius",
      "concentric",
      "collinear",
      "diameter",
      "pointLineDistance",
      "arcLength",
      "conicRho",
      "ordinateX",
      "ordinateY",
      "axisAngle",
      "chamferDistance",
    ],
  );
});

test("the dimensional kinds are exactly the thirteen that carry a number", () => {
  const dimensional = CONSTRAINT_KINDS.filter((c) => c.value !== null).map((c) => c.kind);
  assert.deepEqual(dimensional, ["distance", "horizontalDistance", "verticalDistance", "angle", "radius", "diameter", "pointLineDistance", "arcLength", "conicRho", "ordinateX", "ordinateY", "axisAngle", "chamferDistance"]);
  assert.equal(constraintKind("angle")!.value, "angle");
  assert.equal(constraintKind("radius")!.value, "length");
  assert.equal(constraintKind("parallel")!.value, null);
});

test("arity is declared, so a malformed constraint is caught before a WASM boundary", () => {
  assert.equal(constraintKind("radius")!.arity, 1);
  assert.equal(constraintKind("horizontal")!.arity, 1);
  assert.equal(constraintKind("symmetric")!.arity, 3);
  for (const c of CONSTRAINT_KINDS) assert.ok(c.arity >= 1 && c.summary.length > 0, c.kind);
});

test("operands are typed per position, and arity is exactly their count", () => {
  for (const c of CONSTRAINT_KINDS) assert.equal(c.arity, c.operands.length, c.kind);
  // The shapes the PlaneGCS mapping sends — a point-first order for point/curve kinds.
  assert.deepEqual(constraintKind("symmetric")!.operands, ["point", "point", "line"]);
  assert.deepEqual(constraintKind("pointOnCircle")!.operands, ["point", "circleLike"]);
  assert.deepEqual(constraintKind("radius")!.operands, ["circleLike"]);
  assert.deepEqual(constraintKind("tangent")!.operands, ["curve", "curve"]);
});

test("a spline is no operand's curve; a circle-like segment is exactly one that has a radius", () => {
  assert.equal(operandAccepts("curve", { segment: "spline" }), false);
  assert.equal(operandAccepts("curve", { segment: "ellipseArc" }), true);
  assert.deepEqual([...OPERAND_SEGMENT_TYPES.circleLike], ["circle", "arc"]);
  assert.equal(operandAccepts("point", { segment: "line" }), false);
  assert.equal(operandAccepts("line", { point: true }), false);
  assert.equal(operandAccepts("point", { point: true }), true);
});

test("an unknown kind is null, not a guess", () => {
  assert.equal(constraintKind("almostParallel"), null);
});

test("tangent and equal are defined between PAIRS, and the meaningless pairs are refused in either order", () => {
  const tangent = constraintKind("tangent")!;
  const equal = constraintKind("equal")!;
  // Two lines are not tangent; a length is not a radius. Operand classes (`curve`, `curve`) admit both.
  assert.equal(segmentPairAccepted(tangent, "line", "line"), false);
  assert.equal(segmentPairAccepted(equal, "line", "circle"), false);
  assert.equal(segmentPairAccepted(equal, "circle", "line"), false, "order does not matter");
  assert.equal(segmentPairAccepted(tangent, "arc", "line"), true);
  assert.equal(segmentPairAccepted(equal, "arc", "circle"), true);
  // Every listed pair is inside what the operand classes admit — the list only narrows.
  for (const def of [tangent, equal]) {
    for (const [a, b] of def.pairs!) {
      assert.ok(OPERAND_SEGMENT_TYPES.curve.includes(a) && OPERAND_SEGMENT_TYPES.curve.includes(b), `${def.kind} ${a}/${b}`);
    }
  }
  // A kind without a list accepts whatever its operands do.
  assert.equal(segmentPairAccepted(constraintKind("parallel")!, "line", "line"), true);
});
