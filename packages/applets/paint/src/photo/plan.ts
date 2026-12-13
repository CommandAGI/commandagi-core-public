/**
 * THE PHOTO COMPILER — a `.img.tsx` document becomes a `CompositionPlan2D`.
 *
 * This file replaces `compose.ts`, which was a stack walker: 300 lines of "produce the layer's pixels,
 * chain its filters, build its effective mask, composite with blend and opacity, recurse for groups,
 * read the backdrop for an adjustment". `app-paint/src/compose.ts` was the same 200 lines with a brush
 * where the adjustment was. Neither had a neutral composition program to compile into, so both had to
 * be an interpreter.
 *
 * What is left here is a COMPILER, and it is short because all it does is state Photo's semantics:
 *
 *   a stack slot            -> a `PlanLayer`
 *   a filter chain          -> nested `effect` nodes over the slot's content
 *   an adjustment layer     -> an `effect` over `backdrop()`  <- the one thing a DAG cannot express
 *   "clip to the layer below" -> `clipToPrevious`
 *   a group                 -> a nested `stack`
 *
 * The ORDER OF OPERATIONS — which used to be duplicated prose in two file headers — now lives once, in
 * `@commandagi/2d-core/2d/runtime`'s `executePlan`. If it is wrong, it is wrong in one place.
 */

import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph/types";
import { operatorResolver } from "@commandagi/2d-core/operators/builtin";
import {
  backdrop,
  effect,
  emptyNode,
  layer,
  paintNode,
  stack,
  surfaceNode,
  type CompositionPlan2D,
  type PlanLayer,
  type PlanNode,
} from "@commandagi/2d-core/2d/composition";
import {
  DRAFT_POLICY,
  executePlan,
  type RenderPolicy,
  type RenderReport,
  type RenderRequest,
  type ResourceResolver,
} from "@commandagi/2d-core/2d/runtime";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import type { Scene2D } from "@commandagi/2d-core/2d/scene";
import type { PixelRect } from "@commandagi/2d-core/image";
import { compositeSurface, fillSurface, rectOfSize } from "@commandagi/2d-core/image";
import type { Surface2D } from "@commandagi/2d-core/image";
import { photoDescriptor, photoSurface } from "./surface";
import { photoOperators, PHOTO_ADJUST_OPERATOR, PHOTO_FILTER_OPERATOR } from "./operators";
import { docParams, layerCommon, stackLayers } from "./document";
import { MASK_PORT, PHOTO_NODE, SRC_PORT, type GradientLayerParams } from "./types";
import type { Adjustment } from "./adjust";
import type { Filter } from "./filters";

import { literals } from "@commandagi/document/graph";
import { wireOf } from "@commandagi/document/graph";
/**
 * The pixels a document's raster layers hold, keyed by node id.
 *
 * Deliberately OUTSIDE the graph: the graph is the description (what layers exist, how they combine)
 * and this is the payload (the actual samples). Keeping them apart is what lets the whole document be
 * serialized, diffed, sent to an agent and undone without ever copying a 24-megapixel buffer, and what
 * lets the container store those buffers as blobs beside the node files rather than inside them.
 */
export type RasterStore = Record<string, Surface2D>;

export interface CompileOptions {
  /** Render at a fraction of full size — the editor previews at fit-to-window while editing. */
  scale?: number;
  /** Stop below this layer id (exclusive) — what "what is beneath me" needs, for a UI query. */
  belowOnly?: string;
  /**
   * A cheap identity for each raster buffer's CONTENT, keyed by the layer node id.
   *
   * Without it the plan digest hashes every sample of every raster layer — correct, and for a live
   * editing buffer expensive enough to dominate the render it is protecting (a 2048x2048 float layer
   * is 64 MB to hash). The editor knows when it mutated a buffer and a version counter is enough, so
   * this is the owner's job. See `PlanSurfaceNode.contentDigest`: omitting it is slow and never wrong;
   * supplying a STALE one is wrong.
   */
  rasterDigests?: Record<string, string>;
}

function bindingOf(n: GraphNode, port: string): PortBinding | undefined {
  return wireOf(n, port) ?? undefined;
}

