// THE SELECT, FILL, SHAPE, MOVE AND CROP TOOLS WRITE THE CODE — golden rewrites from an empty `.paint.tsx`, through
// the editor's own edits (`./edit.ts`). Each step must be the one element or the few literals it changed, and the
// written file must run (through the SDK, as the sandbox does) to the edited document.
//
// Run:  cd packages/applets/paint && node --import tsx --test src/tools.code.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { addAdjustmentLayer, addLayer, addStroke, stackLayers } from "./document";
import { addShapeLayer, cropPainting, eraseContent, freeTransform, gradientFill, moveContent, paintBucket } from "./edit";
import { emptyStack, stackMeaning, writeBackStack } from "./code-source";
import { addBrushMask, addMaskStroke, setMaskEnabled } from "./masks";

const NAME = "Tools";
const run = (text: string): OpGraph => (text.trim() ? runCodeSource({ path: `${NAME}.paint.tsx`, source: text, inputs: {} }).graph : emptyStack("paint", NAME));
function written(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const after = edit(before);
  const r = writeBackStack(text, "paint", before, after, NAME);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(stackMeaning(run(r.text), "paint"), stackMeaning(after, "paint"), "the written file declares the edited document");
  return r.text;
}
/** `after` is `before` with `block` inserted and nothing else changed. */
const inserted = (before: string, after: string, block: string) => {
  assert.ok(after.includes(block), after);
  assert.equal(after.replace(block, ""), before, "nothing else changed");
};
/** The code with its line breaks and indents as single spaces: what an element says, however it is wrapped. */
const flat = (t: string) => t.replace(/\s+/g, " ").replace(/< /g, "<").replace(/ \/>/g, " />");
const top = (g: OpGraph) => stackLayers(g).at(-1)!;
const BRUSH = { kind: "round" as const, size: 8, opacity: 1, flow: 1, spacing: 0.3, jitter: 0 };

test("a whole-layer move writes the disabled mask's translated strokes and selection into the file", () => {
  const text = written("", (g) => {
    const l = addLayer(g, { name: "Ink" });
    const ink = addStroke(l.graph, l.id, { points: [{ x: 20, y: 30, pressure: 1, t: 0 }], brush: BRUSH, color: [1, 0, 0, 1] });
    const masked = addBrushMask(ink.graph, ink.id);
    const painted = addMaskStroke(masked.graph, ink.id, {
      points: [{ x: 20, y: 30, pressure: 1, t: 0 }], brush: BRUSH, color: [0, 0, 0, 1],
      selection: [{ rect: [10, 20, 30, 40] }],
    });
    return setMaskEnabled(painted.graph, ink.id, false);
  });
  const next = written(text, (g) => moveContent(g, top(g), 40, -10).graph);
  assert.match(next, /points=\{\[\[60, 20, 1, 0\]\]\}/);
  assert.match(next, /rect: \[50, 10, 30, 40\]/);
  assert.match(next, /<mask enabled=\{false\}>/);
  const selected = written(text, (g) => moveContent(g, top(g), 40, -10, [{ rect: [10, 20, 30, 40] }]).graph);
  assert.equal(selected.match(/<mask[\s\S]*?<\/mask>/)?.[0], text.match(/<mask[\s\S]*?<\/mask>/)?.[0]);
});

