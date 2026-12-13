// AP242 semantic PMI read from two STEP files: one OCCT 8.0.1's XDE writer made (fixtures/step-pmi/occt-writer.step, by
// scripts/workbench/cad/step_pmi_occt_fixture.py), and ours, whose PMI OCCT's reader lists (plate.step, plate.occt.json).
// The export that writes plate.step, and OCCT's reading of it, are packages/applets/3d-design/eval/scripts/step-pmi.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readStepPmi, withStepPmi, writeStepPmi } from "./step-pmi";
import { graphDifference, pmiGraph } from "./step-pmi-graph";
import type { Annotation } from "./annotations";

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/step-pmi/${name}`, import.meta.url)), "utf8");

test("the PMI OCCT's writer puts in a file reads as annotations on its faces", () => {
  // A 60 × 40 × 10 block with a Ø10 hole through it at (30, 20): datum A on the bottom, flatness 0.05 on the top, the
  // hole's position Ø0.2 (M) and its diameter H7, the thickness 10 ±0.1. OCCT writes H7's grade as its enum's index
  // ('9') and the lower deviation without its sign: the file says H9 and +0.1, and is read as it says. Its fit has no
  // source, and its zone a RUNOUT_ZONE_DEFINITION with no orientation: read as written. An unnamed entity's id is
  // `pmi_<its instance number>`.
  const { annotations, unread } = readStepPmi(fixture("occt-writer.step"));
  assert.deepEqual(unread, []);
  assert.deepEqual(annotations, [
    { id: "pmi_435", type: "datumFeature", letter: "A", anchor: face([30, 20, 0], [0, 0, -1]) },
    { id: "pmi_462", type: "featureControlFrame", characteristic: "flatness", tolerance: 0.05, anchor: face([30, 20, 10], [0, 0, 1]) },
    { id: "pmi_466", type: "featureControlFrame", characteristic: "position", tolerance: 0.2, anchor: face([30, 20, 5]), modifier: "M", diameterZone: true, runoutZone: {} },
    { id: "pmi_444", type: "radialDimension", measure: "diameter", of: face([30, 20, 5]), center: { type: "point", at: [30, 20, 5] }, rim: { type: "point", at: [35, 20, 5] }, value: 5, tolerance: { class: "H9" }, fit: { zone: "hole", source: "" } },
    { id: "pmi_454", type: "linearDimension", a: face([30, 20, 0], [0, 0, -1]), b: face([30, 20, 10], [0, 0, 1]), value: 10, tolerance: { upper: 0.1, lower: 0.1 } },
  ]);
});

test("our file's PMI reads back as the annotations it was written from, on the same faces", () => {
  const plate = fixture("plate.step");
  const { annotations, unread } = readStepPmi(plate);
  assert.deepEqual(unread, []);
  assert.deepEqual(
    annotations.map((a) => a.id),
    // A hole's PMI is written as `<hole>#<n>`; an SDK id has no `#`, so it reads back as `<hole>_<n>`.
    ["datum_a", "datum_b", "top_flat", "side_perp", "bore_pos", "thick", "width", "bore_basic", "bore_1", "top_finish"],
  );
  // Written again onto the same geometry, the read-back annotations are the same semantic PMI on the same faces.
  const again = writeStepPmi(plate.replace(/^#\d+=.*;\n/gm, ""), { annotations });
  assert.deepEqual(again.unplaced, []);
  assert.deepEqual(graphDifference(pmiGraph(plate), pmiGraph(again.text)), { onlyA: [], onlyB: [] });
  // An import keeps the document's own annotations and numbers a read id it already has.
  const doc = withStepPmi({ annotations: [{ id: "datum_a", type: "note", text: "mine", anchor: { type: "point", at: [0, 0, 0] } } as Annotation] }, plate);
  assert.deepEqual(doc.annotations!.slice(0, 2).map((a) => a.id), ["datum_a", "datum_a_2"]);
});

test("a point on the edge of two faces names neither, and is not written", () => {
  const plate = fixture("plate.step").replace(/^#\d+=.*;\n/gm, "");
  const out = writeStepPmi(plate, { annotations: [{ id: "edge", type: "featureControlFrame", characteristic: "flatness", tolerance: 0.1, anchor: { type: "point", at: [30, 20, 10] } }] });
  assert.deepEqual(out.written, []);
  assert.match(out.unplaced[0]!.reason, /on the edge of two faces/);
  assert.equal(out.text, plate, "a file with no PMI written is the file as given (its schema too)");
});

function face(point: [number, number, number], normal?: [number, number, number]) {
  return { type: "topo", ref: { kind: "face", signature: { point, ...(normal ? { normal } : {}) } } };
}
