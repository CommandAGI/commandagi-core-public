/**
 * THE OP REGISTRY — what a Photo node IS, for everything that reads the graph generically.
 *
 * A photo document is not evaluated through `evaluateGraph`: an adjustment layer's input is a POSITION
 * in an order, not a wire, so the document compiles to a `CompositionPlan2D` (`./plan.ts`) and
 * `@commandagi/2d-core` executes it. This registry exists for the other consumers, and they are real
 * ones: the node dock draws a node's ports and its category from here, the agent's graph tools
 * enumerate types from here, and a generic diff labels a node from here.
 *
 * So every `evaluate` below DELEGATES to the same compiler + runtime rather than reimplementing
 * anything — there is one composition path, and this is a second door onto it, not a second
 * implementation. The two that cannot be evaluated node-locally (`photo.doc`, `photo.group`) say so by
 * rendering the whole document, which is what the context carries.
 */

import { createOpRegistry, type OpRegistry } from "@commandagi/document/graph/registry";
import type { OpGraph, Port } from "@commandagi/document/graph/types";
import { applyAdjustment, defaultAdjustment, type Adjustment } from "./adjust";
import { applyFilter, defaultFilter, type Filter } from "./filters";
import { cloneSurface, fillSurface, type Surface2D } from "@commandagi/2d-core/image";
import { photoSurface } from "./surface";
import { renderDocument, type RasterStore } from "./plan";
import { LAYER_SET, layerDefaults } from "./document";
import { LAYERS_PORT, MASK_PORT, PHOTO_NODE, SRC_PORT } from "./types";

/** What a Photo node needs to evaluate: the document it belongs to and the pixels its layers hold. */
export interface PhotoEvalContext {
  graph: OpGraph;
  rasters: RasterStore;
  width: number;
  height: number;
}

const raster = (id: string, name: string): Port => ({ id, name, type: "raster2d" });

export function createPhotoRegistry(): OpRegistry<PhotoEvalContext> {
  const reg = createOpRegistry<PhotoEvalContext>();

  reg.register({
    type: PHOTO_NODE.doc,
    category: "document",
    inputs: [],
    variadic: [LAYER_SET],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({
      name: "Untitled",
      width: 1920,
      height: 1080,
      background: [0, 0, 0, 0],
    }),
    evaluate: (_node, _inputs, ctx) => ({ out: renderDocument(ctx.graph, ctx.rasters) }),
  });

  reg.register({
    type: PHOTO_NODE.group,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    variadic: [LAYER_SET],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Group") }),
    // A group is a stack, so it is the document's case one level down — the compositor already recurses.
    evaluate: (_node, _inputs, ctx) => ({ out: renderDocument(ctx.graph, ctx.rasters) }),
  });

  reg.register({
    type: PHOTO_NODE.raster,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Layer"), x: 0, y: 0, width: 0, height: 0 }),
    evaluate: (node, _inputs, ctx) => ({
      out: ctx.rasters[node.id] ?? photoSurface(ctx.width, ctx.height),
    }),
  });

  reg.register({
    type: PHOTO_NODE.fill,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Fill"), color: [0, 0, 0, 1] }),
    evaluate: (node, inputs, ctx) => {
      const color = (inputs as { color?: [number, number, number, number] }).color ?? [
        0, 0, 0, 1,
      ];
      const out = photoSurface(ctx.width, ctx.height);
      fillSurface(out, color);
      return { out };
    },
  });

  reg.register({
    type: PHOTO_NODE.adjust,
    category: "adjustment",
    // Its input is the BACKDROP, which the stack supplies by position — declared here so the dock can
    // show that an adjustment consumes an image, even though nothing wires it.
    inputs: [raster("backdrop", "Below"), raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({
      ...layerDefaults("Adjustment"),
      adjustment: defaultAdjustment("exposure"),
    }),
    inputOptions: {
      // The dock renders a dropdown rather than a text field, and this is the only place the set lives.
      "adjustment.type": [
        { value: "exposure", label: "Exposure" },
        { value: "levels", label: "Levels" },
        { value: "curves", label: "Curves" },
        { value: "hsl", label: "Hue / Saturation" },
        { value: "vibrance", label: "Vibrance" },
        { value: "colorBalance", label: "Color balance" },
        { value: "blackWhite", label: "Black & white" },
        { value: "invert", label: "Invert" },
        { value: "threshold", label: "Threshold" },
        { value: "posterize", label: "Posterize" },
        { value: "develop", label: "Develop" },
      ],
    },
    evaluate: (node, inputs, ctx) => {
      const backdrop =
        (inputs.backdrop as Surface2D | undefined) ?? photoSurface(ctx.width, ctx.height);
      const out = cloneSurface(backdrop);
      const adj = (inputs as { adjustment?: Adjustment }).adjustment;
      if (adj) applyAdjustment(out, adj);
      return { out };
    },
  });

  reg.register({
    type: PHOTO_NODE.filter,
    category: "filter",
    inputs: [raster(SRC_PORT, "Source"), raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Filter"), filter: defaultFilter("gaussianBlur") }),
    evaluate: (node, inputs, ctx) => {
      const src =
        (inputs[SRC_PORT] as Surface2D | undefined) ?? photoSurface(ctx.width, ctx.height);
      const f = (inputs as { filter?: Filter }).filter;
      return { out: f ? applyFilter(src, f) : src };
    },
  });

  reg.register({
    type: PHOTO_NODE.gradient,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({
      ...layerDefaults("Gradient"),
      shape: "linear",
      from: [0, 0],
      to: [1, 1],
      stops: [
        { at: 0, color: [0, 0, 0, 1] },
        { at: 1, color: [1, 1, 1, 1] },
      ],
    }),
    inputOptions: {
      shape: [
        { value: "linear", label: "Linear" },
        { value: "radial", label: "Radial" },
      ],
    },
    // A gradient compiles to a `paint` plan node, which the graphics runtime samples; going through the
    // document render keeps ONE implementation rather than a second one for the dock's benefit.
    evaluate: (_node, _inputs, ctx) => ({ out: renderDocument(ctx.graph, ctx.rasters) }),
  });

  return reg;
}

/** The variadic port stem, re-exported so a dock can name a stack slot without importing `./types`. */
export { LAYERS_PORT };
