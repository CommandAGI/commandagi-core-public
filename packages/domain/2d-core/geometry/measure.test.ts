/**
 * FAMILY 7 — area / centroid / bbox, held to answers derived BY HAND, not read back from this code.
 *
 * Every expected value below is a decomposition into rectangles or a textbook closed form (the annular
 * sector). None of them is the output of `measure.ts` pasted in.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Vec2 } from "../2d/geometry.js";
import { evaluateGeometry, type GeometryResult } from "./index.js";
import { builtinGeometryOperators, PORTABLE_ONLY } from "./builtin.js";
import { ringArea, ringSignedArea } from "./measure.js";
import { chainValue, regionValue, type ArcSegment, type Region, type Ring } from "./values.js";

const R = builtinGeometryOperators();
const near = (a: number, b: number, eps = 1e-12): void =>
  assert.ok(Math.abs(a - b) <= eps, `${a} !== ${b} (within ${eps})`);

const rect = (x: number, y: number, w: number, h: number, ccw = true): Ring => {
  const r: Vec2[] = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  return ccw ? r : r.reverse();
};

function run(op: string, region: Region): GeometryResult {
  const vertexCount = region.rings.reduce((t, r) => t + r.length, 0);
  return evaluateGeometry(R, op, {}, regionValue(region), { dim: "2D", vertexCount }, PORTABLE_ONLY);
}
function scalar(op: string, region: Region): number {
  const out = run(op, region);
  assert.equal(out.kind, "value", JSON.stringify(out));
  return (out as { value: { value: number } }).value.value;
}
function centre(region: Region): Vec2 {
  const out = run("centroid", region);
  assert.equal(out.kind, "value", JSON.stringify(out));
  return (out as unknown as { value: { points: Vec2[] } }).value.points[0]!;
}

const L_SHAPE: Ring = [
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 2, y: 1 },
  { x: 1, y: 1 },
  { x: 1, y: 2 },
  { x: 0, y: 2 },
];

test("ringSignedArea is positive counter-clockwise and negative clockwise", () => {
  assert.equal(ringSignedArea(rect(0, 0, 2, 3)), 6);
  assert.equal(ringSignedArea(rect(0, 0, 2, 3, false)), -6);
  assert.equal(ringArea(rect(0, 0, 2, 3, false)), 6);
  assert.equal(ringSignedArea([{ x: 0, y: 0 }, { x: 1, y: 1 }]), 0, "two points enclose nothing");
});

test("ringSignedArea is exact for a small ring FAR from the origin — it sums about a vertex, not about 0", () => {
  // Every coordinate and every difference here is exactly representable, so the translated sum is
  // exact. Summed about the origin, x_i·y_j is ~1e16 and the 0.25 lives in its last bits.
  const far = rect(1e8, 1e8, 0.5, 0.5);
  assert.equal(ringSignedArea(far), 0.25);
  const originSum =
    far.reduce((t, p, i) => {
      const q = far[(i + 1) % far.length]!;
      return t + p.x * q.y - q.x * p.y;
    }, 0) / 2;
  assert.notEqual(originSum, 0.25, "the naive sum is the failure this guards against — if it is exact, this fixture proves nothing");
});

test("area and centroid of an L: two rectangles, (2 @ (1, ½)) + (1 @ (½, 1½))", () => {
  near(scalar("area", { rings: [L_SHAPE] }), 3);
  const c = centre({ rings: [L_SHAPE] });
  near(c.x, 5 / 6);
  near(c.y, 5 / 6);
  // Winding does not change what a single ring covers.
  near(scalar("area", { rings: [[...L_SHAPE].reverse()] }), 3);
});

test("a hole wound the other way is subtracted, and moves the centroid away from it", () => {
  const region = { rings: [rect(0, 0, 4, 4), rect(0.5, 0.5, 1, 1, false)] };
  near(scalar("area", region), 15);
  const c = centre(region);
  // (16·2 − 1·1) / 15 on both axes.
  near(c.x, 31 / 15);
  near(c.y, 31 / 15);
  // The same, with the outer wound clockwise and the hole counter-clockwise: the rule is RELATIVE.
  near(scalar("area", { rings: [rect(0, 0, 4, 4, false), rect(0.5, 0.5, 1, 1)] }), 15);
});

test("two disjoint squares wound opposite ways cover 2 — the |Σ signed| one-liner says 0", () => {
  const region = { rings: [rect(0, 0, 1, 1), rect(5, 0, 1, 1, false)] };
  near(scalar("area", region), 2);
  const c = centre(region);
  near(c.x, 3);
  near(c.y, 0.5);
  near(Math.abs(region.rings.reduce((t, r) => t + ringSignedArea(r), 0)), 0);
});

test("a SAME-wound ring inside another is not a hole under the nonzero rule (winding 2 is inside)", () => {
  near(scalar("area", { rings: [rect(0, 0, 4, 4), rect(1, 1, 2, 2)] }), 16);
});

test("an island inside a hole is counted again: 100 − 36 + 4", () => {
  const region = { rings: [rect(0, 0, 10, 10), rect(2, 2, 6, 6, false), rect(4, 4, 2, 2)] };
  near(scalar("area", region), 68);
  const c = centre(region);
  near(c.x, 5, 1e-12);
  near(c.y, 5, 1e-12);
});

test("a hole touching its outer at a vertex is still a hole", () => {
  // The hole's corner sits ON the outer's boundary; containment must be decided by a vertex clear of it.
  near(scalar("area", { rings: [rect(0, 0, 4, 4), rect(0, 0, 1, 1, false)] }), 15);
});

test("crossing boundaries are REFUSED, not measured", () => {
  const out = run("area", { rings: [rect(0, 0, 2, 2), rect(1, 1, 2, 2)] });
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "region-crosses-itself");
  assert.match((out as { detail: string }).detail, /boolean/);
  const bow: Ring = [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  assert.equal((run("centroid", { rings: [bow] }) as { code: string }).code, "region-crosses-itself");
});

test("an empty region has area 0, and no centroid and no bounds — never the origin", () => {
  near(scalar("area", { rings: [] }), 0);
  assert.equal((run("centroid", { rings: [] }) as { code: string }).code, "zero-area");
  assert.equal((run("bbox", { rings: [] }) as { code: string }).code, "empty-region");
});

test("bbox is the enclosing rectangle, as a 2D region that composes with the other region ops", () => {
  const out = run("bbox", { rings: [L_SHAPE, rect(-1, 3, 0.5, 0.5)] });
  assert.equal(out.kind, "value");
  const box = (out as { value: { dim: string; region: Region } }).value;
  assert.equal(box.dim, "2D");
  assert.deepEqual(box.region.rings, [
    [
      { x: -1, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 3.5 },
      { x: -1, y: 3.5 },
    ],
  ]);
  near(scalar("area", box.region), 3 * 3.5);
});

test("the ladder composes: offset a quarter-arc centreline, and its area is the annular sector's", () => {
  // Centreline: radius 10, 90°. Width 2, butt caps. The outline is an annular sector of radii 9 and
  // 11: area = θ/2 · (11² − 9²) = π/4 · 40 = 10π — a closed form that is not this code. The region
  // is flattened within the offset's declared 0.01, so the bound is tolerance × perimeter.
  const arc: ArcSegment = {
    kind: "arc",
    from: { x: 10, y: 0 },
    to: { x: 0, y: 10 },
    center: { x: 0, y: 0 },
    radius: 10,
    ccw: true,
  };
  const region = evaluateGeometry(
    R,
    "offset",
    { width: 2, cap: "butt" },
    chainValue({ segments: [arc], closed: false }),
    { dim: "1D", vertexCount: 2, closed: false, simple: true },
    PORTABLE_ONLY,
  );
  assert.equal(region.kind, "value", JSON.stringify(region));
  const perimeter = (Math.PI / 2) * (9 + 11) + 2 * 2;
  const a = scalar("area", (region as { value: { region: Region } }).value.region);
  near(a, 10 * Math.PI, 0.01 * perimeter);
  // And it is not trivially satisfied: the flattened outline is INSIDE the true one, so it is short.
  assert.ok(a < 10 * Math.PI, `a chord-flattened sector is smaller than the true one, got ${a}`);
  // Centroid of an annular sector of half-angle α about its bisector: (2/3)(r2³−r1³)/(r2²−r1²)·sin α/α.
  const alpha = Math.PI / 4;
  const d = ((2 / 3) * (11 ** 3 - 9 ** 3)) / (11 ** 2 - 9 ** 2) * (Math.sin(alpha) / alpha);
  const c = centre((region as { value: { region: Region } }).value.region);
  near(c.x, d * Math.cos(alpha), 0.01);
  near(c.y, d * Math.sin(alpha), 0.01);
});
