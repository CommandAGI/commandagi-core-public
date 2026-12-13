/**
 * THE 2D RUNTIME — region-based execution, caches, and the report every render owes its caller.
 *
 * Two things live here and nowhere else.
 *
 * **The request shape.** The fundamental question is
 *
 *     render(region, scale, target, policy)
 *
 * and never "give me the complete width x height x 4 buffer again". A one-pixel edit in a gigapixel
 * document must not allocate or recompute a full frame, and it cannot avoid doing so if the only
 * request the runtime accepts is a whole one.
 *
 * **The report.** Every render returns one, and it names what the backend could not do. Silently
 * collapsing a gradient to one stop, replacing a glyph with a box, dropping a mask, rasterizing a
 * vector, substituting a font — each of those happened somewhere in this repo before this file
 * existed, and each was invisible. A degradation that is not reported is a lie.
 */

import type { BlendMode } from "../color/blend.js";
import type { Rgba } from "../color/css.js";
import { combineDigests, digest } from "../digest.js";
import {
  alignToTiles,
  inflateRect,
  intersectRect,
  isEmptyRect,
  rectArea,
  rectKey,
  rectOfSize,
  scaleRect,
  type PixelRect,
} from "../image/region.js";
import {
  blitSurface,
  blurSurface,
  compositeSurface,
  cropSurface,
  fillSurface,
  intersectMask,
  resampleSurface,
  type ResampleFilter,
} from "../image/ops.js";
import {
  cloneSurface,
  createSurface,
  defaultDescriptor,
  descriptorKey,
  getSample,
  setSample,
  withExtent,
  type Sample,
  type Surface2D,
  type SurfaceDescriptor,
} from "../image/surface.js";
import type { FontIdentity } from "../text/types.js";
import type { ColorSpace } from "../color/space.js";
import type { SampleFormat } from "../image/surface.js";
import {
  planDependencies,
  planDigestForRegion,
  planLayerBounds,
  planNodeBounds,
  planNodeDigest,
  planOpBounds,
  planSupport,
  readsBackdrop,
  type CompositionPlan2D,
  type PlanDigestMemo,
  type PlanLocalityHooks,
  type PlanNode,
  type PlanOp,
  type PlanOpOperator,
} from "./composition.js";
import type { OperatorRunContext } from "../operators/index.js";
import { applyPoint, invert, type Mat2D } from "./geometry.js";
import { makePaintSampler } from "./paint.js";
import type { ImageRef, Paint, RenderableRef, Scene2D } from "./scene.js";

// ── policy ────────────────────────────────────────────────────────────────────────────────────────

export interface RenderPolicy {
  /** `draft` may use mips and cheaper filters; `final` may not. */
  quality: "draft" | "preview" | "final";
  /** Soft deadline. A backend that cannot meet it degrades and REPORTS, or refuses. */
  deadlineMs?: number;
  /** Memory ceiling for intermediates. Exceeding it is a refusal, not a swap-thrash. */
  maxBytes?: number;
  /** When false, a backend must REFUSE rather than approximate. A print export sets this. */
  allowApproximation: boolean;
  /** Whether an operator may run off-machine. Data locality, not performance. */
  allowRemote: boolean;
  /** Whether a learned implementation may be selected. */
  allowLearned: boolean;
  determinism: "required" | "preferred" | "any";
  /** Force a backend by id, instead of letting policy choose. */
  preferBackend?: string;
}

export const DRAFT_POLICY: RenderPolicy = {
  quality: "draft",
  allowApproximation: true,
  allowRemote: false,
  allowLearned: false,
  determinism: "any",
};

/**
 * A high-quality LOCAL render.
 *
 * `allowRemote` and `allowLearned` are FALSE, and that is a correction rather than a preference:
 * they used to be true, which made "render this at final quality" silently authorize network egress,
 * vendor cost and model execution. Those are independent permissions — a print export wants accuracy,
 * not a licence to send the user's document to a third party — and a default that grants them is one
 * nobody chose. A caller that wants them says so, which is what `FINAL_REMOTE_POLICY` is for.
 */
export const FINAL_POLICY: RenderPolicy = {
  quality: "final",
  allowApproximation: false,
  allowRemote: false,
  allowLearned: false,
  determinism: "preferred",
};

/** Final quality WITH remote and learned execution explicitly permitted. Naming it is the point. */
export const FINAL_REMOTE_POLICY: RenderPolicy = {
  ...FINAL_POLICY,
  allowRemote: true,
  allowLearned: true,
};

// ── request and report ────────────────────────────────────────────────────────────────────────────

export interface RenderRequest {
  /** The region of COMPOSITION space to render, in composition units. */
  region: PixelRect;
  /** Output pixels per composition unit. */
  scale: number;
  /** Sample format / colour space / alpha convention / tiling wanted back. Extent is derived. */
  target: SurfaceDescriptor;
  policy: RenderPolicy;
  signal?: AbortSignal;
}

export type DegradationSeverity = "info" | "approximation" | "substitution" | "dropped" | "refused";

export interface Degradation {
  /** A stable code, so a consumer can react to a class rather than parse prose. */
  code: string;
  detail: string;
  severity: DegradationSeverity;
  nodeId?: string;
}

export interface RenderReport {
  backend: string;
  backendVersion: string;
  /** The digest of everything that went in — the cache key, exposed. */
  inputDigest: string;
  region: PixelRect;
  scale: number;
  descriptor: SurfaceDescriptor;
  /** Faces actually used, with digests. */
  fonts: FontIdentity[];
  /** Asset digests actually read. */
  assets: string[];
  /** Operator implementations actually selected, as `operator@implementation`. */
  operators: string[];
  degradations: Degradation[];
  cache: { hits: number; misses: number; bytes: number };
  /**
   * What a TILED render actually did. Present only for one, because a whole render has no tiles and a
   * field that is always zero teaches a reader nothing.
   *
   * `pixelsEvaluated` counts COMPOSITION pixels the runtime had to compute — every recomputed tile
   * INCLUDING the halo it was inflated by, which is the honest number: a 64x64 tile under a blur(6)
   * costs more than 4096 pixels and a report that said 4096 would be understating the work by 60%.
   * `pixelsRequested` is the region the caller asked for, so the ratio is the whole claim this
   * machinery makes.
   */
  tiles?: {
    total: number;
    recomputed: number;
    reused: number;
    pixelsRequested: number;
    pixelsEvaluated: number;
  };
  timings: { totalMs: number; rasterMs?: number; compositeMs?: number; operatorMs?: number };
  /** True only when the same inputs are guaranteed to give the same output bytes. */
  deterministic: boolean;
}

export interface RenderResult {
  /** Present for a raster target. */
  surface?: Surface2D;
  /** Present for a vector target — SVG source, a PDF content stream, a PPTX shape tree. */
  vector?: string;
  report: RenderReport;
}

