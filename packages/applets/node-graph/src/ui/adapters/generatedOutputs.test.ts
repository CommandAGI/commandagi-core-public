// A node graph reopened in a NEW session must show the picture its gen node already made, not the stand-in
// raster (docs/next.md § 2. apps into panes). The object URL from the session that generated it is gone with
// that session, so the surface reads the file the node names. Before this, only a regeneration restored the
// picture; every earlier output drew the procedural raster forever.
//
// Run:  cd packages/applets/node-graph && pnpm vitest run src/ui/adapters/generatedOutputs.test.ts
import assert from "node:assert/strict";
import { test } from "vitest";
import type { OpGraph } from "@commandagi/document/graph";
import {
  GEN_NODE_PROVENANCE_KEY,
  genOutputRecord,
  type GenModelSpec,
} from "@commandagi/document/genmodels";
import { bakedOutputPaths, createNodeGraphBinding, type DemoGraphLabels } from "./demo";

const labels: DemoGraphLabels = {
  portImage: "Image",
  portIn: "In",
  portOut: "Out",
  portLayers: "Layers",
  portAudio: "Audio",
  portMidi: "MIDI",
  portValue: "Value",
  demoPipeline: "Pipeline",
};

const MODEL: GenModelSpec = {
  id: "text-to-image.test",
  label: "Test image",
  task: "text_to_image",
  category: "image",
  desc: "a test model",
  inputs: [{ key: "prompt", label: "Prompt", type: "prompt" }],
  output: "image",
  commercialOk: true,
};

const graph = (): OpGraph =>
  ({
    id: "g",
    nodes: {
      g1: {
        id: "g1",
        type: "gen:text-to-image.test",
        inputs: { modelId: MODEL.id, [GEN_NODE_PROVENANCE_KEY]: genOutputRecord("outputs/sky.png") },
      },
      g2: { id: "g2", type: "gen:text-to-image.test", inputs: { modelId: MODEL.id } },
    },
  }) as unknown as OpGraph;

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("the graph names every baked output once, and nothing for a node that never ran", () => {
  assert.deepEqual(bakedOutputPaths(graph()), ["outputs/sky.png"]);
});

test("a graph opened again shows its baked picture: the surface reads the file the node names", async () => {
  const read: string[] = [];
  const binding = createNodeGraphBinding({
    labels,
    genModels: [MODEL],
    generate: async () => null,
    fileUrl: (id) => `session:${id}`,
    isFile: () => false, // a new session: no object URL from the run that made it
    outputUrl: (_bytes, path) => `opened:${path}`,
    readFileBytes: async (id) => {
      read.push(id);
      return new Uint8Array([137, 80, 78, 71]).buffer;
    },
    initialGraph: graph(),
    id: "g",
  });

  await flush();
  await flush();
  assert.deepEqual(read, ["outputs/sky.png"], "the bytes are read on open, once");
  assert.equal(
    (binding.preview({ node: "g1", socket: "out" }) as { raster?: string }).raster,
    "opened:outputs/sky.png",
    "the node shows the file it baked, not the stand-in raster",
  );

  // Control: the same node with no readable file still falls back to the stand-in, so the assertion above is
  // evidence about the read and not about the preview always naming something.
  const missing = createNodeGraphBinding({
    labels,
    genModels: [MODEL],
    generate: async () => null,
    fileUrl: (id) => `session:${id}`,
    isFile: () => false,
    outputUrl: (_bytes, path) => `opened:${path}`,
    readFileBytes: async () => null,
    initialGraph: graph(),
    id: "g",
  });
  await flush();
  await flush();
  assert.equal((missing.preview({ node: "g1", socket: "out" }) as { raster?: string }).raster, undefined);
});
