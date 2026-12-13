/**
 * THE OP REGISTRY — what a Paint node IS, for everything that reads the graph generically.
 *
 * Same reasoning as Photo's `registry.ts` (read it first): a paint document compiles to a
 * `CompositionPlan2D` (`./plan.ts`) that `@commandagi/2d-core` executes, rather than going through
 * `evaluateGraph`, and this registry exists for the other consumers — the node dock, the agent's graph
 * tools, a generic diff. Every `evaluate` below DELEGATES to the same compiler + runtime rather than
 * reimplementing anything — there is one composition path, and this is a second door onto it.
 */

import { createOpRegistry, type OpRegistry } from "@commandagi/document/graph/registry";
import type { OpGraph, Port } from "@commandagi/document/graph/types";
import { fillSurface, type Surface2D } from "@commandagi/2d-core/image";
import { paintSurface } from "./surface";
import { cloneSurface } from "@commandagi/2d-core/image";
import { applyAdjustment, defaultAdjustment, type Adjustment } from "./photo/adjust";
import { applyFilter, defaultFilter, type Filter } from "./photo/filters";
import { renderStroke, type StrokeParams } from "./brush";
import { renderDocument, resolveLayerSurface, type RasterStore } from "./plan";
import { DEFAULT_FAMILY } from "./type/fonts";
import { LAYER_SET, layerDefaults } from "./document";
import { LAYERS_PORT, MASK_PORT, PAINT_NODE, SRC_PORT } from "./types";
import { WHOLE_SURFACE } from "@commandagi/2d-core/operators";
import { renderBucket, renderGradientFill, renderMove, type BucketParams, type GradientFillParams, type MoveParams } from "./chain-ops";

/** What a Paint node needs to evaluate: the document it belongs to and the pixels its base layers hold. */
export interface PaintEvalContext {
  graph: OpGraph;
  rasters: RasterStore;
  width: number;
  height: number;
}

const raster = (id: string, name: string): Port => ({ id, name, type: "raster2d" });

