// Draw 2D op-graph — the DOCUMENT layer: thin, pure helpers that construct + edit a Draw op-graph over the
// universal substrate (`../../graph`), and evaluate it to a 2D scene. The GRAPH IS THE SOURCE OF TRUTH:
// the paint canvas and the node editor are both projections of this one `OpGraph`. A blank doc is a single
// terminal `composite` node (the output); every stroke/shape/fill the user makes appends a LAYER node and
// wires its output into the composite's fan-in `layers` port — so "paint" and "nodes" edit the same graph.

import {
  addNode,
  connect,
  createGraph,
  newNodeId,
  removeNode,
} from "@commandagi/document/graph/mutate";
import { type GraphNode, type OpGraph } from "@commandagi/document/graph/types";
import {
  evaluateGraph,
  type EvalCache,
  type EvaluateResult,
} from "@commandagi/document/graph/evaluate";
import type { InstanceResolver } from "@commandagi/document/graph";
import type { SubPath, Transform, Vec2 } from "../types.js";
import { createDrawCtx, type DrawEvalCtx } from "./context.js";
import { drawRegistry } from "./ops.js";
import { defaultInputsOf } from "@commandagi/document/graph/registry";
import type { Bounds, Draw2DValue, RasterValue } from "./values.js";
import { isRaster, isVector, vectorBounds } from "./values.js";

import { literals, connectedBindings, appendChannel } from "@commandagi/document/graph";
export const DRAW_GRAPH_KIND = "draw";
export const DEFAULT_DRAW_SIZE = { w: 1280, h: 720 } as const;
/** The conventional id of the terminal composite node (stable so the editor can always find it). */
export const COMPOSITE_ID = "composite";

/** One ordered page/slide. Each page is backed by its OWN terminal `composite` node (`compositeId`); the
 *  page carries its display size + background (mirrored onto the composite node's `params.background`, which
 *  stays authoritative for eval). Single-page docs are the trivial case: one page, `COMPOSITE_ID`. */
export interface DrawPage {
  id: string;
  name: string;
  width: number;
  height: number;
  background?: string;
  compositeId: string;
}

/** Document size + background + the ordered page list live in `graph.meta` (round-trips, non-semantic to
 *  the substrate). `width/height/background` are the DEFAULT/first-page values (a graph with no `pages` is one page). */
export interface DrawGraphMeta {
  width: number;
  height: number;
  background?: string;
  pages?: DrawPage[];
  [k: string]: unknown;
}

export function drawMeta(graph: OpGraph): DrawGraphMeta {
  const m = (graph.meta ?? {}) as Partial<DrawGraphMeta>;
  return {
    width: m.width ?? DEFAULT_DRAW_SIZE.w,
    height: m.height ?? DEFAULT_DRAW_SIZE.h,
    background: m.background,
    pages: m.pages,
  };
}

let pageSeq = 0;
function newPageId(): string {
  return `page_${Date.now().toString(36)}${(pageSeq++).toString(36)}`;
}

/** Create a blank Draw graph: one page (a terminal `composite` output node with a background), no layers. */
export function createDrawGraph(opts?: {
  width?: number;
  height?: number;
  background?: string;
  id?: string;
}): OpGraph {
  const width = opts?.width ?? DEFAULT_DRAW_SIZE.w;
  const height = opts?.height ?? DEFAULT_DRAW_SIZE.h;
  const background = opts?.background ?? "#ffffff";
  const composite: GraphNode = {
    id: COMPOSITE_ID,
    type: "composite",
    label: "Output",
    inputs: { background },
    meta: { x: 640, y: 40 },
  };
  const page: DrawPage = {
    id: newPageId(),
    name: "Page 1",
    width,
    height,
    background,
    compositeId: COMPOSITE_ID,
  };
  return {
    id: opts?.id ?? `draw_${Math.random().toString(36).slice(2, 10)}`,
    nodes: { [COMPOSITE_ID]: composite },
    outputs: [COMPOSITE_ID],
    meta: { width, height, background, pages: [page] },
  };
}

