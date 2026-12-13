// THE SELECT, FILL, SHAPE, MOVE AND CROP TOOLS OF A PAINTING, CHECKED ON THE PIXELS THE DOCUMENT RENDERS.
//
// Each case builds a document with the editor's own edits (`./edit.ts`, `addStroke`), renders it through the one
// composition path and reads pixels: a stroke stays inside its marquee, a feather softens the edge, a lasso subtract
// leaves a hole, a wand on a filled area selects that area, a bucket stops at a line, a gradient runs between its ends,
// a move moves (and a drag back restores), a shape layer is drawn, an adjustment changes only its selection. Two
// invariants hold over a document that uses every operation: a crop renders the same pixels as that part of the
// uncropped canvas, and a tiled render equals a whole one (each operator's declared support and bounds are honest).
//
// Run:  cd packages/applets/paint && node --import tsx --test src/tools.render.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSample, type Surface2D } from "@commandagi/2d-core/image";
import type { OpGraph } from "@commandagi/document/graph";
import { addAdjustmentLayer, addFillLayer, addFilter, addGroupLayer, addLayer, addStroke, createDocument, patchLayer, stackLayers } from "./document";
import { renderDocument } from "./plan";
import { addShapeLayer, cropPainting, eraseContent, freeTransform, gradientFill, moveContent, paintBucket } from "./edit";
import type { BrushSnapshot } from "./brush";
import { modifySelection, selectionCoverage, type Selection } from "./select";
import { addBrushMask, addMaskStroke } from "./masks";

const W = 120, H = 80;
const RED: [number, number, number, number] = [1, 0, 0, 1];
const BLUE: [number, number, number, number] = [0, 0, 1, 1];
const BRUSH: BrushSnapshot = { kind: "round", size: 16, opacity: 1, flow: 1, spacing: 0.1, jitter: 0, hardness: 1 };

const px = (s: Surface2D, x: number, y: number) => {
  const out: [number, number, number, number] = [0, 0, 0, 0];
  getSample(s, x, y, out);
  return out.map((v) => Math.round(v * 1000) / 1000);
};
const blank = () => {
  const g = createDocument({ width: W, height: H });
  return addLayer(g, { name: "Layer 1" });
};
const line = (x0: number, y0: number, x1: number, y1: number, n = 24) =>
  Array.from({ length: n + 1 }, (_, k) => ({ x: x0 + ((x1 - x0) * k) / n, y: y0 + ((y1 - y0) * k) / n, pressure: 1, t: k }));
const strokeOn = (g: OpGraph, slot: string, points: ReturnType<typeof line>, extra: { selection?: Selection; color?: typeof RED; brush?: BrushSnapshot } = {}) =>
  addStroke(g, slot, { points, brush: extra.brush ?? BRUSH, color: extra.color ?? RED, ...(extra.selection ? { selection: extra.selection } : {}) });
const render = (g: OpGraph) => renderDocument(g, {});

test("a stroke inside a rectangular marquee paints only inside it", () => {
  const { graph, id } = blank();
  const g = strokeOn(graph, id, line(5, 40, 115, 40), { selection: [{ rect: [40, 0, 40, 80] }] }).graph;
  const s = render(g);
  assert.deepEqual(px(s, 60, 40), [1, 0, 0, 1], "inside the marquee the stroke is painted");
  assert.equal(px(s, 20, 40)[3], 0, "left of it nothing");
  assert.equal(px(s, 100, 40)[3], 0, "right of it nothing");
  assert.equal(px(s, 39, 40)[3], 0, "the edge is the marquee's");
  assert.equal(px(s, 40, 40)[3], 1);
});

test("a feathered marquee softens the edge the stroke stops at", () => {
  const { graph, id } = blank();
  const s = render(strokeOn(graph, id, line(5, 40, 115, 40), { selection: [{ rect: [40, 0, 40, 80], feather: 6 }] }).graph);
  const edge = px(s, 40, 40)[3]!;
  assert.ok(edge > 0.2 && edge < 0.8, `the edge is half covered (${edge})`);
  assert.equal(px(s, 60, 40)[3], 1, "the middle is whole");
  assert.ok(px(s, 30, 40)[3]! < 0.1, "well outside, almost nothing");
});

