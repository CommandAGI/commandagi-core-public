// A NODE ADDED IN THE EDITOR GETS A READABLE ID IN THE CODE — `gradient_1`, `gradient_2` (docs/next.md §12, closed
// 2026-10-27; docs/formats.md § the ontology's files in code). The id is written into a graph's `.opgraph.tsx` as the
// node's element key, so it is text a person and an agent read; the editor's random suffix (`gradient_xlb7a46zap`)
// was the editor's own noise in their file. Two nodes of one type number up, an id the file already uses is never
// taken, and an id a node left is free again. The round trip pins it: the file an add writes runs back to the graph.
//
// Run:  cd packages/applets/node-graph && pnpm vitest run src/ui/adapters/opgraph-node-id.test.ts
import assert from "node:assert/strict";
import { test } from "vitest";
import type { OpGraph } from "@commandagi/document/graph";
import { nextNodeId } from "@commandagi/document/graph";
import { runCodeDocument, writeBackDocument } from "@commandagi/document/code/documents";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { CodeRunInput } from "@commandagi/document/code/runner";
import { createNodeGraphBinding } from "./demo";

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

/** The editor's binding over `graph`, and every graph it wrote (its store's `onChange`). */
function editor(graph: OpGraph) {
  const writes: OpGraph[] = [];
  const binding = createNodeGraphBinding({
    labels,
    genModels: [],
    generate: async () => null,
    readFileBytes: async () => null,
    fileUrl: (id) => id,
    initialGraph: graph,
    id: "nodegraph",
    onChange: (g) => writes.push(g),
  });
  return { binding, writes, now: () => writes.at(-1) ?? graph };
}

const empty = (): OpGraph => ({ id: "nodegraph", nodes: {}, outputs: [] });

test("two nodes of one type are gradient_1 and gradient_2, and another type starts its own count", () => {
  const { binding, now } = editor(empty());
  binding.addNode("gradient", 10, 10);
  binding.addNode("gradient", 20, 20);
  binding.addNode("blur", 30, 30);
  assert.deepEqual(Object.keys(now().nodes).sort(), ["blur_1", "gradient_1", "gradient_2"]);
});

test("an id the graph already uses is never taken, and an id a node left is free again", () => {
  const existing: OpGraph = {
    id: "nodegraph",
    nodes: {
      gradient_1: { id: "gradient_1", type: "gradient", inputs: {} },
      gradient_2: { id: "gradient_2", type: "gradient", inputs: {} },
    },
  };
  const { binding, now } = editor(existing);
  binding.addNode("gradient", 10, 10);
  assert.deepEqual(Object.keys(now().nodes).sort(), ["gradient_1", "gradient_2", "gradient_3"]);
  binding.removeNode("gradient_2");
  binding.addNode("gradient", 20, 20);
  assert.deepEqual(Object.keys(now().nodes).sort(), ["gradient_1", "gradient_2", "gradient_3"], "the freed number is reused");
});

test("the id an add gives is the id the file writes, and the file runs back to the graph", async () => {
  const path = "Pipeline.opgraph.tsx";
  const { binding, now } = editor(empty());
  binding.addNode("gradient", 10, 10);
  const graph = now();
  const run = async (input: CodeRunInput) => runCodeSource(input);
  const blank = await runCodeDocument<OpGraph>(path, "", run);
  const written = writeBackDocument("opgraph", "", blank, graph, "Pipeline");
  assert.equal(written.kind, "ok");
  if (written.kind !== "ok") return;
  assert.match(written.text, /<node id="gradient_1" type="gradient"/);
  const again = await runCodeDocument<OpGraph>(path, written.text, run);
  assert.deepEqual(Object.keys(again.doc?.nodes ?? {}), ["gradient_1"], "the file declares the node the editor added");
});

test("a generator's type has a colon, its node id has none (a wire names \"node:port\")", () => {
  assert.equal(nextNodeId(empty(), "gen:text-to-image.flux-schnell"), "gen_text-to-image.flux-schnell_1");
});
