// Draw — the DOCUMENT BRIDGE over the universal 2D op-graph. Pure, web-safe helpers that project the
// five-mode Draw UX onto an `OpGraph` (`@commandagi/app-draw/graph`), the source of truth:
//
//   • a PAGE   = a terminal `composite` node (via listPages/addPage/removePage/movePage).
//   • a LAYER  = a `group` node feeding a page's composite `layers` fan-in ({name,opacity,blend,visible,
//                locked}); reordering layers = reordering that fan-in. A layer's "kind" is derived from
//                its children (raster if it holds an image/raster-layer/fill, else vector).
//   • CONTENT  = shape/text/brush/image/connector nodes wired into a layer group's `children` fan-in;
//                a sticky note is a nested `group`(rect+text). Selection/move/scale target a content node.
//
// Geometry (move/scale) edits a node's own params directly (op-graph shapes carry ABSOLUTE geometry, not a
// transform), driven by a scale+translate affine; hit-testing + selection frames use the evaluated
// per-node AABBs (`nodeBounds`). Everything returns a NEW graph (immutable, so undo/redo stays trivial).

import {
  addNode,
  connect,
  disconnect,
  newNodeId,
  removeNode as removeGraphNode,
  setLiterals,
} from "@commandagi/document/graph/mutate";
import { type GraphNode, type OpGraph, type PortBinding } from "@commandagi/document/graph/types";
import {
  addDrawNode,
  addPage,
  appendGroup,
  compositeId,
  drawMeta,
  layerNodeIds,
  listPages,
  nodeValue,
  vectorBounds,
  type Bounds,
  type Draw2DValue,
  type DrawEvalResult,
  type DrawPage,
} from "@commandagi/app-draw/graph";
import type { SubPath, Vec2 } from "@commandagi/app-draw/types";
import type { CompoundOp } from "@commandagi/app-draw/graph";
import { hitsShape } from "./pathops.js";

import {
  appendChannel,
  connectedBindings,
  isWire,
  literals,
  mapWires,
  setVariadicBindings,
  upstreamIds,
  wireOf,
  wiresOf,
} from "@commandagi/document/graph";
// ── small param readers ─────────────────────────────────────────────────────────────────────────────
const num = (p: Record<string, unknown>, k: string, d: number): number =>
  typeof p[k] === "number" ? (p[k] as number) : d;
const str = (p: Record<string, unknown>, k: string, d: string): string =>
  typeof p[k] === "string" ? (p[k] as string) : d;

export type LayerKind = "vector" | "raster";

/** Node types that make a layer a "raster" layer (for the panel badge + photo mode). */
const RASTER_SOURCE = new Set(["image", "raster-layer", "bucket-fill"]);

// ── pages ───────────────────────────────────────────────────────────────────────────────────────────
// `pageSizeOf` / `pageBackgroundOf` moved DOWN into `graph/document.ts` — the scene compiler needs them
// and must stay portable. Re-exported under their historic names so every UI call site still reads well.
export { pageSizeOf as pageSize, pageBackgroundOf as pageBackground } from "../graph/document.js";

/** Duplicate a whole page: a fresh composite + deep-cloned layer subtrees, inserted right after the source. */
export function duplicatePage(
  graph: OpGraph,
  pageId: string,
): { graph: OpGraph; pageId: string; compositeId: string } {
  const pages = listPages(graph);
  const idx = pages.findIndex((p) => p.id === pageId);
  const src = pages[idx];
  if (!src) return { graph, pageId, compositeId: compositeId(graph) };
  const added = addPage(graph, {
    name: `${src.name} copy`,
    width: src.width,
    height: src.height,
    background: src.background,
    index: idx + 1,
  });
  let g = added.graph;
  // Clone each layer group (bottom→top) into the new composite.
  for (const groupId of layerNodeIds(g, src.compositeId)) {
    const ids = subtreeIds(g, groupId);
    const idMap = new Map<string, string>();
    for (const id of ids) idMap.set(id, newNodeId(g.nodes[id]!.type));
    for (const id of ids) {
      const s = mapWires(g.nodes[id]!, (b) => ({ node: idMap.get(b.node) ?? b.node, port: b.port }));
      g = addNode(g, {
        ...s,
        id: idMap.get(id)!,
        inputs: { ...s.inputs },
        ...(s.meta ? { meta: { ...s.meta } } : {}),
      });
    }
    g = appendChannel(g, idMap.get(groupId)!, "out", added.compositeId, "layers");
  }
  return { graph: g, pageId: added.pageId, compositeId: added.compositeId };
}