test("an elliptical marquee less a lasso leaves a hole the brush does not reach", () => {
  const { graph, id } = blank();
  const sel: Selection = [{ ellipse: [20, 10, 80, 60] }, { op: "subtract", polygon: [[50, 30], [70, 30], [70, 50], [50, 50]] }];
  const g = strokeOn(graph, id, line(10, 40, 110, 40), { selection: sel, brush: { ...BRUSH, size: 40 } }).graph;
  const s = render(g);
  assert.equal(px(s, 35, 40)[3], 1, "in the ellipse");
  assert.equal(px(s, 60, 40)[3], 0, "in the lasso's hole");
  assert.equal(px(s, 12, 40)[3], 0, "outside the ellipse");
  // An intersect keeps only the overlap.
  const cut = strokeOn(graph, id, line(10, 40, 110, 40), { selection: [{ rect: [0, 0, 60, 80] }, { op: "intersect", rect: [40, 0, 80, 80] }], brush: { ...BRUSH, size: 40 } }).graph;
  const c = render(cut);
  assert.equal(px(c, 30, 40)[3], 0);
  assert.equal(px(c, 50, 40)[3], 1);
  assert.equal(px(c, 70, 40)[3], 0);
});

test("the bucket fills the area a line encloses, the wand selects it, and an inverse selects the rest", () => {
  const { graph, id } = blank();
  // A wall down the middle: the bucket's flood stops at it.
  let g = strokeOn(graph, id, line(60, -10, 60, 90), { color: [0, 0, 0, 1] }).graph;
  g = paintBucket(g, stackLayers(g)[0]!, { x: 10, y: 10, color: RED }).graph;
  let s = render(g);
  assert.deepEqual(px(s, 20, 40), [1, 0, 0, 1], "the left is filled");
  assert.equal(px(s, 100, 40)[3], 0, "the right is not: the wall stops the flood");
  // The wand on the red area, then a blue bucket bounded by it: the seed is in the selection.
  g = paintBucket(g, stackLayers(g)[0]!, { x: 100, y: 40, color: BLUE, selection: [{ all: true }, { op: "subtract", wand: [20, 20] }] }).graph;
  s = render(g);
  assert.deepEqual(px(s, 100, 40), [0, 0, 1, 1], "the right is filled blue");
  assert.deepEqual(px(s, 20, 40), [1, 0, 0, 1], "the wand's red area is not");
  // Not contiguous: every red pixel, wherever it is.
  const loose = paintBucket(g, stackLayers(g)[0]!, { x: 5, y: 5, color: [0, 1, 0, 1], contiguous: false }).graph;
  assert.deepEqual(px(render(loose), 30, 70), [0, 1, 0, 1]);
  // Inverse: everything but the wand's area.
  const inv = paintBucket(g, stackLayers(g)[0]!, { x: 100, y: 40, color: [0, 1, 0, 1], contiguous: false, tolerance: 255, selection: [{ wand: [20, 20] }, { invert: true }] }).graph;
  const i = render(inv);
  assert.deepEqual(px(i, 100, 40), [0, 1, 0, 1]);
  assert.deepEqual(px(i, 20, 40), [1, 0, 0, 1]);
});

test("a linear gradient runs from its start colour to its end colour; a radial one from its centre out", () => {
  const { graph, id } = blank();
  const stops = [{ at: 0, color: [0, 0, 0, 1] as typeof RED }, { at: 1, color: [1, 1, 1, 1] as typeof RED }];
  const s = render(gradientFill(graph, id, { shape: "linear", from: [20, 0], to: [100, 0], stops }).graph);
  assert.deepEqual(px(s, 5, 40), [0, 0, 0, 1], "before the start: the first stop");
  assert.deepEqual(px(s, 110, 40), [1, 1, 1, 1], "after the end: the last stop");
  const mid = px(s, 59, 40)[0]!;
  assert.ok(Math.abs(mid - 0.49) < 0.02, `half way: half (${mid})`);
  const r = render(gradientFill(graph, id, { shape: "radial", from: [60, 40], to: [100, 40], stops, selection: [{ rect: [0, 0, 60, 80] }] }).graph);
  assert.ok(px(r, 59, 40)[0]! < 0.05, "black at the centre");
  assert.equal(px(r, 70, 40)[3], 0, "the selection bounds it");
});

