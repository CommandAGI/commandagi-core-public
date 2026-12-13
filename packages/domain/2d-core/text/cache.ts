/**
 * A BOUNDED CACHE for `layoutText`.
 *
 * Laying out a line is bidi, script itemization, break opportunities, per-glyph advances and line
 * boxes. That is the right cost for a document being edited and the wrong one for a chart redrawn on
 * every pointer move: measured at 300 labels over 60 frames, uncached layout took roughly three
 * seconds where the cached path takes about five milliseconds. Consumers were starting to memoize it
 * themselves, per app, which is how six subtly different cache keys get written.
 *
 * THE KEY IS THE INPUT, AND ALL OF IT. Not the text and a size — the whole block plus the METRICS
 * PROVIDER's identity, because the same string against browser metrics and against the built-in AFM
 * tables is genuinely two layouts, and a cache that conflated them would serve one where the other
 * was asked for. That is the identical trap `TextLayoutPlan.digest` exists to close downstream, and it
 * would be pointless to close it there and reopen it here.
 *
 * Bounded and LRU, because a chart's labels are a small working set and a document's are not: an
 * unbounded map keyed on text is a leak with a plausible excuse.
 */

import { digest } from "../digest.js";
import { layoutText, type LayoutOptions } from "./layout.js";
import type { TextBlock, TextLayoutPlan } from "./types.js";

export interface LayoutCacheOptions {
  /** How many plans to retain. The default holds a dense chart's labels several times over. */
  max?: number;
}

export interface LayoutCacheStats {
  hits: number;
  misses: number;
  size: number;
  evictions: number;
}

/**
 * A cache with a `layout` method that is a drop-in for `layoutText`.
 *
 * An INSTANCE rather than a module-level singleton: a cache is a lifetime, and a long-lived editor
 * and a one-shot headless render want different ones. A caller that wants a process-wide cache makes
 * one and holds it, which is a visible decision rather than an ambient default.
 */
export class TextLayoutCache {
  private readonly max: number;
  // Insertion order IS the recency order: a hit deletes and re-sets, so the oldest key is first.
  private readonly entries = new Map<string, TextLayoutPlan>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: LayoutCacheOptions = {}) {
    this.max = Math.max(1, options.max ?? 512);
  }

  layout(block: TextBlock, options: LayoutOptions = {}): TextLayoutPlan {
    const key = layoutCacheKey(block, options);
    const hit = this.entries.get(key);
    if (hit) {
      this.hits++;
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit;
    }
    this.misses++;
    const plan = layoutText(block, options);
    this.entries.set(key, plan);
    if (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
        this.evictions++;
      }
    }
    return plan;
  }

  stats(): LayoutCacheStats {
    return { hits: this.hits, misses: this.misses, size: this.entries.size, evictions: this.evictions };
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * The cache key: the block, and everything about the options that can change the RESULT.
 *
 * `provider.id` and not the provider object — two providers with the same id must produce the same
 * measurements, which is what an id is for, and hashing a function would key on identity rather than
 * behaviour and never hit.
 */
export function layoutCacheKey(block: TextBlock, options: LayoutOptions = {}): string {
  return digest({
    block,
    provider: options.provider?.id ?? "builtin",
    tabSizeEm: options.tabSizeEm ?? 4,
  });
}
