import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, segmentPointIds, sketchProblems, type Sketch } from "./model.js";

/**
 * The sketch document's structural rules, each checked with a sketch that breaks exactly one of them —
 * a validator only ever shown clean input is a validator nobody knows can fail.
 */

function square(): Sketch {
  const s = emptySketch();
  const pts: [string, number, number][] = [
    ["p1", 0, 0],
    ["p2", 10, 0],
    ["p3", 10, 10],
    ["p4", 0, 10],
  ];
  for (const [id, x, y] of pts) {
    s.points[id] = { id, x, y };
    s.pointOrder.push(id);
  }
  const lines: [string, string, string][] = [
    ["l1", "p1", "p2"],
    ["l2", "p2", "p3"],
    ["l3", "p3", "p4"],
    ["l4", "p4", "p1"],
  ];
  for (const [id, a, b] of lines) {
    s.segments[id] = { id, type: "line", a, b };
    s.segmentOrder.push(id);
  }
  s.constraints.c1 = { id: "c1", kind: "horizontal", entities: ["l1"] };
  s.constraints.c2 = { id: "c2", kind: "distance", entities: ["p1", "p2"], value: 10 };
  s.constraintOrder.push("c1", "c2");
  return s;
}

test("emptySketch's key order is the serialized order a 3D document's sketch has always had", () => {
  assert.equal(
    JSON.stringify(emptySketch()),
    '{"points":{},"segments":{},"constraints":{},"pointOrder":[],"segmentOrder":[],"constraintOrder":[]}',
  );
});

test("a well-formed sketch has no problems", () => {
  assert.deepEqual(sketchProblems(square()), []);
});

test("every segment type names its points", () => {
  assert.deepEqual(segmentPointIds({ id: "e", type: "ellipseArc", center: "c", focus: "f", minorRadius: 1, start: "s", end: "t" }), ["c", "f", "s", "t"]);
  assert.deepEqual(segmentPointIds({ id: "s", type: "spline", points: ["a", "b", "c"] }), ["a", "b", "c"]);
});

test("each structural rule fires on the one sketch that breaks it", () => {
  const cases: [string, (s: Sketch) => void, RegExp][] = [
    ["dangling order id", (s) => s.pointOrder.push("ghost"), /pointOrder lists "ghost", which has no record/],
    ["record missing from order", (s) => s.segmentOrder.pop(), /segment "l4" is missing from segmentOrder/],
    ["segment names a missing point", (s) => ((s.segments.l1 as { a: string }).a = "nope"), /references missing point "nope"/],
    ["operand of the wrong type", (s) => (s.constraints.c1!.entities = ["p1"]), /operand 1 must be line, and "p1" is a point/],
    ["wrong arity", (s) => (s.constraints.c2!.entities = ["p1"]), /names 1 entities; it takes 2/],
    ["dimension without a value", (s) => delete s.constraints.c2!.value, /dimensional and has no finite value/],
    ["reference on a geometric kind", (s) => (s.constraints.c1!.reference = true), /nothing to measure/],
    ["unknown kind", (s) => (s.constraints.c1!.kind = "almostParallel" as never), /unknown kind "almostParallel"/],
    ["invalid NURBS", (s) => {
      s.segments.sp = { id: "sp", type: "spline", points: ["p1", "p2"], nurbs: { degree: 3 } };
      s.segmentOrder.push("sp");
    }, /spline "sp": a degree-3 curve needs at least 4 control points/],
  ];
  for (const [name, breakIt, expected] of cases) {
    const s = square();
    breakIt(s);
    const problems = sketchProblems(s);
    assert.ok(problems.some((p) => expected.test(p)), `${name}: got ${JSON.stringify(problems)}`);
  }
});

test("a reference dimension is well-formed — driven is a legal state, not a problem", () => {
  const s = square();
  s.constraints.c2!.reference = true;
  assert.deepEqual(sketchProblems(s), []);
});

test("a tangent between two lines is a structural problem, named before any solver sees it", () => {
  const s = square();
  s.constraints.t = { id: "t", kind: "tangent", entities: ["l1", "l2"] };
  s.constraintOrder.push("t");
  assert.deepEqual(sketchProblems(s), ['constraint "t" (tangent) is not defined between a line and a line']);
});