test("each tool's edit is its element in the code, and the code runs to the edited painting", () => {
  // A stroke inside a feathered marquee less a lasso: the selection is written on the stroke.
  let t = written("", (g) => {
    const l = addLayer(g, { name: "Layer 1", width: 400, height: 300 });
    return addStroke(l.graph, l.id, {
      points: [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 200, y: 20, pressure: 0.5, t: 16 }],
      brush: BRUSH,
      color: [1, 0, 0, 1],
      selection: [{ rect: [40, 0, 100, 80], feather: 8 }, { op: "subtract", polygon: [[60, 10], [90, 10], [75, 40]] }],
    }).graph;
  });
  assert.match(t, /selection=\{\[\{ rect: \[40, 0, 100, 80\], feather: 8 \}, \{ op: "subtract", polygon: \[\[60, 10\], \[90, 10\], \[75, 40\]\] \}\]\}/);

  // The Paint Bucket inside a magic wand's selection.
  let next = written(t, (g) => paintBucket(g, top(g), { x: 50, y: 60, tolerance: 32, contiguous: true, color: [0, 0.5, 1, 1], selection: [{ wand: [50, 60], tolerance: 10 }] }).graph);
  inserted(t, next, "      <bucket\n        x={50}\n        y={60}\n        tolerance={32}\n        contiguous\n        color={[0, 0.5, 1, 1]}\n        selection={[{ wand: [50, 60], tolerance: 10 }]}\n      />\n");
  t = next;

  // The Gradient, foreground to background.
  next = written(t, (g) => gradientFill(g, top(g), { shape: "radial", from: [100, 100], to: [200, 100], stops: [{ at: 0, color: [0, 0, 0, 1] }, { at: 1, color: [1, 1, 1, 1] }] }).graph);
  inserted(t, next, '      <gradientFill\n        shape="radial"\n        from={[100, 100]}\n        to={[200, 100]}\n        stops={[{ at: 0, color: [0, 0, 0, 1] }, { at: 1, color: [1, 1, 1, 1] }]}\n      />\n');
  t = next;

  // The Move tool: one <move>; a second drag of the same pixels rewrites its numbers, not a second element.
  next = written(t, (g) => moveContent(g, top(g), 30, -10).graph);
  inserted(t, next, "      <move dx={30} dy={-10} />\n");
  t = next;
  next = written(t, (g) => moveContent(g, top(g), 5, 5).graph);
  assert.ok(next.includes("<move dx={35} dy={-5} />") && next.split("<move").length === 2, next);
  t = next;

  // Delete: an <erase> bounded by the selection.
  next = written(t, (g) => eraseContent(g, top(g), [{ rect: [50, 30, 60, 40] }]).graph);
  inserted(t, next, "      <erase selection={[{ rect: [50, 30, 60, 40] }]} />\n");
  t = next;
  // Delete with no selection clears the layer: no selection attribute.
  next = written(t, (g) => eraseContent(g, top(g)).graph);
  inserted(t, next, "      <erase />\n");
  t = next;

  // Free Transform: one node with the frame's numbers.
  next = written(t, (g) => freeTransform(g, top(g), { cx: 60, cy: 40, scaleX: 1.5, angle: 15 }).graph);
  inserted(t, next, "      <freeTransform cx={60} cy={40} scaleX={1.5} angle={15} />\n");
  t = next;

  // A shape layer from the Rectangle tool, and a line.
  next = written(t, (g) => addShapeLayer(g, { shape: "rect", x: 20, y: 30, w: 120, h: 80, fill: [1, 0.5, 0, 1], stroke: [0, 0, 0, 1], strokeWidth: 3 }, "Rectangle 1").graph);
  assert.match(flat(next), /<rect name="Rectangle 1" visible opacity=\{1\} blend="normal" x=\{20\} y=\{30\} w=\{120\} h=\{80\} fill=\{\[1, 0\.5, 0, 1\]\} stroke=\{\[0, 0, 0, 1\]\} strokeWidth=\{3\} \/>/);
  t = next;
  t = written(t, (g) => addShapeLayer(g, { shape: "line", from: [0, 0], to: [50, 40], stroke: [0, 0, 1, 1], strokeWidth: 6 }, "Line 1").graph);
  assert.match(flat(t), /<line name="Line 1" [^>]*from=\{\[0, 0\]\} to=\{\[50, 40\]\}/);
  // Moving a shape rewrites its numbers.
  next = written(t, (g) => moveContent(g, stackLayers(g)[1]!, 10, 10).graph);
  assert.ok(flat(next).includes("x={30} y={40} w={120}"), next);
  t = next;

  // An adjustment added with a selection: the selection is an attribute of its tag.
  t = written(t, (g) => addAdjustmentLayer(g, "invert", { name: "Invert 1", adjustment: { type: "invert", selection: [{ ellipse: [0, 0, 100, 100] }] } as never }).graph);
  assert.match(flat(t), /<invert name="Invert 1" [^>]*selection=\{\[\{ ellipse: \[0, 0, 100, 100\] \}\]\} \/>/);

  // A crop: the canvas's size, and every coordinate moved by its corner.
  t = written(t, (g) => cropPainting(g, { x: 10, y: 20, width: 300, height: 200 }));
  const f = flat(t);
  assert.match(f, /<painting name="Tools" width=\{300\} height=\{200\}/);
  assert.ok(f.includes("<bucket x={40} y={40}") && f.includes("wand: [40, 40]"), t);
  assert.ok(f.includes("from={[90, 80]}") && f.includes("x={20} y={20} w={120}"), t);
  assert.ok(f.includes("rect: [30, -20, 100, 80]") && f.includes("ellipse: [-10, -20, 100, 100]"), t);
  assert.ok(f.includes("<move dx={35} dy={-5} />"), "a move is relative: a crop leaves it");
  assert.ok(f.includes("<freeTransform cx={50} cy={20} scaleX={1.5} angle={15} />"), "a transform's pivot is a canvas place");
});

