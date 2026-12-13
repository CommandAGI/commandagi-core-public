/**
 * DOCUMENT + COMPOSITOR + PERSISTENCE TESTS — the stroke-chain model end to end. Floor hygiene, same
 * caveat as `brush.test.ts` and `app-photo/src/engine.test.ts`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { paintSurface } from "./surface";
import {
  addFillLayer,
  addLayer,
  addStroke,
  createDocument,
  moveLayer,
  removeLayer,
  stackLayers,
} from "./document";
import { renderDocument } from "./plan";
import { paintOperators, PAINT_STROKE_OPERATOR } from "./operators";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { runCodeSource } from "@commandagi/document/code/runner";
import { emptyStack, writeBackStack } from "./code-source";
import { PAINT_NODE } from "./types";
import type { StrokeParams } from "./brush";

import { literals } from "@commandagi/document/graph";
const close = (a: number, b: number, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (±${eps})`);

function stroke(x: number, y: number): StrokeParams {
  return {
    points: [
      { x, y, pressure: 1, t: 0 },
      { x: x + 6, y, pressure: 1, t: 10 },
    ],
    brush: { kind: "round", size: 8, opacity: 1, flow: 1, spacing: 0.2, jitter: 0 },
    color: [1, 0, 0, 1],
  };
}

test("the stack is ordered bottom-to-top, and reordering keeps every layer", () => {
  let g = createDocument({ width: 8, height: 8 });
  const a = addFillLayer(g, [1, 0, 0, 1], { name: "red" });
  g = a.graph;
  const b = addFillLayer(g, [0, 1, 0, 1], { name: "green" });
  g = b.graph;
  assert.deepEqual(stackLayers(g), [a.id, b.id]);

  g = moveLayer(g, b.id, 0);
  assert.deepEqual(stackLayers(g), [b.id, a.id]);
  assert.ok(g.nodes[a.id] && g.nodes[b.id], "reorder must not drop nodes");
});

test("addStroke chains onto its parent and retargets the stack slot to the new top", () => {
  let g = createDocument({ width: 16, height: 16 });
  const layer = addLayer(g, { name: "base" });
  g = layer.graph;
  assert.deepEqual(stackLayers(g), [layer.id]);

  const s1 = addStroke(g, layer.id, stroke(2, 2));
  g = s1.graph;
  // The stack slot now points at the STROKE, not the base layer.
  assert.deepEqual(stackLayers(g), [s1.id]);
  assert.equal(g.nodes[s1.id]!.type, PAINT_NODE.stroke);
  assert.deepEqual(g.nodes[s1.id]!.inputs.src, { wire: { node: layer.id, port: "out" } });

  const s2 = addStroke(g, s1.id, stroke(8, 8));
  g = s2.graph;
  assert.deepEqual(stackLayers(g), [s2.id]);
  assert.deepEqual(g.nodes[s2.id]!.inputs.src, { wire: { node: s1.id, port: "out" } });
  // The base layer is still there, just no longer the stack's own pointer — the chain is real, not a
  // rewrite of the layer.
  assert.ok(g.nodes[layer.id]);
});

test("a rendered document actually shows the painted strokes", () => {
  let g = createDocument({ width: 16, height: 16, background: [0, 0, 0, 0] });
  const layer = addLayer(g, { name: "base" });
  g = layer.graph;
  const s = addStroke(g, layer.id, stroke(4, 8));
  g = s.graph;
  const rendered = renderDocument(g, {});
  const i = (8 * 16 + 6) * 4; // near the stroke's own path
  assert.ok(rendered.data[i + 3]! > 0, "the stroke did not reach the rendered document");
});

test("removing a layer takes every stroke chained on top of it with it", () => {
  let g = createDocument({ width: 16, height: 16 });
  const layer = addLayer(g, { name: "base" });
  g = layer.graph;
  const s1 = addStroke(g, layer.id, stroke(2, 2));
  g = s1.graph;
  const s2 = addStroke(g, s1.id, stroke(8, 8));
  g = s2.graph;

  g = removeLayer(g, layer.id);
  assert.deepEqual(stackLayers(g), []);
  assert.equal(g.nodes[layer.id], undefined);
  assert.equal(g.nodes[s1.id], undefined, "a stroke chained onto a removed layer must go with it");
  assert.equal(g.nodes[s2.id], undefined, "a stroke chained onto a removed stroke must go with it");
});

test("a document round-trips through its code, strokes included", () => {
  let g = createDocument({ name: "Round trip", width: 32, height: 32 });
  const layer = addLayer(g, { name: "base" });
  g = layer.graph;
  const s = addStroke(g, layer.id, stroke(4, 4));
  g = s.graph;

  const written = writeBackStack("", "paint", emptyStack("paint", "Round trip"), g, "Round trip");
  if (written.kind !== "ok") assert.fail(written.reason);
  const loaded = runCodeSource({ path: "Round trip.paint.tsx", source: written.text, inputs: {} }).graph;
  assert.equal(stackLayers(loaded).length, stackLayers(g).length);
  assert.equal(Object.keys(loaded.nodes).length, Object.keys(g.nodes).length);
  // The stroke's own params (its points, brush, colour) are the code's numbers; no pixels are written for it.
  const top = loaded.nodes[stackLayers(loaded)[0]!]!;
  assert.deepEqual(literals(top).points, literals(g.nodes[s.id]).points);

  const a = renderDocument(g, {});
  const b = renderDocument(loaded, {});
  for (let i = 0; i < 64; i++) close(a.data[i]!, b.data[i]!, 1e-6);
});

test("renderDocument never throws on an empty document", () => {
  const g = createDocument({ width: 4, height: 4 });
  const out = renderDocument(g, {});
  assert.equal(out.descriptor.extent.width, 4);
  assert.equal(out.descriptor.extent.height, 4);
});

test("a bare working surface is transparent, sanity check for the fixtures above", () => {
  const b = paintSurface(2, 2);
  assert.equal(b.data[3], 0);
});

// ── tiled rendering ───────────────────────────────────────────────────────────────────────────────

/**
 * A STROKE MUST LAND IN THE SAME PLACE WHETHER THE CANVAS IS RENDERED WHOLE OR IN TILES.
 *
 * This is the test that justifies `OperatorRunContext`. A stroke's points and its mirror axis are in
 * DOCUMENT pixels, while the surface an operator receives under a tiled render is a 64x64 window whose
 * corner may be at (128, 64). Before the window was passed, every tile drew the stroke as though its
 * own corner were the origin — so a stroke crossing x=64 appeared three times, once per tile, and the
 * result looked deliberate.
 *
 * The anchor is the whole render of the same graph, which shares no tiling logic, and the comparison is
 * exact: a stroke that is one pixel out is still wrong.
 */
