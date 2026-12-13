// A drawing of VibeCAD's Bolted flange sample on the exact kernel, end to end in pure code: a sheet of front, top, iso
// and a section view; the bore and the bolt circle dimensioned by points on the sheet (what a click on the drawing
// names, `pickOnSheet`); the model's `boreRadius` parameter changed, and the drawing follows; then PDF and DXF written and
// read back. The browser journey (tests/workbench/browser_vibecad_drawing.py) does the same by clicks.
//
// Run:  cd packages/applets/3d-design/eval && npx tsx --test scripts/vibecad-drawing.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { observeRebuild } from "@commandagi/app-3d-design/ui/model/observe";
import { withMass } from "@commandagi/3d-core/engineering";
import { renderSheet, type SheetScene } from "@commandagi/3d-core/drawing-render";
import { pickOnSheet, sheetPointOf } from "@commandagi/3d-core/drawing-pick";
import { sheetFile } from "@commandagi/3d-core/drawing-output";
import type { DrawingSheet } from "@commandagi/3d-core/drawing-sheet";
import type { Anchor, Annotation } from "@commandagi/3d-core/annotations";
import type { BodyObservation } from "@commandagi/3d-core/observation";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { readThreeD } from "./read-code.js";

const FLANGE = fileURLToPath(new URL("../../../../../working/home+user-commandagi+examples/vibecad/Bolted flange.3d.tsx", import.meta.url));

const SHEET: DrawingSheet = {
  id: "sheet",
  size: "A3",
  scale: 1,
  projection: "first-angle",
  views: [
    { id: "front", view: "front" },
    { id: "top", view: "top" },
    { id: "iso", view: "iso", scale: 0.5 },
    { id: "a", view: "section", section: { point: [0, 0, 0], normal: [0, -1, 0] } },
  ],
  hiddenLines: true,
  holeCallouts: true,
  overallDimensions: true,
  partsList: true,
  title: { drawnBy: "J. Doe", date: "2026-11-20", revision: "A" },
};

async function draw(doc: ThreeDDocument) {
  const result = rebuild(doc, (await getKernel()) as never);
  const observation = withMass(doc, observeRebuild(result as never, doc.id, ""));
  const meshes = result.meshes.map((m) => ({ id: m.id, positions: m.mesh.positions, indices: m.mesh.indices }));
  return { observation, scene: renderSheet({ sheet: SHEET, doc, observation, meshes }) };
}

/** The round edge a click on the sheet at a model point's place names, as the editor's anchor of it. */
function edgeAt(scene: SheetScene, bodies: BodyObservation[], view: string, at: [number, number, number]): Anchor {
  const v = scene.views.find((x) => x.id === view)!;
  const hit = pickOnSheet(scene, bodies, sheetPointOf(v, at), 1.5, "edge");
  assert.ok(hit, `a click at [${at}] in ${view} names an edge`);
  const e = bodies.find((b) => b.id === hit.bodyId)!.edges.find((x) => x.index === hit.index)!;
  assert.equal(e.curve?.type, "circle", `the edge at [${at}] is round`);
  return { type: "topo", ref: { kind: "edge", signature: { point: e.midpoint, length: e.length } } };
}
const centreOf = (edge: Anchor): Anchor => ({ type: "group", kind: "centre", of: [edge] });

