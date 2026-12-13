/**
 * COMPOSITIONPLAN2D — the ordered blending program.
 *
 * Photo and Paint each shipped a stack walker: produce a layer's pixels, chain its filters, build its
 * effective mask (own mask INTERSECTED with the clip source's alpha), composite with blend and opacity,
 * recurse for groups, and read the backdrop for an adjustment. The two files were near-identical, and
 * they were identical because neither had a NEUTRAL COMPOSITION PROGRAM to compile into. This is that
 * program.
 *
 * It is DATA, not callbacks. A domain compiles its document into a closed set of plan nodes; the
 * runtime executes them. The one extensible seam is `{ op: "operator" }`, which names a SEMANTIC
 * operator resolved through the operator catalog (`../operators`) — so a photo curve, a WebGPU kernel
 * and a learned remote matte are three implementations of one authored intent, and an unregistered
 * operator is a REPORTED degradation rather than a hole in the plan.
 *
 * The one thing a generic evaluator cannot express, and why this type exists at all:
 *
 * > An adjustment layer's input is everything composited BELOW it, which is not a wire — it is a
 * > position in an order.
 *
 * `{ kind: "backdrop" }` is that position, made explicit. It is the whole reason the plan is a stack
 * program rather than a DAG of pure nodes.
 */

import type { BlendMode } from "../color/blend.js";
import type { Rgba } from "../color/css.js";
import { digest } from "../digest.js";
import {
  EMPTY_RECT,
  inflateRect,
  intersectRect,
  isEmptyRect,
  rectOfSize,
  translateRect,
  unionRect,
  type PixelRect,
} from "../image/region.js";
import type { Extent2D, SurfaceDescriptor, Surface2D } from "../image/surface.js";
import { blurSupport, type ResampleFilter } from "../image/ops.js";
import type { Mat2D } from "./geometry.js";
import type {
  ImageRef,
  Paint,
  RenderableRef,
  Scene2D,
  SceneProvenance,
} from "./scene.js";
import { sceneBounds, sceneDependencies, sceneDigest } from "./scene.js";

// ── operations ────────────────────────────────────────────────────────────────────────────────────

export type PlanOp =
  /** `radius` is a STANDARD DEVIATION, the same quantity SVG spells `stdDeviation` and CSS spells
   *  `blur(<length>)`. Named `radius` because that is what every UI calls it; it is not a kernel
   *  half-width. See `image/ops.ts`'s `blurSurface` for the measured approximation error. */
  | { op: "blur"; radius: number; passes?: number }
  | { op: "resample"; width: number; height: number; filter?: ResampleFilter }
  | { op: "transform"; matrix: Mat2D; sampling?: ResampleFilter }
  | { op: "crop"; region: PixelRect }
  | {
      /** A semantic operator from `../operators`, resolved to an implementation at execution time. */
      op: "operator";
      operator: string;
      params: Record<string, unknown>;
      /** A pinned result. An authored generative operation MUST carry one: reopening a document may not
       *  re-run a nondeterministic model and silently produce different content. */
      materialized?: ImageRef;
    };

// ── nodes ─────────────────────────────────────────────────────────────────────────────────────────

export interface PlanNodeBase {
  /** Stable id — the cache key's spine, and how a report points at a node. */
  id: string;
  source?: SceneProvenance;
}

/** Pixels that already exist: a decoded layer, a live buffer, an asset. */
export interface PlanSurfaceNode extends PlanNodeBase {
  kind: "surface";
  /** Either the samples themselves (a live editing buffer) or a reference the runtime resolves. */
  surface?: Surface2D;
  image?: ImageRef;
  /** Where the source's (0,0) sits in composition space — a layer need not be canvas-sized. */
  offset?: { x: number; y: number };
  /**
   * A cheap identity for `surface`'s CONTENT, supplied by whoever owns the buffer.
   *
   * Without it the plan digest hashes every sample, which is correct and, for a live editing buffer,
   * expensive: a 2048x2048 float layer is 64 MB to hash on every frame, and that cost dominated the
   * tiled render path until this existed (measured in `bench/regions.ts`). An owner that knows when it
   * mutated the buffer — every editor does — bumps a counter here instead.
   *
   * Absent means "hash the samples", so omitting it is slow and never wrong. Supplying a STALE one is
   * wrong, which is why it is the owner's job and not the runtime's guess.
   */
  contentDigest?: string;
}

/** Vector content: rasterized by a backend, at whatever resolution the request asks for. */
export interface PlanSceneNode extends PlanNodeBase {
  kind: "scene";
  scene: Scene2D;
}

