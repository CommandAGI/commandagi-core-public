// A FRESH NODE STARTS FROM ITS OP'S SPEC (`./input-spec.ts`), never from a second, hand-written factory: no
// Draw op declares `defaultInputs` (the type forbids it, `DrawOpDef` in ./ops.ts), and the spec's `absent`
// inputs are the ones a new node does not hold at all — a stroke not set, a fill of none, a placement not yet
// chosen. Those must stay ABSENT rather than being written as a "none" value, because a value cannot say none:
// a stroke width of 0 and a fill of "" are both what a person would have to undo.
//
// Run:  node --import tsx --test src/graph/op-defaults.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultsOf } from "@commandagi/document/graph/input-spec";
import { addDrawNode, createDrawGraph } from "./document.js";
import { drawRegistry } from "./ops.js";
import { blankRaster, isRaster, rasterHeight, rasterWidth, type Draw2DValue, type RasterValue, type VectorValue } from "./values.js";
import { createDrawCtx, type DrawEvalCtx } from "./context.js";

const SUBSTRATE_OPS = new Set(["input", "code"]); // every registry's own (`document/graph/{inputs,code}.ts`)

function fresh(type: string): Record<string, unknown> {
  const { graph, id } = addDrawNode(createDrawGraph(), type);
  return graph.nodes[id]!.inputs as Record<string, unknown>;
}

function evaluate(type: string, ctx: DrawEvalCtx): Record<string, unknown> {
  const def = drawRegistry.get(type);
  assert.ok(def, `op "${type}" is registered`);
  return def.evaluate({ id: "n", type, inputs: {} }, fresh(type), ctx);
}

test("every op starts from its spec and declares no defaults of its own", () => {
  for (const def of drawRegistry.list()) {
    assert.equal(def.defaultInputs, undefined, `${def.type} has one declaration — its spec`);
    if (SUBSTRATE_OPS.has(def.type)) continue;
    assert.ok(def.inputSpec, `${def.type} declares no inputSpec`);
    const spec = def.inputSpec!;
    const held = fresh(def.type);
    assert.deepEqual(held, defaultsOf(spec), def.type);
    for (const [key, input] of Object.entries(spec)) {
      if (!input.absent) continue;
      assert.ok(!(key in held), `${def.type}.${key} is declared absent but a new node holds it`);
    }
  }
});

test("an absent input means none: a new rect has no stroke, a new text no leading, an image no placement", () => {
  const ctx = createDrawCtx({ width: 200, height: 200, scale: 1, rasters: { n: blankRaster(50, 30) } });

  const rect = evaluate("rect", ctx).out as VectorValue;
  assert.equal(rect.shapes[0]!.stroke, undefined, "a rect with no strokeColor set has no stroke");

  const text = evaluate("text", ctx).out as VectorValue;
  assert.equal(text.shapes[0]!.text!.leading, undefined, "a text with no leading uses the font's own");

  // Unplaced, an image draws its own pixels; a placement of 0,0,0,0 would shrink it to nothing instead.
  const image = evaluate("image", ctx).out as Draw2DValue;
  assert.ok(isRaster(image), "an image draws a raster");
  assert.equal(rasterWidth(image as RasterValue), 50, "an unplaced image keeps its own width");
  assert.equal(rasterHeight(image as RasterValue), 30, "an unplaced image keeps its own height");
});