/** Ensure every page has at least one layer group (blank op-graphs start with none). Non-historical. */
export function normalizeLayers(graph: OpGraph): OpGraph {
  let g = graph;
  for (const page of listPages(g)) {
    if (layerNodeIds(g, page.compositeId).length === 0)
      g = addLayer(g, page.compositeId, "Layer 1").graph;
  }
  return g;
}

/** Resize a page (its meta width/height + the document defaults when it's the first page). */
export function resizePage(graph: OpGraph, compId: string, w: number, h: number): OpGraph {
  const pages = listPages(graph).map((p) =>
    p.compositeId === compId ? { ...p, width: Math.round(w), height: Math.round(h) } : p,
  );
  const first = pages[0]?.compositeId === compId;
  const meta = {
    ...(graph.meta ?? {}),
    pages,
    ...(first ? { width: Math.round(w), height: Math.round(h) } : {}),
  };
  return { ...graph, meta };
}

/** Every top-level content node id on a page (across its layers) — the units selection/crop operate on. */
export function pageContentNodeIds(graph: OpGraph, compId: string): string[] {
  const out: string[] = [];
  for (const groupId of layerNodeIds(graph, compId)) out.push(...layerChildIds(graph, groupId));
  return out;
}

// ── layers (group nodes feeding a composite) ─────────────────────────────────────────────────────────
/** The layer group nodes of a page, TOP-FIRST (the composite fan-in is bottom→top; the panel shows top-first). */
export function listLayers(graph: OpGraph, compId?: string): GraphNode[] {
  const ids = layerNodeIds(graph, compId ?? compositeId(graph));
  return ids
    .map((id) => graph.nodes[id])
    .filter((n): n is GraphNode => !!n)
    .reverse();
}

export function layerChildIds(graph: OpGraph, groupId: string): string[] {
  const g = graph.nodes[groupId];
  if (!g) return [];
  return connectedBindings(g, "children").map((b) => b.node);
}

/** Add a fresh empty layer (a group) on top of a page. */
export function addLayer(
  graph: OpGraph,
  compId: string,
  name?: string,
): { graph: OpGraph; id: string } {
  const n = listLayers(graph, compId).length + 1;
  return appendGroup(graph, [], { name: name ?? `Layer ${n}`, targetCompositeId: compId });
}

/** Remove a layer group and every content subtree it owns. */
export function removeLayer(graph: OpGraph, groupId: string): OpGraph {
  let g = graph;
  for (const cid of layerChildIds(g, groupId)) g = removeSubtree(g, cid);
  return removeGraphNode(g, groupId);
}

/** Reorder a layer within its composite's fan-in. `dir` is in TOP-FIRST panel space (-1 = up/toward top). */
export function moveLayer(graph: OpGraph, compId: string, groupId: string, dir: -1 | 1): OpGraph {
  const comp = graph.nodes[compId];
  if (!comp) return graph;
  const arr = connectedBindings(comp, "layers");
  const i = arr.findIndex((b) => b.node === groupId);
  if (i < 0) return graph;
  // Panel is top-first (reversed): "up" (dir -1) means later in the fan-in (higher index).
  const j = i - dir;
  if (j < 0 || j >= arr.length) return graph;
  const next = [...arr];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return setVariadicBindings(graph, compId, "layers", next);
}

/** Patch a layer group's params ({name, opacity 0..1, blend, visible, locked}). */
export function patchLayer(
  graph: OpGraph,
  groupId: string,
  patch: Record<string, unknown>,
): OpGraph {
  return setLiterals(graph, groupId, patch);
}

// ── content nodes (wired into a layer group's children) ──────────────────────────────────────────────
/** Append a content node into a layer group's `children` fan-in (on top). */
export function addShape(
  graph: OpGraph,
  groupId: string,
  type: string,
  params: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
): { graph: OpGraph; id: string } {
  const added = addDrawNode(graph, type, params, meta);
  return {
    graph: appendChannel(added.graph, added.id, "out", groupId, "children"),
    id: added.id,
  };
}

