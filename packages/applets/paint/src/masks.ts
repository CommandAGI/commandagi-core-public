/**
 * A PAINTING'S LAYER MASKS — a picture of white (shows) and black (hides) that a layer is seen through, as Photoshop
 * keeps one. A mask here is not pixels: it is a white `paint.fill` with the brush strokes painted on it, wired to the
 * layer's `mask` port, so it is written in the code like any layer (`<mask><fill color={[1, 1, 1, 1]}><stroke … />
 * </fill></mask>`) and each stroke on it stays editable. `maskEnabled: false` on the layer turns the mask off without
 * removing it (`<mask enabled={false}>`).
 *
 * The mask hangs on the layer's BASE (its first node), not on the stroke at the top of its chain: painting on the
 * layer moves the top, the mask stays the layer's.
 *
 * PURE: graph → graph.
 */

import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { literals, wire, wireOf } from "@commandagi/document/graph";
import { addStroke, layerDefaults, newNodeId } from "./document";
import { MASK_PORT, PAINT_NODE, SRC_PORT, isChainType } from "./types";

/** A slot's base: the layer its strokes are painted on. */
export function baseOf(graph: OpGraph, slot: string): GraphNode | undefined {
  let n = graph.nodes[slot];
  while (n && isChainType(n.type)) {
    const down = wireOf(n, SRC_PORT);
    n = down ? graph.nodes[down.node] : undefined;
  }
  return n;
}

/** The node whose `mask` the layer in `slot` is seen through (the slot's own, else its base's). */
export function maskedNode(graph: OpGraph, slot: string): GraphNode | undefined {
  const top = graph.nodes[slot];
  if (top && wireOf(top, MASK_PORT)) return top;
  const base = baseOf(graph, slot);
  return base && wireOf(base, MASK_PORT) ? base : undefined;
}

/** The top of the slot's mask chain (the last stroke painted on the mask, or its fill), if it has a mask. */
export function maskTop(graph: OpGraph, slot: string): string | undefined {
  const n = maskedNode(graph, slot);
  const w = n && wireOf(n, MASK_PORT);
  return w && graph.nodes[w.node] ? w.node : undefined;
}

/** Whether the slot's mask is on. */
export function maskEnabled(graph: OpGraph, slot: string): boolean {
  const n = maskedNode(graph, slot);
  return !n || (literals(n) as { maskEnabled?: boolean }).maskEnabled !== false;
}

const withInputs = (graph: OpGraph, n: GraphNode, inputs: Record<string, unknown>): OpGraph => ({ ...graph, nodes: { ...graph.nodes, [n.id]: { ...n, inputs } } });

/** A white mask (everything shows) on the layer in `slot`. */
export function addBrushMask(graph: OpGraph, slot: string): { graph: OpGraph; id: string } {
  const base = baseOf(graph, slot);
  if (!base) return { graph, id: "" };
  const id = newNodeId("mask");
  const fill: GraphNode = { id, type: PAINT_NODE.fill, inputs: { ...layerDefaults("Mask"), color: [1, 1, 1, 1] } };
  const next = { ...graph, nodes: { ...graph.nodes, [id]: fill } };
  return { graph: withInputs(next, base, { ...base.inputs, [MASK_PORT]: wire(id, "out") }), id };
}

/** The chain under a mask's top, top first. */
function maskChain(graph: OpGraph, top: string): GraphNode[] {
  const out: GraphNode[] = [];
  let n: GraphNode | undefined = graph.nodes[top];
  while (n) {
    out.push(n);
    if (!isChainType(n.type)) break;
    const down = wireOf(n, SRC_PORT);
    n = down ? graph.nodes[down.node] : undefined;
  }
  return out;
}

/** A brush stroke painted on the slot's mask: a new stroke on the mask's chain, the mask moved to it. */
export function addMaskStroke(graph: OpGraph, slot: string, stroke: Parameters<typeof addStroke>[2]): { graph: OpGraph; id: string } {
  const owner = maskedNode(graph, slot), top = maskTop(graph, slot);
  if (!owner || !top) return { graph, id: "" };
  const r = addStroke(graph, top, stroke);
  const n = r.graph.nodes[owner.id]!;
  return { graph: withInputs(r.graph, n, { ...n.inputs, [MASK_PORT]: wire(r.id, "out") }), id: r.id };
}

/** Turn the mask on or off (Shift-click its thumbnail). */
export function setMaskEnabled(graph: OpGraph, slot: string, on: boolean): OpGraph {
  const n = maskedNode(graph, slot);
  if (!n) return graph;
  const { maskEnabled: _, ...inputs } = n.inputs;
  return withInputs(graph, n, on ? inputs : { ...inputs, maskEnabled: false });
}

/**
 * The mask's picture inverted: its fill's colour and every stroke's colour turned to their opposites. Exact for a mask
 * painted with the brush and the smudge (each mixes colours linearly, so the opposite colours give the opposite
 * picture).
 */
export function invertMask(graph: OpGraph, slot: string): OpGraph {
  const top = maskTop(graph, slot);
  if (!top) return graph;
  const nodes = { ...graph.nodes };
  for (const n of maskChain(graph, top)) {
    const c = (literals(n) as { color?: number[] }).color;
    if (!Array.isArray(c)) continue;
    nodes[n.id] = { ...n, inputs: { ...n.inputs, color: [1 - c[0]!, 1 - c[1]!, 1 - c[2]!, c[3] ?? 1] } };
  }
  return { ...graph, nodes };
}

/** The mask and the strokes on it removed. */
export function deleteMask(graph: OpGraph, slot: string): OpGraph {
  const owner = maskedNode(graph, slot), top = maskTop(graph, slot);
  if (!owner || !top) return graph;
  const nodes = { ...graph.nodes };
  for (const n of maskChain(graph, top)) delete nodes[n.id];
  const { [MASK_PORT]: _, maskEnabled: __, ...inputs } = owner.inputs;
  nodes[owner.id] = { ...owner, inputs };
  return { ...graph, nodes };
}