test("the Move tool moves a layer's pixels; a drag back is one <move> and restores them", () => {
  const { graph, id } = blank();
  const g = strokeOn(graph, id, line(20, 20, 20, 60), { brush: { ...BRUSH, size: 8 } }).graph;
  const slot = stackLayers(g)[0]!;
  const moved = moveContent(g, slot, 40, 0);
  const s = render(moved.graph);
  assert.equal(px(s, 20, 40)[3], 0, "the old place is empty");
  assert.deepEqual(px(s, 60, 40), [1, 0, 0, 1], "the pixels are 40 px right");
  const back = moveContent(moved.graph, moved.id, -40, 0);
  assert.equal(back.id, moved.id, "the same <move>");
  assert.equal(back.graph.nodes[back.id]!.inputs.dx, 0);
  assert.deepEqual(px(render(back.graph), 20, 40), [1, 0, 0, 1]);
});

test("the Move tool with a selection lifts the selected pixels and leaves the rest", () => {
  const { graph, id } = blank();
  const g = strokeOn(graph, id, line(10, 40, 110, 40), { brush: { ...BRUSH, size: 10 } }).graph;
  const sel: Selection = [{ rect: [50, 30, 20, 20] }];
  const s = render(moveContent(g, stackLayers(g)[0]!, 0, 30, sel).graph);
  assert.equal(px(s, 60, 40)[3], 0, "the selected part left its place");
  assert.deepEqual(px(s, 60, 70), [1, 0, 0, 1], "and is 30 px down");
  assert.deepEqual(px(s, 30, 40), [1, 0, 0, 1], "the rest stayed");
});

test("Delete clears the selected pixels and leaves the rest; with no selection it clears the layer", () => {
  const { graph, id } = blank();
  const g = strokeOn(graph, id, line(10, 40, 110, 40), { brush: { ...BRUSH, size: 12 } }).graph;
  const slot = stackLayers(g)[0]!;
  const sel: Selection = [{ rect: [50, 25, 20, 30] }];
  const s = render(eraseContent(g, slot, sel).graph);
  assert.equal(px(s, 60, 40)[3], 0, "the selected middle is cleared");
  assert.deepEqual(px(s, 20, 40), [1, 0, 0, 1], "left of the selection stays");
  assert.deepEqual(px(s, 100, 40), [1, 0, 0, 1], "right of it stays");
  assert.equal(px(s, 49, 40)[3], 1, "the edge is the selection's");
  // A feather clears partly, as it paints partly.
  const soft = render(eraseContent(g, slot, [{ rect: [50, 25, 20, 30], feather: 6 }]).graph);
  assert.ok(px(soft, 50, 40)[3]! < 0.8 && px(soft, 50, 40)[3]! > 0.2, "the feathered edge is half cleared");
  // No selection: the whole layer's pixels go; a shape layer is geometry and is refused.
  assert.equal(px(render(eraseContent(g, slot).graph), 20, 40)[3], 0, "the layer is cleared");
  const shape = addShapeLayer(g, { shape: "rect", x: 4, y: 5, w: 30, h: 20, fill: RED }, "Rectangle 1");
  assert.equal(eraseContent(shape.graph, shape.id).cleared, false, "a shape layer has no pixels to clear");
});

test("Free Transform scales and turns a layer about its pivot, and moves what it turned", () => {
  const { graph, id } = blank();
  const g = strokeOn(graph, id, line(20, 40, 100, 40), { brush: { ...BRUSH, size: 10 } }).graph;
  const slot = stackLayers(g)[0]!;
  const half = freeTransform(g, slot, { cx: W / 2, cy: H / 2, scaleX: 0.5, scaleY: 0.5 });
  assert.equal(half.transformed, true);
  const s = render(half.graph);
  assert.deepEqual(px(s, 40, 40), [1, 0, 0, 1], "the stroke pulled in toward the pivot");
  assert.equal(px(s, 95, 40)[3], 0, "the far end is inside the frame now");
  const turned = render(freeTransform(g, slot, { cx: W / 2, cy: H / 2, angle: 90 }).graph);
  assert.deepEqual(px(turned, 60, 20), [1, 0, 0, 1], "a quarter turn stands the stroke up at the pivot's column");
  assert.deepEqual(px(turned, 60, 70), [1, 0, 0, 1]);
  assert.equal(px(turned, 100, 40)[3], 0, "where the stroke lay is empty");
  const moved = render(freeTransform(g, slot, { cx: W / 2, cy: H / 2, dy: -10 }).graph);
  assert.deepEqual(px(moved, 60, 30), [1, 0, 0, 1], "the move is in canvas pixels");
  // A shape layer is geometry, not pixels: the frame refuses it.
  const shape = addShapeLayer(g, { shape: "rect", x: 4, y: 5, w: 30, h: 20, fill: RED }, "Rectangle 1");
  assert.equal(freeTransform(shape.graph, shape.id, { cx: 10, cy: 10 }).transformed, false);
});