/** Append a connector (bound from/to node outputs) into a layer group. */
export function addConnector(
  graph: OpGraph,
  groupId: string,
  fromNodeId: string | null | undefined,
  toNodeId: string | null | undefined,
  opts?: {
    from?: Record<string, unknown>;
    to?: Record<string, unknown>;
    routing?: string;
    startCap?: string;
    endCap?: string;
    label?: string;
    stroke?: unknown;
    meta?: Record<string, unknown>;
  },
): { graph: OpGraph; id: string } {
  const params: Record<string, unknown> = {
    fromEnd: { anchor: "auto", dx: 0, dy: 0, ...(opts?.from ?? {}) },
    toEnd: { anchor: "auto", dx: 0, dy: 0, ...(opts?.to ?? {}) },
    routing: opts?.routing ?? "orthogonal",
    startCap: opts?.startCap ?? "none",
    endCap: opts?.endCap ?? "arrow",
    ...(opts?.label ? { label: opts.label } : {}),
    ...(opts?.stroke ? { stroke: opts.stroke } : {}),
  };
  const added = addDrawNode(graph, "connector", params, opts?.meta);
  let g = added.graph;
  if (fromNodeId && g.nodes[fromNodeId]) g = connect(g, fromNodeId, "out", added.id, "from");
  if (toNodeId && g.nodes[toNodeId]) g = connect(g, toNodeId, "out", added.id, "to");
  g = appendChannel(g, added.id, "out", groupId, "children");
  return { graph: g, id: added.id };
}

/** Append a sticky note (a nested group of a rect + text) into a layer group. */
export function addStickyGroup(
  graph: OpGraph,
  groupId: string,
  rectP: Record<string, unknown>,
  textP: Record<string, unknown>,
): { graph: OpGraph; id: string } {
  const r = addDrawNode(graph, "rect", rectP, { x: 60, y: 60 });
  const t = addDrawNode(r.graph, "text", textP, { x: 60, y: 120 });
  const grp = addDrawNode(
    t.graph,
    "group",
    { name: "Sticky", opacity: 1, blend: "source-over", visible: true, locked: false },
    { x: 60, y: 60 },
  );
  let g = grp.graph;
  g = appendChannel(g, r.id, "out", grp.id, "children");
  g = appendChannel(g, t.id, "out", grp.id, "children");
  g = appendChannel(g, grp.id, "out", groupId, "children");
  return { graph: g, id: grp.id };
}

/** Rebind a connector endpoint (`from`/`to`) to a node's output (append meaningless — single binding), or,
 *  when `nodeId` is null, clear the binding and set the free point via dx/dy params. */
export function setConnectorEndpoint(
  graph: OpGraph,
  connId: string,
  end: "from" | "to",
  nodeId: string | null,
  point?: Vec2,
): OpGraph {
  const conn = graph.nodes[connId];
  if (!conn) return graph;
  if (nodeId && graph.nodes[nodeId]) {
    // bind to the node (anchor auto), clear any free offset
    const g = connect(graph, nodeId, "out", connId, end);
    return setLiterals(g, connId, { [`${end}End`]: { anchor: "auto", dx: 0, dy: 0 } });
  }
  // free point: clear the input binding + store the raw point in dx/dy
  let g = disconnect(graph, connId, end);
  if (point) g = setLiterals(g, connId, { [`${end}End`]: { anchor: "auto", dx: point.x, dy: point.y } });
  return g;
}

// ── subtree utilities (a content node + its descendants for group/sticky) ────────────────────────────
/** A node id + every descendant id reachable through its input fan-in (children/from/to). */
export function subtreeIds(graph: OpGraph, rootId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id) || !graph.nodes[id]) return;
    seen.add(id);
    out.push(id);
    for (const up of upstreamIds(graph.nodes[id])) walk(up);
  };
  walk(rootId);
  return out;
}

/** Remove a content node and all of its private descendants. */
export function removeSubtree(graph: OpGraph, rootId: string): OpGraph {
  let g = graph;
  for (const id of subtreeIds(graph, rootId)) g = removeGraphNode(g, id);
  return g;
}

/** Deep-copy a content subtree with fresh ids, wire the copy into `parentId`, offset by (dx,dy). */
export function duplicateSubtree(
  graph: OpGraph,
  rootId: string,
  parentId: string,
  dx: number,
  dy: number,
): { graph: OpGraph; id: string } {
  const ids = subtreeIds(graph, rootId);
  const idMap = new Map<string, string>();
  for (const id of ids) idMap.set(id, newNodeId(graph.nodes[id]!.type));
  let g = graph;
  for (const id of ids) {
    const src = mapWires(graph.nodes[id]!, (b) => ({ node: idMap.get(b.node) ?? b.node, port: b.port }));
    const copy: GraphNode = {
      ...src,
      id: idMap.get(id)!,
      inputs: { ...src.inputs },
      ...(src.meta ? { meta: { ...src.meta } } : {}),
    };
    g = addNode(g, copy);
  }
  const newRoot = idMap.get(rootId)!;
  g = transformSubtree(g, newRoot, translateAff(dx, dy), snapshotParams(g, newRoot));
  g = appendChannel(g, newRoot, "out", parentId, "children");
  return { graph: g, id: newRoot };
}