test("the flange's drawing: views, zones, the parts list, the bore and the bolt circle follow the bore parameter", async () => {
  const doc = await readThreeD(FLANGE);
  const first = await draw(doc);
  assert.deepEqual(first.scene.warnings, []);
  const bodies = first.observation.bodies;
  // The bore's top rim and a bolt hole's, picked on the top view where the person sees them.
  const bore = edgeAt(first.scene, bodies, "top", [20, 0, 30]);
  const bolt = edgeAt(first.scene, bodies, "top", [46 + 5.5, 0, 12]);
  const annotations: Annotation[] = [
    { id: "boreD", type: "radialDimension", measure: "diameter", center: bore },
    { id: "boltCircle", type: "radialDimension", measure: "diameter", center: centreOf(bore), rim: centreOf(bolt) },
  ];
  const dimensioned = { ...doc, annotations };
  const before = await draw(dimensioned);
  if (process.env.SHEET_OUT) (await import("node:fs")).writeFileSync(process.env.SHEET_OUT, sheetFile(before.scene, "svg").text!);
  const text = (s: SheetScene, of: string) => s.dimensions.filter((d) => d.of === of).map((d) => `${d.view} ${d.text}`);
  assert.deepEqual(text(before.scene, "boreD"), ["top Ø40"]);
  assert.deepEqual(text(before.scene, "boltCircle"), ["top Ø92"]);
  // The bolt circle is drawn as a centre line; the front view has the axes of the bore and the bolt holes.
  assert.ok(before.scene.lines.some((l) => l.view === "top" && l.kind === "center" && l.points.length === 65), "the bolt circle's centre line");
  assert.ok(before.scene.lines.filter((l) => l.view === "front" && l.kind === "center").length >= 2, "centre lines in the front view");
  // The section is hatched, and its cutting line is on the top view.
  assert.ok(before.scene.lines.some((l) => l.view === "a" && l.kind === "hatch"), "the section's hatching");
  assert.ok(before.scene.texts.some((t) => t.view === "a" && t.text.startsWith("SECTION A-A")));
  // The holes: six bolt holes in the table; the parts list says one flange, with a balloon in the iso view.
  assert.ok(before.scene.dimensions.some((d) => d.kind === "hole" && d.text.startsWith("6× Ø11")), JSON.stringify(before.scene.dimensions.filter((d) => d.kind === "hole")));
  assert.deepEqual(before.scene.dimensions.filter((d) => d.kind === "balloon").map((d) => [d.view, d.text]), [["iso", "1"]]);
  assert.ok(["ITEM", "Bolted flange", "QTY"].every((t) => before.scene.texts.some((x) => x.view === "parts" && x.text === t)), "the parts list");
  // The frame's zones: A3 is cut into 8 columns and 6 rows (about 50 mm each).
  for (const z of ["1", "8", "A", "F"]) assert.ok(before.scene.texts.some((t) => t.kind === "label" && !t.view && t.text === z), `zone ${z}`);
  assert.deepEqual([before.scene.title.drawnBy, before.scene.title.date, before.scene.title.revision, before.scene.title.title], ["J. Doe", "2026-11-20", "A", "Bolted flange"]);

  // The model changes: the bore from R20 to R25. Nothing of the drawing is edited.
  const wider = { ...dimensioned, parameters: { ...dimensioned.parameters, boreRadius: { ...dimensioned.parameters.boreRadius!, value: 25 } } };
  const after = await draw(wider);
  assert.deepEqual(after.scene.warnings, []);
  assert.deepEqual(text(after.scene, "boreD"), ["top Ø50"]);
  assert.deepEqual(text(after.scene, "boltCircle"), ["top Ø92"]);

  // PDF and DXF, read back: the PDF has one page of A3 in points; the DXF's text holds the new bore.
  const pdf = sheetFile(after.scene, "pdf").bytes!;
  const pdfText = new TextDecoder("latin1").decode(pdf);
  assert.ok(pdfText.startsWith("%PDF-1."), "a PDF");
  const box = pdfText.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/);
  assert.ok(box, "a page box");
  assert.ok(Math.abs(Number(box[1]) - (420 / 25.4) * 72) < 0.5 && Math.abs(Number(box[2]) - (297 / 25.4) * 72) < 0.5, `A3 in points: ${box[1]} × ${box[2]}`);
  assert.match(pdfText, /%%EOF\s*$/);
  const dxf = sheetFile(after.scene, "dxf").text!.split("\n");
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < dxf.length; i += 2) pairs.push([dxf[i]!.trim(), dxf[i + 1]!.trim()]);
  assert.deepEqual(pairs.at(-1), ["0", "EOF"]);
  const texts = pairs.flatMap(([c], i) => (c === "1" && pairs.slice(Math.max(0, i - 8), i).some(([k, v]) => k === "0" && v === "TEXT") ? [pairs[i]![1]] : []));
  assert.ok(texts.includes("%%c50"), `the DXF's texts: ${texts.filter((t) => t.startsWith("%%c")).join(", ")}`);
  assert.ok(texts.includes("%%c92"));
  assert.ok(pairs.some(([c, v]) => c === "8" && v === "HATCH"), "the hatching on its layer");
});
