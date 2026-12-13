/**
 * THE CLASS-C SEAMS — `boolean`, `inset`, `outset`, and `offset`'s kernel — without a kernel.
 *
 * What a PORTABLE build must do is refuse, NAMING what it is missing. The real clipper kernel is
 * exercised in `packages/kernels/polygon-core` and through app-eda; here the adapters are stubs that record
 * what they were handed, because the claims under test are about the SEAM: the sign of a distance,
 * the difference between an absent operand and an empty one, and a style the kernel cannot draw.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateGeometry } from "./index.js";
import { builtinGeometryOperators, PORTABLE_ONLY } from "./builtin.js";
import { externalBooleanImplementation } from "./boolean.js";
import { externalRegionOffsetImplementation, type RegionOffsetStyle } from "./inset.js";
import { externalOffsetImplementation, type ChainOffsetStyle } from "./offset.js";
import { chainValue, polylineChain, regionValue, type Ring } from "./values.js";

const SQUARE: Ring = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];
const REGION = regionValue({ rings: [SQUARE] });
const D2 = { dim: "2D" as const, vertexCount: 4 };
const NATIVE = { ...PORTABLE_ONLY, allowNonPortable: true };
const detail = (r: unknown): string => (r as { detail: string }).detail;
const code = (r: unknown): string => (r as { code: string }).code;

test("a PORTABLE build with no kernel refuses boolean, inset and outset — and names the adapter it needs", () => {
  const r = builtinGeometryOperators();
  for (const [op, params, adapter] of [
    ["boolean", { op: "union" }, /PolygonBooleanAdapter/],
    ["inset", { distance: 0.1 }, /RegionOffsetAdapter/],
    ["outset", { distance: 0.1 }, /RegionOffsetAdapter/],
  ] as const) {
    const out = evaluateGeometry(r, op, params, REGION, D2, PORTABLE_ONLY);
    assert.equal(out.kind, "refuse", op);
    assert.equal(code(out), "no-admissible-implementation");
    assert.match(detail(out), /no implementation is registered/);
    assert.match(detail(out), adapter, `${op}'s refusal must say what to inject`);
    // Allowing non-portable code does not conjure a kernel that was never registered.
    assert.equal(evaluateGeometry(r, op, params, REGION, D2, NATIVE).kind, "refuse");
  }
});

test("with a kernel REGISTERED, a portable-only policy still refuses — naming what the kernel requires", () => {
  const r = builtinGeometryOperators();
  const adapter = {
    id: "stub/offsetter",
    version: "1",
    requires: ["a polygon kernel"],
    offsetRegion: (rings: readonly Ring[]) => rings.map((x) => [...x]),
  };
  r.register(externalRegionOffsetImplementation(adapter, "inset"));
  const out = evaluateGeometry(r, "inset", { distance: 0.1 }, REGION, D2, PORTABLE_ONLY);
  assert.equal(code(out), "no-admissible-implementation");
  assert.match(detail(out), /stub\/offsetter#inset: is class C \(requires a polygon kernel\)/);
});

test("inset and outset own the SIGN: the kernel gets −d and +d, and a negative distance is refused", () => {
  const r = builtinGeometryOperators();
  const calls: Array<{ delta: number; style: RegionOffsetStyle }> = [];
  const adapter = {
    id: "stub/offsetter",
    version: "1",
    requires: ["a polygon kernel"],
    offsetRegion: (rings: readonly Ring[], delta: number, style: RegionOffsetStyle) => (
      calls.push({ delta, style }), rings.map((x) => [...x])
    ),
    paramRanges: { miterLimit: [2, Number.POSITIVE_INFINITY] as [number, number] },
  };
  r.register(externalRegionOffsetImplementation(adapter, "inset"));
  r.register(externalRegionOffsetImplementation(adapter, "outset"));

  assert.equal(evaluateGeometry(r, "inset", { distance: 0.25 }, REGION, D2, NATIVE).kind, "value");
  assert.equal(evaluateGeometry(r, "outset", { distance: 2, join: "miter" }, REGION, D2, NATIVE).kind, "value");
  assert.deepEqual(calls, [
    { delta: -0.25, style: { join: "round", miterLimit: 2, tolerance: 0.01 } },
    { delta: 2, style: { join: "miter", miterLimit: 2, tolerance: 0.01 } },
  ]);

  const neg = evaluateGeometry(r, "outset", { distance: -1 }, REGION, D2, NATIVE);
  assert.equal(code(neg), "invalid-parameter");
  assert.match(detail(neg), /the direction is the operator's/);
  assert.equal(code(evaluateGeometry(r, "inset", { distance: 1, join: "bevel" }, REGION, D2, NATIVE)), "invalid-parameter");

  // A miter limit the kernel would silently clamp is refused by `select`, naming the range.
  const clamped = evaluateGeometry(r, "inset", { distance: 1, miterLimit: 1.5 }, REGION, D2, NATIVE);
  assert.equal(code(clamped), "no-admissible-implementation");
  assert.match(detail(clamped), /miterLimit=1.5 is outside its valid range \[2, Infinity\]/);
  assert.equal(calls.length, 2, "a refused call never reached the kernel");
});

test("boolean: an ABSENT clip is refused, an EMPTY clip is an operand, a malformed one is refused", () => {
  const r = builtinGeometryOperators();
  const seen: Array<[string, number]> = [];
  r.register(
    externalBooleanImplementation({
      id: "stub/boolean",
      version: "1",
      requires: ["a polygon kernel"],
      union: (s, c) => (seen.push(["union", c.length]), [...s]),
      difference: (s, c) => (seen.push(["difference", c.length]), [...s]),
      intersect: (_s, c) => (seen.push(["intersect", c.length]), []),
    }),
  );
  const empty = { rings: [] };
  assert.equal(evaluateGeometry(r, "boolean", { op: "difference", clip: empty }, REGION, D2, NATIVE).kind, "value");
  assert.equal(evaluateGeometry(r, "boolean", { op: "intersect", clip: empty }, REGION, D2, NATIVE).kind, "value");
  assert.equal(evaluateGeometry(r, "boolean", { op: "union" }, REGION, D2, NATIVE).kind, "value");
  assert.deepEqual(seen, [
    ["difference", 0],
    ["intersect", 0],
    ["union", 0],
  ]);
  assert.equal(code(evaluateGeometry(r, "boolean", { op: "intersect" }, REGION, D2, NATIVE)), "missing-clip");
  assert.equal(
    code(evaluateGeometry(r, "boolean", { op: "difference", clip: [SQUARE] }, REGION, D2, NATIVE)),
    "invalid-parameter",
    "a bare ring list is not a region — the shape is { rings }",
  );
});

test("offset's kernel is handed the whole style, and a join it cannot draw is refused, not substituted", () => {
  const r = builtinGeometryOperators();
  const styles: ChainOffsetStyle[] = [];
  r.register(
    externalOffsetImplementation({
      id: "stub/stroker",
      version: "1",
      requires: ["a polygon kernel"],
      joins: ["miter", "round"],
      strokeToRegion: (_p, width, style) => (
        styles.push(style),
        [
          [
            { x: 0, y: 0 },
            { x: width, y: 0 },
            { x: width, y: width },
          ],
        ]
      ),
    }),
  );
  // A self-crossing centreline: only the class-C implementation is admissible for it.
  const bow = chainValue(
    polylineChain([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ]),
  );
  const d = { dim: "1D" as const, vertexCount: 4, closed: false, simple: false };
  const ok = evaluateGeometry(r, "offset", { width: 1, join: "round", cap: "round" }, bow, d, NATIVE);
  assert.equal(ok.kind, "value", JSON.stringify(ok));
  assert.deepEqual(styles, [{ join: "round", cap: "round", miterLimit: 4, tolerance: 0.01, closed: false }]);

  const bevel = evaluateGeometry(r, "offset", { width: 1, join: "bevel" }, bow, d, NATIVE);
  assert.equal(code(bevel), "kernel-cannot-do-this-join");
  assert.match(detail(bevel), /miter\/round joins, not bevel/);
  assert.equal(styles.length, 1);
});
