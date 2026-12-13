/**
 * THE PAINT COMPILER — a `.paint.tsx` document becomes a `CompositionPlan2D`.
 *
 * This replaces `compose.ts`, whose own header admitted what it was: "Same reason and same shape as
 * Photo's `compose.ts` (read it first)". Two files, two hundred lines each, implementing the same stack
 * machine because neither had a neutral composition program to compile into. Both are gone.
 *
 * What is left is Paint's semantics, and only those:
 *
 *   a stack slot            -> a `PlanLayer`
 *   a STROKE CHAIN          -> nested `effect` nodes carrying the `paint.stroke` operator, each over
 *                              the resolved chain beneath it (the backdrop the stamps paint onto);
 *                              a filter in the chain is the photo's `photo.filter` operator over it
 *   "clip to the layer below" -> `clipToPrevious`
 *   a group                 -> a nested `stack`
 *
 * The stroke chain is the interesting one and it is why every completed stroke stays editable: a stroke
 * is a real graph node whose input is the chain beneath it, so reordering, deleting or re-tuning one
 * re-renders the rest rather than being a mutation of a shared buffer that cannot be taken back.
 */

import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph/types";
import { operatorResolver } from "@commandagi/2d-core/operators/builtin";
import {
  effect,
  emptyNode,
  layer,
  paintNode,
  sceneNode,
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
import { compositeSurface, fillSurface, rectOfSize, type Surface2D } from "@commandagi/2d-core/image";
import { paintDescriptor, paintSurface } from "./surface";
import { paintOperators, PAINT_STROKE_OPERATOR } from "./operators";
import { PAINT_BUCKET_OPERATOR, PAINT_ERASE_OPERATOR, PAINT_FREE_TRANSFORM_OPERATOR, PAINT_GRADIENT_OPERATOR, PAINT_MOVE_OPERATOR, PAINT_SELECT_OPERATOR } from "./chain-ops";
import { asSelection } from "./select";
import { shapeScene, type ShapeParams } from "./shape";
import { docParams, layerCommon, stackLayers } from "./document";
import { MASK_PORT, PAINT_NODE, SRC_PORT } from "./types";
import type { StrokeParams } from "./brush";
import type { Adjustment } from "./photo/adjust";
import type { Filter } from "./photo/filters";
import { PHOTO_FILTER_OPERATOR } from "./photo/operators";
import { adjustEffect } from "./photo/plan";
import { compileType, typeLayout, typeParams } from "./type/text";
import { liveStyles, PAINT_FX_OPERATOR } from "./fx/styles";
import { baseOf, maskEnabled, maskedNode } from "./masks";

import { literals } from "@commandagi/document/graph";
import { wireOf } from "@commandagi/document/graph";
/**
 * The pixels a document's `paint.layer` bases hold, keyed by node id. Deliberately OUTSIDE the graph:
 * the graph is the description, this is the payload. A `paint.stroke` never appears here — its pixels
 * are DERIVED on every render by the `paint.stroke` operator, which is what keeps a stroke editable
 * after the document reopens.
 */
export type RasterStore = Record<string, Surface2D>;

export interface CompileOptions {
  /** Render at a fraction of full size — the editor previews at fit-to-window while editing. */
  scale?: number;
  /** Stop below this layer id (exclusive). */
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

const CHAIN_OPERATOR: Record<string, string> = {
  [PAINT_NODE.bucket]: PAINT_BUCKET_OPERATOR,
  [PAINT_NODE.gradientFill]: PAINT_GRADIENT_OPERATOR,
  [PAINT_NODE.move]: PAINT_MOVE_OPERATOR,
  [PAINT_NODE.erase]: PAINT_ERASE_OPERATOR,
  [PAINT_NODE.freeTransform]: PAINT_FREE_TRANSFORM_OPERATOR,
};
/** The layer's own fields every chain member carries for the stack; never an operation's parameter. */
const COMMON_FIELDS = { name: 1, visible: 1, opacity: 1, blend: 1, clip: 1, locked: 1, src: 1, mask: 1 };

function bindingOf(n: GraphNode, port: string): PortBinding | undefined {
  return wireOf(n, port) ?? undefined;
}

/** Compile one stack slot's content: follow its stroke chain down to the base layer that feeds it. */
function compileNode(
  graph: OpGraph,
  rasters: RasterStore,
  id: string,
  digests?: Record<string, string>,
): PlanNode {
  const n = graph.nodes[id];
  if (!n) return emptyNode(id);

  switch (n.type) {
    case PAINT_NODE.stroke: {
      const src = bindingOf(n, SRC_PORT);
      const below = src ? compileNode(graph, rasters, src.node, digests) : emptyNode(`${id}:src`);
      const params = literals(n) as unknown as StrokeParams;
      return effect(id, below, {
        op: "operator",
        operator: PAINT_STROKE_OPERATOR,
        params: {
          brush: params.brush,
          points: params.points,
          color: params.color,
          mirror: params.mirror,
          ...(asSelection((params as { selection?: unknown }).selection) ? { selection: (params as { selection?: unknown }).selection } : {}),
        },
      });
    }

    case PAINT_NODE.bucket:
    case PAINT_NODE.gradientFill:
    case PAINT_NODE.move:
    case PAINT_NODE.erase:
    case PAINT_NODE.freeTransform: {
      const src = bindingOf(n, SRC_PORT);
      const below = src ? compileNode(graph, rasters, src.node, digests) : emptyNode(`${id}:src`);
      const own: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(literals(n))) if (!(k in COMMON_FIELDS)) own[k] = v;
      return effect(id, below, { op: "operator", operator: CHAIN_OPERATOR[n.type]!, params: own });
    }

    // The photo's filter, the same operator, on the chain under it.
    case PAINT_NODE.filter: {
      const src = bindingOf(n, SRC_PORT);
      const below = src ? compileNode(graph, rasters, src.node, digests) : emptyNode(`${id}:src`);
      const filter = (literals(n) as { filter?: Filter }).filter;
      return filter ? effect(id, below, { op: "operator", operator: PHOTO_FILTER_OPERATOR, params: { filter } }) : below;
    }

    case PAINT_NODE.shape: {
      const doc = docParams(graph);
      return sceneNode(id, shapeScene(id, literals(n) as unknown as ShapeParams, doc));
    }

    case PAINT_NODE.layer: {
      const p = literals(n) as { x?: number; y?: number };
      return surfaceNode(id, {
        surface: rasters[id],
        offset: { x: Math.round(p.x ?? 0), y: Math.round(p.y ?? 0) },
        ...(digests?.[id] === undefined ? {} : { contentDigest: digests[id] }),
      });
    }

    case PAINT_NODE.fill: {
      const { color, selection } = literals(n) as { color?: [number, number, number, number]; selection?: unknown };
      const solid = paintNode(id, { kind: "solid", color: color ?? [0, 0, 0, 1] });
      // A fill layer made with a selection fills only the selection.
      return asSelection(selection) ? effect(`${id}:selection`, solid, { op: "operator", operator: PAINT_SELECT_OPERATOR, params: { selection } }) : solid;
    }

    case PAINT_NODE.group:
      return compileStack(graph, rasters, id);

    case PAINT_NODE.text: {
      const doc = docParams(graph);
      return compileType(graph, id, { width: doc.width, height: doc.height });
    }

    // The photo's adjustment, the same operator: it reads the backdrop.
    case PAINT_NODE.adjust: {
      const adjustment = (literals(n) as { adjustment?: Adjustment }).adjustment;
      if (!adjustment) return emptyNode(id);
      const doc = docParams(graph);
      // A selection made when the layer was added bounds it: its content's alpha is the selection's coverage.
      const { selection, ...own } = adjustment as Adjustment & { selection?: unknown };
      const adjusted = adjustEffect(graph, id, own as Adjustment, { width: doc.width, height: doc.height });
      return asSelection(selection) ? effect(`${id}:selection`, adjusted, { op: "operator", operator: PAINT_SELECT_OPERATOR, params: { selection } }) : adjusted;
    }

    default:
      return emptyNode(id);
  }
}

/**
 * The box a gradient aligned to the layer runs across, in document pixels: a layer of type or a shape has its own, a
 * painted layer is its surface where it sits. Null when the plan does not know it (a fill, a group): the canvas.
 */
function layerBox(graph: OpGraph, layerId: string, rasters: RasterStore): { x: number; y: number; width: number; height: number } | null {
  const base = baseOf(graph, layerId);
  if (!base) return null;
  if (base.type === PAINT_NODE.text) {
    const r = typeLayout(typeParams(base)).rect;
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  const p = literals(base) as { x?: number; y?: number; w?: number; h?: number };
  if (base.type === PAINT_NODE.shape) return typeof p.x === "number" && typeof p.y === "number" && typeof p.w === "number" && typeof p.h === "number" ? { x: p.x, y: p.y, width: p.w, height: p.h } : null;
  if (base.type === PAINT_NODE.layer) {
    const s = rasters[base.id];
    if (!s) return null;
    return { x: Math.round(p.x ?? 0), y: Math.round(p.y ?? 0), width: s.descriptor.extent.width, height: s.descriptor.extent.height };
  }
  return null;
}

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
    // The layer's mask hangs on its slot or on its base (a brush mask stays the layer's as strokes go on top).
    const masked = maskedNode(graph, id);
    const maskBinding = masked && maskEnabled(graph, id) ? bindingOf(masked, MASK_PORT) : undefined;
    const fx = liveStyles((literals(baseOf(graph, id)) as { fx?: unknown }).fx);
    const own = compileNode(graph, rasters, id, digests);
    const doc = fx.length ? docParams(graph) : undefined;
    // A gradient aligned to the layer needs the layer's own box before the render, which a tile cannot know.
    const aligned = doc && fx.some((s) => s.type === "gradientOverlay" && s.align === "layer");
    const box = aligned ? layerBox(graph, id, rasters) : null;
    layers.push(
      layer(id, doc ? effect(`${id}:fx`, own, { op: "operator", operator: PAINT_FX_OPERATOR, params: { fx, extent: { width: doc.width, height: doc.height }, ...(box ? { layer: box } : {}) } }) : own, {
        blend: common.blend,
        opacity: common.opacity,
        visible: common.visible,
        clipToPrevious: common.clip === true,
        mask: maskBinding ? compileNode(graph, rasters, maskBinding.node, digests) : undefined,
      }),
    );
  }
  return stack(containerId ?? "paint.doc", layers, { source: { domain: "paint", node: containerId } });
}

