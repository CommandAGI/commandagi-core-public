/**
 * THE PAINT DOCUMENT — a layer stack whose layers are chains of real brush strokes, expressed in the
 * universal op-graph.
 *
 * A paint document (`.paint.tsx`) IS an `OpGraph` (`@commandagi/document/graph`), the same substrate every
 * graph editor's document is built on — read `app-photo/src/types.ts` first for why a STACK (rather than
 * a free graph) is the composition order, and why the graph is free again within a layer. Paint reuses
 * that shape exactly: a `paint.doc` node with a variadic `layers` input, bottom-to-top.
 *
 * ## What Paint adds: the STROKE CHAIN
 *
 * A stack slot points at the TOP of a chain — either a bare `paint.layer`/`paint.fill`/`paint.group` (no
 * strokes yet) or the most-recent `paint.stroke` in a sequence chained onto a base via `src`, exactly the
 * way `photo.filter` chains onto a layer. Every completed brush stroke is therefore a real graph node:
 * undoable, agent-inspectable, non-destructively reorderable — never a mutation of a shared buffer. See
 * `./document.ts`'s `addStroke` and `./compose.ts`'s `resolveNode` for the two ends of that chain.
 *
 * ## Float, not bytes — the same reason Photo is a separate app from Draw's paint mode
 *
 * Buffers are float `Surface2D`s (`@commandagi/2d-core/image`), not 8-bit `ImageData`.
 * Stacking many low-opacity brush strokes bands at 8 bits for the exact reason stacking adjustment
 * layers does in Photo — each stamp is a small quantisation, and dozens of strokes compound it visibly.
 */

import type { OpGraph } from "@commandagi/document/graph/types";
import type { BlendMode } from "@commandagi/2d-core/color";
import type { StrokeParams } from "./brush";
import type { Selection } from "./select";

/** The container `kind` and the graph `meta.domain` tag — what identifies a package as a Paint document. */
export const PAINT_GRAPH_KIND = "paint";

/** The node types a paint document uses. */
export const PAINT_NODE = {
  /** The document root: canvas size, background, and the layer stack on its variadic input. */
  doc: "paint.doc",
  /** A raster base a stroke chain can sit on top of — an imported image, or a blank transparent canvas. */
  layer: "paint.layer",
  /** ONE completed brush stroke, chained onto `src` (a layer, or the previous stroke). No Photo analog. */
  stroke: "paint.stroke",
  /** A solid-colour layer. */
  fill: "paint.fill",
  /** A nested stack — a layer group, with its own blend mode and opacity. */
  group: "paint.group",
  /** An adjustment layer: the photo's adjustments (curves, levels …) over everything below it. */
  adjust: "paint.adjust",
  /** A shape layer: a rectangle, an ellipse, a polygon or a line, as vector geometry (`./shape.ts`). */
  shape: "paint.shape",
  /** The Paint Bucket, chained on a pixel layer like a stroke (`./chain-ops.ts`). */
  bucket: "paint.bucket",
  /** The Gradient tool, chained on a pixel layer. */
  gradientFill: "paint.gradientFill",
  /** The Move tool's move of a layer's pixels (or its selected pixels), chained on the layer. */
  move: "paint.move",
  /** Delete: the layer's pixels (or the selected ones) cleared, chained on the layer. */
  erase: "paint.erase",
  /** Free Transform: the layer's pixels resampled (scaled, turned, moved) about a pivot, chained on the layer. */
  freeTransform: "paint.freeTransform",
  /** A filter (the photo's: `./photo/filters.ts`) on what is painted under it, chained on the layer like a stroke. */
  filter: "paint.filter",
  /** A type layer: words, face, size and colour (`./type/text.ts`), drawn from the face's outlines at render. */
  text: "paint.text",
} as const;

/** The nodes chained on a pixel layer through `src`, oldest first: what was painted, filled, moved and filtered on it. */
export const CHAIN_TYPES = [PAINT_NODE.stroke, PAINT_NODE.bucket, PAINT_NODE.gradientFill, PAINT_NODE.move, PAINT_NODE.erase, PAINT_NODE.freeTransform, PAINT_NODE.filter] as const;

export function isChainType(type: string): boolean {
  return (CHAIN_TYPES as readonly string[]).includes(type);
}

export type PaintNodeType = (typeof PAINT_NODE)[keyof typeof PAINT_NODE];

/** The input port every layer-producing node exposes for its mask. */
export const MASK_PORT = "mask";
/** The input port a stroke node pulls its chain-parent from (the layer or stroke beneath it). */
export const SRC_PORT = "src";
/** The variadic input port holding a stack's layers, bottom-to-top (`layers.1`, `layers.2`, …). */
export const LAYERS_PORT = "layers";

/** What every layer node carries, whatever kind it is (including a stroke standing in for its slot). */
export interface LayerCommon {
  name: string;
  visible: boolean;
  /** 0..1. */
  opacity: number;
  blend: BlendMode;
  /** CLIP TO THE LAYER BELOW — masked by the alpha of the layer directly beneath it in the stack. */
  clip?: boolean;
  /** Editing lock — the UI refuses to modify it; the compositor does not care. */
  locked?: boolean;
}

export interface LayerParams extends LayerCommon {
  /** Where the layer's own pixels sit on the canvas (a layer need not be canvas-sized). */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FillLayerParams extends LayerCommon {
  /** Straight-alpha RGBA, 0..1. */
  color: [number, number, number, number];
}

export interface GroupLayerParams extends LayerCommon {
  collapsed?: boolean;
}

/**
 * A completed brush stroke's node params: its own geometry/brush/colour ({@link StrokeParams}, `./brush`)
 * plus the `LayerCommon` fields it carries for the same reason `photo.filter` does — every stroke has
 * them, but only the copy on whichever stroke happens to be the stack slot's current top-of-chain pointer
 * is ever read by the compositor's stack walk (`./compose.ts`).
 */
export interface StrokeNodeParams extends LayerCommon, StrokeParams {
  /** The region the stroke may change (`./select.ts`); absent, the whole layer. */
  selection?: Selection;
}

export interface DocParams {
  name: string;
  width: number;
  height: number;
  /** Straight-alpha RGBA the stack composites onto. Transparent by default. */
  background: [number, number, number, number];
  /** Pixels per inch, carried for print/export. Never used by the compositor. */
  dpi?: number;
}

/** A Paint document is exactly an op-graph; this alias is for readers, not for the type system. */
export type PaintDocument = OpGraph;

/** The kinds of node that may appear as a BASE (chain-bottom) layer in a stack. `paint.stroke` is
 *  deliberately excluded here — like `photo.filter`, it is a CHAIN member, not a base; `isLayerNode`
 *  in `./document.ts` is what a layers panel actually walks. */
export const LAYER_TYPES = [PAINT_NODE.layer, PAINT_NODE.fill, PAINT_NODE.group, PAINT_NODE.adjust, PAINT_NODE.shape, PAINT_NODE.text] as const;

export function isLayerType(type: string): boolean {
  return (LAYER_TYPES as readonly string[]).includes(type);
}