/** The terminal composite node id (falls back to the first page / first output / a `composite`-typed node). */
export function compositeId(graph: OpGraph): string {
  const pages = drawMeta(graph).pages;
  const first = pages?.[0]?.compositeId;
  if (first && graph.nodes[first]) return first;
  if (graph.nodes[COMPOSITE_ID]) return COMPOSITE_ID;
  const out = graph.outputs?.[0];
  if (out && graph.nodes[out]) return out;
  const found = Object.values(graph.nodes).find((n) => n.type === "composite");
  return found?.id ?? COMPOSITE_ID;
}

// ── pages / slides ─────────────────────────────────────────────────────────────────────────────────────
/** A page's display size in document px. Lives here rather than in `ui/` because the SCENE COMPILER
 *  needs it and the scene compiler must stay portable — an eval Lambda has no `ui/`. */
export function pageSizeOf(graph: OpGraph, compId?: string): { w: number; h: number } {
  const pages = listPages(graph);
  const page = pages.find((p) => p.compositeId === (compId ?? compositeId(graph))) ?? pages[0];
  const m = drawMeta(graph);
  return { w: page?.width ?? m.width, h: page?.height ?? m.height };
}

/** A page's authored background colour, from its composite node (authoritative for evaluation). */
export function pageBackgroundOf(graph: OpGraph, compId?: string): string | undefined {
  const node = graph.nodes[compId ?? compositeId(graph)];
  const bg = literals(node).background;
  return typeof bg === "string" ? bg : undefined;
}

/** The ordered pages of a document (one default page for a graph whose meta lists none, e.g. an SDK drawing). */
export function listPages(graph: OpGraph): DrawPage[] {
  const m = drawMeta(graph);
  // A page that declares no size of its own (an artboard in code without one) has the document's.
  if (m.pages && m.pages.length) return m.pages.map((p) => (p.width != null && p.height != null ? p : { ...p, width: p.width ?? m.width, height: p.height ?? m.height }));
  return [
    {
      id: "page_0",
      name: "Page 1",
      width: m.width,
      height: m.height,
      background: m.background,
      compositeId: compositeId(graph),
    },
  ];
}

function withPages(graph: OpGraph, pages: DrawPage[]): OpGraph {
  return { ...graph, meta: { ...(graph.meta ?? {}), pages } };
}

/** Add a new page: a fresh terminal `composite` node + a page-meta entry (appended, or at `index`). */
export function addPage(
  graph: OpGraph,
  opts?: { name?: string; width?: number; height?: number; background?: string; index?: number },
): { graph: OpGraph; pageId: string; compositeId: string } {
  const pages = listPages(graph);
  const width = opts?.width ?? drawMeta(graph).width;
  const height = opts?.height ?? drawMeta(graph).height;
  const background = opts?.background ?? "#ffffff";
  const compId = newNodeId("composite");
  const node: GraphNode = {
    id: compId,
    type: "composite",
    label: opts?.name ?? `Page ${pages.length + 1}`,
    inputs: { background },
    meta: { x: 640, y: 40 },
  };
  let g = addNode(graph, node);
  g = { ...g, outputs: [...(g.outputs ?? []), compId] };
  const page: DrawPage = {
    id: newPageId(),
    name: opts?.name ?? `Page ${pages.length + 1}`,
    width,
    height,
    background,
    compositeId: compId,
  };
  const next = [...pages];
  const at = opts?.index != null ? Math.max(0, Math.min(next.length, opts.index)) : next.length;
  next.splice(at, 0, page);
  return { graph: withPages(g, next), pageId: page.id, compositeId: compId };
}

/** Rename a page. The first page is the drawing itself, so its name is the drawing's name too. */
export function renamePage(graph: OpGraph, compId: string, name: string): OpGraph {
  const pages = listPages(graph);
  const at = pages.findIndex((p) => p.compositeId === compId);
  if (at < 0) return graph;
  const next = pages.map((p, i) => (i === at ? { ...p, name } : p));
  const node = graph.nodes[compId];
  const nodes = node && at > 0 ? { ...graph.nodes, [compId]: { ...node, label: name } } : graph.nodes;
  return { ...graph, nodes, meta: { ...(graph.meta ?? {}), pages: next, ...(at === 0 ? { name } : {}) } };
}