/** A flat colour or gradient over the whole extent. */
export interface PlanPaintNode extends PlanNodeBase {
  kind: "paint";
  paint: Paint;
}

/** Another document's rendered result, live — never flattened at authoring time. */
export interface PlanRenderableNode extends PlanNodeBase {
  kind: "renderable";
  ref: RenderableRef;
  rect?: { x: number; y: number; width: number; height: number };
}

/** THE POSITION IN AN ORDER: everything composited below this point in the enclosing stack. */
export interface PlanBackdropNode extends PlanNodeBase {
  kind: "backdrop";
}

/** A unary operation on one input. Filters, adjustments and generative operators are all this shape. */
export interface PlanEffectNode extends PlanNodeBase {
  kind: "effect";
  input: PlanNode;
  operation: PlanOp;
}

export interface PlanEmptyNode extends PlanNodeBase {
  kind: "empty";
}

/** One slot in a stack. */
export interface PlanLayer {
  id: string;
  content: PlanNode;
  blend: BlendMode;
  /** 0..1. */
  opacity: number;
  /** A greyscale coverage source. Its LUMA times its alpha is the coverage — a mask is a picture. */
  mask?: PlanNode;
  /** Intersect the mask with the alpha of everything below, i.e. "clip to the layer below". */
  clipToPrevious?: boolean;
  visible?: boolean;
  /** `destination-out`: this layer erases rather than composites. */
  erase?: boolean;
}

export interface PlanStackNode extends PlanNodeBase {
  kind: "stack";
  /** Bottom to top. */
  layers: PlanLayer[];
  /** Composite into a fresh buffer before the enclosing layer's blend/opacity apply. A group with a
   *  blend mode is meaningless without it. */
  isolate?: boolean;
  /** A colour the stack composites onto, before any layer. */
  background?: Rgba;
}

export type PlanNode =
  | PlanSurfaceNode
  | PlanSceneNode
  | PlanPaintNode
  | PlanRenderableNode
  | PlanBackdropNode
  | PlanEffectNode
  | PlanEmptyNode
  | PlanStackNode;

// ── the plan ──────────────────────────────────────────────────────────────────────────────────────

export interface CompositionPlan2D {
  id: string;
  /** The composition's own extent, in composition units (before any render scale). */
  extent: Extent2D;
  /** What the caller wants back. Sample format, colour space, alpha convention, tiling — all explicit. */
  target: SurfaceDescriptor;
  /** Composited under everything. Absent means transparent, which is a legitimate document state. */
  background?: Rgba;
  root: PlanNode;
  source?: SceneProvenance;
}

// ── builders ──────────────────────────────────────────────────────────────────────────────────────

export const emptyNode = (id: string): PlanEmptyNode => ({ kind: "empty", id });
export const backdrop = (id: string): PlanBackdropNode => ({ kind: "backdrop", id });

export function surfaceNode(id: string, props: Omit<PlanSurfaceNode, "kind" | "id">): PlanSurfaceNode {
  return { kind: "surface", id, ...props };
}

export function sceneNode(id: string, scene: Scene2D, source?: SceneProvenance): PlanSceneNode {
  return { kind: "scene", id, scene, source };
}

export function paintNode(id: string, paint: Paint): PlanPaintNode {
  return { kind: "paint", id, paint };
}

export function effect(id: string, input: PlanNode, operation: PlanOp): PlanEffectNode {
  return { kind: "effect", id, input, operation };
}

export function stack(id: string, layers: PlanLayer[], props: Partial<PlanStackNode> = {}): PlanStackNode {
  return { kind: "stack", id, layers, ...props };
}

export function layer(id: string, content: PlanNode, props: Partial<PlanLayer> = {}): PlanLayer {
  return { id, content, blend: "normal", opacity: 1, visible: true, ...props };
}

// ── analysis ──────────────────────────────────────────────────────────────────────────────────────

/** True when this subtree reads the backdrop — the test that makes an adjustment layer an adjustment. */
export function readsBackdrop(node: PlanNode): boolean {
  switch (node.kind) {
    case "backdrop":
      return true;
    case "effect":
      return readsBackdrop(node.input);
    case "stack":
      // A nested stack starts its own backdrop, so a `backdrop` inside it refers to that stack, not
      // to ours. This is what stops a group's adjustment layer from reaching outside the group.
      return false;
    default:
      return false;
  }
}

