// Draw 2D op-graph — the SUBSTANTIVE correctness suite for the PURE core (no DOM/canvas). Each node op is
// exercised against hand-verifiable geometry/pixels: shapes produce the right vector paths (boolean, offset and
// clip are in ./pathfinder.test.ts); transform/array/mirror produce the right counts + positions; stroke/fill set the right style; raster filters transform a
// tiny known raster correctly; the terminal composite stacks layers in order with correct alpha; an eraser
// brush layer cuts a hole in the composited scene (the headless-fidelity fix).
//
// Run:  cd deployments/platform/cloudflare/api-worker && node --import tsx --test ../../../../packages/applets/draw/src/graph/graph2d.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { drawRegistry } from "./ops.js";
import { createDrawCtx, type DrawEvalCtx } from "./context.js";
import {
  createDrawGraph,
  addDrawNode,
  appendLayer,
  evaluateDrawGraph,
  layerNodeIds,
  compositeId,
  brushStrokeParams,
  rectParams,
} from "./document.js";
import {
  blankRaster,
  isVector,
  isRaster,
  vectorBounds,
  rasterHeight,
  rasterSamples,
  rasterWidth,
  type RasterValue,
  type VectorValue,
  type Draw2DValue,
} from "./values.js";
import type { GraphNode } from "@commandagi/document/graph/types";
import type { Paint } from "../types.js";

import { literals } from "@commandagi/document/graph";

