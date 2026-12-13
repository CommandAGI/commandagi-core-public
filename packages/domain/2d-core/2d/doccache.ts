/**
 * THE PER-DOCUMENT RENDER CACHE — what an editor holds for as long as a document is open.
 *
 * `renderPlanTiled` is a function: it takes a cache and uses it. This is the STATE around it, and the
 * state is what an editor actually needs and kept reinventing badly:
 *
 *   - a byte-bounded tile cache that survives every frame, not one allocated per render;
 *   - a DIRTY REGION accumulated from document mutations between frames, and consumed exactly once;
 *   - cancellation, so a viewport render abandoned because the viewport moved does not go on burning
 *     the main thread — and so its finished tiles are still in the cache for the request that
 *     replaced it;
 *   - resampled source copies reused across frames at a fixed zoom, dropped the moment anything is
 *     dirty.
 *
 * WHAT THIS IS NOT: an invalidation protocol. A tile's key is content-addressed
 * (`planDigestForRegion`), so a hit cannot be stale even if a caller never calls `markDirty` at all.
 * Dirty marking is an OPTIMIZATION HINT for the one thing a digest cannot see — a live buffer mutated
 * in place under an unchanged `contentDigest` — plus a way to say "recompute this, I know it moved"
 * without inventing a fake digest. That direction matters: a caller that forgets a dirty rect gets a
 * correct picture; the alternative design, where forgetting leaves stale pixels on screen forever with
 * no symptom, was rejected for exactly that asymmetry.
 */

import { DirtyRegion, type PixelRect } from "../image/region.js";
import type { Surface2D } from "../image/surface.js";
import type { CompositionPlan2D } from "./composition.js";
import {
  SurfaceCache,
  renderPlanTiled,
  type ExecuteContext,
  type RenderRequest,
  type RenderResult,
} from "./runtime.js";

export interface DocumentRenderCacheOptions {
  /** LRU budget for rendered tiles. Bytes, because one gigapixel tile and ten thousand thumbnails
   *  are not the same thing and an entry-count budget prices them as if they were. */
  maxBytes?: number;
  /** Tile edge in composition units. Absent means the plan's own `target.tileSize`, then 256. */
  tileSize?: number;
  /** Budget for resampled source copies, separately bounded because they are whole layers, not tiles. */
  maxSourceBytes?: number;
}

export interface DocumentRenderStats {
  /** Bytes held by rendered tiles. */
  tileBytes: number;
  tileEntries: number;
  /** Bytes held by resampled source copies. */
  sourceBytes: number;
  /** Cumulative, since construction. */
  hits: number;
  misses: number;
  /** Composition pixels currently marked dirty, and whether the dirty list collapsed to its bbox. */
  dirtyPixels: number;
  dirtyCollapsed: boolean;
}

export class DocumentRenderCache {
  readonly surfaces: SurfaceCache;
  private readonly tileSizeOverride: number | undefined;
  private readonly maxSourceBytes: number;
  private dirty = new DirtyRegion();
  private inFlight: AbortController | null = null;
  /**
   * Resampled sources, kept ACROSS frames so a pan at a fixed zoom does not re-resample every layer.
   *
   * Keyed by the buffer OBJECT, and dropped wholesale the moment anything is marked dirty — an editor
   * that paints into a layer in place keeps the same object, so object identity alone cannot notice
   * the change. Clearing on dirty is the cheap, correct rule; the alternative (hashing every source
   * every frame) costs more than the resample it is protecting.
   */
  private scaledSources = new Map<Surface2D, Map<number, Surface2D>>();

  constructor(options: DocumentRenderCacheOptions = {}) {
    this.surfaces = new SurfaceCache(options.maxBytes ?? 96 * 1024 * 1024);
    this.tileSizeOverride = options.tileSize;
    this.maxSourceBytes = options.maxSourceBytes ?? 64 * 1024 * 1024;
  }

  /** A region of the DOCUMENT changed. Composition coordinates, before any render scale. */
  markDirty(rect: PixelRect): void {
    this.dirty.add(rect);
    this.scaledSources.clear();
  }

  /** Everything changed — a document swap, a resize, an undo past a structural edit. */
  markAllDirty(extent: { width: number; height: number }): void {
    this.markDirty({ x0: 0, y0: 0, x1: extent.width, y1: extent.height });
  }

  /** What is currently pending. Empty means "nothing known to have changed", which is the steady state. */
  pendingDirty(): PixelRect[] {
    return this.dirty.list();
  }

  /**
   * Drop every tile whose key matches. The escape hatch for something the key genuinely cannot name —
   * NOT the normal path, which is that the key changes and the old entry ages out of the LRU.
   */
  invalidate(predicate: (key: string) => boolean): number {
    return this.surfaces.invalidate(predicate);
  }

  clear(): void {
    this.surfaces.clear();
    this.scaledSources.clear();
    this.dirty.clear();
  }

  /**
   * Render one region of one plan, consuming whatever is dirty.
   *
   * The dirty set is cleared ON SUCCESS ONLY — a cancelled render has not repainted the tiles it
   * skipped, so forgetting the dirty rects there would leave them stale until the next edit. That is
   * the whole reason cancellation is reported rather than swallowed.
   */
  render(plan: CompositionPlan2D, request: RenderRequest, ctx: ExecuteContext): RenderResult {
    const dirty = this.dirty.list();
    const result = renderPlanTiled(
      plan,
      request,
      { ...ctx, cache: this.surfaces, scaledSources: this.scaledSources },
      {
        cache: this.surfaces,
        ...(this.tileSizeOverride === undefined ? {} : { tileSize: this.tileSizeOverride }),
        ...(dirty.length === 0 ? {} : { dirty }),
      },
    );
    const cancelled = result.report.degradations.some((d) => d.code === "render-cancelled");
    if (!cancelled) this.dirty.clear();
    this.evictSources();
    return result;
  }

  /**
   * Start a render that SUPERSEDES any still running, and hand back the signal to pass in the request.
   *
   * A viewport that moves twice in one frame must not pay for the first render, and the tiles the
   * first one finished are already in the cache — so abandoning it loses nothing but the work it had
   * not done yet. `renderPlanTiled` checks the signal between tiles.
   */
  begin(): AbortSignal {
    this.inFlight?.abort();
    this.inFlight = new AbortController();
    return this.inFlight.signal;
  }

  /** Nothing is superseding this render any more. Call it when the frame is delivered. */
  settle(): void {
    this.inFlight = null;
  }

  stats(): DocumentRenderStats {
    return {
      tileBytes: this.surfaces.byteLength,
      tileEntries: this.surfaces.size,
      sourceBytes: this.sourceBytes(),
      hits: this.surfaces.hits,
      misses: this.surfaces.misses,
      dirtyPixels: this.dirty
        .list()
        .reduce((n, r) => n + Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0), 0),
      dirtyCollapsed: this.dirty.collapsed,
    };
  }

  private sourceBytes(): number {
    let n = 0;
    for (const per of this.scaledSources.values()) for (const s of per.values()) n += s.data.byteLength;
    return n;
  }

  /**
   * Source copies are bounded too, and by DROPPING ALL of them rather than by an LRU.
   *
   * They are whole resampled layers, so there are few of them and they are large — an LRU over four
   * entries is bookkeeping, not a policy. Over budget means the zoom level or the layer set changed
   * enough that the old copies are unlikely to be asked for again.
   */
  private evictSources(): void {
    if (this.sourceBytes() > this.maxSourceBytes) this.scaledSources.clear();
  }
}
