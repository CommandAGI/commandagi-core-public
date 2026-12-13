// The graph's polygon ops, evaluated as a `.draw.tsx` declares them: `<compound>`, `<offset>` and `<clip>`.
// Expected values come from the geometry (the area of a lens of two circles, a square grown by its distance),
// never from a first run. The pixels are drawn by the same scene compile the editor and the export use. A compound is
// also made the way the editor makes one (Pathfinder on two shapes of a layer), its operands moved and changed live,
// and expanded into one path.
//
// Run:  node --import tsx --test src/graph/pathfinder.test.ts

import assert from "node:assert/strict";
import { defaultInputsOf } from "@commandagi/document/graph/registry";
import { test } from "node:test";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";
import type { GraphNode } from "@commandagi/document/graph/types";
import { drawRegistry } from "./ops.js";
import { createDrawCtx, installGeometryKernel, type DrawEvalCtx } from "./context.js";
import { createDrawGraph, ellipseParams, evaluateDrawGraph, nodeValue, rectParams } from "./document.js";
import { setLiterals } from "@commandagi/document/graph/mutate";
import { addShape, compoundParts, expandCompound, layerChildIds, makeCompound, listLayers, normalizeLayers, snapshotParams, transformSubtree, translateAff } from "../ui/graphdoc.js";
import type { OpGraph } from "@commandagi/document/graph/types";
import { isVector, rasterSamples, rasterWidth, vectorBounds, type Draw2DValue, type RasterValue, type VectorValue } from "./values.js";
import { COMPOUND_OP, FIT, flatten, hitsShape } from "../ui/pathops.js";
import type { SubPath } from "../types.js";

const KERNEL = registerClipperKernel(builtinGeometryOperators());
const ctxOf = (geometry: typeof KERNEL | null = KERNEL): DrawEvalCtx => createDrawCtx({ width: 200, height: 200, geometry });

function evalOp(type: string, params: Record<string, unknown>, inputs: Record<string, unknown>, ctx: DrawEvalCtx): Draw2DValue {
  const def = drawRegistry.get(type)!;
  const node: GraphNode = { id: `${type}_t`, type, inputs: { ...defaultInputsOf(def), ...params } };
  const ins: Record<string, unknown> = { ...node.inputs };
  for (const [k, v] of Object.entries(inputs)) {
    if (Array.isArray(v))
      v.forEach((x, i) => {
        node.inputs[`${k}.${i + 1}`] = { wire: { node: `${k}${i}`, port: "out" } };
        ins[`${k}.${i + 1}`] = x;
      });
    else ins[k] = v;
  }
  return (def.evaluate(node, ins, ctx) as { out: Draw2DValue }).out;
}
const vec = (v: Draw2DValue): VectorValue => {
  assert.ok(isVector(v), "expected a vector value");
  return v;
};
const circle = (cx: number, cy: number, r: number, fill: string, ctx: DrawEvalCtx) =>
  evalOp("ellipse", { cx, cy, rx: r, ry: r, fill }, {}, ctx);
/** The area of subpaths (nonzero, as the kernel winds them: holes against their outline). */
function area(subpaths: readonly SubPath[]): number {
  return Math.abs(
    subpaths.reduce((t, sp) => {
      const p = flatten(sp, 0.01);
      let a = 0;
      for (let i = 0; i < p.length; i++) a += p[i]!.x * p[(i + 1) % p.length]!.y - p[(i + 1) % p.length]!.x * p[i]!.y;
      return t + a / 2;
    }, 0),
  );
}
const alphaAt = (r: RasterValue, x: number, y: number) => rasterSamples(r)[(y * rasterWidth(r) + x) * 4 + 3]!;

