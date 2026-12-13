// Draw's placement and clip ops over graphics' placement math and the host's polygon kernel.
//
// The first two tests are the defect: `transform` and `mirror` used to compose onto a shape's own
// transform field by field — adding translations and rotations, multiplying scales — which is right only
// for a shape with no transform. Expected values come from the geometry (a reflection across x = 100
// sends [10, 30] to [170, 190]), never from a first run.
//
// Run:  node --import tsx --test src/graph/placement.test.ts

import assert from "node:assert/strict";
import { defaultInputsOf } from "@commandagi/document/graph/registry";
import { test } from "node:test";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";
import type { GraphNode } from "@commandagi/document/graph/types";
import { drawRegistry } from "./ops.js";
import { createDrawCtx, installGeometryKernel, type DrawEvalCtx } from "./context.js";
import { isRaster, isVector, rasterSamples, rasterWidth, rasterHeight, vectorBounds, type Draw2DValue, type VectorValue } from "./values.js";

const KERNEL = registerClipperKernel(builtinGeometryOperators());

function evalOp(type: string, params: Record<string, unknown>, inputs: Record<string, unknown>, ctx: DrawEvalCtx) {
  const def = drawRegistry.get(type)!;
  const node: GraphNode = { id: `${type}_t`, type, inputs: { ...defaultInputsOf(def), ...params } };
  return def.evaluate(node, { ...node.inputs, ...inputs }, ctx) as { out: Draw2DValue };
}
const vec = (v: Draw2DValue): VectorValue => {
  assert.ok(isVector(v), "expected a vector value");
  return v as VectorValue;
};
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const ctxOf = (w = 400, h = 300, geometry = KERNEL) => createDrawCtx({ width: w, height: h, geometry });

test("mirror of a shape that already carries a transform lands where the reflection is", () => {
  const ctx = ctxOf();
  // A 20-wide square authored at the origin and PLACED by its own transform at x = 10: it covers [10, 30].
  const path = evalOp(
    "path",
    {
      subpaths: [{ start: { x: 0, y: 0 }, segs: [{ to: { x: 20, y: 0 } }, { to: { x: 20, y: 20 } }, { to: { x: 0, y: 20 } }], closed: true }],
      transform: { x: 10, y: 0 },
      fill: "#000000",
    },
    {},
    ctx,
  ).out;
  const m = vec(evalOp("mirror", { axis: "x", at: 100 }, { in: path }, ctx).out);
  const b = vectorBounds({ kind: "vector", shapes: [m.shapes[1]!] })!;
  near(b.x, 170);
  near(b.x + b.w, 190);
});

test("a rotation composes onto a PLACED shape: it turns about the page origin, placement included", () => {
  // THE DEFECT, for transform. A 20-wide square authored at the origin and placed at x = 10 by its own
  // transform covers x [10, 30], y [0, 20]. A quarter turn about the page origin sends (x, y) to (-y, x):
  // x [-20, 0], y [10, 30]. Composing field by field (rotation added, translation added) turned the square
  // about its OWN origin and then placed it — x [-10, 10], y [0, 20] — measured against HEAD's ops.ts.
  const ctx = ctxOf();
  const path = evalOp(
    "path",
    {
      subpaths: [{ start: { x: 0, y: 0 }, segs: [{ to: { x: 20, y: 0 } }, { to: { x: 20, y: 20 } }, { to: { x: 0, y: 20 } }], closed: true }],
      transform: { x: 10, y: 0 },
      fill: "#000000",
    },
    {},
    ctx,
  ).out;
  const turned = vectorBounds(vec(evalOp("transform", { rotation: Math.PI / 2 }, { in: path }, ctx).out))!;
  near(turned.x, -20);
  near(turned.x + turned.w, 0);
  near(turned.y, 10);
  near(turned.y + turned.h, 30);
});

test("transform composes onto a rotated shape: the rotation is kept and the whole shape moves by the translation", () => {
  const ctx = ctxOf();
  const rect = evalOp("rect", { x: 0, y: 0, w: 40, h: 20, rotation: Math.PI / 2 }, {}, ctx).out;
  const before = vectorBounds(vec(rect))!;
  const moved = vec(evalOp("transform", { x: 100, y: 0 }, { in: rect }, ctx).out);
  const after = vectorBounds(moved)!;
  near(after.x - before.x, 100);
  near(after.y, before.y);
  near(after.w, before.w, 1e-6);
  near(moved.shapes[0]!.transform!.rotation!, Math.PI / 2);
});

test("a non-uniform scale of a rotated shape is a shear: it goes into the geometry, exactly", () => {
  const ctx = ctxOf();
  // At a QUARTER turn a non-uniform scale is only the swapped scale — fields still hold it.
  const quarter = evalOp("rect", { x: 0, y: 0, w: 40, h: 20, rotation: Math.PI / 2 }, {}, ctx).out;
  const q = vec(evalOp("transform", { scaleX: 2 }, { in: quarter }, ctx).out);
  assert.ok(q.shapes[0]!.transform, "a quarter turn then a stretch is still translate∘rotate∘scale");
  // At an eighth turn it is a genuine shear.
  const rect = evalOp("rect", { x: 0, y: 0, w: 40, h: 20, rotation: Math.PI / 4 }, {}, ctx).out;
  const before = vectorBounds(vec(rect))!;
  const out = vec(evalOp("transform", { scaleX: 2 }, { in: rect }, ctx).out);
  assert.equal(out.shapes[0]!.transform, undefined, "no fields can hold a shear; the control points do");
  const b = vectorBounds(out)!;
  near(b.x, before.x * 2);
  near(b.w, before.w * 2);
  near(b.h, before.h);
});

test("a circular array places its copies around the centre", () => {
  const ctx = ctxOf();
  const rect = evalOp("rect", { x: 90, y: -5, w: 20, h: 10 }, {}, ctx).out; // centred on (100, 0)
  const arr = vec(evalOp("array", { kind: "circular", count: 4, cx: 0, cy: 0 }, { in: rect }, ctx).out);
  assert.equal(arr.shapes.length, 4);
  const centres = arr.shapes.map((s) => {
    const b = vectorBounds({ kind: "vector", shapes: [s] })!;
    return [Math.round(b.x + b.w / 2) + 0, Math.round(b.y + b.h / 2) + 0]; // + 0: no signed zero
  });
  assert.deepEqual(centres, [[100, 0], [0, 100], [-100, 0], [0, -100]]);
});

test("an installed kernel is what a context picks up by default", () => {
  installGeometryKernel(KERNEL);
  assert.equal(createDrawCtx({ width: 1, height: 1 }).geometry, KERNEL);
  installGeometryKernel(null);
  assert.equal(createDrawCtx({ width: 1, height: 1 }).geometry, null);
});

test("clip of RASTER content still masks its pixels: pixels have no outline to intersect", () => {
  const ctx = ctxOf(200, 200, null as never);
  const content = ctx.asRaster(evalOp("rect", { x: 0, y: 0, w: 100, h: 100, fill: "#ff0000" }, {}, ctx).out);
  const mask = evalOp("rect", { x: 50, y: 0, w: 100, h: 100 }, {}, ctx).out;
  const out = evalOp("clip", {}, { content, mask }, ctx).out;
  assert.ok(isRaster(out));
  const d = rasterSamples(out as never);
  const w = rasterWidth(out as never);
  let covered = 0;
  for (let i = 0; i < w * rasterHeight(out as never); i++) covered += d[i * 4 + 3]!;
  near(covered, 50 * 100, 300);
});