/** Remove a page (its composite node + meta + output). No-op if the id is unknown. */
export function removePage(graph: OpGraph, pageId: string): OpGraph {
  const pages = listPages(graph);
  const page = pages.find((p) => p.id === pageId);
  if (!page) return graph;
  const g = removeNode(graph, page.compositeId);
  return withPages(
    g,
    pages.filter((p) => p.id !== pageId),
  );
}

/** Reorder a page to `toIndex` (clamped). No-op if the id is unknown. */
export function movePage(graph: OpGraph, pageId: string, toIndex: number): OpGraph {
  const pages = listPages(graph);
  const from = pages.findIndex((p) => p.id === pageId);
  if (from < 0) return graph;
  const next = [...pages];
  const [pg] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, pg!);
  return withPages(graph, next);
}

/** The ordered layer node ids feeding a composite's fan-in `layers` port (bottom → top draw order). Defaults
 *  to the first page's composite; pass a `compositeId` for a specific page. */
export function layerNodeIds(graph: OpGraph, targetCompositeId?: string): string[] {
  const comp = graph.nodes[targetCompositeId ?? compositeId(graph)];
  if (!comp) return [];
  return connectedBindings(comp, "layers").map((b) => b.node);
}

/** Add a fresh node (auto-id from `type`) and return the new graph + the created node id. */
export function addDrawNode(
  graph: OpGraph,
  type: string,
  params: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
): { graph: OpGraph; id: string } {
  const def = drawRegistry.get(type);
  const id = newNodeId(type);
  const node: GraphNode = {
    id,
    type,
    inputs: { ...defaultInputsOf(def), ...params },
    ...(meta ? { meta } : {}),
  };
  return { graph: addNode(graph, node), id };
}

/** Append a layer-producing node and wire its `out` port into a composite's `layers` fan-in (on top).
 *  Defaults to the first page's composite; pass `targetCompositeId` to add to a specific page. */
export function appendLayer(
  graph: OpGraph,
  type: string,
  params: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
  targetCompositeId?: string,
): { graph: OpGraph; id: string } {
  const added = addDrawNode(graph, type, params, meta);
  const wired = appendChannel(
    added.graph,
    added.id,
    "out",
    targetCompositeId ?? compositeId(graph),
    "layers");
  return { graph: wired, id: added.id };
}

/** Add a `connector` node bound `from`→`to` (each an existing node's `out` port) and wire it as a layer.
 *  Moving/resizing either bound node re-routes the connector automatically (its input hash changes). Pass
 *  `null`/undefined for an end to leave it unbound (it then uses that endpoint's raw `dx,dy`). */
export function appendConnector(
  graph: OpGraph,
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
    targetCompositeId?: string;
  },
): { graph: OpGraph; id: string } {
  const params: Record<string, unknown> = {
    fromEnd: { anchor: "auto", dx: 0, dy: 0, ...(opts?.from ?? {}) },
    toEnd: { anchor: "auto", dx: 0, dy: 0, ...(opts?.to ?? {}) },
    routing: opts?.routing ?? "straight",
    startCap: opts?.startCap ?? "none",
    endCap: opts?.endCap ?? "arrow",
    ...(opts?.label ? { label: opts.label } : {}),
    ...(opts?.stroke ? { stroke: opts.stroke } : {}),
  };
  const added = addDrawNode(graph, "connector", params, opts?.meta);
  let g = added.graph;
  if (fromNodeId && g.nodes[fromNodeId]) g = connect(g, fromNodeId, "out", added.id, "from");
  if (toNodeId && g.nodes[toNodeId]) g = connect(g, toNodeId, "out", added.id, "to");
  g = appendChannel(g, added.id, "out", opts?.targetCompositeId ?? compositeId(g), "layers");
  return { graph: g, id: added.id };
}

/** Add a `group` node fed by `childNodeIds` (in order, bottom→top) and wire it as a layer. A group IS a
 *  user-facing named layer (opacity/blend/visible/locked); groups may contain groups. */
