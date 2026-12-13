import { test } from "node:test";
import assert from "node:assert/strict";
import type { Vec2 } from "../../2d/geometry.js";
import {
  closestOnEllipse,
  ellipseFrame,
  ellipseParam,
  ellipsePoint,
  focusFor,
  sampleEllipse,
  sampleEllipseArc,
} from "./ellipse.js";

/**
 * Ellipse geometry, checked against the conic's own definition rather than against this module. Moved
 * with the module from app-3d-design (S2).
 *
 * The centre/focus/minor-radius form is the one place a sign or a swap can hide: it derives the major
 * radius rather than storing it, so getting c and b the wrong way round still produces an ellipse —
 * just not the one that was asked for. Every case below therefore pins a property of the conic (the
 * focal identity, the sum-of-distances definition, the axis lengths) instead of a coordinate this
 * code produced.
 */

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const P = (x: number, y: number): Vec2 => ({ x, y });

test("the frame satisfies the focal identity a^2 = b^2 + c^2", () => {
  const f = ellipseFrame(P(2, 3), P(2 + 8, 3), 6);
  assert.ok(near(f.b, 6));
  assert.ok(near(f.a, Math.sqrt(64 + 36)), `a = ${f.a}`);
  assert.ok(near(f.rotation, 0));
});

test("focusFor and ellipseFrame are inverses", () => {
  for (const [a, b, rot] of [
    [20, 10, 0],
    [20, 10, 0.7],
    [13, 12.5, -1.2],
  ] as const) {
    const focus = focusFor(P(1, -2), a, b, rot);
    const f = ellipseFrame(P(1, -2), focus, b);
    assert.ok(near(f.a, a), `a: ${f.a} vs ${a}`);
    assert.ok(near(f.b, b), `b: ${f.b} vs ${b}`);
    assert.ok(near(Math.cos(f.rotation - rot), 1, 1e-9), `rotation: ${f.rotation} vs ${rot}`);
  }
});

test("a focus at the centre is a circle, not a degenerate case", () => {
  const f = ellipseFrame(P(0, 0), P(0, 0), 9);
  assert.ok(near(f.a, 9) && near(f.b, 9));
  for (const p of sampleEllipse(f, 16)) {
    assert.ok(near(Math.hypot(p.x, p.y), 9), JSON.stringify(p));
  }
});

test("every sampled point satisfies the sum-of-distances definition", () => {
  // An ellipse is the locus where d(F1) + d(F2) = 2a. That is the definition, and it is independent
  // of any parameterization this file chose.
  const centre = P(-5, 4);
  const focus = focusFor(centre, 20, 12, 0.4);
  const f = ellipseFrame(centre, focus, 12);
  const other = P(2 * centre.x - focus.x, 2 * centre.y - focus.y);
  for (const p of sampleEllipse(f, 32)) {
    const sum = Math.hypot(p.x - focus.x, p.y - focus.y) + Math.hypot(p.x - other.x, p.y - other.y);
    assert.ok(near(sum, 2 * f.a, 1e-9), `sum ${sum} vs 2a ${2 * f.a}`);
  }
});

test("the parameter is the ELLIPSE parameter, not the polar angle", () => {
  const f = ellipseFrame(P(0, 0), focusFor(P(0, 0), 20, 5, 0), 5);
  const t = Math.PI / 4;
  const p = ellipsePoint(f, t);
  assert.ok(near(ellipseParam(f, p), t), `round trip ${ellipseParam(f, p)} vs ${t}`);
  // The polar angle at t = 45 deg on a 20x5 ellipse is far from 45 deg — this is what makes the
  // distinction load-bearing rather than pedantic.
  const polar = Math.atan2(p.y, p.x);
  assert.ok(Math.abs(polar - t) > 0.3, `polar ${polar} was too close to ${t} to prove anything`);
});

test("an arc runs CCW from start to end and no further", () => {
  const f = ellipseFrame(P(0, 0), focusFor(P(0, 0), 10, 6, 0), 6);
  const start = ellipsePoint(f, 0.2);
  const end = ellipsePoint(f, 2.1);
  const pts = sampleEllipseArc(f, start, end, 8);
  assert.equal(pts.length, 9);
  assert.ok(near(pts[0]!.x, start.x) && near(pts[0]!.y, start.y));
  assert.ok(near(pts[8]!.x, end.x, 1e-9) && near(pts[8]!.y, end.y, 1e-9));
  const params = pts.map((p) => ellipseParam(f, p));
  for (let i = 1; i < params.length; i++) {
    assert.ok(params[i]! > params[i - 1]!, `not monotonic at ${i}`);
  }
});

test("the closest point beats the radial projection, and lies on the conic", () => {
  const f = ellipseFrame(P(0, 0), focusFor(P(0, 0), 30, 4, 0), 4);
  const probe = P(12, 9);
  const q = closestOnEllipse(f, probe);
  // On the conic: normalized coordinates satisfy (u/a)^2 + (v/b)^2 = 1.
  const u = q.x / f.a;
  const v = q.y / f.b;
  assert.ok(near(u * u + v * v, 1, 1e-9), `${u * u + v * v}`);
  // And no sampled point is closer — the property "closest" actually claims.
  const d = Math.hypot(q.x - probe.x, q.y - probe.y);
  for (const p of sampleEllipse(f, 2048)) {
    assert.ok(
      Math.hypot(p.x - probe.x, p.y - probe.y) >= d - 1e-6,
      `a sample at ${JSON.stringify(p)} was closer than the reported closest point`,
    );
  }
  // The must-fail control: the RADIAL projection is materially worse on a flat ellipse, so a naive
  // implementation would not pass the check above.
  const rad = Math.hypot(probe.x, probe.y);
  const radial = P((probe.x / rad) * f.a, (probe.y / rad) * f.b);
  assert.ok(
    Math.hypot(radial.x - probe.x, radial.y - probe.y) > d + 0.1,
    "the radial projection was not meaningfully worse — pick a flatter test ellipse",
  );
});
