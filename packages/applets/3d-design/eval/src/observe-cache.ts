// The /observe RESULT CACHE — one instance's memory of documents it has already rebuilt.
//
// WHY IT EXISTS. An instance often answers the same text twice: an editor that re-asks after a reconnect, a second
// tab on the same file, an agent reading a document the user has open, a serverless place that hands the next call to
// the instance that answered the last one. Without this cache each was a full OCCT rebuild of text the instance had
// rebuilt seconds earlier. No caller routes to an instance for it (docs/deploy.md § the 3D design service): a hit is a
// saving, never a promise.
//
// WHAT IT IS KEYED BY. The SHA-256 of the exact document text this instance was sent — computed HERE,
// not taken from the client's `digest`. The client's digest is a statement about what the CLIENT holds,
// and it is echoed back unchanged in the observation so the client's staleness check keeps working; but
// it is not evidence about the bytes in this request. Keying by it would let one request that pairs a
// digest with different text (a bug, a race, a hand-written call) poison the answer every later caller
// with that digest receives — on an instance the pool shares between users. And the browser's fallback
// digest is a 32-bit FNV-1a (`digestOf` in src/ui/store/document.ts, used when `crypto.subtle` is
// absent), which collides by the birthday bound at tens of thousands of documents. Hashing a few MB
// costs milliseconds against a rebuild's hundreds.
//
// WHAT THE KEY IS. A rebuild is a function of the document text, the files an assembly places (`parts`) and
// the kernel build, and the kernel is fixed for the life of the process. So observe.ts keys on the text, with
// the parts' text appended when it has any.
//
// WHAT IS KEPT. Only the serialized products — the observation, the base64 meshes, the GLB bytes — never
// the RebuildResult, whose OCCT shape handles live on the WASM heap. So a cached entry costs exactly its
// payload, and that is what the bound counts.
import { createHash } from "node:crypto";

/** The cache key for a document text. */
export function documentKey(docText: string): string {
  return createHash("sha256").update(docText, "utf8").digest("hex");
}

export interface ObserveCacheBounds {
  /** Most entries kept. */
  maxEntries: number;
  /** Most payload bytes kept, summed over entries. An entry larger than this is never stored. */
  maxBytes: number;
}

/**
 * The default bound. The 3d-design-eval function runs with 3008 MB (deploy.yml), most of it the OCCT
 * heap, so the cache takes a small fixed slice: 160 MiB, and at most 24 documents — an instance under
 * docId affinity serves a handful of documents at a time, and the entries that matter are the recent
 * ones.
 */
export const DEFAULT_OBSERVE_CACHE_BOUNDS: ObserveCacheBounds = {
  maxEntries: 24,
  maxBytes: 160 * 1024 * 1024,
};

/** A least-recently-used map bounded by entry count AND total bytes. */
export class ObserveCache<V> {
  private readonly entries = new Map<string, { value: V; bytes: number }>();
  private total = 0;
  hits = 0;
  misses = 0;

  constructor(private readonly bounds: ObserveCacheBounds = DEFAULT_OBSERVE_CACHE_BOUNDS) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.total;
  }

  get(key: string): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) {
      this.misses++;
      return undefined;
    }
    // Re-insert: a Map iterates in insertion order, so the first key is always the least recent.
    this.entries.delete(key);
    this.entries.set(key, hit);
    this.hits++;
    return hit.value;
  }

  /** Store `value`, evicting least-recently-used entries until both bounds hold. */
  set(key: string, value: V, bytes: number): void {
    const prior = this.entries.get(key);
    if (prior) {
      this.entries.delete(key);
      this.total -= prior.bytes;
    }
    if (bytes > this.bounds.maxBytes) return;
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    while (this.entries.size > this.bounds.maxEntries || this.total > this.bounds.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const e = this.entries.get(oldest.value)!;
      this.entries.delete(oldest.value);
      this.total -= e.bytes;
    }
  }
}