/** Every asset and referenced document a plan needs. What a runtime resolves before executing. */
export function planDependencies(plan: CompositionPlan2D): {
  images: ImageRef[];
  renderables: RenderableRef[];
  /** Operator invocations, WITH their parameters — selection depends on them, so a caller asking
   *  which implementation would run has to ask with the same arguments the render will use. */
  operators: Array<{ operator: string; params: Record<string, unknown> }>;
} {
  const images: ImageRef[] = [];
  const renderables: RenderableRef[] = [];
  const operators: Array<{ operator: string; params: Record<string, unknown> }> = [];
  const seenOperators = new Set<string>();
  // One operator invocation, once — keyed by name AND parameters, because selection depends on both.
  const addOperator = (operator: string, params: Record<string, unknown>): void => {
    const k = `${operator}\u0000${digest(params)}`;
    if (seenOperators.has(k)) return;
    seenOperators.add(k);
    operators.push({ operator, params });
  };

  const visit = (node: PlanNode): void => {
    switch (node.kind) {
      case "surface":
        if (node.image) images.push(node.image);
        break;
      case "paint":
        if (node.paint.kind === "pattern") images.push(node.paint.image);
        break;
      case "renderable":
        renderables.push(node.ref);
        break;
      case "effect":
        if (node.operation.op === "operator") {
          if (!node.operation.materialized) {
            // A MATERIALIZED operator is not an operator dependency: it will not run, so which
            // implementation would have been chosen is irrelevant to the key — the asset's digest IS
            // the identity, and it is already counted as an image below. Resolving it anyway would
            // ask a question with no bearing on the pixels, and for a generative operator the honest
            // answer ("a render may not produce this") would wrongly mark a perfectly cacheable
            // pinned result uncacheable.
            addOperator(node.operation.operator, node.operation.params);
          }
          if (node.operation.materialized) images.push(node.operation.materialized);
        }
        visit(node.input);
        break;
      case "stack":
        for (const l of node.layers) {
          visit(l.content);
          if (l.mask) visit(l.mask);
        }
        break;
      case "scene": {
        // A scene's OWN assets are dependencies of this plan. Skipping them meant a plan whose content
        // is a Scene2D — a deck slide, a draw artboard, an eda projection — contributed nothing to the
        // cache key but its geometry, so changing a placed photo or the document a `renderable`
        // instances could not invalidate a single cached tile.
        //
        // The walk itself is `sceneDependencies`, NOT a copy of it kept here. The copy that used to live
        // in this function never looked at a node's `effects`, so a materialized operator result hanging
        // off a scene node — pixels the render composites verbatim — was invisible to the cache key and
        // to `asset-digest-missing`. One walker, so a scene cannot mean two different things.
        const deps = sceneDependencies(node.scene);
        images.push(...deps.images);
        renderables.push(...deps.renderables);
        for (const inv of deps.operators) addOperator(inv.operator, inv.params);
        // `deps.fonts` is deliberately dropped: a scene's faces already reach the key through each text
        // node's `TextLayoutPlan` digest (see `planDependencyDigests`), and the resolver has no
        // font question to ask. Naming them twice would not make the key stronger.
        break;
      }
      case "backdrop":
      case "empty":
        break;
    }
  };
  visit(plan.root);
  return { images, renderables, operators };
}

/** A node's content digest — the spine of the tile cache's key. */
export function planNodeDigest(node: PlanNode): string {
  return digest(nodeDigestInput(node));
}

function nodeDigestInput(node: PlanNode): unknown {
  switch (node.kind) {
    case "surface":
      return {
        kind: "surface",
        offset: node.offset,
        image: node.image,
        // The SAMPLES participate: a paint stroke changes nothing else about the plan, and a digest
        // that ignored the pixels would serve a stale tile for every stroke. An owner-supplied
        // `contentDigest` stands in for them when present — same identity, without hashing 64 MB.
        samples: node.contentDigest ? undefined : node.surface?.data,
        contentDigest: node.contentDigest,
        descriptor: node.surface?.descriptor,
      };
    case "scene":
      return { kind: "scene", scene: sceneDigest(node.scene) };
    case "paint":
      return { kind: "paint", paint: node.paint };
    case "renderable":
      return { kind: "renderable", ref: node.ref, rect: node.rect };
    case "backdrop":
      return { kind: "backdrop" };
    case "empty":
      return { kind: "empty" };
    case "effect":
      return {
        kind: "effect",
        operation: node.operation,
        input: nodeDigestInput(node.input),
      };
    case "stack":
      return {
        kind: "stack",
        id: node.id,
        isolate: node.isolate,
        background: node.background,
        layers: node.layers.map((l) => ({
          id: l.id,
          blend: l.blend,
          opacity: l.opacity,
          clipToPrevious: l.clipToPrevious,
          visible: l.visible,
          erase: l.erase,
          content: nodeDigestInput(l.content),
          mask: l.mask ? nodeDigestInput(l.mask) : undefined,
        })),
      };
  }
}