/** The id of the group/composite node that holds `id` in a fan-in (its immediate parent), or null. */
export function parentOf(graph: OpGraph, id: string): string | null {
  for (const [nid, node] of Object.entries(graph.nodes)) {
    if (upstreamIds(node).includes(id)) return nid;
  }
  return null;
}

/** Reorder a content node within its parent group's `children` fan-in. */
export function reorderChild(
  graph: OpGraph,
  parentId: string,
  id: string,
  mode: "front" | "back" | "up" | "down",
): OpGraph {
  const parent = graph.nodes[parentId];
  if (!parent) return graph;
  const arr = connectedBindings(parent, "children");
  const i = arr.findIndex((b) => b.node === id);
  if (i < 0) return graph;
  const next = [...arr];
  const [b] = next.splice(i, 1);
  // Fan-in is bottom→top: "front"/top = end of the array.
  if (mode === "front") next.push(b!);
  else if (mode === "back") next.unshift(b!);
  else if (mode === "up") next.splice(Math.min(next.length, i + 1), 0, b!);
  else next.splice(Math.max(0, i - 1), 0, b!);
  return setVariadicBindings(graph, parentId, "children", next);
}

/**
 * Put content nodes that share a parent into a new `group` (named `name`), in their stacking order, at the place of
 * the topmost of them. Null, changing nothing, when they do not share a parent.
 */
export function groupNodes(
  graph: OpGraph,
  ids: string[],
  name = "Group",
): { graph: OpGraph; id: string } | null {
  return wrapNodes(graph, ids, "group", { name, opacity: 1, blend: "source-over", visible: true, locked: false });
}

/** Content nodes that share a parent, moved in their stacking order into a new node of `type` at the topmost's place. */
function wrapNodes(graph: OpGraph, ids: string[], type: string, params: Record<string, unknown>): { graph: OpGraph; id: string } | null {
  if (!ids.length) return null;
  const parentId = parentOf(graph, ids[0]!);
  if (!parentId || graph.nodes[parentId]?.type !== "group") return null;
  if (ids.some((id) => parentOf(graph, id) !== parentId)) return null;
  const children = connectedBindings(graph.nodes[parentId], "children");
  const chosen = children.filter((b) => ids.includes(b.node));
  if (chosen.length !== ids.length) return null;
  const added = addDrawNode(graph, type, params, { x: 60, y: 60 });
  let g = added.graph;
  for (const b of chosen) g = appendChannel(g, b.node, "out", added.id, "children");
  const top = Math.max(...chosen.map((b) => children.indexOf(b)));
  const next: PortBinding[] = [];
  children.forEach((b, i) => {
    if (i === top) next.push({ node: added.id, port: "out" });
    else if (!ids.includes(b.node)) next.push(b);
  });
  return { graph: setVariadicBindings(g, parentId, "children", next), id: added.id };
}

/**
 * Move a node to `index` among its siblings, counted from the top (the Layers panel's order). `port` is the parent's
 * fan-in: a layer's `children`, or the page composite's `layers`.
 */
export function moveChildTo(graph: OpGraph, parentId: string, port: "children" | "layers", id: string, index: number): OpGraph {
  const parent = graph.nodes[parentId];
  if (!parent) return graph;
  const arr = connectedBindings(parent, port);
  const b = arr.find((x) => x.node === id);
  if (!b) return graph;
  const rest = arr.filter((x) => x.node !== id);
  const at = Math.max(0, Math.min(rest.length, rest.length - index));
  rest.splice(at, 0, b);
  return setVariadicBindings(graph, parentId, port, rest);
}

/** Take a group apart: its children go into its parent where it was, in their order, and the group goes. */
export function ungroupNode(graph: OpGraph, groupId: string): { graph: OpGraph; ids: string[] } | null {
  const group = graph.nodes[groupId];
  const parentId = parentOf(graph, groupId);
  if (!group || group.type !== "group" || !parentId) return null;
  const kids = connectedBindings(group, "children");
  const siblings = connectedBindings(graph.nodes[parentId], "children");
  const next: PortBinding[] = [];
  for (const b of siblings) {
    if (b.node === groupId) next.push(...kids);
    else next.push(b);
  }
  let g = setVariadicBindings(graph, groupId, "children", []);
  g = setVariadicBindings(g, parentId, "children", next);
  g = removeGraphNode(g, groupId);
  return { graph: g, ids: kids.map((b) => b.node) };
}

