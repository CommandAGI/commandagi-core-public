/**
 * THE DOCUMENT — building and editing a Photo graph.
 *
 * Every function here is a pure `graph → graph`, which is what makes undo, the agent tools, the node
 * dock and the eval harness the same code path: an edit is a value, not a method call on a mutable
 * scene. Read `./types.ts` first for the shape and for why the layer stack is an ORDERED variadic set
 * rather than a fan-in or a chain.
 */

import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph/types";
import {
  orderedBindings,
  variadicCount,
  setVariadicBindings,
  variadicPortId,
  type VariadicPortSet,
} from "@commandagi/document/graph/variadic";
import { defaultAdjustment, type Adjustment, type AdjustmentType } from "./adjust";
import { defaultFilter, type Filter } from "./filters";
import {
  DocParams,
  LAYERS_PORT,
  MASK_PORT,
  PHOTO_GRAPH_KIND,
  PHOTO_NODE,
  SRC_PORT,
  isLayerType,
  type AdjustLayerParams,
  type FillLayerParams,
  type GroupLayerParams,
  type LayerCommon,
  type RasterLayerParams,
} from "./types";

import { literals } from "@commandagi/document/graph";
import { wireOf, wire } from "@commandagi/document/graph";
/** The stack's variadic declaration — shared by `photo.doc` and `photo.group`, because a group IS a stack. */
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
    id: `photo:${newNodeId("doc")}`,
    nodes: { [docId]: node(docId, PHOTO_NODE.doc, params) },
    outputs: [docId],
    meta: { domain: PHOTO_GRAPH_KIND, name: params.name },
  };
}

/** The document node — the stack root. Throws when the graph is not a photo document, because every
 *  caller here would otherwise have to invent a meaning for "no root". */
export function docNode(graph: OpGraph): GraphNode {
  const found = Object.values(graph.nodes).find((n) => n.type === PHOTO_NODE.doc);
  if (!found) throw new Error("not a photo document: no photo.doc node");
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
  if (!n || (n.type !== PHOTO_NODE.group && n.type !== PHOTO_NODE.doc)) {
    throw new Error(`node "${containerId}" is not a layer container`);
  }
  return n;
}

/**
 * The layer node ids of a stack, BOTTOM-TO-TOP.
 *
 * Bottom-to-top is the compositing order, and it is the opposite of the order a layers PANEL shows — a
 * panel puts the topmost layer at the top of the list. The direction is stated in every signature here
 * so the reversal happens once, in the UI, rather than being re-guessed at each call.
 */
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
    if (graph.nodes[id]?.type === PHOTO_NODE.group) out.push(...allLayers(graph, id));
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
function insertLayer(
  graph: OpGraph,
  layer: GraphNode,
  containerId?: string,
  index?: number,
): OpGraph {
  const ids = stackLayers(graph, containerId);
  const at = index == null ? ids.length : Math.max(0, Math.min(ids.length, index));
  const next: OpGraph = { ...graph, nodes: { ...graph.nodes, [layer.id]: layer } };
  return withStack(next, containerId, [...ids.slice(0, at), layer.id, ...ids.slice(at)]);
}

// ── Adding layers ────────────────────────────────────────────────────────────────────────────────

export function addRasterLayer(
  graph: OpGraph,
  opts: Partial<RasterLayerParams> & { name?: string },
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const doc = docParams(graph);
  const id = newNodeId("layer");
  const params: RasterLayerParams = {
    ...layerDefaults(opts.name ?? "Layer"),
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    width: opts.width ?? doc.width,
    height: opts.height ?? doc.height,
    ...opts,
  };
  return {
    graph: insertLayer(graph, node(id, PHOTO_NODE.raster, params as never), containerId, index),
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
    graph: insertLayer(graph, node(id, PHOTO_NODE.fill, params as never), containerId, index),
    id,
  };
}

export function addAdjustmentLayer(
  graph: OpGraph,
  type: AdjustmentType,
  opts?: { name?: string; adjustment?: Adjustment },
  containerId?: string,
  index?: number,
): { graph: OpGraph; id: string } {
  const id = newNodeId("adjust");
  const params: AdjustLayerParams = {
    ...layerDefaults(opts?.name ?? type),
    adjustment: opts?.adjustment ?? defaultAdjustment(type),
  };
  return {
    graph: insertLayer(graph, node(id, PHOTO_NODE.adjust, params as never), containerId, index),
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
    graph: insertLayer(graph, node(id, PHOTO_NODE.group, params), containerId, index),
    id,
  };
}

// ── Editing ──────────────────────────────────────────────────────────────────────────────────────

/** Patch a node's params. The one write path — every edit below and every agent tool funnels here. */
export function patchLayer(graph: OpGraph, id: string, patch: Record<string, unknown>): OpGraph {
  const n = graph.nodes[id];
  if (!n) return graph;
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs: { ...n?.inputs, ...patch } } } };
}

/** Replace an adjustment layer's adjustment (the inspector's write). */
export function setAdjustment(graph: OpGraph, id: string, adjustment: Adjustment): OpGraph {
  return patchLayer(graph, id, { adjustment });
}

