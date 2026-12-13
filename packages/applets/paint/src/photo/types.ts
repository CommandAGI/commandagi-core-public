/**
 * THE PHOTO DOCUMENT — a layer stack, expressed in the universal op-graph.
 *
 * A photo (`.img.tsx`) IS an `OpGraph` (`@commandagi/document/graph`), the same substrate every graph
 * editor's document is built on. Nothing here invents a document format; it names the node TYPES a
 * photo document uses and the shape of each one's `params`.
 *
 * ## Why a stack, and not a free graph
 *
 * The op-graph can express any DAG, and a photo editor deliberately uses one shape of it: a `photo.doc`
 * node with a variadic input holding its layers bottom-to-top. That is not a limitation imported from
 * Photoshop — it is what makes ADJUSTMENT LAYERS meaningful. An adjustment layer acts on everything
 * beneath it, which is only a well-defined statement if "beneath" exists, and "beneath" is an ORDER.
 * A free graph would have to spell the same relationship out as an explicit wire per layer, and every
 * reorder would be a rewiring rather than a move.
 *
 * Within a layer the graph is free again: a raster layer's pixels flow through however many filter
 * nodes are chained onto it, and its mask input can be driven by anything that produces a raster —
 * another layer, a luminosity mask, a gradient. So the STACK is the composition order and the GRAPH is
 * how each layer is made, which is the division of labour the two models are each good at.
 */

import type { OpGraph } from "@commandagi/document/graph/types";
import type { Adjustment } from "./adjust";
import type { Filter } from "./filters";
import type { BlendMode } from "@commandagi/2d-core/color";

/** The container `kind` and the graph `meta.domain` tag — what identifies a package as a Photo document. */
export const PHOTO_GRAPH_KIND = "photo";

/** The node types a photo document uses. */
export const PHOTO_NODE = {
  /** The document root: canvas size, background, and the layer stack on its variadic input. */
  doc: "photo.doc",
  /** A layer of pixels — an imported photograph, a paintable layer, a pasted object. */
  raster: "photo.raster",
  /** A solid-colour layer. */
  fill: "photo.fill",
  /** A linear or radial gradient layer. */
  gradient: "photo.gradient",
  /** A NON-DESTRUCTIVE adjustment applied to everything below it in the stack. */
  adjust: "photo.adjust",
  /** A filter applied to one layer's own pixels (chained onto that layer, not onto the stack). */
  filter: "photo.filter",
  /** A nested stack — a layer group, with its own blend mode and opacity. */
  group: "photo.group",
} as const;

export type PhotoNodeType = (typeof PHOTO_NODE)[keyof typeof PHOTO_NODE];

/** The input port every layer-producing node exposes for its mask. */
export const MASK_PORT = "mask";
/** The input port a filter node pulls its source from. */
export const SRC_PORT = "src";
/** The variadic input port holding a stack's layers, bottom-to-top (`layers0`, `layers1`, …). */
export const LAYERS_PORT = "layers";

/** What every layer node carries, whatever kind it is. */
export interface LayerCommon {
  name: string;
  visible: boolean;
  /** 0..1. */
  opacity: number;
  blend: BlendMode;
  /**
   * CLIP TO THE LAYER BELOW — the layer is masked by the alpha of the layer directly beneath it.
   * Ubiquitous in real work (an adjustment that must affect only one object) and worth a flag rather
   * than a mask, because it tracks the layer below as that layer changes.
   */
  clip?: boolean;
  /** Editing lock — the UI refuses to modify it; the compositor does not care. */
  locked?: boolean;
}

export interface RasterLayerParams extends LayerCommon {
  /** Where the layer's own pixels sit on the canvas (a layer need not be canvas-sized). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Straighten: degrees the layer turns about its own centre (positive is clockwise on screen). */
  angle?: number;
}

export interface FillLayerParams extends LayerCommon {
  /** Straight-alpha RGBA, 0..1. */
  color: [number, number, number, number];
}

export interface GradientLayerParams extends LayerCommon {
  shape: "linear" | "radial";
  /** Endpoints in NORMALISED canvas coordinates, so a gradient survives a canvas resize. */
  from: [number, number];
  to: [number, number];
  stops: { at: number; color: [number, number, number, number] }[];
}

export interface AdjustLayerParams extends LayerCommon {
  adjustment: Adjustment;
}

export interface GroupLayerParams extends LayerCommon {
  collapsed?: boolean;
}

export interface FilterNodeParams {
  filter: Filter;
}

export interface DocParams {
  name: string;
  width: number;
  height: number;
  /** Straight-alpha RGBA the stack composites onto. Transparent by default — a photo document is not
   *  obliged to be opaque, and flattening onto white is an EXPORT decision, not a document one. */
  background: [number, number, number, number];
  /** Pixels per inch, carried for print/export. Never used by the compositor. */
  dpi?: number;
}

/** A Photo document is exactly an op-graph; this alias is for readers, not for the type system. */
export type PhotoDocument = OpGraph;

/** The kinds of node that may appear as a layer in a stack. */
export const LAYER_TYPES = [
  PHOTO_NODE.raster,
  PHOTO_NODE.fill,
  PHOTO_NODE.gradient,
  PHOTO_NODE.adjust,
  PHOTO_NODE.group,
] as const;

export function isLayerType(type: string): boolean {
  return (LAYER_TYPES as readonly string[]).includes(type);
}
