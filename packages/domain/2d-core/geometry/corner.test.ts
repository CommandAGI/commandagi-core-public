/**
 * `cornerTreatment` — the 1D→1D rung nothing in the tree provided.
 *
 * Every figure is the standard fillet construction: at a corner whose direction changes by φ, a fillet
 * of radius r consumes `t = r·tan(φ/2)` from each adjacent segment, its centre sits `r/cos(φ/2)` along
 * the inner bisector, and its arc subtends exactly φ so its length is `r·φ`. For a right angle those
 * are `t = r`, `d = r√2` and `πr/2`. None of it is read off this implementation.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { cornerTreatmentImplementation, treatCorners } from "./corner.js";
import { arcSweep, chainLength, chainValue, polylineChain, segmentLength } from "./values.js";
import { routePoints } from "./route.js";

const near = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (within ${eps})`);

const ELL = polylineChain([
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 8 },
]);

test("a fillet at a right angle is tangent to both legs and subtends exactly the turn", () => {
  const out = treatCorners(ELL, { mode: "fillet", size: 2 });
  assert.equal(out.kind, "chain");
  const chain = (out as { chain: import("./values.js").Chain }).chain;
  assert.equal(chain.segments.length, 3);

  // t = r·tan(45°) = r = 2, so the straight legs end 2 short of the corner in each direction.
  // (`tan(π/4)` is 0.9999999999999999 in IEEE754, so this is `near`, not `deepEqual` — the geometry is
  // exact and the arithmetic is not, and pretending otherwise is how a tolerance gets widened later.)
  near(chain.segments[0]!.to.x, 8, 1e-12);
  near(chain.segments[0]!.to.y, 0, 1e-12);
  near(chain.segments[2]!.from.x, 10, 1e-12);
  near(chain.segments[2]!.from.y, 2, 1e-12);

  const arc = chain.segments[1]!;
  assert.equal(arc.kind, "arc");
  if (arc.kind !== "arc") return;
  near(arc.radius, 2);
  // The centre sits r/cos(45°) = 2√2 along the inner bisector from (10,0), i.e. at (8,2).
  near(arc.center.x, 8, 1e-9);
  near(arc.center.y, 2, 1e-9);
  // A quarter turn: sweep π/2, length πr/2.
  near(arcSweep(arc), Math.PI / 2, 1e-9);
  near(segmentLength(arc), (Math.PI * 2) / 2, 1e-9);
  // Tangency, checked directly: the centre is exactly r from each tangent point AND from each leg.
  near(Math.hypot(arc.from.x - arc.center.x, arc.from.y - arc.center.y), 2, 1e-9);
  near(Math.hypot(arc.to.x - arc.center.x, arc.to.y - arc.center.y), 2, 1e-9);
});

test("filleting shortens the chain by exactly 2r - r*phi", () => {
  // Straight corner: L1 + L2. Filleted: (L1−t) + rφ + (L2−t) with t = r for a right angle.
  const before = chainLength(ELL);
  near(before, 18);
  const out = treatCorners(ELL, { mode: "fillet", size: 2 });
  const after = chainLength((out as { chain: import("./values.js").Chain }).chain);
  near(after, 18 - 2 * 2 + 2 * (Math.PI / 2), 1e-9);
  assert.ok(after < before, "a fillet cuts the corner");
});

test("a chamfer at a right angle is the hypotenuse of two legs of `size`", () => {
  const out = treatCorners(ELL, { mode: "chamfer", size: 3 });
  const chain = (out as { chain: import("./values.js").Chain }).chain;
  assert.equal(chain.segments.length, 3);
  assert.equal(chain.segments[1]!.kind, "line");
  assert.deepEqual(chain.segments[1]!.from, { x: 7, y: 0 });
  assert.deepEqual(chain.segments[1]!.to, { x: 10, y: 3 });
  near(segmentLength(chain.segments[1]!), 3 * Math.SQRT2, 1e-9);
});

test("the 45 route's shallower corner needs a SHORTER tangent for the same radius", () => {
  // A 45° turn takes t = r·tan(22.5°) = 0.4142r, not r. This is exactly why the tangent length is
  // computed from the turn rather than assumed.
  const chain = routePoints([{ x: 0, y: 0 }, { x: 10, y: 4 }], { rule: "45" });
  const out = treatCorners(chain, { mode: "fillet", size: 1 });
  const filleted = (out as { chain: import("./values.js").Chain }).chain;
  const t = Math.tan(Math.PI / 8);
  near(segmentLength(filleted.segments[0]!), 6 - t, 1e-9);
  const arc = filleted.segments[1]!;
  assert.equal(arc.kind, "arc");
  if (arc.kind !== "arc") return;
  near(arcSweep(arc), Math.PI / 4, 1e-9);
  near(segmentLength(arc), Math.PI / 4, 1e-9);
});

test("a corner treatment that does not fit is REFUSED, naming the vertex and both lengths", () => {
  // Two corners 4 apart, each asking for a fillet whose tangent is 3: 6 of a 4-long segment.
  const zig = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 4 },
    { x: 20, y: 4 },
  ]);
  const out = treatCorners(zig, { mode: "fillet", size: 3 });
  assert.equal(out.kind, "refuse");
  const r = out as { code: string; detail: string };
  assert.equal(r.code, "corner-treatment-does-not-fit");
  assert.match(r.detail, /vertex 1 and 2/);
  assert.match(r.detail, /6\.000000/);
  assert.match(r.detail, /4\.000000/);
  // And it is a REFUSAL, not a clamp: nothing came back with a smaller radius silently substituted.
  assert.ok(!("chain" in r));

  // The same chain accepts a radius that does fit — so the refusal is about the SIZE, not the shape.
  const ok = treatCorners(zig, { mode: "fillet", size: 1.9 });
  assert.equal(ok.kind, "chain");
});

test("a corner next to an arc is refused rather than approximated", () => {
  const first = treatCorners(ELL, { mode: "fillet", size: 2 });
  const chain = (first as { chain: import("./values.js").Chain }).chain;
  // Vertices 1 and 2 are now the arc's ends, so treating them again names the arc.
  const again = treatCorners(chain, { mode: "fillet", size: 0.5, vertices: [1] });
  assert.equal(again.kind, "refuse");
  assert.equal((again as { code: string }).code, "corner-adjacent-to-arc");
});

test("collinear vertices have no corner, and are left exactly alone", () => {
  const straight = polylineChain([
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 10, y: 0 },
  ]);
  const out = treatCorners(straight, { mode: "fillet", size: 1 });
  const chain = (out as { chain: import("./values.js").Chain }).chain;
  assert.equal(chain.segments.length, 2);
  near(chainLength(chain), 10);
});

test("a doubling-back vertex has no fillet, and says so instead of dividing by zero", () => {
  const back = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 0, y: 0 },
  ]);
  const out = treatCorners(back, { mode: "fillet", size: 1 });
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "corner-is-a-reversal");
});

test("only the named vertices are treated", () => {
  const zig = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 10 },
  ]);
  const both = treatCorners(zig, { mode: "chamfer", size: 1 });
  const one = treatCorners(zig, { mode: "chamfer", size: 1, vertices: [1] });
  assert.equal((both as { chain: import("./values.js").Chain }).chain.segments.length, 5);
  assert.equal((one as { chain: import("./values.js").Chain }).chain.segments.length, 4);
  const bad = treatCorners(zig, { mode: "chamfer", size: 1, vertices: [0] });
  assert.equal(bad.kind, "refuse");
  assert.equal((bad as { code: string }).code, "vertex-is-not-interior");
});

test("the implementation validates its parameters and its rung", () => {
  for (const [params, pattern] of [
    [{ mode: "bevel", size: 1 }, /"fillet" or "chamfer"/],
    [{ mode: "fillet", size: "big" }, /must be a number/],
    [{ mode: "fillet", size: 0 }, /positive finite/],
    [{ mode: "fillet", size: 1, vertices: "1" }, /array of vertex indices/],
  ] as Array<[Record<string, unknown>, RegExp]>) {
    const out = cornerTreatmentImplementation.run(chainValue(ELL), params);
    assert.equal(out.kind, "refuse", JSON.stringify(params));
    assert.match((out as { detail: string }).detail, pattern);
  }
  const wrong = cornerTreatmentImplementation.run({ dim: "scalar", value: 1 }, { mode: "fillet", size: 1 });
  assert.equal((wrong as { code: string }).code, "wrong-rung");
});
