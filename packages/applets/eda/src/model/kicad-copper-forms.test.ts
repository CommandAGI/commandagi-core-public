// ROUTED COPPER KEEPS THE FORMS IT DOES NOT MODEL — a segment, an arc and a via carry what the importer does not read
// (`locked`, `free`, `tenting`, `teardrops` …) as a pad, a footprint and a zone do, and a microvia stays `micro`: a
// microvia F.Cu → In1.Cu and a blind via F.Cu → In1.Cu name the same layers and are different, differently priced holes.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/kicad-copper-forms.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { readConductors } from "./circuit";
import { circuitToCode } from "./circuit-code";
import { openCodeDocument, withFiles, writeBackCode, type CodeDeps } from "./code-document";
import { DocumentBoard } from "../lib/model/board-view";
import { exportKicadPcb } from "./kicad-export";
import { importKicad } from "./kicad-import";

const BOARD = `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0")
  (general (thickness 1.6) (legacy_teardrops no))
  (layers
    (0 "F.Cu" signal)
    (4 "In1.Cu" signal)
    (6 "In2.Cu" signal)
    (2 "B.Cu" signal)
    (25 "Edge.Cuts" user))
  (setup
    (stackup
      (layer "F.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 1" (type "prepreg") (thickness 0.2) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "In1.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 2" (type "core") (thickness 1.06) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "In2.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 3" (type "prepreg") (thickness 0.2) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "B.Cu" (type "copper") (thickness 0.035))))
  (net 0 "")
  (net 1 "GND")
  (footprint "TestPoint:TP" (layer "F.Cu") (uuid "fp-tp1") (at 10 10)
    (property "Reference" "TP1" (at 0 -1 0))
    (pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "GND") (uuid "p1")))
  (segment (start 10 10) (end 20 10) (width 0.25) (locked yes) (layer "F.Cu") (net 1) (uuid "aaaaaaaa-0000-0000-0000-000000000001"))
  (arc (start 20 10) (mid 22.9289 11.0711) (end 24 14) (width 0.25) (locked yes) (layer "F.Cu") (net 1) (uuid "aaaaaaaa-0000-0000-0000-000000000002"))
  (via micro (at 10 10) (size 0.3) (drill 0.1) (layers "F.Cu" "In1.Cu") (net 1) (uuid "aaaaaaaa-0000-0000-0000-000000000003"))
  (via blind (at 30 10) (size 0.6) (drill 0.3) (layers "F.Cu" "In2.Cu") (net 1) (uuid "aaaaaaaa-0000-0000-0000-000000000004"))
  (via (at 24 14) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (free yes) (locked yes) (tenting (front yes) (back no)) (net 1) (uuid "aaaaaaaa-0000-0000-0000-000000000005"))
)
`;

/** The one form of `text` that holds `uuid`, with its uuid and net cut out (both are re-derived and re-written). */
function formWith(text: string, uuid: string): string {
  const at = text.indexOf(`"${uuid}"`);
  assert.ok(at >= 0, `${uuid} is in the output`);
  const start = Math.max(text.lastIndexOf("(segment", at), text.lastIndexOf("(arc", at), text.lastIndexOf("(via", at));
  return text.slice(start, text.indexOf("\n", at) >= 0 ? text.indexOf("\n", at) : undefined);
}

function assertForms(out: string, where: string) {
  const seg = formWith(out, "aaaaaaaa-0000-0000-0000-000000000001");
  assert.match(seg, /^\(segment[\s\S]*\(locked yes\)/, `${where}: the segment keeps (locked yes)`);
  const arc = formWith(out, "aaaaaaaa-0000-0000-0000-000000000002");
  assert.match(arc, /^\(arc[\s\S]*\(locked yes\)/, `${where}: the arc keeps (locked yes)`);
  const micro = formWith(out, "aaaaaaaa-0000-0000-0000-000000000003");
  assert.match(micro, /^\(via\s+micro\s/, `${where}: the microvia's word is micro, not ${micro.slice(0, 16)}`);
  const blind = formWith(out, "aaaaaaaa-0000-0000-0000-000000000004");
  assert.match(blind, /^\(via\s+blind\s/, `${where}: the blind via stays blind`);
  const through = formWith(out, "aaaaaaaa-0000-0000-0000-000000000005");
  assert.match(through, /^\(via\s+\(at /, `${where}: the through via names no kind`);
  for (const form of ["(free yes)", "(locked yes)", "(tenting (front yes) (back no))"])
    assert.ok(through.includes(form), `${where}: the through via keeps ${form}: ${through}`);
}

test("a segment, an arc and a via keep the forms the importer does not model, and a microvia stays micro", () => {
  const { graph, report } = importKicad({ pcbText: BOARD }, { id: "copper" });
  assert.deepEqual(report.dropped, [], "the report names nothing lost");
  for (const where of ["segment", "arc", "via"]) assert.ok(report.carried.some((c) => c.where === where), `the report names what a ${where} carries`);
  const micro = readConductors(graph).find((c) => c.params.uuid === "aaaaaaaa-0000-0000-0000-000000000003")!.params;
  assert.equal(micro.kind === "via" && micro.micro, true, "the microvia is micro in the document");
  const out = exportKicadPcb(graph);
  assert.ok(out);
  assertForms(out, "export");
  // A native via with no kind still derives it from its layers.
  const again = importKicad({ pcbText: out }, { id: "copper" });
  assert.deepEqual(again.report.dropped, []);
  assertForms(exportKicadPcb(again.graph)!, "a second round trip");
});

test("the carried copper forms and the microvia survive the board's code and its write-back", async () => {
  const { graph } = importKicad({ pcbText: BOARD }, { id: "copper" });
  const run: CodeDeps["run"] = async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph;
  const disk = new Map<string, string>();
  const r = await circuitToCode(graph, "Copper", { read: async (p) => disk.get(p) ?? null, run });
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  if (r.kind !== "ok") return;
  for (const f of r.files) disk.set(f.path, f.text);
  const pcb = disk.get("Copper.pcb.tsx")!;
  assert.ok(pcb.includes("(free yes)"), "the board's code holds the via's carried forms");
  const doc = await openCodeDocument("Copper.pcb.tsx", pcb, { read: async (p) => disk.get(p) ?? null, run });
  assertForms(exportKicadPcb(doc.graph)!, "the board's code");

  // The board view drags the locked segment's far end; the write-back keeps every carried form and the microvia.
  const view = new DocumentBoard(doc.graph);
  const seg = view.tracks().find((t) => t.uuid === "aaaaaaaa-0000-0000-0000-000000000001")!;
  view.setTrackEndpoints(seg.id, [{ x: 10, y: 10 }, { x: 20, y: 11 }]);
  const w = writeBackCode(doc, view.graph);
  assert.equal(w.kind, "ok", w.kind === "ok" ? "" : w.reason);
  if (w.kind !== "ok") return;
  const next = withFiles(doc, w.writes);
  const files = new Map(next.files.map((f) => [f.path, f.text]));
  const again = await openCodeDocument("Copper.pcb.tsx", files.get("Copper.pcb.tsx")!, { read: async (p) => files.get(p) ?? disk.get(p) ?? null, run });
  const out = exportKicadPcb(again.graph)!;
  assertForms(out, "the written-back code");
  assert.match(formWith(out, "aaaaaaaa-0000-0000-0000-000000000001"), /\(end 20 11\)/, "the drag was written");
});
