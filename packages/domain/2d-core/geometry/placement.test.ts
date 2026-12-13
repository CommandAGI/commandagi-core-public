/**
 * Placement math. Expected values come from the geometry itself — a reflection applied twice is the
 * identity, a reflected point is equidistant from the axis, a bolt circle's copies sit on the circle —
 * and from `fromTRS`, the inverse `toTRS` claims to be.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPoint, fromTRS, multiply, type Mat2D } from "../2d/geometry.js";
import { circularArray, linearArray, mirrorAcross, mirrorMatrix, toTRS } from "./placement.js";

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const sameMat = (a: Mat2D, b: Mat2D) => a.every((v, i) => near(v, b[i]!));

test("toTRS inverts fromTRS, reflections included, and says null for a shear", () => {
  for (const t of [
    { x: 3, y: -4, rotation: 0.7, scaleX: 2, scaleY: 0.5 },
    { x: 0, y: 0, rotation: -2.1, scaleX: 1, scaleY: -1 },
    { x: 10, y: 5, rotation: 0, scaleX: 3, scaleY: 3 },
  ]) {
    const back = toTRS(fromTRS(t))!;
    assert.ok(back, "representable");
    assert.ok(sameMat(fromTRS(back), fromTRS(t)), JSON.stringify(t));
  }
  assert.deepEqual(toTRS([-1, 0, 0, 1, 200, 0]), { x: 200, y: 0, rotation: 0, scaleX: -1, scaleY: 1 }, "a flip reads as a flip");
  const sheared = multiply(fromTRS({ scaleX: 2, scaleY: 1 }), fromTRS({ rotation: 0.5 }));
  assert.equal(toTRS(sheared), null, "a non-uniform scale after a rotation is a shear");
});

test("a mirror is a reflection: twice is the identity, and a point lands equidistant across the axis", () => {
  const m = mirrorMatrix({ x: 1, y: 2 }, { x: 1, y: 1 });
  assert.ok(sameMat(multiply(m, m), [1, 0, 0, 1, 0, 0]));
  const p = { x: 5, y: 0 };
  const q = applyPoint(m, p);
  const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  assert.ok(near(mid.y - mid.x, 1), "the midpoint is on the axis y = x + 1");
  assert.ok(near((q.x - p.x) + (q.y - p.y), 0), "and the displacement is perpendicular to it");
  assert.deepEqual(mirrorAcross("x", 100), [-1, 0, 0, 1, 200, 0]);
  assert.ok(sameMat(mirrorAcross("y", 7), [1, 0, 0, -1, 0, 14]));
  assert.throws(() => mirrorMatrix({ x: 0, y: 0 }, { x: 0, y: 0 }), /non-zero direction/);
});

test("arrays: a grid row by row, a full circle spaced by count, a partial sweep landing on its end", () => {
  const grid = linearArray({ countX: 3, countY: 2, dx: 10, dy: 5 });
  assert.deepEqual(grid.map((m) => [m[4], m[5]]), [[0, 0], [10, 0], [20, 0], [0, 5], [10, 5], [20, 5]]);
  const bolt = circularArray({ count: 4, center: { x: 10, y: 10 } });
  const on = bolt.map((m) => applyPoint(m, { x: 15, y: 10 }));
  const expect = [[15, 10], [10, 15], [5, 10], [10, 5]];
  on.forEach((p, i) => assert.ok(near(p.x, expect[i]![0]!) && near(p.y, expect[i]![1]!), `copy ${i}: ${p.x},${p.y}`));
  const fan = circularArray({ count: 3, center: { x: 0, y: 0 }, sweep: Math.PI / 2 });
  const last = applyPoint(fan[2]!, { x: 1, y: 0 });
  assert.ok(near(last.x, 0) && near(last.y, 1), "a quarter sweep's third copy lands on the quarter");
  assert.throws(() => linearArray({ countX: 0, dx: 1, dy: 1 }), /at least 1/);
});