// THE WHOLE-PLAN DIGEST IS DELETED, and both of its successors say why in their own words.
//
// `planDigest(plan)` hashed the entire tree under one key, so every edit anywhere invalidated
// everything — which is precisely the whole-document coupling `planDigestForRegion` exists to remove
// (measured there: a 40x40 stroke recomputing all 64 tiles of a 2048x2048 document). It also folded
// `plan.id` into the identity, and `addStroke` retargets a stack slot on every commit, so two renders
// of identical pixels keyed differently.
//
// What is left is two functions with two questions: `planNodeDigest(node)` for a subtree's content,
// and `planDigestForRegion(plan, roi, …)` for what can actually reach one tile. Nothing needed a
// third that answered neither.

// ── locality ──────────────────────────────────────────────────────────────────────────────────────

/**
 * HOW FAR OUTSIDE A REQUESTED REGION A PLAN READS, in composition pixels.
 *
 * This is what makes region-limited and TILED execution correct. Evaluating a subtree over a 64x64
 * tile hands every operation a 64x64 input, so a blur at the tile's edge convolves against nothing
 * where its neighbours should be. Measured before this existed: a `blur(6)` over a hard edge sitting
 * on a tile boundary came back with 0.47 absolute error (of 1.0) against the same plan rendered whole
 * — a seam you can see across the picture. The fix is not to give up tiling but to render an INFLATED
 * region and crop, and the inflation is exactly this number.
 *
 * `Infinity` means the plan cannot be windowed at all and must be evaluated at its full extent. Two
 * different things produce it, and they deserve the same treatment:
 *
 *   - an operation that genuinely reads everything (a histogram equalisation, a diffusion model);
 *   - an operation that is not TRANSLATION INVARIANT and does not accept an origin — its parameters
 *     are in document coordinates, so handing it a window silently draws in the wrong place.
 *
 * An operator's number comes from its chosen implementation, via `resolveOperator`. When the resolver
 * declines to answer — no resolver, or a refusal — the answer is `Infinity`, because "we do not know
 * how far this reads" and "it reads everything" must produce the same, safe behaviour. A cheaper guess
 * here is a seam nobody can attribute later.
 */
export function planSupport(node: PlanNode, operatorSupport?: (op: PlanOpOperator) => number | "global"): number {
  switch (node.kind) {
    case "empty":
    case "backdrop":
    case "surface":
    case "renderable":
      return 0;
    // A scene rasterises from vector geometry, which the backend clips to the region it is given, and a
    // paint fills from a matrix that already carries the region origin. Neither reads INPUT pixels.
    case "scene":
    case "paint":
      return 0;
    case "stack": {
      let worst = 0;
      for (const l of node.layers) {
        worst = Math.max(worst, planSupport(l.content, operatorSupport));
        if (l.mask) worst = Math.max(worst, planSupport(l.mask, operatorSupport));
      }
      return worst;
    }
    case "effect": {
      // The op's own reach COMPOSES with its input's: a blur of a blur reaches the sum, because the
      // outer one needs input pixels that the inner one in turn gathered from further out still.
      const inner = planSupport(node.input, operatorSupport);
      const own = planOpSupport(node.operation, operatorSupport);
      return own === "global" ? Infinity : inner + own;
    }
  }
}

/** The reach of ONE operation. Split out because a caller may want to explain a single node. */
export function planOpSupport(
  op: PlanOp,
  operatorSupport?: (op: PlanOpOperator) => number | "global",
): number | "global" {
  switch (op.op) {
    case "blur":
      // The blur node is executed by `blurSurface`, so its reach is that function's own — asked of the
      // function rather than recomputed from sigma, so the two cannot drift apart.
      return blurSupport(op.radius, op.passes ?? 3);
    case "crop":
      return 0;
    // Both are geometric remaps that change what a pixel MEANS, not merely what it reads. The input
    // region a windowed output needs is the window pushed back through the mapping, which is bounded
    // and computable — but it is not a RADIUS, and pretending it is one is how a rotation acquires a
    // seam. Whole extent, honestly.
    case "resample":
    case "transform":
      return "global";
    case "operator":
      return operatorSupport ? operatorSupport(op) : "global";
  }
}