/** A new node of `type` in `oldId`'s place (same parent, same depth, same label); the old one and its subtree go. */
export function replaceNode(graph: OpGraph, oldId: string, type: string, params: Record<string, unknown>): { graph: OpGraph; id: string } | null {
  const parentId = parentOf(graph, oldId);
  const old = graph.nodes[oldId];
  if (!parentId || !old) return null;
  const added = addDrawNode(graph, type, params, old.meta?.x !== undefined ? { x: old.meta.x, y: old.meta.y } : { x: 60, y: 60 });
  let g = added.graph;
  if (old.label !== undefined) g = { ...g, nodes: { ...g.nodes, [added.id]: { ...g.nodes[added.id]!, label: old.label } } };
  const port = graph.nodes[parentId]?.type === "composite" ? "layers" : "children";
  const next = connectedBindings(g.nodes[parentId], port).map((b) => (b.node === oldId ? { node: added.id, port: "out" } : b));
  g = setVariadicBindings(g, parentId, port, next);
  for (const id of subtreeIds(graph, oldId)) g = removeGraphNode(g, id);
  return { graph: g, id: added.id };
}

/** A clip group's parts, back to front: its content's objects, then its clipping path. */
export function clipParts(g: OpGraph, id: string): string[] {
  const n = g.nodes[id];
  if (!n || n.type !== "clip") return [];
  const wired = (port: string) => (isWire(n.inputs[port]) ? (n.inputs[port] as { wire: { node: string } }).wire.node : null);
  const content = wired("content"), mask = wired("mask");
  const kids = content && g.nodes[content]?.type === "group" ? connectedBindings(g.nodes[content], "children").map((b) => b.node) : content ? [content] : [];
  return [...kids, ...(mask ? [mask] : [])];
}

// ── clipping masks (Illustrator's Make / Release Clipping Mask) ─────────────────────────────────────────
/**
 * The top one of `ids` (siblings in one group) clips the others: they go into a `group` that is the `clip` node's
 * content, the top one is its mask, and the clip takes the top one's place. The mask loses its paint, as in
 * Illustrator (its outline is what clips). Null when the objects do not share a parent.
 */
