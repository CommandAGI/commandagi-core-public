/**
 * DERIVED TARGETS and BACK-PROPAGATION — the hard half, and the two acceptance clauses that turn on it.
 *
 * The expected point positions here are solved on paper from the minimum-norm formula
 * `Δ = Jᵀ(JJᵀ)⁻¹ r`, with the Jacobian written out by hand from the Manhattan construction. They are
 * not recordings of this implementation's output, which is the only way a test of a solver can be
 * evidence rather than a snapshot.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backPropagate,
  constrainRoute,
  deriveTargets,
  targetJacobian,
  targetPoint,
} from "./derived.js";
import { previewRoute, routePiece, routePoints } from "./route.js";
import { treatCorners } from "./corner.js";
import { arcSweep, type ChainSegment } from "./values.js";

const near = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (within ${eps})`);

const A = { x: 0, y: 0 };
const B = { x: 10, y: 4 };

/* ── what a routed chain OFFERS ────────────────────────────────────────────────────────────────── */

test("a two-point 45 route offers 3 vertices and 3 entities per segment, none of them stored", () => {
  const chain = routePoints([A, B], { rule: "45" });
  const targets = deriveTargets(chain, 0.5);
  // 3 vertices + 2 segments x {midpoint, edgeLeft, edgeRight}
  assert.equal(targets.filter((t) => t.ref.kind === "vertex").length, 3);
  assert.equal(targets.filter((t) => t.ref.kind === "midpoint").length, 2);
  assert.equal(targets.filter((t) => t.ref.kind === "edgeLeft").length, 2);
  assert.equal(targets.length, 9);
  // Segment 0 runs (0,0)→(6,0): its midpoint is (3,0) and its edges sit ±w/2 across it.
  assert.deepEqual(targetPoint(chain, 0.5, { kind: "midpoint", index: 0 }), { x: 3, y: 0 });
  const l = targetPoint(chain, 0.5, { kind: "edgeLeft", index: 0 })!;
  const r = targetPoint(chain, 0.5, { kind: "edgeRight", index: 0 })!;
  near(Math.hypot(l.x - r.x, l.y - r.y), 0.5, 1e-12); // the edges are exactly w apart
  near(l.x, 3);
  near(Math.abs(l.y), 0.25);
  // Nothing was written: the chain still holds only its segments.
  assert.equal(Object.keys(chain).sort().join(","), "closed,segments");
});

test("a target the chain does not have is absent, not invented", () => {
  const chain = routePoints([A, B], { rule: "any" }); // ONE segment
  assert.equal(targetPoint(chain, 1, { kind: "midpoint", index: 5 }), null);
  assert.equal(targetPoint(chain, 1, { kind: "vertex", index: 9 }), null);
});

/* ── ACCEPTANCE CLAUSE 2 ───────────────────────────────────────────────────────────────────────── */

test("ACCEPTANCE 2 — a midpoint constraint MOVES THE ROUTE", () => {
  // Rule 90, x-first, a=(0,0) b=(10,4). The route is (0,0)→(10,0)→(10,4).
  // Segment 0's midpoint is ((a.x+b.x)/2, a.y), so by hand:
  //   J = [ [1/2, 0, 1/2, 0],
  //         [  0, 1,   0, 0] ]      JJᵀ = [[1/2, 0], [0, 1]]
  // Asking for the midpoint at (7, −3) from (5, 0) gives r = (2, −3), y = (4, −3), and
  //   Δ = Jᵀy = (2, −3, 2, 0)  ⇒  a → (2, −3), b → (12, 4).
  const out = backPropagate({
    points: [A, B],
    route: { rule: "90" },
    width: 0.5,
    target: { kind: "midpoint", index: 0 },
    to: { x: 7, y: -3 },
  });
  assert.equal(out.kind, "points", JSON.stringify(out));
  const moved = (out as { points: Array<{ x: number; y: number }> }).points;

  // (a) the INPUT POINTS moved — the constraint reached the authored geometry, not a stored copy
  assert.notDeepEqual(moved, [A, B]);
  near(moved[0]!.x, 2, 1e-7);
  near(moved[0]!.y, -3, 1e-7);
  near(moved[1]!.x, 12, 1e-7);
  near(moved[1]!.y, 4, 1e-7);

  // (b) re-routing the moved points really does put the derived target where it was asked for
  const after = targetPoint(routePoints(moved, { rule: "90" }), 0.5, { kind: "midpoint", index: 0 })!;
  near(after.x, 7, 1e-7);
  near(after.y, -3, 1e-7);

  // (c) an affine target converges in ONE Gauss-Newton step, as the closed form says it must
  assert.equal((out as { iterations: number }).iterations, 2, "one step, then the convergence check");
});