export function emptyReport(backend: string, version: string, request: RenderRequest, inputDigest: string): RenderReport {
  return {
    backend,
    backendVersion: version,
    inputDigest,
    region: request.region,
    scale: request.scale,
    descriptor: request.target,
    fonts: [],
    assets: [],
    operators: [],
    degradations: [],
    cache: { hits: 0, misses: 0, bytes: 0 },
    timings: { totalMs: 0 },
    deterministic: true,
  };
}

/** Merge a sub-render's report into a parent's. Degradations never disappear on the way up. */
export function mergeReport(into: RenderReport, from: RenderReport): void {
  into.degradations.push(...from.degradations);
  into.fonts.push(...from.fonts.filter((f) => !into.fonts.some((g) => g.digest === f.digest && g.family === f.family)));
  for (const a of from.assets) if (!into.assets.includes(a)) into.assets.push(a);
  for (const o of from.operators) if (!into.operators.includes(o)) into.operators.push(o);
  into.cache.hits += from.cache.hits;
  into.cache.misses += from.cache.misses;
  into.cache.bytes += from.cache.bytes;
  into.deterministic &&= from.deterministic;
}

// ── backends ──────────────────────────────────────────────────────────────────────────────────────

export type ScenePrimitive = "path" | "image" | "text" | "group" | "renderable";

/**
 * What a backend CAN do, declared rather than discovered. Backend selection is policy over these, and a
 * request that needs something the chosen backend lacks produces a degradation with a name.
 */
export interface BackendCapabilities {
  id: string;
  version: string;
  primitives: ScenePrimitive[];
  blendModes: BlendMode[];
  colorSpaces: ColorSpace[];
  sampleFormats: SampleFormat[];
  /** How text is emitted. `layout-plan` means it draws the plan's glyphs where the plan puts them;
   *  `native-editable` means it re-lays out in the target application and the drift is REPORTED;
   *  `outlines` means it converts to filled paths, preserving appearance and losing editability. */
  text: "layout-plan" | "native-editable" | "outlines";
  /** True when the backend draws real glyph SHAPES. False means it honours the layout plan's positions
   *  and metrics but cannot draw the outlines — a deliberately simplified renderer, which must say so
   *  on every render rather than letting a caller mistake it for a fidelity path. */
  glyphOutlines: boolean;
  /** Effect kinds it implements natively. Anything else is a degradation or a CPU fallback. */
  effects: string[];
  maxDimension: number;
  tiling: boolean;
  /** True when identical inputs give identical output bytes. A GPU backend is usually false. */
  deterministic: boolean;
  /** True when vector content stays vector in the output (SVG, PDF). */
  preservesVector: boolean;
  /** True when the output is re-editable in its target application (PPTX shapes, SVG groups). */
  preservesEditability: boolean;
  /** Runtime requirements — `dom`, `offscreen-canvas`, `webgpu`, `node`. */
  requires: string[];
}

/** Resolves everything a scene or plan REFERS to but does not contain. */
export interface ResourceResolver {
  /** Pixels for an image reference, or null when it cannot be resolved (a reported degradation). */
  image(ref: ImageRef): Surface2D | null;
  /** A referenced document's scene, for live cross-document composition. */
  renderable?(ref: RenderableRef): Scene2D | Surface2D | null;
  /**
   * RESOLVE an operator to an immutable decision — what would run, under what identity — WITHOUT
   * running it, and then run exactly that.
   *
   * This replaces a pair of methods that asked the same question twice: one for the cache key before
   * the render, one to execute during it. Two calls can disagree — the second is free to select a
   * different implementation than the first reported — and a key that names an implementation other
   * than the one that produced the pixels is worse than no key at all. One decision, used for both.
   *
   * A renderer has NO authority to produce `invoke-generative`. An operator whose result cannot be
   * re-derived (`requiresMaterialization`) is REFUSED here and materialized by an authoring path,
   * which is the whole content of "reopening a document may not re-run a model".
   */
  resolveOperator?(
    operator: string,
    params: Record<string, unknown>,
    descriptor: SurfaceDescriptor,
    policy: RenderPolicy,
  ): OperatorDecision;
}

/**
 * What a RENDER may do with an operator. Three outcomes, and inventing pixels is not among them.
 *
 * `invoke-generative` is deliberately absent: a render that could produce it would be a render that
 * can run a model, which is exactly the invariant `requiresMaterialization` exists to hold. Authoring
 * reaches that path through `operators/generative.ts`, which takes an explicit policy that permits it;
 * rendering reads the result.
 */
export type OperatorDecision =
  | {
      kind: "execute-derived";
      /** `id@version#artifactDigest` — the SAME string that goes in the cache key. */
      identity: string;
      implementation: string;
      deterministic: boolean;
      /**
       * How far outside an output pixel the chosen implementation reads, in INPUT pixels — the
       * implementation's own `support(params)`, surfaced here because plan analysis happens before any
       * registry is in scope. `"global"` forces whole-extent evaluation of the subtree.
       */
      support: number | "global";
      /**
       * WHERE the chosen implementation may change pixels, in COMPOSITION coordinates —
       * `OperatorImplementation.bounds(params)`, surfaced for the same reason `support` is.
       *
       * OPTIONAL, and absent means `"global"`: an operator that has not declared a footprint is
       * assumed to repaint everything. That costs a cache miss and can never make a wrong picture,
       * which is the same asymmetry `support` runs on.
       */
      bounds?: PixelRect | "global" | "input";
      /** Run the implementation this decision already chose. Not "select and run" — select is done. */
      run(input: Surface2D, context: OperatorRunContext): Surface2D;
    }
  | { kind: "refuse"; code: string; detail: string };

export interface Backend {
  readonly capabilities: BackendCapabilities;
  /** Rasterize (or emit) a scene for one region at one scale. */
  render(scene: Scene2D, request: RenderRequest, resolver: ResourceResolver): RenderResult;
}

/** A registry of backends, chosen by policy rather than by whoever imported first. */
export class BackendRegistry {
  private readonly backends = new Map<string, Backend>();

  register(backend: Backend): this {
    this.backends.set(backend.capabilities.id, backend);
    return this;
  }

  get(id: string): Backend | null {
    return this.backends.get(id) ?? null;
  }

  list(): Backend[] {
    return [...this.backends.values()];
  }