for (const kind of ["pixels", "shape", "group"]) test(`moving a masked ${kind} layer carries its hidden pixels with it and a drag back restores the picture`, () => {
  let g = createDocument({ width: W, height: H });
  let slot: string;
  if (kind === "pixels") {
    const layer = addLayer(g);
    g = strokeOn(layer.graph, layer.id, line(20, 20, 20, 60)).graph;
    slot = stackLayers(g)[0]!;
  } else {
    const group = kind === "group" ? addGroupLayer(g) : undefined;
    const shape = addShapeLayer(group?.graph ?? g, { shape: "rect", x: 12, y: 12, w: 16, h: 56, fill: RED }, "Ink", group?.id);
    g = shape.graph;
    slot = group?.id ?? shape.id;
  }
  g = addBrushMask(g, slot).graph;
  g = addMaskStroke(g, slot, { points: line(20, 20, 20, 35), brush: BRUSH, color: [0, 0, 0, 1] }).graph;
  const before = render(g);
  assert.equal(px(before, 20, 25)[3], 0);
  assert.equal(px(before, 20, 55)[3], 1);
  const moved = moveContent(g, slot, 40, 0);
  const after = render(moved.graph);
  assert.equal(px(after, 60, 25)[3], 0, "the masked part stays hidden after moving");
  assert.equal(px(after, 60, 55)[3], 1, "the unmasked part moves");
  assert.deepEqual(render(moveContent(moved.graph, moved.id, -40, 0).graph).data, before.data);
});

test("moving a layer masked by another layer of the stack moves only it: the mask stays where the stack shows it", () => {
  let g = createDocument({ width: W, height: H });
  g = addShapeLayer(g, { shape: "rect", x: 10, y: 10, w: 40, h: 40, fill: [1, 1, 1, 1] }, "Sky").graph;
  g = addShapeLayer(g, { shape: "rect", x: 10, y: 10, w: 40, h: 40, fill: RED }, "Ink").graph;
  const [sky, ink] = stackLayers(g);
  // The mask is wired to the stack's own layer, not to a copy of it.
  g = { ...g, nodes: { ...g.nodes, [ink!]: { ...g.nodes[ink!]!, inputs: { ...g.nodes[ink!]!.inputs, mask: { wire: { node: sky!, port: "out" } } } } } };
  assert.deepEqual(px(render(g), 45, 30), RED, "Ink shows where Sky's paint lets it");
  const moved = moveContent(g, ink!, 20, 0);
  assert.deepEqual(px(render(moved.graph), 45, 30), RED, "Ink moved 20 px right and is still masked by Sky");
  assert.equal(px(render(moved.graph), 55, 30)[3], 0, "outside Sky's paint Ink is hidden");
  assert.equal(moved.graph.nodes[sky!]!.inputs.x, 10, "Sky did not move with it");
});

test("a shape layer is drawn with its fill and its stroke; a line with its stroke", () => {
  const g = createDocument({ width: W, height: H });
  const r = addShapeLayer(g, { shape: "rect", x: 20, y: 20, w: 60, h: 40, fill: BLUE, stroke: RED, strokeWidth: 4 }, "Rectangle 1");
  const l = addShapeLayer(r.graph, { shape: "line", from: [0, 75], to: [120, 75], stroke: [0, 1, 0, 1], strokeWidth: 4 }, "Line 1");
  const e = addShapeLayer(l.graph, { shape: "ellipse", x: 90, y: 0, w: 30, h: 30, fill: RED }, "Ellipse 1");
  const s = render(e.graph);
  assert.deepEqual(px(s, 50, 40), [0, 0, 1, 1], "the fill");
  assert.deepEqual(px(s, 20, 40), [1, 0, 0, 1], "the stroke on the edge");
  assert.equal(px(s, 10, 40)[3], 0, "outside");
  assert.deepEqual(px(s, 60, 75), [0, 1, 0, 1], "the line");
  assert.deepEqual(px(s, 105, 15), [1, 0, 0, 1], "the ellipse's middle");
  assert.equal(px(s, 91, 1)[3], 0, "its box's corner is outside it");
  const moved = moveContent(e.graph, r.id, 10, 0).graph;
  assert.deepEqual(moved.nodes[r.id]!.inputs.x, 30, "a shape moves by its numbers");
});

