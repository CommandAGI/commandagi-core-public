// A DRAWING IN CODE, EDITED WITH THE DRAW EDITOR'S OWN GESTURES — golden rewrites of the shipped `Poster.draw.tsx`
// (working/home+user-commandagi+examples/2d/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits the
// graph the way the editor does (a drag is `transformSubtree` of a translate, the rectangle tool is `addShape`, Group is
// `groupNodes`, Delete is `removeSubtree`), writes the edit back, and checks that the new text is the old text with the
// smallest change and that it runs to the edited drawing (the round trip). The refusals are the named cases: a
// computed attribute, an element in a loop, what the vocabulary has no tag for.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { addPage, appendConnector, appendLayer, evaluateDrawGraph, evaluateDrawPages, listPages, removePage, renamePage, rectParams, ellipseParams } from "./graph/document.js";
import { editSketchNode } from "./graph/sketch-edit.js";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";
import { installGeometryKernel } from "./graph/context.js";
import { eraseWith, roundSubpath } from "./operate.js";
import { strokeRegion } from "./ui/pathops.js";
import {
  addLayer,
  addShape,
  expandCompound,
  groupNodes,
  makeCompound,
  layerChildIds,
  listLayers,
  normalizeLayers,
  removeSubtree,
  resizePage,
  scaleAff,
  snapshotParams,
  transformSubtree,
  translateAff,
} from "./ui/graphdoc.js";
import { adoptDrawingIds, drawingMeaning, emptyDrawing, pathData, writeBackDrawing } from "./code-source.js";
import { drawCode } from "../../../domain/world/draw-code.js";

const POSTER = readFileSync(new URL("../../../../working/home+user-commandagi+examples/2d/code/Poster.draw.tsx", import.meta.url), "utf8");
const PATH = "Poster.draw.tsx";

const run = (text: string): OpGraph => (text.trim() ? runCodeSource({ path: PATH, source: text, inputs: {} }).graph : emptyDrawing("Poster"));

function written(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const after = edit(before);
  const r = writeBackDrawing(text, before, after, "Poster");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(drawingMeaning(run(r.text)), drawingMeaning(after), "the written file declares the edited drawing");
  return r.text;
}
function refused(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const r = writeBackDrawing(text, before, edit(before), "Poster");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const layer = (g: OpGraph, name: string) => listLayers(g).find((l) => l.inputs.name === name)!.id;
const child = (g: OpGraph, layerName: string, type: string) => layerChildIds(g, layer(g, layerName)).find((id) => g.nodes[id]!.type === type)!;
const move = (id: (g: OpGraph) => string, dx: number, dy: number) => (g: OpGraph) => transformSubtree(g, id(g), translateAff(dx, dy), snapshotParams(g, id(g)));

test("the shipped poster runs to the drawing it says: two layers, five shapes, a group", () => {
  const g = run(POSTER);
  assert.deepEqual(listLayers(g).map((l) => l.inputs.name), ["Artwork", "Background"], "top layer first");
  const r = evaluateDrawGraph(g);
  assert.ok(r.scene, "it renders a scene");
  assert.equal(r.scene!.surface.descriptor.extent.width, 800);
  assert.equal(Object.values(g.nodes).filter((n) => n.type === "group").length, 3);
});

test("a drag of a shape rewrites its position literals and nothing else", () => {
  const rectOf = (g: OpGraph) => layerChildIds(g, layer(g, "Artwork")).find((id) => g.nodes[id]!.inputs.w === 420)!;
  assert.equal(written(POSTER, move(rectOf, 15, -20)), replaced(POSTER, "<rect x={60} y={60} w={420}", "<rect x={75} y={40} w={420}"));
  // A group moves its shapes: the ellipse's centre and the path's d.
  const sun = (g: OpGraph) => child(g, "Artwork", "group");
  const moved = written(POSTER, move(sun, 10, 5));
  assert.equal(moved, replaced(replaced(POSTER, "cx={620} cy={180}", "cx={630} cy={185}"), 'd="M 500 330 L 740 330"', 'd="M 510 335 L 750 335"'));
});

test("a scale rewrites the size; a colour rewrites one literal", () => {
  const ellipse = (g: OpGraph) => layerChildIds(g, child(g, "Artwork", "group")).find((id) => g.nodes[id]!.type === "ellipse")!;
  const scaled = written(POSTER, (g) => transformSubtree(g, ellipse(g), scaleAff(530, 90, 2, 1), snapshotParams(g, ellipse(g))));
  assert.equal(scaled, replaced(POSTER, "<ellipse cx={620} cy={180} rx={90} ry={90}", "<ellipse cx={710} cy={180} rx={180} ry={90}"));
  const recoloured = written(POSTER, (g) => {
    const id = ellipse(g);
    return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, fill: "#ef4444" } } } };
  });
  assert.equal(recoloured, replaced(POSTER, 'rx={90} ry={90} fill="#f59e0b"', 'rx={90} ry={90} fill="#ef4444"'));
});