/** Compile one stack slot's CONTENT — following its filter chain down to whatever feeds it. */
function compileNode(
  graph: OpGraph,
  rasters: RasterStore,
  id: string,
  digests?: Record<string, string>,
): PlanNode {
  const n = graph.nodes[id];
  if (!n) return emptyNode(id);

  switch (n.type) {
    case PHOTO_NODE.filter: {
      const src = bindingOf(n, SRC_PORT);
      const input = src ? compileNode(graph, rasters, src.node, digests) : emptyNode(`${id}:src`);
      const filter = (literals(n) as { filter?: Filter }).filter;
      if (!filter) return input;
      return effect(id, input, {
        op: "operator",
        operator: PHOTO_FILTER_OPERATOR,
        params: { filter },
      });
    }

    case PHOTO_NODE.raster: {
      const p = literals(n) as { x?: number; y?: number; angle?: number };
      const own = rasters[id];
      // Straighten turns the layer's own pixels about their centre before they are placed: turning the placed
      // canvas instead would turn in only what the canvas shows, and leave empty corners where a crop cut it.
      const turned = own && p.angle ? turnedSurface(own, p.angle) : null;
      return surfaceNode(id, {
        surface: turned?.surface ?? own,
        offset: { x: Math.round(p.x ?? 0) - (turned?.dx ?? 0), y: Math.round(p.y ?? 0) - (turned?.dy ?? 0) },
        ...(digests?.[id] === undefined ? {} : { contentDigest: `${digests[id]}${p.angle ? `@${p.angle}°` : ""}` }),
      });
    }

    case PHOTO_NODE.fill: {
      const c = (literals(n) as { color?: [number, number, number, number] }).color ?? [0, 0, 0, 1];
      return paintNode(id, { kind: "solid", color: c });
    }

    case PHOTO_NODE.gradient: {
      const p = literals(n) as unknown as GradientLayerParams;
      const doc = docParams(graph);
      const [fx, fy] = p.from ?? [0, 0];
      const [tx, ty] = p.to ?? [1, 1];
      const from = { x: fx * doc.width, y: fy * doc.height };
      const to = { x: tx * doc.width, y: ty * doc.height };
      const stops = [...(p.stops ?? [])]
        .sort((a, b) => a.at - b.at)
        .map((s) => ({ offset: s.at, color: s.color }));
      return paintNode(
        id,
        p.shape === "radial"
          ? {
              kind: "radial",
              center: from,
              radius: Math.hypot(to.x - from.x, to.y - from.y) || 1,
              stops,
            }
          : { kind: "linear", from, to, stops },
      );
    }

    case PHOTO_NODE.group:
      return compileStack(graph, rasters, id);

    // An adjustment produces nothing of its own — it READS THE BACKDROP, which is the whole reason a
    // composition plan is a stack program and not a DAG of pure nodes.
    case PHOTO_NODE.adjust: {
      const adjustment = (literals(n) as { adjustment?: Adjustment }).adjustment;
      if (!adjustment) return emptyNode(id);
      return adjustEffect(graph, id, adjustment);
    }

    default:
      return emptyNode(id);
  }
}

const turnedCache = new WeakMap<Surface2D, Map<number, { surface: Surface2D; dx: number; dy: number }>>();

/**
 * A layer's pixels turned by `angle` degrees about their centre (positive is clockwise on screen), on a canvas grown to
 * hold them: `dx`, `dy` is how far the grown canvas reaches left of and above the layer's own. Kept per buffer.
 */
export function turnedSurface(src: Surface2D, angle: number): { surface: Surface2D; dx: number; dy: number } {
  const memo = turnedCache.get(src) ?? new Map();
  turnedCache.set(src, memo);
  const hit = memo.get(angle);
  if (hit) return hit;
  const { width: w, height: h } = src.descriptor.extent;
  // A quarter turn is exact: its sine and cosine are whole, so every pixel lands on a pixel and the size swaps.
  const quarter = Number.isInteger(angle / 90);
  const a = (angle * Math.PI) / 180, cos = quarter ? Math.round(Math.cos(a)) : Math.cos(a), sin = quarter ? Math.round(Math.sin(a)) : Math.sin(a);
  const W = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin)), H = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
  const out = photoSurface(W, H);
  const from = src.data as Float32Array, to = out.data as Float32Array;
  const cx = w / 2, cy = h / 2, CX = W / 2, CY = H / 2;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // The inverse turn: where in the layer this pixel's centre comes from.
      const ux = x + 0.5 - CX, uy = y + 0.5 - CY;
      const sx = cos * ux + sin * uy + cx - 0.5, sy = -sin * ux + cos * uy + cy - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const o = (y * W + x) * 4;
      for (let k = 0; k < 4; k++) {
        let v = 0;
        for (const [ix, iy, wt] of [[x0, y0, (1 - fx) * (1 - fy)], [x0 + 1, y0, fx * (1 - fy)], [x0, y0 + 1, (1 - fx) * fy], [x0 + 1, y0 + 1, fx * fy]] as const) {
          if (ix < 0 || iy < 0 || ix >= w || iy >= h || !wt) continue;
          // Premultiplied while sampling, so an edge does not bleed transparent colour.
          const i = (iy * w + ix) * 4;
          v += (k === 3 ? from[i + 3]! : from[i + k]! * from[i + 3]!) * wt;
        }
        to[o + k] = v;
      }
      const alpha = to[o + 3]!;
      if (alpha > 0) for (let k = 0; k < 3; k++) to[o + k] = to[o + k]! / alpha;
    }
  const r = { surface: out, dx: quarter ? Math.round((W - w) / 2) : (W - w) / 2, dy: quarter ? Math.round((H - h) / 2) : (H - h) / 2 };
  memo.set(angle, r);
  return r;
}