test("an adjustment or fill layer added with a selection changes only the selection", () => {
  const { graph, id } = blank();
  const g0 = paintBucket(graph, id, { x: 0, y: 0, color: RED }).graph;
  const { graph: g } = addAdjustmentLayer(g0, "invert", { adjustment: { type: "invert", selection: [{ rect: [0, 0, 60, 80] }] } as never });
  const s = render(g);
  assert.deepEqual(px(s, 30, 40), [0, 1, 1, 1], "inverted inside");
  assert.deepEqual(px(s, 90, 40), [1, 0, 0, 1], "as it was outside");
  // A fill layer made with a selection fills only the selection.
  const f = addFillLayer(g0, BLUE);
  const filled = render(patchLayer(f.graph, f.id, { selection: [{ ellipse: [40, 20, 40, 40] }] }));
  assert.deepEqual(px(filled, 60, 40), [0, 0, 1, 1]);
  assert.deepEqual(px(filled, 10, 10), [1, 0, 0, 1]);
});

/** A document that uses every operation, on two layers and a shape. A bucket reads its whole layer; without one, a
 *  window of the canvas is rendered alone. */
function everything({ bucket = true } = {}): OpGraph {
  const { graph, id } = blank();
  let g = strokeOn(graph, id, line(5, 10, 115, 70), { selection: [{ ellipse: [10, 5, 90, 60], feather: 3 }] }).graph;
  if (bucket) g = paintBucket(g, stackLayers(g)[0]!, { x: 40, y: 15, color: [0.2, 0.6, 0.3, 1], tolerance: 10, selection: [{ rect: [30, 12, 20, 10] }] }).graph;
  g = gradientFill(g, stackLayers(g)[0]!, { shape: "radial", from: [60, 40], to: [90, 40], stops: [{ at: 0, color: [1, 1, 0, 0.8] }, { at: 1, color: [0, 0, 1, 0] }], selection: [{ rect: [30, 10, 60, 60] }] }).graph;
  g = moveContent(g, stackLayers(g)[0]!, 7, 3, [{ polygon: [[20, 20], [60, 20], [40, 60]] }]).graph;
  g = addShapeLayer(g, { shape: "polygon", x: 70, y: 30, w: 40, h: 40, sides: 6, fill: [0.9, 0.5, 0.1, 1], stroke: [0, 0, 0, 1], strokeWidth: 2 }, "Polygon 1").graph;
  const top = addLayer(g, { name: "Layer 2" });
  g = strokeOn(top.graph, top.id, line(110, 5, 10, 75), { color: BLUE, selection: [{ rect: [0, 0, 120, 40] }] }).graph;
  g = moveContent(g, stackLayers(g)[2]!, 24, 10).graph;
  return g;
}

