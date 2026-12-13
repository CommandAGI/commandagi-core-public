/**
 * FETCH-ON-DEMAND for the mirrored corpus.
 *
 * The whole macro corpus repacks to ~40 MB, but a single body never needs it: at neutral sliders the
 * stack is **8 targets** and the combinatorial ceiling is **84**. So a consumer fetches the blobs its own
 * solved stack names and caches them by key — the corpus is a content-addressed store, not a bundle.
 *
 * The fetcher is injected. There is no default `fetch` and no "if we're in Node do X" branch: the browser,
 * the api Worker and `node --test` all have different right answers and a module that guesses gets one of
 * them wrong in a way that only shows up in production.
 */

import { decodeTarget, type PackedTarget } from "./format";
import { targetObjectKey } from "./provenance";
import type { WeightedTarget } from "./targets";

/** Fetches one mirrored object by its R2 key. Must reject rather than resolve empty on a miss. */
export type ObjectFetcher = (key: string) => Promise<Uint8Array>;

/**
 * A bounded in-memory cache of decoded targets.
 *
 * Unbounded is the wrong default: a dense macro target decodes to ~460 KB of typed arrays, and a UI that
 * drags a slider walks through hundreds of them. `maxEntries` is a count rather than a byte budget because
 * every macro target is within a factor of two of every other — the sparse breast targets are the small
 * ones and they are also the ones a UI hits repeatedly.
 */
export class TargetCache {
  private readonly entries = new Map<string, PackedTarget>();

  constructor(
    private readonly fetcher: ObjectFetcher,
    private readonly maxEntries = 128,
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1)
      throw new Error(`maxEntries must be a positive integer, got ${maxEntries}`);
  }

  async get(path: string): Promise<PackedTarget> {
    const hit = this.entries.get(path);
    if (hit) {
      // Re-insert so iteration order is least-recently-used first.
      this.entries.delete(path);
      this.entries.set(path, hit);
      return hit;
    }
    const bytes = await this.fetcher(targetObjectKey(path));
    if (!bytes || bytes.byteLength === 0) throw new Error(`mirror returned no bytes for ${path}`);
    const decoded = decodeTarget(bytes);
    this.entries.set(path, decoded);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    return decoded;
  }

  get size(): number {
    return this.entries.size;
  }
}

/**
 * Resolve every target in a solved stack, in parallel.
 *
 * `Promise.all` rather than a sequential loop because these are independent range reads and the stack is
 * at most 84 of them; and no `allSettled`, because a partially resolved stack is a wrong body, not a
 * degraded one.
 */
export async function resolveStack(
  stack: readonly WeightedTarget[],
  cache: TargetCache,
): Promise<{ path: string; weight: number; target: PackedTarget }[]> {
  return Promise.all(
    stack.map(async ({ path, weight }) => ({ path, weight, target: await cache.get(path) })),
  );
}