export function makeClipGroup(graph: OpGraph, ids: string[], contentName: string): { graph: OpGraph; id: string } | null {
  if (ids.length < 2) return null;
  const parentId = parentOf(graph, ids[0]!);
  if (!parentId || graph.nodes[parentId]?.type !== "group" || ids.some((id) => parentOf(graph, id) !== parentId)) return null;
  const order = connectedBindings(graph.nodes[parentId], "children").map((b) => b.node);
  const sorted = [...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const maskId = sorted.at(-1)!;
  const grouped = sorted.length > 2 || graph.nodes[sorted[0]!]?.type !== "group" ? groupNodes(graph, sorted.slice(0, -1), contentName) : { graph, id: sorted[0]! };
  if (!grouped) return null;
  let g = grouped.graph;
  const added = addDrawNode(g, "clip", {}, { x: 60, y: 60 });
  g = added.graph;
  const children = connectedBindings(g.nodes[parentId], "children").filter((b) => b.node !== grouped.id).map((b) => (b.node === maskId ? { node: added.id, port: "out" } : b));
  g = setVariadicBindings(g, parentId, "children", children);
  g = connect(g, grouped.id, "out", added.id, "content");
  g = connect(g, maskId, "out", added.id, "mask");
  g = setLiterals(g, maskId, { fill: "none", strokeColor: undefined, strokeWidth: undefined });
  return { graph: g, id: added.id };
}

/** A clip group taken apart: its content's objects, then its clipping path, in its place. */
export function releaseClipGroup(graph: OpGraph, clipId: string): { graph: OpGraph; ids: string[] } | null {
  const clip = graph.nodes[clipId];
  const parentId = parentOf(graph, clipId);
  if (!clip || clip.type !== "clip" || !parentId) return null;
  const wired = (port: string) => (isWire(clip.inputs[port]) ? (clip.inputs[port] as { wire: { node: string } }).wire.node : null);
  const content = wired("content"), mask = wired("mask");
  const contentNode = content ? graph.nodes[content] : undefined;
  const kids = contentNode?.type === "group" ? connectedBindings(contentNode, "children").map((b) => b.node) : content ? [content] : [];
  const ids = [...kids, ...(mask ? [mask] : [])];
  let g = disconnect(disconnect(graph, clipId, "content"), clipId, "mask");
  if (contentNode?.type === "group") g = removeGraphNode(setVariadicBindings(g, contentNode.id, "children", []), contentNode.id);
  const next: PortBinding[] = [];
  for (const b of connectedBindings(g.nodes[parentId], "children")) {
    if (b.node === clipId) next.push(...ids.map((node) => ({ node, port: "out" })));
    else next.push(b);
  }
  g = setVariadicBindings(g, parentId, "children", next);
  g = removeGraphNode(g, clipId);
  return { graph: g, ids };
}

// ── compound shapes (Illustrator's live Pathfinder) ─────────────────────────────────────────────────
/**
 * Shapes that share a parent made one live compound (`<compound op>`): they stay in the file, each one selectable and
 * editable, and the compound draws their Pathfinder result. Null when they do not share a parent.
 */
export function makeCompound(graph: OpGraph, ids: string[], op: CompoundOp): { graph: OpGraph; id: string } | null {
  return ids.length < 2 ? null : wrapNodes(graph, ids, "compound", { op });
}

/** A compound's shapes, back to front. */
export function compoundParts(graph: OpGraph, id: string): string[] {
  const n = graph.nodes[id];
  return n?.type === "compound" ? connectedBindings(n, "children").map((b) => b.node) : [];
}

/**
 * Expand: a compound made one path, the result it draws now in the paint it draws it with; its shapes go. Null when
 * `id` is not a compound or it draws nothing.
 */
export function expandCompound(
  graph: OpGraph,
  res: DrawEvalResult,
  id: string,
  round: (sp: SubPath) => SubPath = (sp) => sp,
): { graph: OpGraph; id: string } | null {
  if (graph.nodes[id]?.type !== "compound") return null;
  const v = nodeValue(res, id);
  const shape = v?.kind === "vector" ? v.shapes[0] : undefined;
  if (!shape?.subpaths.length) return null;
  const fill = shape.fill?.kind === "solid" ? shape.fill.color : "none";
  const stroke = shape.stroke?.paint.kind === "solid" ? { strokeColor: shape.stroke.paint.color, strokeWidth: shape.stroke.width } : { strokeWidth: 0 };
  const opacity = typeof shape.opacity === "number" && shape.opacity < 1 ? { opacity: shape.opacity } : {};
  return replaceNode(graph, id, "path", { fill, ...stroke, ...opacity, subpaths: shape.subpaths.map(round) });
}

// ── geometry: an axis-aligned scale+translate affine over a node's absolute params ───────────────────
export interface Affine {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}
export const translateAff = (dx: number, dy: number): Affine => ({ sx: 1, sy: 1, tx: dx, ty: dy });
/** Scale about an anchor point by (sx,sy): p' = anchor + (p-anchor)*s. */
export const scaleAff = (ax: number, ay: number, sx: number, sy: number): Affine => ({
  sx,
  sy,
  tx: ax * (1 - sx),
  ty: ay * (1 - sy),
});

const ap = (a: Affine, p: Vec2): Vec2 => ({ x: a.sx * p.x + a.tx, y: a.sy * p.y + a.ty });

/** Apply an affine to ONE node's params (type-specific), returning the new params. */
function affineParams(
  type: string,
  base: Record<string, unknown>,
  a: Affine,
): Record<string, unknown> {
  const p = { ...base };
  switch (type) {
    case "rect": {
      const tl = ap(a, { x: num(p, "x", 0), y: num(p, "y", 0) });
      const w = num(p, "w", 0) * a.sx;
      const h = num(p, "h", 0) * a.sy;
      p.x = Math.min(tl.x, tl.x + w);
      p.y = Math.min(tl.y, tl.y + h);
      p.w = Math.abs(w);
      p.h = Math.abs(h);
      if (typeof p.rx === "number") p.rx = (p.rx as number) * Math.abs(a.sx);
      return p;
    }
    case "ellipse": {
      const c = ap(a, { x: num(p, "cx", 0), y: num(p, "cy", 0) });
      p.cx = c.x;
      p.cy = c.y;
      p.rx = Math.abs(num(p, "rx", 0) * a.sx);
      p.ry = Math.abs(num(p, "ry", 0) * a.sy);
      return p;
    }
    case "image": {
      const tl = ap(a, { x: num(p, "x", 0), y: num(p, "y", 0) });
      p.x = tl.x;
      p.y = tl.y;
      p.w = Math.abs(num(p, "w", 0) * a.sx);
      p.h = Math.abs(num(p, "h", 0) * a.sy);
      return p;
    }
    // A link is placed, never scaled: its size is the linked artboard's.
    case "draw.instance": {
      p.x = Math.round((num(p, "x", 0) + a.tx) * 100) / 100;
      p.y = Math.round((num(p, "y", 0) + a.ty) * 100) / 100;
      return p;
    }
    case "text": {
      const o = ap(a, { x: num(p, "x", 0), y: num(p, "y", 0) });
      p.x = o.x;
      p.y = o.y;
      p.size = Math.max(4, num(p, "size", 48) * Math.abs(a.sy));
      if (typeof p.w === "number") p.w = (p.w as number) * Math.abs(a.sx);
      return p;
    }
    case "path": {
      const subs = (Array.isArray(p.subpaths) ? (p.subpaths as SubPath[]) : []).map((sp) =>
        affineSubpath(sp, a),
      );
      p.subpaths = subs;
      return p;
    }
    case "polygon": {
      if (Array.isArray(p.points)) {
        p.points = (p.points as Vec2[]).map((q) => ap(a, q));
      } else {
        const c = ap(a, { x: num(p, "cx", 100), y: num(p, "cy", 100) });
        p.cx = c.x;
        p.cy = c.y;
        p.radius = Math.abs(num(p, "radius", 100) * a.sx);
      }
      return p;
    }
    case "brush-stroke": {
      if (Array.isArray(p.points)) p.points = (p.points as Vec2[]).map((q) => ap(a, q));
      p.width = num(p, "width", 8) * Math.abs(a.sx);
      return p;
    }
    case "sketch": {
      // A constrained sketch scales UNIFORMLY: a non-uniform stretch would break every angle, every
      // tangency and every equality it holds. The origin moves with the affine; the drawing scale takes
      // the mean factor. The sketch's own coordinates never change — they are the solver's.
      const o = ap(a, { x: num(p, "x", 0), y: num(p, "y", 0) });
      p.x = o.x;
      p.y = o.y;
      const k = (Math.abs(a.sx) + Math.abs(a.sy)) / 2;
      if (Math.abs(k - 1) > 1e-12) p.drawingScale = num(p, "drawingScale", 1) * k;
      return p;
    }
    case "connector": {
      // Only free (unbound) endpoints move; scaling connectors is a no-op beyond a translate.
      p.fromEnd = shiftEnd(p.fromEnd, a);
      p.toEnd = shiftEnd(p.toEnd, a);
      return p;
    }
    default:
      return p;
  }
}

function shiftEnd(v: unknown, a: Affine): unknown {
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  return { ...o, dx: a.sx * num(o, "dx", 0) + a.tx, dy: a.sy * num(o, "dy", 0) + a.ty };
}

function affineSubpath(sp: SubPath, a: Affine): SubPath {
  return {
    start: ap(a, sp.start),
    segs: sp.segs.map((s) => ({
      to: ap(a, s.to),
      ...(s.c1 ? { c1: ap(a, s.c1) } : {}),
      ...(s.c2 ? { c2: ap(a, s.c2) } : {}),
    })),
    closed: sp.closed,
  };
}

/** Snapshot a subtree's params (deep-ish clone) — the base an in-flight drag transforms from each tick. */
export function snapshotParams(
  graph: OpGraph,
  rootId: string,
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const id of subtreeIds(graph, rootId)) {
    const n = graph.nodes[id];
    if (n) map.set(id, JSON.parse(JSON.stringify(literals(n))));
  }
  return map;
}

