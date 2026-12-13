/**
 * PAINT'S OP REGISTRY, ON THE PATH THAT ACTUALLY USES IT.
 *
 * The registry is what the node-graph dock reads to give a Paint document's nodes their ports, params
 * and categories, and what `evaluateGraph` calls to produce the dock's per-node previews. It was built
 * and then handed to nothing: `createPaintRegistry` had ZERO callers while Photo's equivalent was
 * mounted in `PhotoEditor.tsx`, so the dock stood empty beside the one editor whose document is most
 * obviously a graph. That is a wiring gap, not dead weight, and these tests pin both halves of the fix:
 *
 *  1. the editor really publishes it (`publishes its op-graph…`), and
 *  2. what it publishes survives the GENERIC evaluator over a REAL document — one built by the same
 *     `createDocument`/`addLayer`/`addFillLayer`/`addStroke` calls the editor's own toolbar makes,
 *     never a hand-written node map, because a hand-written one can be shaped to whatever the registry
 *     happens to declare and would prove nothing about the documents users actually have.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { evaluateGraph } from "@commandagi/document/graph/evaluate";
import type { OpGraph } from "@commandagi/document/graph/types";
import { getSample, type Sample, type Surface2D } from "@commandagi/2d-core/image";
import { addFillLayer, addLayer, addStroke, createDocument, docNode, stackLayers } from "./document";
import { renderDocument, type RasterStore } from "./plan";
import { paintSurface } from "./surface";
import { createPaintRegistry, type PaintEvalContext } from "./registry";
import { PAINT_NODE } from "./types";

const WIDTH = 64;
const HEIGHT = 48;

/** A document built the way the editor builds one: add a layer, add a fill, paint a stroke on top. */
function realDocument(): { graph: OpGraph; strokeId: string; layerId: string } {
  let graph = createDocument({ name: "Fixture", width: WIDTH, height: HEIGHT });
  const layer = addLayer(graph, { name: "Layer 1" });
  graph = layer.graph;
  graph = addFillLayer(graph, [0.2, 0.4, 0.9, 1], { name: "Fill" }).graph;
  const stroke = addStroke(graph, layer.id, {
    points: [
      { x: 8, y: 8, pressure: 0.8, t: 0 },
      { x: 32, y: 24, pressure: 0.9, t: 16 },
      { x: 56, y: 40, pressure: 0.7, t: 32 },
    ],
    brush: { kind: "round", size: 12, opacity: 1, flow: 1, spacing: 0.15, jitter: 0 },
    color: [0, 0, 0, 1],
  });
  return { graph: stroke.graph, strokeId: stroke.id, layerId: layer.id };
}

/** A pixel far from the stroke's path, so "the source came through" and "the stroke painted" are two
 *  independent observations rather than one. */
const WITNESS = { x: 2, y: 44 };

function setWitness(s: Surface2D): void {
  const i = (WITNESS.y * WIDTH + WITNESS.x) * 4;
  s.data[i] = 1;
  s.data[i + 1] = 0;
  s.data[i + 2] = 0;
  s.data[i + 3] = 1;
}

const px = (s: Surface2D, x: number, y: number): Sample => getSample(s, x, y, [0, 0, 0, 0]);

const alphaMax = (s: Surface2D): number => {
  let max = 0;
  for (let i = 3; i < s.data.length; i += 4) max = Math.max(max, s.data[i]!);
  return max;
};

