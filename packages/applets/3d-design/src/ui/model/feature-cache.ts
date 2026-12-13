// THE FEATURE CACHE: what each step of a rebuild's evaluation order changed, kept by the hash of what the step read.
//
// A step's key (`stepKeyer` in `./rebuild.ts`) is the hash of the step's own features (their fields, after the
// parameters were written into them), the keys of the steps it names, the files it places, everything else in the
// document the evaluation reads, the engine, and each body it reads with that body's version (the key of the step that
// last wrote it). An edit changes the key of the step it reaches, of the steps that name it, and of the steps that read
// a body it wrote. Any other step is found here and not run: its change (`StepDelta`) is applied on the bodies that
// stand now. So an edit of one branch of a part runs that branch and what joins it, and an independent branch is kept.
//
// WHAT A STEP READS IS STATED, OR IT IS A BARRIER. A feature that names its bodies (`consumes`) reads those; one that
// does not and reads the bodies (a fillet's picks, a cut with no operands named) reads every body; a sketch on a base
// plane or a new primitive reads none. A step whose reads are not stated (`NARROW_TYPES`: sheet metal, a placed
// document, a mesh modifier, a run of primitive cuts) is keyed by every step before it and keeps the whole state after
// it (`StepState`), and every body after it is its version: what follows it reads all that came before.

// A hit must be the full rebuild's result to the byte (`eval/scripts/feature-cache.test.ts` holds it over the seed
// documents). For that the kernel's mesher meshes a copy of a shape (`OccApiImpl.mesh`): a kept body that was meshed
// would otherwise carry its triangles into the next rebuild. And a kept body is the engine's twin of it
// (`Geometry.keep`), kept and handed back: OCCT's booleans and fillets change their argument's topology in place, so
// the next step of the rebuild that kept a body changed it, and a rebuild resumed from it built on what that step left
// (Pengu's flipper, 2026-11-08). What is kept holds the kernel's shapes, so a cache belongs
// to one kernel. The service never releases a shape; the page's engine releases a rebuild's shapes when no entry holds
// one of them (`generation`, `keepGenerations`; `eval/src/engine.ts`).
//
// A step found here lends its kept shapes to the bodies (`borrowed` in `./rebuild.ts`): a run of found steps that
// rewrite one body copies it once, before the next step that runs and before the rebuild answers, not once a step. The
// same keys hold where each fastener stack was seated (`seatKeeper`), and, outside the kernel, the steps as binary BRep
// that another kernel continues from (`./frontier.ts`).

/** The most a cache keeps: entries (steps), and the bytes of what they keep outside the kernel (an estimate). */
export interface FeatureCacheBounds {
  maxEntries: number;
  maxBytes: number;
}

/**
 * The service's bound. A step's state is small beside the kernel's shapes (bodies are handles), so the entries bound
 * it: 1024 steps is about 25 documents of 40 features. The bytes are the mesh, point and volume arrays a step made.
 */
export const DEFAULT_FEATURE_CACHE_BOUNDS: FeatureCacheBounds = { maxEntries: 1024, maxBytes: 128 * 1024 * 1024 };

interface Entry<S> {
  state: S;
  bytes: number;
  /** The rebuilds whose shapes the state holds (`FeatureCache.generation`): a cache that releases shapes reads them. */
  generations: ReadonlySet<number>;
}

/** A least-recently-used map of step states, bounded by entries and bytes. */
export class FeatureCache<S = unknown> {
  private readonly entries = new Map<string, Entry<S>>();
  private total = 0;
  private kernel: object | null = null;
  /** The last rebuild that used each rebuild's shapes, by generation. */
  private readonly used = new Map<number, number>();
  /** The rebuild now running, by its number: what an entry stored in it records. The page's engine counts its calls. */
  generation = 0;
  hits = 0;
  misses = 0;
  evicted = 0;