/** An adjustment layer's plan: the adjustment over the backdrop (a develop also knows the document's size). */
export function adjustEffect(graph: OpGraph, id: string, adjustment: Adjustment, extent = docExtent(graph)): PlanNode {
  return effect(id, backdrop(`${id}:backdrop`), {
    op: "operator",
    operator: PHOTO_ADJUST_OPERATOR,
    params: adjustment.type === "develop" ? { adjustment, extent } : { adjustment },
  });
}

function docExtent(graph: OpGraph): { width: number; height: number } {
  const d = docParams(graph);
  return { width: d.width, height: d.height };
}

/**
 * If this filter node's chain bottoms out at an adjustment layer, that adjustment.
 *
 * A filter CHAINED ONTO an adjustment layer is still an adjustment: it reads the backdrop, adjusts it,
 * then filters the result. `compileNode` already produces exactly that shape (an `effect` over an
 * `effect` over `backdrop`), so nothing special is needed here — this predicate exists only so a UI can
 * ask "is this slot an adjustment" without compiling.
 */
export function isAdjustmentSlot(graph: OpGraph, n: GraphNode): boolean {
  if (n.type === PHOTO_NODE.adjust) return true;
  if (n.type !== PHOTO_NODE.filter) return false;
  const src = bindingOf(n, SRC_PORT);
  const up = src ? graph.nodes[src.node] : undefined;
  return up ? isAdjustmentSlot(graph, up) : false;
}

/** Compile one stack (the document root, or a group) into a `stack` plan node. */
function compileStack(
  graph: OpGraph,
  rasters: RasterStore,
  containerId?: string,
  belowOnly?: string,
  digests?: Record<string, string>,
): PlanNode {
  const layers: PlanLayer[] = [];
  for (const id of stackLayers(graph, containerId)) {
    if (belowOnly && id === belowOnly) break;
    const n = graph.nodes[id];
    if (!n) continue;
    const common = layerCommon(n);
    const maskBinding = bindingOf(n, MASK_PORT);
    layers.push(
      layer(id, compileNode(graph, rasters, id, digests), {
        blend: common.blend,
        opacity: common.opacity,
        visible: common.visible,
        clipToPrevious: common.clip === true,
        mask: maskBinding ? compileNode(graph, rasters, maskBinding.node, digests) : undefined,
      }),
    );
  }
  return stack(containerId ?? "photo.doc", layers, { source: { domain: "photo", node: containerId } });
}

/** Compile a whole `.img.tsx` document into a composition plan. */
export function compileDocument(
  graph: OpGraph,
  rasters: RasterStore,
  options: CompileOptions = {},
): CompositionPlan2D {
  const doc = docParams(graph);
  return {
    id: graph.id ?? "photo",
    extent: { width: Math.max(1, doc.width), height: Math.max(1, doc.height) },
    target: photoDescriptor(Math.max(1, doc.width), Math.max(1, doc.height)),
    background: doc.background,
    root: compileStack(graph, rasters, undefined, options.belowOnly, options.rasterDigests),
    source: { domain: "photo", document: graph.id },
  };
}

/** The resolver Photo hands the runtime: its own operator catalog, and nothing else to resolve. */
export function photoResolver(registry = photoOperators()): ResourceResolver {
  return {
    image: () => null,
    // ONE decision, used for both the cache key and the execution — `resolveOperator` replaced a pair
    // that asked the same question twice and could answer differently each time. It also refuses an
    // operator that cannot be re-derived, so a render has no path to a model.
    resolveOperator: operatorResolver(registry),
  };
}

