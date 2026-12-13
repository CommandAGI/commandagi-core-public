// COPPER ON CAD FACES, WRITTEN INTO A BOARD IN CODE STEP BY STEP, as the Surfaces view makes it: a first face, a second
// face, then the cross-section. Each step is one edit of the file, and the file run again declares it.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/surface-code.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { UnwrapChart } from "@commandagi/3d-core/unwrap";
import { boardMeaningKey, emptyBoard, joinBoardCode, writeBackBoard } from "./board-code";
import { resolveIdealSymbols } from "./schematic/authoring";
import { planarSurfaceAtlas, readSurfaceMount, readSurfaceStack, setSurfaceMount, setSurfaceStack } from "./surface-authoring";

const SCH = readFileSync(new URL("../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const OPTS = { schematic: "Divider.sch.tsx", name: "Divider" };
const run = (text: string): OpGraph =>
  joinBoardCode(SHEET, text.trim() ? runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph : emptyBoard("Divider", OPTS.schematic), OPTS.schematic);

const FACES: UnwrapChart[] = [
  { id: "top", surface: { kind: "plane", origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], axis: [0, 0, 1] }, rect: { uMin: 0, uMax: 20, vMin: 0, vMax: 20 } },
  { id: "side", surface: { kind: "plane", origin: [20, 0, 0], xAxis: [0, 0, -1], yAxis: [0, 1, 0], axis: [1, 0, 0] }, rect: { uMin: 0, uMax: 20, vMin: 0, vMax: 20 } },
];

/** One edit of the Surfaces view: the file after it, and the circuit that file declares. */
function step(text: string, edit: (graph: OpGraph) => OpGraph): { text: string; graph: OpGraph } {
  const before = run(text);
  const after = edit(before);
  const written = writeBackBoard(text, before, after, OPTS);
  if (written.kind !== "ok") assert.fail(written.reason);
  const graph = run(written.text);
  assert.equal(boardMeaningKey(graph), boardMeaningKey(after), "the written file declares the edit");
  return { text: written.text, graph };
}

test("a first face, a second face, then the cross-section: each is written into the board's code", () => {
  const one = step("", (g) => setSurfaceMount(g, planarSurfaceAtlas("case.3d.tsx", FACES.slice(0, 1))));
  assert.equal(readSurfaceMount(one.graph)!.domain.charts.length, 1);
  const two = step(one.text, (g) => setSurfaceMount(g, planarSurfaceAtlas("case.3d.tsx", FACES)));
  assert.equal(readSurfaceMount(two.graph)!.domain.charts.length, 2);
  // The board element has no child yet: the cross-section is its first, and its thickness an attribute of the same tag.
  const stacked = step(two.text, (g) =>
    setSurfaceStack(g, { copperMaterial: "copper", copperThicknessMm: 0.035, copperConductivity: 5.8e7, substrateThicknessMm: 10, substrateMaterial: "PLA" }),
  );
  assert.deepEqual(readSurfaceStack(stacked.graph), { copperMaterial: "copper", copperThicknessMm: 0.035, copperConductivity: 5.8e7, substrateThicknessMm: 10, substrateMaterial: "PLA" });
  assert.equal(readSurfaceMount(stacked.graph)!.domain.charts.length, 2);
});
