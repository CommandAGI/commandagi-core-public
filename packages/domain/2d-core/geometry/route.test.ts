/**
 * `route` — the 0D→1D rung.
 *
 * Every number asserted here is derived from the OCTILINEAR/MANHATTAN construction on paper, not read
 * off this implementation. A 45° route from (0,0) to (10,4) has one leg along the dominant axis of
 * length |dx|−|dy| = 6 and one exactly diagonal leg of extent 4, so its corner is at (6,0), its total
 * length is 6 + 4√2, and its two directions are 0 and π/4. A test that had recorded whatever the code
 * emitted would pass just as happily with the corner in the wrong place.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cornersFor,
  directionAdmissible,
  previewRoute,
  routeImplementation,
  routeJacobian,
  routePiece,
  routePoints,
  ruleQuantum,
} from "./route.js";
import { chainLength, chainVertices, points as pointValue } from "./values.js";

const A = { x: 0, y: 0 };
const B = { x: 10, y: 4 };
const near = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (within ${eps})`);

/* ── ACCEPTANCE CLAUSE 1 ───────────────────────────────────────────────────────────────────────── */

test("ACCEPTANCE 1a — two points under a 45 rule produce MORE geometry than was authored", () => {
  const chain = routePoints([A, B], { rule: "45" });
  // Both readings of "more than points", because both are the claim: the route has a vertex nobody
  // placed (3 > 2), and it emits more segments than the one a naive connection would (2 > 1).
  assert.equal(chainVertices(chain).length, 3);
  assert.ok(chainVertices(chain).length > 2, "3 vertices from 2 authored points");
  assert.equal(chain.segments.length, 2);
  assert.ok(chain.segments.length > [A, B].length - 1, "2 segments where a naive connection makes 1");

  // The corner is where the octilinear construction puts it: |dx|−|dy| = 6 along x, then the diagonal.
  assert.deepEqual(chain.segments[0]!.to, { x: 6, y: 0 });
  // 6 + 4√2, from the construction, not from this code.
  near(chainLength(chain), 6 + 4 * Math.SQRT2, 1e-12);
  // And every direction it emitted is one the rule can emit.
  for (const s of chain.segments) {
    const angle = Math.atan2(s.to.y - s.from.y, s.to.x - s.from.x);
    assert.ok(directionAdmissible("45", angle), `emitted ${((angle * 180) / Math.PI).toFixed(3)}°`);
  }
});

test("ACCEPTANCE 1b — switching the rule to 90 RE-ROUTES with no authored change", () => {
  const authored = [A, B];
  const at45 = routePoints(authored, { rule: "45" });
  const at90 = routePoints(authored, { rule: "90" });
  const atAny = routePoints(authored, { rule: "any" });

  // The SAME authored points. Nothing was redrawn.
  assert.deepEqual(authored, [A, B]);

  assert.deepEqual(at45.segments[0]!.to, { x: 6, y: 0 });
  assert.deepEqual(at90.segments[0]!.to, { x: 10, y: 0 }); // Manhattan: along x to b.x, then y
  assert.equal(atAny.segments.length, 1); // no rule, no corner

  // Manhattan length is |dx| + |dy| = 14, which is longer than the octilinear 6 + 4√2 ≈ 11.657 and
  // longer still than the straight √116 ≈ 10.770. Three different answers to the same authored input.
  near(chainLength(at90), 14, 1e-12);
  near(chainLength(atAny), Math.hypot(10, 4), 1e-12);
  assert.ok(chainLength(atAny) < chainLength(at45) && chainLength(at45) < chainLength(at90));
});

test("bias decides which axis the route LEAVES the start point along, under BOTH rules", () => {
  // 90°: x-first departs along x, y-first along y.
  assert.deepEqual(cornersFor("90", A, B, "x-first"), [{ x: 10, y: 0 }]);
  assert.deepEqual(cornersFor("90", A, B, "y-first"), [{ x: 0, y: 4 }]);
  // 45° with |dx| > |dy|: x-first takes the pure-x leg first; y-first takes the diagonal first, which
  // still departs with a y component.
  assert.deepEqual(cornersFor("45", A, B, "x-first"), [{ x: 6, y: 0 }]);
  assert.deepEqual(cornersFor("45", A, B, "y-first"), [{ x: 4, y: 4 }]);
  // 45° with |dy| > |dx|, mirrored.
  const C = { x: 4, y: 10 };
  assert.deepEqual(cornersFor("45", A, C, "y-first"), [{ x: 0, y: 6 }]);
  assert.deepEqual(cornersFor("45", A, C, "x-first"), [{ x: 4, y: 4 }]);
});

test("a pair the rule can already express gets NO corner", () => {
  assert.deepEqual(cornersFor("45", A, { x: 5, y: 5 }, "x-first"), [], "exactly diagonal");
  assert.deepEqual(cornersFor("45", A, { x: 5, y: 0 }, "x-first"), [], "axis aligned");
  assert.deepEqual(cornersFor("90", A, { x: 0, y: 5 }, "x-first"), [], "axis aligned");
  assert.deepEqual(cornersFor("any", A, B, "x-first"), []);
});