/**
 * Move a layer within its stack. `to` is a bottom-to-top index in the SAME stack.
 *
 * Reordering is a stack rewrite, not a wire edit, which is the payoff of the ordered variadic set: the
 * layer node itself is untouched, so its pixels, its filters and its mask all survive the move.
 */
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
  if (!ids.includes(id)) {
    // Not in this stack — try the groups, so a caller need not know where a layer lives.
    for (const candidate of ids) {
      if (graph.nodes[candidate]?.type !== PHOTO_NODE.group) continue;
      const inner = removeLayer(graph, id, candidate);
      if (inner !== graph) return inner;
    }
    return graph;
  }
  const doomed = new Set<string>([
    id,
    ...(graph.nodes[id]?.type === PHOTO_NODE.group ? allLayers(graph, id) : []),
  ]);
  // A layer's filter chain and its mask source are its own — they go with it, or they become orphan
  // nodes that nothing renders and every serializer still writes.
  for (const nodeId of Object.keys(graph.nodes)) {
    const n = graph.nodes[nodeId]!;
    if (n.type !== PHOTO_NODE.filter) continue;
    if (reachesDoomed(graph, n, doomed)) doomed.add(nodeId);
  }
  const nodes = { ...graph.nodes };
  for (const d of doomed) delete nodes[d];
  return withStack(
    { ...graph, nodes },
    containerId,
    ids.filter((x) => x !== id),
  );
}

function reachesDoomed(graph: OpGraph, n: GraphNode, doomed: Set<string>): boolean {
  const up = wireOf(n, SRC_PORT);
  if (!up) return false;
  if (doomed.has(up.node)) return true;
  const parent = graph.nodes[up.node];
  return parent ? reachesDoomed(graph, parent, doomed) : false;
}

/** Bind a mask source onto a layer (any node producing a raster: a painted layer, a gradient, a
 *  luminosity mask). Passing `null` clears it. */
export function setLayerMask(graph: OpGraph, id: string, maskNodeId: string | null): OpGraph {
  const n = graph.nodes[id];
  if (!n) return graph;
  const inputs = { ...n.inputs };
  if (maskNodeId) inputs[MASK_PORT] = wire(maskNodeId, "out");
  else delete inputs[MASK_PORT];
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs } } };
}

/**
 * The stack slot a node is in, and the group that holds the slot. A filter stands in the slot of the
 * layer it filters, so a caller may name either the layer or the filter the stack now points at — as a
 * person does when they filter the same photograph twice.
 */
