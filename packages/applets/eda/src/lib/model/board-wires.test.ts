// A BOARD'S HAND-SOLDERED WIRES IN ITS 3D VIEW (docs/formats.md § a 3D document's rods; the SDK's `<wire>`): a
// `<wire>` of a `.pcb.tsx` between two pins joins onto the circuit, and the board's 3D projection has it as a rod from
// pad to pad, soldered, laid off the board's face, or along the points it gives.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/model/board-wires.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { resolveIdealSymbols } from "../../model/schematic/authoring";
import { joinBoardCode } from "../../model/board-code";
import { projectPcbToThreeD } from "./board-3d-bridge";
import { bodiesById, documentPorts, documentRods } from "@commandagi/app-3d-design/ui/model/rods";

const dir = new URL("../../../../../../working/home+user-commandagi+examples/eda/code/", import.meta.url);
const SCH = readFileSync(new URL("Divider.sch.tsx", dir), "utf8");
const PCB = readFileSync(new URL("Divider.pcb.tsx", dir), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const withWire = (wire: string) => PCB.replace("  </board>", `    ${wire}\n  </board>`);
const board = (text: string) => joinBoardCode(SHEET, runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph, "Divider.sch.tsx");

function rodsOf(text: string) {
  const { document } = projectPcbToThreeD(board(text) as never);
  const ports = documentPorts(document, []);
  const { rods, errors } = documentRods(document, [], ports, bodiesById([]));
  return { document, ports, rods, errors };
}

test("a <wire> between two pins is a rod from pad to pad in the board's 3D view, soldered, laid off the board's face", () => {
  const { document, rods, errors } = rodsOf(withWire(`<wire name="W1" from=".R1 > .pin1" to=".R2 > .pin2" />`));
  assert.deepEqual(errors, {});
  const rod = Object.values(document.features).find((f) => f.type === "rod")!;
  assert.equal(rod.name, "W1");
  assert.equal((rod as { material?: string }).material, "WIRE-22AWG-SOLID-PVC");
  const [r] = rods;
  assert.ok(r, "the wire is a rod of the projected document");
  const strand = r.strands[0]!, first = strand[0]!, last = strand[strand.length - 1]!;
  assert.equal(r.from?.hold, "solder");
  assert.deepEqual(first, r.from!.at, "it starts on R1's pad 1");
  assert.deepEqual(last, r.to!.at, "it ends on R2's pad 2");
  // R1 sits at x 10 and R2 at x 25 (an 0805's pads ±0.95 mm): pad 1 of R1 is left of R1, pad 2 of R2 right of R2.
  assert.ok(first[0] < 10 && last[0] > 25, `from R1's left pad to R2's right pad: ${first[0]}, ${last[0]}`);
  const top = Math.max(first[2], last[2]);
  assert.ok(Math.max(...strand.map((p) => p[2])) > top + 2, "laid off the board's face: it arches above it");
  assert.ok(strand.every((p) => p[2] >= top - 1e-9), "never into the board");
});

test("a <wire> with points takes that shape (the board's x, y down, z up from its top face); a pin no part has is refused", () => {
  const { rods } = rodsOf(withWire(`<wire from=".R1 > .pin1" to=".R2 > .pin2" points={[[9.05, 10, 0], [17, 4, 3], [25.95, 10, 0]]} />`));
  const s = rods[0]!.strands[0]!;
  assert.equal(s.length, 3);
  assert.deepEqual([s[1]![0], s[1]![1]], [17, -4], "y down on the board is −y in 3D");
  assert.ok(Math.abs(s[1]![2] - s[0]![2] - 3) < 1e-9, "z up from the top face");
  assert.throws(() => board(withWire(`<wire from=".R1 > .pin1" to=".R9 > .pin1" />`)), /R9/);
});

test("a part moved in the board view keeps the board's <wire>, and the wire follows its pads", async () => {
  const { writeBackBoard, boardMeaningKey } = await import("../../model/board-code");
  const { DocumentBoard } = await import("./board-view");
  const text = withWire(`<wire name="W1" from=".R1 > .pin1" to=".R2 > .pin2" />`);
  const before = board(text), doc = new DocumentBoard(before);
  doc.setFootprintPos(doc.footprints().find((f) => f.ref === "R2")!.id, 27, 12);
  const r = writeBackBoard(text, before, doc.graph, { schematic: "Divider.sch.tsx", name: "Divider" });
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<wire name="W1" from="\.R1 > \.pin1" to="\.R2 > \.pin2" \/>/);
  assert.equal(boardMeaningKey(board(r.text)), boardMeaningKey(doc.graph));
  const last = rodsOf(r.text).rods[0]!.strands[0]!.at(-1)!;
  assert.ok(Math.abs(last[0] - 27.95) < 0.2 && Math.abs(last[1] + 12) < 0.2, `the wire ends on R2's pad where R2 is now: ${last}`);
});