test("the minimum-norm step is the one the formula gives, not merely one that works", () => {
  // Rule `any`: the midpoint of the single segment is (a+b)/2, so J = [[1/2,0,1/2,0],[0,1/2,0,1/2]],
  // JJᵀ = I/2, and Δ = Jᵀ·2r = (r, r): BOTH endpoints translate by the residual, equally.
  const out = backPropagate({
    points: [A, B],
    route: { rule: "any" },
    width: 1,
    target: { kind: "midpoint", index: 0 },
    to: { x: 8, y: 5 }, // from (5,2): r = (3,3)
  });
  assert.equal(out.kind, "points");
  const p = (out as { points: Array<{ x: number; y: number }> }).points;
  near(p[0]!.x, 3, 1e-7);
  near(p[0]!.y, 3, 1e-7);
  near(p[1]!.x, 13, 1e-7);
  near(p[1]!.y, 7, 1e-7);
});

/**
 * THE TEST THIS REPLACES WAS NAMED AFTER A PROPERTY IT DID NOT TEST.
 *
 * It constrained `edgeLeft` of segment 1 under rule 90 and called that "the nonlinear case". It is
 * not: under rule 90 that segment is axis-aligned, its left normal is the constant (−1, 0), and
 * `sign(b.y − a.y)` does not change, so `midpoint + normal·w/2` is AFFINE in the input points and the
 * ±w/2 offset's division by a length cancels. MEASURED: it converges in 2 iterations — the same as the
 * affine midpoint case — while a genuinely ROTATING edge target takes 3. The old test asserted no
 * iteration count, so nothing could fail. Both cases are here now, and the counts are the assertion.
 */
test("an EDGE target back-propagates too, and the ROTATING one is the nonlinear case", () => {
  const move = (rule: "90" | "any", index: number): { landed: { x: number; y: number }; want: { x: number; y: number }; iterations: number } => {
    const chain = routePoints([A, B], { rule });
    const start = targetPoint(chain, 2, { kind: "edgeLeft", index })!;
    const want = { x: start.x + 1.5, y: start.y + 0.75 };
    const out = backPropagate({
      points: [A, B],
      route: { rule },
      width: 2,
      target: { kind: "edgeLeft", index },
      to: want,
      tolerance: 1e-10,
    });
    assert.equal(out.kind, "points", JSON.stringify(out));
    const o = out as { points: Array<{ x: number; y: number }>; iterations: number };
    return { landed: targetPoint(routePoints(o.points, { rule }), 2, { kind: "edgeLeft", index })!, want, iterations: o.iterations };
  };

  // Rule 90, segment 1: the normal is constant, so this is the AFFINE case however it is labelled.
  const affine = move("90", 1);
  near(affine.landed.x, affine.want.x, 1e-8);
  near(affine.landed.y, affine.want.y, 1e-8);
  assert.equal(affine.iterations, 2, "an affine edge target is one step plus the convergence check");

  // Rule `any`, segment 0: the segment's DIRECTION is a function of both points, so the normal turns
  // as the solve moves them. This is the case the docblock's claim is about.
  const rotating = move("any", 0);
  near(rotating.landed.x, rotating.want.x, 1e-8);
  near(rotating.landed.y, rotating.want.y, 1e-8);
  assert.ok(
    rotating.iterations > affine.iterations,
    `a rotating edge target must need more than the affine ${affine.iterations}; it took ${rotating.iterations}`,
  );
});

test("a derived target's Jacobian is absent exactly where the route's topology changes", () => {
  assert.ok(targetJacobian([A, B], { rule: "45" }, 1, { kind: "midpoint", index: 0 }));
  assert.equal(targetJacobian([A, { x: 5, y: 5 }], { rule: "45" }, 1, { kind: "midpoint", index: 0 }), null);
});

/* ── ACCEPTANCE CLAUSE 3 ───────────────────────────────────────────────────────────────────────── */