export function appendGroup(
  graph: OpGraph,
  childNodeIds: string[],
  opts?: {
    name?: string;
    opacity?: number;
    blend?: string;
    visible?: boolean;
    locked?: boolean;
    meta?: Record<string, unknown>;
    targetCompositeId?: string;
  },
): { graph: OpGraph; id: string } {
  const params: Record<string, unknown> = {
    name: opts?.name ?? "Group",
    opacity: opts?.opacity ?? 1,
    blend: opts?.blend ?? "source-over",
    visible: opts?.visible ?? true,
    locked: opts?.locked ?? false,
  };
  const added = addDrawNode(graph, "group", params, opts?.meta);
  let g = added.graph;
  for (const cid of childNodeIds)
    if (g.nodes[cid]) g = appendChannel(g, cid, "out", added.id, "children");
  g = appendChannel(g, added.id, "out", opts?.targetCompositeId ?? compositeId(g), "layers");
  return { graph: g, id: added.id };
}

// ── convenience builders that map a paint ACTION → a node ──────────────────────────────────────────────
export function brushStrokeParams(
  points: Vec2[],
  o: {
    color: string;
    width: number;
    texture?: string;
    opacity?: number;
    erase?: boolean;
    pressure?: number[];
  },
): Record<string, unknown> {
  return {
    points,
    color: o.color,
    width: o.width,
    texture: o.texture ?? "round",
    opacity: o.opacity ?? 1,
    erase: !!o.erase,
    ...(o.pressure ? { pressure: o.pressure } : {}),
  };
}
export function rectParams(
  x: number,
  y: number,
  w: number,
  h: number,
  o: { fill?: string | null; strokeColor?: string; strokeWidth?: number } = {},
): Record<string, unknown> {
  return {
    x,
    y,
    w,
    h,
    fill: o.fill ?? "#d4d4d8",
    ...(o.strokeColor ? { strokeColor: o.strokeColor } : {}),
    ...(o.strokeWidth ? { strokeWidth: o.strokeWidth } : {}),
  };
}
export function ellipseParams(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  o: { fill?: string | null; strokeColor?: string; strokeWidth?: number } = {},
): Record<string, unknown> {
  return {
    cx,
    cy,
    rx,
    ry,
    fill: o.fill ?? "#d4d4d8",
    ...(o.strokeColor ? { strokeColor: o.strokeColor } : {}),
    ...(o.strokeWidth ? { strokeWidth: o.strokeWidth } : {}),
  };
}
export function lineParams(
  a: Vec2,
  b: Vec2,
  o: { strokeColor?: string; strokeWidth?: number } = {},
): Record<string, unknown> {
  const subpaths: SubPath[] = [{ start: a, segs: [{ to: b }] }];
  return {
    subpaths,
    fill: null,
    strokeColor: o.strokeColor ?? "#111111",
    strokeWidth: o.strokeWidth ?? 2,
  };
}
export function textParams(
  text: string,
  x: number,
  y: number,
  o: { size?: number; family?: string; fill?: string; align?: string } = {},
): Record<string, unknown> {
  return {
    text,
    x,
    y,
    size: o.size ?? 48,
    family: o.family ?? "Inter, system-ui, sans-serif",
    fill: o.fill ?? "#111111",
    align: o.align ?? "left",
  };
}

// ── evaluate ────────────────────────────────────────────────────────────────────────────────────────
export interface DrawEvalResult extends EvaluateResult {
  /** The composited final scene raster for the SELECTED page's composite (default: the first page), if any. */
  scene?: RasterValue;
  /** Every node's vector-output AABB in document px (bounds are absent for raster/empty outputs). Exposed so
   *  connectors + the editor can resolve a node's box without re-deriving geometry. */
  nodeBounds: Record<string, Bounds>;
}

function collectBounds(res: EvaluateResult): Record<string, Bounds> {
  const out: Record<string, Bounds> = {};
  for (const [id, ports] of Object.entries(res.outputs)) {
    const v = ports?.out as Draw2DValue | undefined;
    if (v && isVector(v)) {
      const b = vectorBounds(v);
      if (b) out[id] = b;
    }
  }
  return out;
}

/** Evaluate a Draw graph. `rasters` injects live decoded pixels for image / raster-layer source nodes.
 *  Pass `compositeId` (a page's composite node id) to size the eval to — and return — that page's scene;
 *  otherwise the first page is used. */