function slotOf(graph: OpGraph, id: string, containerId?: string): { slot: string; containerId?: string } | null {
  for (const slot of stackLayers(graph, containerId)) {
    let n: GraphNode | undefined = graph.nodes[slot];
    while (n) {
      if (n.id === id) return { slot, ...(containerId ? { containerId } : {}) };
      const down = n.type === PHOTO_NODE.filter ? wireOf(n, SRC_PORT) : null;
      n = down ? graph.nodes[down.node] : undefined;
    }
    const holder = graph.nodes[slot];
    if (holder?.type === PHOTO_NODE.group) {
      const inner = slotOf(graph, id, holder.id);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * Append a filter to a layer's own chain.
 *
 * The filter is a NODE between the layer and the stack, not a list on the layer's params — so a filter
 * can be reordered, disabled and inspected exactly like everything else, and the stack does not need to
 * know that filters exist.
 *
 * `layerId` is the layer, or anything already filtering it: the new filter chains onto the top of that
 * layer's chain, so a second filter over the same photograph lands on the first one instead of beside
 * the stack. A layer that is not in the stack is refused by name rather than given a filter no stack
 * shows.
 */
export function addFilter(
  graph: OpGraph,
  layerId: string,
  filter: Filter | Filter["type"],
  containerId?: string,
): { graph: OpGraph; id: string } {
  const at = slotOf(graph, layerId, containerId);
  if (!at) throw new Error(`no layer ${layerId} in the photo`);
  const id = newNodeId("filter");
  const f = typeof filter === "string" ? defaultFilter(filter) : filter;
  const filterNode: GraphNode = {
    id,
    type: PHOTO_NODE.filter,
    inputs: { filter: f, [SRC_PORT]: wire(at.slot, "out") },
  };
  // The stack now points at the filter, which points at what was in the slot. Everything the slot's top
  // carried (its blend, opacity and visibility) belongs to the STACK slot, so it moves onto the filter.
  const top = graph.nodes[at.slot]!;
  const carried: LayerCommon = {
    name: (literals(top) as Partial<LayerCommon>).name ?? "Layer",
    visible: (literals(top) as Partial<LayerCommon>).visible ?? true,
    opacity: (literals(top) as Partial<LayerCommon>).opacity ?? 1,
    blend: (literals(top) as Partial<LayerCommon>).blend ?? "normal",
  };
  const next: OpGraph = {
    ...graph,
    nodes: { ...graph.nodes, [id]: { ...filterNode, inputs: { ...filterNode.inputs, ...carried } } },
  };
  const ids = stackLayers(graph, at.containerId);
  return {
    graph: withStack(
      next,
      at.containerId,
      ids.map((x) => (x === at.slot ? id : x)),
    ),
    id,
  };
}

/** Read the layer-common fields off any node in a stack slot (a layer, or a filter standing in for one). */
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
  return !!n && (isLayerType(n.type) || n.type === PHOTO_NODE.filter);
}

// ── Crop ─────────────────────────────────────────────────────────────────────────────────────────

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Crop the canvas to `rect` (in the canvas's own pixels; it may reach outside it). The pixels stay in their files: a
 * raster moves by the rect's origin and a gradient's ends are measured again, so a later crop can widen it back.
 */
export function cropDocument(graph: OpGraph, rect: CropRect): OpGraph {
  const doc = docParams(graph);
  const width = Math.max(1, Math.round(rect.width)), height = Math.max(1, Math.round(rect.height));
  const dx = Math.round(rect.x), dy = Math.round(rect.y);
  const nodes = { ...graph.nodes };
  for (const n of Object.values(graph.nodes)) {
    const p = literals(n) as Record<string, unknown>;
    if (n.type === PHOTO_NODE.raster) {
      nodes[n.id] = { ...n, inputs: { ...n.inputs, x: Number(p.x ?? 0) - dx, y: Number(p.y ?? 0) - dy } };
    } else if (n.type === PHOTO_NODE.gradient) {
      const at = (v: unknown): [number, number] => {
        const [u, w] = (Array.isArray(v) ? v : [0, 0]) as [number, number];
        return [(u * doc.width - dx) / width, (w * doc.height - dy) / height];
      };
      nodes[n.id] = { ...n, inputs: { ...n.inputs, from: at(p.from), to: at(p.to) } };
    }
  }
  const root = docNode(graph);
  nodes[root.id] = { ...root, inputs: { ...root.inputs, width, height } };
  return { ...graph, nodes };
}

/** The canvas rect every raster covers together, with the canvas itself (the whole photograph, before any crop). */
export function rasterBounds(graph: OpGraph): CropRect {
  const doc = docParams(graph);
  const r = rastersBox(graph);
  if (!r) return { x: 0, y: 0, width: doc.width, height: doc.height };
  const x0 = Math.min(0, r.x), y0 = Math.min(0, r.y);
  return { x: x0, y: y0, width: Math.max(doc.width, r.x + r.width) - x0, height: Math.max(doc.height, r.y + r.height) - y0 };
}

/** The rect the rasters cover (a raster turned by a quarter covers its turned box; a straighten keeps its own). */
export function rastersBox(graph: OpGraph): CropRect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of Object.values(graph.nodes)) {
    if (n.type !== PHOTO_NODE.raster) continue;
    const p = literals(n) as Partial<RasterLayerParams> & { angle?: number };
    let x = p.x ?? 0, y = p.y ?? 0, w = p.width ?? 0, h = p.height ?? 0;
    if (Math.abs(Math.round((p.angle ?? 0) / 90)) % 2 === 1) {
      x -= Math.round((h - w) / 2);
      y -= Math.round((w - h) / 2);
      [w, h] = [h, w];
    }
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
  }
  return x1 > x0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/**
 * The largest rect of `rect`'s aspect, centred in it, that a picture turned by `angle` degrees still covers: a
 * straightened photo keeps no empty corners.
 */
export function straightenedCrop(rect: CropRect, angle: number): CropRect {
  const a = Math.abs((angle * Math.PI) / 180), cos = Math.cos(a), sin = Math.sin(a);
  const k = Math.min(rect.width / (rect.width * cos + rect.height * sin), rect.height / (rect.width * sin + rect.height * cos));
  // A pixel in from the exact fit: the turned picture's edge is antialiased, and a corner on it is half empty.
  const width = Math.max(1, rect.width * k - (angle ? 2 : 0)), height = Math.max(1, rect.height * k - (angle ? 2 : 0));
  return { x: rect.x + (rect.width - width) / 2, y: rect.y + (rect.height - height) / 2, width, height };
}

/** A layer masked by a new linear gradient, white at the top to black at the bottom (a graduated filter). */
export function addGradientMask(graph: OpGraph, id: string): OpGraph {
  const maskId = newNodeId("mask");
  const params = {
    ...layerDefaults("Mask"),
    shape: "linear",
    from: [0.5, 0],
    to: [0.5, 1],
    stops: [
      { at: 0, color: [1, 1, 1, 1] },
      { at: 1, color: [0, 0, 0, 1] },
    ],
  };
  return setLayerMask({ ...graph, nodes: { ...graph.nodes, [maskId]: node(maskId, PHOTO_NODE.gradient, params) } }, id, maskId);
}

/** A layer's mask taken off, and the mask's own node with it. */
export function removeMask(graph: OpGraph, id: string): OpGraph {
  const w = wireOf(graph.nodes[id], MASK_PORT);
  const next = setLayerMask(graph, id, null);
  if (!w) return next;
  const nodes = { ...next.nodes };
  delete nodes[w.node];
  return { ...next, nodes };
}