export function compileDocument(
  graph: OpGraph,
  rasters: RasterStore,
  options: CompileOptions = {},
): CompositionPlan2D {
  const doc = docParams(graph);
  return {
    id: graph.id ?? "paint",
    extent: { width: Math.max(1, doc.width), height: Math.max(1, doc.height) },
    target: paintDescriptor(Math.max(1, doc.width), Math.max(1, doc.height)),
    background: doc.background,
    root: compileStack(graph, rasters, undefined, options.belowOnly, options.rasterDigests),
    source: { domain: "paint", document: graph.id },
  };
}

/** The resolver Paint hands the runtime: its own operator catalog, and nothing else to resolve. */
export function paintResolver(registry = paintOperators()): ResourceResolver {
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

export function renderDocumentWithReport(
  graph: OpGraph,
  rasters: RasterStore,
  options: RenderOptions = {},
): { surface: Surface2D; report: RenderReport } {
  const plan = compileDocument(graph, rasters, options);
  const resolver = options.resolver ?? paintResolver();
  const request: RenderRequest = {
    region: options.region ?? rectOfSize(plan.extent.width, plan.extent.height),
    scale: options.scale ?? 1,
    target: paintDescriptor(0, 0),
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

/**
 * RENDER THE DOCUMENT.
 *
 * At `scale < 1` the canvas is smaller and every layer is composed at that size. A `paint.layer` base
 * is resampled by the caller when it fills the {@link RasterStore}; a stroke is re-rendered at whatever
 * scale its (already-resolved) backdrop is, so it needs no resampling step of its own.
 */
export function renderDocument(
  graph: OpGraph,
  rasters: RasterStore,
  options: RenderOptions = {},
): Surface2D {
  return renderDocumentWithReport(graph, rasters, options).surface;
}

/**
 * Resolve ONE stack slot's own pixels — the chain-top's accumulated content.
 *
 * Public so a live-editing UI can composite a NEW, uncommitted stroke onto the same backdrop a
 * committed one would land on: `renderStroke(resolveLayerSurface(...), inProgressStroke)`. Without it a
 * live-preview UI has no supported way to ask "what does this layer look like right now" and is left
 * reimplementing the chain walk — which is the second implementation this whole refactor removes.
 */
export function resolveLayerSurface(
  graph: OpGraph,
  rasters: RasterStore,
  id: string,
  options: RenderOptions = {},
): Surface2D {
  const doc = docParams(graph);
  const resolver = options.resolver ?? paintResolver();
  const plan: CompositionPlan2D = {
    id: `${graph.id ?? "paint"}:${id}`,
    extent: { width: Math.max(1, doc.width), height: Math.max(1, doc.height) },
    target: paintDescriptor(Math.max(1, doc.width), Math.max(1, doc.height)),
    root: compileNode(graph, rasters, id, options.rasterDigests),
  };
  const { surface } = executePlan(
    plan,
    {
      region: rectOfSize(plan.extent.width, plan.extent.height),
      scale: options.scale ?? 1,
      target: paintDescriptor(0, 0),
      policy: options.policy ?? DRAFT_POLICY,
    },
    { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) },
  );
  return surface!;
}

/** FLATTEN FOR EXPORT — the document over an opaque background. */
export function flattenForExport(
  graph: OpGraph,
  rasters: RasterStore,
  matte: readonly [number, number, number] = [1, 1, 1],
  options: RenderOptions = {},
): Surface2D {
  const rendered = renderDocument(graph, rasters, options);
  const { width, height } = rendered.descriptor.extent;
  const out = paintSurface(width, height);
  fillSurface(out, [matte[0], matte[1], matte[2], 1]);
  compositeSurface(out, rendered, { mode: "normal", opacity: 1 });
  return out;
}
