/**
 * The REAL clipper kernel, through `@commandagi/2d-core`' registry — never called directly.
 *
 * Every expected area is a rectangle decomposition or a closed form, and the grid-aligned cases are
 * asserted EXACTLY: integer inputs survive a 1e6 grid without rounding, so an inexact answer there is
 * a defect in the adapter, not quantisation.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Vec2 } from "@commandagi/2d-core/2d/geometry";
import { evaluateGeometry, type GeometryResult } from "@commandagi/2d-core/geometry";
import { builtinGeometryOperators, PORTABLE_ONLY } from "@commandagi/2d-core/geometry/builtin";
import { chainValue, polylineChain, regionValue, type Region, type Ring } from "@commandagi/2d-core/geometry/values";
import { registerClipperKernel } from "./index.js";

const NATIVE = { ...PORTABLE_ONLY, allowNonPortable: true };
const K = registerClipperKernel(builtinGeometryOperators());

const sq = (x: number, y: number, s: number): Ring => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
];
const count = (r: Region): number => r.rings.reduce((t, x) => t + x.length, 0);

function region(op: string, params: Record<string, unknown>, input: Region, policy = NATIVE): Region {
  const out = evaluateGeometry(K, op, params, regionValue(input), { dim: "2D", vertexCount: count(input) }, policy);
  assert.equal(out.kind, "value", JSON.stringify(out));
  return (out as { value: { region: Region } }).value.region;
}
function area(r: Region): number {
  const out = evaluateGeometry(K, "area", {}, regionValue(r), { dim: "2D", vertexCount: count(r) }, PORTABLE_ONLY);
  assert.equal(out.kind, "value", JSON.stringify(out));
  return (out as { value: { value: number } }).value.value;
}
const refusal = (r: GeometryResult): { code: string; detail: string } => r as unknown as { code: string; detail: string };

const A = { rings: [sq(0, 0, 2)] };
const B = { rings: [sq(1, 1, 2)] };

test("boolean: two 2×2 squares overlapping 1×1 — union 7, intersect 1, difference 3, xor 6, exactly", () => {
  assert.equal(area(region("boolean", { op: "union", clip: B }, A)), 7);
  assert.equal(area(region("boolean", { op: "intersect", clip: B }, A)), 1);
  assert.equal(area(region("boolean", { op: "difference", clip: B }, A)), 3);
  assert.equal(area(region("boolean", { op: "xor", clip: B }, A)), 6);
  // An EMPTY clip is an operand: A − ∅ = A, A ∩ ∅ = ∅.
  assert.equal(area(region("boolean", { op: "difference", clip: { rings: [] } }, A)), 4);
  assert.deepEqual(region("boolean", { op: "intersect", clip: { rings: [] } }, A).rings, []);
});

test("a difference that punches a hole yields a hole the area op subtracts — kernel output and measure agree", () => {
  const holed = region("boolean", { op: "difference", clip: { rings: [sq(1, 1, 1)] } }, { rings: [sq(0, 0, 3)] });
  assert.equal(holed.rings.length, 2, "an outer and a hole");
  assert.equal(area(holed), 8);
});

test("a PORTABLE policy refuses even with the kernel registered, and says it is clipper-lib it declined", () => {
  const out = evaluateGeometry(K, "boolean", { op: "union", clip: B }, regionValue(A), { dim: "2D", vertexCount: 4 }, PORTABLE_ONLY);
  assert.equal(out.kind, "refuse");
  assert.match(refusal(out).detail, /polygon-core\/clipper-boolean: is class C \(requires clipper-lib\)/);
});

test("outset / inset: a mitred square grows exactly; a round one by the disk's area; an inset shrinks exactly", () => {
  assert.equal(area(region("outset", { distance: 0.5, join: "miter" }, A)), 9);
  assert.equal(area(region("inset", { distance: 0.5 }, A)), 1, "a square's inset is a square, whatever the join");
  // Round join = Minkowski sum with a disk: 4 + perimeter·d + πd² = 4 + 4 + π/4.
  const round = area(region("outset", { distance: 0.5 }, A));
  const exact = 8 + Math.PI / 4;
  assert.ok(round < exact, `a flattened arc is inside the true one, got ${round}`);
  assert.ok(exact - round <= 0.01 * (8 + Math.PI), `${round} vs ${exact}`);
});

test("inset can SPLIT a region — the reason it is a polygon-kernel op and not a vertex move", () => {
  // Two 2×2 squares joined by a 0.2-wide neck; an inset of 0.2 erases the neck entirely.
  const dumbbell: Ring = [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 0.9 },
    { x: 3, y: 0.9 },
    { x: 3, y: 0 },
    { x: 5, y: 0 },
    { x: 5, y: 2 },
    { x: 3, y: 2 },
    { x: 3, y: 1.1 },
    { x: 2, y: 1.1 },
    { x: 2, y: 2 },
    { x: 0, y: 2 },
  ];
  const out = region("inset", { distance: 0.2, join: "miter" }, { rings: [dumbbell] });
  assert.equal(out.rings.length, 2);
  assert.ok(Math.abs(area(out) - 2 * 1.6 * 1.6) < 1e-9, `${area(out)}`);
});

test("a miter limit clipper would silently clamp is refused by select, naming the range", () => {
  const out = evaluateGeometry(K, "outset", { distance: 1, join: "miter", miterLimit: 1.5 }, regionValue(A), { dim: "2D", vertexCount: 4 }, NATIVE);
  assert.equal(refusal(out).code, "no-admissible-implementation");
  assert.match(refusal(out).detail, /miterLimit=1.5 is outside its valid range \[2, Infinity\]/);
});

test("offset: a self-crossing centreline has ONE admissible implementation, and it is the kernel", () => {
  const bow = chainValue(
    polylineChain([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ]),
  );
  const d = { dim: "1D" as const, vertexCount: 4, closed: false, simple: false };
  const portable = evaluateGeometry(K, "offset", { width: 1 }, bow, d, PORTABLE_ONLY);
  assert.equal(portable.kind, "refuse");
  assert.match(refusal(portable).detail, /graphics\/offset-constant-width: input crosses itself/);
  assert.match(refusal(portable).detail, /clipper-chain-offset: is class C \(requires clipper-lib\)/);

  const ok = evaluateGeometry(K, "offset", { width: 1, join: "miter", cap: "butt" }, bow, d, NATIVE);
  assert.equal(ok.kind, "value", JSON.stringify(ok));
  const r = (ok as { value: { region: Region } }).value.region;
  // Three unit-width strips of lengths 10√2, 10, 10√2, less what they share: bounded, and non-trivial.
  const a = area(region("boolean", { op: "union" }, r));
  assert.ok(a > 20 && a < 10 + 20 * Math.SQRT2, `${a}`);

  const bevel = evaluateGeometry(K, "offset", { width: 1, join: "bevel" }, bow, d, NATIVE);
  assert.equal(refusal(bevel).code, "kernel-cannot-do-this-join");
});

test("the grid is a stated option: every output vertex lands on 1/scale", () => {
  const coarse = registerClipperKernel(builtinGeometryOperators(), { scale: 10 });
  const tri: Ring = [
    { x: 0.123, y: 0.456 },
    { x: 5.678, y: 0.111 },
    { x: 2.222, y: 4.999 },
  ];
  const out = evaluateGeometry(coarse, "boolean", { op: "union" }, regionValue({ rings: [tri] }), { dim: "2D", vertexCount: 3 }, NATIVE);
  const pts = (out as { value: { region: Region } }).value.region.rings.flat() as Vec2[];
  assert.ok(pts.length >= 3);
  for (const p of pts) {
    assert.ok(Math.abs(p.x * 10 - Math.round(p.x * 10)) < 1e-9 && Math.abs(p.y * 10 - Math.round(p.y * 10)) < 1e-9, JSON.stringify(p));
  }
  assert.throws(() => registerClipperKernel(builtinGeometryOperators(), { scale: 0 }), /scale must be positive/);
});

/** Exact distance from `p` to a polyline — the definition of a round offset's boundary, not the kernel. */
function distToPolyline(p: Vec2, pts: readonly Vec2[]): number {
  let d = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    d = Math.min(d, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return d;
}

test("the chain offset honours the op's TOLERANCE: a self-crossing trace at 0.005 mm is within 5 µm of its true outline", () => {
  // The adapter used to be handed a hardcoded 0.01 whatever the caller asked for, so EDA's 0.005 mm could
  // not reach clipper; the round join/cap is flattened by ClipperOffset under the 2.25× correction above.
  const pts = [
    { x: 0, y: 0 },
    { x: 4, y: 4 },
    { x: 4, y: 0 },
    { x: 0, y: 4 },
  ];
  const bow = chainValue(polylineChain(pts));
  const d = { dim: "1D" as const, vertexCount: 4, closed: false, simple: false };
  const vertices: number[] = [];
  for (const tolerance of [0.005, 0.0005]) {
    const out = evaluateGeometry(K, "offset", { width: 0.3, join: "round", cap: "round", tolerance }, bow, d, NATIVE);
    assert.equal(out.kind, "value", JSON.stringify(out));
    const r = region("boolean", { op: "union" }, (out as { value: { region: Region } }).value.region);
    vertices.push(count(r));
    for (const ring of r.rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        for (let k = 0; k < 8; k++) {
          const p = { x: a.x + ((b.x - a.x) * k) / 8, y: a.y + ((b.y - a.y) * k) / 8 };
          const dev = Math.abs(distToPolyline(p, pts) - 0.15);
          assert.ok(dev <= tolerance + 1e-6, `at ${tolerance}: (${p.x}, ${p.y}) is ${dev} off the true outline`);
        }
      }
  }
  assert.ok(vertices[1]! > 2 * vertices[0]!, `${vertices[0]} → ${vertices[1]} vertices is not a response to tolerance`);
});