test("<compound op=minus> of two circles is a crescent: the first circle less the lens, as a few cubics, in the first circle's paint", () => {
  const ctx = ctxOf();
  const a = circle(100, 100, 50, "#ff0000", ctx);
  const b = circle(150, 100, 50, "#0000ff", ctx);
  const out = vec(evalOp("compound", { op: "minus" }, { children: [a, b] }, ctx));
  assert.equal(out.shapes.length, 1);
  // Two circles of radius r with centres r apart overlap in a lens of r²(2π/3 − √3/2).
  const r = 50, lens = r * r * ((2 * Math.PI) / 3 - Math.sqrt(3) / 2);
  const got = area(out.shapes[0]!.subpaths);
  assert.ok(Math.abs(got - (Math.PI * r * r - lens)) < 15, `crescent area ${got}`);
  const segs = out.shapes[0]!.subpaths.flatMap((sp) => sp.segs);
  assert.ok(segs.length <= 16 && segs.every((g) => g.c1 && g.c2), `the curves are kept: ${segs.length} segments`);
  assert.deepEqual(out.shapes[0]!.fill, { kind: "solid", color: "#ff0000" });
});

test("<compound> unite, intersect and exclude take the front shape's paint and the exact areas; its own paint wins", () => {
  const ctx = ctxOf();
  const a = evalOp("rect", { x: 0, y: 0, w: 100, h: 100, fill: "#ff0000" }, {}, ctx);
  const b = evalOp("rect", { x: 50, y: 50, w: 100, h: 100, fill: "#0000ff", strokeColor: "#00ff00", strokeWidth: 3 }, {}, ctx);
  const of = (op: string, own: Record<string, unknown> = {}) => vec(evalOp("compound", { op, ...own }, { children: [a, b] }, ctx)).shapes[0]!;
  const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-6, `${x} ≉ ${y}`);
  near(area(of("unite").subpaths), 17500);
  near(area(of("intersect").subpaths), 2500);
  near(area(of("exclude").subpaths), 15000);
  near(area(of("minus").subpaths), 7500);
  assert.deepEqual(of("unite").fill, { kind: "solid", color: "#0000ff" });
  assert.equal(of("unite").stroke?.width, 3, "the stroke comes with the paint");
  const own = of("unite", { fill: "#123456", strokeColor: "#654321", strokeWidth: 0 });
  assert.deepEqual(own.fill, { kind: "solid", color: "#123456" });
  assert.equal(own.stroke, undefined, "a stroke width of 0 is no stroke");
  assert.throws(() => of("union"), /compound\.op is unite, minus, intersect or exclude, not "union"/);
});

test("<compound> refuses pixels, text and a build with no kernel, by name", () => {
  const ctx = ctxOf();
  const a = evalOp("rect", { x: 0, y: 0, w: 100, h: 100 }, {}, ctx);
  const words = evalOp("text", { text: "Hi" }, {}, ctx);
  assert.throws(() => evalOp("compound", {}, { children: [a, ctx.asRaster(a)] }, ctx), /pixels have no outline/);
  assert.throws(() => evalOp("compound", {}, { children: [a, words] }, ctx), /text run/);
  assert.throws(() => evalOp("compound", {}, { children: [a, a] }, ctxOf(null)), /installGeometryKernel/);
});

// A drawing with two overlapping squares on one layer, as the rectangle tool draws them: A (back, red) at 0,0 and
// B (front, blue) at 50,50, each 100 px.
function twoSquares(): { g: OpGraph; layer: string; a: string; b: string } {
  let g = normalizeLayers(createDrawGraph({ id: "draw:compound", width: 300, height: 300 }));
  const layer = listLayers(g)[0]!.id;
  const a = addShape(g, layer, "rect", rectParams(0, 0, 100, 100, { fill: "#ff0000" }), { x: 60, y: 60 });
  const b = addShape(a.graph, layer, "rect", rectParams(50, 50, 100, 100, { fill: "#0000ff" }), { x: 60, y: 60 });
  g = b.graph;
  return { g, layer, a: a.id, b: b.id };
}
const drawn = (g: OpGraph, id: string) => {
  const v = nodeValue(evaluateDrawGraph(g), id);
  assert.ok(v && isVector(v), `${id} draws a vector`);
  return v.shapes;
};