test("the quantum, and what each rule can and cannot emit", () => {
  near(ruleQuantum("45")!, Math.PI / 4);
  near(ruleQuantum("90")!, Math.PI / 2);
  assert.equal(ruleQuantum("any"), null);
  assert.ok(directionAdmissible("90", Math.PI / 2));
  assert.ok(!directionAdmissible("90", Math.PI / 4));
  assert.ok(directionAdmissible("45", Math.PI / 4));
  assert.ok(!directionAdmissible("45", Math.PI / 6));
  assert.ok(directionAdmissible("any", Math.PI / 6));
});

/* ── the Jacobian, against a hand derivation ───────────────────────────────────────────────────── */

test("the routed corner's derivative matches the closed form derived on paper", () => {
  // For rule 45, x-first, |dx| > |dy|, both deltas positive:
  //   corner.x = a.x + (|dx| − |dy|) = a.x + (b.x − a.x) − (b.y − a.y) = b.x − b.y + a.y
  //   corner.y = a.y
  // so ∂corner.x/∂a = (0, 1), ∂corner.x/∂b = (1, −1), ∂corner.y/∂a = (0, 1), ∂corner.y/∂b = (0, 0).
  const jac = routeJacobian([A, B], { rule: "45" });
  assert.ok(jac, "the derivative exists away from a piece boundary");
  // rows: [v0.x, v0.y, v1.x, v1.y, v2.x, v2.y]; columns: [a.x, a.y, b.x, b.y]
  const cornerX = jac![2]!;
  const cornerY = jac![3]!;
  near(cornerX[0]!, 0, 1e-6);
  near(cornerX[1]!, 1, 1e-6);
  near(cornerX[2]!, 1, 1e-6);
  near(cornerX[3]!, -1, 1e-6);
  near(cornerY[0]!, 0, 1e-6);
  near(cornerY[1]!, 1, 1e-6);
  near(cornerY[2]!, 0, 1e-6);
  near(cornerY[3]!, 0, 1e-6);
  // The endpoints are themselves: v0 is a, v2 is b.
  near(jac![0]![0]!, 1, 1e-6);
  near(jac![4]![2]!, 1, 1e-6);
});

test("on a piece boundary the derivative does NOT exist, and is reported as absent", () => {
  // |dx| = |dy| is the exact-diagonal boundary: the route has ONE segment there and TWO on either
  // side of it, so no amount of care makes a derivative out of it.
  assert.equal(routeJacobian([A, { x: 5, y: 5 }], { rule: "45" }), null);
  // dx = 0 is the axis-aligned boundary for rule 90.
  assert.equal(routeJacobian([A, { x: 0, y: 5 }], { rule: "90" }), null);
  // And away from both, it exists.
  assert.ok(routeJacobian([A, { x: 5, y: 5.0001 }], { rule: "45" }));
});

/* ── interaction previews; commit evaluates ────────────────────────────────────────────────────── */

test("a preview of a drag equals what a full re-evaluation would produce, within a piece", () => {
  const from = [A, B];
  const to = [A, { x: 11, y: 4.5 }]; // same signs, still |dx| > |dy| — the same piece
  assert.equal(routePiece(from, { rule: "45" }), routePiece(to, { rule: "45" }));

  const previewed = previewRoute(routePoints(from, { rule: "45" }), from, to, { rule: "45" });
  assert.ok(previewed, "a within-piece drag has an honest preview");
  const committed = routePoints(to, { rule: "45" });
  const pv = chainVertices(previewed!);
  const cv = chainVertices(committed);
  assert.equal(pv.length, cv.length);
  for (let i = 0; i < pv.length; i++) {
    near(pv[i]!.x, cv[i]!.x, 1e-6);
    near(pv[i]!.y, cv[i]!.y, 1e-6);
  }
  // And it is NOT the trivial answer: the corner really moved.
  assert.ok(Math.abs(pv[1]!.x - 6) > 0.4, `corner stayed at ${pv[1]!.x}`);
});

test("a drag that crosses a piece boundary has NO honest preview, and says so", () => {
  const from = [A, B]; // |dx| > |dy|
  const to = [A, { x: 4, y: 10 }]; // |dy| > |dx| — the other side of the dominance boundary
  assert.notEqual(routePiece(from, { rule: "45" }), routePiece(to, { rule: "45" }));
  assert.equal(previewRoute(routePoints(from, { rule: "45" }), from, to, { rule: "45" }), null);
});

test("changing the RULE is never previewed as a transform — it is a different route", () => {
  const prev = routeImplementation.run(pointValue([A, B]), { rule: "45" });
  assert.equal(prev.kind, "value");
  const out = routeImplementation.preview!(
    (prev as { value: import("./values.js").GeometryValue }).value,
    { input: pointValue([A, B]), params: { rule: "45" } },
    { input: pointValue([A, B]), params: { rule: "90" } },
  );
  assert.equal(out, null);
});

/* ── refusals ──────────────────────────────────────────────────────────────────────────────────── */

test("route refuses a bad rung, a bad rule and too few points, naming each", () => {
  const one = routeImplementation.run(pointValue([A]), { rule: "45" });
  assert.equal(one.kind, "refuse");
  assert.equal((one as { code: string }).code, "too-few-points");

  const bad = routeImplementation.run(pointValue([A, B]), { rule: "30" });
  assert.equal(bad.kind, "refuse");
  assert.match((bad as { detail: string }).detail, /45, 90, any/);

  const wrong = routeImplementation.run({ dim: "scalar", value: 1 }, { rule: "45" });
  assert.equal(wrong.kind, "refuse");
  assert.equal((wrong as { code: string }).code, "wrong-rung");
});