test("a new rectangle is a new element after the layer's last; Delete removes its lines", () => {
  const added = written(POSTER, (g) => addShape(g, layer(g, "Artwork"), "rect", rectParams(100, 300, 50, 40, { fill: "#cccccc", strokeColor: "#111111", strokeWidth: 4 }), { x: 60, y: 60 }).graph);
  assert.equal(added, replaced(POSTER, "      </group>\n    </layer>", '      </group>\n      <rect x={100} y={300} w={50} h={40} rx={0} fill="#cccccc" strokeColor="#111111" strokeWidth={4} />\n    </layer>'));
  const removed = written(POSTER, (g) => removeSubtree(g, child(g, "Artwork", "text")));
  assert.equal(removed, replaced(POSTER, '      <text text="Open studio" x={90} y={150} size={56} fill="#f8fafc" />\n', ""));
});

test("Group puts the chosen shapes into a new <group> as they were written; Undo writes them back out", () => {
  const ids = (g: OpGraph) => [child(g, "Artwork", "rect"), child(g, "Artwork", "text")];
  const grouped = written(POSTER, (g) => groupNodes(g, ids(g), "Title")!.graph);
  assert.equal(
    grouped,
    replaced(
      POSTER,
      '      <rect x={60} y={60} w={420} h={140} rx={12} fill="#0f172a" />\n      <text text="Open studio" x={90} y={150} size={56} fill="#f8fafc" />\n',
      '      <group name="Title" opacity={1} blend="source-over" visible locked={false}>\n        <rect x={60} y={60} w={420} h={140} rx={12} fill="#0f172a" />\n        <text text="Open studio" x={90} y={150} size={56} fill="#f8fafc" />\n      </group>\n',
    ),
  );
  // Undo: the editor's graph is the one before the group again; written over the grouped file it takes the group out.
  const before = run(POSTER), groupedGraph = run(grouped);
  const undone = writeBackDrawing(grouped, groupedGraph, adoptDrawingIds(before, groupedGraph), "Poster");
  assert.equal(undone.kind, "ok");
  assert.equal(drawingMeaning(run(undone.kind === "ok" ? undone.text : "")), drawingMeaning(before));
});

test("Pathfinder writes a <compound> around the shapes as they were written; it runs back to them; Expand writes one path", (t) => {
  installGeometryKernel(registerClipperKernel(builtinGeometryOperators()));
  t.after(() => installGeometryKernel(null));
  const rect = (g: OpGraph) => child(g, "Artwork", "rect");
  const compounded = written(POSTER, (g) => {
    const disc = addShape(g, layer(g, "Artwork"), "ellipse", ellipseParams(480, 200, 60, 60, { fill: "#f59e0b" }), { x: 60, y: 60 });
    return makeCompound(disc.graph, [rect(disc.graph), disc.id], "minus")!.graph;
  });
  assert.equal(
    compounded,
    replaced(
      POSTER,
      '      <rect x={60} y={60} w={420} h={140} rx={12} fill="#0f172a" />\n',
      "",
    ).replace(
      "      </group>\n    </layer>",
      '      </group>\n      <compound op="minus">\n        <rect x={60} y={60} w={420} h={140} rx={12} fill="#0f172a" />\n        <ellipse cx={480} cy={200} rx={60} ry={60} fill="#f59e0b" />\n      </compound>\n    </layer>',
    ),
  );
  // An edit of an operand is an edit of its own element: the compound stays.
  const moved = written(compounded, move((g) => Object.values(g.nodes).find((n) => n.type === "ellipse" && n.inputs.cx === 480)!.id, 10, 0));
  assert.equal(moved, replaced(compounded, "cx={480}", "cx={490}"));
  const expanded = written(moved, (g) => {
    const id = child(g, "Artwork", "compound");
    return expandCompound(g, evaluateDrawGraph(g), id, roundSubpath)!.graph;
  });
  assert.doesNotMatch(expanded, /compound|cx=\{490\}/);
  // The crescent: the title block less the disc, in the title block's paint, where the compound was.
  assert.match(expanded.replace(/\s+/g, " "), /<\/group> <path d="M 480 [^"]+ C [^"]+ L 60 200 L 60 60 L 480 60 [^"]*Z" strokeColor="#111111" strokeWidth=\{0\} fill="#0f172a" \/> <\/layer>/);
});