test("the Paint editor publishes its op-graph, so the registry has a consumer", () => {
  // There is no DOM or React renderer anywhere in this repo's test setup (`deployments/platform/cloudflare/web-app-worker`'s vitest config
  // is `environment: "node"`, and every package test runs under `node --test`), so a mounted hook
  // cannot be observed at runtime here. What CAN be pinned is the wiring itself, in the real editor
  // source — and this is the assertion that goes red the moment the mount is deleted again, which is
  // the exact regression that left `createPaintRegistry` uncalled.
  const src = readFileSync(fileURLToPath(new URL("./ui/PaintEditor.tsx", import.meta.url)), "utf8");
  assert.match(src, /usePublishEditorGraph\(/, "PaintEditor publishes to the active-editor-graph channel");
  assert.match(src, /createPaintRegistry\(\)/, "…and the registry it publishes is Paint's own");
  assert.match(
    src,
    /usePublishEditorGraph\(\{[\s\S]{0,400}?registry/,
    "…passed as that publish call's `registry`, not merely imported",
  );
});

test("the registry covers every node type a real Paint document contains", () => {
  const { graph } = realDocument();
  const types = [...new Set(Object.values(graph.nodes).map((n) => n.type))];
  // PREMISE: the fixture is a real stack — a document, a raster layer, a fill and a stroke. Without
  // this, "the registry covers every type present" is a claim about a one-node graph.
  for (const expected of [PAINT_NODE.doc, PAINT_NODE.layer, PAINT_NODE.fill, PAINT_NODE.stroke])
    assert.ok(types.includes(expected), `the fixture document contains a ${expected}`);

  const registry = createPaintRegistry();
  for (const type of types)
    assert.ok(registry.get(type), `the dock can describe a ${type}; it is in a document users have`);
});

test("evaluating a real document THROUGH the registry gives the compositor's own pixels", () => {
  const { graph, strokeId, layerId } = realDocument();
  const base = paintSurface(WIDTH, HEIGHT);
  setWitness(base);
  const rasters: RasterStore = { [layerId]: base };
  const ctx: PaintEvalContext = { graph, rasters, width: WIDTH, height: HEIGHT };

  // The generic evaluator — the same one the dock runs for previews — over the real document.
  const { outputs, errors } = evaluateGraph(graph, createPaintRegistry(), ctx);
  assert.deepEqual(errors, {}, `every node in a real document evaluates: ${JSON.stringify(errors)}`);

  // PREMISE: the stroke node was actually evaluated, and it painted ONTO the layer beneath it rather
  // than onto a blank surface of its own. The witness is a pixel the layer's raster carries far from
  // the stroke's path: if the stroke's evaluate ignored its `src` input, that pixel would be gone from
  // its output and every assertion below would still pass.
  const layerOut = outputs[layerId]?.out as Surface2D | undefined;
  const strokeOut = outputs[strokeId]?.out as Surface2D | undefined;
  assert.ok(layerOut, "the layer evaluated");
  assert.ok(strokeOut, "the stroke evaluated");
  assert.equal(px(layerOut!, WITNESS.x, WITNESS.y)[3], 1, "the layer carries its stored raster");
  assert.equal(px(strokeOut!, WITNESS.x, WITNESS.y)[3], 1, "and the stroke kept what was under it");
  assert.ok(px(strokeOut!, 32, 24)[3] > 0, "…while adding its own ink along the path it traced");
  assert.equal(px(layerOut!, 32, 24)[3], 0, "which was not there before the stroke");

  // The document node is the registry's second door onto the ONE composition path — `renderDocument`,
  // which compiles to a CompositionPlan2D and hands it to @commandagi/2d-core. A dock preview and a
  // saved export must be the same pixels, or the dock is showing a second renderer's opinion.
  const docId = docNode(graph).id;
  const viaRegistry = outputs[docId]?.out as Surface2D | undefined;
  assert.ok(viaRegistry, "the document node evaluated");
  const viaCompositor = renderDocument(graph, rasters);
  assert.equal(viaRegistry!.data.length, viaCompositor.data.length);
  assert.deepEqual(
    Array.from(viaRegistry!.data),
    Array.from(viaCompositor.data),
    "the dock's document preview IS the compositor's output, to the last sample",
  );
  // …and the fixture composites to something, so the comparison above is not two blank canvases.
  assert.ok(alphaMax(viaCompositor) > 0, "the fixture document is not blank");
  assert.equal(stackLayers(graph).length, 2, "two stack slots: the painted layer and the fill above it");
});
