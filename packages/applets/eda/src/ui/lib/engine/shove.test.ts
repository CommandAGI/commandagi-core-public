// SHOVE ROUTING ON A BOARD WHOSE SCHEMATIC OWNS THE NETS. Copper on such a board is on a net only through the
// terminals it names, so a shove that adds copper with no terminals writes a file that does not open again. The case
// runs the two calls the Track tool makes with its shove option on (`shoveRoute`, then `applyShove`), writes the board
// code, and runs the code again. The track pushed aside bends: its ends stay on its pads, so DRC still finds it
// connected (it slid off them once, and DRC reported the pins as unconnected).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/ui/lib/engine/shove.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { Pt } from "../../../lib/core/geometry";
import { DocumentBoard } from "../../../lib/model/board-view";
import { TouchesNothingError } from "../../../lib/model/board-operations";
import { boardMeaningKey, joinBoardCode, writeBackBoard } from "../../../model/board-code";
import { readConductors } from "../../../model/circuit";
import { runDrc } from "../../../lib/engine/drc";
import { resolveIdealSymbols } from "../../../model/schematic/authoring";
import { applyShove, shoveRoute } from "./shove";

const SCH = readFileSync(new URL("../../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const OPTS = { schematic: "Divider.sch.tsx", name: "Divider" };

// One track of OUT, between R1 pin 2 (11, 10) and R2 pin 1 (24, 10). V1 pin 1 is at (18, 13), R1 pin 1 at (9, 10).
const BOARD = `export default () => (
  <board schematic="Divider.sch.tsx" width={40} height={30} core={1.5} copper={0.035}>
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={10} />
    <component name="V1" footprint="smd-0805" pcbX={19} pcbY={13} />
    <trace layer="F.Cu" width={0.25} points={[[11, 10], [24, 10]]} from=".R1 > .pin2" to=".R2 > .pin1" />
  </board>
);
`;

const run = (text: string): OpGraph => joinBoardCode(SHEET, runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph, OPTS.schematic);

/** One click of the Track tool with shove on. */
function shove(doc: DocumentBoard, from: Pt, to: Pt, net: number) {
  const res = shoveRoute(doc, from, to, { layer: "F.Cu", width: 0.2, clearance: 0.5, net });
  applyShove(doc, res, net, 0.2, "F.Cu");
  return res;
}

test("a shove on a board whose schematic owns the nets writes copper that names its terminals; the file opens again", () => {
  const before = run(BOARD);
  const doc = new DocumentBoard(before);
  const pad = (ref: string, pin: number) => doc.footprints().find((f) => f.ref === ref)!.pads[pin - 1]!;
  const supply = pad("V1", 1).net;
  const out = doc.tracks()[0]!;

  // Up toward the OUT track at 31°, to 0.6 mm from it (closer than 0.5 mm of clearance and the half widths, so OUT is
  // pushed), then down, left and up around R1 pin 2 to R1 pin 1.
  const first = shove(doc, pad("V1", 1).at, { x: 14, y: 10.6 }, supply);
  assert.deepEqual(first.moved.map((m) => m.id), [out.id], "the OUT track is shoved");
  assert.ok(first.ok);
  for (const [from, to] of [[{ x: 14, y: 10.6 }, { x: 14, y: 12 }], [{ x: 14, y: 12 }, { x: 9, y: 12 }], [{ x: 9, y: 12 }, pad("R1", 1).at]] as const)
    assert.ok(shove(doc, from, to, supply).ok);

  const written = writeBackBoard(BOARD, before, doc.graph, OPTS);
  if (written.kind !== "ok") assert.fail(written.reason);
  const reopened = run(written.text);
  assert.equal(boardMeaningKey(reopened), boardMeaningKey(doc.graph), "the written file declares the shoved board");

  const board = new DocumentBoard(reopened);
  const runs = readConductors(reopened).map((c) => ({
    net: board.tracks().find((t) => t.node === c.node.id)!.net,
    y: c.params.points.map((p) => p.y),
    terminals: (c.params.kind === "run" ? (c.params.terminals ?? []) : []).map((t) => ("ref" in t ? `${t.ref}.${t.pin}` : "run" in t ? "run" : "via")),
  }));
  const moved = runs.find((r) => r.net === out.net)!;
  assert.deepEqual([moved.y[0], moved.y.at(-1)], [10, 10], "the shoved track's ends stay on its pads");
  assert.ok(moved.y.length === 4 && moved.y[1]! < 10 && moved.y[1] === moved.y[2], "its middle is where the shove put it");
  assert.deepEqual(moved.terminals.length, 2, "the shoved track keeps its two pins");
  const added = runs.filter((r) => r.net === supply);
  assert.equal(added.length, 4);
  assert.ok(added.every((r) => r.terminals.length > 0), "each new piece names what it lands on");
  assert.equal(added.flatMap((r) => r.terminals).filter((t) => t !== "run").length, 2, "the route's two ends name their pads");
  const drc = runDrc(board, { clearance: 0.5 });
  assert.deepEqual(drc.filter((v) => v.rule !== "unconnected").map((v) => v.message), [], "the pushed track is clear of the route");
  const open = drc.filter((v) => v.rule === "unconnected");
  assert.deepEqual(open.map((v) => v.net), ["GND"], "OUT and the supply are connected; only GND is left to route");
  assert.deepEqual(open[0]!.pins!.map((p) => `${p.ref}.${p.pin}`).sort(), ["R2.2", "V1.2"], "DRC names the pads it leaves apart");
});

test("a shove whose copper would land on nothing is refused on such a board, as the Track tool refuses it", () => {
  const doc = new DocumentBoard(run(BOARD));
  const before = doc.graph;
  assert.throws(() => shove(doc, { x: 30, y: 20 }, { x: 35, y: 20 }, doc.footprints()[0]!.pads[0]!.net), TouchesNothingError);
  assert.equal(doc.graph, before, "the board is as it was");
});
