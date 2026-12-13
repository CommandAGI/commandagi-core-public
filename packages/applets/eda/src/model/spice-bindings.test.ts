import assert from "node:assert/strict";
import test from "node:test";
import { buildCircuit, readParts } from "./circuit";
import { bindSpiceInstances } from "./spice-bindings";
import { readSpiceLibrary } from "../lib/engine/spice-model";
import { reopenEda } from "./reopen.test-util";
import { projectBoard } from "../lib/model/board-view";

import { literals } from "@commandagi/document/graph";
const library = readSpiceLibrary(".SUBCKT LOAD POS NEG\nR1 POS NEG 10\n.ENDS\n", {
  source: "test.lib",
  origin: { kind: "unknown", note: "test" },
});
function circuit() {
  return buildCircuit({
    id: "bound-board",
    parts: [
      {
        ref: "R1",
        value: "10",
        footprint: "Resistor_SMD:R_0805_2012Metric",
        placement: { x: 10, y: 10, rot: 0, side: "top" },
        pins: ["left", "right"].map((id, i) => ({
          id,
          number: String(i + 1),
          pad: {
            type: "smd",
            shape: "rect",
            at: { x: i * 2, y: 0 },
            size: { w: 1, h: 1 },
            layers: ["F.Cu"],
          },
        })),
      },
    ],
    nets: [
      { name: "IN", contacts: [{ ref: "R1", pin: "left" }] },
      { name: "GND", contacts: [{ ref: "R1", pin: "right" }] },
    ],
    board: {
      thicknessMm: 1.6,
      layers: [
        { ordinal: 0, name: "F.Cu", type: "signal" },
        { ordinal: 31, name: "B.Cu", type: "signal" },
      ],
    },
  });
}

test("a native binding survives a PCB editor edit of its part and a save and reopen", () => {
  const graph = circuit(),
    part = readParts(graph)[0]!;
  const bound = bindSpiceInstances(
    graph,
    part.node.id,
    [{ id: "load", model: "LOAD", terminals: { POS: "left", NEG: "right" } }],
    library,
  );
  const board = projectBoard(bound);
  board.rotateFootprint(part.node.id, 90);
  board.flipFootprint(part.node.id);
  const saved = reopenEda(board.graph);
  const next = readParts(saved)[0]!;
  assert.ok(
    next.params.spiceInstances,
    "a board save must not silently drop the declared vendor model",
  );
  const binding = next.params.spiceInstances![0]!;
  for (const [formal, number] of [
    ["POS", "1"],
    ["NEG", "2"],
  ])
    assert.equal(next.params.pins.find((p) => p.id === binding.terminals[formal!])?.number, number);
  assert.doesNotThrow(() =>
    bindSpiceInstances(saved, next.node.id, next.params.spiceInstances, library),
  );
  assert.equal(readParts(graph)[0]!.params.spiceInstances, undefined, "authoring is immutable");
});