test("new drawing nodes use the spec, preserve optional inputs, and own their nested defaults", () => {
  const blank = createDrawGraph({ width: 8, height: 8 });
  for (const def of drawRegistry.list()) {
    if (!def.inputSpec) continue;
    assert.equal(def.defaultInputs, undefined, `${def.type} has one declaration`);
    const added = addDrawNode(blank, def.type);
    for (const [key, spec] of Object.entries(def.inputSpec)) {
      if (spec.optional || spec.absent) assert.equal(key in added.graph.nodes[added.id]!.inputs, false);
      else assert.deepEqual(added.graph.nodes[added.id]!.inputs[key], spec.default);
    }
  }
  const first = addDrawNode(blank, "brush-stroke");
  const second = addDrawNode(first.graph, "brush-stroke");
  const points = first.graph.nodes[first.id]!.inputs.points as Array<{ x: number; y: number }>;
  points.push({ x: 1, y: 2 }, { x: 5, y: 2 });
  assert.deepEqual(second.graph.nodes[second.id]!.inputs.points, []);
  assert.deepEqual(drawRegistry.get("brush-stroke")!.inputSpec!.points!.default, []);
  const result = evaluateDrawGraph(second.graph);
  assert.deepEqual(result.errors, {});
  const stroke = result.outputs[first.id]!.out as VectorValue;
  assert.equal(stroke.shapes[0]!.stroke!.width, 8);
  assert.equal(stroke.shapes[0]!.stroke!.brush!.spacing, 0.35);

  const image = addDrawNode(blank, "image");
  const pixels = blankRaster(2, 3);
  const imageResult = evaluateDrawGraph(image.graph, { rasters: { [image.id]: pixels } });
  assert.equal(rasterWidth(imageResult.outputs[image.id]!.out as RasterValue), 2);
  assert.equal(rasterHeight(imageResult.outputs[image.id]!.out as RasterValue), 3);
});
// ── helpers ────────────────────────────────────────────────────────────────────────────────────────────
function ctxOf(w: number, h: number, rasters?: Record<string, RasterValue>): DrawEvalCtx {
  return createDrawCtx({ width: w, height: h, scale: 1, rasters });
}
function node(type: string, params: Record<string, unknown> = {}): GraphNode {
  return { id: type, type, inputs: params };
}
function evalOp(
  type: string,
  params: Record<string, unknown>,
  resolved: Record<string, unknown>,
  ctx: DrawEvalCtx,
): Record<string, unknown> {
  const def = drawRegistry.get(type);
  assert.ok(def, `op "${type}" is registered`);
  // A list on a channel set arrives as its channels `set.1 … set.N`, each one wired port.
  const n = node(type, params);
  const ins: Record<string, unknown> = { ...params };
  for (const [k, v] of Object.entries(resolved)) {
    if (Array.isArray(v) && def!.variadic?.some((set) => set.id === k)) {
      v.forEach((x, i) => {
        n.inputs[`${k}.${i + 1}`] = { wire: { node: `${k}${i}`, port: "out" } };
        ins[`${k}.${i + 1}`] = x;
      });
    } else ins[k] = v;
  }
  return def!.evaluate(n, ins, ctx);
}
function asVectorOut(out: Record<string, unknown>): VectorValue {
  const v = out.out as Draw2DValue;
  assert.ok(isVector(v), "output is a vector");
  return v as VectorValue;
}
function asRasterOut(out: Record<string, unknown>): RasterValue {
  const v = out.out as Draw2DValue;
  assert.ok(isRaster(v), "output is a raster");
  return v as RasterValue;
}
// NOTE ON UNITS. Draw's raster values are now float `Surface2D`s in 0..1 (the byte coupling is gone —
// see `./values.ts`). Every assertion below is still written in the 0..255 the ops' PARAMETERS use, so
// these accessors scale on read. That keeps each assertion stating the same fact about the picture
// rather than a fact about the storage format, which is the point of the descriptor being a request.
/** Approximate filled AREA in px² = Σ alpha (partial-coverage edge pixels sum to the true area). */
function coverage(r: RasterValue): number {
  const d = rasterSamples(r);
  let s = 0;
  for (let i = 0; i < rasterWidth(r) * rasterHeight(r); i++) s += d[i * 4 + 3]!;
  return s;
}
function alphaAt(r: RasterValue, x: number, y: number): number {
  return rasterSamples(r)[(y * rasterWidth(r) + x) * 4 + 3]! * 255;
}
function rgbaAt(r: RasterValue, x: number, y: number): [number, number, number, number] {
  const d = rasterSamples(r);
  const i = (y * rasterWidth(r) + x) * 4;
  // Rounded, because these assertions are byte-level facts about the PICTURE and a float32 lane cannot
  // hold 200/255 exactly — `200.00000327825546` is the storage format, not a difference in the image.
  const b = (v: number): number => Math.round(v * 255 * 1e6) / 1e6;
  return [
    Math.round(b(d[i]!)),
    Math.round(b(d[i + 1]!)),
    Math.round(b(d[i + 2]!)),
    Math.round(b(d[i + 3]!)),
  ];
}
/** Coverage-weighted centroid (device px) of a rasterized value. */
function centroidOf(r: RasterValue): { x: number; y: number; mass: number } {
  let sx = 0;
  let sy = 0;
  let m = 0;
  for (let y = 0; y < rasterHeight(r); y++)
    for (let x = 0; x < rasterWidth(r); x++) {
      const a = alphaAt(r, x, y);
      sx += x * a;
      sy += y * a;
      m += a;
    }
  return { x: sx / m, y: sy / m, mass: m };
}
function near(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: ${actual.toFixed(2)} ≈ ${expected} (±${tol})`,
  );
}

// ── SOURCES: vector geometry ─────────────────────────────────────────────────────────────────────────
test("rect op → correct rectangle subpath geometry", () => {
  const v = asVectorOut(
    evalOp("rect", { x: 10, y: 20, w: 100, h: 50, fill: "#abcdef" }, {}, ctxOf(200, 200)),
  );
  assert.equal(v.shapes.length, 1);
  const sp = v.shapes[0]!.subpaths[0]!;
  assert.deepEqual(sp.start, { x: 10, y: 20 });
  assert.deepEqual(
    sp.segs.map((s) => s.to),
    [
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ],
  );
  assert.equal(sp.closed, true);
  assert.deepEqual(v.shapes[0]!.fill, { kind: "solid", color: "#abcdef" });
});

test("ellipse op → 4 cubic arcs, rasterized area ≈ π·rx·ry", () => {
  const ctx = ctxOf(100, 100);
  const v = asVectorOut(
    evalOp("ellipse", { cx: 50, cy: 50, rx: 40, ry: 30, fill: "#ff0000" }, {}, ctx),
  );
  const sp = v.shapes[0]!.subpaths[0]!;
  assert.equal(sp.segs.length, 4);
  assert.ok(
    sp.segs.every((s) => s.c1 && s.c2),
    "arcs carry bézier handles",
  );
  const area = coverage(ctx.asRaster(v));
  near(area, Math.PI * 40 * 30, Math.PI * 40 * 30 * 0.03, "ellipse area");
});

test("polygon op → regular n-gon has n vertices, area ≈ analytic", () => {
  const ctx = ctxOf(200, 200);
  const v = asVectorOut(
    evalOp("polygon", { sides: 6, radius: 50, cx: 100, cy: 100, fill: "#00ff00" }, {}, ctx),
  );
  const sp = v.shapes[0]!.subpaths[0]!;
  assert.equal(1 + sp.segs.length, 6, "hexagon has 6 vertices");
  const analytic = (6 / 2) * 50 * 50 * Math.sin((2 * Math.PI) / 6); // (n/2) r² sin(2π/n)
  near(coverage(ctx.asRaster(v)), analytic, analytic * 0.04, "hexagon area");
});

test("path op → passes subpaths through + default stroke", () => {
  const subpaths = [{ start: { x: 0, y: 0 }, segs: [{ to: { x: 50, y: 50 } }], closed: false }];
  const v = asVectorOut(evalOp("path", { subpaths, fill: null }, {}, ctxOf(100, 100)));
  assert.deepEqual(v.shapes[0]!.subpaths, subpaths);
  assert.equal(v.shapes[0]!.stroke?.paint.kind !== "none", true, "path has a stroke by default");
});

// ── ROTATION: a source op's `rotation` param rotates about the shape's own bbox center ─────────────────
test("rect op rotation=0 → no transform emitted (identity is a true no-op)", () => {
  const v = asVectorOut(
    evalOp("rect", { x: 0, y: 0, w: 100, h: 40, rotation: 0 }, {}, ctxOf(200, 200)),
  );
  assert.equal(v.shapes[0]!.transform, undefined, "no rotation ⇒ no transform");
});

test("rect op rotation=90° → carries a rotate transform; bbox swaps aspect about a preserved center", () => {
  const v = asVectorOut(
    evalOp(
      "rect",
      { x: 0, y: 0, w: 100, h: 40, fill: "#abcdef", rotation: Math.PI / 2 },
      {},
      ctxOf(200, 200),
    ),
  );
  const s = v.shapes[0]!;
  assert.ok(s.transform, "rotated rect carries a transform");
  near(s.transform!.rotation ?? 0, Math.PI / 2, 1e-6, "transform rotation is 90°");
  const b = vectorBounds(v)!; // nodeBounds is derived from vectorBounds ⇒ this proves rotation-aware selection
  near(b.x + b.w / 2, 50, 0.5, "center x preserved (bbox center of 100×40 rect)");
  near(b.y + b.h / 2, 20, 0.5, "center y preserved");
  near(b.w, 40, 0.5, "bbox width becomes the old height (90° swap)");
  near(b.h, 100, 0.5, "bbox height becomes the old width");
});

test("ellipse op rotation → the rotated fill still covers ≈ π·rx·ry (area is rotation-invariant)", () => {
  const ctx = ctxOf(200, 200);
  const v = asVectorOut(
    evalOp(
      "ellipse",
      { cx: 100, cy: 100, rx: 60, ry: 30, fill: "#ff0000", rotation: Math.PI / 3 },
      {},
      ctx,
    ),
  );
  assert.ok(v.shapes[0]!.transform, "rotated ellipse carries a transform");
  near(
    coverage(ctx.asRaster(v)),
    Math.PI * 60 * 30,
    Math.PI * 60 * 30 * 0.04,
    "rotated ellipse area preserved",
  );
});

test("image op rotation → the placed raster value carries a placement transform", () => {
  const ctx = ctxOf(200, 200, { image: blankRaster(50, 50) });
  const out = evalOp("image", { x: 20, y: 20, w: 80, h: 80, rotation: Math.PI / 4 }, {}, ctx);
  const r = out.out as Draw2DValue;
  assert.ok(
    isRaster(r) && !!r.transform,
    "rotated placed image carries a transform on its raster value",
  );
});

// ── CROP: crops the source raster at its own resolution (re-editable, page-resize friendly) ────────────
test("crop op → crops a raster input at its native resolution to the [x,y,w,h] rect", () => {
  const ctx = ctxOf(4, 4); // page smaller than the source: crop must NOT resample-squash the source first
  const src = makeRaster(8, 8, (x) => (x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 255])); // left red, right blue
  const out = asRasterOut(evalOp("crop", { x: 4, y: 0, w: 4, h: 8 }, { in: src }, ctx));
  assert.equal(rasterWidth(out), 4);
  assert.equal(rasterHeight(out), 8);
  assert.deepEqual(
    rgbaAt(out, 0, 0).slice(0, 3),
    [0, 0, 255],
    "cropped region is the blue right half of the SOURCE",
  );
});

// ── TRANSFORMS: counts + positions ─────────────────────────────────────────────────────────────────────
test("transform op → translates the shape to the right device position", () => {
  const ctx = ctxOf(200, 200);
  const rect = evalOp("rect", { x: 0, y: 0, w: 40, h: 40, fill: "#ff0000" }, {}, ctx)
    .out as Draw2DValue;
  const moved = asVectorOut(evalOp("transform", { x: 100, y: 50 }, { in: rect }, ctx));
  assert.deepEqual(
    { x: moved.shapes[0]!.transform!.x, y: moved.shapes[0]!.transform!.y },
    { x: 100, y: 50 },
  );
  const c = centroidOf(ctx.asRaster(moved));
  near(c.x, 120, 2, "translated centroid x"); // 100 + 40/2
  near(c.y, 70, 2, "translated centroid y"); // 50 + 40/2
});

test("array op → countX·countY copies at grid offsets", () => {
  const ctx = ctxOf(300, 300);
  const rect = evalOp("rect", { x: 0, y: 0, w: 20, h: 20, fill: "#000" }, {}, ctx)
    .out as Draw2DValue;
  const arr = asVectorOut(
    evalOp("array", { countX: 3, countY: 2, dx: 30, dy: 40 }, { in: rect }, ctx),
  );
  assert.equal(arr.shapes.length, 6);
  const xs = arr.shapes.map((s) => s.transform?.x ?? 0).sort((p, q) => p - q);
  assert.deepEqual([...new Set(xs)], [0, 30, 60]);
  const ys = arr.shapes.map((s) => s.transform?.y ?? 0);
  assert.deepEqual(
    [...new Set(ys)].sort((p, q) => p - q),
    [0, 40],
  );
});

test("mirror op → original + mirrored copy across the axis", () => {
  const ctx = ctxOf(300, 100);
  const rect = evalOp("rect", { x: 0, y: 0, w: 20, h: 20, fill: "#000" }, {}, ctx)
    .out as Draw2DValue;
  const m = asVectorOut(evalOp("mirror", { axis: "x", at: 100 }, { in: rect }, ctx));
  assert.equal(m.shapes.length, 2);
  const mirrored = m.shapes[1]!;
  assert.equal(mirrored.transform!.scaleX, -1);
  assert.equal(mirrored.transform!.x, 200); // 2·at
});

// ── STYLE ops ─────────────────────────────────────────────────────────────────────────────────────────
test("stroke op → overrides stroke style", () => {
  const ctx = ctxOf(100, 100);
  const rect = evalOp("rect", { x: 0, y: 0, w: 40, h: 40 }, {}, ctx).out as Draw2DValue;
  const v = asVectorOut(
    evalOp("stroke", { strokeColor: "#00ff00", strokeWidth: 6 }, { in: rect }, ctx),
  );
  assert.equal(v.shapes[0]!.stroke!.width, 6);
  assert.deepEqual(v.shapes[0]!.stroke!.paint, { kind: "solid", color: "#00ff00" });
});

test("fill op → overrides fill paint", () => {
  const ctx = ctxOf(100, 100);
  const rect = evalOp("rect", { x: 0, y: 0, w: 40, h: 40, fill: "#ffffff" }, {}, ctx)
    .out as Draw2DValue;
  const v = asVectorOut(evalOp("fill", { fill: "#123456" }, { in: rect }, ctx));
  assert.deepEqual(v.shapes[0]!.fill, { kind: "solid", color: "#123456" });
});

// ── RASTER filters on a tiny KNOWN raster ──────────────────────────────────────────────────────────────
function makeRaster(
  w: number,
  h: number,
  fill: (x: number, y: number) => [number, number, number, number],
): RasterValue {
  const r = blankRaster(w, h);
  const d = rasterSamples(r);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [rr, gg, bb, aa] = fill(x, y);
      d[i] = rr / 255;
      d[i + 1] = gg / 255;
      d[i + 2] = bb / 255;
      d[i + 3] = aa / 255;
    }
  return r;
}

test("blur op → spreads a single opaque pixel into its neighbors", () => {
  const ctx = ctxOf(5, 5);
  const src = makeRaster(5, 5, (x, y) =>
    x === 2 && y === 2 ? [255, 255, 255, 255] : [0, 0, 0, 0],
  );
  const out = asRasterOut(evalOp("blur", { radius: 1 }, { in: src }, ctx));
  assert.ok(alphaAt(out, 2, 2) < 255, "center alpha drops");
  assert.ok(alphaAt(out, 1, 2) > 0 && alphaAt(out, 3, 2) > 0, "horizontal neighbors gain alpha");
  assert.ok(alphaAt(out, 2, 1) > 0 && alphaAt(out, 2, 3) > 0, "vertical neighbors gain alpha");
});

test("levels op → remaps midtone through the LUT", () => {
  const ctx = ctxOf(1, 1);
  const src = makeRaster(1, 1, () => [100, 100, 100, 255]);
  const out = asRasterOut(
    evalOp(
      "levels",
      { inBlack: 0, inWhite: 200, gamma: 1, outBlack: 0, outWhite: 255 },
      { in: src },
      ctx,
    ),
  );
  near(rgbaAt(out, 0, 0)[0], 128, 3, "levels 100/200 → ~128"); // 100/200 → 0.5 → 127.5
  assert.equal(rgbaAt(out, 0, 0)[3], 255, "alpha preserved");
});

test("threshold op → binarizes luminance at level", () => {
  const ctx = ctxOf(2, 1);
  const src = makeRaster(2, 1, (x) => (x === 0 ? [200, 200, 200, 255] : [50, 50, 50, 255]));
  const out = asRasterOut(evalOp("threshold", { level: 128 }, { in: src }, ctx));
  assert.deepEqual(rgbaAt(out, 0, 0).slice(0, 3), [255, 255, 255]);
  assert.deepEqual(rgbaAt(out, 1, 0).slice(0, 3), [0, 0, 0]);
});

test("bucket-fill op → floods only the contiguous matching region", () => {
  const ctx = ctxOf(4, 4);
  // Left two columns dark, right two light; fill from (0,0) should recolor only the dark region.
  const src = makeRaster(4, 4, (x) => (x < 2 ? [10, 10, 10, 255] : [200, 200, 200, 255]));
  const out = asRasterOut(
    evalOp("bucket-fill", { x: 0, y: 0, color: "#ff0000", tolerance: 16 }, { in: src }, ctx),
  );
  assert.deepEqual(rgbaAt(out, 0, 0).slice(0, 3), [255, 0, 0], "seed region filled red");
  assert.deepEqual(rgbaAt(out, 1, 3).slice(0, 3), [255, 0, 0], "whole dark region filled");
  assert.deepEqual(rgbaAt(out, 3, 0).slice(0, 3), [200, 200, 200], "light region untouched");
});

// ── COMPOSITE: layer order + alpha ─────────────────────────────────────────────────────────────────────
test("composite → stacks layers bottom→top with correct source-over alpha", () => {
  const ctx = ctxOf(4, 4);
  const red = makeRaster(4, 4, () => [255, 0, 0, 255]);
  // 50%-alpha blue on top of opaque red → 0.5·blue + 0.5·red.
  const blue = makeRaster(4, 4, () => [0, 0, 255, 128]);
  const out = asRasterOut(evalOp("composite", { background: null }, { layers: [red, blue] }, ctx));
  const [r, g, b, a] = rgbaAt(out, 1, 1);
  assert.equal(a, 255, "opaque result");
  assert.equal(g, 0);
  near(r, 128, 4, "red channel ≈ 50% blend");
  near(b, 127, 4, "blue channel ≈ 50% blend");
  // Order matters: swapping puts red on top → pure red.
  const swapped = asRasterOut(
    evalOp("composite", { background: null }, { layers: [blue, red] }, ctx),
  );
  assert.deepEqual(rgbaAt(swapped, 1, 1), [255, 0, 0, 255]);
});

// ── evaluateDrawGraph: end-to-end on a small graph, hand-verifiable pixels ─────────────────────────────
test("evaluateDrawGraph → blank doc composites the background, no errors, no throw", () => {
  const g = createDrawGraph({ width: 8, height: 8, background: "#ffffff" });
  const res = evaluateDrawGraph(g);
  assert.deepEqual(res.errors, {});
  assert.ok(res.scene, "scene raster present");
  assert.deepEqual(rgbaAt(res.scene!, 0, 0), [255, 255, 255, 255], "blank doc is the background");
});

test("evaluateDrawGraph → a red rect over a white bg lands at the right pixels", () => {
  let g = createDrawGraph({ width: 10, height: 10, background: "#ffffff" });
  g = appendLayer(g, "rect", rectParams(2, 2, 4, 4, { fill: "#ff0000" })).graph;
  const res = evaluateDrawGraph(g);
  assert.deepEqual(res.errors, {});
  assert.deepEqual(rgbaAt(res.scene!, 4, 4).slice(0, 3), [255, 0, 0], "inside the rect is red");
  assert.deepEqual(rgbaAt(res.scene!, 0, 0), [255, 255, 255, 255], "outside is the white bg");
  assert.equal(layerNodeIds(g).length, 1, "one layer wired into composite");
});

test("evaluateDrawGraph → an ERASER brush layer cuts a hole through the composited scene", () => {
  // Transparent bg, a full-frame red fill, then an eraser stroke down the middle column.
  let g = createDrawGraph({ width: 20, height: 20, background: "#00000000" });
  g = appendLayer(g, "rect", rectParams(0, 0, 20, 20, { fill: "#ff0000" })).graph;
  const pts = Array.from({ length: 20 }, (_, y) => ({ x: 10, y }));
  g = appendLayer(
    g,
    "brush-stroke",
    brushStrokeParams(pts, { color: "#000000", width: 6, erase: true }),
  ).graph;
  const scene = evaluateDrawGraph(g).scene!;
  assert.ok(
    alphaAt(scene, 10, 10) < 120,
    `stroke centre is erased (alpha ${alphaAt(scene, 10, 10)})`,
  );
  assert.equal(alphaAt(scene, 0, 0), 255, "a corner away from the stroke stays fully painted red");
  assert.deepEqual(rgbaAt(scene, 0, 0).slice(0, 3), [255, 0, 0]);
});

// ── pure-rasterizer quality: multi-stop gradients + anti-aliasing ──────────────────────────────────────
test("pure rasterizer → linear gradient is sampled per-pixel (not collapsed to the first stop)", () => {
  const ctx = ctxOf(100, 10);
  const fill: Paint = {
    kind: "linear",
    from: { x: 0, y: 0 },
    to: { x: 100, y: 0 },
    stops: [
      { offset: 0, color: "#000000" },
      { offset: 1, color: "#ffffff" },
    ],
  };
  const rect = evalOp("rect", { x: 0, y: 0, w: 100, h: 10, fill }, {}, ctx).out as Draw2DValue;
  const r = ctx.asRaster(rect);
  const left = rgbaAt(r, 10, 5)[0];
  const mid = rgbaAt(r, 50, 5)[0];
  const right = rgbaAt(r, 90, 5)[0];
  assert.ok(left < mid && mid < right, `gradient ramps dark→light (${left} < ${mid} < ${right})`);
  near(mid, 128, 25, "midpoint is mid-gray");
});

test("pure rasterizer → fill edges are anti-aliased (fractional coverage)", () => {
  const ctx = ctxOf(10, 10);
  // Left edge at x=2.5 → column 2 is ~half covered.
  const rect = evalOp("rect", { x: 2.5, y: 0, w: 5, h: 10, fill: "#ff0000" }, {}, ctx)
    .out as Draw2DValue;
  const r = ctx.asRaster(rect);
  assert.equal(alphaAt(r, 4, 5), 255, "fully-interior pixel is opaque");
  const edge = alphaAt(r, 2, 5);
  assert.ok(edge > 60 && edge < 200, `edge pixel has partial coverage (alpha ${edge})`);
});

