// SURFACE (a) — the native sheet reaches a user, and it says the two things its picture cannot show.

import test from "node:test";
import assert from "node:assert/strict";
import { demoBoard, DECLARED_NETS } from "../../demoBoard";
import { blankCircuit } from "../../model/circuit";
import { sheetView } from "./sheet-view";

test("the demo board's sheet renders from the DOCUMENT, with its wires, bodies and net names", () => {
  const view = sheetView(demoBoard());
  assert.ok(view, "the demo board has an authored sheet and this surface found none");
  assert.match(view.svg, /^<svg/);
  assert.match(view.svg, /width="100%"/, "the sheet must fill its tile, not a fixed user-unit box");
  // The picture actually contains the four kinds of thing the sheet draws.
  assert.ok(view.svg.length > 4000, `the sheet rendered ${view.svg.length} bytes, which is nothing`);
  for (const word of ["U1A", "U1B", "LM358", "AMP_OUT", "SENSE", "GND"])
    assert.ok(view.svg.includes(word), `the sheet does not draw "${word}"`);
  // …and the nets it implies are the nets the board declares. ONE derivation, drawn and listed.
  assert.deepEqual(
    view.nets.map((n) => n.name).sort(),
    Object.keys(DECLARED_NETS).sort(),
  );
  assert.deepEqual(view.dangling, [], "a dangling end is drawn as nothing and must be REPORTED");
  assert.deepEqual(view.offGrid, []);
  // THE ONLY DEGRADATION IS THE FONT, and it is a fact about the VIEWER rather than about the sheet:
  // headless node has no "monospace", so the layout is measured against Courier and the glyph shapes
  // come from whatever the browser has. It is reported rather than suppressed — that is the discipline
  // — but a REGION or a paint the backend could not honour would be a real defect and there is none.
  const real = view.report.degradations.filter(
    (d) => d.severity !== "info" && !d.code.startsWith("font-"),
  );
  assert.deepEqual(real, [], "the sheet rendered with a degradation nobody would see");
  assert.ok(
    view.report.degradations.some((d) => d.code === "font-rendering-delegated"),
    "a text-bearing scene that reports nothing about its fonts is not reporting",
  );
});

test("a document with NO sheet answers null, which is not the same as an empty sheet", () => {
  // An imported board keeps its drawing as an attachment and the KiCad surface renders that. Answering
  // with an empty canvas here would hide it behind a blank page.
  assert.equal(sheetView(blankCircuit("Imported")), null);
});
