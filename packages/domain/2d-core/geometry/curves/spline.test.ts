import { test } from "node:test";
import assert from "node:assert/strict";
import type { Vec2 } from "../../2d/geometry.js";
import { sampleSpline } from "./spline.js";

/**
 * The Catmull-Rom interpolant, checked against its DEFINITION: a Catmull-Rom segment between p1 and
 * p2 starts at p1 (t = 0) and its tangent there is (p2 - p0) / 2. So an interpolant PASSES THROUGH
 * every control point, which is the whole difference between this curve and a NURBS control polygon.
 */

const P = (x: number, y: number): Vec2 => ({ x, y });

test("the interpolant passes through every control point, at the segment boundaries", () => {
  const ctrl = [P(0, 0), P(10, 5), P(20, -3), P(30, 8)];
  const perSeg = 16;
  const pts = sampleSpline(ctrl, false, perSeg);
  assert.equal(pts.length, (ctrl.length - 1) * perSeg + 1);
  for (let i = 0; i < ctrl.length; i++) {
    const s = pts[i * perSeg]!;
    assert.ok(Math.abs(s.x - ctrl[i]!.x) < 1e-12 && Math.abs(s.y - ctrl[i]!.y) < 1e-12, `control ${i}`);
  }
});

test("collinear, evenly spaced control points give a straight, evenly parameterised line", () => {
  // With p0..p3 equally spaced on a line, the cubic reduces to p1 + t (p2 - p1): every sample is on
  // the line at its exact fraction. A coefficient error anywhere in the basis breaks this.
  const ctrl = [P(0, 0), P(1, 2), P(2, 4), P(3, 6)];
  const pts = sampleSpline(ctrl, false, 4);
  for (const [k, p] of pts.slice(4, 8).entries()) {
    const t = k / 4;
    assert.ok(Math.abs(p.x - (1 + t)) < 1e-12 && Math.abs(p.y - (2 + 2 * t)) < 1e-12, `t=${t}`);
  }
});

test("a closed interpolant ends where it began", () => {
  const ctrl = [P(0, 0), P(10, 0), P(10, 10), P(0, 10)];
  const pts = sampleSpline(ctrl, true, 8);
  assert.deepEqual(pts[pts.length - 1], pts[0]);
  assert.equal(pts.length, ctrl.length * 8 + 1);
});

test("two points are a segment and one point is itself — nothing is invented", () => {
  assert.deepEqual(sampleSpline([P(1, 2), P(3, 4)]), [P(1, 2), P(3, 4)]);
  assert.deepEqual(sampleSpline([P(1, 2)]), [P(1, 2)]);
});