  /**
   * Pick a backend for a request. Explicit `preferBackend` wins; otherwise the first backend whose
   * declared capabilities satisfy the request. Returns the reasons every rejected backend was
   * rejected, so "why did this render on the slow path" has an answer.
   */
  select(
    request: RenderRequest,
    needs: { primitives?: ScenePrimitive[]; effects?: string[]; available?: string[] } = {},
  ): { backend: Backend | null; rejected: Array<{ id: string; reason: string }> } {
    const rejected: Array<{ id: string; reason: string }> = [];
    const available = new Set(needs.available ?? []);

    // PREFERENCE IS A TIE-BREAK, NOT A PERMISSION. `preferBackend` used to return here before any
    // check ran, so "prefer" meant "use even when invalid" — a preferred backend missing a required
    // runtime, unable to hold the requested sample format, or nondeterministic under
    // `determinism: "required"` was selected anyway, and the request's own constraints were simply
    // not consulted. A preference orders the candidates that PASS; it does not create one.
    const ordered = [...this.backends.values()];
    if (request.policy.preferBackend) {
      const i = ordered.findIndex((b) => b.capabilities.id === request.policy.preferBackend);
      if (i > 0) ordered.unshift(...ordered.splice(i, 1));
      else if (i < 0) rejected.push({ id: request.policy.preferBackend, reason: "not registered" });
    }

    for (const backend of ordered) {
      const c = backend.capabilities;
      const missingRuntime = c.requires.filter((r) => !available.has(r));
      if (missingRuntime.length) {
        rejected.push({ id: c.id, reason: `requires ${missingRuntime.join(", ")}` });
        continue;
      }
      if (request.policy.determinism === "required" && !c.deterministic) {
        rejected.push({ id: c.id, reason: "not deterministic" });
        continue;
      }
      if (!c.sampleFormats.includes(request.target.sampleFormat)) {
        rejected.push({ id: c.id, reason: `cannot write ${request.target.sampleFormat}` });
        continue;
      }
      if (!c.colorSpaces.includes(request.target.colorSpace)) {
        rejected.push({ id: c.id, reason: `cannot write ${request.target.colorSpace}` });
        continue;
      }
      const missingPrimitives = (needs.primitives ?? []).filter((p) => !c.primitives.includes(p));
      if (missingPrimitives.length) {
        rejected.push({ id: c.id, reason: `no ${missingPrimitives.join(", ")}` });
        continue;
      }
      const missingEffects = (needs.effects ?? []).filter((e) => !c.effects.includes(e));
      if (missingEffects.length && !request.policy.allowApproximation) {
        rejected.push({ id: c.id, reason: `no ${missingEffects.join(", ")} and approximation is not allowed` });
        continue;
      }
      return { backend, rejected };
    }
    return { backend: null, rejected };
  }
}

// ── tile cache ────────────────────────────────────────────────────────────────────────────────────

export interface CacheKeyParts {
  /** The digest of the plan node or scene being rendered. */
  content: string;
  region: PixelRect;
  scale: number;
  descriptor: SurfaceDescriptor;
  backend: string;
  /** Font, asset, model and operator digests that participate. */
  dependencies: string[];
  /** Anything in the policy that changes the OUTPUT (quality, not deadline). */
  policy: string;
}

export function cacheKey(parts: CacheKeyParts): string {
  return combineDigests(
    parts.content,
    rectKey(parts.region),
    String(parts.scale),
    descriptorKey(parts.descriptor),
    parts.backend,
    digest(parts.dependencies.slice().sort()),
    parts.policy,
  );
}

/** The part of a policy that changes output. A deadline does not; a quality level does. */
export function policyKey(p: RenderPolicy): string {
  return [p.quality, p.allowApproximation, p.allowRemote, p.allowLearned, p.determinism].join("|");
}

interface CacheEntry {
  surface: Surface2D;
  bytes: number;
  lastUsed: number;
}

/**
 * A bounded, content-addressed surface cache. LRU by byte budget, not by entry count — one gigapixel
 * tile and ten thousand thumbnails are not the same thing and an entry-count budget prices them as if
 * they were.
 */
export class SurfaceCache {
  private readonly entries = new Map<string, CacheEntry>();
  private clock = 0;
  private bytes = 0;
  hits = 0;
  misses = 0;

  constructor(public maxBytes = 256 * 1024 * 1024) {}

  get(key: string): Surface2D | null {
    const e = this.entries.get(key);
    if (!e) {
      this.misses++;
      return null;
    }
    e.lastUsed = ++this.clock;
    this.hits++;
    return e.surface;
  }

  set(key: string, surface: Surface2D): void {
    const bytes = surface.data.byteLength;
    if (bytes > this.maxBytes) return; // never evict everything for one entry
    const existing = this.entries.get(key);
    if (existing) this.bytes -= existing.bytes;
    this.entries.set(key, { surface, bytes, lastUsed: ++this.clock });
    this.bytes += bytes;
    this.evict();
  }