test("Select › Modify feathers the edge, expands the selection out and contracts it in", () => {
  const { graph, id } = blank();
  const marquee: Selection = [{ rect: [40, 20, 40, 40] }];
  // The bucket fills everything it is bounded by; where it reaches says what the selection is.
  const filled = (sel: Selection) => render(paintBucket(graph, id, { x: 60, y: 40, color: RED, tolerance: 255, contiguous: false, selection: sel }).graph);
  const plain = filled(marquee);
  assert.deepEqual(px(plain, 40, 40), [1, 0, 0, 1], "the marquee's own edge");
  assert.equal(px(plain, 36, 40)[3], 0, "just outside it");

  const expanded = filled(modifySelection(marquee, { expand: 8 }).selection);
  assert.deepEqual(px(expanded, 36, 40), [1, 0, 0, 1], "8 px out the selection reaches");
  assert.deepEqual(px(expanded, 74, 40), [1, 0, 0, 1], "both ways");
  assert.equal(px(expanded, 28, 40)[3], 0, "and no further");

  const contracted = filled(modifySelection(marquee, { contract: 8 }).selection);
  assert.equal(px(contracted, 40, 40)[3], 0, "8 px in the edge is gone");
  assert.deepEqual(px(contracted, 60, 40), [1, 0, 0, 1], "the middle stays");

  // A feathered edge is half covered at the marquee's own edge, whole inside it.
  const softened = filled(modifySelection(marquee, { feather: 6 }).selection);
  const edge = px(softened, 40, 40)[3]!;
  assert.ok(edge > 0.15 && edge < 0.85, `the edge is soft (${edge})`);
  assert.deepEqual(px(softened, 60, 40), [1, 0, 0, 1]);
  assert.ok(px(softened, 25, 40)[3]! < 0.05);

  // Select All is a rectangle the canvas's size, so contracting it keeps a margin.
  const all = modifySelection([{ all: true }], { contract: 10 }, { width: W, height: H }).selection;
  assert.equal(px(filled(all), 4, 40)[3], 0, "the canvas's edge is an edge");
  assert.deepEqual(px(filled(all), 14, 40), [1, 0, 0, 1]);

  // An inverted selection has no edge of its own: it is refused by name, not changed.
  const inverted = modifySelection([{ rect: [0, 0, 10, 10] }, { invert: true }], { expand: 4 });
  assert.equal(inverted.refused, "inverted");
  assert.deepEqual(selectionCoverage(inverted.selection, { width: 10, height: 10 }), selectionCoverage([{ rect: [0, 0, 10, 10] }, { invert: true }], { width: 10, height: 10 }));
});

test("a shape layer with no fill is its outline; a dashed stroke has gaps", () => {
  const g = createDocument({ width: W, height: H });
  const outline = addShapeLayer(g, { shape: "rect", x: 20, y: 20, w: 60, h: 40, stroke: RED, strokeWidth: 4 }, "Outline");
  const s = render(outline.graph);
  assert.equal(px(s, 50, 40)[3], 0, "the middle is empty: no fill");
  assert.deepEqual(px(s, 20, 40), [1, 0, 0, 1], "the stroke is drawn");

  const dashed = addShapeLayer(g, { shape: "line", from: [0, 75], to: [120, 75], stroke: [0, 1, 0, 1], strokeWidth: 4, dash: [10, 8] }, "Dashed");
  const d = render(dashed.graph);
  assert.deepEqual(px(d, 4, 75), [0, 1, 0, 1], "on");
  assert.equal(px(d, 13, 75)[3], 0, "off");
  assert.deepEqual(px(d, 22, 75), [0, 1, 0, 1], "on again after the gap");
});

test("a crop wider than the canvas keeps the picture where it was and a crop back restores it", () => {
  const g = everything({ bucket: false });
  const full = render(g);
  // A crop that reaches outside the canvas on every side: the canvas grows and nothing is cut.
  const wide = render(cropPainting(g, { x: -20, y: -10, width: W + 40, height: H + 30 }));
  assert.deepEqual(wide.descriptor.extent, { width: W + 40, height: H + 30 });
  let worst = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const a = px(full, x, y), b = px(wide, x + 20, y + 10);
      for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
    }
  assert.ok(worst < 0.01, `the picture is untouched (worst channel difference ${worst})`);
  // Only to the right: the canvas is wider than the document was.
  const right = render(cropPainting(g, { x: 0, y: 0, width: W + 50, height: H }));
  assert.deepEqual(right.descriptor.extent, { width: W + 50, height: H });
  assert.equal(px(right, W + 20, 40)[3], 0, "the new part of the canvas is empty");
  // A crop back to the canvas shows the same pixels again.
  const back = render(cropPainting(cropPainting(g, { x: -20, y: -10, width: W + 40, height: H + 30 }), { x: 20, y: 10, width: W, height: H }));
  assert.deepEqual(back.data, full.data);
});

// A bucket, a wand and a move read the layer as the canvas shows it: a region joined only outside the crop is not one
// region after it, and pixels moved in from beyond the crop are not there (`everything` keeps both inside the crop).
test("a crop renders the same pixels as that part of the uncropped canvas", () => {
  const g = everything();
  const full = render(g);
  const rect = { x: 17, y: 9, width: 70, height: 50 };
  const cropped = render(cropPainting(g, rect));
  assert.deepEqual(cropped.descriptor.extent, { width: 70, height: 50 });
  let worst = 0;
  for (let y = 0; y < 50; y++)
    for (let x = 0; x < 70; x++) {
      const a = px(full, x + rect.x, y + rect.y), b = px(cropped, x, y);
      for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
    }
  assert.ok(worst < 0.01, `the crop is the same picture (worst channel difference ${worst})`);
});