/** The `{ op: "operator" }` arm, named so a support callback can take it without restating the shape. */
export type PlanOpOperator = Extract<PlanOp, { op: "operator" }>;

// ── where a node WRITES: the dual of locality, and the reason a cache key can be per-tile ─────────

/**
 * HOW FAR A PLAN READS is only half of what a tiled renderer needs to know. This is the other half.
 *
 * `planSupport` answers "how far outside a tile does this reach", and it is what makes a tiled render
 * CORRECT — without it a blur at a tile edge convolves against nothing and leaves a seam. It says
 * nothing about whether a tile needs recomputing at all, and that omission had a measured cost: the
 * tile cache keyed every tile on `planNodeDigest(plan.root)`, so ADDING ONE BRUSH STROKE changed the
 * digest of every tile in the document and a 20000x20000 canvas re-rendered because 40x40 pixels moved.
 *
 * Bounds close that. A node's bounds are a CONSERVATIVE superset of the composition pixels it can
 * affect; a tile whose region-of-interest is disjoint from them is rendered identically whether the
 * node is there or not, so the node is omitted from that tile's key. `"global"` — the answer for
 * anything undeclared, content-dependent, or geometrically remapped — degrades to today's behaviour
 * exactly: a cache miss, never a wrong picture.
 *
 * The asymmetry is deliberate and it is the same one `planSupport` runs on. Over-stating bounds costs
 * recomputation. Under-stating them serves a tile that no longer describes the document, forever, with
 * no symptom — so every arm below returns the whole extent when it cannot do better.
 */
export interface PlanLocalityHooks {
  /** How far an `{ op: "operator" }` node READS, in input pixels. Absent means `"global"`. */
  support?: (op: PlanOpOperator) => number | "global";
  /**
   * WHERE an `{ op: "operator" }` node WRITES, in composition pixels. Absent means `"global"`;
   * `"input"` means "wherever my input reaches, plus my own support", which the plan resolves.
   */
  bounds?: (op: PlanOpOperator) => PixelRect | "global" | "input";
  /**
   * WHICH IMPLEMENTATION would run — `OperatorDecision.identity`.
   *
   * It belongs in the region digest rather than in a plan-wide dependency list, and that is not a
   * tidiness point: a plan-wide list is a plan-wide invalidation. Adding one brush stroke adds one
   * operator to the plan, so a key carrying "every operator this document uses" changed for every
   * tile — the exact whole-document coupling this pruning exists to remove, hiding one field over.
   * Carried here, the identity is pruned with the node that needs it.
   */
  identity?: (op: PlanOpOperator) => string | undefined;
}

const wholeExtent = (extent: Extent2D): PixelRect => rectOfSize(extent.width, extent.height);

/**
 * The composition pixels this node can affect. Always clipped to `extent`, so callers never have to
 * special-case an unbounded answer.
 */
export function planNodeBounds(node: PlanNode, extent: Extent2D, hooks?: PlanLocalityHooks): PixelRect {
  const full = wholeExtent(extent);
  switch (node.kind) {
    case "empty":
      return EMPTY_RECT;

    // The backdrop IS everything composited below this point. Nothing smaller is honest.
    case "backdrop":
      return full;

    case "surface": {
      // Neither samples nor a reference is a blank layer: it renders transparent and affects nothing.
      if (!node.surface && !node.image) return EMPTY_RECT;
      // An unresolved `image` has no extent until the resolver answers, and asking the resolver here
      // would make plan analysis depend on I/O. Whole extent, honestly.
      if (!node.surface) return full;
      const o = node.offset ?? { x: 0, y: 0 };
      const e = node.surface.descriptor.extent;
      return intersectRect(translateRect(rectOfSize(e.width, e.height), Math.round(o.x), Math.round(o.y)), full);
    }

    // A paint samples a matrix over every device pixel it is handed — a solid fills the canvas, and a
    // gradient's spread reaches past its stops. There is no smaller rect to name.
    case "paint":
      return full;

    case "renderable":
      return node.rect
        ? intersectRect(
            { x0: Math.floor(node.rect.x), y0: Math.floor(node.rect.y), x1: Math.ceil(node.rect.x + node.rect.width), y1: Math.ceil(node.rect.y + node.rect.height) },
            full,
          )
        : full;

    case "scene": {
      const b = sceneBounds(node.scene);
      // `approximate` means the walk could not bound something exactly (a text run without metrics, a
      // stroke join). An approximation may be too SMALL, and a bound that is too small is the one
      // failure mode this whole mechanism must not have.
      if (!b.rect || b.approximate) return full;
      return intersectRect(
        { x0: Math.floor(b.rect.x), y0: Math.floor(b.rect.y), x1: Math.ceil(b.rect.x + b.rect.width), y1: Math.ceil(b.rect.y + b.rect.height) },
        full,
      );
    }

    case "effect": {
      const input = planNodeBounds(node.input, extent, hooks);
      // The node contributes where its input did AND wherever the operation wrote.
      return intersectRect(unionRect(input, planOpBounds(node.operation, input, extent, hooks)), full);
    }

    case "stack": {
      if (node.background) return full;
      let acc: PixelRect = EMPTY_RECT;
      for (const l of node.layers) acc = unionRect(acc, planLayerBounds(l, extent, hooks));
      return intersectRect(acc, full);
    }
  }
}

