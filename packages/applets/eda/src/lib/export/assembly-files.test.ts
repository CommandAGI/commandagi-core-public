// THE ASSEMBLY HOUSES' FILES IN THEIR OWN COLUMNS. JLCPCB's uploader reads its BOM by `Comment, Designator, Footprint,
// JLCPCB Part #（optional）` and its placement file by `Designator, Mid X, Mid Y, Layer, Rotation` (its sample files,
// read 2026-11-08); PCBWay's BOM by the columns of its Sample_BOM_PCBWay.xlsx. A board in code, its parts with LCSC
// numbers, a part excluded from the BOM (a test point) and one with no LCSC number: each file has the documented header,
// the assembled parts only, the designators of one LCSC part on one row, and the positions of KiCad's position file.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/export/assembly-files.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "../model/board-view";
import { openCodeDocument, type CodeDeps } from "../../model/code-document";
import { exportPickPlace } from "./pickplace";
import { assembledParts, exportJlcpcbBom, exportJlcpcbCpl, exportPcbwayBom, JLCPCB_BOM_HEADER, JLCPCB_CPL_HEADER, PCBWAY_BOM_HEADER } from "./assembly-files";

const CIRCUIT = `import { board, circuit, component, net, footprints as fp } from "commandagi/design";
const lcsc = (sku) => [{ name: "LCSC", sku, currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 0.002 }] }];
const tp = { name: "TestPoint:TestPoint_Pad_D1.0mm", pads: [{ number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu", "F.Mask"] } }], attr: ["smd", "exclude_from_bom"] };
export default () => circuit("Asm", () => {
  board({ width: 30, height: 20 });
  const r1 = component({ ref: "R1", value: "10k", footprint: fp.chip("0402", "R"), at: { x: 5, y: 5 }, suppliers: lcsc("C25744"), manufacturer: "UNI-ROYAL", mpn: "0402WGF1002TCE" });
  const r2 = component({ ref: "R2", value: "10k", footprint: fp.chip("0402", "R"), at: { x: 10, y: 5, rot: 90 }, suppliers: lcsc("C25744"), manufacturer: "UNI-ROYAL", mpn: "0402WGF1002TCE" });
  const c1 = component({ ref: "C1", value: "100nF", footprint: fp.chip("0402", "C"), at: { x: 15, y: 12, side: "bottom", rot: 180 }, suppliers: lcsc("C1525") });
  const j1 = component({ ref: "J1", value: "header", footprint: fp.pinHeader(2), at: { x: 25, y: 8 } });
  const tp1 = component({ ref: "TP1", value: "GND", footprint: tp, at: { x: 25, y: 16 } });
  net("A", r1.pin(1), r2.pin(1), j1.pin(1));
  net("GND", r1.pin(2), r2.pin(2), c1.pin(1), c1.pin(2), j1.pin(2), tp1.pin(1));
});
`;
const FILES: Record<string, string> = {
  "asm.circuit.ts": CIRCUIT,
  "Asm.sch.tsx": `export default () => (<group name="Asm"><code name="asm" source="asm.circuit.ts" /></group>);\n`,
};
const deps: CodeDeps = {
  read: async (p) => FILES[p] ?? null,
  run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph,
};
const board = async () => new DocumentBoard((await openCodeDocument("Asm.sch.tsx", FILES["Asm.sch.tsx"]!, deps)).graph);
const lines = (csv: string) => csv.trim().split("\n");

test("JLCPCB's BOM: its documented header, one row per LCSC part with its designators joined by commas", async () => {
  const b = await board();
  const bom = lines(exportJlcpcbBom(b));
  assert.equal(bom[0], JLCPCB_BOM_HEADER.join(","));
  assert.deepEqual(JLCPCB_BOM_HEADER, ["Comment", "Designator", "Footprint", "JLCPCB Part #（optional）"]);
  assert.deepEqual(bom.slice(1), ['100nF,C1,C_0402_1005Metric,C1525', '10k,"R1,R2",R_0402_1005Metric,C25744']);
  assert.deepEqual(assembledParts(b, "LCSC Part"), { placed: assembledParts(b, "LCSC Part").placed, unsourced: ["J1"], excluded: ["TP1"] });
});

test("JLCPCB's CPL: its documented header, KiCad's positions with units, Top or Bottom, the assembled parts only", async () => {
  const b = await board();
  const cpl = lines(exportJlcpcbCpl(b));
  assert.deepEqual(JLCPCB_CPL_HEADER, ["Designator", "Mid X", "Mid Y", "Layer", "Rotation"]);
  assert.equal(cpl[0], JLCPCB_CPL_HEADER.join(","));
  const pos = new Map(lines(exportPickPlace(b)).slice(1).map((l) => [l.split(",")[0], l.split(",")]));
  assert.equal(cpl.length, 4, "C1, R1 and R2: not the header J1 (no LCSC part) nor the test point TP1");
  for (const row of cpl.slice(1)) {
    const [ref, x, y, layer, rot] = row.split(",");
    const p = pos.get(ref!)!;
    assert.equal(x, `${p[2]}mm`);
    assert.equal(y, `${p[3]}mm`);
    assert.equal(Number(rot), Number(p[4]));
    assert.equal(layer, p[5] === "bottom" ? "Bottom" : "Top");
  }
  assert.match(cpl.find((r) => r.startsWith("C1,"))!, /,Bottom,180$/);
  assert.match(cpl.find((r) => r.startsWith("R2,"))!, /^R2,10\.0000mm,-5\.0000mm,Top,90$/);
});

test("PCBWay's BOM: its sample's columns, the maker and MPN, SMD or THT, the LCSC number as a note", async () => {
  const bom = lines(exportPcbwayBom(await board()));
  assert.equal(bom[0], PCBWAY_BOM_HEADER.join(","));
  assert.deepEqual(bom.slice(1), [
    "1,C1,1,,,100nF,C_0402_1005Metric,SMD,LCSC C1525",
    "2,J1,1,,,header,PinHeader_1x02_P2.54mm_Vertical,THT,",
    '3,"R1,R2",2,UNI-ROYAL,0402WGF1002TCE,10k,R_0402_1005Metric,SMD,LCSC C25744',
  ]);
});