test("a modified selection is written with its grow; a shape keeps no fill and its dash; a gradient fill layer is a layer", () => {
  let t = written("", (g) => {
    const l = addLayer(g, { name: "Layer 1", width: 400, height: 300 });
    return addStroke(l.graph, l.id, {
      points: [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 200, y: 20, pressure: 0.5, t: 16 }],
      brush: BRUSH,
      color: [1, 0, 0, 1],
      selection: [{ rect: [40, 0, 100, 80], grow: 8, feather: 4 }],
    }).graph;
  });
  assert.match(t, /selection=\{\[\{ rect: \[40, 0, 100, 80\], grow: 8, feather: 4 \}\]\}/);

  // No fill is no `fill` attribute; a dashed stroke is its `dash` (the pattern 2d-core's stroke reads).
  t = written(t, (g) => addShapeLayer(g, { shape: "rect", x: 10, y: 10, w: 100, h: 60, stroke: [0, 0, 0, 1], strokeWidth: 4, dash: [10, 8] }, "Outline").graph);
  assert.match(flat(t), /<rect name="Outline" visible opacity=\{1\} blend="normal" x=\{10\} y=\{10\} w=\{100\} h=\{60\} stroke=\{\[0, 0, 0, 1\]\} strokeWidth=\{4\} dash=\{\[10, 8\]\} \/>/);
  t = written(t, (g) => addShapeLayer(g, { shape: "line", from: [0, 0], to: [50, 40], stroke: [0, 0, 1, 1], strokeWidth: 6, dash: [2, 6] }, "Dotted").graph);
  assert.match(flat(t), /<line name="Dotted" [^>]*dash=\{\[2, 6\]\}/);
  const shaped = run(t);
  assert.equal(shaped.nodes[stackLayers(shaped)[1]!]!.inputs.fill, undefined, "the rect has no fill");
  assert.deepEqual(shaped.nodes[stackLayers(shaped)[2]!]!.inputs.dash, [2, 6], "the dash runs back as the editor holds it");

  // A gradient fill layer: a pixel layer whose own content is a gradient (the Layer command's edit).
  t = written(t, (g) => {
    const l = addLayer(g, { name: "Gradient Fill 1", width: 400, height: 300 });
    return gradientFill(l.graph, l.id, {
      shape: "linear",
      from: [0, 0],
      to: [0, 300],
      stops: [{ at: 0, color: [1, 0, 0, 1] }, { at: 1, color: [0, 0, 1, 1] }],
    }).graph;
  });
  assert.match(flat(t), /<layer name="Gradient Fill 1"[^>]*> <gradientFill shape="linear" from=\{\[0, 0\]\} to=\{\[0, 300\]\} stops=\{\[\{ at: 0, color: \[1, 0, 0, 1\] \}, \{ at: 1, color: \[0, 0, 1, 1\] \}\]\} \/> <\/layer>/);
  const back = run(t);
  assert.deepEqual(back.nodes[top(back)]!.inputs.stops, [{ at: 0, color: [1, 0, 0, 1] }, { at: 1, color: [0, 0, 1, 1] }], "the written file declares the gradient layer");
});