test("the eraser writes each piece of a line it crosses as its own <path> in the line's stroke; a compound it crosses stays a <compound>", (t) => {
  const kernel = registerClipperKernel(builtinGeometryOperators());
  installGeometryKernel(kernel);
  t.after(() => installGeometryKernel(null));
  const SHEET = `export default () => (
  <drawing name="Poster" width={400} height={300} background="#ffffff">
    <layer name="Artwork">
      <path d="M 0 50 L 200 50" strokeColor="#2563eb" strokeWidth={4} opacity={0.5} />
      <compound op="minus">
        <rect x={0} y={100} w={200} h={100} fill="#0f172a" />
        <ellipse cx={160} cy={150} rx={20} ry={20} fill="#f59e0b" />
      </compound>
    </layer>
  </drawing>
);
`;
  // One stroke down x = 100, 20 px wide: it crosses the line and the compound's back shape, and misses the disc.
  const erased = written(SHEET, (g) => {
    const ids = layerChildIds(g, layer(g, "Artwork"));
    const out = eraseWith(kernel, g, evaluateDrawGraph(g), ids, strokeRegion(kernel, [{ x: 100, y: 0 }, { x: 100, y: 300 }], 20));
    assert.deepEqual([out.changed, out.refused], [true, []]);
    return out.graph;
  });
  const flat = erased.replace(/\s+/g, " ");
  assert.match(flat, /<path d="M 0 50 L 90 50" strokeColor="#2563eb" strokeWidth=\{4\} fill="none" opacity=\{0\.5\} \/>/);
  assert.match(flat, /<path d="M 110 50 L 200 50" strokeColor="#2563eb" strokeWidth=\{4\} fill="none" opacity=\{0\.5\} \/>/);
  assert.doesNotMatch(flat, /M 0 50 L 200 50/);
  // The compound keeps its operation and its two shapes: the back one is now the rectangle less the band, the disc as it was.
  assert.match(flat, /<compound op="minus"> <path d="M 90 200 L 0 200 L 0 100 L 90 100 L 90 200 Z M 200 200 L 110 200 L 110 100 L 200 100 L 200 200 Z" strokeColor="#111111" strokeWidth=\{0\} fill="#0f172a" \/> <ellipse cx=\{160\} cy=\{150\} rx=\{20\} ry=\{20\} fill="#f59e0b" \/> <\/compound>/);
  const g = run(erased);
  const compound = child(g, "Artwork", "compound");
  // The compound draws what erasing its result would: the rectangle less the band and less the disc, two pieces, the
  // right one with the disc's hole.
  const drawn = (evaluateDrawGraph(g).outputs[compound]?.out as { shapes: { subpaths: unknown[] }[] }).shapes[0]!.subpaths;
  assert.equal(drawn.length, 3);
});

test("an empty file is written whole by its first edit: a layer and a shape", () => {
  const first = written("", (g) => {
    const n = normalizeLayers(g);
    return addShape(n, listLayers(n)[0]!.id, "ellipse", ellipseParams(50, 60, 20, 10, { fill: "#cccccc" }), { x: 60, y: 60 }).graph;
  });
  assert.equal(
    first,
    [
      "// Poster: a drawing in code. The draw editor writes each edit to this file; edit it here as well.",
      "export default () => (",
      // A drawing has no name until its code gives it one.
      '  <drawing width={1280} height={720} background="#ffffff">',
      '    <layer name="Layer 1" opacity={1} blend="source-over" visible locked={false}>',
      '      <ellipse cx={50} cy={60} rx={20} ry={10} fill="#cccccc" />',
      "    </layer>",
      "  </drawing>",
      ");",
      "",
    ].join("\n"),
  );
  // A second layer goes after the first.
  const second = written(first, (g) => addLayer(g, "composite", "Notes").graph);
  assert.ok(second.includes('    </layer>\n    <layer name="Notes" opacity={1} blend="source-over" visible locked={false} />\n  </drawing>'), second);
});