/** Apply an affine to a whole content subtree (a node + its group/sticky descendants), from a base snapshot. */
export function transformSubtree(
  graph: OpGraph,
  rootId: string,
  a: Affine,
  base: Map<string, Record<string, unknown>>,
): OpGraph {
  let g = graph;
  for (const [id, baseParams] of base) {
    const node = g.nodes[id];
    if (!node) continue;
    if (node.type === "group" || node.type === "composite") continue; // structural; children carry the geometry
    g = setLiterals(g, id, affineParams(node.type, baseParams, a));
  }
  return g;
}

// ── bounds + hit-testing (from the evaluated per-node AABBs) ─────────────────────────────────────────
/** A content node's document-space AABB: the evaluated vector bounds, or params for placed rasters. */
export function nodeBoundsOf(res: DrawEvalResult, graph: OpGraph, id: string): Bounds | null {
  const b = res.nodeBounds[id];
  if (b) return b;
  const node = graph.nodes[id];
  if (!node) return null;
  if (node.type === "image") return imageBounds(node);
  // group / raster-layer / anything else: union of descendant leaf bounds
  return subtreeBounds(res, graph, id);
}

/** Union of every descendant content node's AABB (for group / sticky selection frames). */
export function subtreeBounds(res: DrawEvalResult, graph: OpGraph, rootId: string): Bounds | null {
  let out: Bounds | null = null;
  for (const id of subtreeIds(graph, rootId)) {
    if (id === rootId && graph.nodes[id]?.type === "group") continue;
    const b =
      res.nodeBounds[id] ??
      (graph.nodes[id]?.type === "image" ? imageBounds(graph.nodes[id]!) : null);
    if (!b) continue;
    out = out ? unionBounds(out, b) : { ...b };
  }
  return out;
}