/**
 * One stack slot's reach: where its content lands, narrowed by where its mask lets it through.
 *
 * The mask narrowing is sound rather than merely convenient — a mask's coverage is its luma times its
 * alpha, and outside a mask node's own bounds both are zero, so the layer composites nothing there.
 *
 * EXCEPT when the mask bounds come back EMPTY, which does not mean what it looks like. `evalStack`
 * reads a mask that evaluates to nothing as NO MASK — an `empty` node, an unresolved reference — and
 * an unmasked layer composites at FULL coverage, the exact opposite of masked to zero. Narrowing to
 * empty there would prune a layer that is fully visible. So an empty mask bound stops the narrowing
 * rather than driving it, and the layer keeps its content's reach.
 *
 * `clipToPrevious` narrows further still and is deliberately NOT used: the clip source is the alpha of
 * everything below, which this walk does not have, and guessing it is exactly the under-statement that
 * would serve a stale tile.
 */
export function planLayerBounds(layer: PlanLayer, extent: Extent2D, hooks?: PlanLocalityHooks): PixelRect {
  if (layer.visible === false || layer.opacity <= 0) return EMPTY_RECT;
  const content = planNodeBounds(layer.content, extent, hooks);
  if (!layer.mask) return content;
  const mask = planNodeBounds(layer.mask, extent, hooks);
  return isEmptyRect(mask) ? content : intersectRect(content, mask);
}

/**
 * WHERE ONE OPERATION MAY CHANGE PIXELS, given where its input reaches.
 *
 * The contract every arm has to satisfy: outside the returned rect, the operation's output equals its
 * input. That is what lets a tiled renderer drop the operation from a tile's key entirely.
 */
export function planOpBounds(
  op: PlanOp,
  inputBounds: PixelRect,
  extent: Extent2D,
  hooks?: PlanLocalityHooks,
): PixelRect {
  const full = wholeExtent(extent);
  switch (op.op) {
    case "blur": {
      // A blur spreads ink OUTWARD by exactly as far as it reads inward, and changes nothing beyond
      // that — outside `input + support` it is convolving transparent against transparent.
      const s = blurSupport(op.radius, op.passes ?? 3);
      if (!Number.isFinite(s)) return full;
      return intersectRect(inflateRect(inputBounds, Math.ceil(s)), full);
    }
    // A crop changes the surface's EXTENT, so "outside this rect the output equals the input" is not
    // even well formed — every pixel moves. Whole extent.
    case "crop":
    case "resample":
    case "transform":
      return full;
    case "operator": {
      // A pinned result replaces the input wherever the asset covers, and the plan does not know the
      // asset's extent without resolving it. Whole extent.
      if (op.materialized) return full;
      const b = hooks?.bounds?.(op);
      if (!b || b === "global") return full;
      if (b === "input") {
        // "Wherever my input has content, plus my own support" — the honest answer for every filter
        // and every adjustment. The implementation cannot compute it because it cannot see its input's
        // placement; the plan can. Same arithmetic as the `blur` arm above, which is the point.
        const s = hooks?.support?.(op) ?? "global";
        if (s === "global" || !Number.isFinite(s)) return full;
        return intersectRect(inflateRect(inputBounds, Math.ceil(s)), full);
      }
      return intersectRect(b, full);
    }
  }
}

// ── the region-scoped digest: one tile's identity, not the document's ─────────────────────────────