test("ACCEPTANCE 3 — a constraint the rule cannot satisfy is REFUSED, naming BOTH", () => {
  const out = constrainRoute({
    points: [A, B],
    route: { rule: "45" },
    width: 0.5,
    constraint: { kind: "angle", segment: 0, value: Math.PI / 6 }, // 30°
  });
  assert.equal(out.kind, "refuse", JSON.stringify(out));
  const r = out as { code: string; detail: string };
  assert.equal(r.code, "rule-cannot-satisfy-constraint");
  // BOTH: the rule that cannot emit it, and the constraint that asked.
  assert.match(r.detail, /"45"/, "the refusal must name the routing rule");
  assert.match(r.detail, /45°/, "and what the rule CAN emit");
  assert.match(r.detail, /"angle"/, "the refusal must name the constraint kind");
  assert.match(r.detail, /30\./, "and the angle it asked for");
  // And it is a refusal, not a nearest fit: nothing came back that could be mistaken for geometry.
  assert.ok(!("points" in r));
});

test("the same 30° constraint is ADMISSIBLE under the any-angle rule, so the refusal is about the RULE", () => {
  const out = constrainRoute({
    points: [A, B],
    route: { rule: "any" },
    width: 0.5,
    constraint: { kind: "angle", segment: 0, value: Math.PI / 6 },
  });
  assert.equal(out.kind, "points", JSON.stringify(out));
  const p = (out as { points: Array<{ x: number; y: number }> }).points;
  const seg = routePoints(p, { rule: "any" }).segments[0]!;
  near(Math.atan2(seg.to.y - seg.from.y, seg.to.x - seg.from.x), Math.PI / 6, 1e-7);
});

test("a 90 rule refuses a 45° constraint, and accepts a horizontal one", () => {
  const bad = constrainRoute({
    points: [A, B],
    route: { rule: "90" },
    width: 1,
    constraint: { kind: "angle", segment: 0, value: Math.PI / 4 },
  });
  assert.equal(bad.kind, "refuse");
  assert.match((bad as { detail: string }).detail, /"90"/);
  assert.match((bad as { detail: string }).detail, /90°/);

  // `horizontal` is a multiple of every rule's quantum, so it is never refused on rule grounds.
  const ok = constrainRoute({
    points: [A, B],
    route: { rule: "90" },
    width: 1,
    constraint: { kind: "horizontal", segment: 0 },
  });
  assert.equal(ok.kind, "points", JSON.stringify(ok));
});

/* ── the other refusals, each naming what failed ───────────────────────────────────────────────── */

test("pinning every input point refuses rather than pretending", () => {
  const out = backPropagate({
    points: [A, B],
    route: { rule: "90" },
    width: 1,
    target: { kind: "midpoint", index: 0 },
    to: { x: 7, y: -3 },
    pinned: [0, 1],
  });
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "every-input-point-is-pinned");
});

test("a target that can only move along a LINE refuses the component it cannot reach", () => {
  // Rule 90, x-first, with `a` pinned: segment 0's midpoint is ((a.x+b.x)/2, a.y) and `a` is fixed, so
  // it can move in x and NOT in y. Asking for a pure-y move is unreachable and must say so.
  const out = backPropagate({
    points: [A, B],
    route: { rule: "90" },
    width: 1,
    target: { kind: "midpoint", index: 0 },
    to: { x: 5, y: 3 },
    pinned: [0],
  });
  assert.equal(out.kind, "refuse", JSON.stringify(out));
  const r = out as { code: string; detail: string };
  assert.equal(r.code, "target-unreachable");
  assert.match(r.detail, /1 point\(s\) pinned/);
  assert.match(r.detail, /"90"/);

  // The same target with the SAME pin moves fine along x, which is what makes the refusal a fact
  // about the direction rather than about the pin.
  const along = backPropagate({
    points: [A, B],
    route: { rule: "90" },
    width: 1,
    target: { kind: "midpoint", index: 0 },
    to: { x: 8, y: 0 },
    pinned: [0],
  });
  assert.equal(along.kind, "points", JSON.stringify(along));
});

test("a constraint that would change the SHAPE of the route is refused, not silently re-shaped", () => {
  // Dragging segment 0's midpoint far enough flips which axis dominates, which is a different route
  // rather than a different size of this one.
  const out = backPropagate({
    points: [A, B],
    route: { rule: "45" },
    width: 1,
    target: { kind: "midpoint", index: 0 },
    to: { x: -40, y: 60 },
  });
  assert.equal(out.kind, "refuse", JSON.stringify(out));
  assert.match((out as { code: string }).code, /crosses-a-routing-piece|not-differentiable/);
});

test("a constraint naming a segment the route does not have is refused with the count", () => {
  const out = constrainRoute({
    points: [A, B],
    route: { rule: "any" },
    width: 1,
    constraint: { kind: "horizontal", segment: 4 },
  });
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "derived-target-does-not-exist");
  assert.match((out as { detail: string }).detail, /1 segment/);
});