function imageBounds(n: GraphNode): Bounds {
  const p = literals(n);
  const x = num(p, "x", 0);
  const y = num(p, "y", 0);
  const w = num(p, "w", 0);
  const h = num(p, "h", 0);
  const rot = num(p, "rotation", 0);
  if (!rot) return { x, y, w, h };
  // Rotation-aware AABB of the placed rect (rotated about its own center) so a rotated image still selects.
  const cx = x + w / 2;
  const cy = y + h / 2;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const corners = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ].map((q) => ({
    x: cx + (q.x - cx) * cos - (q.y - cy) * sin,
    y: cy + (q.x - cx) * sin + (q.y - cy) * cos,
  }));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const q of corners) {
    if (q.x < minX) minX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.x > maxX) maxX = q.x;
    if (q.y > maxY) maxY = q.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function unionBounds(a: Bounds, b: Bounds): Bounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

const inBounds = (b: Bounds | null, pt: Vec2, tol = 6): boolean =>
  !!b &&
  pt.x >= b.x - tol &&
  pt.y >= b.y - tol &&
  pt.x <= b.x + b.w + tol &&
  pt.y <= b.y + b.h + tol;

/**
 * Whether a content node is drawn at a point: a vector shape's fill or stroke as drawn (`hitsShape`), a group's
 * shapes, anything else (an image, a raster, a linked drawing) its box.
 */
export function nodeHit(graph: OpGraph, res: DrawEvalResult, id: string, pt: Vec2, tol: number): boolean {
  const n = graph.nodes[id];
  if (!n || n.disabled) return false;
  if (!inBounds(nodeBoundsOf(res, graph, id), pt, tol)) return false;
  if (n.type === "group") return connectedBindings(n, "children").some((b) => nodeHit(graph, res, b.node, pt, tol));
  const v = nodeValue(res, id) as Draw2DValue | undefined;
  if (!v || v.kind !== "vector" || v.framed || n.type === "text" || n.type === "connector") return true;
  return v.shapes.some((s) => (s.text ? inBounds(vectorBounds({ kind: "vector", shapes: [s] }), pt, tol) : hitsShape(s, pt, tol)));
}

/** The topmost unlocked content node at a point across a page's visible, unlocked layers (top layer, top child first). */
export function topContentAt(
  graph: OpGraph,
  res: DrawEvalResult,
  compId: string,
  pt: Vec2,
  opts?: { shapesOnly?: boolean; tol?: number },
): GraphNode | null {
  const tol = opts?.tol ?? 4;
  const layers = layerNodeIds(graph, compId); // bottom→top
  for (let li = layers.length - 1; li >= 0; li--) {
    const group = graph.nodes[layers[li]!];
    if (!group || literals(group).visible === false || literals(group).locked === true) continue;
    const kids = connectedBindings(group, "children").map((b) => b.node);
    for (let ci = kids.length - 1; ci >= 0; ci--) {
      const n = graph.nodes[kids[ci]!];
      if (!n || literals(n).locked === true) continue;
      if (opts?.shapesOnly && n.type === "connector") continue;
      if (nodeHit(graph, res, n.id, pt, tol)) return n;
    }
  }
  return null;
}

/** The two live endpoint positions of a connector (read from its evaluated line shape). */
export function connectorEndpoints(res: DrawEvalResult, id: string): { a: Vec2; b: Vec2 } | null {
  const v = nodeValue(res, id) as Draw2DValue | undefined;
  if (!v || v.kind !== "vector" || !v.shapes.length) return null;
  const line = v.shapes[0]!;
  const sp = line.subpaths[0];
  if (!sp) return null;
  const last = sp.segs.length ? sp.segs[sp.segs.length - 1]!.to : sp.start;
  return { a: sp.start, b: last };
}

export type { GraphNode, OpGraph, DrawPage, Bounds };
export { vectorBounds };