/**
 * Memo for whatever is expensive to identify and constant across the tiles of ONE render.
 *
 * A live editing buffer's identity is its samples, and hashing a 2048x2048 float layer is 64 MB of
 * work. Doing that once per TILE instead of once per RENDER would make the per-tile key cost more than
 * the render it saves, so the buffers are hashed once and the answer is reused. Scoped to one render
 * pass by construction: the caller allocates it and drops it, so a mutated buffer can never be
 * identified by a stale hash.
 */
export type PlanDigestMemo = Map<Surface2D, string>;

export interface RegionDigestOptions {
  extent: Extent2D;
  hooks?: PlanLocalityHooks;
  memo?: PlanDigestMemo;
  /**
   * Node bounds, memoized for one render.
   *
   * `planNodeBounds` recurses into its input, and `regionDigestInput` asks for it at every level of a
   * chain — so a Paint layer with 200 chained strokes computes bounds O(n^2) times per tile, each one
   * asking the resolver. With a document of any real size that analysis costs more than the render it
   * saves. Bounds do not depend on the roi, so one answer per node per render is all that is needed.
   */
  bounds?: Map<PlanNode, PixelRect>;
}

/**
 * THE IDENTITY OF ONE REGION OF A PLAN — the cache key's content half, pruned to what can reach it.
 *
 * `planNodeDigest` answers "what is this whole document", which is the right question for a whole
 * render and the wrong one for a tile: it changes when anything anywhere changes, so every tile misses
 * on every edit. This answers "what, of this document, can affect these pixels", and two plans that
 * agree on it render `roi` identically.
 *
 * The pruning is by BOUNDS and the recursion carries the region-of-interest DOWN, inflating it by each
 * operation's read support as it descends — the same composition `planSupport` sums going up. A subtree
 * that cannot reach the roi digests to a marker naming only its id; an operation that cannot write into
 * the roi digests as identity, and its input is then asked for the UNINFLATED roi, because an operation
 * that changes nothing there also reads nothing that matters there.
 */
export function planNodeDigestForRegion(node: PlanNode, roi: PixelRect, options: RegionDigestOptions): string {
  return digest(regionDigestInput(node, roi, options));
}

/** The whole plan's identity for one region — node tree, extent, target and background. */
export function planDigestForRegion(
  plan: CompositionPlan2D,
  roi: PixelRect,
  hooks?: PlanLocalityHooks,
  memo?: PlanDigestMemo,
  bounds?: Map<PlanNode, PixelRect>,
): string {
  return digest({
    // NO `plan.id`, and no node ids anywhere below. A region digest is an identity for PIXELS, not for
    // documents: two plans that describe the same picture in this region render the same bytes, and a
    // key that separated them would be refusing a legitimate hit.
    //
    // It is also the difference between working and not. `addStroke` RETARGETS the stack slot at the
    // new stroke node, so the PlanLayer's id changes on every commit — measured: with ids in the key,
    // committing one 40x40 stroke recomputed all 64 tiles of a 2048x2048 document, which is the exact
    // whole-document coupling this function exists to remove. Nothing in `evalNode` reads an id except
    // to attribute a degradation in the report.
    extent: plan.extent,
    target: plan.target,
    // The plan's own background is composited under every layer, so it is part of every tile's
    // identity. `planNodeDigest(plan.root)` — what the tile cache used to key on — does not carry it,
    // which meant changing a document's background colour served the old colour back from cache.
    background: plan.background,
    root: regionDigestInput(plan.root, roi, { extent: plan.extent, hooks, memo, bounds }),
  });
}

/** One canonical "nothing reaches here" token, so two unreachable subtrees are the same fact. */
const OUTSIDE = "\u0000outside";

function samplesIdentity(surface: Surface2D, memo?: PlanDigestMemo): string {
  const hit = memo?.get(surface);
  if (hit !== undefined) return hit;
  const d = digest(surface.data);
  memo?.set(surface, d);
  return d;
}

/** `planLayerBounds` over the render's bounds memo. Same rule, including the empty-mask carve-out. */
function layerBoundsOf(layer: PlanLayer, o: RegionDigestOptions): PixelRect {
  if (layer.visible === false || layer.opacity <= 0) return EMPTY_RECT;
  const content = boundsOf(layer.content, o);
  if (!layer.mask) return content;
  const mask = boundsOf(layer.mask, o);
  return isEmptyRect(mask) ? content : intersectRect(content, mask);
}

