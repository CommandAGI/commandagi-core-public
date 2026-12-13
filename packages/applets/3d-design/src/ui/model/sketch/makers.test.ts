// An equation curve and a text are kept in the file as their records (`<equation>`, `<text>`), not as the points and
// lines they make: written by the editor's writer, read by the SDK, and made again by the rebuild, where a text follows
// the points that place it.
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/sketch/makers.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { addFeature } from "@commandagi/3d-core/document";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph } from "../code-source";
import { writeThreeD } from "../data-files";
import { rebuildFromObservation } from "../rebuild-thin";
import { putEquationCurve } from "./equation";
import { DEFAULT_SKETCH_FONT, loadSketchFont } from "./fonts";
import { putText, textToContours } from "./text";

const PLATE = fileURLToPath(new URL("../../../../../../../working/home+user-commandagi+examples/vibecad/Mounting plate.3d.tsx", import.meta.url));

async function withRecords(): Promise<{ text: string; doc: ThreeDDocument; sketch: string }> {
  const text = readFileSync(PLATE, "utf8");
  const graph = runCodeSource({ path: "Mounting plate.3d.tsx", source: text, inputs: {} }).graph;
  const before = documentOfGraph(graph);
  const s: Sketch = emptySketch();
  putEquationCurve(s, { x: "50 + 5 * cos(t)", y: "5 * sin(t)", from: 0, to: 2 * Math.PI, points: 25 });
  const contours = textToContours(await loadSketchFont(DEFAULT_SKETCH_FONT), "VC", 1);
  putText(s, { text: "VC", font: DEFAULT_SKETCH_FONT, size: 8, at: [60, 0], angle: 0 }, contours);
  const after = addFeature(before, { id: "marks", name: "Marks", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch: s } as never);
  const w = writeThreeD(text, graph, before, after, "Mounting plate");
  assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
  return { text: (w as { text: string }).text, doc: after, sketch: "marks" };
}

test("the file holds the equation and the text as their records, never the points they make", async () => {
  const { text } = await withRecords();
  assert.match(text, /<equation[^>]*x="50 \+ 5 \* cos\(t\)"/);
  assert.match(text, /<text[^>]*text="VC"[^>]*font="liberation-sans"/);
  assert.doesNotMatch(text, /eq_[a-z0-9]+\.p\d/, "no made point is written");
  assert.doesNotMatch(text, /text_[a-z0-9]+\.s\d/, "no made line is written");
});

test("read back and rebuilt, the curve and the outlines are made again, and the text follows its size dimension", async () => {
  const { text } = await withRecords();
  const doc = documentOfGraph(runCodeSource({ path: "Mounting plate.3d.tsx", source: text, inputs: {} }).graph);
  const gcs = await createNodePlaneGcs();
  const built = rebuildFromObservation(doc, { documentId: doc.id, digest: "", bodies: [], errors: {}, rebuildMs: 0 }, [], gcs, new Map());
  assert.equal(built.errors.marks, undefined, String(built.errors.marks));
  const sk = built.sketches.get("marks")!.sketch;
  const eq = Object.keys(sk.equations!)[0]!;
  assert.equal((sk.segments[`${eq}.s0`] as { points: string[] }).points.length, 24, "the closed curve's 24 points");
  const t = Object.values(sk.texts!)[0]!;
  const span = (k: Sketch) => {
    const xs = k.pointOrder.filter((id) => k.points[id]!.from === t.id).map((id) => k.points[id]!.x);
    return Math.max(...xs) - Math.min(...xs);
  };
  const w8 = span(sk);
  assert.ok(w8 > 8 && w8 < 14, `"VC" 8 mm high is ${w8} mm wide`);
  // The size dimension typed 16: the solve moves the along point, and the outlines are made again from it.
  const size = Object.values(sk.constraints).find((c) => c.kind === "distance" && c.entities.includes(t.along))!;
  const f = doc.features.marks as { sketch: Sketch };
  f.sketch.constraints[size.id]!.value = 16;
  f.sketch.points[t.anchor]!.fixed = true; // where it starts held, as a position dimension would
  const again = rebuildFromObservation(doc, { documentId: doc.id, digest: "", bodies: [], errors: {}, rebuildMs: 0 }, [], gcs, new Map());
  const sk2 = again.sketches.get("marks")!.sketch;
  const w16 = span(sk2);
  assert.ok(Math.abs(w16 / w8 - 2) < 1e-6, `twice the height, twice the width (${w8} → ${w16})`);
  assert.ok(again.sketches.get("marks")!.regions.length >= 3, "the curve and the letters are closed profiles");
});
