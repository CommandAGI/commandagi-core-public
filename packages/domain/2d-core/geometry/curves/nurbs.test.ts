import { test } from "node:test";
import assert from "node:assert/strict";
import type { Vec2 } from "../../2d/geometry.js";
import {
  circleAsNurbs,
  clampedUniformKnots,
  evalNurbs,
  expandKnots,
  nurbsProblem,
  periodicUniformKnots,
  sampleNurbs,
} from "./nurbs.js";

/**
 * The assertions here are against CLOSED FORMS, never against this module's own output. Moved with the
 * module from app-3d-design (S2).
 *
 * A NURBS evaluator is exactly the kind of code that passes a snapshot test while being wrong: get the
 * knot span off by one and the curve is still smooth, still starts and ends in the right place, and
 * still looks like a spline. So every case below names a value that exists independently of this
 * repository — the circle a rational quadratic is defined to be, the endpoints a clamped curve is
 * defined to interpolate, the straight line a degree-1 curve is defined to reduce to.
 */

const near = (a: number, b: number, eps = 1e-12) => Math.abs(a - b) <= eps;
const P = (x: number, y: number): Vec2 => ({ x, y });

test("a clamped uniform knot vector has the multiplicities the definition requires", () => {
  // Degree 3, 6 poles: two interior knots, ends of multiplicity degree+1, total = poles+degree+1.
  const kv = clampedUniformKnots(6, 3);
  assert.deepEqual(kv.knots, [0, 1 / 3, 2 / 3, 1]);
  assert.deepEqual(kv.mults, [4, 1, 1, 4]);
  assert.equal(
    kv.mults.reduce((a, b) => a + b, 0),
    6 + 3 + 1,
  );
  assert.equal(expandKnots(kv).length, 6 + 3 + 1);
});

test("a periodic knot vector's interior multiplicities sum to the pole count", () => {
  const kv = periodicUniformKnots(7, 3);
  const sum = kv.mults.slice(0, -1).reduce((a, b) => a + b, 0);
  assert.equal(sum, 7);
});

test("a clamped curve interpolates its first and last pole, and nothing between", () => {
  const poles = [P(0, 0), P(10, 20), P(20, 20), P(30, 0)];
  const nurbs = { degree: 3 };
  const start = evalNurbs(poles, nurbs, 0);
  const end = evalNurbs(poles, nurbs, 1);
  assert.ok(near(start.x, 0) && near(start.y, 0), `start ${JSON.stringify(start)}`);
  assert.ok(near(end.x, 30) && near(end.y, 0), `end ${JSON.stringify(end)}`);
  // The interior poles are NOT on the curve — a control polygon is not a set of interpolation points,
  // which is the single most common misreading of this format.
  const mid = evalNurbs(poles, nurbs, 0.5);
  assert.ok(mid.y < 20, `the curve stays inside its control polygon, got ${JSON.stringify(mid)}`);
});

test("a degree-1 curve IS its control polygon", () => {
  // Reducing to a known-exact case: degree 1 makes de Boor plain linear interpolation, so every
  // sample must lie on the polyline through the poles. Anything wrong with the knot-span search shows
  // up here as a point off the line.
  const poles = [P(0, 0), P(10, 10), P(20, 0)];
  for (let i = 0; i <= 20; i++) {
    const p = evalNurbs(poles, { degree: 1 }, i / 20);
    const expected = p.x <= 10 ? p.x : 20 - p.x;
    assert.ok(near(p.y, expected, 1e-9), `t=${i / 20} gave ${JSON.stringify(p)}, expected y=${expected}`);
  }
});

test("the rational quadratic circle IS a circle, to machine precision", () => {
  // THE case rational weights exist for. Every sampled point must sit exactly on the circle; a
  // non-rational curve through the same poles misses by parts in a thousand, which is well above the
  // 1e-12 asserted here.
  const r = 17.5;
  const { poles, nurbs } = circleAsNurbs(P(3, -4), r);
  for (let i = 0; i <= 64; i++) {
    const p = evalNurbs(poles, nurbs, i / 64);
    const d = Math.hypot(p.x - 3, p.y + 4);
    assert.ok(near(d, r, 1e-12), `sample ${i} sits at radius ${d}, not ${r}`);
  }
});

test("dropping the weights from the circle stops it being a circle", () => {
  // The must-fail control. Without it, the test above would also pass for an evaluator that ignored
  // weights entirely and happened to be close.
  const r = 17.5;
  const { poles, nurbs } = circleAsNurbs(P(0, 0), r);
  const unweighted = { ...nurbs, weights: undefined };
  let worst = 0;
  for (let i = 0; i <= 64; i++) {
    const p = evalNurbs(poles, unweighted, i / 64);
    worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y) - r));
  }
  assert.ok(worst > r * 1e-3, `dropping the weights changed the curve by only ${worst}`);
});

test("sampling covers the whole parameter range and starts and ends on the curve", () => {
  const poles = [P(0, 0), P(5, 10), P(15, 10), P(20, 0), P(25, -10)];
  const pts = sampleNurbs(poles, { degree: 3 });
  assert.ok(pts.length > 10);
  assert.deepEqual(pts[0], evalNurbs(poles, { degree: 3 }, 0));
  assert.deepEqual(pts[pts.length - 1]!, evalNurbs(poles, { degree: 3 }, 1));
});

test("a periodic curve closes on itself", () => {
  const poles = [P(10, 0), P(0, 10), P(-10, 0), P(0, -10)];
  const nurbs = { degree: 3, periodic: true };
  const a = evalNurbs(poles, nurbs, 0);
  const b = evalNurbs(poles, nurbs, 1);
  assert.ok(near(a.x, b.x, 1e-9) && near(a.y, b.y, 1e-9), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
});

test("an invalid definition is named, not repaired", () => {
  assert.equal(nurbsProblem({ degree: 3 }, 6), null);
  assert.match(nurbsProblem({ degree: 3 }, 3)!, /at least 4 control points/);
  assert.match(nurbsProblem({ degree: 0 }, 6)!, /positive integer/);
  assert.match(nurbsProblem({ degree: 3, weights: [1, 1] }, 6)!, /2 weights for 6/);
  assert.match(nurbsProblem({ degree: 3, weights: [1, 1, 1, 1, 1, 0] }, 6)!, /greater than zero/);
  assert.match(nurbsProblem({ degree: 2, knots: [0, 1] }, 4)!, /together/);
  assert.match(
    nurbsProblem({ degree: 2, knots: [0, 1], mults: [3, 3] }, 4)!,
    /sum to 6, need poles \+ degree \+ 1 = 7/,
  );
  assert.match(nurbsProblem({ degree: 2, knots: [1, 0], mults: [3, 4] }, 4)!, /strictly ascending/);
});
