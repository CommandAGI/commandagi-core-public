/**
 * TYPE LAYERS — text as a layer of a painting, the way Photoshop keeps it: the words, the face, the size, the colour
 * and the alignment are the layer (`<text text="Title" size={96} … />` in the code); the pixels are made at render time
 * from the face's outlines. Nothing about a type layer is pixels, so it stays editable.
 *
 * Two kinds, as in Photoshop:
 *   point text      no `width`: (x, y) is the anchor on the first line's baseline; `align` says which end of the line
 *                   (or its middle) sits on it. Lines break only where the text has a newline.
 *   paragraph text  `width` (and `height`): (x, y) is the box's top left; the lines wrap inside the box and `align`
 *                   sets them in it; what does not fit the height is clipped.
 *
 * The layout is the shared `layoutText` (one place decides line breaks and glyph positions); the drawing is the shared
 * reference backend, through a `scene` node of the composition plan.
 */

import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { literals } from "@commandagi/document/graph";
import { layoutText, type TextBlock, type TextLayoutPlan } from "@commandagi/2d-core/text";
import { sceneNode, type PlanNode } from "@commandagi/2d-core/2d/composition";
import { textNode, type Scene2D } from "@commandagi/2d-core/2d/scene";
import type { Rgba } from "@commandagi/2d-core/color";
import type { LayerCommon } from "../types";
import { insertLayer, layerDefaults, newNodeId } from "../document";
import { DEFAULT_FAMILY, typeProvider } from "./fonts";

export const TEXT_NODE = "paint.text";

export type TypeAlign = "left" | "center" | "right";

export interface TypeLayerParams extends LayerCommon {
  text: string;
  x: number;
  y: number;
  size: number;
  font: string;
  weight: number;
  color: [number, number, number, number];
  align: TypeAlign;
  /** Extra space between glyphs, in document pixels (Photoshop's Tracking). */
  tracking?: number;
  /** A line's height, in document pixels (Photoshop's Leading); absent: the face's own. */
  leading?: number;
  /** A paragraph's box; absent for point text. */
  width?: number;
  height?: number;
}

/** A type layer's fields, with what the code leaves out filled in. */
export function typeParams(n: GraphNode | undefined): TypeLayerParams {
  const p = (literals(n) ?? {}) as Partial<TypeLayerParams>;
  return {
    name: p.name ?? "Text",
    visible: p.visible !== false,
    opacity: typeof p.opacity === "number" ? p.opacity : 1,
    blend: p.blend ?? "normal",
    text: typeof p.text === "string" ? p.text : "",
    x: Number(p.x ?? 0),
    y: Number(p.y ?? 0),
    size: Number(p.size ?? 72),
    font: typeof p.font === "string" && p.font ? p.font : DEFAULT_FAMILY,
    weight: Number(p.weight ?? 400),
    color: (Array.isArray(p.color) ? p.color : [0, 0, 0, 1]) as [number, number, number, number],
    align: p.align === "center" || p.align === "right" ? p.align : "left",
    ...(typeof p.tracking === "number" ? { tracking: p.tracking } : {}),
    ...(typeof p.leading === "number" ? { leading: p.leading } : {}),
    ...(typeof p.width === "number" ? { width: p.width } : {}),
    ...(typeof p.height === "number" ? { height: p.height } : {}),
  };
}

/** Where a type layer's lines are: the layout, its origin in the document, and the box it fills. */
export interface TypeLayout {
  layout: TextLayoutPlan;
  origin: { x: number; y: number };
  rect: { x: number; y: number; width: number; height: number };
}

export function typeLayout(p: TypeLayerParams): TypeLayout {
  const paragraph = typeof p.width === "number";
  const block: TextBlock = {
    runs: [
      {
        text: p.text,
        style: {
          font: { family: p.font, weight: p.weight, style: "normal" },
          sizePx: p.size,
          color: p.color as Rgba,
          ...(p.tracking ? { letterSpacing: p.tracking } : {}),
          // The shaper's line height is a multiple of the em size; a type layer's leading is pixels.
          ...(p.leading && p.size > 0 ? { lineHeight: p.leading / p.size } : {}),
        },
      },
    ],
    align: p.align,
    direction: "auto",
    verticalAlign: "top",
    overflow: paragraph && typeof p.height === "number" ? "clip" : "visible",
    ...(paragraph ? { width: p.width } : {}),
    ...(paragraph && typeof p.height === "number" ? { height: p.height } : {}),
  };
  const layout = layoutText(block, { provider: typeProvider(p.font, p.weight) });
  if (paragraph) return { layout, origin: { x: p.x, y: p.y }, rect: { x: p.x, y: p.y, width: p.width!, height: p.height ?? layout.height } };
  const first = layout.lines[0];
  const baseline = first ? first.y + first.baseline : p.size * 0.8;
  const shift = p.align === "center" ? layout.width / 2 : p.align === "right" ? layout.width : 0;
  const origin = { x: p.x - shift, y: p.y - baseline };
  return { layout, origin, rect: { x: origin.x, y: origin.y, width: layout.width, height: layout.height } };
}

/** A type layer as a plan node: its glyphs, drawn by the shared backend. */
export function compileType(graph: OpGraph, id: string, extent: { width: number; height: number }): PlanNode {
  const p = typeParams(graph.nodes[id]);
  const { layout, origin } = typeLayout(p);
  const scene: Scene2D = {
    bounds: { x: 0, y: 0, width: extent.width, height: extent.height },
    nodes: [textNode(`${id}:text`, layout, origin, { fill: { kind: "solid", color: p.color as Rgba }, label: p.text, role: "text" })],
    source: { domain: "paint", node: id },
  };
  return sceneNode(id, scene, { domain: "paint", node: id });
}

/** A layer named after its words, as Photoshop names a type layer. */
export function typeLayerName(text: string): string {
  const line = text.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > 32 ? `${line.slice(0, 31)}…` : line;
}

/** A new type layer on top of the stack (or at `index`). */
export function addTypeLayer(
  graph: OpGraph,
  params: Partial<TypeLayerParams> & { text: string; x: number; y: number },
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const id = newNodeId("text");
  // The order the code writes them in: the words first, then where, then how.
  const { text, x, y, name, ...rest } = params;
  const p: TypeLayerParams = {
    ...layerDefaults(name ?? (typeLayerName(text) || "Text")),
    text,
    x,
    y,
    size: 72,
    font: DEFAULT_FAMILY,
    weight: 400,
    color: [0, 0, 0, 1],
    align: "left",
    ...rest,
  };
  return { graph: insertLayer(graph, { id, type: TEXT_NODE, inputs: p as unknown as Record<string, unknown> }, containerId, index), id };
}