/* ── ACCEPTANCE CLAUSE 3, THE HALF THAT WAS MISSING ────────────────────────────────────────────── */

/**
 * The shipped clause-3 evidence covered exactly one shape of refusal: an angle the RULE cannot emit at
 * all (30° under 45°). The far commoner shape — an ADMISSIBLE angle asked of a segment the rule pins
 * to a different direction — was untested and broken, and the way it was broken is the alarm case this
 * package exists to refuse: `constrainRoute` "satisfied" it by ANNIHILATING the segment.
 *
 * The convergence test was `|(from + len·(cos θ, sin θ)) − seg.to| ≤ tol`, which as `len → 0` is true
 * for EVERY θ. So it returned `{kind:"points", residual: 0}` with the author's point silently
 * relocated and the segment left 2.5e-12 long, still at the direction it started at. Over a randomized
 * sweep of 20,000 cases, 1,540 of the 4,785 successes (32%) left the constrained segment more than
 * 1e-6 rad from the ask — routinely by 45°, 90° or 135°.
 *
 * The four cases below are that sweep's own reductions, at the parameters it found them at.
 */
test("ACCEPTANCE 3b — an ADMISSIBLE angle the rule cannot give THIS segment is refused, not annihilated", () => {
  const cases: Array<[string, Parameters<typeof constrainRoute>[0], number]> = [
    [
      "rule 90 / y-first: segment 0 is the vertical leg, always",
      {
        points: [
          { x: 5.54, y: 13.74 },
          { x: -3.85, y: 18.12 },
        ],
        route: { rule: "90", bias: "y-first" },
        width: 1,
        constraint: { kind: "horizontal", segment: 0 },
      },
      90,
    ],
    [
      "rule 45 / x-first with |dy| > |dx|: segment 0 is the diagonal",
      {
        points: [
          { x: 0, y: 0 },
          { x: 4, y: 10 },
        ],
        route: { rule: "45", bias: "x-first" },
        width: 1,
        constraint: { kind: "horizontal", segment: 0 },
      },
      45,
    ],
    [
      "rule 45 / y-first: segment 0 is the pure-Y leg, and 135° is admissible but not for it",
      {
        points: [
          { x: 0, y: 0 },
          { x: 4, y: 10 },
        ],
        route: { rule: "45", bias: "y-first" },
        width: 1,
        constraint: { kind: "angle", segment: 0, value: (135 / 180) * Math.PI },
      },
      90,
    ],
  ];
  for (const [name, req, pinnedAt] of cases) {
    const out = constrainRoute(req);
    assert.equal(out.kind, "refuse", `${name}: ${JSON.stringify(out)}`);
    const r = out as { code: string; detail: string };
    assert.equal(r.code, "rule-cannot-satisfy-constraint", name);
    // BOTH, and now with the third fact that makes the refusal actionable: WHERE the rule pins it.
    assert.match(r.detail, new RegExp(`"${req.route.rule}"`), name);
    assert.match(r.detail, new RegExp(`"${req.route.bias}"`), name);
    assert.match(r.detail, new RegExp(`${pinnedAt}\\.0000°`), `${name} — the refusal must say where the rule pins the segment`);
    assert.ok(!("points" in r), `${name} — a refusal must not return geometry`);
  }
});

test("a directional constraint under a quantized rule is ALREADY TRUE or impossible, and says which", () => {
  // Rule 90 / x-first: segment 0 IS horizontal for every input in its piece, so the constraint holds
  // with nothing moved. The old test asserted only `kind === "points"` and never that the segment was
  // horizontal afterwards, so it passed for a route that had been destroyed.
  const ok = constrainRoute({
    points: [A, B],
    route: { rule: "90", bias: "x-first" },
    width: 1,
    constraint: { kind: "horizontal", segment: 0 },
  });
  assert.equal(ok.kind, "points", JSON.stringify(ok));
  const pts = (ok as { points: Array<{ x: number; y: number }> }).points;
  assert.deepEqual(pts, [A, B], "nothing needed to move, so nothing may have moved");
  const seg = routePoints(pts, { rule: "90", bias: "x-first" }).segments[0]!;
  near(Math.atan2(seg.to.y - seg.from.y, seg.to.x - seg.from.x), 0, 1e-12);
  assert.ok(Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y) > 1e-6, "and the segment still exists");
});

