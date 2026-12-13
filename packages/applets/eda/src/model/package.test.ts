// The circuit's KiCad boundary: an import, its attached sources and provenance, an export that reads
// back, and no KiCad text anywhere in the storage path.

import assert from "node:assert/strict";
import test from "node:test";
import {
  boardText,
  edaProjectStem,
  importLooseEdaBytes,
  importReport,
  schematicText,
  withSchematicText,
} from "./package";
import { documentNetlist, readParts, readSources } from "./circuit";
import { importKicad } from "./kicad-import";
import { PCB_TEXT, SCH_TEXT } from "./fixtures.test-util";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function project() {
  return importKicad(
    { pcbText: PCB_TEXT, schText: SCH_TEXT, proText: '{"board":{}}\n' },
    { id: "f", name: "Divider" },
  ).graph;
}

test("opening a loose KiCad member imports it, siblings and all, and records where it came from", async () => {
  const doc = await importLooseEdaBytes(utf8(PCB_TEXT), "divider.kicad_pcb", async (name) =>
    name === "divider.kicad_sch" ? (utf8(SCH_TEXT).buffer as ArrayBuffer) : null,
  );
  assert.deepEqual(
    readParts(doc).map((p) => p.params.ref),
    ["C1", "R1", "TP1"],
  );
  // The schematic came along: it supplied the symbol ids, and its drawing is attached.
  assert.equal(readParts(doc).find((p) => p.params.ref === "R1")!.params.symbol, "Device:R");
  assert.equal(schematicText(doc), SCH_TEXT);
  const provenance = (
    doc.meta as { imports?: { sourceFileName: string; members: { fileName: string }[] }[] }
  ).imports!;
  assert.equal(provenance[0]!.sourceFileName, "divider.kicad_pcb");
  assert.deepEqual(provenance[0]!.members.map((m) => m.fileName).sort(), [
    "divider.kicad_pcb",
    "divider.kicad_sch",
  ]);
  // And the report travels with the document, so what it could not carry stays answerable later.
  assert.ok(importReport(doc)!.attached.some((a) => a.name === "schematic.kicad_sch"));

  // MUST-FAIL CONTROL: a missing sibling is fine, a corrupt one is not — a Save-As must never bake
  // misnamed source text into the native document.
  await assert.rejects(
    () =>
      importLooseEdaBytes(
        utf8(PCB_TEXT),
        "divider.kicad_pcb",
        async () => utf8("nonsense").buffer as ArrayBuffer,
      ),
    /isn't a KiCad schematic/,
  );
  await assert.rejects(
    () => importLooseEdaBytes(utf8(PCB_TEXT), "divider.txt"),
    /Unsupported EDA source/,
  );
});

test("the KiCad board export reads back losslessly, and the attached texts are replaced in place", () => {
  const doc = project();
  const board = boardText(doc)!;
  const back = importKicad({ pcbText: board, schText: SCH_TEXT, proText: "{}" }, { id: "f" }).graph;
  assert.deepEqual(
    documentNetlist(back)
      .nets.map((n) => n.name)
      .sort(),
    documentNetlist(doc)
      .nets.map((n) => n.name)
      .sort(),
  );
  assert.equal(schematicText(back), SCH_TEXT);
  assert.ok(readSources(back).some((s) => s.params.role === "project"));

  // A schematic save is KiCad's own "update from schematic": the drawing is replaced AND its
  // connectivity is re-imported. R2 exists only on the sheet, so it arrives as a part with no placement.
  const updated = withSchematicText(doc, SCH_TEXT);
  assert.ok(readParts(updated).some((p) => p.params.ref === "R2"));
  assert.equal(readParts(updated).find((p) => p.params.ref === "R2")!.params.placement, undefined);
  // R1 keeps its pads — a pad is a physical fact and the schematic being silent is not an instruction.
  assert.ok(readParts(updated).find((p) => p.params.ref === "R1")!.params.pins[0]!.pad);
});

test("naming: an import's stem drops its KiCad extension", () => {
  assert.equal(edaProjectStem("divider.kicad_pcb"), "divider");
  assert.equal(edaProjectStem("divider.kicad_sch"), "divider");
});