  constructor(readonly bounds: FeatureCacheBounds = DEFAULT_FEATURE_CACHE_BOUNDS) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.total;
  }

  /**
   * Whether this cache serves `kernel`. A cache keeps one kernel's shapes, so it takes the first kernel that uses it and
   * serves no other: a shape handle of one kernel is another shape, or none, in the next.
   */
  serves(kernel: object): boolean {
    this.kernel ??= kernel;
    return this.kernel === kernel;
  }

  /** The state kept under `key`, as it is: not made the most recent, and not counted as a hit. */
  peek(key: string): S | undefined {
    return this.entries.get(key)?.state;
  }

  /** The state kept under `key`, made the most recent. */
  get(key: string): Entry<S> | undefined {
    const hit = this.entries.get(key);
    if (!hit) {
      this.misses++;
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    this.hits++;
    for (const g of hit.generations) this.used.set(g, this.generation);
    return hit;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** The bytes counted for `key`'s entry, if it is kept. */
  bytesOf(key: string): number | undefined {
    return this.entries.get(key)?.bytes;
  }

  /** Make `key` the most recent without counting a hit: a step before the one a rebuild resumes from. */
  touch(key: string): void {
    const hit = this.entries.get(key);
    if (!hit) return;
    this.entries.delete(key);
    this.entries.set(key, hit);
  }

  set(key: string, state: S, bytes: number, generations: ReadonlySet<number>): void {
    const old = this.entries.get(key);
    if (old) {
      this.entries.delete(key);
      this.total -= old.bytes;
    }
    if (bytes > this.bounds.maxBytes) return;
    this.entries.set(key, { state, bytes, generations });
    for (const g of generations) this.used.set(g, this.generation);
    this.total += bytes;
    while (this.entries.size > this.bounds.maxEntries || this.total > this.bounds.maxBytes) {
      const [first, entry] = this.entries.entries().next().value!;
      this.entries.delete(first);
      this.total -= entry.bytes;
      this.evicted++;
    }
  }

  /**
   * Keep the entries that hold shapes of the `count` rebuilds used most recently (made in, or resumed from), and drop
   * the rest: what bounds the shapes a kernel that releases them keeps.
   */
  keepGenerations(count: number): void {
    const live = [...this.liveGenerations()].sort((a, b) => (this.used.get(b) ?? b) - (this.used.get(a) ?? a));
    const kept = new Set(live.slice(0, count));
    for (const [key, entry] of [...this.entries]) {
      if ([...entry.generations].every((g) => kept.has(g))) continue;
      this.entries.delete(key);
      this.total -= entry.bytes;
      this.evicted++;
    }
    for (const g of this.used.keys()) if (!kept.has(g)) this.used.delete(g);
  }

  /** The rebuilds whose shapes rebuild `n` made or resumed from (read right after `n` ran). */
  generationsUsedBy(n: number): Set<number> {
    const out = new Set<number>();
    for (const [g, last] of this.used) if (last === n) out.add(g);
    return out;
  }

  /** Drop every entry that holds a shape of a rebuild outside `keep`: the shapes of the others are about to be released. */
  retainGenerations(keep: ReadonlySet<number>): void {
    for (const [key, entry] of [...this.entries]) {
      if ([...entry.generations].every((g) => keep.has(g))) continue;
      this.entries.delete(key);
      this.total -= entry.bytes;
      this.evicted++;
    }
    for (const g of this.used.keys()) if (!keep.has(g)) this.used.delete(g);
  }

  /** The rebuilds whose shapes some entry still holds. */
  liveGenerations(): Set<number> {
    const out = new Set<number>();
    for (const entry of this.entries.values()) for (const g of entry.generations) out.add(g);
    return out;
  }

  /** Forget every entry and the kernel they served: that kernel was replaced, and its handles name nothing in the next. */
  clear(): void {
    this.entries.clear();
    this.used.clear();
    this.total = 0;
    this.kernel = null;
  }
}

// ---- the key ----

/** The canonical text of a value: typed arrays by the hash of their bytes, so a mesh's key costs one pass over it. */
export function keyText(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (ArrayBuffer.isView(v)) {
      const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      return `${v.constructor.name}:${v.byteLength}:${sha256Hex(bytes)}`;
    }
    if (v instanceof ArrayBuffer) return `ArrayBuffer:${v.byteLength}:${sha256Hex(new Uint8Array(v))}`;
    if (v instanceof Map) return { "<map>": [...v.entries()] };
    if (v instanceof Set) return { "<set>": [...v.values()] };
    if (typeof v === "function") return "<function>";
    if (typeof v === "bigint") return `${v}n`;
    if (typeof v === "number" && !Number.isFinite(v)) return `<${v}>`;
    return v;
  });
}

/** The bytes of the typed arrays a value holds, two levels down: what a step's new mesh or point bodies cost. */
export function arrayBytes(value: unknown, depth = 2): number {
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (!value || typeof value !== "object" || depth === 0) return 0;
  let n = 0;
  for (const v of Object.values(value)) n += arrayBytes(v, depth - 1);
  return n;
}

// SHA-256 (FIPS 180-4), synchronous: the rebuild is synchronous, and WebCrypto's digest is not.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const utf8 = new TextEncoder();

export function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? utf8.encode(data) : data;
  const blocks = Math.ceil((bytes.length + 9) / 64);
  const padded = new Uint8Array(blocks * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bits = bytes.length * 8;
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e! >>> 6) | (e! << 26)) ^ ((e! >>> 11) | (e! << 21)) ^ ((e! >>> 25) | (e! << 7));
      const ch = (e! & f!) ^ (~e! & g!);
      const t1 = (hh! + S1 + ch + K[i]! + w[i]!) | 0;
      const S0 = ((a! >>> 2) | (a! << 30)) ^ ((a! >>> 13) | (a! << 19)) ^ ((a! >>> 22) | (a! << 10));
      const maj = (a! & b!) ^ (a! & c!) ^ (b! & c!);
      const t2 = (S0 + maj) | 0;
      hh = g; g = f; f = e; e = (d! + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((x, i) => (h[i] = h[i]! + x!));
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}
