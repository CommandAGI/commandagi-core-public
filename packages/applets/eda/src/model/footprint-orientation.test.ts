/**
 * ONE FOOTPRINT, ONE LIBRARY FORM, WHATEVER SIDE AND TURN EACH PART TAKES.
 *
 * The board's code writes each footprint once into `<stem>.pretty/` (`circuit-code.ts`), and a part's library form is
 * the footprint in its own frame: `exportKicadMod` writes a part on the bottom flipped back (`kicad-export.ts`), and
 * the pads keep their own angles. So the placer (`scripts/workbench/route-board.py`) may put two parts of one footprint
 * at other sides and other turns: the library still holds one form, and each part keeps its own place.
 *
 * Two real boards, one part turned and the part it shares a footprint with flipped, written as code: one file for that
 * footprint, the text of the untouched part, and each part where it was put when the board is read back. Two parts of
 * one footprint whose pads really differ are two files of the library, each part reading back its own.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import { importKicad } from "./kicad-import";
import { readParts } from "./circuit";
import { circuitToCode } from "./circuit-code";
import { exportKicadMod } from "./kicad-export";
import { openCodeDocument } from "./code-document";
import { projectBoard } from "../lib/model/board-view";

const run: Parameters<typeof openCodeDocument>[2]["run"] = async (path, source, inputs) =>
  runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph;
const board = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** A part's footprint as the board view reads it: the side it is on, its turn, and each pad's place in its frame. */
function footprintOf(graph: OpGraph, ref: string) {
  const fp = projectBoard(graph).footprints().find((f) => f.ref === ref)!;
  return {
    layer: fp.layer,
    rot: round(fp.rot),
    pads: fp.pads
      .map((p) => ({ number: p.number, local: [round(p.local.x), round(p.local.y)], rot: round(p.rot), layers: p.layers }))
      .sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true })),
  };
}

const cases = [
  { what: "indicator", board: "../../../../../working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb", turned: "TP1", flipped: "TP2", footprint: "TestPoint:TestPoint_Pad_3.0x3.0mm" },
  { what: "eeg-air", board: "../../../../../tests/workbench/fixtures/kicad/eeg-air/eeg-air.kicad_pcb", turned: "C1", flipped: "C2", footprint: "Capacitor_SMD:C_0805_2012Metric" },
] as const;

for (const c of cases) {
  test(`${c.what}: two parts of one footprint at different sides and turns are one library form`, async () => {
    const { graph } = importKicad({ pcbText: board(c.board) }, { id: c.what });
    const ids = new Map(projectBoard(graph).footprints().map((f) => [f.ref, f.id]));
    // The library form of the part no one moved: what both parts must still be.
    const form = exportKicadMod(readParts(graph).find((p) => p.params.ref === c.turned)!.params);
    assert.ok(readParts(graph).some((p) => p.params.footprint === c.footprint && p.params.ref === c.flipped));

    const view = projectBoard(graph);
    const at = (ref: string) => view.footprints().find((f) => f.ref === ref)!;
    view.setFootprintPlacement(ids.get(c.turned)!, at(c.turned).at.x, at(c.turned).at.y, 90);
    view.flipFootprint(ids.get(c.flipped)!);
    assert.notEqual(footprintOf(view.graph, c.flipped).layer, footprintOf(graph, c.flipped).layer, `${c.flipped} is on the other side`);

    const written = await circuitToCode(view.graph, "board", { read: async () => null, run });
    assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
    if (written.kind !== "ok") return;
    const library = written.files.filter((f) => f.path.endsWith(`/${c.footprint.slice(c.footprint.indexOf(":") + 1)}.kicad_mod`));
    assert.deepEqual(library.map((f) => f.path), [`board.pretty/${c.footprint.slice(c.footprint.indexOf(":") + 1)}.kicad_mod`], "one form for the one footprint");
    assert.equal(library[0]!.text, form, "the library holds the footprint, not one part's turn or side");

    // The board read back from what was written puts each part where it was put: the turn, the side, and the pads in
    // that part's own frame.
    const disk = new Map(written.files.map((f) => [f.path, f.text]));
    const { graph: back } = await openCodeDocument("board.pcb.tsx", disk.get("board.pcb.tsx")!, {
      read: async (p) => disk.get(p) ?? null,
      run,
    });
    for (const ref of [c.turned, c.flipped]) {
      assert.deepEqual(footprintOf(back, ref), footprintOf(view.graph, ref), `${ref} reads back as it was placed`);
    }
  });
}

test("two parts of one footprint whose pads differ are two files, and each part reads back its own pads", async () => {
  const { graph } = importKicad({ pcbText: board("../../../../../working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb") }, { id: "indicator" });
  const tp = readParts(graph).find((p) => p.params.ref === "TP2")!;
  const pins = tp.params.pins.map((p) => (p.pad ? { ...p, pad: { ...p.pad, size: { ...p.pad.size, w: p.pad.size.w + 0.2 } } } : p));
  graph.nodes[tp.node.id] = { ...tp.node, inputs: { ...tp.node.inputs, pins } } as typeof tp.node;
  const written = await circuitToCode(graph, "board", { read: async () => null, run });
  assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
  if (written.kind !== "ok") return;
  const disk = new Map(written.files.map((f) => [f.path, f.text]));
  assert.deepEqual(
    written.files.map((f) => f.path).filter((p) => p.includes("TestPoint_Pad_3.0x3.0mm")),
    ["board.pretty/TestPoint_Pad_3.0x3.0mm.kicad_mod", "board.pretty/TestPoint_Pad_3.0x3.0mm 2.kicad_mod"],
  );
  // The part still names the footprint it is; its library names the file of its variant.
  assert.match(disk.get("board.pcb.tsx")!, /name="TP2"\s+footprint="TestPoint:TestPoint_Pad_3\.0x3\.0mm"\s+library="board\.pretty\/TestPoint_Pad_3\.0x3\.0mm 2\.kicad_mod"/);
  const { graph: back } = await openCodeDocument("board.pcb.tsx", disk.get("board.pcb.tsx")!, { read: async (p) => disk.get(p) ?? null, run });
  for (const ref of ["TP1", "TP2"]) assert.deepEqual(footprintOf(back, ref), footprintOf(graph, ref), `${ref} reads back with its own pads`);
});