test("a placed image and a raster layer are written by the image file they name; pixels in no file are refused", () => {
  const file = (f: string) => ({ __asset: { kind: "file", $file: f, mime: "image/png" } });
  const placed = written(POSTER, (g) => addShape(g, layer(g, "Background"), "image", { x: 10, y: 20, w: 40, h: 30, ...file("harbour.png") }, { x: 60, y: 60 }).graph);
  assert.equal(placed, replaced(POSTER, 'fill="#e0f2fe" />\n', 'fill="#e0f2fe" />\n      <image src="harbour.png" x={10} y={20} w={40} h={30} />\n'));
  const scanned = written(POSTER, (g) => addShape(g, layer(g, "Background"), "raster-layer", file("scans/page 1.png"), { x: 60, y: 60 }).graph);
  assert.ok(scanned.includes('<raster-layer src="scans/page 1.png" />'), scanned);
  assert.match(
    refused(POSTER, (g) => addShape(g, layer(g, "Background"), "raster-layer", {}, { x: 60, y: 60 }).graph),
    /holds pixels that are in no file yet; a drawing in code names its image file/,
  );
  assert.match(
    refused(POSTER, (g) => addShape(g, layer(g, "Background"), "image", { src: { kind: "link", fileId: "f1" } }, { x: 60, y: 60 }).graph),
    /is linked by Drive id/,
  );
});

test("a path's subpaths are its d", () => {
  assert.equal(pathData([{ start: { x: 0, y: 0 }, segs: [{ to: { x: 1.5, y: 2 } }, { c1: { x: 1, y: 1 }, c2: { x: 2, y: 2 }, to: { x: 3, y: 3 } }, { c1: { x: 4, y: 4 }, to: { x: 5, y: 5 } }], closed: true }]), "M 0 0 L 1.5 2 C 1 1 2 2 3 3 Q 4 4 5 5 Z");
});

test("refused by name: a computed position, a shape in a loop, a shape the vocabulary has no tag for", () => {
  const computed = replaced(POSTER, "<rect x={60} y={60} w={420}", "<rect x={30 * 2} y={60} w={420}");
  const rectOf = (g: OpGraph) => layerChildIds(g, layer(g, "Artwork")).find((id) => g.nodes[id]!.inputs.w === 420)!;
  assert.match(refused(computed, move(rectOf, 5, 0)), /x is computed by `30 \* 2` in line 13; change it in the code/);
  const loop = replaced(POSTER, '      <rect x={0} y={0} w={800} h={600} fill="#e0f2fe" />', '      {[0, 400].map((x) => <rect x={x} y={0} w={400} h={600} fill="#e0f2fe" />)}');
  const firstStripe = (g: OpGraph) => layerChildIds(g, layer(g, "Background"))[0]!;
  assert.match(refused(loop, (g) => removeSubtree(g, firstStripe(g))), /runs 2 times \(a loop\)/);
  assert.match(
    refused(POSTER, (g) => appendConnector(g, child(g, "Artwork", "rect"), child(g, "Artwork", "text")).graph),
    /a connector is not written into code yet/,
  );
  // A connector's ends name anchors on the nodes it joins, which no element carries: the vocabulary has no tag.
  assert.match(
    refused(POSTER, (g) => addShape(g, layer(g, "Artwork"), "connector", {}, {}).graph),
    /a connector is not written into code yet/,
  );
  // Code writes literals: an input the graph wires is refused by name, not written as the node's value.
  assert.match(
    refused(POSTER, (g) => addShape(g, layer(g, "Artwork"), "rect", { fill: { wire: { node: layer(g, "Artwork"), port: "out" } } }, { x: 10, y: 10 }).graph),
    /fill is wired in the graph; a drawing in code writes it as a literal/,
  );
});

// ── a constrained sketch: graphics' Sketch object as the element's own data ─────────────────────────────────────

const SKETCH = (g: OpGraph) =>
  editSketchNode(g, { create: { x: 40, y: 60, unit: "mm" }, edit: { add: [{ kind: "rect", x: 0, y: 0, w: 40, h: 20 }] } });

