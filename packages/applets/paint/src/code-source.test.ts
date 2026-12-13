// PAINT AND PHOTO DOCUMENTS IN CODE, EDITED WITH THE BITMAP EDITOR'S OWN GESTURES — golden rewrites of the shipped
// `Sketch.paint.tsx` and `Harbour.img.tsx` (working/home+user-commandagi+examples/2d/code). Each case runs the file through the sandbox's
// runner (the SDK reads its JSX), edits the graph the way the editor does (`addLayer`, `addStroke`, `patchLayer` on the
// stack slot, `addAdjustmentLayer`, `setAdjustment`, `addFilter`, `moveLayer`, `removeLayer`), writes the edit back and
// checks the smallest change and the round trip (the new text runs to the edited document). The refusals are the named
// cases: pixels that are in no file, a computed attribute. A mask wired to a layer of the stack is written as
// `<mask of="Name" />`.
//
// Run:  cd packages/applets/paint && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { addAdjustmentLayer as paintAdjust, addFilter as addPaintFilter, addLayer, addStroke, moveLayer, patchLayer, removeLayer, stackLayers } from "./document";
import * as photo from "./photo/document";
import { defaultAdjustment } from "./photo/adjust";
import { adoptStackIds, emptyStack, stackMeaning, writeBackStack, type StackKind } from "./code-source";

const dir = new URL("../../../../working/home+user-commandagi+examples/2d/code/", import.meta.url);
const SKETCH = readFileSync(new URL("Sketch.paint.tsx", dir), "utf8");
const HARBOUR = readFileSync(new URL("Harbour.img.tsx", dir), "utf8");

const run = (text: string, kind: StackKind, name: string): OpGraph =>
  text.trim() ? runCodeSource({ path: `${name}.${kind === "paint" ? "paint" : "img"}.tsx`, source: text, inputs: {} }).graph : emptyStack(kind, name);

