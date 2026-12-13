// A PART'S ENGINEERING DATA IN CODE (docs/eda-authoring.md § a part's engineering data): the fields a schematic part
// states (`partNumber`, `manufacturer`, `mpn`, `rating`, `attrs`) are KiCad `property` forms on the part. They reach
// the board's footprint over its library's own (the schematic's win, as KiCad's update from the schematic), the KiCad
// board export, and come back: a field the board view changes is written into the schematic's file.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/part-fields.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { netLabelSchematic, netLabelSymbolLibrary } from "../lib/layout/kicad";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "../lib/model/board-view";
import { exportBom } from "../lib/export/bom";
import { exportKicadPcb } from "./kicad-export";
import { readParts, setPartField } from "./circuit";
import { fieldsOf } from "../lib/model/kicad-forms";
import { assignFootprint } from "./schematic/board-authoring";
import { assignLibraryFootprint } from "./schematic/library-authoring";
import type { OpGraph } from "@commandagi/document/graph";
import { circuitHasBoard } from "./files";
import { codeMeaning, openCodeDocument, withFiles, writeBackCode, type CircuitCode, type CodeDeps } from "./code-document";

const R_0805 = `(footprint "R_0805" (version 20240108) (generator commandagi-test) (layer "F.Cu") (attr smd)
  (property "Manufacturer" "Generic" (at 0 0 0) (layer "F.Fab") (hide yes))
  (property "Reference" "REF**" (at 0 -1.65 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (pad "1" smd roundrect (at -0.9125 0) (size 1.025 1.4) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25))
  (pad "2" smd roundrect (at 0.9125 0) (size 1.025 1.4) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25)))
`;
const SCH = `export default () => (
  <group name="Parts">
    <voltagesource name="V1" voltage="9" schX={114.3} schY={114.3} />
    <resistor name="R1" resistance="3k" schX={114.3} schY={88.9} partNumber="MF-R-3K" manufacturer="Yageo" mpn="RC0805FR-073KL" rating="0.125 W" />
    <resistor name="R2" resistance="1.5k" schX={139.7} schY={88.9} />
    <ground name="#PWR1" schX={139.7} schY={114.3} />
    <trace from=".V1 > .pos" to=".R1 > .pin1" />
    <trace from=".R1 > .pin2" to=".R2 > .pin1" />
    <trace from=".R2 > .pin2" to=".#PWR1 > .pin1" />
    <trace from=".V1 > .neg" to=".#PWR1 > .pin1" />
  </group>
);
`;
const PCB = `export default () => (
  <board schematic="Parts.sch.tsx" width={40} height={30} core={1.5} copper={0.035}>
    <component name="R1" footprint="parts:R_0805" library="parts.pretty" pcbX={10} pcbY={10} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={10} />
    <component name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />
  </board>
);
`;
const FILES: Record<string, string> = { "Parts.sch.tsx": SCH, "Parts.pcb.tsx": PCB, "parts.pretty/R_0805.kicad_mod": R_0805 };
const deps = (files: Record<string, string>): CodeDeps => ({
  read: async (p) => files[p] ?? null,
  run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph,
});
const open = (name: string, files = FILES) => openCodeDocument(name, files[name]!, deps(files));

/** The board view's edit, written back; the written files run to the edited circuit. → the files written. */
async function written(doc: CircuitCode, edit: (b: DocumentBoard) => void): Promise<Record<string, string>> {
  const board = new DocumentBoard(doc.graph);
  edit(board);
  const r = writeBackCode(doc, board.graph);
  if (r.kind !== "ok") assert.fail(r.reason);
  const next = withFiles(doc, r.writes);
  const files = { ...FILES, ...Object.fromEntries(next.files.map((f) => [f.path, f.text])) };
  const again = await openCodeDocument(doc.files[0]!.path, files[doc.files[0]!.path]!, deps(files));
  assert.equal(codeMeaning(doc.kind, again.graph), codeMeaning(doc.kind, board.graph), "the written files declare the edited circuit");
  return Object.fromEntries(r.writes.map((w) => [w.path, w.text]));
}
const r1 = (b: DocumentBoard) => b.footprints().find((f) => f.ref === "R1")!;