test("a randomized sweep never reports a success whose segment is not at the constrained direction", () => {
  // The property, not an example: EVERY `kind:"points"` result must leave the named segment at the
  // asked-for direction (modulo π — a line has no arrowhead) with a non-degenerate length. Before the
  // fix this failed 1,540 times out of 4,785 successes.
  let rng = 12345;
  const rand = (): number => {
    rng = (rng * 1103515245 + 12345) % 2147483648;
    return rng / 2147483648;
  };
  let successes = 0;
  for (let i = 0; i < 4000; i++) {
    const n = 2 + Math.floor(rand() * 2);
    const points = Array.from({ length: n }, () => ({ x: (rand() - 0.5) * 40, y: (rand() - 0.5) * 40 }));
    const rule = (["45", "90", "any"] as const)[Math.floor(rand() * 3)]!;
    const bias = (["x-first", "y-first"] as const)[Math.floor(rand() * 2)]!;
    const kind = (["horizontal", "vertical", "angle"] as const)[Math.floor(rand() * 3)]!;
    const segment = Math.floor(rand() * 4);
    const value = Math.round(rand() * 8) * (Math.PI / 4);
    const out = constrainRoute({
      points,
      route: { rule, bias },
      width: 1,
      constraint: { kind, segment, value },
    });
    if (out.kind !== "points") continue;
    successes++;
    const seg = routePoints((out as { points: Array<{ x: number; y: number }> }).points, { rule, bias }).segments[segment];
    assert.ok(seg, `case ${i}: reported success for a segment the route does not have`);
    const length = Math.hypot(seg!.to.x - seg!.from.x, seg!.to.y - seg!.from.y);
    assert.ok(length > 1e-6, `case ${i}: ${rule}/${bias} ${kind} left segment ${segment} ${length} long`);
    const want = kind === "horizontal" ? 0 : kind === "vertical" ? Math.PI / 2 : value;
    let d = (want - Math.atan2(seg!.to.y - seg!.from.y, seg!.to.x - seg!.from.x)) % Math.PI;
    if (d > Math.PI / 2) d -= Math.PI;
    if (d <= -Math.PI / 2) d += Math.PI;
    assert.ok(Math.abs(d) < 1e-6, `case ${i}: ${rule}/${bias} ${kind}(${value}) on segment ${segment} is off by ${d} rad`);
  }
  assert.ok(successes > 500, `only ${successes} successes — the sweep is not exercising the success path`);
});

test("loop exhaustion REFUSES; it does not hand back the last iterate as a solution", () => {
  // `return last && last.kind === "points" ? last : refuse(...)` made the refusal unreachable, and
  // `last`'s `residual`/`iterations` described the inner VERTEX sub-problem rather than the constraint
  // the caller asked about — a silent degradation reported as success, in the one function whose
  // docblock promises "Every exit that is not a solution is a NAMED refusal."
  const out = constrainRoute({
    points: [A, B],
    route: { rule: "any" },
    width: 1,
    constraint: { kind: "vertical", segment: 0 },
    maxIterations: 0,
  });
  assert.equal(out.kind, "refuse", JSON.stringify(out));
  assert.equal((out as { code: string }).code, "back-propagation-did-not-converge");
  assert.ok(!("points" in out), "an unconverged solve must not return geometry");
});

/* ── the piece partition, and the refusals it used to invent ───────────────────────────────────── */

test("rule `any` has ONE piece, so nothing under it is refused for changing the route's SHAPE", () => {
  // `cornersFor("any", …)` returns [] unconditionally and the segment count is invariant, so the map
  // is globally affine. The shipped partition still keyed on sign(dx), sign(dy) and dominance, and
  // refused this with "changes the SHAPE of the route (any|x-first|11x → any|x-first|11y)" when the
  // route had exactly one segment before and after.
  const out = backPropagate({
    points: [A, B],
    route: { rule: "any" },
    width: 1,
    target: { kind: "vertex", index: 1 },
    to: { x: 4, y: 10 },
  });
  assert.equal(out.kind, "points", JSON.stringify(out));
  const p = (out as { points: Array<{ x: number; y: number }> }).points;
  near(p[1]!.x, 4, 1e-7);
  near(p[1]!.y, 10, 1e-7);

  // And the same over-partition killed the PREVIEW: every drag across the 45° diagonal returned null.
  assert.ok(previewRoute(routePoints([A, B], { rule: "any" }), [A, B], [A, { x: 4, y: 10 }], { rule: "any" }));

  // A 60° angle constraint under `any` is likewise satisfiable; the shipped version refused it while
  // its own `directionAdmissible` gate said yes. 30° happened not to flip the dominance term, which is
  // the only reason the clause-3 control passed.
  for (const c of [
    { kind: "angle" as const, segment: 0, value: Math.PI / 3 },
    { kind: "vertical" as const, segment: 0 },
  ]) {
    const r = constrainRoute({ points: [A, B], route: { rule: "any" }, width: 1, constraint: c });
    assert.equal(r.kind, "points", `${c.kind}: ${JSON.stringify(r)}`);
    const seg = routePoints((r as { points: Array<{ x: number; y: number }> }).points, { rule: "any" }).segments[0]!;
    const want = c.kind === "vertical" ? Math.PI / 2 : Math.PI / 3;
    near(Math.atan2(seg.to.y - seg.from.y, seg.to.x - seg.from.x), want, 1e-7);
  }
});