test("Pathfinder on live operands: each operation is a compound that holds both squares, and moving one changes the result", (t) => {
  installGeometryKernel(KERNEL);
  t.after(() => installGeometryKernel(null));
  // Each operation, its area with B at 50,50, and its area once B moves 50 px right (overlap 50 × 50 → 0 × 50).
  const cases = [
    ["unite", 17500, 20000, "#0000ff"],
    ["minusFront", 7500, 10000, "#ff0000"],
    ["intersect", 2500, 0, "#0000ff"],
    ["exclude", 15000, 20000, "#0000ff"],
  ] as const;
  for (const [op, before, after, color] of cases) {
    const { g: g0, layer, a, b } = twoSquares();
    const made = makeCompound(g0, [b, a], COMPOUND_OP[op]);
    assert.ok(made, op);
    const g = made.graph;
    assert.deepEqual(layerChildIds(g, layer), [made.id], `${op}: the compound takes the squares' place on the layer`);
    assert.deepEqual(compoundParts(g, made.id), [a, b], `${op}: it holds both squares, back to front`);
    const shapes = drawn(g, made.id);
    assert.ok(Math.abs(area(shapes.flatMap((s) => s.subpaths)) - before) < 1e-6, `${op}: ${area(shapes.flatMap((s) => s.subpaths))}`);
    if (shapes.length) assert.deepEqual(shapes[0]!.fill, { kind: "solid", color }, `${op}: the kept square's paint`);
    // B is still its own node: moving it is an edit of B, and the compound draws the new result.
    const moved = transformSubtree(g, b, translateAff(50, 0), snapshotParams(g, b));
    assert.equal(moved.nodes[b]!.inputs.x, 100);
    assert.ok(Math.abs(area(drawn(moved, made.id).flatMap((s) => s.subpaths)) - after) < 1e-6, `${op} after the move`);
  }
});

test("a compound's operation and its operands' size change live; Expand makes it the one path it draws", (t) => {
  installGeometryKernel(KERNEL);
  t.after(() => installGeometryKernel(null));
  const { g: g0, layer, a, b } = twoSquares();
  const made = makeCompound(g0, [a, b], "unite")!;
  let g = setLiterals(made.graph, made.id, { op: "intersect" });
  assert.ok(Math.abs(area(drawn(g, made.id)[0]!.subpaths) - 2500) < 1e-6);
  g = setLiterals(g, a, { w: 150, h: 150 });
  assert.ok(Math.abs(area(drawn(g, made.id)[0]!.subpaths) - 100 * 100) < 1e-6, "A now covers B whole");
  // Expand: one path with the result's outline and the kept square's paint; the operands go.
  const ex = expandCompound(g, evaluateDrawGraph(g), made.id);
  assert.ok(ex);
  assert.equal(ex.graph.nodes[ex.id]!.type, "path");
  assert.equal(ex.graph.nodes[a], undefined);
  assert.equal(ex.graph.nodes[b], undefined);
  assert.deepEqual(layerChildIds(ex.graph, layer), [ex.id]);
  assert.equal(ex.graph.nodes[ex.id]!.inputs.fill, "#0000ff");
  assert.ok(Math.abs(area(drawn(ex.graph, ex.id)[0]!.subpaths) - 100 * 100) < 1e-6);
  const circle = addShape(g, layer, "ellipse", ellipseParams(100, 100, 50, 50, { fill: "#00ff00" }), { x: 60, y: 60 });
  assert.equal(expandCompound(circle.graph, evaluateDrawGraph(circle.graph), circle.id), null, "only a compound expands");
  assert.equal(makeCompound(g0, [a], "unite"), null, "a compound holds two or more shapes");
});

test("<offset> grows a square by its distance on every side (miter) and rounds its corners (round)", () => {
  const ctx = ctxOf();
  const sq = evalOp("rect", { x: 60, y: 60, w: 40, h: 40, fill: "#123456" }, {}, ctx);
  const miter = vec(evalOp("offset", { delta: 8 }, { in: sq }, ctx)).shapes[0]!;
  assert.ok(Math.abs(area(miter.subpaths) - 56 * 56) < 1, `miter ${area(miter.subpaths)}`);
  const b = vectorBounds({ kind: "vector", shapes: [miter] })!;
  assert.deepEqual([b.x, b.y, b.w, b.h].map((v) => Math.round(v * 1000) / 1000), [52, 52, 56, 56]);
  const round = vec(evalOp("offset", { delta: 8, join: "round" }, { in: sq }, ctx)).shapes[0]!;
  // A square grown with round joins: the square, four strips and a whole circle of the distance at the corners, within
  // the curve fit's tolerance (FIT px) along its outline.
  const perimeter = 4 * 40 + 2 * Math.PI * 8;
  assert.ok(Math.abs(area(round.subpaths) - (40 * 40 + 4 * 40 * 8 + Math.PI * 64)) < perimeter * FIT, `round ${area(round.subpaths)}`);
  assert.ok(round.subpaths[0]!.segs.some((g) => g.c1 && g.c2), "the round corners are curves");
  const inset = vec(evalOp("offset", { delta: -5 }, { in: sq }, ctx)).shapes[0]!;
  assert.ok(Math.abs(area(inset.subpaths) - 30 * 30) < 1);
  assert.deepEqual(miter.fill, { kind: "solid", color: "#123456" }, "each shape keeps its paint");
});

