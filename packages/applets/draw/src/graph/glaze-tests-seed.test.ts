// Ada's `Sketches/Glaze tests.draw.tsx` (wave K §1): vector content (bisque tiles as rects, labels as text, the glaze
// bands as brush strokes), so it is a drawing. This checks that its code runs in the editor's runner and that the
// drawing it declares draws with no node error.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import { evaluateDrawGraph } from "./document.js";
import { rasterSamples, rasterWidth } from "./values.js";

const root = (rel: string) => fileURLToPath(new URL(`../../../../../${rel}`, import.meta.url));
const SEED = root("tests/workbench/fixtures/drives/user-mock-ada/Sketches/Glaze tests.draw.tsx");

test("Glaze tests.draw.tsx runs, opens in Draw and draws every node", () => {
  const graph = runCodeSource({ path: "Glaze tests.draw.tsx", source: readFileSync(SEED, "utf8"), inputs: {} }).graph;
  const res = evaluateDrawGraph(graph);
  assert.deepEqual(res.errors, {}, "no node errors");
  const types = new Set(Object.values(graph.nodes).map((n) => n.type));
  assert.ok(types.has("rect") && types.has("text") && types.has("brush-stroke"), "vector content, which is why it is a drawing");
  // The page draws: the darkest cobalt 3-coat band (#1b2745) is dark where it lies.
  const px = res.scene!;
  const w = rasterWidth(px), data = rasterSamples(px);
  const i = (638 * w + 820) * 4;
  const c = Array.from(data.slice(i, i + 3)).map((v) => (v > 1 ? v : Math.round(v * 255)));
  assert.ok(c[0]! < 80 && c[2]! < 120, `a cobalt band pixel is dark (${c})`);
});
