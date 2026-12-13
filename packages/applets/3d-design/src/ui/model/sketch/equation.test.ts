import { test } from "node:test";
import assert from "node:assert/strict";
import { closedRegions, sketchProblems } from "@commandagi/2d-core/sketch";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { equationCurvePoints, putEquationCurve } from "./equation";

test("an ellipse by its equation is a closed spline through its points, a profile", () => {
  const s = emptySketch();
  const rec = putEquationCurve(s, { x: "30 * cos(t)", y: "15 * sin(t)", from: 0, to: 2 * Math.PI, points: 49 });
  assert.deepEqual(s.equationOrder, [rec], "the sketch keeps the equation");
  const g = s.segments[`${rec}.s0`] as { type: string; closed: boolean; points: string[]; from: string };
  assert.equal(g.from, rec);
  assert.equal(g.type, "spline");
  assert.equal(g.closed, true);
  assert.equal(g.points.length, 48);
  assert.ok(Math.abs(s.points[g.points[12]!]!.y - 15) < 1e-9, "a quarter turn is at the top");
  assert.deepEqual(sketchProblems(s), []);
  assert.equal(closedRegions(s).length, 1);
});

test("an open curve stays open; a bad expression is named with its axis", () => {
  const pts = equationCurvePoints({ x: "t", y: "t^2 / 10", from: -10, to: 10, points: 5 });
  assert.deepEqual(pts.map((p) => p[1]), [10, 2.5, 0, 2.5, 10]);
  assert.throws(() => equationCurvePoints({ x: "t", y: "sqrt(t)", from: -1, to: 1, points: 3 }), /y\(t\) = sqrt\(t\) at t = -1/);
  assert.throws(() => equationCurvePoints({ x: "t +", y: "t", from: 0, to: 1, points: 3 }), /x\(t\) = t \+/);
});

test("an equation curve changed by its id is made again: the same ids, the new shape", () => {
  const s = emptySketch();
  const rec = putEquationCurve(s, { x: "10 * cos(t)", y: "10 * sin(t)", from: 0, to: Math.PI, points: 5 });
  const ids = [...s.pointOrder];
  putEquationCurve(s, { id: rec, x: "20 * cos(t)", y: "20 * sin(t)", from: 0, to: Math.PI, points: 5 });
  assert.deepEqual(s.pointOrder, ids);
  assert.ok(Math.abs(s.points[`${rec}.p0`]!.x - 20) < 1e-9);
  putEquationCurve(s, { id: rec, x: "t", y: "0", from: 0, to: 1, points: 3 });
  assert.equal(s.pointOrder.length, 3, "fewer samples drop the points no longer made");
  assert.throws(() => putEquationCurve(s, { id: rec, x: "t +", y: "0", from: 0, to: 1, points: 3 }));
  assert.equal(s.equations![rec]!.x, "t", "a bad expression changes nothing");
});