test("<clip> is a clipping mask: a stroked path and a text run are kept whole and drawn only inside the mask's outline", () => {
  const ctx = ctxOf();
  const line = evalOp("path", { subpaths: [{ start: { x: 0, y: 100 }, segs: [{ to: { x: 200, y: 100 } }] }], fill: null, strokeColor: "#000000", strokeWidth: 10 }, {}, ctx);
  const words = evalOp("text", { text: "WWWWWWWW", x: 0, y: 20, size: 40 }, {}, ctx);
  // The mask is unpainted: its outline clips all the same, and it is not drawn.
  const mask = evalOp("rect", { x: 50, y: 0, w: 100, h: 200, fill: "none", strokeColor: "#ff0000", strokeWidth: 4 }, {}, ctx);
  const content = vec(line).shapes.concat(vec(words).shapes);
  const out = vec(evalOp("clip", {}, { content: { kind: "vector", shapes: content }, mask }, ctx));
  assert.equal(out.shapes.length, 2);
  assert.ok(out.shapes[0]!.stroke && out.shapes[1]!.text, "the stroke and the text are kept as they are");
  const px = ctx.asRaster(out);
  assert.ok(alphaAt(px, 100, 100) > 0.99, "the stroke is drawn inside");
  assert.equal(alphaAt(px, 20, 100), 0, "and not outside");
  assert.equal(alphaAt(px, 52, 150), 0, "the mask's own stroke is not drawn");
  let textInside = 0, textOutside = 0;
  for (let y = 20; y < 60; y++)
    for (let x = 0; x < 200; x++) (x >= 50 && x < 150 ? (textInside += alphaAt(px, x, y)) : (textOutside += alphaAt(px, x, y)));
  assert.ok(textInside > 50 && textOutside === 0, `the text is cut at the mask (${textInside} in, ${textOutside} out)`);
  const b = vectorBounds(out)!;
  assert.ok(b.x >= 50 - 1e-9 && b.x + b.w <= 150 + 1e-9, "the box is the clipped box");
  assert.equal(hitsShape(out.shapes[0]!, { x: 20, y: 100 }, 2), false, "a click outside the mask misses");
  assert.equal(hitsShape(out.shapes[0]!, { x: 100, y: 100 }, 2), true);
});

test("a clipped shape moved by <transform> takes its mask with it; an empty mask clips everything away", () => {
  const ctx = ctxOf();
  const sq = evalOp("rect", { x: 0, y: 0, w: 100, h: 100, fill: "#000000" }, {}, ctx);
  const mask = circle(50, 50, 20, "#ffffff", ctx);
  const clipped = evalOp("clip", {}, { content: sq, mask }, ctx);
  const moved = vec(evalOp("transform", { x: 60, y: 0 }, { in: clipped }, ctx));
  const px = ctx.asRaster(moved);
  assert.ok(alphaAt(px, 110, 50) > 0.99, "the moved mask's centre is drawn");
  assert.equal(alphaAt(px, 50, 50), 0, "the mask's old place is not");
  assert.deepEqual(vec(evalOp("clip", {}, { content: sq, mask: { kind: "vector", shapes: [] } }, ctx)).shapes, []);
  // One mask shape needs no kernel; several are united through it.
  assert.equal(vec(evalOp("clip", {}, { content: sq, mask }, ctxOf(null))).shapes.length, 1);
  assert.throws(() => evalOp("clip", {}, { content: sq, mask: { kind: "vector", shapes: [...vec(mask).shapes, ...vec(mask).shapes] } }, ctxOf(null)), /installGeometryKernel/);
});