test("a tiled render places a stroke exactly where a whole render does", () => {
  let g = createDocument({ width: 192, height: 128 });
  const layer = addFillLayer(g, [0.1, 0.1, 0.1, 1], { name: "base" });
  g = layer.graph;
  // Deliberately crossing both tile boundaries at x=64 and x=128.
  const long: StrokeParams = {
    points: [
      { x: 10, y: 40, pressure: 1, t: 0 },
      { x: 90, y: 70, pressure: 0.8, t: 10 },
      { x: 175, y: 45, pressure: 1, t: 20 },
    ],
    brush: { kind: "round", size: 14, opacity: 1, flow: 1, spacing: 0.15, jitter: 0 },
    color: [1, 0.2, 0.1, 1],
    mirror: { axis: "x", center: 96 },
  };
  g = addStroke(g, layer.id, long).graph;

  const whole = renderDocument(g, {});
  const tiled = renderDocument(g, {}, { tiles: { cache: new DocumentRenderCache({ tileSize: 64 }) } });
  let worst = 0;
  for (let i = 0; i < whole.data.length; i++)
    worst = Math.max(worst, Math.abs(whole.data[i]! - tiled.data[i]!));
  assert.equal(worst, 0, `tiled and whole must be identical; worst channel difference ${worst}`);

  // And the stroke really is there — a comparison of two blank canvases would also report 0.
  let painted = 0;
  for (let i = 0; i < whole.data.length; i += 4) if (whole.data[i]! > 0.5) painted++;
  assert.ok(painted > 500, `the fixture must actually paint something (${painted} pixels)`);
});

test("a smudge brush declares the reach it actually samples", () => {
  // A deposit stroke composites onto the pixel it lands on and reads nothing else; a smudge DRAGS
  // pixels, sampling a disc the width of the brush. Declaring 0 for both would leave a smear that
  // stops dead at a tile boundary.
  const impl = paintOperators().listImplementations(PAINT_STROKE_OPERATOR)[0]!;
  const deposit = { ...stroke(0, 0) };
  const smudge = { ...stroke(0, 0), brush: { ...stroke(0, 0).brush, kind: "smudge" as const } };
  assert.equal(impl.support(deposit as unknown as Record<string, unknown>), 0);
  assert.equal(impl.support(smudge as unknown as Record<string, unknown>), smudge.brush.size / 2);
});