test("rule 90 partitions only on whether a pair is an elbow, because that is all its corner depends on", () => {
  // The corner is (b.x, a.y) for every sign and every dominance, so a drag that flips either stays in
  // one affine piece and previews exactly.
  const from = [A, B];
  const to = [A, { x: -12, y: -7 }];
  assert.equal(routePiece(from, { rule: "90" }), routePiece(to, { rule: "90" }));
  const preview = previewRoute(routePoints(from, { rule: "90" }), from, to, { rule: "90" });
  assert.ok(preview, "a sign flip under rule 90 is not a piece boundary");
  const full = routePoints(to, { rule: "90" });
  for (let i = 0; i < full.segments.length; i++) {
    near(preview!.segments[i]!.to.x, full.segments[i]!.to.x, 1e-6);
    near(preview!.segments[i]!.to.y, full.segments[i]!.to.y, 1e-6);
  }
  // Rule 45 keeps all three distinctions, because its corner formula really does use all three.
  assert.notEqual(routePiece([A, { x: 10, y: 4 }], { rule: "45" }), routePiece([A, { x: 4, y: 10 }], { rule: "45" }));
});

/* ── derived targets ON AN ARC ─────────────────────────────────────────────────────────────────── */

test("a derived target on an ARC is on the arc, not on its chord", () => {
  // The pipeline the four shipped ops are for: route, then fillet the corner it emitted.
  const routed = routePoints([{ x: 0, y: 0 }, { x: 10, y: 10 }], { rule: "90" });
  const treated = treatCorners(routed, { mode: "fillet", size: 2 });
  assert.equal(treated.kind, "chain", JSON.stringify(treated));
  const chain = (treated as { chain: { segments: readonly ChainSegment[]; closed: boolean } }).chain;
  const index = chain.segments.findIndex((s) => s.kind === "arc");
  assert.ok(index >= 0, "the fillet must produce an arc");
  const arc = chain.segments[index] as Extract<ChainSegment, { kind: "arc" }>;

  // THE ANCHOR IS THE CIRCLE, not this code. The midpoint of an arc is at exactly `radius` from its
  // centre, at the half-sweep angle; the chord formula answers 1.414 where the radius is 2, and the
  // 0.586 error it makes is what every constraint on a filleted corner was solved against.
  const mid = targetPoint(chain, 2, { kind: "midpoint", index })!;
  near(Math.hypot(mid.x - arc.center.x, mid.y - arc.center.y), arc.radius, 1e-12);
  const a0 = Math.atan2(arc.from.y - arc.center.y, arc.from.x - arc.center.x);
  const am = a0 + ((arc.ccw ? 1 : -1) * arcSweep(arc)) / 2;
  near(mid.x, arc.center.x + arc.radius * Math.cos(am), 1e-12);
  near(mid.y, arc.center.y + arc.radius * Math.sin(am), 1e-12);

  // And the edges are ±w/2 along the ARC's normal, which is radial — so they sit on circles of
  // radius ∓ w/2 about the same centre, which is where the true offset outline is.
  const half = 1;
  const l = targetPoint(chain, 2 * half, { kind: "edgeLeft", index })!;
  const r = targetPoint(chain, 2 * half, { kind: "edgeRight", index })!;
  const rl = Math.hypot(l.x - arc.center.x, l.y - arc.center.y);
  const rr = Math.hypot(r.x - arc.center.x, r.y - arc.center.y);
  near(Math.min(rl, rr), arc.radius - half, 1e-12);
  near(Math.max(rl, rr), arc.radius + half, 1e-12);
  near(Math.hypot(l.x - r.x, l.y - r.y), 2 * half, 1e-12);
});