export function createPaintRegistry(): OpRegistry<PaintEvalContext> {
  const reg = createOpRegistry<PaintEvalContext>();

  reg.register({
    type: PAINT_NODE.doc,
    category: "document",
    inputs: [],
    variadic: [LAYER_SET],
    outputs: [raster("out", "Canvas")],
    defaultInputs: () => ({
      name: "Untitled",
      width: 1920,
      height: 1080,
      background: [0, 0, 0, 0],
    }),
    evaluate: (_node, _inputs, ctx) => ({ out: renderDocument(ctx.graph, ctx.rasters) }),
  });

  reg.register({
    type: PAINT_NODE.group,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    variadic: [LAYER_SET],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Group") }),
    // A group is a stack, so it is the document's case one level down — the compositor already recurses.
    evaluate: (_node, _inputs, ctx) => ({ out: renderDocument(ctx.graph, ctx.rasters) }),
  });

  reg.register({
    type: PAINT_NODE.layer,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Layer"), x: 0, y: 0, width: 0, height: 0 }),
    evaluate: (node, _inputs, ctx) => ({
      out: ctx.rasters[node.id] ?? paintSurface(ctx.width, ctx.height),
    }),
  });

  reg.register({
    type: PAINT_NODE.fill,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Fill"), color: [0, 0, 0, 1] }),
    evaluate: (node, inputs, ctx) => {
      const color = (inputs as { color?: [number, number, number, number] }).color ?? [
        0, 0, 0, 1,
      ];
      const out = paintSurface(ctx.width, ctx.height);
      fillSurface(out, color);
      return { out };
    },
  });

  reg.register({
    type: PAINT_NODE.text,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Text"), text: "", x: 0, y: 0, size: 72, font: DEFAULT_FAMILY, weight: 400, color: [0, 0, 0, 1], align: "left" }),
    evaluate: (node, _inputs, ctx) => ({ out: resolveLayerSurface(ctx.graph, ctx.rasters, node.id) }),
  });

  reg.register({
    type: PAINT_NODE.adjust,
    category: "adjustment",
    inputs: [raster("backdrop", "Backdrop"), raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Adjustment"), adjustment: defaultAdjustment("curves") }),
    evaluate: (_node, inputs, ctx) => {
      const out = cloneSurface((inputs.backdrop as Surface2D | undefined) ?? paintSurface(ctx.width, ctx.height));
      const adj = (inputs as { adjustment?: Adjustment }).adjustment;
      if (adj) applyAdjustment(out, adj);
      return { out };
    },
  });

  reg.register({
    type: PAINT_NODE.stroke,
    category: "stroke",
    inputs: [raster(SRC_PORT, "Source"), raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({
      ...layerDefaults("Stroke"),
      points: [],
      brush: { kind: "round", size: 24, opacity: 1, flow: 1, spacing: 0.15, jitter: 0 },
      color: [0, 0, 0, 1],
    }),
    evaluate: (node, inputs, ctx) => {
      const src =
        (inputs[SRC_PORT] as Surface2D | undefined) ?? paintSurface(ctx.width, ctx.height);
      return { out: renderStroke(src, inputs as unknown as StrokeParams) };
    },
  });

  // The bucket, the gradient and the move chain on a layer like a stroke; a shape is a layer (`./chain-ops`, `./shape`).
  const chained = (type: string, run: (src: Surface2D, inputs: Record<string, unknown>) => Surface2D, defaults: Record<string, unknown>) =>
    reg.register({
      type,
      category: "stroke",
      inputs: [raster(SRC_PORT, "Source"), raster(MASK_PORT, "Mask")],
      outputs: [raster("out", "Image")],
      defaultInputs: () => ({ ...layerDefaults("Layer"), ...defaults }),
      evaluate: (_node, inputs, ctx) => ({ out: run((inputs[SRC_PORT] as Surface2D | undefined) ?? paintSurface(ctx.width, ctx.height), inputs) }),
    });
  chained(PAINT_NODE.bucket, (src, p) => renderBucket(src, p as unknown as BucketParams, WHOLE_SURFACE), { x: 0, y: 0, color: [0, 0, 0, 1] });
  chained(PAINT_NODE.gradientFill, (src, p) => renderGradientFill(src, p as unknown as GradientFillParams, WHOLE_SURFACE), { shape: "linear", from: [0, 0], to: [100, 0], stops: [] });
  chained(PAINT_NODE.move, (src, p) => renderMove(src, p as unknown as MoveParams, WHOLE_SURFACE), { dx: 0, dy: 0 });
  chained(PAINT_NODE.filter, (src, p) => ((p as { filter?: Filter }).filter ? applyFilter(src, (p as { filter: Filter }).filter, { x: 0, y: 0 }) : src), { filter: defaultFilter("gaussianBlur") });
  reg.register({
    type: PAINT_NODE.shape,
    category: "layer",
    inputs: [raster(MASK_PORT, "Mask")],
    outputs: [raster("out", "Image")],
    defaultInputs: () => ({ ...layerDefaults("Rectangle"), shape: "rect", x: 0, y: 0, w: 100, h: 100, fill: [0, 0, 0, 1] }),
    // A shape renders through the document's one composition path: the shape alone in a document of its size.
    evaluate: (node, _inputs, ctx) => ({ out: renderDocument({ ...ctx.graph, nodes: { doc: { ...ctx.graph.nodes.doc!, inputs: { ...ctx.graph.nodes.doc!.inputs, "layers.1": { wire: { node: node.id, port: "out" } } } }, [node.id]: node } } as OpGraph, ctx.rasters) }),
  });

  return reg;
}

/** The variadic port stem, re-exported so a dock can name a stack slot without importing `./types`. */
export { LAYERS_PORT };