test("a schematic part's fields are its footprint's properties over its library's, in the BOM and the KiCad board", async () => {
  const doc = await open("Parts.pcb.tsx");
  const board = new DocumentBoard(doc.graph);
  assert.deepEqual(
    { ...r1(board).properties },
    { Manufacturer: "Yageo", Reference: "R1", "CommandAGI IPN": "MF-R-3K", MPN: "RC0805FR-073KL", Rating: "0.125 W" },
  );
  assert.match(exportBom(board), /^R1,3k,parts:R_0805,1,MF-R-3K,Yageo,RC0805FR-073KL$/m);
  const pcb = exportKicadPcb(doc.graph)!;
  const footprint = pcb.slice(pcb.indexOf('(footprint "parts:R_0805"'));
  assert.match(footprint, /\(property "MPN" "RC0805FR-073KL"/);
  assert.match(footprint, /\(property "CommandAGI IPN" "MF-R-3K"/);
  assert.match(footprint, /\(property "Manufacturer" "Yageo"/);
  assert.doesNotMatch(pcb, /"Generic"/, "the schematic's Manufacturer replaces the library's");
});

test("a library part whose symbol names its footprint keeps its fields on the board: the BOM and the KiCad board have its MPN", async () => {
  // Most KiCad IC symbols state a Footprint field (AP2112K-3.3: Package_TO_SOT_SMD:SOT-23-5); that is a schematic fact.
  const sym = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor")
  (symbol "REG" (in_bom yes) (on_board yes)
    (property "Reference" "U" (at 0 0 0)) (property "Value" "REG" (at 0 0 0))
    (property "Footprint" "parts:R_0805" (at 0 0 0))
    (symbol "REG_1_1"
      (pin power_in line (at -5.08 0 0) (length 2.54) (name "IN") (number "1"))
      (pin power_out line (at 5.08 0 180) (length 2.54) (name "OUT") (number "2")))))
`;
  const files = {
    "Reg.sch.tsx": `export default () => (
  <group name="Reg">
    <part name="U1" symbol="parts:REG" library="parts.kicad_sym" value="REG" schX={50.8} schY={50.8} mpn="AP2112K-3.3TRG1" manufacturer="Diodes" />
    <netlabel net="IN" connection=".U1 > .pin1" />
    <netlabel net="OUT" connection=".U1 > .pin2" />
  </group>
);
`,
    "Reg.pcb.tsx": `export default () => (
  <board schematic="Reg.sch.tsx" width={20} height={20} core={1.5} copper={0.035}>
    <component name="U1" footprint="parts:R_0805" library="parts.pretty" pcbX={10} pcbY={10} />
  </board>
);
`,
    "parts.kicad_sym": sym,
    "parts.pretty/R_0805.kicad_mod": R_0805,
  };
  const doc = await open("Reg.pcb.tsx", files);
  const board = new DocumentBoard(doc.graph);
  assert.match(exportBom(board), /^U1,REG,parts:R_0805,1,,Diodes,AP2112K-3\.3TRG1$/m);
  assert.match(exportKicadPcb(doc.graph)!, /\(property "MPN" "AP2112K-3\.3TRG1"/);
});

const kicadCli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));
test("KiCad's BOM of the sheet written for its checks (`netLabelSchematic`) has each part's maker and MPN", { skip: kicadCli ? false : "kicad-cli is not installed" }, async () => {
  const doc = await open("Parts.pcb.tsx");
  const dir = mkdtempSync(path.join(os.tmpdir(), "cagi-fields-"));
  try {
    writeFileSync(path.join(dir, "Parts.kicad_sch"), netLabelSchematic(doc.graph, "Parts"));
    writeFileSync(path.join(dir, "Parts.kicad_sym"), netLabelSymbolLibrary(doc.graph, "Parts"));
    writeFileSync(path.join(dir, "sym-lib-table"), '(sym_lib_table (version 7) (lib (name "Parts") (type "KiCad") (uri "${KIPRJMOD}/Parts.kicad_sym") (options "") (descr "")))\n');
    execFileSync(kicadCli!, ["sch", "export", "bom", "--fields", "Reference,Manufacturer,MPN", "-o", path.join(dir, "bom.csv"), path.join(dir, "Parts.kicad_sch")], { stdio: "pipe" });
    assert.match(readFileSync(path.join(dir, "bom.csv"), "utf8"), /^"R1","Yageo","RC0805FR-073KL"$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a field the board view sets on a part is written into the schematic's code: a named argument, else attrs", async () => {
  const doc = await open("Parts.pcb.tsx");
  const files = await written(doc, (b) => {
    b.setFootprintProperty(r1(b).id, "MPN", "RC0805JR-073KL");
    b.setFootprintProperty(r1(b).id, "Rating", "");
    b.setFootprintProperty(r1(b).id, "Tolerance", "5%");
    b.setFootprintProperty(b.footprints().find((f) => f.ref === "R2")!.id, "MPN", "RC0805FR-071K5L");
  });
  assert.deepEqual(Object.keys(files), ["Parts.sch.tsx"], "the board's file says nothing of a part's fields");
  const sch = files["Parts.sch.tsx"]!;
  assert.match(sch, /<resistor name="R1" resistance="3k" schX=\{114\.3\} schY=\{88\.9\} partNumber="MF-R-3K" manufacturer="Yageo" mpn="RC0805JR-073KL" attrs=\{\{ ?Tolerance: "5%" ?\}\} \/>/);
  assert.match(sch, /<resistor name="R2" resistance="1\.5k" schX=\{139\.7\} schY=\{88\.9\} mpn="RC0805FR-071K5L" \/>/);
});

test("a footprint the editor puts on a part keeps the part's fields the schematic's: the board's file says none of them", async () => {
  const doc = await open("Parts.sch.tsx", { "Parts.sch.tsx": SCH });
  for (const put of [(g: OpGraph) => assignFootprint(g, "R1", "smd-0805"), (g: OpGraph) => assignLibraryFootprint(g, "R1", R_0805, { footprint: "parts:R_0805", library: "parts.pretty" })]) {
    const next = put(doc.graph);
    assert.equal(fieldsOf(readParts(next).find((p) => p.params.ref === "R1")!.params.foreign).get("Manufacturer"), "Yageo");
    const r = writeBackCode(doc, next);
    if (r.kind !== "ok") assert.fail(r.reason);
    const sch = r.writes.find((w) => w.path === "Parts.sch.tsx")?.text ?? SCH;
    assert.match(sch, /partNumber="MF-R-3K" manufacturer="Yageo" mpn="RC0805FR-073KL" rating="0\.125 W"/);
    for (const w of r.writes.filter((w) => w.path !== "Parts.sch.tsx")) assert.doesNotMatch(w.text, /RC0805FR-073KL|Yageo/, w.path);
  }
});

test("a schematic alone keeps its parts' fields: no board, and a field edit is written back", async () => {
  const doc = await open("Parts.sch.tsx", { "Parts.sch.tsx": SCH });
  assert.equal(circuitHasBoard(doc.graph), false, "fields are the schematic's, not a board");
  const next = setPartField(setPartField(setPartField(doc.graph, "R1", "Manufacturer", "Vishay"), "R1", "Datasheet", "https://example.com/r.pdf"), "R1", "LCSC Part", "C17414");
  const r = writeBackCode(doc, next);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.deepEqual(r.writes.map((w) => w.path), ["Parts.sch.tsx"]);
  // A logistics field is written as its argument (docs/formats.md § logistics), never into attrs.
  assert.match(r.writes[0]!.text, /manufacturer="Vishay" mpn="RC0805FR-073KL" rating="0\.125 W" suppliers=\{\[\{ ?name: "LCSC", sku: "C17414" ?\}\]\} datasheet="https:\/\/example\.com\/r\.pdf" \/>/);
});
