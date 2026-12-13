/**
 * The 3D editor's own operations on a document, as the api Worker and the local host run them
 * (`editor-operation-document.ts`), and what Emboss writes (`ui/model/editor-operations.ts`, which the editor's store
 * calls with the same arguments). The font and the kernel are edges this test does not run: Emboss gets its outlines
 * as a sketch, and "all edges" gets its refs from a stand-in for the kernel's answer. The real kernel and the real
 * host are in tests/workbench/operation-tools-mcp.test.mjs.
 *
 * Run:  cd packages/applets/3d-design && node --import tsx --test src/editor-operation-document.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import type { Feature, ThreeDDocument, TopoRef } from "@commandagi/3d-core/types";
import { applyThreeDEditorOperation } from "./editor-operation-document";
import { threeDEditorOperation } from "./editor-operations";
import { embossDocument } from "./ui/model/editor-operations";
import { insertLine, insertPoint } from "./ui/model/sketch/edit";

const FACE: TopoRef = { kind: "face", signature: { point: [0, 0, 5], normal: [0, 0, 1] } } as TopoRef;
const noKernel = { edges: async () => assert.fail("this operation asks no kernel") };

/** A part with a box and a sketch `s1` of one line `l` between `a` (0, 0) and `b` (20, 0). */
function part(): { doc: ThreeDDocument; line: string } {
  const sketch = emptySketch();
  const a = insertPoint(sketch, 0, 0);
  const b = insertPoint(sketch, 20, 0);
  const line = insertLine(sketch, a, b);
  let doc = addFeature(newDocument("Part"), { id: "base", name: "Box", type: "box", center: [0, 0, 0], size: [40, 30, 10], operation: "new" } as Feature);
  doc = addFeature(doc, { id: "s1", name: "Outline", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch } as Feature);
  return { doc, line };
}
const sketchOf = (doc: ThreeDDocument, id = "s1") => (doc.features[id] as Extract<Feature, { type: "sketch" }>).sketch;

test("a sketch operation edits the named sketch's named entities, and refuses what the sketch does not have", async () => {
  const { doc, line } = part();
  const before = structuredClone(sketchOf(doc));
  const moved = await applyThreeDEditorOperation(doc, threeDEditorOperation("sketchMove")!, { across: 30, up: 5, copy: true, entities: [line] }, { sketch: "s1" }, noKernel);
  const after = sketchOf(moved.doc);
  assert.equal(Object.keys(after.segments).length, 2, "the copy is a second line");
  assert.deepEqual(Object.values(after.points).map((p) => [p.x, p.y]).sort((p, q) => p[0]! - q[0]!), [[0, 0], [20, 0], [30, 5], [50, 5]]);
  assert.deepEqual(sketchOf(doc), before, "the document given is not changed");
  assert.deepEqual(moved.added, [], "a sketch edit adds no feature");

  const grid = await applyThreeDEditorOperation(doc, threeDEditorOperation("sketchPattern")!, { across: 25, up: 0, columns: 3, rows: 1, entities: [line] }, { sketch: "s1" }, noKernel);
  assert.equal(Object.keys(sketchOf(grid.doc).segments).length, 3);

  const run = (sketch: string, entities: string[]) => applyThreeDEditorOperation(doc, threeDEditorOperation("sketchOffset")!, { distance: 2, entities }, { sketch }, noKernel);
  await assert.rejects(run("s1", ["nothing"]), /s1 has no point or segment nothing/);
  await assert.rejects(run("base", [line]), /base is not a sketch of this part/);
  await assert.rejects(run("s1", []), /name the points and segments of s1/);
});