test("a constrained sketch is a <sketch> whose geometry is its attribute; it runs back to the same sketch", () => {
  const added = written(POSTER, (g) => SKETCH(g).graph);
  assert.match(added, /\n    <sketch\n      sketch=\{\{ points: \{[^\n]*x: 40/, "the sketch object is the element's attribute");
  assert.match(added, /\n      x=\{40\}\n      y=\{60\}\n      unit="mm"\n      drawingScale=\{1\}\n/, "its placement is beside it");
  const g = run(added);
  const sketch = Object.values(g.nodes).find((n) => n.type === "sketch")!;
  const s = (sketch.inputs.sketch as { segments: Record<string, { type: string }> }).segments;
  assert.equal(Object.values(s).filter((x) => x.type === "line").length, 4, "the rectangle's four lines");
  assert.equal(sketch.inputs.unit, "mm");
  // An edit to one point rewrites the attribute, and nothing outside it.
  const moved = written(added, (h) => {
    const id = Object.values(h.nodes).find((n) => n.type === "sketch")!.id;
    const point = Object.keys((h.nodes[id]!.inputs.sketch as { points: Record<string, unknown> }).points)[0]!;
    return editSketchNode(h, { nodeId: id, edit: { set: [{ id: point, x: 12.5 }] } }).graph;
  });
  const without = (text: string) => text.replace(/\n    <sketch[\s\S]*?\n    \/>/, "");
  assert.equal(without(moved), without(added), "only the sketch element changed");
  assert.match(moved, /x: 12\.5/, "the point's new position is in the file");
  assert.match(moved, /fixed: false \},/, "the rest of the sketch is as it was");
});

test("a drawable written straight on the drawing is a layer of its first artboard", () => {
  const added = written(POSTER, (g) => appendLayer(g, "rect", rectParams(10, 20, 30, 40, { fill: "#cccccc" })).graph);
  assert.match(added, /\n    <rect x=\{10\} y=\{20\} w=\{30\} h=\{40\} /, "written on the drawing, not inside a layer");
  const g = run(added);
  assert.ok(Object.values(g.nodes).some((n) => n.type === "rect" && n.inputs.x === 10), "the file runs to the shape");
});

// ── artboards: the drawing is the first; each further page is an <artboard> after its layers ─────────────────────

const page = (g: OpGraph, i: number) => listPages(g)[i]!.compositeId;

test("two artboards run to two pages, and each renders at its own size", () => {
  const two = replaced(POSTER, "    </layer>\n  </drawing>", '    </layer>\n    <artboard name="Back" width={400} height={300} background="#eeeeee">\n      <layer name="Notes">\n        <rect x={10} y={10} w={50} h={40} fill="#111111" />\n      </layer>\n    </artboard>\n  </drawing>');
  const g = run(two);
  assert.deepEqual(listPages(g).map((p) => [p.name, p.width, p.height]), [["Poster", 800, 600], ["Back", 400, 300]]);
  const { scenes } = evaluateDrawPages(g);
  assert.equal(scenes[page(g, 1)]!.surface.descriptor.extent.width, 400);
  assert.deepEqual(listLayers(g, page(g, 1)).map((l) => l.inputs.name), ["Notes"]);
  // A drag on the second artboard rewrites its shape alone.
  const notes = (h: OpGraph) => layerChildIds(h, listLayers(h, page(h, 1))[0]!.id)[0]!;
  assert.equal(written(two, move(notes, 5, 5)), replaced(two, "<rect x={10} y={10} w={50}", "<rect x={15} y={15} w={50}"));
});

test("adding an artboard writes an <artboard> after the drawing's layers; resize, rename and delete rewrite it", () => {
  const added = written(POSTER, (g) => addPage(g, { name: "Back", width: 400, height: 300 }).graph);
  assert.match(added, /<\/layer>\n\s+<artboard name="Back" width=\{400\} height=\{300\} background="#ffffff" \/>\n\s+<\/drawing>/);
  const resized = written(added, (g) => resizePage(g, page(g, 1), 500, 250));
  assert.equal(resized, replaced(added, "width={400} height={300}", "width={500} height={250}"));
  const renamed = written(resized, (g) => renamePage(g, page(g, 1), "Reverse"));
  assert.equal(renamed, replaced(resized, 'name="Back"', 'name="Reverse"'));
  // The first artboard is the drawing: its size and name are the drawing's.
  const first = written(POSTER, (g) => renamePage(resizePage(g, page(g, 0), 900, 600), page(g, 0), "Flyer"));
  assert.equal(first, replaced(replaced(POSTER, 'name="Poster"', 'name="Flyer"'), "width={800}", "width={900}"));
  const removed = written(renamed, (g) => removePage(g, listPages(g)[1]!.id));
  assert.equal(removed, POSTER);
});

test("the editor's ids survive the file's run: a page added in the editor keeps its composite after adoption", () => {
  const before = run(POSTER);
  const added = addPage(before, { name: "Back", width: 400, height: 300 });
  const r = writeBackDrawing(POSTER, before, added.graph, "Poster");
  if (r.kind !== "ok") assert.fail(r.reason);
  const adopted = adoptDrawingIds(run(r.text), added.graph);
  assert.equal(listPages(adopted)[1]!.compositeId, added.compositeId);
  assert.ok(adopted.nodes[added.compositeId], "the composite is there under the editor's id");
});

test("saving a new drawing without an edit writes the code of the empty drawing, which opens again as the same drawing", () => {
  const before = emptyDrawing("Poster");
  const r = writeBackDrawing("", before, before, "Poster");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.ok(r.text.trim().length > 0, "the file is not empty");
  assert.equal(drawingMeaning(adoptDrawingIds(run(r.text), before)), drawingMeaning(before));
});

// A drawing an agent sends as an op graph (the host's annotate, the platform's computer_annotate) is kept as the
// `.draw.tsx` that declares it. This is the read back: the file runs to the same drawing, shape by shape.
const sent = (): OpGraph => ({
  id: "draw:sent",
  nodes: {
    composite: { id: "composite", type: "composite", inputs: { background: "#101010", "layers.1": { wire: { node: "l", port: "out" } } } },
    l: { id: "l", type: "group", label: "hint", inputs: { name: "hint", "children.1": { wire: { node: "box", port: "out" } }, "children.2": { wire: { node: "say", port: "out" } }, "children.3": { wire: { node: "arrow", port: "out" } }, "children.4": { wire: { node: "ink", port: "out" } }, "children.5": { wire: { node: "tr", port: "out" } } } },
    box: { id: "box", type: "rect", inputs: { x: 400, y: 300.5, w: 200, h: 60, fill: "none", strokeColor: "#ff2d55", strokeWidth: 4 } },
    say: { id: "say", type: "text", inputs: { x: 400, y: 260, text: 'I will click "Save" {now}', size: 24, fill: "#ff2d55" } },
    arrow: { id: "arrow", type: "path", inputs: { subpaths: [{ start: { x: 10, y: 10 }, segs: [{ to: { x: 90, y: 90 } }, { c1: { x: 100, y: 90 }, c2: { x: 110, y: 100 }, to: { x: 120, y: 120 } }], closed: false }], strokeColor: "#ffcc00", strokeWidth: 4 } },
    ink: { id: "ink", type: "brush-stroke", inputs: { points: [{ x: 1, y: 2 }, { x: 3, y: 4 }], color: "#00ff00" } },
    tr: { id: "tr", type: "transform", inputs: { in: { wire: { node: "dot", port: "out" } }, tx: 5, ty: 6 } },
    dot: { id: "dot", type: "ellipse", inputs: { cx: 50, cy: 50, rx: 4, ry: 4, fill: "#fff" } },
  },
  outputs: ["composite"],
  meta: { width: 1920, height: 1080 },
});

test("an op graph an agent sends is kept as a .draw.tsx that reads back to the same drawing", () => {
  const graph = sent();
  const kept = drawCode(graph);
  if (kept.kind !== "ok") assert.fail(kept.reason);
  assert.match(kept.text, /^export default \(\) => \(\n  <drawing width=\{1920\} height=\{1080\} background="#101010">/);
  assert.equal(drawingMeaning(run(kept.text)), drawingMeaning(graph), "the file runs to the drawing that was sent");
});

test("a graph with no size is kept in the frame it was drawn on; a poster in code is kept as it reads", () => {
  const graph = sent();
  delete graph.meta;
  const kept = drawCode(graph, { size: { width: 2560, height: 1440 } });
  if (kept.kind !== "ok") assert.fail(kept.reason);
  assert.match(kept.text, /<drawing width=\{2560\} height=\{1440\}/);
  const poster = run(POSTER), again = drawCode(poster);
  if (again.kind !== "ok") assert.fail(again.reason);
  assert.equal(drawingMeaning(run(again.text)), drawingMeaning(poster));
});

test("a drawing code cannot say is refused by name, never kept as something else", () => {
  const graph = sent();
  graph.nodes.pic = { id: "pic", type: "image", inputs: { x: 0, y: 0, __asset: { kind: "bytes" } } };
  graph.nodes.l!.inputs["children.6"] = { wire: { node: "pic", port: "out" } };
  const kept = drawCode(graph);
  assert.equal(kept.kind, "refused");
  assert.match(kept.kind === "refused" ? kept.reason : "", /pixels that are in no file/);
});