function written(text: string, kind: StackKind, name: string, edit: (g: OpGraph) => OpGraph, unfiled?: Set<string>): string {
  const before = run(text, kind, name);
  const after = edit(before);
  const r = writeBackStack(text, kind, before, after, name, unfiled);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(stackMeaning(run(r.text, kind, name), kind), stackMeaning(after, kind), "the written file declares the edited document");
  return r.text;
}
function refused(text: string, kind: StackKind, name: string, edit: (g: OpGraph) => OpGraph, unfiled?: Set<string>): string {
  const before = run(text, kind, name);
  const r = writeBackStack(text, kind, before, edit(before), name, unfiled);
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const slotNamed = (g: OpGraph, name: string) => stackLayers(g).find((id) => g.nodes[id]!.inputs.name === name)!;
const STROKE = {
  points: [
    { x: 10, y: 20, pressure: 0.5, t: 0 },
    { x: 30.25, y: 40, pressure: 0.75, t: 16 },
  ],
  brush: { kind: "round" as const, size: 8, opacity: 1, flow: 1, spacing: 0.3, jitter: 0 },
  color: [1, 0, 0, 1] as [number, number, number, number],
};

test("the shipped sketch runs to a stack: paper, then ink with one stroke chained on it", () => {
  const g = run(SKETCH, "paint", "Sketch");
  assert.deepEqual(stackLayers(g).map((id) => g.nodes[id]!.type), ["paint.fill", "paint.stroke"]);
  const stroke = g.nodes[stackLayers(g)[1]!]!;
  assert.equal(stroke.inputs.opacity, 0.9, "the stroke carries its layer's opacity (the stack reads it off the top)");
  assert.equal((stroke.inputs.points as unknown[]).length, 5);
});

test("a stroke painted on a layer is a new <stroke> in it, its points as tuples", () => {
  const text = written(SKETCH, "paint", "Sketch", (g) => addStroke(g, slotNamed(g, "Ink"), STROKE).graph);
  assert.equal(
    text,
    replaced(
      SKETCH,
      "        color={[0.12, 0.2, 0.45, 1]}\n      />\n",
      '        color={[0.12, 0.2, 0.45, 1]}\n      />\n      <stroke\n        points={[[10, 20, 0.5, 0], [30.25, 40, 0.75, 16]]}\n        brush={{ kind: "round", size: 8, opacity: 1, flow: 1, spacing: 0.3, jitter: 0 }}\n        color={[1, 0, 0, 1]}\n      />\n',
    ),
  );
});

test("a new layer goes on top of the stack; a stroke on it opens it; opacity on the stack slot is written on the layer", () => {
  const layered = written(SKETCH, "paint", "Sketch", (g) => addLayer(g, { name: "Wash", width: 480, height: 320 }).graph);
  assert.equal(layered, replaced(SKETCH, "    </layer>\n  </painting>", '    </layer>\n    <layer name="Wash" visible opacity={1} blend="normal" x={0} y={0} width={480} height={320} />\n  </painting>'));
  const painted = written(layered, "paint", "Sketch", (g) => addStroke(g, slotNamed(g, "Wash"), STROKE).graph);
  assert.ok(painted.includes('width={480} height={320}>\n      <stroke\n        points={[[10, 20, 0.5, 0]'), painted);
  // The layers panel patches the slot: the top stroke of Ink. The code says it on <layer name="Ink">.
  const faded = written(SKETCH, "paint", "Sketch", (g) => patchLayer(g, slotNamed(g, "Ink"), { opacity: 0.4, blend: "multiply" }));
  assert.equal(faded, replaced(SKETCH, '<layer name="Ink" opacity={0.9} x={0} y={0} width={480} height={320}>', '<layer name="Ink" opacity={0.4} x={0} y={0} width={480} height={320} blend="multiply">'));
});

test("reordering and removing layers move and remove their elements", () => {
  const moved = written(SKETCH, "paint", "Sketch", (g) => moveLayer(g, slotNamed(g, "Paper"), 1));
  assert.ok(moved.indexOf('<layer name="Ink"') < moved.indexOf('<fill name="Paper"'), moved);
  const removed = written(SKETCH, "paint", "Sketch", (g) => removeLayer(g, slotNamed(g, "Paper")));
  assert.equal(removed, replaced(SKETCH, '    <fill name="Paper" color={[0.98, 0.96, 0.92, 1]} />\n', ""));
});

test("an empty .paint.tsx is written whole by its first stroke", () => {
  const text = written("", "paint", "Study", (g) => {
    const l = addLayer(g, { name: "Layer 1" });
    return addStroke(l.graph, l.id, STROKE).graph;
  });
  assert.match(text, /^\/\/ Study: a paint document in code\./);
  assert.ok(text.includes('<painting name="Study" width={1920} height={1080} background={[0, 0, 0, 0]}>\n    <layer name="Layer 1" visible opacity={1} blend="normal" x={0} y={0} width={1920} height={1080}>\n      <stroke\n'), text);
});

test("a photo's adjustment slider rewrites one literal; a new adjustment is a new tag; a filter goes on its raster", () => {
  const exposure = (g: OpGraph) => photo.stackLayers(g).find((id) => g.nodes[id]!.type === "photo.adjust" && (g.nodes[id]!.inputs.adjustment as { type: string }).type === "exposure")!;
  const brighter = written(HARBOUR, "photo", "Harbour", (g) => photo.setAdjustment(g, exposure(g), { type: "exposure", ev: 0.8, offset: 0, gamma: 1 }));
  assert.equal(brighter, replaced(HARBOUR, "ev={0.35}", "ev={0.8}"));
  const levels = written(HARBOUR, "photo", "Harbour", (g) => photo.addAdjustmentLayer(g, "levels", { name: "Levels" }).graph);
  const lv = defaultAdjustment("levels") as unknown as Record<string, unknown>;
  assert.ok(levels.includes(`    <levels\n      name="Levels"\n      visible\n      opacity={1}\n      blend="normal"\n      channel="${lv.channel}"\n      inBlack={${lv.inBlack}}`), levels);
  // The editor filters the raster's stack slot: the top of its chain.
  const sharpened = written(HARBOUR, "photo", "Harbour", (g) => photo.addFilter(g, photo.stackLayers(g)[0]!, "sharpen").graph);
  assert.ok(sharpened.includes("      <gaussianBlur radius={0.5} />\n      <sharpen amount="), sharpened);
});

test("a re-run keeps the edited ids where the code means the same", () => {
  const before = run(SKETCH, "paint", "Sketch");
  const edited = addStroke(before, slotNamed(before, "Ink"), STROKE);
  const r = writeBackStack(SKETCH, "paint", before, edited.graph, "Sketch");
  assert.equal(r.kind, "ok");
  const adopted = adoptStackIds(run(r.kind === "ok" ? r.text : "", "paint", "Sketch"), edited.graph, "paint");
  assert.ok(adopted.nodes[edited.id], "the new stroke keeps the id the editor gave it");
});

test("refused by name: pixels in no file, a computed opacity", () => {
  const placed = (g: OpGraph) => addLayer(g, { name: "Photo" });
  const before = run(SKETCH, "paint", "Sketch");
  const p = placed(before);
  const r = writeBackStack(SKETCH, "paint", before, p.graph, "Sketch", new Set([p.id]));
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /Photo holds pixels that are in no file yet; a document in code names its layer's image file/);
  const computed = replaced(SKETCH, "opacity={0.9}", "opacity={0.3 * 3}");
  assert.match(refused(computed, "paint", "Sketch", (g) => patchLayer(g, slotNamed(g, "Ink"), { opacity: 0.5 })), /Ink's opacity is computed by `0.3 \* 3` in line 10/);
});

test("a mask wired to a layer of the stack is <mask of> naming that layer, and follows its name", () => {
  const maskNode = (g: OpGraph) => (g.nodes[mood(g)]!.inputs.mask as { wire: { node: string } }).wire.node;
  const text = written(HARBOUR, "photo", "Harbour", (g) => photo.patchLayer(photo.setLayerMask(g, mood(g), photo.stackLayers(g)[0]!), photo.stackLayers(g)[0]!, { name: "Sea" }));
  assert.match(text, /<mask of="Sea" \/>/, text);
  assert.equal(text.split('name="Sea"').length, 2, "the layer is written once; the mask names it");
  // Run back, the mask is the stack's layer itself, and a rename moves the name in the mask too.
  const g = run(text, "photo", "Harbour");
  assert.equal(maskNode(g), photo.stackLayers(g)[0], "the mask wires the layer the stack shows");
  const renamed = written(text, "photo", "Harbour", (x) => photo.patchLayer(x, photo.stackLayers(x)[0]!, { name: "Water" }));
  assert.match(renamed, /<mask of="Water" \/>/, renamed);
  assert.equal(renamed.includes("Sea"), false);
  // Two slots with one name: no name says which, so the mask holds a layer of its own.
  const twins = written(text, "photo", "Harbour", (x) => photo.patchLayer(x, photo.stackLayers(x)[1]!, { name: "Sea" }));
  assert.match(twins, /<mask>\s*<raster\s+name="Sea"/, twins);
});

test("two layers that mask each other are refused by name, never written round in a circle", () => {
  // A mask reads the layer it hides by its brightness; a person can wire two stack layers as each other's mask.
  // The tree is written from that graph, so the reader must stop at the circle and say where it is.
  const before = run(HARBOUR, "photo", "Harbour");
  const [a, b] = photo.stackLayers(before);
  const cyclic = photo.setLayerMask(photo.setLayerMask(before, a!, b!), b!, a!);
  const r = writeBackStack(HARBOUR, "photo", before, cyclic, "Harbour");
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /goes round in a circle/);
});

const mood = (g: OpGraph) => photo.stackLayers(g).find((id) => g.nodes[id]!.inputs.name === "Mood")!;
const GRADIENT = { shape: "linear", from: [0, 0], to: [0, 1], stops: [{ at: 0, color: [1, 1, 1, 1] }, { at: 1, color: [0, 0, 0, 1] }] };
/** Mask Mood with a gradient of its own (outside the stack), as the graph dock wires one. */
const masked = (g: OpGraph): OpGraph =>
  photo.setLayerMask({ ...g, nodes: { ...g.nodes, sky: { id: "sky", type: "photo.gradient", inputs: { ...GRADIENT } } } }, mood(g), "sky");

test("a mask is a <mask> holding its own layer: added, edited and removed in place", () => {
  const added = written(HARBOUR, "photo", "Harbour", masked);
  assert.equal(
    added,
    replaced(
      HARBOUR,
      '    <hsl name="Mood" hue={0} saturation={0.1} lightness={0} />\n',
      '    <hsl name="Mood" hue={0} saturation={0.1} lightness={0}>\n      <mask>\n        <gradient\n          shape="linear"\n          from={[0, 0]}\n          to={[0, 1]}\n          stops={[{ at: 0, color: [1, 1, 1, 1] }, { at: 1, color: [0, 0, 0, 1] }]}\n        />\n      </mask>\n    </hsl>\n',
    ),
  );
  const g = run(added, "photo", "Harbour");
  const maskId = (g.nodes[mood(g)]!.inputs.mask as { wire: { node: string } }).wire.node;
  const turned = written(added, "photo", "Harbour", (x) => ({ ...x, nodes: { ...x.nodes, [maskId]: { ...x.nodes[maskId]!, inputs: { ...x.nodes[maskId]!.inputs, to: [1, 1] } } } }));
  assert.equal(turned, replaced(added, "to={[0, 1]}", "to={[1, 1]}"));
  const removed = written(added, "photo", "Harbour", (x) => photo.setLayerMask(x, mood(x), null));
  assert.equal(removed, HARBOUR);
});

test("a mask on a filter is a <mask> in the filter's element; the shipped drive's graduated ND round-trips", () => {
  const filtered = written(HARBOUR, "photo", "Harbour", (g) => {
    const top = photo.stackLayers(g)[0]!; // the gaussianBlur on the raster
    return photo.setLayerMask({ ...g, nodes: { ...g.nodes, m: { id: "m", type: "photo.fill", inputs: { color: [1, 1, 1, 1] } } } }, top, "m");
  });
  assert.ok(filtered.includes("      <gaussianBlur radius={0.5}>\n        <mask>\n          <fill color={[1, 1, 1, 1]} />\n        </mask>\n      </gaussianBlur>\n"), filtered);
  // The seed drive's Harbour at dusk: an exposure masked by a default gradient.
  const nd = `export default () => (\n  <photo name="ND" width={160} height={90}>\n    <exposure name="Graduated ND — sky" ev={-0.55} offset={0} gamma={1}>\n      <mask>\n        <gradient />\n      </mask>\n    </exposure>\n  </photo>\n);\n`;
  const g = run(nd, "photo", "ND");
  const adj = photo.stackLayers(g)[0]!;
  const opened = written(nd, "photo", "ND", (x) => photo.setAdjustment(x, adj, { type: "exposure", ev: -0.8, offset: 0, gamma: 1 }));
  assert.equal(opened, replaced(nd, "ev={-0.55}", "ev={-0.8}"));
  assert.ok(g.nodes[adj]!.inputs.mask, "the graduated ND is masked by its gradient");
});

test("a painting's adjustment layer is the photo's tag, written into the stack and run back to a paint.adjust", () => {
  const text = written(SKETCH, "paint", "Sketch", (g) => addAdjustmentLayerTo(g));
  assert.match(text, /<curves\s+name="Curves 1"\s+visible\s+opacity=\{1\}\s+blend="normal"\s+rgb=\{\{ points: \[\[0, 0\], \[0\.25, 0\.4\], \[1, 1\]\] \}\}\s+\/>\n  <\/painting>/);
  const back = run(text, "paint", "Sketch");
  const top = back.nodes[stackLayers(back).at(-1)!]!;
  assert.equal(top.type, "paint.adjust");
  assert.deepEqual((top.inputs.adjustment as { rgb: unknown }).rgb, { points: [[0, 0], [0.25, 0.4], [1, 1]] });
});
function addAdjustmentLayerTo(g: OpGraph): OpGraph {
  return paintAdjust(g, "curves", { name: "Curves 1", adjustment: { type: "curves", rgb: { points: [[0, 0], [0.25, 0.4], [1, 1]] } } }).graph;
}

test("a photo's develop is one tag; a crop rewrites the canvas size and moves the raster, the pixels stay in their file", () => {
  let text = written(HARBOUR, "photo", "Harbour", (g) =>
    photo.addAdjustmentLayer(g, "develop", { name: "Develop", adjustment: { ...defaultAdjustment("develop"), exposure: 0.4, contrast: 12 } as never }).graph);
  assert.match(text, /<develop\s+name="Develop"[\s\S]*?exposure=\{0\.4\}[\s\S]*?contrast=\{12\}/);
  const g = run(text, "photo", "Harbour");
  const before = photo.docParams(g);
  text = written(text, "photo", "Harbour", (x) => photo.cropDocument(x, { x: 10, y: 5, width: before.width - 20, height: before.height - 10 }));
  const cropped = run(text, "photo", "Harbour");
  assert.equal(photo.docParams(cropped).width, before.width - 20);
  const raster = Object.values(cropped.nodes).find((n) => n.type === "photo.raster")!;
  assert.equal(raster.inputs.x, -10);
  assert.equal(raster.inputs.y, -5);
  assert.match(text, /src="Harbour\.png"/);
});

test("a painting's filter is its tag among the layer's strokes; a stroke after it is written after it; its slider rewrites one literal", () => {
  const filtered = written(SKETCH, "paint", "Sketch", (g) => addPaintFilter(g, slotNamed(g, "Ink"), { type: "gaussianBlur", radius: 4 }).graph);
  assert.equal(filtered, replaced(SKETCH, "        color={[0.12, 0.2, 0.45, 1]}\n      />\n", "        color={[0.12, 0.2, 0.45, 1]}\n      />\n      <gaussianBlur radius={4} />\n"));
  const back = run(filtered, "paint", "Sketch");
  const top = back.nodes[slotNamed(back, "Ink")]!;
  assert.equal(top.type, "paint.filter");
  assert.deepEqual(top.inputs.filter, { type: "gaussianBlur", radius: 4 });
  assert.equal(top.inputs.opacity, 0.9, "the filter carries its layer's opacity while it is on top");
  const painted = written(filtered, "paint", "Sketch", (g) => addStroke(g, slotNamed(g, "Ink"), STROKE).graph);
  assert.match(painted, /<gaussianBlur radius=\{4\} \/>\n      <stroke\n        points=\{\[\[10, 20, 0\.5, 0\]/);
  const tuned = written(filtered, "paint", "Sketch", (g) => patchLayer(g, slotNamed(g, "Ink"), { filter: { type: "gaussianBlur", radius: 9.5 } }));
  assert.equal(tuned, replaced(filtered, "<gaussianBlur radius={4} />", "<gaussianBlur radius={9.5} />"));
  assert.throws(() => run(replaced(filtered, "radius={4}", "radius={400}"), "paint", "Sketch"), /<gaussianBlur>: radius: must be at most 250 \(got 400\)/);
});

test("saving a new painting without an edit writes the code of the empty stack, which opens again as the same stack", () => {
  const before = emptyStack("paint", "Sketch");
  const r = writeBackStack("", "paint", before, before, "Sketch");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.ok(r.text.trim().length > 0, "the file is not empty");
  assert.equal(stackMeaning(adoptStackIds(run(r.text, "paint", "Sketch"), before, "paint"), "paint"), stackMeaning(before, "paint"));
});
