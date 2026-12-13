// Draw 2D op-graph — the FEATURE suite: named layers/groups, connectors, multi-page/slides, photo
// adjust+crop, placeable images, linked-file refs and text fidelity. Pure/headless — invariants on hand-verifiable geometry + pixels, not toys.
//
// Run:  cd packages/applets/draw && pnpm dlx tsx --test src/graph/*.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { connect } from "@commandagi/document/graph/mutate";
import { setLiterals } from "@commandagi/document/graph/mutate";
import { removeNode } from "@commandagi/document/graph/mutate";
import {
  createDrawGraph,
  addDrawNode,
  appendLayer,
  appendGroup,
  appendConnector,
  compositeId,
  evaluateDrawGraph,
  evaluateDrawPages,
  nodeValue,
  listPages,
  addPage,
  removePage,
  movePage,
  rectParams,
} from "./document.js";
import { drawRegistry } from "./ops.js";
import { createDrawCtx, type DrawEvalCtx } from "./context.js";
import { drawGraphReferences, drawGraphLinkedFileIds } from "./references.js";
import {
  blankRaster,
  vectorBounds,
  isVector,
  rasterHeight,
  rasterSamples,
  rasterWidth,
  type RasterValue,
  type VectorValue,
  type Draw2DValue,
} from "./values.js";

