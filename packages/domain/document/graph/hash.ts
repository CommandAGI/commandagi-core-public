// CONTENT HASHING — the substrate's answer to "is this the same VALUE?", asked without reference to
// where the value came from.
//
// ## Why this module exists
//
// `evaluate.ts` used to answer that question by PROXY. A node's memo key was
// `(type, params, disabled, the STRUCTURAL HASHES of its upstream nodes)`, and the cache was keyed by
// the node's **id**. Both halves are identity-by-address:
//
//   • Keying the cache by id means two IDENTICAL subgraphs share nothing. Copy a node, generate a
//     hundred variant graphs from a script, open the same design twice — every one recomputes from
//     scratch, because the addresses differ even though the work is byte-identical.
//   • Chaining upstream *structural* hashes means a node invalidates its whole descendant cone whenever
//     its params change AT ALL, including when the new params produce the SAME OUTPUT. A `round` op fed
//     a value that moved in the 5th decimal re-runs everything below it for an output that did not
//     move. The cascade is unbounded and the recomputation is provably wasted.
//
// A node id is an ADDRESS — the graph's equivalent of a file path. Hashing the data instead makes the
// memo content-addressed: the same inputs and the same params hit the same entry no matter which graph,
// which node id, or which process asked. That is strictly more sharing AND strictly less invalidation,
// and it is what lets a script build documents in memory, in bulk, without a filesystem underneath.
//
// ## What is hashable, and what is not
//
// Op outputs are `Record<string, unknown>`: numbers and plain objects, but also typed arrays (mesh
// vertices), `Map`/`Set`, and occasionally an opaque engine handle. So this module:
//
//   • hashes structurally and CHEAPLY for the ordinary cases, including typed arrays by their bytes;
//   • is CYCLE-SAFE (a resolved value may reference its own container);
//   • returns {@link UNHASHABLE} — never a wrong answer — for anything it cannot see into (a function,
//     a class instance with no stable shape, a live handle). An unhashable output DEGRADES that node to
//     the old structural key rather than silently colliding, which is the only safe failure here: two
//     different values that hash the same would serve stale results, and a stale mesh reads as a
//     modelling bug, not a cache bug.
//
// A domain that owns a big or opaque value and KNOWS its identity (a mesh carrying a content digest, a
// texture with a revision counter) supplies `OpDef.hashOutputs` and skips all of this. That hook is the
// escape hatch for exactly the values this module must refuse to guess at.

/** Returned by {@link hashValue} when a value cannot be hashed structurally. Never equal to any hash. */
export const UNHASHABLE = "\u0000unhashable" as const;
export type Unhashable = typeof UNHASHABLE;

/** Bytes scanned from any single binary buffer before sampling takes over. */
const MAX_SCAN_BYTES = 1 << 16; // 64 KiB
/** Maximum entries walked in any single array/object before the value is refused. */
const MAX_SCAN_ENTRIES = 4096;
/** Nesting depth beyond which a value is treated as unhashable rather than walked further. */
const MAX_DEPTH = 64;

/**
 * A small, stable string hash (cyrb53) — enough to key structural identity, not for security.
 *
 * Kept byte-identical to the one `evaluate.ts` carried privately before content addressing, so the two
 * key spaces are comparable and the change is not silently a cache flush of a different shape.
 */
