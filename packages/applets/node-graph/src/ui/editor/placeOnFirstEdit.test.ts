// A graph with no positions (a Python or Rust document declares none) is laid out by the view: opening it writes
// nothing (found by browser_draw_code_py, 2026-10-06: the editor committed the layout as an undo step and a
// write-back). The first move or add writes the layout with it, so the other nodes stay where they were drawn.
//
// Run:  cd packages/applets/node-graph && pnpm vitest run src/ui/editor/placeOnFirstEdit.test.ts
import assert from "node:assert/strict";
import { test } from "vitest";
import type { OpGraph } from "@commandagi/document/graph";
import { createNodeGraphBinding } from "../adapters/demo";
import { computeLayout, needsLayout, placeOnFirstEdit } from "./layout";

const labels = {
  portImage: "Image",
  portIn: "In",
  portOut: "Out",
  portLayers: "Layers",
  portAudio: "Audio",
  portMidi: "MIDI",
  portValue: "Value",
  demoPipeline: "Pipeline",
};

function unplaced() {
  const writes: OpGraph[] = [];
  const initialGraph = {
    id: "g",
    name: "g",
    domain: "nodegraph",
    nodes: {
      a: { id: "a", type: "gradient", inputs: {} },
      b: { id: "b", type: "blur", inputs: { image: { node: "a", output: "image" } } },
      c: { id: "c", type: "viewer", inputs: {} },
    },
  } as unknown as OpGraph;
  const raw = createNodeGraphBinding({ labels, genModels: [], generate: async () => null, readFileBytes: async () => null, fileUrl: (id) => id, initialGraph, id: "g", onChange: (g) => writes.push(g) });
  return { raw, binding: placeOnFirstEdit(raw), writes };
}

test("the first move writes the whole layout with the moved node, in one edit", () => {
  const { raw, binding, writes } = unplaced();
  assert.ok(needsLayout(raw.getGraph()));
  const seen = computeLayout(raw.getGraph());
  binding.moveNodes([["b", { x: 500, y: 300 }]]);
  assert.equal(writes.length, 1, "one edit, one undo step");
  const at = new Map(raw.getGraph().nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  assert.deepEqual(at.get("b"), { x: 500, y: 300 });
  assert.deepEqual(at.get("a"), seen.get("a"), "an unmoved node stays where the view drew it");
  assert.deepEqual(at.get("c"), seen.get("c"));
  binding.moveNodes([["a", { x: 10, y: 20 }]]);
  const c = raw.getGraph().nodes.find((n) => n.id === "c")!;
  assert.deepEqual({ x: c.x, y: c.y }, seen.get("c"), "a placed graph moves only what was moved");
});

test("adding a node to a graph with no positions keeps the others where they were drawn", () => {
  const { raw, binding } = unplaced();
  const seen = computeLayout(raw.getGraph());
  binding.addNode("noise", 900, 900);
  const nodes = raw.getGraph().nodes;
  assert.equal(nodes.length, 4);
  for (const id of ["a", "b", "c"]) {
    const n = nodes.find((m) => m.id === id)!;
    assert.deepEqual({ x: n.x, y: n.y }, seen.get(id));
  }
});
