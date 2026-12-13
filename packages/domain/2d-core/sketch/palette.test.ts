/**
 * The palette answers from the kind declarations. Expected operands come from `CONSTRAINT_KINDS` (what
 * each kind's operand list SAYS) and expected values from the geometry (a 3-4-5 triangle, a quarter
 * turn), never from a first run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch } from "./model.js";
import { insertArc, insertCircle, insertLine, insertPoint } from "./edit.js";
import { constraintOperandsFor, constraintProposals, measureConstraint, refreshDrivenDimensions } from "./palette.js";

function fixture() {
  const s = emptySketch();
  const o = insertPoint(s, 0, 0, "o");
  const a = insertPoint(s, 3, 0, "a");
  const b = insertPoint(s, 3, 4, "b");
  insertLine(s, o, a, "base");
  insertLine(s, a, b, "rise");
  insertLine(s, o, b, "hyp");
  const c = insertPoint(s, 10, 0, "c");
  insertCircle(s, c, 2, "circle");
  const ac = insertPoint(s, 20, 0, "ac");
  const as = insertPoint(s, 25, 0, "as");
  const ae = insertPoint(s, 20, 5, "ae");
  insertArc(s, ac, as, ae, 5, "arc");
  insertPoint(s, 1, 1, "free");
  return s;
}

test("operands come back in the kind's declared order, whatever order they were picked in", () => {
  const s = fixture();
  assert.deepEqual(constraintOperandsFor(s, "pointOnLine", ["base", "free"]), ["free", "base"]);
  assert.deepEqual(constraintOperandsFor(s, "pointOnCircle", ["arc", "free"]), ["free", "arc"]);
  assert.deepEqual(constraintOperandsFor(s, "symmetric", ["hyp", "o", "free"]), ["o", "free", "hyp"]);
  // Two lines keep the picked order — `angle` measures from the first.
  assert.deepEqual(constraintOperandsFor(s, "angle", ["rise", "base"]), ["rise", "base"]);
});

test("operand typing refuses what the declaration refuses, and the pair list refuses what PlaneGCS cannot solve", () => {
  const s = fixture();
  assert.equal(constraintOperandsFor(s, "radius", ["base"]), null, "a line has no radius");
  assert.equal(constraintOperandsFor(s, "horizontal", ["circle"]), null);
  assert.equal(constraintOperandsFor(s, "tangent", ["base", "rise"]), null, "two lines are not tangent");
  assert.equal(constraintOperandsFor(s, "equal", ["base", "circle"]), null, "a length is not a radius");
  assert.deepEqual(constraintOperandsFor(s, "tangent", ["circle", "base"]), ["circle", "base"]);
  assert.equal(constraintOperandsFor(s, "coincident", ["o"]), null, "arity is exact");
  assert.equal(constraintOperandsFor(s, "coincident", ["o", "o"]), null, "a repeated pick is one entity");
});

test("one LINE selected dimensions its endpoints for the three point-to-point dimensions", () => {
  const s = fixture();
  assert.deepEqual(constraintOperandsFor(s, "distance", ["hyp"]), ["o", "b"]);
  assert.deepEqual(constraintOperandsFor(s, "verticalDistance", ["rise"]), ["a", "b"]);
  assert.equal(constraintOperandsFor(s, "coincident", ["hyp"]), null, "not a dimension, no expansion");
});

test("measured values are the geometry's, signed where the solver's primitive is", () => {
  const s = fixture();
  assert.equal(measureConstraint(s, "distance", ["o", "b"]), 5, "3-4-5");
  assert.equal(measureConstraint(s, "horizontalDistance", ["b", "o"]), 3, "p1 - p2, not |dx|");
  assert.equal(measureConstraint(s, "verticalDistance", ["o", "b"]), -4);
  assert.ok(Math.abs(measureConstraint(s, "angle", ["base", "rise"])! - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(measureConstraint(s, "angle", ["rise", "base"])! + Math.PI / 2) < 1e-12);
  assert.equal(measureConstraint(s, "radius", ["circle"]), 2);
  assert.equal(measureConstraint(s, "radius", ["arc"]), 5, "an arc's radius is |start - centre|");
  assert.equal(measureConstraint(s, "diameter", ["circle"]), 4);
  assert.equal(measureConstraint(s, "parallel", ["base", "rise"]), null, "geometric kinds measure nothing");
});

test("proposals for a selection are exactly the kinds whose declarations admit it", () => {
  const s = fixture();
  const kinds = constraintProposals(s, ["base", "rise"]).map((p) => p.kind);
  // base and rise meet at a, and hyp leaves base's other end: base is a chamfer of the corner rise and hyp make, at b.
  assert.deepEqual(kinds, ["parallel", "perpendicular", "equal", "angle", "collinear", "chamferDistance"]);
  assert.equal(constraintProposals(s, ["base", "rise"]).find((p) => p.kind === "chamferDistance")!.value, 4);
  const two = constraintProposals(s, ["o", "b"]);
  assert.deepEqual(
    two.map((p) => [p.kind, p.value]),
    [["coincident", undefined], ["distance", 5], ["horizontalDistance", -3], ["verticalDistance", -4], ["ordinateX", -3], ["ordinateY", -4]],
  );
});

test("driven dimensions are re-measured after the geometry moves; driving ones are left alone", () => {
  const s = fixture();
  s.constraints.d = { id: "d", kind: "distance", entities: ["o", "b"], value: 5, reference: true };
  s.constraints.h = { id: "h", kind: "horizontalDistance", entities: ["o", "a"], value: 3 };
  s.constraintOrder.push("d", "h");
  s.points.b!.y = 0;
  s.points.a!.x = 7;
  assert.deepEqual(refreshDrivenDimensions(s), ["d"]);
  assert.equal(s.constraints.d!.value, 3);
  assert.equal(s.constraints.h!.value, 3, "a driving dimension is the solver's input, not a measurement");
});