import { appendChannel, literals } from "@commandagi/document/graph";
// ── helpers ────────────────────────────────────────────────────────────────────────────────────────────
function ctxOf(w: number, h: number, rasters?: Record<string, RasterValue>): DrawEvalCtx {
  return createDrawCtx({ width: w, height: h, scale: 1, rasters });
}
// NOTE ON UNITS. Draw's raster values are now float `Surface2D`s in 0..1 (the byte coupling is gone —
// see `./values.ts`). Every assertion below is still written in the 0..255 the ops' PARAMETERS use, so
// these accessors scale on read. That keeps each assertion stating the same fact about the picture
// rather than a fact about the storage format, which is the point of the descriptor being a request.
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
function lumaAt(r: RasterValue, x: number, y: number): number {
  const [rr, gg, bb] = rgbaAt(r, x, y);
  return 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
}
function evalOp(
  type: string,
  params: Record<string, unknown>,
  resolved: Record<string, unknown>,
  ctx: DrawEvalCtx,
): Record<string, unknown> {
  const def = drawRegistry.get(type);
  assert.ok(def, `op "${type}" registered`);
  return def!.evaluate({ id: type, type, inputs: params }, { ...params, ...resolved }, ctx);
}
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
function near(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: ${actual.toFixed(2)} ≈ ${expected} (±${tol})`,
  );
}

// ── 1. GROUPS: opacity / visible / nesting ──────────────────────────────────────────────────────────────
test("group op → opacity is baked into the composited output alpha", () => {
  // A full-frame white rect inside a 50%-opacity group, over a transparent bg → half alpha everywhere.
  let g = createDrawGraph({ width: 16, height: 16, background: "#00000000" });
  const rect = addDrawNode(g, "rect", rectParams(0, 0, 16, 16, { fill: "#ffffff" }));
  g = appendGroup(rect.graph, [rect.id], { name: "L1", opacity: 0.5 }).graph;
  const scene = evaluateDrawGraph(g).scene!;
  near(alphaAt(scene, 8, 8), 128, 6, "group opacity 0.5 → half alpha");
});

test("group op → invisible group contributes nothing (empty)", () => {
  let g = createDrawGraph({ width: 16, height: 16, background: "#00000000" });
  const rect = addDrawNode(g, "rect", rectParams(0, 0, 16, 16, { fill: "#ffffff" }));
  g = appendGroup(rect.graph, [rect.id], { name: "L1", visible: false }).graph;
  const scene = evaluateDrawGraph(g).scene!;
  assert.equal(alphaAt(scene, 8, 8), 0, "invisible group draws nothing");
});

test("group op → NESTED groups multiply their opacities", () => {
  let g = createDrawGraph({ width: 16, height: 16, background: "#00000000" });
  const rect = addDrawNode(g, "rect", rectParams(0, 0, 16, 16, { fill: "#ffffff" }));
  g = rect.graph;
  const inner = addDrawNode(g, "group", {
    name: "inner",
    opacity: 0.5,
    blend: "source-over",
    visible: true,
    locked: false,
  });
  g = appendChannel(inner.graph, rect.id, "out", inner.id, "children");
  const outer = addDrawNode(g, "group", {
    name: "outer",
    opacity: 0.5,
    blend: "source-over",
    visible: true,
    locked: false,
  });
  g = appendChannel(outer.graph, inner.id, "out", outer.id, "children");
  g = appendChannel(g, outer.id, "out", compositeId(g), "layers");
  const scene = evaluateDrawGraph(g).scene!;
  near(alphaAt(scene, 8, 8), 64, 8, "nested 0.5·0.5 → quarter alpha"); // 0.25·255 ≈ 64
});

// ── 2. CONNECTORS: route, re-route, degrade ─────────────────────────────────────────────────────────────
function connectorLineEnds(v: VectorValue): {
  a: { x: number; y: number };
  b: { x: number; y: number };
} {
  const sp = v.shapes[0]!.subpaths[0]!;
  const last = sp.segs[sp.segs.length - 1]!;
  return { a: sp.start, b: last.to };
}

test("connector op → routes between two bound rects (anchors face each other)", () => {
  let g = createDrawGraph({ width: 400, height: 200 });
  const a = addDrawNode(g, "rect", rectParams(20, 20, 60, 40, { fill: "#111" }));
  g = a.graph;
  const b = addDrawNode(g, "rect", rectParams(300, 120, 60, 40, { fill: "#111" }));
  g = b.graph;
  const conn = appendConnector(g, a.id, b.id, { endCap: "arrow" });
  g = conn.graph;
  const res = evaluateDrawGraph(g);
  assert.deepEqual(res.errors, {});
  const v = nodeValue(res, conn.id) as VectorValue;
  assert.ok(isVector(v));
  const { a: pa, b: pb } = connectorLineEnds(v);
  // A(20,20,60,40) right edge → (80,40); B(300,120,60,40) left edge → (300,140).
  near(pa.x, 80, 1, "from anchor x (A right)");
  near(pa.y, 40, 1, "from anchor y");
  near(pb.x, 300, 1, "to anchor x (B left)");
  near(pb.y, 140, 1, "to anchor y");
  // Arrow cap emitted at the end.
  assert.ok(v.shapes.length >= 2, "connector emits a line + an arrow cap");
  assert.equal(v.shapes[v.shapes.length - 1]!.fill?.kind, "solid", "cap is a filled shape");
});

test("connector op → re-routes when a bound endpoint node MOVES", () => {
  let g = createDrawGraph({ width: 400, height: 200 });
  const a = addDrawNode(g, "rect", rectParams(20, 20, 60, 40, { fill: "#111" }));
  g = a.graph;
  const b = addDrawNode(g, "rect", rectParams(300, 120, 60, 40, { fill: "#111" }));
  g = b.graph;
  const conn = appendConnector(g, a.id, b.id);
  g = conn.graph;
  const before = connectorLineEnds(nodeValue(evaluateDrawGraph(g), conn.id) as VectorValue);
  near(before.b.y, 140, 1, "B anchor before move");
  // Move B up to y=20 → its left-anchor y becomes 40; the connector must follow.
  g = setLiterals(g, b.id, { ...literals(b.graph.nodes[b.id]), y: 20 });
  const after = connectorLineEnds(nodeValue(evaluateDrawGraph(g), conn.id) as VectorValue);
  near(after.b.y, 40, 1, "B anchor re-routed after move");
  assert.notEqual(Math.round(before.b.y), Math.round(after.b.y), "endpoint changed");
});

test("connector op → degrades to raw dx/dy when an end is unbound (no throw)", () => {
  let g = createDrawGraph({ width: 400, height: 200 });
  const a = addDrawNode(g, "rect", rectParams(20, 20, 60, 40, { fill: "#111" }));
  g = a.graph;
  // `to` left unbound → uses its raw dx/dy point.
  const conn = appendConnector(g, a.id, null, { to: { dx: 390, dy: 190 } });
  g = conn.graph;
  const res = evaluateDrawGraph(g);
  assert.deepEqual(res.errors, {});
  const { b } = connectorLineEnds(nodeValue(res, conn.id) as VectorValue);
  assert.deepEqual({ x: b.x, y: b.y }, { x: 390, y: 190 }, "unbound end falls back to dx/dy");
});

test("connector op → survives its bound target being REMOVED (degrades, no throw)", () => {
  let g = createDrawGraph({ width: 400, height: 200 });
  const a = addDrawNode(g, "rect", rectParams(20, 20, 60, 40, { fill: "#111" }));
  g = a.graph;
  const b = addDrawNode(g, "rect", rectParams(300, 120, 60, 40, { fill: "#111" }));
  g = b.graph;
  const conn = appendConnector(g, a.id, b.id);
  g = removeNode(conn.graph, b.id); // pruned binding → resolved.to undefined
  const res = evaluateDrawGraph(g);
  assert.deepEqual(res.errors, {});
  assert.ok(isVector(nodeValue(res, conn.id) as Draw2DValue), "connector still outputs a vector");
});

// ── 3. MULTI-PAGE / SLIDES ──────────────────────────────────────────────────────────────────────────────
test("pages → createDrawGraph seeds one page; add/move/remove reorder + delete", () => {
  let g = createDrawGraph({ width: 100, height: 80 });
  assert.equal(listPages(g).length, 1, "one seeded page");
  const p1 = listPages(g)[0]!;

  const added = addPage(g, { name: "Slide 2", width: 200, height: 150 });
  g = added.graph;
  assert.equal(listPages(g).length, 2);
  assert.ok(g.nodes[added.compositeId], "new page's composite node exists");
  assert.ok((g.outputs ?? []).includes(added.compositeId), "new composite is a terminal output");

  g = movePage(g, added.pageId, 0);
  assert.deepEqual(
    listPages(g).map((p) => p.id),
    [added.pageId, p1.id],
    "page reordered to front",
  );

  g = removePage(g, added.pageId);
  assert.equal(listPages(g).length, 1);
  assert.equal(g.nodes[added.compositeId], undefined, "removed page's composite node is gone");
});

test("pages → per-page eval renders each page independently at its own size", () => {
  let g = createDrawGraph({ width: 10, height: 10, background: "#ffffff" });
  const p1Comp = compositeId(g);
  // Page 1: a red full-frame rect.
  g = appendLayer(
    g,
    "rect",
    rectParams(0, 0, 10, 10, { fill: "#ff0000" }),
    undefined,
    p1Comp,
  ).graph;
  // Page 2: blue background, larger, no layers.
  const added = addPage(g, { name: "P2", width: 20, height: 20, background: "#0000ff" });
  g = added.graph;

  const s1 = evaluateDrawGraph(g, { compositeId: p1Comp }).scene!;
  const s2 = evaluateDrawGraph(g, { compositeId: added.compositeId }).scene!;
  assert.deepEqual([rasterWidth(s1), rasterHeight(s1)], [10, 10], "page 1 size");
  assert.deepEqual([rasterWidth(s2), rasterHeight(s2)], [20, 20], "page 2 size");
  assert.deepEqual(rgbaAt(s1, 5, 5).slice(0, 3), [255, 0, 0], "page 1 is red");
  assert.deepEqual(rgbaAt(s2, 5, 5).slice(0, 3), [0, 0, 255], "page 2 is the blue bg");

  const all = evaluateDrawPages(g);
  assert.equal(Object.keys(all.scenes).length, 2, "all pages evaluated");
  assert.ok(
    all.scenes[p1Comp] && all.scenes[added.compositeId],
    "both scenes keyed by composite id",
  );
});

// ── 4. PHOTO ADJUST + CROP ──────────────────────────────────────────────────────────────────────────────
test("adjust op → brightness raises luminance; identity params are an exact no-op", () => {
  const ctx = ctxOf(4, 4);
  const src = makeRaster(4, 4, () => [100, 100, 100, 255]);
  const brighter = evalOp("adjust", { brightness: 0.3 }, { in: src }, ctx).out as RasterValue;
  assert.ok(lumaAt(brighter, 1, 1) > lumaAt(src, 1, 1) + 40, "brightness+ raises luminance");
  const identity = evalOp("adjust", {}, { in: src }, ctx).out as RasterValue;
  assert.deepEqual(
    [...rasterSamples(identity)],
    [...rasterSamples(src)],
    "identity adjust is a sample-exact no-op",
  );
});

test("adjust op → saturation<0 desaturates toward gray", () => {
  const ctx = ctxOf(2, 2);
  const src = makeRaster(2, 2, () => [200, 40, 40, 255]);
  const out = evalOp("adjust", { saturation: -1 }, { in: src }, ctx).out as RasterValue;
  const [r, gg, b] = rgbaAt(out, 0, 0);
  near(r, gg, 6, "r≈g after full desaturation");
  near(gg, b, 6, "g≈b after full desaturation");
});

test("crop op → outputs the requested WxH region with the right pixels", () => {
  const ctx = ctxOf(10, 10);
  // A gradient in x so cropped content is positionally identifiable.
  const src = makeRaster(10, 10, (x) => [x * 25, 0, 0, 255]);
  const out = evalOp("crop", { x: 2, y: 3, w: 4, h: 5 }, { in: src }, ctx).out as RasterValue;
  assert.deepEqual([rasterWidth(out), rasterHeight(out)], [4, 5], "crop dimensions");
  assert.equal(rgbaAt(out, 0, 0)[0], 2 * 25, "top-left of crop = src(2,3)");
  assert.equal(rgbaAt(out, 3, 0)[0], 5 * 25, "top-right of crop = src(5,3)");
});

// ── 5. IMAGE as a placeable vector-space node ───────────────────────────────────────────────────────────
test("image op → placement transform blits the source into a doc-sized raster at [x,y,w,h]", () => {
  const src = makeRaster(2, 2, () => [0, 200, 0, 255]); // 2×2 green
  const ctx = ctxOf(20, 20, { image: src });
  const out = evalOp("image", { x: 5, y: 5, w: 6, h: 6 }, {}, ctx).out as RasterValue;
  assert.deepEqual(
    [rasterWidth(out), rasterHeight(out)],
    [20, 20],
    "placed into the full document raster",
  );
  assert.deepEqual(rgbaAt(out, 8, 8).slice(0, 3), [0, 200, 0], "green inside the placement rect");
  assert.equal(alphaAt(out, 0, 0), 0, "transparent outside the placement rect");
  assert.equal(alphaAt(out, 19, 19), 0, "transparent far corner");
});

test("image op → no placement params keeps the raw source pixels", () => {
  const src = makeRaster(3, 3, () => [1, 2, 3, 255]);
  const ctx = ctxOf(20, 20, { image: src });
  const out = evalOp("image", {}, {}, ctx).out as RasterValue;
  assert.deepEqual(
    [rasterWidth(out), rasterHeight(out)],
    [3, 3],
    "raw pixels passed through unplaced",
  );
});

// ── 6. LINKED-FILE REFERENCES ───────────────────────────────────────────────────────────────────────────
test("references → extracts linked fileIds from image + connector nodes", () => {
  let g = createDrawGraph({ width: 100, height: 100 });
  const img = addDrawNode(g, "image", {
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    src: { kind: "link", fileId: "file_abc" },
  });
  g = img.graph;
  const conn = addDrawNode(g, "connector", {
    fromEnd: { anchor: "auto", dx: 0, dy: 0, fileId: "file_board" },
    to: { anchor: "auto", dx: 0, dy: 0 },
  });
  g = conn.graph;
  const refs = drawGraphReferences(g);
  assert.equal(refs.length, 2, "two linked references");
  assert.deepEqual(
    drawGraphLinkedFileIds(g).sort(),
    ["file_abc", "file_board"],
    "distinct file ids",
  );
  assert.ok(refs.some((r) => r.role === "image" && r.fileId === "file_abc"));
  assert.ok(refs.some((r) => r.role === "artboard" && r.fileId === "file_board"));
  // An embedded (non-link) image contributes no reference.
  const embed = addDrawNode(g, "image", { src: { kind: "embed", assetId: "a1" } });
  assert.equal(drawGraphReferences(embed.graph).length, 2, "embed src is not a linked reference");
});

// ── 7. TEXT FIDELITY (fields round-trip) ────────────────────────────────────────────────────────────────
test("text op → carries wrap width / leading / tracking / kerning / paragraph / align", () => {
  const ctx = ctxOf(300, 100);
  const v = evalOp(
    "text",
    {
      text: "hello world",
      x: 10,
      y: 20,
      w: 120,
      leading: 56,
      tracking: 50,
      kerning: "none",
      indentFirst: 12,
      spaceAfter: 6,
      align: "center",
    },
    {},
    ctx,
  ).out as VectorValue;
  const t = v.shapes[0]!.text!;
  assert.equal(t.value, "hello world");
  assert.equal(t.w, 120);
  assert.equal(t.leading, 56);
  assert.equal(t.tracking, 50);
  assert.equal(t.kerning, "none");
  assert.equal(t.indentFirst, 12);
  assert.equal(t.spaceAfter, 6);
  assert.equal(t.align, "center");
});