export function hashString(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/**
 * Canonical JSON with STABLE KEY ORDER, so `{a,b}` and `{b,a}` hash alike.
 *
 * Exported because PARAM hashing wants exactly this and nothing more: params are authored data, always
 * JSON, and never large. {@link hashValue} is the one to use for evaluated OUTPUTS.
 */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

function isTypedArray(v: unknown): v is ArrayBufferView {
  return ArrayBuffer.isView(v) && !(v instanceof DataView);
}

/**
 * Hash a binary buffer. Buffers here are geometry — hundreds of megabytes is normal — so a full scan is
 * not affordable on every rebuild. Beyond {@link MAX_SCAN_BYTES} this hashes a DETERMINISTIC SAMPLE
 * (evenly spaced probes) plus the exact byte length and the final byte.
 *
 * That is a real trade and it is stated rather than hidden: two buffers of identical length differing
 * ONLY at unsampled offsets collide. For evaluated geometry the length and the sampled span move
 * together in practice, and the alternative — refusing to hash geometry at all — puts every mesh-bearing
 * op back on the structural key and gives up the entire benefit for the ops that need it most. A domain
 * that cannot accept the trade declares `OpDef.hashOutputs` and hashes however it likes.
 */
function hashBytes(view: ArrayBufferView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const n = bytes.length;
  let h1 = 0xdeadbeef ^ n;
  let h2 = 0x41c6ce57 ^ n;
  const step = n <= MAX_SCAN_BYTES ? 1 : Math.ceil(n / MAX_SCAN_BYTES);
  for (let i = 0; i < n; i += step) {
    const b = bytes[i]!;
    h1 = Math.imul(h1 ^ b, 2654435761);
    h2 = Math.imul(h2 ^ b, 1597334677);
  }
  // Always fold in the final byte so a change in an unsampled tail still moves the hash when it lands
  // on the last element (the common "one vertex appended / edited" case).
  if (n > 0) {
    const last = bytes[n - 1]!;
    h1 = Math.imul(h1 ^ last, 2654435761);
    h2 = Math.imul(h2 ^ last, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const digest =
    (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  return "b" + n.toString(36) + ":" + digest;
}

/**
 * A stable content hash of an arbitrary evaluated value, or {@link UNHASHABLE}.
 *
 * Handles: primitives, `bigint`, `Date`, `RegExp`, `ArrayBuffer` + every typed array, plain
 * objects/arrays, `Map`, `Set`, and any object exposing a `contentHash` / `digest` string (a domain's
 * own identity, trusted and used directly — the cheapest and most accurate path).
 *
 * Refuses: functions, symbols, and class instances with none of the above. Refusal is TOTAL — a
 * container holding one unhashable member is itself unhashable, because a hash that silently ignored
 * the member would claim two different values are the same.
 */
export function hashValue(value: unknown): string | Unhashable {
  const out = walk(value, 0, new WeakSet<object>());
  return out === UNHASHABLE ? UNHASHABLE : hashString(out);
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): string | Unhashable {
  if (depth > MAX_DEPTH) return UNHASHABLE;

  // ── primitives ──────────────────────────────────────────────────────────────────────────────────
  if (value === null) return "n";
  if (value === undefined) return "u";
  switch (typeof value) {
    case "boolean":
      return value ? "T" : "F";
    case "number":
      // -0 and 0 are the same value to every downstream op; NaN is stable under this encoding.
      return "d" + (Object.is(value, -0) ? "0" : String(value));
    case "bigint":
      return "g" + value.toString();
    case "string":
      return "s" + value;
    case "function":
    case "symbol":
      return UNHASHABLE;
  }

  const obj = value as object;
  // A cycle: the value references a container already on this path. Emit a stable marker rather than
  // recursing — two structurally identical cyclic values still agree.
  if (seen.has(obj)) return "@cycle";
  seen.add(obj);

  // ── a domain's OWN identity, if it published one ────────────────────────────────────────────────
  const owned =
    (obj as { contentHash?: unknown }).contentHash ?? (obj as { digest?: unknown }).digest;
  if (typeof owned === "string" && owned.length > 0) return "h" + owned;

  // ── binary ──────────────────────────────────────────────────────────────────────────────────────
  if (value instanceof ArrayBuffer) return hashBytes(new Uint8Array(value));
  if (isTypedArray(value)) {
    // The constructor name participates: a Float32Array and a Uint8Array over the same bytes are
    // different values to every op that reads them.
    return obj.constructor.name + hashBytes(value);
  }
  if (value instanceof DataView) return "dv" + hashBytes(value);

  // ── well-known built-ins ────────────────────────────────────────────────────────────────────────
  if (value instanceof Date) return "D" + value.getTime();
  if (value instanceof RegExp) return "R" + value.source + "/" + value.flags;

  if (value instanceof Map) {
    // Iteration order in a Map is INSERTION order, which is not identity — sort the hashed pairs.
    const parts: string[] = [];
    let i = 0;
    for (const [k, v] of value) {
      if (i++ >= MAX_SCAN_ENTRIES) return UNHASHABLE;
      const kh = walk(k, depth + 1, seen);
      if (kh === UNHASHABLE) return UNHASHABLE;
      const vh = walk(v, depth + 1, seen);
      if (vh === UNHASHABLE) return UNHASHABLE;
      parts.push(kh + "=>" + vh);
    }
    return "M[" + parts.sort().join(",") + "]";
  }
  if (value instanceof Set) {
    const parts: string[] = [];
    let i = 0;
    for (const v of value) {
      if (i++ >= MAX_SCAN_ENTRIES) return UNHASHABLE;
      const vh = walk(v, depth + 1, seen);
      if (vh === UNHASHABLE) return UNHASHABLE;
      parts.push(vh);
    }
    return "S[" + parts.sort().join(",") + "]";
  }

  // ── arrays ──────────────────────────────────────────────────────────────────────────────────────
  if (Array.isArray(value)) {
    if (value.length > MAX_SCAN_ENTRIES) return UNHASHABLE;
    const parts: string[] = [];
    for (const v of value) {
      const vh = walk(v, depth + 1, seen);
      if (vh === UNHASHABLE) return UNHASHABLE;
      parts.push(vh);
    }
    return "[" + parts.join(",") + "]";
  }

  // ── plain objects only ──────────────────────────────────────────────────────────────────────────
  // A class instance is refused: its identity may live in a prototype, a private field, or a live
  // handle this module cannot see, and guessing produces the one failure mode that must never happen
  // here. `Object.create(null)` is a plain bag and is accepted.
  const proto = Object.getPrototypeOf(obj) as unknown;
  if (proto !== Object.prototype && proto !== null) return UNHASHABLE;

  const keys = Object.keys(obj as Record<string, unknown>).sort();
  if (keys.length > MAX_SCAN_ENTRIES) return UNHASHABLE;
  const parts: string[] = [];
  for (const k of keys) {
    const vh = walk((obj as Record<string, unknown>)[k], depth + 1, seen);
    if (vh === UNHASHABLE) return UNHASHABLE;
    parts.push(JSON.stringify(k) + ":" + vh);
  }
  return "{" + parts.join(",") + "}";
}

/**
 * Hash a node's whole OUTPUT map, or {@link UNHASHABLE} if any port's value resists.
 *
 * This is what makes the memo content-addressed: a node's downstream cone keys on THIS, so an edit that
 * leaves the outputs unchanged stops the invalidation cascade right here.
 */
export function hashOutputMap(outputs: Record<string, unknown>): string | Unhashable {
  const keys = Object.keys(outputs).sort();
  const parts: string[] = [];
  for (const k of keys) {
    const vh = hashValue(outputs[k]);
    if (vh === UNHASHABLE) return UNHASHABLE;
    parts.push(JSON.stringify(k) + ":" + vh);
  }
  return hashString("o{" + parts.join(",") + "}");
}
