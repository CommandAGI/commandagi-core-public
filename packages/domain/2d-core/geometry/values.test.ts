/**
 * THE LADDER'S VALUES — and why `length` is exact rather than "close enough".
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  arcSweep,
  chainIsSimple,
  chainLength,
  chainVertices,
  flattenChain,
  polylineChain,
  segmentLength,
} from "./values.js";

const near = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (within ${eps})`);

const QUARTER = {
  kind: "arc" as const,
  from: { x: 3, y: 0 },
  to: { x: 0, y: 3 },
  center: { x: 0, y: 0 },
  radius: 3,
  ccw: true,
};

test("an arc's length is r*theta, not a chord sum", () => {
  near(arcSweep(QUARTER), Math.PI / 2, 1e-12);
  near(segmentLength(QUARTER), (3 * Math.PI) / 2, 1e-12);
  // The chord is 3√2 ≈ 4.243 against the true 4.712 — an 11% error, which is what a value that
  // flattened at authoring time would have to live with.
  assert.ok(Math.hypot(3, 3) < segmentLength(QUARTER));
});

test("the same arc traversed the other way is the OTHER 270 degrees", () => {
  near(arcSweep({ ...QUARTER, ccw: false }), (3 * Math.PI) / 2, 1e-12);
});

test("a chain's length adds its segments exactly, arcs included", () => {
  const chain = {
    segments: [
      { kind: "line" as const, from: { x: -4, y: 0 }, to: { x: 3, y: 0 } },
      QUARTER,
      { kind: "line" as const, from: { x: 0, y: 3 }, to: { x: 0, y: 9 } },
    ],
    closed: false,
  };
  near(chainLength(chain), 7 + (3 * Math.PI) / 2 + 6, 1e-12);
  assert.equal(chainVertices(chain).length, 4);
});

test("flattening an arc stays inside the tolerance it was given", () => {
  for (const tol of [0.5, 0.1, 0.01, 0.001]) {
    const flat = flattenChain({ segments: [QUARTER], closed: false }, tol);
    let worst = 0;
    for (let i = 0; i + 1 < flat.length; i++) {
      // The sagitta of each chord IS the deviation from the true arc.
      const mid = { x: (flat[i]!.x + flat[i + 1]!.x) / 2, y: (flat[i]!.y + flat[i + 1]!.y) / 2 };
      worst = Math.max(worst, 3 - Math.hypot(mid.x, mid.y));
    }
    assert.ok(worst <= tol + 1e-12, `tolerance ${tol} produced a deviation of ${worst}`);
    // And it is not absurdly over-tessellated either: the count follows the tolerance.
    assert.ok(flat.length < 200, `${flat.length} points for tolerance ${tol}`);
  }
});

test("a self-crossing chain is DECIDED to be non-simple, not assumed either way", () => {
  const bowtie = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 10, y: 0 },
    { x: 0, y: 10 },
  ]);
  assert.equal(chainIsSimple(bowtie), false);

  const zig = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 8 },
    { x: 20, y: 8 },
  ]);
  assert.equal(chainIsSimple(zig), true);

  // Adjacent segments share an endpoint. That is CONTACT, not a crossing, and a guard that could not
  // tell them apart would call every chain non-simple and refuse every offset.
  assert.equal(
    chainIsSimple(
      polylineChain([
        { x: 0, y: 0 },
        { x: 5, y: 0 },
        { x: 5, y: 5 },
      ]),
    ),
    true,
  );

  // A closed loop touches its own start by construction, and is still simple.
  assert.equal(
    chainIsSimple(
      polylineChain(
        [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 4, y: 4 },
          { x: 0, y: 4 },
        ],
        true,
      ),
    ),
    true,
  );
});

test("a closed polyline chain closes back to its first point", () => {
  const square = polylineChain(
    [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ],
    true,
  );
  assert.equal(square.segments.length, 4);
  near(chainLength(square), 16);
  assert.deepEqual(square.segments[3]!.to, { x: 0, y: 0 });
});

test("whole-chain arclength sampling crosses unequal segments and preserves analytic arc geometry", async () => {
  const { sampleChainAtFraction } = await import("./values.js");
  assert.equal(typeof sampleChainAtFraction, "function");
  const line = polylineChain([
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 8 },
  ]);
  const mid = sampleChainAtFraction(line, 0.5)!;
  assert.deepEqual(mid.point, { x: 2, y: 3 });
  assert.deepEqual(mid.tangent, { x: 0, y: 1 });
  const arc = sampleChainAtFraction({ segments: [QUARTER], closed: false }, 0.5)!;
  near(arc.point.x, 3 / Math.sqrt(2));
  near(arc.point.y, 3 / Math.sqrt(2));
  near(arc.tangent.x, -1 / Math.sqrt(2));
  near(arc.tangent.y, 1 / Math.sqrt(2));
  assert.deepEqual(sampleChainAtFraction(line, 0)!.point, { x: 0, y: 0 });
  assert.deepEqual(sampleChainAtFraction(line, 1)!.point, { x: 2, y: 8 });
  assert.equal(sampleChainAtFraction(line, -0.01), null);
  assert.equal(sampleChainAtFraction(line, NaN), null);
  assert.equal(
    sampleChainAtFraction(
      polylineChain([
        { x: 1, y: 1 },
        { x: 1, y: 1 },
      ]),
      0.5,
    ),
    null,
  );
});

test("chain samples refuse disconnected/invalid arcs and ignore zero-length trailing segments", async () => {
  const { sampleChainAtFraction } = await import("./values.js");
  const tail = polylineChain([
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 0 },
  ]);
  assert.deepEqual(sampleChainAtFraction(tail, 1), {
    point: { x: 2, y: 0 },
    tangent: { x: 1, y: 0 },
  });
  assert.equal(
    sampleChainAtFraction(
      {
        segments: [
          { kind: "line", from: { x: 0, y: 0 }, to: { x: 1, y: 0 } },
          { kind: "line", from: { x: 2, y: 0 }, to: { x: 3, y: 0 } },
        ],
        closed: false,
      },
      0.5,
    ),
    null,
  );
  assert.equal(
    sampleChainAtFraction({ segments: [{ ...QUARTER, radius: 7 }], closed: false }, 0.5),
    null,
  );
});
