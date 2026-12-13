/**
 * THE EDITS OF A PAINTING'S SELECT, FILL, SHAPE, MOVE AND CROP TOOLS — pure `graph → graph`, like `./document.ts`,
 * each one element or one attribute in the code.
 *
 *   paintBucket     a `<bucket>` on the layer          gradientFill  a `<gradientFill>` on the layer
 *   addShapeLayer   a `<rect>`, `<ellipse>`, `<polygon>` or `<line>` layer
 *   moveContent     a `<move>` on a pixel layer (consecutive moves of the same pixels are one), new numbers on a shape,
 *                   each layer of a group moved
 *   cropPainting    the canvas made the rect's size, and every coordinate in the painting moved by its corner
 */

import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { literals, wireOf } from "@commandagi/document/graph";
import { addChainNode, docNode, insertLayer, layerDefaults, newNodeId, patchLayer, slotOf, stackLayers } from "./document";
import { PAINT_NODE, SRC_PORT, isChainType } from "./types";
import { shiftSelection, type Selection } from "./select";
import { maskTop } from "./masks";
import { shiftShape, type ShapeParams } from "./shape";
import type { BucketParams, GradientFillParams } from "./chain-ops";

/** A slot's chain from its base up. */
export function chainNodes(g: OpGraph, slot: string): GraphNode[] {
  const out: GraphNode[] = [];
  let n = g.nodes[slot];
  while (n) {
    out.unshift(n);
    if (!isChainType(n.type)) break;
    const down = wireOf(n, SRC_PORT);
    n = down ? g.nodes[down.node] : undefined;
  }
  return out;
}

const withSelection = (selection?: Selection | null) => (selection?.length ? { selection } : {});

export function paintBucket(g: OpGraph, slot: string, p: BucketParams, containerId?: string) {
  const { selection, ...own } = p;
  return addChainNode(g, slot, PAINT_NODE.bucket, { ...own, ...withSelection(selection) }, { containerId });
}

export function gradientFill(g: OpGraph, slot: string, p: GradientFillParams, containerId?: string) {
  const { selection, ...own } = p;
  return addChainNode(g, slot, PAINT_NODE.gradientFill, { ...own, ...withSelection(selection) }, { containerId });
}

/**
 * Delete: a pixel layer's pixels cleared, inside `selection` when there is one. A shape, a type layer or a fill is
 * geometry and colour, not pixels, so it is left as it is and the caller is told.
 */
export function eraseContent(g: OpGraph, slot: string, selection?: Selection | null, containerId?: string): { graph: OpGraph; id: string; cleared: boolean } {
  const base = chainNodes(g, slot)[0];
  if (!base || base.type !== PAINT_NODE.layer) return { graph: g, id: slot, cleared: false };
  return { ...addChainNode(g, slot, PAINT_NODE.erase, { ...withSelection(selection) }, { containerId }), cleared: true };
}