  /** Drop every entry whose key mentions `contentDigest` — how a dirty node invalidates its tiles. */
  invalidate(predicate: (key: string) => boolean): number {
    let n = 0;
    for (const [key, entry] of this.entries) {
      if (!predicate(key)) continue;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
      n++;
    }
    return n;
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  get byteLength(): number {
    return this.bytes;
  }

  get size(): number {
    return this.entries.size;
  }

  private evict(): void {
    if (this.bytes <= this.maxBytes) return;
    const order = [...this.entries.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [key, entry] of order) {
      if (this.bytes <= this.maxBytes) break;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }
}

// ── composition execution ─────────────────────────────────────────────────────────────────────────

export interface ExecuteContext {
  resolver: ResourceResolver;
  /** Rasterizes a `scene` plan node. Supplied by whichever backend the caller selected. */
  rasterizeScene: (scene: Scene2D, request: RenderRequest) => RenderResult;
  cache?: SurfaceCache;
  /** Extra digests a caller wants in the cache key, BEYOND the ones the runtime derives itself. */
  dependencies?: string[];
  /**
   * Resampled copies of source surfaces, shared across the tiles of ONE tiled render.
   *
   * `placeSource` resamples a source to the render scale, and it did so per TILE: a fit-to-window
   * preview of a 4096x4096 layer resampled all 16 megapixels once for every one of its 256 tiles.
   * That is 256x the necessary work, and it is invisible in a per-tile profile because each tile
   * looks reasonable on its own.
   *
   * Keyed by the source surface OBJECT, so it can only ever answer for the exact buffer it was given.
   * `renderPlanTiled` allocates one per call and drops it, which is what makes a mutated buffer
   * impossible to serve from: the memo does not outlive the render that filled it.
   */
  scaledSources?: Map<Surface2D, Map<number, Surface2D>>;
  /**
   * Locality already resolved for this pass — read reach, write reach and implementation identity.
   *
   * A tiled render calls `executePlan` once per tile, and each call otherwise re-resolves every
   * operator in the plan (building a probe surface each time) to answer questions whose answers cannot
   * have changed between tiles. Sharing the memo is the same ONE-DECISION rule the resolver was built
   * around, applied across the pass instead of within a call.
   */
  locality?: PlanLocalityHooks;
}

/**
 * Everything a plan's OUTPUT depends on that its own digest does not already carry.
 *
 * A plan digest covers the document: node structure, parameters, live samples, and — through a
 * `TextLayoutPlan`'s digest — the fonts and the metrics provider. What it cannot carry is anything
 * chosen at RUN time:
 *
 *   - the asset bytes behind an `ImageRef`, which the resolver fetches;
 *   - the source document behind a `RenderableRef`;
 *   - **the operator IMPLEMENTATION**, which policy selects from a registry the plan never sees.
 *
 * All three go in the key here, so that swapping a model, editing a referenced artboard or replacing
 * an asset invalidates the tiles that were drawn with the old one.
 */
export function planDependencyDigests(
  plan: CompositionPlan2D,
  resolver: ResourceResolver,
  policy: RenderPolicy,
): { dependencies: string[]; degradations: Degradation[]; cacheable: boolean } {
  const { images, renderables, operators } = planDependencies(plan);
  const dependencies: string[] = [];
  const degradations: Degradation[] = [];
  // An INCOMPLETE key is not a weaker key, it is a WRONG one: it says two renders are the same when
  // the runtime has just admitted it cannot tell. Anything the key cannot name makes this plan
  // uncacheable, which costs recomputation; caching under it costs serving pixels that no longer
  // describe the document, forever, with no symptom.
  let cacheable = true;

  for (const image of images) {
    dependencies.push(`image:${image.id}#${image.digest ?? "no-digest"}`);
    if (!image.digest) {
      cacheable = false;
      degradations.push({
        code: "asset-digest-missing",
        detail: `image ${image.id} carries no content digest, so this render cannot be cached — a change to those bytes could not invalidate it`,
        severity: "info",
      });
    }
  }
  for (const ref of renderables) {
    dependencies.push(`doc:${ref.locator}#${ref.view ?? ""}#${ref.digest ?? "no-digest"}`);
    if (!ref.digest) {
      cacheable = false;
      degradations.push({
        code: "reference-digest-missing",
        detail: `${ref.locator} is referenced without a content digest, so this render cannot be cached — editing the source could not invalidate it`,
        severity: "info",
      });
    }
  }
  // The operator's identity comes from the SAME decision that will execute it, probed with the
  // operator's real parameters and the plan's own target descriptor. The previous probe passed empty
  // parameters and a 1x1 surface, so an implementation selected by parameter range or sample format
  // was named wrongly in the key and then chosen correctly during the render.
  for (const { operator, params } of operators) {
    const decision = resolver.resolveOperator?.(operator, params, plan.target, policy);
    if (decision?.kind === "execute-derived") {
      dependencies.push(`op:${operator}@${decision.identity}`);
      continue;
    }
    cacheable = false;
    dependencies.push(`op:${operator}@unknown`);
    degradations.push({
      code: "operator-identity-unknown",
      detail:
        decision?.kind === "refuse"
          ? `"${operator}" resolves to ${decision.code}: ${decision.detail}`
          : `the resolver cannot say which implementation of "${operator}" it would select, so this render cannot be cached`,
      severity: "info",
    });
  }
  return { dependencies, degradations, cacheable };
}

/**
 * Execute a composition plan for one region at one scale.
 *
 * This function is what deleted Photo's and Paint's stack walkers. The order of operations, once:
 *
 *   for each layer, bottom to top:
 *     skip if hidden or zero-opacity
 *     produce its own pixels (recursively for a nested stack; from the BACKDROP for an adjustment)
 *     build its effective mask = its own mask INTERSECTED with the clip source's alpha
 *     composite onto the backdrop with its blend mode and opacity
 */
/**
 * HOW FAR OUTSIDE `request.region` this plan must be evaluated, and why.
 *
 * Public because a tiling caller needs the same answer to size its own work, and because "why did my
 * 64x64 tile cost a whole-image render" must have an answer that is not "read the code".
 */
export function planWorkRegion(
  plan: CompositionPlan2D,
  region: PixelRect,
  resolver: ResourceResolver,
  policy: RenderPolicy,
  /** Already-memoized locality, when the caller has some. Saves re-resolving every operator per tile. */
  hooks?: PlanLocalityHooks,
): { region: PixelRect; support: number; whole: boolean } {
  const full = rectOfSize(plan.extent.width, plan.extent.height);
  const support = planSupport(plan.root, hooks?.support ?? ((op) => operatorSupportOf(op, resolver, policy)));
  if (!Number.isFinite(support)) return { region: full, support: Infinity, whole: true };
  if (support <= 0) return { region, support: 0, whole: rectsEqual(region, full) };
  const grown = intersectRect(
    {
      x0: region.x0 - Math.ceil(support),
      y0: region.y0 - Math.ceil(support),
      x1: region.x1 + Math.ceil(support),
      y1: region.y1 + Math.ceil(support),
    },
    full,
  );
  return { region: grown, support, whole: rectsEqual(grown, full) };
}

const rectsEqual = (a: PixelRect, b: PixelRect): boolean =>
  a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;

/**
 * Ask the resolver how far one `{ op: "operator" }` node reads.
 *
 * A MATERIALIZED result is pinned pixels, so it reads nothing. Anything the resolver will not decide —
 * no resolver, a refusal, an unavailable implementation — is `"global"`, because "we cannot say how far
 * this reads" and "it reads everything" must behave identically. Guessing smaller is a seam that
 * appears only at tile boundaries and only for some parameters, which is the least debuggable class of
 * rendering bug there is.
 */
function operatorSupportOf(
  op: PlanOpOperator,
  resolver: ResourceResolver,
  policy: RenderPolicy,
): number | "global" {
  if (op.materialized) return 0;
  if (!resolver.resolveOperator) return "global";
  // A 1x1 probe: `support` is declared from PARAMS, never from the input, so the descriptor here only
  // has to be well formed. Selection itself sees the real descriptor at execution time.
  const decision = resolver.resolveOperator(op.operator, op.params, defaultDescriptor(1, 1), policy);
  return decision.kind === "execute-derived" ? decision.support : "global";
}

export function executePlan(
  plan: CompositionPlan2D,
  request: RenderRequest,
  ctx: ExecuteContext,
): RenderResult {
  const started = now();
  const region = intersectRect(request.region, rectOfSize(plan.extent.width, plan.extent.height));
  const outRect = scaleRect(region, request.scale);
  const descriptor = withExtent(
    request.target,
    Math.max(0, outRect.x1 - outRect.x0),
    Math.max(0, outRect.y1 - outRect.y0),
  );
  const derived = planDependencyDigests(plan, ctx.resolver, request.policy);
  const report = emptyReport(
    "commandagi/composition",
    "1",
    request,
    cacheKey({
      content: planNodeDigest(plan.root),
      region,
      scale: request.scale,
      descriptor,
      backend: "commandagi/composition",
      dependencies: [...(ctx.dependencies ?? []), ...derived.dependencies],
      policy: policyKey(request.policy),
    }),
  );
  report.degradations.push(...derived.degradations);
  report.descriptor = descriptor;

  const out = createSurface(descriptor);
  if (plan.background) fillSurface(out, plan.background as unknown as [number, number, number, number]);
  if (isEmptyRect(region)) {
    report.timings.totalMs = now() - started;
    return { surface: out, report };
  }

  // THE HALO. A region-limited render evaluates the tree over an INFLATED region and crops back,
  // because an operation with a neighbourhood — every blur — reads pixels outside the region it is
  // asked for. Rendering the region directly gives it nothing there and leaves a seam, measured at
  // 0.47 absolute error (of 1.0) across a tile boundary before this existed. A plan whose reach is
  // unbounded (or undeclared) evaluates whole, which costs the saving and keeps the picture.
  const hooks = ctx.locality ?? planLocalityHooks(ctx.resolver, request.policy);
  const work = planWorkRegion(plan, region, ctx.resolver, request.policy, hooks);
  const workRect = scaleRect(work.region, request.scale);
  const cropped = !rectsEqual(work.region, region);
  const workDescriptor = cropped
    ? withExtent(
        request.target,
        Math.max(0, workRect.x1 - workRect.x0),
        Math.max(0, workRect.y1 - workRect.y0),
      )
    : descriptor;
  if (cropped) {
    report.degradations.push({
      code: Number.isFinite(work.support) ? "region-expanded" : "plan-not-tileable",
      detail: Number.isFinite(work.support)
        ? `rendered ${rectKey(work.region)} and cropped to ${rectKey(region)}: the plan reaches ${work.support.toFixed(2)}px outside it`
        : `rendered the whole ${plan.extent.width}x${plan.extent.height} extent: the plan contains an operation whose reach is unbounded or undeclared`,
      severity: "info",
    });
  }

  const state: ExecState = {
    plan,
    request,
    ctx,
    report,
    descriptor: workDescriptor,
    region: work.region,
    hooks,
    bounds: new Map(),
  };
  const rendered = evalNode(plan.root, state, null);
  if (rendered) {
    const window = cropped
      ? cropSurface(rendered, {
          x0: outRect.x0 - workRect.x0,
          y0: outRect.y0 - workRect.y0,
          x1: outRect.x1 - workRect.x0,
          y1: outRect.y1 - workRect.y0,
        })
      : rendered;
    compositeSurface(out, window, { mode: "normal", opacity: 1 });
  }
  report.timings.totalMs = now() - started;
  return { surface: out, report };
}

interface ExecState {
  plan: CompositionPlan2D;
  request: RenderRequest;
  ctx: ExecuteContext;
  report: RenderReport;
  /** The descriptor every intermediate uses — one extent for the whole execution. */
  descriptor: SurfaceDescriptor;
  /** The composition-space region being rendered. */
  region: PixelRect;
  /**
   * Read reach, write reach and implementation identity, memoized for this execution.
   *
   * The WRITE reach is what lets the evaluator skip work rather than merely skip a cache miss: an
   * operation whose declared bounds miss the region being rendered is the identity there, by the
   * contract on `OperatorImplementation.bounds`, so running it computes the input again pixel for
   * pixel. Measured on Paint: a 2048x2048 document with 41 live stroke nodes ran all 41 strokes on
   * every one of its 64 tiles, so a tiled render cost nearly three times a whole one.
   */
  hooks: PlanLocalityHooks;
  bounds: Map<PlanNode, PixelRect>;
}

/** A node's bounds, memoized for this execution. */
function nodeBoundsIn(node: PlanNode, state: ExecState): PixelRect {
  const hit = state.bounds.get(node);
  if (hit) return hit;
  const b = planNodeBounds(node, state.plan.extent, state.hooks);
  state.bounds.set(node, b);
  return b;
}

/** Evaluate a plan node into a surface at the execution's working extent, or null for "nothing". */
function evalNode(node: PlanNode, state: ExecState, backdrop: Surface2D | null): Surface2D | null {
  switch (node.kind) {
    case "empty":
      return null;

    case "backdrop":
      return backdrop ? cloneSurface(backdrop) : createSurface(state.descriptor);

    case "surface": {
      // A surface node with NEITHER samples nor an image reference is an EMPTY layer, which is an
      // ordinary document state — a blank layer waiting to be painted on. It renders as transparent
      // rather than as nothing, because a stroke chained onto it needs a backdrop to paint into.
      if (!node.surface && !node.image) return createSurface(state.descriptor);
      const source = node.surface ?? (node.image ? state.ctx.resolver.image(node.image) : null);
      if (!source) {
        if (node.image) {
          state.report.degradations.push({
            code: "asset-unresolved",
            detail: `image ${node.image.id} could not be resolved`,
            severity: "dropped",
            nodeId: node.id,
          });
        }
        return null;
      }
      if (node.image?.digest && !state.report.assets.includes(node.image.digest))
        state.report.assets.push(node.image.digest);
      return placeSource(source, node.offset ?? { x: 0, y: 0 }, state);
    }

    case "paint":
      return paintSurface(node.paint, state);

    case "scene": {
      const sub = state.ctx.rasterizeScene(node.scene, {
        ...state.request,
        region: state.region,
        target: state.descriptor,
      });
      mergeReport(state.report, sub.report);
      return sub.surface ?? null;
    }

    case "renderable": {
      const resolved = state.ctx.resolver.renderable?.(node.ref) ?? null;
      if (!resolved) {
        state.report.degradations.push({
          code: "renderable-unresolved",
          detail: `${node.ref.locator}${node.ref.view ? `#${node.ref.view}` : ""} could not be resolved`,
          severity: "dropped",
          nodeId: node.id,
        });
        return null;
      }
      if (node.ref.digest && !state.report.assets.includes(node.ref.digest))
        state.report.assets.push(node.ref.digest);
      if (isSurface(resolved)) return placeSource(resolved, { x: 0, y: 0 }, state);
      const sub = state.ctx.rasterizeScene(resolved, {
        ...state.request,
        region: state.region,
        target: state.descriptor,
      });
      mergeReport(state.report, sub.report);
      return sub.surface ?? null;
    }

    case "effect": {
      const input = evalNode(node.input, state, backdrop);
      if (!input) return null;
      // THE OPERATION IS THE IDENTITY HERE. `bounds` declares where an operation may change a pixel;
      // outside it the output equals the input, so running it would recompute the input. This is the
      // execution-side half of what the cache key already does, and it is what makes a stroke chain
      // cheap per tile rather than merely cheap to invalidate: a tile runs the two strokes that touch
      // it, not the two hundred the layer holds.
      const write = planOpBounds(node.operation, nodeBoundsIn(node.input, state), state.plan.extent, state.hooks);
      if (isEmptyRect(intersectRect(write, state.region))) return input;
      return applyOperation(input, node.operation, state, node.id);
    }

    case "stack":
      return evalStack(node.layers, node.background, state);
  }
}

function evalStack(
  layers: readonly import("./composition.js").PlanLayer[],
  background: Rgba | undefined,
  state: ExecState,
): Surface2D {
  const out = createSurface(state.descriptor);
  if (background) fillSurface(out, background as unknown as [number, number, number, number]);
  /** The layer directly beneath the current one, for `clipToPrevious`. */
  let previous: Surface2D | null = null;
  // A layer with no coverage in this region composites nothing here, so it can be skipped outright.
  // NOT in a clipping stack, though: `clipToPrevious` reads the layer below, and a skipped layer would
  // leave `previous` pointing at the one beneath IT — so the clip would bind to different pixels and
  // the clipped layer above would stop being masked. The saving is not worth a different picture.
  const clips = layers.some((l) => l.clipToPrevious === true);

  for (const l of layers) {
    if (l.visible === false || l.opacity <= 0) continue;
    if (!clips && isEmptyRect(intersectRect(planLayerBounds(l, state.plan.extent, state.hooks), state.region)))
      continue;
    // An adjustment reads the backdrop; everything else produces its own pixels. `readsBackdrop` is
    // the whole test, and it stops at a nested stack boundary on purpose.
    const content = readsBackdrop(l.content) ? evalNode(l.content, state, out) : evalNode(l.content, state, null);
    if (!content) continue;

    const ownMask = l.mask ? evalNode(l.mask, state, null) : null;
    const mask = l.clipToPrevious
      ? intersectMask(ownMask, previous, state.descriptor)
      : ownMask;

    compositeSurface(out, content, {
      mode: l.blend,
      opacity: l.opacity,
      mask,
      op: l.erase ? "destination-out" : "source-over",
    });
    previous = content;
  }
  return out;
}

function isSurface(v: Scene2D | Surface2D): v is Surface2D {
  return (v as Surface2D).descriptor !== undefined && (v as Surface2D).data !== undefined;
}

/** Place a source surface into the execution's working extent, honouring region and scale. */
function placeSource(source: Surface2D, offset: { x: number; y: number }, state: ExecState): Surface2D {
  const out = createSurface(state.descriptor);
  const scale = state.request.scale;
  const scaled = scale === 1 ? source : scaledSource(source, state);
  blitSurface(
    out,
    scaled,
    Math.round(offset.x * scale) - state.region.x0 * scale,
    Math.round(offset.y * scale) - state.region.y0 * scale,
  );
  return out;
}

/**
 * The source resampled to the render scale, from the per-render memo when there is one.
 *
 * The memo is an OPTIMIZATION and never a correctness input: the pixels are the same either way, and
 * an absent memo just means resampling again. What it removes is the per-tile repetition — see
 * `ExecuteContext.scaledSources`.
 */
function scaledSource(source: Surface2D, state: ExecState): Surface2D {
  const scale = state.request.scale;
  const filter: ResampleFilter = state.request.policy.quality === "final" ? "bilinear" : "box";
  const width = Math.max(1, Math.round(source.descriptor.extent.width * scale));
  const height = Math.max(1, Math.round(source.descriptor.extent.height * scale));
  const memo = state.ctx.scaledSources;
  if (!memo) return resampleSurface(source, width, height, filter);
  // The filter is part of the identity because the policy chooses it: a draft box-filtered copy and a
  // final bilinear one are different pixels of the same source at the same scale.
  const perSource = memo.get(source) ?? new Map<number, Surface2D>();
  const key = filter === "bilinear" ? scale : -scale;
  const hit = perSource.get(key);
  if (hit) return hit;
  const made = resampleSurface(source, width, height, filter);
  perSource.set(key, made);
  memo.set(source, perSource);
  return made;
}

function paintSurface(paint: Paint, state: ExecState): Surface2D | null {
  const out = createSurface(state.descriptor);
  const { width, height } = state.descriptor.extent;
  // device pixel -> composition space: undo the render scale and the region origin.
  const deviceToPaint: Mat2D = [
    1 / state.request.scale,
    0,
    0,
    1 / state.request.scale,
    state.region.x0,
    state.region.y0,
  ];
  const sampler = makePaintSampler(paint, {
    deviceToPaint,
    resolveImage: (ref) => state.ctx.resolver.image(ref),
    onUnresolved: (ref) =>
      state.report.degradations.push({
        code: "asset-unresolved",
        detail: `paint image ${ref.id} could not be resolved`,
        severity: "dropped",
      }),
    onAsset: (d) => {
      if (!state.report.assets.includes(d)) state.report.assets.push(d);
    },
  });
  if (!sampler) return null;
  const c: Sample = [0, 0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (!sampler(x, y, c)) continue;
      setSample(out, x, y, c);
    }
  return out;
}

function applyOperation(
  input: Surface2D,
  operation: PlanOp,
  state: ExecState,
  nodeId: string,
): Surface2D {
  switch (operation.op) {
    case "blur": {
      const t = now();
      // The sigma is in COMPOSITION units; at a render scale it must scale with the image.
      const out = blurSurface(input, operation.radius * state.request.scale, operation.passes ?? 3);
      state.report.degradations.push({
        code: "blur-approximated",
        // The number is MEASURED (operators/operators.test.ts sweeps sigma 1.5..24 against a real
        // Gaussian), not the "~3%" this approximation is usually quoted at — that figure is RMS.
        detail: `${operation.passes ?? 3} box passes approximate a Gaussian to within 11% of peak`,
        severity: "approximation",
        nodeId,
      });
      state.report.timings.operatorMs = (state.report.timings.operatorMs ?? 0) + (now() - t);
      return out;
    }
    case "resample":
      return resampleSurface(input, operation.width, operation.height, operation.filter ?? "bilinear");
    case "crop":
      return cropSurface(input, operation.region);
    case "transform":
      return transformSurface(input, operation.matrix, operation.sampling ?? "bilinear", state.request.scale);
    case "operator": {
      if (operation.materialized) {
        const pinned = state.ctx.resolver.image(operation.materialized);
        if (pinned) {
          // A pinned result is the AUTHORED content. Re-running the model would be a different picture
          // every time the document is opened, which is the one thing a document may not do.
          if (operation.materialized.digest && !state.report.assets.includes(operation.materialized.digest))
            state.report.assets.push(operation.materialized.digest);
          return placeSource(pinned, { x: 0, y: 0 }, state);
        }
        // AND IF IT DOES NOT RESOLVE, THE RENDER STOPS HERE. Falling through to the operator was a
        // second door onto the generative path: an `inpaint` whose asset had gone missing would be
        // RE-RUN, and the document would come back with content nobody authored. Declaring
        // `materialized` is the document saying "these pixels are pinned"; a missing asset is a
        // broken reference to report, never a licence to invent a replacement.
        state.report.degradations.push({
          code: "operator-materialized-unresolved",
          detail: `"${operation.operator}" is pinned to ${operation.materialized.id}, which could not be resolved; it was NOT regenerated`,
          severity: "dropped",
          nodeId,
        });
        return input;
      }
      const t = now();
      const decision = state.ctx.resolver.resolveOperator?.(
        operation.operator,
        operation.params,
        input.descriptor,
        state.request.policy,
      );
      state.report.timings.operatorMs = (state.report.timings.operatorMs ?? 0) + (now() - t);
      if (!decision || decision.kind === "refuse") {
        state.report.degradations.push({
          code: decision?.code ?? "operator-unavailable",
          detail:
            decision?.detail ??
            `no implementation of "${operation.operator}" is available under this policy`,
          severity: state.request.policy.allowApproximation ? "dropped" : "refused",
          nodeId,
        });
        return input;
      }
      const label = `${operation.operator}@${decision.implementation}`;
      if (!state.report.operators.includes(label)) state.report.operators.push(label);
      state.report.deterministic &&= decision.deterministic;
      const t2 = now();
      // The window this execution is looking through, in COMPOSITION coordinates. An operator whose
      // parameters are in document space — a stroke's points, a mirror axis — needs it or it draws in
      // the wrong place on every tile but the first.
      const out = decision.run(input, {
        origin: { x: state.region.x0, y: state.region.y0 },
        scale: state.request.scale,
      });
      state.report.timings.operatorMs = (state.report.timings.operatorMs ?? 0) + (now() - t2);
      return out;
    }
  }
}

/** Resample a surface through an affine matrix (inverse mapping, so no gaps). */
export function transformSurface(
  src: Surface2D,
  matrix: Mat2D,
  sampling: ResampleFilter,
  scale = 1,
): Surface2D {
  const inv = invert(matrix);
  const out = createSurface(src.descriptor);
  if (!inv) return out;
  const { width, height } = out.descriptor.extent;
  const c: Sample = [0, 0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = applyPoint(inv, { x: (x + 0.5) / scale, y: (y + 0.5) / scale });
      const sx = p.x * scale - 0.5;
      const sy = p.y * scale - 0.5;
      if (sampling === "nearest") {
        const ix = Math.round(sx);
        const iy = Math.round(sy);
        if (ix < 0 || iy < 0 || ix >= src.descriptor.extent.width || iy >= src.descriptor.extent.height) continue;
        getSample(src, ix, iy, c);
        setSample(out, x, y, c);
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const acc: Sample = [0, 0, 0, 0];
      let any = false;
      for (const [ox, oy, w] of [
        [0, 0, (1 - fx) * (1 - fy)],
        [1, 0, fx * (1 - fy)],
        [0, 1, (1 - fx) * fy],
        [1, 1, fx * fy],
      ] as const) {
        const ix = x0 + ox;
        const iy = y0 + oy;
        if (ix < 0 || iy < 0 || ix >= src.descriptor.extent.width || iy >= src.descriptor.extent.height) continue;
        getSample(src, ix, iy, c);
        acc[0] += c[0] * w;
        acc[1] += c[1] * w;
        acc[2] += c[2] * w;
        acc[3] += c[3] * w;
        any = true;
      }
      if (any) setSample(out, x, y, acc);
    }
  return out;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

// ── tiled rendering ───────────────────────────────────────────────────────────────────────────────

export interface TiledRenderOptions {
  tileSize?: number;
  cache?: SurfaceCache;
  /**
   * Regions known to have changed, in COMPOSITION coordinates. ABSENT means nothing is known to be
   * dirty — serve from cache.
   *
   * It used to mean the opposite ("recompute everything"), which made the cache dead unless a caller
   * volunteered a dirty list, and every caller that did not got a cold render forever while paying to
   * populate a cache nothing read. That default was defensible only while the key was incomplete; now
   * that the key carries the plan digest, the live samples, every asset and reference digest AND the
   * selected operator implementation, a hit cannot be stale — so "I have nothing to tell you" should
   * mean "then reuse what you have".
   *
   * A caller who genuinely wants a forced recompute passes the whole region, which says so out loud.
   *
   * Each rect is INFLATED by the plan's reach before it is tested against a tile. A 40x40 stroke two
   * pixels outside a tile changes that tile when a `blur(6)` sits above it, and testing the rect as
   * given would have left the stale pixels there — the same halo argument as `planWorkRegion`, one
   * level up.
   */
  dirty?: PixelRect[];
}

/**
 * The resolver, as the plan analysis wants it: how far an operator reads, where it writes, and which
 * implementation it is.
 *
 * MEMOIZED per call, by the operation object. All three questions go to `resolveOperator`, and the
 * digest walk asks them at every node of every tile — a 200-stroke Paint layer over a 4k canvas is
 * tens of thousands of resolutions per frame otherwise, each building a probe surface. One decision
 * per operation per render is also the ONE-DECISION rule the resolver was built around.
 */
export function planLocalityHooks(resolver: ResourceResolver, policy: RenderPolicy): PlanLocalityHooks {
  const decisions = new Map<PlanOpOperator, OperatorDecision | null>();
  const decide = (op: PlanOpOperator): OperatorDecision | null => {
    if (decisions.has(op)) return decisions.get(op)!;
    // A MATERIALIZED result is pinned pixels: nothing runs, so there is nothing to resolve.
    const d = op.materialized || !resolver.resolveOperator
      ? null
      : resolver.resolveOperator(op.operator, op.params, defaultDescriptor(1, 1), policy);
    decisions.set(op, d);
    return d;
  };
  return {
    support: (op) => {
      if (op.materialized) return 0;
      const d = decide(op);
      return d?.kind === "execute-derived" ? d.support : "global";
    },
    bounds: (op) => {
      if (op.materialized) return "global";
      const d = decide(op);
      return d?.kind === "execute-derived" ? (d.bounds ?? "global") : "global";
    },
    identity: (op) => {
      const d = decide(op);
      return d?.kind === "execute-derived" ? d.identity : undefined;
    },
  };
}

/**
 * Render a region TILE BY TILE, serving unchanged tiles from the cache.
 *
 * This is what makes a one-pixel edit cheap, and the word "unchanged" is doing all the work. A tile's
 * key is `planDigestForRegion` — the plan PRUNED to what can reach that tile — not the whole
 * document's digest. The difference is the entire point: keyed on the document, adding one brush
 * stroke changed every tile's key and a 20000x20000 canvas re-rendered for a 40x40 edit; keyed on the
 * region, the stroke's own `effect` node collapses to an identity marker in every tile it did not
 * touch, and those tiles hit.
 *
 * `report.cache.hits` and `report.tiles` are the measurement — a caller can assert on them, which is
 * how "region rendering exists" stops being a claim and becomes a test.
 */
export function renderPlanTiled(
  plan: CompositionPlan2D,
  request: RenderRequest,
  ctx: ExecuteContext,
  options: TiledRenderOptions = {},
): RenderResult {
  const started = now();
  const tileSize = options.tileSize ?? plan.target.tileSize ?? 256;
  const cache = options.cache ?? ctx.cache;
  const region = intersectRect(request.region, rectOfSize(plan.extent.width, plan.extent.height));
  const outRect = scaleRect(region, request.scale);
  const descriptor = withExtent(
    request.target,
    Math.max(0, outRect.x1 - outRect.x0),
    Math.max(0, outRect.y1 - outRect.y0),
  );
  // `planDependencyDigests` still runs, for the two things only it answers: whether this plan can be
  // cached at all, and the degradations that say why not. Its DIGEST LIST is deliberately not in the
  // tile key any more — it is plan-wide, so it coupled every tile to every asset and every operator in
  // the document. Each of those facts now rides in the region digest on the node that owns it
  // (`node.image`, `node.ref`, `hooks.identity`), where the pruning can reach it.
  const derived = planDependencyDigests(plan, ctx.resolver, request.policy);
  const dependencies = ctx.dependencies ?? [];
  const hooks = planLocalityHooks(ctx.resolver, request.policy);
  const boundsMemo = new Map<PlanNode, PixelRect>();
  // ONE memo for the whole pass. A live editing buffer's identity is its samples; hashing them per
  // TILE would make the key cost more than the render it saves.
  const memo: PlanDigestMemo = new Map();
  // Reported as the render's own input digest: the WHOLE requested region's identity, which is what a
  // caller comparing two renders means by "the same input". The per-tile digests below are keys, not
  // descriptions of this render.
  const content = planDigestForRegion(plan, region, hooks, memo, boundsMemo);
  const report = emptyReport("commandagi/composition-tiled", "1", request, content);
  report.degradations.push(...derived.degradations);
  report.descriptor = descriptor;
  report.tiles = {
    total: 0,
    recomputed: 0,
    reused: 0,
    pixelsRequested: rectArea(region),
    pixelsEvaluated: 0,
  };
  const out = createSurface(descriptor);

  // A dirty rect is a statement about the DOCUMENT, and a plan with a neighbourhood turns it into a
  // larger statement about the picture. Inflate before testing, or a stroke just outside a tile leaves
  // that tile stale under any blur above it.
  const reach = planSupport(plan.root, hooks.support);
  const dirty = options.dirty?.map((d) =>
    Number.isFinite(reach) ? inflateRect(d, Math.ceil(reach)) : rectOfSize(plan.extent.width, plan.extent.height),
  );

  // Resampled sources are shared across tiles — see ExecuteContext.scaledSources. A caller that
  // supplied its own memo keeps it (it may want it to span frames at a fixed zoom).
  const execCtx: ExecuteContext = {
    ...ctx,
    scaledSources: ctx.scaledSources ?? new Map(),
    locality: hooks,
  };

  const aligned = alignToTiles(region, tileSize);
  let cancelled = false;
  for (let ty = aligned.y0; ty < aligned.y1 && !cancelled; ty += tileSize) {
    for (let tx = aligned.x0; tx < aligned.x1; tx += tileSize) {
      // CANCELLATION is checked per tile, which is the only granularity at which the answer is
      // useful: a caller abandons a viewport render when the viewport moved, and the tiles already
      // computed are still valid cache entries for the next request. What must NOT happen is
      // returning the half-filled surface as if it were the answer, so the abandonment is NAMED.
      if (request.signal?.aborted) {
        cancelled = true;
        report.degradations.push({
          code: "render-cancelled",
          detail: `abandoned after ${report.tiles!.recomputed + report.tiles!.reused} of ${
            Math.ceil((aligned.x1 - aligned.x0) / tileSize) * Math.ceil((aligned.y1 - aligned.y0) / tileSize)
          } tiles: the caller's signal aborted. The surface returned is INCOMPLETE.`,
          severity: "refused",
        });
        break;
      }
      const tile = intersectRect({ x0: tx, y0: ty, x1: tx + tileSize, y1: ty + tileSize }, region);
      if (isEmptyRect(tile)) continue;
      report.tiles!.total++;
      const key = cacheKey({
        content: planDigestForRegion(plan, tile, hooks, memo, boundsMemo),
        region: tile,
        scale: request.scale,
        descriptor: withExtent(request.target, 0, 0),
        backend: "commandagi/composition-tiled",
        dependencies,
        policy: policyKey(request.policy),
      });
      const isDirty = dirty ? dirty.some((d) => rectArea(intersectRect(d, tile)) > 0) : false;
      // UNCACHEABLE means neither read nor write. `derived.cacheable` is false when the key could not
      // name something the render depends on — an asset with no digest, a reference with no digest, an
      // operator whose implementation the resolver would not disclose. Caching under a key that is
      // KNOWN to be incomplete is worse than not caching: it asserts two renders are the same at
      // exactly the moment the runtime has admitted it cannot tell, and the failure is permanent and
      // symptomless. Recomputation is the cheap side of that trade.
      const usable = derived.cacheable ? cache : null;
      let surface = isDirty ? null : (usable?.get(key) ?? null);
      if (surface) {
        report.cache.hits++;
        report.tiles!.reused++;
      } else {
        report.cache.misses++;
        report.tiles!.recomputed++;
        const sub = executePlan(plan, { ...request, region: tile }, execCtx);
        mergeReport(report, sub.report);
        // The work actually done is the tile INFLATED BY THE HALO, which is what `executePlan` renders
        // and crops. Counting the tile alone would understate a blurred tile's cost by the halo's area.
        report.tiles!.pixelsEvaluated += rectArea(
          planWorkRegion(plan, tile, ctx.resolver, request.policy, hooks).region,
        );
        surface = sub.surface!;
        usable?.set(key, surface);
        report.cache.bytes += surface.data.byteLength;
      }
      const tileOut = scaleRect(tile, request.scale);
      blitSurface(out, surface, tileOut.x0 - outRect.x0, tileOut.y0 - outRect.y0);
    }
  }
  report.timings.totalMs = now() - started;
  return { surface: out, report };
}
