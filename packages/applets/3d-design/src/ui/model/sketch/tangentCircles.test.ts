import { test } from "node:test";
import assert from "node:assert/strict";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { sketchProblems } from "@commandagi/2d-core/sketch";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { insertLine, insertPoint } from "./edit";
import { insertTangentCircle, lineEnds, threeTangentCircle, twoTangentCircle } from "./tangent-circles";
import { solveSketch } from "./solver";

/** Lines whose ends are fixed, so what is left free is the circle's own. */
function fixedLine(s: ReturnType<typeof emptySketch>, a: [number, number], b: [number, number]) {
  const pa = insertPoint(s, a[0], a[1]);
  const pb = insertPoint(s, b[0], b[1]);
  s.points[pa]!.fixed = true;
  s.points[pb]!.fixed = true;
  return insertLine(s, pa, pb);
}

test("2-tangent: in the corner of two lines, the centre on the bisector nearest the point; one freedom left", async () => {
  const gcs = await createNodePlaneGcs();
  const s = emptySketch();
  const h = fixedLine(s, [0, 0], [40, 0]);
  const v = fixedLine(s, [0, 0], [0, 40]);
  const c = twoTangentCircle(lineEnds(s, h)!, lineEnds(s, v)!, [12, 8])!;
  assert.ok(Math.abs(c.centre[0] - 10) < 1e-9 && Math.abs(c.centre[1] - 10) < 1e-9 && Math.abs(c.radius - 10) < 1e-9, JSON.stringify(c));
  const id = insertTangentCircle(s, c, [h, v]);
  assert.deepEqual(sketchProblems(s), []);
  const r = solveSketch(s, gcs);
  assert.deepEqual(r.conflicting, []);
  assert.deepEqual(r.redundant, []);
  assert.equal(r.dof, 1, "how far along the bisector");
  const centre = s.points[(s.segments[id] as { center: string }).center]!;
  assert.ok(Math.abs(centre.x - 10) < 1e-6 && Math.abs(centre.y - 10) < 1e-6, "the solved circle stays where it was drawn");
  assert.equal(twoTangentCircle(lineEnds(s, h)!, lineEnds(s, v)!, [5, 0]), null, "a point on a line is no side of it");
});

test("3-tangent: of the incircle and the excircles of a 3-4-5 triangle, the one the clicks are on; nothing left free", async () => {
  const gcs = await createNodePlaneGcs();
  const s = emptySketch();
  const a = fixedLine(s, [0, 0], [30, 0]);
  const b = fixedLine(s, [30, 0], [0, 40]);
  const c = fixedLine(s, [0, 40], [0, 0]);
  const lines = [lineEnds(s, a)!, lineEnds(s, b)!, lineEnds(s, c)!] as [[number, number], [number, number]][];
  // The incircle of a 3-4-5 triangle scaled by 10 has radius 10, centre (10, 10).
  const inner = threeTangentCircle(lines as never, [[10, 0], [18, 16], [0, 10]])!;
  assert.ok(Math.abs(inner.radius - 10) < 1e-9 && Math.abs(inner.centre[0] - 10) < 1e-9, JSON.stringify(inner));
  // Clicked on the far sides: an excircle (the one beyond the hypotenuse has radius 60).
  const outer = threeTangentCircle(lines as never, [[60, 0], [40, 30], [0, 60]])!;
  assert.ok(Math.abs(outer.radius - 60) < 1e-9, JSON.stringify(outer));
  const id = insertTangentCircle(s, inner, [a, b, c]);
  const r = solveSketch(s, gcs);
  assert.deepEqual(r.conflicting, []);
  assert.equal(r.dof, 0);
  assert.ok(Math.abs((s.segments[id] as { radius: number }).radius - 10) < 1e-6);
});