function boundsOf(node: PlanNode, o: RegionDigestOptions): PixelRect {
  const hit = o.bounds?.get(node);
  if (hit) return hit;
  const b = planNodeBounds(node, o.extent, o.hooks);
  o.bounds?.set(node, b);
  return b;
}

function regionDigestInput(node: PlanNode, roi: PixelRect, o: RegionDigestOptions): unknown {
  const full = wholeExtent(o.extent);
  const bounds = boundsOf(node, o);
  // OUTSIDE. The node cannot put a sample anywhere in `roi`, so nothing about it — not its content,
  // not its parameters, not its kind and NOT ITS ID — can change these pixels. The id is deliberately
  // dropped: a marker carrying it would make "there is a node here that does nothing" different from
  // "there is a different node here that does nothing", and those two documents render this region
  // identically. Keeping the id looks conservative and is merely pessimistic.
  if (isEmptyRect(intersectRect(bounds, roi))) return OUTSIDE;

  switch (node.kind) {
    case "surface":
      return {
        kind: "surface",
        offset: node.offset,
        image: node.image,
        contentDigest: node.contentDigest,
        samples: node.contentDigest || !node.surface ? undefined : samplesIdentity(node.surface, o.memo),
        descriptor: node.surface?.descriptor,
      };
    case "scene":
      return { kind: "scene", scene: sceneDigest(node.scene) };
    case "paint":
      return { kind: "paint", paint: node.paint };
    case "renderable":
      return { kind: "renderable", ref: node.ref, rect: node.rect };
    case "backdrop":
      return { kind: "backdrop" };
    case "empty":
      return { kind: "empty" };

    case "effect": {
      const inputBounds = boundsOf(node.input, o);
      const write = planOpBounds(node.operation, inputBounds, o.extent, o.hooks);
      if (isEmptyRect(intersectRect(write, roi))) {
        // The operation is the IDENTITY over this roi: by the `bounds` contract its output equals its
        // input at every pixel here. So the node COLLAPSES — it digests as its input, with no wrapper
        // and no id, because a document with this node and a document without it produce the same
        // pixels here and must therefore produce the same key.
        //
        // Wrapping it in a marker instead was the first attempt and it does not work: ADDING a stroke
        // adds a node, so a marker-shaped tree still changes shape and every tile still misses. That
        // is the entire bug this file exists to fix, reintroduced one level down.
        //
        // The input is asked for the roi UNINFLATED, because a halo only exists to feed an operation
        // that is going to write something.
        return regionDigestInput(node.input, roi, o);
      }
      const support = planOpSupport(node.operation, o.hooks?.support);
      const inner =
        support === "global" || !Number.isFinite(support)
          ? full
          : intersectRect(inflateRect(roi, Math.ceil(support)), full);
      return {
        kind: "effect",
        operation: node.operation,
        // The implementation policy would select. A document names `blur`; whether that is the box
        // approximation or the true Gaussian is chosen at run time and changes the pixels, so a key
        // that omitted it would serve one render's output to the other.
        implementation:
          node.operation.op === "operator" ? o.hooks?.identity?.(node.operation) : undefined,
        input: regionDigestInput(node.input, inner, o),
      };
    }

    case "stack": {
      // A layer with no coverage here composites nothing here, and compositing nothing is the identity
      // for every blend mode at every opacity. So an out-of-roi layer normally DISAPPEARS from the
      // key — not "appears as a placeholder", which would make adding a layer somewhere else in the
      // document change this tile again.
      //
      // Unless the stack clips. `clipToPrevious` reads the alpha of the layer BELOW, so a layer that
      // draws nothing here is still not the same as a layer that is not there: absent, the clip binds
      // to whatever is under it instead, and the clipped layer above stops being masked to zero. In a
      // clipping stack the position is load-bearing, so an out-of-roi layer keeps a bare positional
      // marker — no id, because only its POSITION matters, not which layer it was.
      const clips = node.layers.some((l) => l.clipToPrevious === true);
      const layers: unknown[] = [];
      for (const l of node.layers) {
        if (isEmptyRect(intersectRect(layerBoundsOf(l, o), roi))) {
          if (clips) layers.push(OUTSIDE);
          continue;
        }
        layers.push({
          blend: l.blend,
          opacity: l.opacity,
          clipToPrevious: l.clipToPrevious,
          visible: l.visible,
          erase: l.erase,
          content: regionDigestInput(l.content, roi, o),
          mask: l.mask ? regionDigestInput(l.mask, roi, o) : undefined,
        });
      }
      return { kind: "stack", isolate: node.isolate, background: node.background, layers };
    }
  }
}