export function evaluateDrawGraph(
  graph: OpGraph,
  opts?: {
    scale?: number;
    /** Demand the primitive outputs consumed by compileScene, without the unused terminal raster. */
    sceneOnly?: boolean;
    rasters?: Record<string, RasterValue>;
    cache?: EvalCache;
    compositeId?: string;
    resolver?: InstanceResolver<DrawEvalCtx>;
    /** How deep inside linked drawings this drawing is evaluated (`./linked.ts`). */
    linkDepth?: number;
  },
): DrawEvalResult {
  const targetId = opts?.compositeId ?? compositeId(graph);
  const pages = listPages(graph);
  const page = pages.find((p) => p.compositeId === targetId);
  const m = drawMeta(graph);
  const width = page?.width ?? m.width;
  const height = page?.height ?? m.height;
  // `resolver` holds the drawings the links name (`./link.ts prepareLinks`); without one a link draws nothing.
  const ctx: DrawEvalCtx = createDrawCtx({
    width,
    height,
    scale: opts?.scale ?? 1,
    rasters: opts?.rasters,
    resolver: opts?.resolver,
    registry: drawRegistry,
    linkDepth: opts?.linkDepth,
  });
  let targetNodeIds: string[] | undefined;
  if (opts?.sceneOnly) {
    // compileScene traverses visible groups itself and consumes the values of their leaf layers.
    // Demand those values; the evaluator retains every dependency actually needed to produce them.
    const roots = new Set<string>(),
      visiting = new Set<string>();
    const visit = (id: string, topLevel = false) => {
      const node = graph.nodes[id];
      // Match compileScene: visibility belongs to top-level layers and nested groups; a primitive
      // nested in a group is hidden by node.disabled, not by an undeclared visible parameter.
      if (
        node?.disabled ||
        ((topLevel || node?.type === "group") && literals(node).visible === false)
      )
        return;
      if (!node || node.type !== "group" || visiting.has(id)) {
        roots.add(id);
        return;
      }
      visiting.add(id);
      for (const child of connectedBindings(node, "children")) visit(child.node);
      visiting.delete(id);
    };
    const terminal = graph.nodes[targetId];
    if (!terminal)
      roots.add(targetId); // a missing artboard is a refusal, not an empty scene
    else for (const layer of connectedBindings(terminal, "layers")) visit(layer.node, true);
    targetNodeIds = [...roots];
  }
  const res = evaluateGraph(graph, drawRegistry, ctx, { cache: opts?.cache, targetNodeIds });
  const sceneVal = res.outputs[targetId]?.out as Draw2DValue | undefined;
  return {
    ...res,
    scene: sceneVal && isRaster(sceneVal) ? sceneVal : undefined,
    nodeBounds: collectBounds(res),
  };
}

/** Evaluate every page and return each page's composited scene keyed by its composite node id. Each page is
 *  evaluated with its OWN size/background ctx (pages may differ in size), so a shared cache is not used.
 *  Pass `resolver` (a host-prepped {@link InstanceResolver}) so live `draw.instance` nodes render in every
 *  page — matching the active-page path; omit it (pure/server path) and instance nodes render empty. */
export function evaluateDrawPages(
  graph: OpGraph,
  opts?: {
    scale?: number;
    rasters?: Record<string, RasterValue>;
    resolver?: InstanceResolver<DrawEvalCtx>;
  },
): { scenes: Record<string, RasterValue>; pages: DrawPage[] } {
  const pages = listPages(graph);
  const scenes: Record<string, RasterValue> = {};
  for (const p of pages) {
    const r = evaluateDrawGraph(graph, {
      scale: opts?.scale,
      rasters: opts?.rasters,
      compositeId: p.compositeId,
      resolver: opts?.resolver,
    });
    if (r.scene) scenes[p.compositeId] = r.scene;
  }
  return { scenes, pages };
}

/** A node's primary output value from an evaluation (its `out` port), for per-node previews / rendering. */
export function nodeValue(res: EvaluateResult, id: string): Draw2DValue | undefined {
  return res.outputs[id]?.out as Draw2DValue | undefined;
}

export type { Bounds, Draw2DValue, RasterValue, DrawEvalCtx, OpGraph, GraphNode };
