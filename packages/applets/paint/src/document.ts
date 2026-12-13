/**
 * THE DOCUMENT — building and editing a Paint graph.
 *
 * Every function here is a pure `graph → graph`, exactly Photo's `document.ts` (read it first — this file
 * mirrors its structure deliberately). The one new shape is the STROKE CHAIN: `addStroke` appends a brush
 * stroke onto a chain-parent (a base layer or a prior stroke) and, when that parent was the stack's
 * current top, retargets the stack slot to the new stroke — the same mechanism `addFilter` uses in Photo,
 * one level simpler (a stroke's own `points`/`brush`/`color` are supplied fresh by the caller; there is no
 * separate "carry forward" step the way an adjustment's settings persist across a filter insert).
 */

import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph/types";
import {
  orderedBindings,
  variadicCount,
  setVariadicBindings,
  variadicPortId,
  type VariadicPortSet,
} from "@commandagi/document/graph/variadic";
import type { StrokeParams } from "./brush";
import {
  DocParams,
  LAYERS_PORT,
  MASK_PORT,
  PAINT_GRAPH_KIND,
  PAINT_NODE,
  SRC_PORT,
  isChainType,
  isLayerType,
  type FillLayerParams,
  type GroupLayerParams,
  type LayerCommon,
  type LayerParams,
} from "./types";

import { literals } from "@commandagi/document/graph";
import { defaultAdjustment, type Adjustment, type AdjustmentType } from "./photo/adjust";
import type { Filter } from "./photo/filters";
import { wireOf, wire } from "@commandagi/document/graph";
/** The stack's variadic declaration — shared by `paint.doc` and `paint.group`, because a group IS a stack. */
export const LAYER_SET: VariadicPortSet = {
  id: LAYERS_PORT,
  name: "Layer",
  type: "raster2d",
  min: 0,
  count: 0,
};