export interface RenderOptions extends CompileOptions {
  policy?: RenderPolicy;
  resolver?: ResourceResolver;
  /**
   * Render only part of the document, in COMPOSITION pixels. Absent means the whole extent.
   *
   * The runtime widens this on its own by however far the plan reaches — every blur and every unsharp
   * mask has a neighbourhood — and crops back, so a caller asks for the pixels it wants and gets pixels
   * identical to the same region of a whole render. See `planWorkRegion`.
   */
  region?: PixelRect;
  /**
   * Render through the substrate's persistent TILE cache.
   *
   * The key is `planDigestForRegion` — the plan PRUNED to what can reach each tile — so a stroke, a
   * filter or a layer edit costs only the tiles it can actually change, and everything else is served
   * from the cache. The key carries the plan digest, the live samples, every asset and reference
   * digest and the operator implementation actually chosen, so a hit can never be stale and the caller
   * owes no invalidation.
   *
   * `DocumentRenderCache` is the state around that: the byte-bounded LRU, the dirty region an editor
   * accumulates between frames, and cancellation. Hold ONE per open document.
   */
  tiles?: { cache: DocumentRenderCache };
}

/**
 * RENDER THE DOCUMENT.
 *
 * At `scale < 1` the canvas is smaller and every layer is composed at that size, which is what makes a
 * fit-to-window preview cost a fraction of a full render. Raster layers are resampled by the CALLER
 * when it fills the {@link RasterStore}, not here, because the editor keeps a downsampled copy per
 * layer and re-uses it across every preview frame.
 */
export function renderDocumentWithReport(
  graph: OpGraph,
  rasters: RasterStore,
  options: RenderOptions = {},
): { surface: Surface2D; report: RenderReport } {
  const plan = compileDocument(graph, rasters, options);
  const scale = options.scale ?? 1;
  const resolver = options.resolver ?? photoResolver();
  const request: RenderRequest = {
    region: options.region ?? rectOfSize(plan.extent.width, plan.extent.height),
    scale,
    target: photoDescriptor(0, 0),
    policy: options.policy ?? DRAFT_POLICY,
  };
  const ctx = {
    resolver,
    rasterizeScene: (scene: Scene2D, req: RenderRequest) => renderSceneToSurface(scene, req, resolver),
  };
  const { surface, report } = options.tiles
    ? options.tiles.cache.render(plan, request, ctx)
    : executePlan(plan, request, ctx);
  return { surface: surface!, report };
}

/** The rendered document. The report is available from {@link renderDocumentWithReport}. */
export function renderDocument(
  graph: OpGraph,
  rasters: RasterStore,
  options: RenderOptions = {},
): Surface2D {
  return renderDocumentWithReport(graph, rasters, options).surface;
}

/**
 * Resolve ONE stack slot's own pixels — what the UI needs to answer "what does this layer look like
 * right now" without reimplementing the chain walk.
 */
export function resolveLayerSurface(
  graph: OpGraph,
  rasters: RasterStore,
  id: string,
  options: RenderOptions = {},
): Surface2D {
  const doc = docParams(graph);
  const scale = options.scale ?? 1;
  const resolver = options.resolver ?? photoResolver();
  const plan: CompositionPlan2D = {
    id: `${graph.id ?? "photo"}:${id}`,
    extent: { width: Math.max(1, doc.width), height: Math.max(1, doc.height) },
    target: photoDescriptor(Math.max(1, doc.width), Math.max(1, doc.height)),
    root: compileNode(graph, rasters, id, options.rasterDigests),
  };
  const { surface } = executePlan(
    plan,
    {
      region: rectOfSize(plan.extent.width, plan.extent.height),
      scale,
      target: photoDescriptor(0, 0),
      policy: options.policy ?? DRAFT_POLICY,
    },
    { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) },
  );
  return surface!;
}

/**
 * FLATTEN FOR EXPORT — the document over an opaque background.
 *
 * A separate entry point rather than a flag, because it is a different QUESTION: `renderDocument`
 * answers "what does this document look like", which may legitimately be partly transparent, and this
 * answers "what bytes go in the JPEG", which cannot be. A format with no alpha gets white rather than
 * black — a photograph flattened onto black looks like a mistake, onto white like paper.
 */
export function flattenForExport(
  graph: OpGraph,
  rasters: RasterStore,
  matte: readonly [number, number, number] = [1, 1, 1],
  options: RenderOptions = {},
): Surface2D {
  const rendered = renderDocument(graph, rasters, options);
  const out = photoSurface(rendered.descriptor.extent.width, rendered.descriptor.extent.height);
  fillSurface(out, [matte[0], matte[1], matte[2], 1]);
  compositeSurface(out, rendered, { mode: "normal", opacity: 1 });
  return out;
}