test("Fillet and Chamfer all edges take the kernel's refs of the rebuilt part, after the features before them", async () => {
  const { doc } = part();
  const refs = [{ kind: "edge", signature: { point: [0, -15, 5], length: 40, dir: [1, 0, 0] } }, { kind: "edge", signature: { point: [20, 0, 5], length: 30, dir: [0, 1, 0] } }] as TopoRef[];
  let asked: ThreeDDocument | null = null;
  const kernel = { edges: async (d: ThreeDDocument) => ((asked = d), refs) };
  const filleted = await applyThreeDEditorOperation(doc, threeDEditorOperation("filletAllEdges")!, { radius: 1.5 }, {}, kernel);
  assert.equal(asked, doc, "the kernel rebuilds the document as it is before the fillet");
  const [id] = filleted.added;
  assert.deepEqual({ ...filleted.doc.features[id!], id: undefined, consumes: undefined }, { id: undefined, consumes: undefined, name: "Fillet", type: "fillet", edges: refs, radius: 1.5 });
  const chamfered = await applyThreeDEditorOperation(doc, threeDEditorOperation("chamferAllEdges")!, { distance: 1 }, {}, kernel);
  assert.equal((chamfered.doc.features[chamfered.added[0]!] as { type: string; distance: number }).distance, 1);

  await assert.rejects(applyThreeDEditorOperation(doc, threeDEditorOperation("filletAllEdges")!, { radius: 1 }, {}, { edges: async () => [] }), /the part has no edges/);
  await assert.rejects(applyThreeDEditorOperation(newDocument("Empty"), threeDEditorOperation("filletAllEdges")!, { radius: 1 }, {}, noKernel), /the part has no body yet/);
  await assert.rejects(applyThreeDEditorOperation(doc, threeDEditorOperation("filletAllEdges")!, { radius: 1 }, {}, { edges: async () => Promise.reject(new Error("the local 3D design service is not installed")) }), /not installed/);
});

test("Emboss is a sketch on the face and an extrude out of it; Engrave cuts into it; Wrap is one feature", () => {
  const { doc } = part();
  const outlines = sketchOf(doc);
  const names = (d: ThreeDDocument) => Object.values(d.features).filter((f) => !doc.features[f.id]).map((f) => [f.type, f.name]);

  const raised = embossDocument(doc, { face: FACE, text: "A", size: 6, depth: 0.5, mode: "emboss" }, outlines);
  assert.deepEqual(names(raised), [["sketch", "Emboss Text"], ["extrude", "Emboss"]]);
  const [sketch, extrude] = Object.values(raised.features).filter((f) => !doc.features[f.id]) as [Extract<Feature, { type: "sketch" }>, Extract<Feature, { type: "extrude" }>];
  assert.deepEqual(sketch.plane, { type: "face", ref: FACE });
  assert.deepEqual([extrude.profile, extrude.distance, extrude.operation, extrude.reverse], [{ sketch: sketch.id }, 0.5, "add", false]);

  const cut = embossDocument(doc, { face: FACE, text: "A", size: 6, depth: 0.5, mode: "engrave" }, outlines);
  const engraved = Object.values(cut.features).find((f) => f.type === "extrude" && !doc.features[f.id]) as Extract<Feature, { type: "extrude" }>;
  assert.deepEqual([engraved.operation, engraved.reverse], ["cut", true], "an engraving cuts against the face's normal");

  const wrapped = embossDocument(doc, { face: FACE, text: "A", size: 6, depth: 0.5, mode: "emboss", wrap: true }, outlines);
  assert.deepEqual(names(wrapped), [["wrapText", "Wrap Emboss"]]);
});

test("an agent's text in a font file of the design's folder: read beside the document, refused only when it is not there", async () => {
  const { readFile } = await import("node:fs/promises");
  const { doc } = part();
  const ttf = new Uint8Array(await readFile(new URL("../fonts/noto-serif.ttf", import.meta.url)));
  const reads: string[] = [];
  const read = async (path: string) => (reads.push(path), path === "fonts/Serif.ttf" ? ttf : null);
  const op = threeDEditorOperation("sketchText")!;
  const own = await applyThreeDEditorOperation(doc, op, { text: "Ag", size: 10, font: "fonts/Serif.ttf" }, { sketch: "s1" }, { ...noKernel, read });
  const bundled = await applyThreeDEditorOperation(doc, op, { text: "Ag", size: 10, font: "noto-serif" }, { sketch: "s1" }, noKernel);
  const contours = (d: ThreeDDocument) => Object.values(sketchOf(d).texts ?? {}).map((t) => t.contours);
  assert.deepEqual(contours(own.doc), contours(bundled.doc), "the file's face draws what the same face bundled draws");
  assert.equal(Object.values(sketchOf(own.doc).texts ?? {})[0]!.font, "fonts/Serif.ttf", "the text names its file");
  assert.deepEqual(reads, ["fonts/Serif.ttf"], "read by its path from the document's folder");
  await assert.rejects(applyThreeDEditorOperation(doc, op, { text: "Ag", size: 10, font: "Gone.woff2" }, { sketch: "s1" }, { ...noKernel, read }), /Gone\.woff2 is not in the design's folder/);
});