test("a render of any window equals that window of a whole render (each operator's support and bounds are honest)", () => {
  const g = everything({ bucket: false });
  const whole = render(g);
  let worst = 0;
  for (let y0 = 0; y0 < H; y0 += 32)
    for (let x0 = 0; x0 < W; x0 += 32) {
      const region = { x0, y0, x1: Math.min(W, x0 + 32), y1: Math.min(H, y0 + 32) };
      const tile = renderDocument(g, {}, { region });
      for (let y = region.y0; y < region.y1; y++)
        for (let x = region.x0; x < region.x1; x++) {
          const a = px(whole, x, y), b = px(tile, x - x0, y - y0);
          for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
        }
    }
  assert.ok(worst < 0.002, `worst channel difference ${worst}`);
});

// A filter in a painting is in the layer's chain: it changes what was painted before it, and what is painted after it
// goes over the filtered pixels.
test("a filter on a painted layer blurs the stroke under it and leaves the stroke after it sharp", () => {
  const { graph: g0, id: layer } = blank();
  const under = strokeOn(g0, layer, line(20, 20, 100, 20));
  const sharp = render(under.graph);
  assert.deepEqual(px(sharp, 60, 20), [1, 0, 0, 1]);
  assert.deepEqual(px(sharp, 60, 31), [0, 0, 0, 0], "the stroke stops at its edge");
  const filtered = addFilter(under.graph, layer, { type: "gaussianBlur", radius: 6 });
  assert.equal(filtered.graph.nodes[filtered.id]!.type, "paint.filter");
  assert.deepEqual(stackLayers(filtered.graph), [filtered.id], "the filter is the layer's place in the stack");
  const blurred = render(filtered.graph);
  assert.ok(px(blurred, 60, 31)[3]! > 0.01, "the blur reaches past the stroke's edge");
  assert.ok(px(sharp, 60, 26)[3] === 1 && px(blurred, 60, 26)[3]! < 0.99, "and softens it just inside the edge");
  const over = strokeOn(filtered.graph, filtered.id, line(20, 60, 100, 60), { color: BLUE });
  const both = render(over.graph);
  assert.deepEqual(px(both, 60, 60), [0, 0, 1, 1], "a stroke painted after the filter is not blurred");
  assert.deepEqual(px(both, 60, 74), [0, 0, 0, 0]);
  assert.deepEqual(px(both, 60, 31), px(blurred, 60, 31), "the stroke under it stays blurred");
});

test("a filter goes on a pixel layer, named by the layer or by anything painted on it; another layer is refused", () => {
  const { graph: g0, id: layer } = blank();
  const painted = strokeOn(g0, layer, line(20, 20, 100, 20));
  const byLayer = addFilter(painted.graph, layer, { type: "sharpen", amount: 0.5 });
  assert.deepEqual(stackLayers(byLayer.graph), [byLayer.id], "the layer's id names its slot after a stroke took its place");
  const fill = addFillLayer(g0, RED, { name: "Paper" });
  assert.throws(() => addFilter(fill.graph, fill.id, { type: "sharpen", amount: 0.5 }), /Paper is not a pixel layer/);
  assert.throws(() => addFilter(g0, "nothing", { type: "sharpen", amount: 0.5 }), /no layer nothing/);
});

test("a tiled render of a filtered layer equals a whole render (the filter's reach is declared)", () => {
  const { graph: g0, id: layer } = blank();
  const painted = strokeOn(g0, layer, line(10, 10, 110, 70));
  const g = addFilter(painted.graph, layer, { type: "gaussianBlur", radius: 5 }).graph;
  const whole = render(g);
  let worst = 0;
  for (let y0 = 0; y0 < H; y0 += 32)
    for (let x0 = 0; x0 < W; x0 += 32) {
      const region = { x0, y0, x1: Math.min(W, x0 + 32), y1: Math.min(H, y0 + 32) };
      const tile = renderDocument(g, {}, { region });
      for (let y = region.y0; y < region.y1; y++)
        for (let x = region.x0; x < region.x1; x++) {
          const a = px(whole, x, y), b = px(tile, x - x0, y - y0);
          for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
        }
    }
  assert.ok(worst < 0.002, `worst channel difference ${worst}`);
});