export function addShapeLayer(g: OpGraph, p: ShapeParams, name: string, containerId?: string, index?: number): { graph: OpGraph; id: string } {
  const id = newNodeId("shape");
  const params: Record<string, unknown> = { ...layerDefaults(name), ...p };
  for (const k of Object.keys(params)) if (params[k] === undefined || params[k] === null) delete params[k];
  return { graph: insertLayer(g, { id, type: PAINT_NODE.shape, inputs: params }, containerId, index), id };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Free Transform: a pixel layer's pixels scaled by (scaleX, scaleY), turned by `angle` about (`cx`, `cy`) and moved by
 * (dx, dy). One node per transform; the numbers are what the Transform frame's handles set.
 */
export function freeTransform(
  g: OpGraph,
  slot: string,
  p: { cx: number; cy: number; dx?: number; dy?: number; scaleX?: number; scaleY?: number; angle?: number },
  containerId?: string,
): { graph: OpGraph; id: string; transformed: boolean } {
  const base = chainNodes(g, slot)[0];
  if (!base || base.type !== PAINT_NODE.layer) return { graph: g, id: slot, transformed: false };
  const own: Record<string, unknown> = { cx: Math.round(p.cx), cy: Math.round(p.cy) };
  if (p.dx) own.dx = p.dx;
  if (p.dy) own.dy = p.dy;
  if (p.scaleX !== undefined && p.scaleX !== 1) own.scaleX = p.scaleX;
  if (p.scaleY !== undefined && p.scaleY !== 1) own.scaleY = p.scaleY;
  if (p.angle) own.angle = p.angle;
  return { ...addChainNode(g, slot, PAINT_NODE.freeTransform, own, { containerId }), transformed: true };
}

/**
 * Move what the Move tool holds by (dx, dy): a pixel layer's pixels (or, with a selection, the selected ones), a
 * shape's geometry, every layer of a group. A fill and an adjustment cover the canvas and do not move. Returns the
 * slot's id after the edit (a new `<move>` becomes the slot).
 */
export function moveContent(g: OpGraph, slot: string, dx: number, dy: number, selection?: Selection | null, containerId?: string): { graph: OpGraph; id: string } {
  if (!dx && !dy) return { graph: g, id: slot };
  const chain = chainNodes(g, slot);
  const base = chain[0];
  if (!base) return { graph: g, id: slot };
  // A whole-layer move carries its mask, including when the mask is disabled. A mask that is a layer of the stack is
  // that layer, shown where the stack puts it: this move leaves it alone.
  if (!selection?.length && [PAINT_NODE.layer, PAINT_NODE.text, PAINT_NODE.shape, PAINT_NODE.group].some((type) => type === base.type)) {
    const mask = maskTop(g, slot);
    if (mask && !slotOf(g, mask)) g = shiftNodes(g, chainNodes(g, mask), dx, dy);
  }
  if (base.type === PAINT_NODE.shape) {
    return { graph: patchLayer(g, base.id, shiftShape(literals(base) as unknown as ShapeParams, dx, dy) as Record<string, unknown>), id: slot };
  }
  // A type layer is words at a place: the move is its place.
  if (base.type === PAINT_NODE.text) {
    const p = literals(base) as { x?: number; y?: number };
    return { graph: patchLayer(g, base.id, { x: Number(p.x ?? 0) + dx, y: Number(p.y ?? 0) + dy }), id: slot };
  }
  if (base.type === PAINT_NODE.group) {
    let next = g;
    for (const inner of stackLayers(g, base.id)) next = moveContent(next, inner, dx, dy, selection, base.id).graph;
    return { graph: next, id: slot };
  }
  if (base.type !== PAINT_NODE.layer) return { graph: g, id: slot };
  const top = g.nodes[slot]!;
  if (top.type === PAINT_NODE.move) {
    // The same pixels moved again (the selection rode along with the last move): one <move>, so a drag back restores.
    const p = literals(top) as { dx?: number; dy?: number; selection?: Selection };
    const moved = p.selection ? shiftSelection(p.selection, p.dx ?? 0, p.dy ?? 0) : undefined;
    if (same(moved, selection?.length ? selection : undefined)) {
      return { graph: patchLayer(g, slot, { dx: (p.dx ?? 0) + dx, dy: (p.dy ?? 0) + dy }), id: slot };
    }
  }
  return addChainNode(g, slot, PAINT_NODE.move, { dx, dy, ...withSelection(selection) }, { containerId });
}

/**
 * Crop the canvas to `rect` (document pixels): the canvas takes its size and everything drawn moves by its corner, so
 * the code's numbers stay canvas pixels. Strokes, fills and shapes are data, so what falls outside is still in the
 * code, and a later crop that widens the canvas shows it again.
 */
export function cropPainting(g: OpGraph, rect: { x: number; y: number; width: number; height: number }): OpGraph {
  const dx = -Math.round(rect.x), dy = -Math.round(rect.y);
  g = shiftNodes(g, Object.values(g.nodes), dx, dy);
  const root = docNode(g);
  return patchLayer(g, root.id, { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) });
}

function shiftNodes(g: OpGraph, moved: GraphNode[], dx: number, dy: number): OpGraph {
  const nodes = { ...g.nodes };
  const sel = (v: unknown) => (Array.isArray(v) && v.length ? { selection: shiftSelection(v as Selection, dx, dy) } : {});
  for (const n of moved) {
    const p = literals(n) as Record<string, unknown>;
    let patch: Record<string, unknown> | null = null;
    switch (n.type) {
      case PAINT_NODE.layer:
      case PAINT_NODE.text:
        patch = { x: Number(p.x ?? 0) + dx, y: Number(p.y ?? 0) + dy };
        break;
      case PAINT_NODE.stroke: {
        const mirror = p.mirror as { axis: "x" | "y"; center: number } | null | undefined;
        patch = {
          points: ((p.points as { x: number; y: number }[] | undefined) ?? []).map((q) => ({ ...q, x: q.x + dx, y: q.y + dy })),
          ...(mirror ? { mirror: { ...mirror, center: mirror.center + (mirror.axis === "x" ? dx : dy) } } : {}),
          ...sel(p.selection),
        };
        break;
      }
      case PAINT_NODE.bucket:
        patch = { x: Number(p.x ?? 0) + dx, y: Number(p.y ?? 0) + dy, ...sel(p.selection) };
        break;
      case PAINT_NODE.gradientFill: {
        const at = (v: unknown) => {
          const [x, y] = (Array.isArray(v) ? v : [0, 0]) as [number, number];
          return [x + dx, y + dy];
        };
        patch = { from: at(p.from), to: at(p.to), ...sel(p.selection) };
        break;
      }
      case PAINT_NODE.move:
      case PAINT_NODE.erase:
      case PAINT_NODE.fill:
        patch = sel(p.selection);
        break;
      case PAINT_NODE.freeTransform:
        // The pivot and the move are places in the canvas; the scale and the angle are not.
        patch = {
          cx: Number(p.cx ?? 0) + dx,
          cy: Number(p.cy ?? 0) + dy,
          ...(p.dx !== undefined ? { dx: Number(p.dx) + dx } : {}),
          ...(p.dy !== undefined ? { dy: Number(p.dy) + dy } : {}),
        };
        break;
      case PAINT_NODE.shape:
        patch = shiftShape(p as unknown as ShapeParams, dx, dy) as Record<string, unknown>;
        break;
      case PAINT_NODE.adjust: {
        const adj = p.adjustment as { selection?: unknown } | undefined;
        if (adj && Array.isArray(adj.selection)) patch = { adjustment: { ...adj, ...sel(adj.selection) } };
        break;
      }
    }
    if (patch && Object.keys(patch).length) nodes[n.id] = { ...n, inputs: { ...n.inputs, ...patch } };
  }
  return { ...g, nodes };
}

