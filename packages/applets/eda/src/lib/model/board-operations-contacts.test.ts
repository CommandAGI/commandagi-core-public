// COPPER AN OPERATION ADDS ON A BOARD WHOSE SCHEMATIC OWNS THE NETS. Such a board gives copper its net only through
// the terminals it names, so an operation that adds a run with no terminals writes a file that does not open again.
// Each case runs the operation, writes the board's code, and runs the code again.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/model/board-operations-contacts.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "./board-view";
import { addBoardTrack, routeBoardDiffPair, TouchesNothingError } from "./board-operations";
import { joinBoardCode, writeBackBoard } from "../../model/board-code";
import { readConductors } from "../../model/circuit";
import { resolveIdealSymbols } from "../../model/schematic/authoring";

const SCH = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const OPTS = { schematic: "Divider.sch.tsx", name: "Divider" };

// R1 pin 2 is at (11, 10) and R2 pin 1 at (24, 10): the two pads of OUT. Nothing is routed.
const BOARD = `export default () => (
  <board schematic="Divider.sch.tsx" width={40} height={30} core={1.5} copper={0.035}>
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={10} />
    <component name="V1" footprint="smd-0805" pcbX={29} pcbY={20} />
  </board>
);
`;

const run = (text: string): OpGraph => joinBoardCode(SHEET, runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph, OPTS.schematic);

/** The board's code after `edited`, run again: the terminals each run names. */
function reopened(before: OpGraph, edited: OpGraph): string[][] {
  const written = writeBackBoard(BOARD, before, edited, OPTS);
  if (written.kind !== "ok") assert.fail(written.reason);
  return readConductors(run(written.text)).map((c) =>
    (c.params.kind === "run" ? (c.params.terminals ?? []) : []).map((t) => ("ref" in t ? `${t.ref}.${t.pin}` : "other")),
  );
}

test("a track added between two pads of a net names them; the board's file opens again", () => {
  const before = run(BOARD);
  const board = new DocumentBoard(before);
  const [from, to] = [board.footprints().find((f) => f.ref === "R1")!.pads[1]!, board.footprints().find((f) => f.ref === "R2")!.pads[0]!];
  const out = board.netName(from.net)!;
  const { graph } = addBoardTrack(before, { points: [from.at, to.at], widthMm: 0.25, layer: "F.Cu", net: out });
  assert.deepEqual(reopened(before, graph), [["R1.p2", "R2.p1"]]);
});

test("a track that lands on nothing is refused, with a net or with none", () => {
  const before = run(BOARD);
  const board = new DocumentBoard(before);
  const out = board.netName(board.footprints().find((f) => f.ref === "R1")!.pads[1]!.net)!;
  const stray = { points: [{ x: 30, y: 5 }, { x: 35, y: 5 }] as const, widthMm: 0.25, layer: "F.Cu" };
  assert.throws(() => addBoardTrack(before, { ...stray, points: [...stray.points], net: out }), TouchesNothingError);
  assert.throws(() => addBoardTrack(before, { ...stray, points: [...stray.points] }), TouchesNothingError);
});

test("a differential pair's two tracks name the pads they land on; the board's file opens again", () => {
  const before = run(BOARD);
  const board = new DocumentBoard(before);
  const netOf = (ref: string, pad: number) => board.netName(board.footprints().find((f) => f.ref === ref)!.pads[pad]!.net)!;
  routeBoardDiffPair(board, { net: netOf("R1", 1), pairNet: netOf("V1", 0), layer: "F.Cu", width: 0.2, gap: 1 });
  const terminals = reopened(before, board.graph);
  assert.equal(terminals.length, 2);
  assert.ok(terminals.every((t) => t.length >= 1), JSON.stringify(terminals));
});