let seq = 0;
/** Deterministic-per-process ids. The editor replaces this with nanoid; tests want stable names. */
export function newNodeId(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

function node(id: string, type: string, params: Record<string, unknown>): GraphNode {
  return { id, type, inputs: params };
}

/** Sensible defaults for the layer fields every kind shares. */
export function layerDefaults(name: string): LayerCommon {
  return { name, visible: true, opacity: 1, blend: "normal" };
}

/** A fresh, empty document at the given canvas size. */
export function createDocument(opts?: Partial<DocParams>): OpGraph {
  const docId = "doc";
  const params: DocParams & Record<string, unknown> = {
    name: opts?.name ?? "Untitled",
    width: opts?.width ?? 1920,
    height: opts?.height ?? 1080,
    background: opts?.background ?? [0, 0, 0, 0],
    ...(opts?.dpi != null ? { dpi: opts.dpi } : {}),
  };
  return {
    id: `paint:${newNodeId("doc")}`,
    nodes: { [docId]: node(docId, PAINT_NODE.doc, params) },
    outputs: [docId],
    meta: { domain: PAINT_GRAPH_KIND, name: params.name },
  };
}

/** The document node — the stack root. Throws when the graph is not a paint document. */
export function docNode(graph: OpGraph): GraphNode {
  const found = Object.values(graph.nodes).find((n) => n.type === PAINT_NODE.doc);
  if (!found) throw new Error("not a paint document: no paint.doc node");
  return found;
}

export function docParams(graph: OpGraph): DocParams {
  const p = literals(docNode(graph)) as Partial<DocParams>;
  return {
    name: p.name ?? "Untitled",
    width: p.width ?? 1920,
    height: p.height ?? 1080,
    background: p.background ?? [0, 0, 0, 0],
    ...(p.dpi != null ? { dpi: p.dpi } : {}),
  };
}

/** The stack owner for a container node id (`undefined` = the document root). */
function stackNode(graph: OpGraph, containerId?: string): GraphNode {
  if (!containerId) return docNode(graph);
  const n = graph.nodes[containerId];
  if (!n || (n.type !== PAINT_NODE.group && n.type !== PAINT_NODE.doc)) {
    throw new Error(`node "${containerId}" is not a layer container`);
  }
  return n;
}

/** The layer node ids of a stack, BOTTOM-TO-TOP (the compositing order — see Photo's `document.ts`). */
export function stackLayers(graph: OpGraph, containerId?: string): string[] {
  const owner = stackNode(graph, containerId);
  return orderedBindings(owner, LAYER_SET)
    .map((b) => b?.node)
    .filter((id): id is string => !!id && !!graph.nodes[id]);
}

/** Every layer node id in the document, depth-first, bottom-to-top within each stack. */
export function allLayers(graph: OpGraph, containerId?: string): string[] {
  const out: string[] = [];
  for (const id of stackLayers(graph, containerId)) {
    out.push(id);
    if (graph.nodes[id]?.type === PAINT_NODE.group) out.push(...allLayers(graph, id));
  }
  return out;
}

/** Rewrite a stack's ordered ports from a bottom-to-top id list. The one place port numbering is set. */
function withStack(graph: OpGraph, containerId: string | undefined, ids: string[]): OpGraph {
  const owner = stackNode(graph, containerId);
  return setVariadicBindings(
    graph,
    owner.id,
    LAYER_SET,
    ids.map((id) => ({ node: id, port: "out" })),
  );
}

/** Insert a layer node into a stack at `index` (bottom-to-top; default = on top). */
export function insertLayer(graph: OpGraph, layer: GraphNode, containerId?: string, index?: number): OpGraph {
  const ids = stackLayers(graph, containerId);
  const at = index == null ? ids.length : Math.max(0, Math.min(ids.length, index));
  const next: OpGraph = { ...graph, nodes: { ...graph.nodes, [layer.id]: layer } };
  return withStack(next, containerId, [...ids.slice(0, at), layer.id, ...ids.slice(at)]);
}

// ── Adding layers ────────────────────────────────────────────────────────────────────────────────

export function addLayer(
  graph: OpGraph,
  opts: Partial<LayerParams> & { name?: string } = {},
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const doc = docParams(graph);
  const id = newNodeId("layer");
  const params: LayerParams = {
    ...layerDefaults(opts.name ?? "Layer"),
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    width: opts.width ?? doc.width,
    height: opts.height ?? doc.height,
    ...opts,
  };
  return {
    graph: insertLayer(graph, node(id, PAINT_NODE.layer, params as never), containerId, index),
    id,
  };
}

export function addFillLayer(
  graph: OpGraph,
  color: [number, number, number, number],
  opts?: { name?: string },
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const id = newNodeId("fill");
  const params: FillLayerParams = { ...layerDefaults(opts?.name ?? "Fill"), color };
  return {
    graph: insertLayer(graph, node(id, PAINT_NODE.fill, params as never), containerId, index),
    id,
  };
}

export function addGroupLayer(
  graph: OpGraph,
  opts?: { name?: string },
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const id = newNodeId("group");
  const params: GroupLayerParams & Record<string, unknown> = {
    ...layerDefaults(opts?.name ?? "Group"),
  };
  return {
    graph: insertLayer(graph, node(id, PAINT_NODE.group, params), containerId, index),
    id,
  };
}

/** An adjustment layer (the photo's adjustments, the same engine): it changes everything below it in its stack. */
export function addAdjustmentLayer(
  graph: OpGraph,
  type: AdjustmentType,
  opts?: { name?: string; adjustment?: Adjustment },
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const id = newNodeId("adjust");
  const params = { ...layerDefaults(opts?.name ?? type), adjustment: opts?.adjustment ?? defaultAdjustment(type) };
  return {
    graph: insertLayer(graph, node(id, PAINT_NODE.adjust, params as never), containerId, index),
    id,
  };
}

// ── Strokes — chained onto a base or another stroke, retargeting the stack slot ────────────────────

/**
 * Append a completed brush stroke onto `chainParentId` (a `paint.layer`/`paint.fill`/`paint.group` id for
 * a fresh chain, or another `paint.stroke` id to keep painting on top of a prior stroke). If the parent
 * was the stack's current top-of-chain, the stack slot is retargeted to the new stroke, so the stack
 * always points at whatever is currently on top. Mirrors `addFilter`'s stack-retargeting mechanism.
 */
export function addStroke(
  graph: OpGraph,
  chainParentId: string,
  stroke: StrokeParams & { selection?: unknown },
  opts?: { name?: string; containerId?: string },
): { graph: OpGraph; id: string } {
  return addChainNode(graph, chainParentId, PAINT_NODE.stroke, stroke as unknown as Record<string, unknown>, opts);
}

/**
 * Chain any operation on a layer (a stroke, a bucket fill, a gradient, a move: `CHAIN_TYPES`) as `addStroke` does: it
 * carries its parent's layer fields, and when the parent was the slot's top it becomes the slot.
 */
export function addChainNode(
  graph: OpGraph,
  chainParentId: string,
  type: string,
  own: Record<string, unknown>,
  opts?: { name?: string; containerId?: string },
): { graph: OpGraph; id: string } {
  const id = newNodeId(type.slice(type.indexOf(".") + 1).toLowerCase());
  const parent = graph.nodes[chainParentId];
  const parentCommon: LayerCommon = parent
    ? {
        name: (literals(parent) as Partial<LayerCommon>).name ?? "Layer",
        visible: (literals(parent) as Partial<LayerCommon>).visible ?? true,
        opacity: (literals(parent) as Partial<LayerCommon>).opacity ?? 1,
        blend: (literals(parent) as Partial<LayerCommon>).blend ?? "normal",
      }
    : layerDefaults("Stroke");
  const params: Record<string, unknown> = {
    ...parentCommon,
    ...(opts?.name ? { name: opts.name } : {}),
    ...own,
  };
  const chainNode: GraphNode = {
    id,
    type,
    inputs: { ...params, [SRC_PORT]: wire(chainParentId, "out") },
  };
  const containerId = opts?.containerId;
  const ids = stackLayers(graph, containerId);
  const at = ids.indexOf(chainParentId);
  const next: OpGraph = { ...graph, nodes: { ...graph.nodes, [id]: chainNode } };
  if (at < 0) return { graph: next, id };
  return {
    graph: withStack(
      next,
      containerId,
      ids.map((x) => (x === chainParentId ? id : x)),
    ),
    id,
  };
}

/** The stack slot a node is in (a layer, or anything painted on it), and the group that holds the slot. */
export function slotOf(graph: OpGraph, id: string, containerId?: string): { slot: string; containerId?: string } | null {
  for (const slot of stackLayers(graph, containerId)) {
    let n: GraphNode | undefined = graph.nodes[slot];
    let base = n;
    while (n) {
      if (n.id === id) return { slot, ...(containerId ? { containerId } : {}) };
      base = n;
      const down = isChainType(n.type) ? wireOf(n, SRC_PORT) : null;
      n = down ? graph.nodes[down.node] : undefined;
    }
    if (base?.type === PAINT_NODE.group) {
      const inner = slotOf(graph, id, base.id);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * Add a filter (the photo's: `./photo/filters.ts`) on a pixel layer. It chains on what is painted there now and
 * changes all of it; what is painted after it goes over the filtered pixels. `layerId` is the layer or anything
 * painted on it. A layer that holds no pixels of its own (a fill, a shape, type, a group, an adjustment) is refused.
 */
export function addFilter(graph: OpGraph, layerId: string, filter: Filter): { graph: OpGraph; id: string } {
  const at = slotOf(graph, layerId);
  if (!at) throw new Error(`no layer ${layerId} in the painting`);
  let base = graph.nodes[at.slot]!;
  for (let down = isChainType(base.type) ? wireOf(base, SRC_PORT) : null; down && graph.nodes[down.node]; down = isChainType(base.type) ? wireOf(base, SRC_PORT) : null) base = graph.nodes[down.node]!;
  if (base.type !== PAINT_NODE.layer) throw new Error(`${layerCommon(graph.nodes[at.slot]).name} is not a pixel layer; a filter goes on a layer that is painted on`);
  return addChainNode(graph, at.slot, PAINT_NODE.filter, { filter }, at.containerId ? { containerId: at.containerId } : undefined);
}

// ── Editing ──────────────────────────────────────────────────────────────────────────────────────

/** Patch a node's params. The one write path — every edit below and every agent tool funnels through it. */
export function patchLayer(graph: OpGraph, id: string, patch: Record<string, unknown>): OpGraph {
  const n = graph.nodes[id];
  if (!n) return graph;
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs: { ...n?.inputs, ...patch } } } };
}

/** Move a layer within its stack. `to` is a bottom-to-top index in the SAME stack. */
export function moveLayer(graph: OpGraph, id: string, to: number, containerId?: string): OpGraph {
  const ids = stackLayers(graph, containerId);
  const from = ids.indexOf(id);
  if (from < 0) return graph;
  const next = ids.slice();
  next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, id);
  return withStack(graph, containerId, next);
}

/** Remove a layer (and, for a group, everything inside it) from a stack. */
export function removeLayer(graph: OpGraph, id: string, containerId?: string): OpGraph {
  const ids = stackLayers(graph, containerId);
  // THE SLOT IS NOT ALWAYS THE LAYER. `addStroke`/`addFilter` RETARGET a stack slot to the new
  // top-of-chain, so after painting on a layer the stack holds the topmost STROKE and the layer is
  // only reachable by walking that chain down. Matching the slot by id alone therefore failed to find
  // any layer that had ever been painted on — it fell through to the group search and returned the
  // graph unchanged, which is a silent no-op rather than an error.
  const slot = ids.find(
    (x) => x === id || reachesDoomed(graph, graph.nodes[x]!, new Set([id])),
  );
  if (slot === undefined) {
    // Not in this stack — try the groups, so a caller need not know where a layer lives.
    for (const candidate of ids) {
      if (graph.nodes[candidate]?.type !== PAINT_NODE.group) continue;
      const inner = removeLayer(graph, id, candidate);
      if (inner !== graph) return inner;
    }
    return graph;
  }
  const doomed = new Set<string>([
    id,
    ...(graph.nodes[id]?.type === PAINT_NODE.group ? allLayers(graph, id) : []),
  ]);
  // A stroke chained (transitively) onto a doomed node goes with it, or it becomes an orphan node
  // nothing renders and every serializer still writes.
  for (const nodeId of Object.keys(graph.nodes)) {
    const n = graph.nodes[nodeId]!;
    if (!isChainType(n.type)) continue;
    if (reachesDoomed(graph, n, doomed)) doomed.add(nodeId);
  }
  const nodes = { ...graph.nodes };
  for (const d of doomed) delete nodes[d];
  // Drop the SLOT, not the id: they differ exactly when the layer was painted on, and filtering by
  // `id` there would leave the stack pointing at a stroke whose nodes have just been deleted.
  return withStack(
    { ...graph, nodes },
    containerId,
    ids.filter((x) => x !== slot),
  );
}

function reachesDoomed(graph: OpGraph, n: GraphNode, doomed: Set<string>): boolean {
  const up = wireOf(n, SRC_PORT);
  if (!up) return false;
  if (doomed.has(up.node)) return true;
  const parent = graph.nodes[up.node];
  return parent ? reachesDoomed(graph, parent, doomed) : false;
}

/** Bind a mask source onto a layer (any node producing a raster). Passing `null` clears it. */
export function setLayerMask(graph: OpGraph, id: string, maskNodeId: string | null): OpGraph {
  const n = graph.nodes[id];
  if (!n) return graph;
  const inputs = { ...n.inputs };
  if (maskNodeId) inputs[MASK_PORT] = wire(maskNodeId, "out");
  else delete inputs[MASK_PORT];
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs } } };
}

/** Read the layer-common fields off any node in a stack slot (a layer, or a stroke standing in for one). */
export function layerCommon(n: GraphNode | undefined): LayerCommon {
  const p = (literals(n) ?? {}) as Partial<LayerCommon>;
  return {
    name: p.name ?? "Layer",
    visible: p.visible !== false,
    opacity: typeof p.opacity === "number" ? p.opacity : 1,
    blend: p.blend ?? "normal",
    ...(p.clip ? { clip: true } : {}),
    ...(p.locked ? { locked: true } : {}),
  };
}

/** Is this node one the layers panel should show as a row? */
export function isLayerNode(n: GraphNode | undefined): boolean {
  return !!n && (isLayerType(n.type) || isChainType(n.type));
}
