/// <reference path="./pako.d.ts" />
/**
 * **Storing a pack of any size** — a received pack goes to the object store as it arrives, and its
 * `.idx` is built on the way, so no step holds the whole pack or all its objects in memory.
 *
 * Why: a Worker has 128 MB. Reading a 48 MiB push whole and indexing it in memory ended the request
 * with HTTP 503 (2026-10-12, docs/verification.md). Here the memory is bounded by settings, not by the
 * pack:
 *
 *  - pass 1 streams the pack bytes to {@link ObjectStore.writer} (R2: a multipart upload, two parts in
 *    memory) and inflates each object once as it passes, to hash it. A delta needs its base's content:
 *    the most recent resolved objects stay in a cache of {@link CACHE_BYTES};
 *  - git writes a base before its deltas, but often far before them. A delta whose base has left the
 *    cache (or is outside the pack, in a thin pack) waits. Pass 2 then knows exactly which objects are
 *    needed: one ranged read streams the stored pack again, skips the bytes nobody needs, and keeps
 *    each needed base only until its last delta. Bases over the budget wait for another read;
 *  - per object, the indexer keeps 46 bytes (offset, CRC-32, oid, kind, type, base, a slot by oid):
 *    19 MB for 410,000 objects.
 *
 * Measured on this repository's whole history (540 MiB, 406,004 objects): 2 reads of the stored pack,
 * at most 53 MiB of indexer memory, and a `.idx` identical to `git index-pack`'s.
 *
 * The `.idx` (version 2, the format git writes) is written last. A pack without its `.idx` is invisible
 * to every reader, so a failed or partial push leaves nothing that can be read.
 */
import ZStream from "pako/lib/zlib/zstream.js";
import * as zlib from "pako/lib/zlib/inflate.js";
import { CRC_START, crcByte, crcEnd, crcUpdate, sha1, sha1Stream } from "./sha1";
import type { ObjectStore, ObjectWriter } from "./types";

const EMPTY: Uint8Array = new Uint8Array(0);
const enc = new TextEncoder();

/** Resolved objects kept as delta bases, in pass 1 and again in each read of pass 2. */
export const CACHE_BYTES = 16 * 1024 * 1024;
/** A larger object is hashed as it streams and not kept (pass 2 rebuilds it if a delta needs it). */
export const CACHE_OBJECT_MAX = 8 * 1024 * 1024;
/** 46 bytes each: 1.5 million objects is 69 MB of index state, the most one request should hold. */
export const MAX_PACK_OBJECTS = 1_500_000;
/** Reads of the stored pack to resolve the deltas pass 1 could not; each read resolves all it can. */
const MAX_REREADS = 8;

export const OBJ_COMMIT = 1;
const OBJ_TREE = 2;
const OBJ_BLOB = 3;
export const OBJ_TAG = 4;
export const OBJ_OFS_DELTA = 6;
export const OBJ_REF_DELTA = 7;
export const TYPE_NAME = ["", "commit", "tree", "blob", "tag"] as const;
export type BaseType = typeof OBJ_COMMIT | typeof OBJ_TREE | typeof OBJ_BLOB | typeof OBJ_TAG;

export type GitObjectType = "commit" | "tree" | "blob" | "tag";

const Z_NO_FLUSH = 0;
const Z_OK = 0;
const Z_STREAM_END = 1;
const Z_BUF_ERROR = -5;

/** A zlib stream (git deflates each object with the zlib wrapper, window 15). */
function zstream(): ZStream {
  const strm = new ZStream();
  if (zlib.inflateInit2(strm, 15) !== Z_OK) throw new Error("zlib did not start");
  return strm;
}

/** Inflate one whole zlib stream that must give exactly `size` bytes. */
export function inflateExact(input: Uint8Array, size: number, at: number): Uint8Array {
  const strm = zstream();
  const out = new Uint8Array(size + 1);
  strm.input = input;
  strm.next_in = 0;
  strm.avail_in = input.length;
  strm.output = out;
  strm.next_out = 0;
  strm.avail_out = out.length;
  const status = zlib.inflate(strm, Z_NO_FLUSH);
  zlib.inflateEnd(strm);
  if (status !== Z_STREAM_END || strm.total_out !== size)
    throw new Error(`object at ${at} does not inflate to ${size} bytes: ${strm.msg || status}`);
  return out.subarray(0, size);
}

/** A byte stream read in place: `view()` shows the unread part of the current chunk. */
export class ByteSource {
  private buf = EMPTY;
  private pos = 0;
  private ended = false;
  private tap: ((chunk: Uint8Array) => Promise<void>) | null = null;

  constructor(private readonly pull: () => Promise<Uint8Array | null>) {}

  static fromStream(stream: ReadableStream<Uint8Array>): ByteSource {
    const reader = stream.getReader();
    return new ByteSource(async () => {
      const { value, done } = await reader.read();
      return done ? null : value;
    });
  }

  static fromBytes(bytes: Uint8Array): ByteSource {
    let given = false;
    return new ByteSource(async () => {
      if (given) return null;
      given = true;
      return bytes;
    });
  }

  /** The unread bytes of the current chunk; empty only at the end of the stream. */
  async view(): Promise<Uint8Array> {
    while (this.pos >= this.buf.length) {
      if (this.ended) return EMPTY;
      const next = await this.pull();
      if (!next) {
        this.ended = true;
        this.buf = EMPTY;
        this.pos = 0;
        return EMPTY;
      }
      this.buf = next;
      this.pos = 0;
      if (this.tap && next.length) await this.tap(next);
    }
    return this.buf.subarray(this.pos);
  }

  skip(n: number): void {
    this.pos += n;
  }

  async byte(): Promise<number> {
    const v = await this.view();
    if (!v.length) throw new Error("unexpected end of the request body");
    this.pos++;
    return v[0]!;
  }

  async bytes(n: number): Promise<Uint8Array> {
    const out = new Uint8Array(n);
    let got = 0;
    while (got < n) {
      const v = await this.view();
      if (!v.length) throw new Error("unexpected end of the request body");
      const take = Math.min(n - got, v.length);
      out.set(v.subarray(0, take), got);
      got += take;
      this.pos += take;
    }
    return out;
  }

  async discard(n: number): Promise<void> {
    while (n > 0) {
      const v = await this.view();
      if (!v.length) throw new Error("unexpected end of the stream");
      const take = Math.min(n, v.length);
      this.pos += take;
      n -= take;
    }
  }

  async atEnd(): Promise<boolean> {
    return (await this.view()).length === 0;
  }

  /** From now on, give every byte of the stream to `fn` once, in order (starting with the unread rest). */
  async startTap(fn: (chunk: Uint8Array) => Promise<void>): Promise<void> {
    this.tap = fn;
    const rest = this.buf.subarray(this.pos);
    if (rest.length) await fn(rest);
  }
}

/** SHA-1 of everything but the last 20 bytes seen — a pack's checksum covers all bytes before itself. */
class TrailerHash {
  private readonly sha = sha1Stream();
  tail = EMPTY;
  push(chunk: Uint8Array): void {
    if (chunk.length >= 20) {
      if (this.tail.length) this.sha.update(this.tail);
      this.sha.update(chunk.subarray(0, chunk.length - 20));
      this.tail = chunk.slice(chunk.length - 20);
      return;
    }
    const all = new Uint8Array(this.tail.length + chunk.length);
    all.set(this.tail);
    all.set(chunk, this.tail.length);
    if (all.length > 20) this.sha.update(all.subarray(0, all.length - 20));
    this.tail = all.length > 20 ? all.slice(all.length - 20) : all;
  }
  digest(): Promise<Uint8Array> {
    return this.sha.digest();
  }
}

export interface Resolved {
  type: BaseType;
  data: Uint8Array;
}

/** What keeping an object costs: its bytes and about what the engine spends on a small array and an entry. */
const cost = (value: Resolved) => value.data.length + 160;

/** Least recently used resolved objects, bounded by their total cost. */
export class ObjectCache {
  private readonly map = new Map<number, Resolved>();
  private bytes = 0;
  constructor(private readonly budget: number) {}
  get(i: number): Resolved | undefined {
    const hit = this.map.get(i);
    if (hit) {
      this.map.delete(i);
      this.map.set(i, hit);
    }
    return hit;
  }
  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }
  put(i: number, value: Resolved): void {
    if (value.data.length > CACHE_OBJECT_MAX || this.map.has(i)) return;
    this.map.set(i, value);
    this.bytes += cost(value);
    for (const [k, v] of this.map) {
      if (this.bytes <= this.budget) break;
      this.map.delete(k);
      this.bytes -= cost(v);
    }
  }
}

/** `<type> <size>\0`, the header git hashes with an object's content. */
export function objectHeader(type: BaseType, size: number): Uint8Array {
  return enc.encode(`${TYPE_NAME[type]} ${size}\0`);
}

/** A delta's base or result size: little-endian groups of 7 bits. */
function deltaSize(delta: Uint8Array, at: { i: number }): number {
  let size = 0;
  let shift = 0;
  let c: number;
  do {
    c = delta[at.i++]!;
    size += (c & 0x7f) * 2 ** shift;
    shift += 7;
  } while (c & 0x80);
  return size;
}

/** The size a delta builds (after checking the base size it was made against). */
function deltaTarget(delta: Uint8Array, base: Uint8Array): { size: number; at: number } {
  const at = { i: 0 };
  if (deltaSize(delta, at) !== base.length)
    throw new Error("delta base size does not match its base");
  const size = deltaSize(delta, at);
  return { size, at: at.i };
}

/** A delta's result in memory, after git's object header, ready to hash and to be a base. */
export function buildDelta(delta: Uint8Array, base: Resolved): Resolved & { wrapped: Uint8Array } {
  const { size } = deltaTarget(delta, base.data);
  const head = objectHeader(base.type, size);
  const wrapped = new Uint8Array(head.length + size);
  wrapped.set(head);
  let out = head.length;
  runDelta(delta, base.data, (bytes) => {
    wrapped.set(bytes, out);
    out += bytes.length;
  });
  return { type: base.type, data: wrapped.subarray(head.length), wrapped };
}

/** The oid of a delta's result, never holding the result (the next version of a large file). */
function hashDelta(delta: Uint8Array, base: Resolved): Promise<Uint8Array> {
  const hash = sha1Stream();
  hash.update(objectHeader(base.type, deltaTarget(delta, base.data).size));
  runDelta(delta, base.data, (bytes) => hash.update(bytes));
  return hash.digest();
}

/** Run a git delta over `base`, giving the result in order as views of `base` and `delta`. */
function runDelta(delta: Uint8Array, base: Uint8Array, emit: (bytes: Uint8Array) => void): void {
  const { size, at } = deltaTarget(delta, base);
  let out = 0;
  let i = at;
  while (i < delta.length) {
    const op = delta[i++]!;
    if (op & 0x80) {
      let off = 0;
      let len = 0;
      if (op & 0x01) off |= delta[i++]!;
      if (op & 0x02) off |= delta[i++]! << 8;
      if (op & 0x04) off |= delta[i++]! << 16;
      if (op & 0x08) off += delta[i++]! * 2 ** 24;
      if (op & 0x10) len |= delta[i++]!;
      if (op & 0x20) len |= delta[i++]! << 8;
      if (op & 0x40) len |= delta[i++]! << 16;
      if (len === 0) len = 0x10000;
      if (off + len > base.length || out + len > size)
        throw new Error("delta copies outside its base");
      emit(base.subarray(off, off + len));
      out += len;
    } else if (op) {
      if (out + op > size || i + op > delta.length) throw new Error("delta inserts past its end");
      emit(delta.subarray(i, i + op));
      out += op;
      i += op;
    } else throw new Error("delta has a reserved opcode");
  }
  if (out !== size) throw new Error("delta result size does not match");
}

export function hex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export interface StorePackOptions {
  /** An object outside this pack: the base of a thin pack's ref-delta. Null when the repo lacks it. */
  external?: (oid: string) => Promise<{ type: GitObjectType; data: Uint8Array } | null>;
  /** Bytes of resolved objects kept as delta bases (default {@link CACHE_BYTES}). */
  cacheBytes?: number;
  /**
   * Reads of the stored pack allowed for the deltas pass 1 could not resolve (default {@link MAX_REREADS}). With a
   * budget too small for the bases, each read resolves the deltas of about one base, so the reads a pack needs
   * follow how many bases it has, not its chain depth.
   */
  maxRereads?: number;
}

export interface StoredPack {
  /** `objects/pack/<name>.pack` and `.idx`. */
  name: string;
  objects: number;
  /** Reads of the stored pack, after the stream, for deltas whose base had left the cache. */
  rereads: number;
}

/**
 * Read a pack from `src` to its trailer, store it with its `.idx`, and return its name. A pack with no
 * objects stores nothing and returns null. On any error nothing readable is left and the error is thrown.
 */
export async function storePack(
  store: ObjectStore,
  src: ByteSource,
  opts: StorePackOptions = {},
): Promise<StoredPack | null> {
  const name = `pack-${crypto.randomUUID().replace(/-/g, "")}`;
  const packKey = `objects/pack/${name}.pack`;
  const writer: ObjectWriter = store.writer(packKey);
  const trailer = new TrailerHash();
  let stored = false;
  try {
    await src.startTap(async (chunk) => {
      trailer.push(chunk);
      await writer.write(chunk);
    });
    const result = await indexPack(store, src, packKey, trailer, opts, async () => {
      await writer.close();
      stored = true;
    });
    if (!result) {
      if (!stored) await writer.abort();
      else await store.delete(packKey);
      return null;
    }
    await store.put(`objects/pack/${name}.idx`, result.idx);
    return { name, objects: result.objects, rereads: result.rereads };
  } catch (e) {
    if (stored) await store.delete(packKey).catch(() => {});
    else await writer.abort().catch(() => {});
    throw e;
  }
}

async function indexPack(
  store: ObjectStore,
  src: ByteSource,
  packKey: string,
  trailer: TrailerHash,
  opts: StorePackOptions,
  closePack: () => Promise<void>,
): Promise<{ idx: Uint8Array; objects: number; rereads: number } | null> {
  const head = await src.bytes(12);
  const view = new DataView(head.buffer);
  if (view.getUint32(0) !== 0x5041434b) throw new Error("the body has no pack after its commands");
  const version = view.getUint32(4);
  if (version !== 2 && version !== 3) throw new Error(`pack version ${version} is not supported`);
  const count = view.getUint32(8);
  if (count > MAX_PACK_OBJECTS)
    throw new Error(`the pack has ${count} objects; one push takes at most ${MAX_PACK_OBJECTS}`);

  const offsets = new Float64Array(count);
  const crcs = new Uint32Array(count);
  const oids = new Uint8Array(count * 20);
  const kinds = new Uint8Array(count); // the type in the pack, deltas included
  const types = new Uint8Array(count); // the object's type once named; 0 while not
  const baseIndex = new Int32Array(count).fill(-1); // ofs-delta base
  const refBase = new Map<number, Uint8Array>(); // ref-delta base oid
  const cacheBytes = opts.cacheBytes ?? CACHE_BYTES;
  const cache = new ObjectCache(cacheBytes);
  const byOid = new OidTable(oids, count);
  const pending: number[] = [];
  let pos = 12;

  const named = (i: number, oid: Uint8Array, type: BaseType) => {
    oids.set(oid, i * 20);
    types[i] = type;
    byOid.add(i);
  };
  const resolve = async (i: number, type: BaseType, wrapped: Uint8Array, headLen: number) => {
    named(i, await sha1(wrapped), type);
    const value = { type, data: wrapped.subarray(headLen) };
    cache.put(i, value);
    return value;
  };
  const external = async (oid: Uint8Array): Promise<Resolved | null> => {
    const got = await opts.external?.(hex(oid));
    if (!got) return null;
    return { type: TYPE_NAME.indexOf(got.type) as BaseType, data: got.data };
  };
  /** The object at `offset` among the first `upto` (offsets only grow). */
  const indexAt = (offset: number, upto: number): number => {
    let lo = 0;
    let hi = upto - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid]! === offset) return mid;
      if (offsets[mid]! < offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  };

  // ── pass 1: the stream ──
  for (let i = 0; i < count; i++) {
    const start = pos;
    offsets[i] = start;
    let crc = CRC_START;
    let c = await src.byte();
    crc = crcByte(crc, c);
    pos++;
    const type = (c >> 4) & 7;
    kinds[i] = type;
    let size = c & 15;
    let shift = 4;
    while (c & 0x80) {
      c = await src.byte();
      crc = crcByte(crc, c);
      pos++;
      size += (c & 0x7f) * 2 ** shift;
      shift += 7;
    }
    if (type === OBJ_OFS_DELTA) {
      c = await src.byte();
      crc = crcByte(crc, c);
      pos++;
      let rel = c & 0x7f;
      while (c & 0x80) {
        c = await src.byte();
        crc = crcByte(crc, c);
        pos++;
        rel = (rel + 1) * 128 + (c & 0x7f);
      }
      const base = indexAt(start - rel, i);
      if (base < 0) throw new Error(`object at ${start} has no base at ${start - rel}`);
      baseIndex[i] = base;
    } else if (type === OBJ_REF_DELTA) {
      const oid = await src.bytes(20);
      crc = crcUpdate(crc, oid);
      pos += 20;
      refBase.set(i, oid);
    } else if (type < OBJ_COMMIT || type > OBJ_TAG) {
      throw new Error(`object at ${start} has the unknown type ${type}`);
    }

    // Inflate. A whole object up to the cache limit lands after its header, ready to hash; a larger
    // base object is hashed part by part and not kept.
    const isDelta = type === OBJ_OFS_DELTA || type === OBJ_REF_DELTA;
    const keep = isDelta || size <= CACHE_OBJECT_MAX;
    const head = isDelta ? EMPTY : objectHeader(type as BaseType, size);
    // One byte more than the object, so zlib always has room to reach its stream end.
    const whole = keep ? new Uint8Array(head.length + size + 1) : EMPTY;
    if (keep) whole.set(head);
    const streamHash = keep ? null : sha1Stream();
    streamHash?.update(head);
    const strm = zstream();
    strm.output = keep ? whole : new Uint8Array(1 << 16);
    strm.next_out = keep ? head.length : 0;
    strm.avail_out = strm.output.length - strm.next_out;
    let ended = false;
    while (!ended) {
      const v = await src.view();
      if (!v.length) throw new Error("unexpected end of the pack");
      strm.input = v;
      strm.next_in = 0;
      strm.avail_in = v.length;
      for (;;) {
        const status = zlib.inflate(strm, Z_NO_FLUSH);
        if (!keep && strm.next_out) {
          // The hash may read later; it gets this buffer, and zlib a new one.
          streamHash!.update(strm.output.subarray(0, strm.next_out));
          strm.output = new Uint8Array(1 << 16);
          strm.next_out = 0;
          strm.avail_out = strm.output.length;
        }
        if (status === Z_STREAM_END) ended = true;
        else if (status !== Z_OK && status !== Z_BUF_ERROR)
          throw new Error(`object at ${start} does not inflate: ${strm.msg || status}`);
        if (ended || strm.avail_in === 0) break;
        if (status === Z_BUF_ERROR || (keep && strm.avail_out === 0))
          throw new Error(`object at ${start} inflates past its size`);
      }
      const used = v.length - strm.avail_in;
      crc = crcUpdate(crc, v.subarray(0, used));
      src.skip(used);
      pos += used;
    }
    zlib.inflateEnd(strm);
    if (strm.total_out !== size)
      throw new Error(`object at ${start} inflates to ${strm.total_out} bytes, not ${size}`);
    crcs[i] = crcEnd(crc);

    if (!isDelta) {
      if (keep)
        await resolve(i, type as BaseType, whole.subarray(0, head.length + size), head.length);
      else named(i, await streamHash!.digest(), type as BaseType);
      continue;
    }
    let base: Resolved | null | undefined;
    if (type === OBJ_OFS_DELTA) base = cache.get(baseIndex[i]!);
    else {
      const inPack = byOid.find(refBase.get(i)!);
      base = inPack >= 0 ? cache.get(inPack) : await external(refBase.get(i)!);
    }
    if (!base) {
      pending.push(i);
      continue;
    }
    const delta = whole.subarray(0, size);
    if (deltaTarget(delta, base.data).size > CACHE_OBJECT_MAX) {
      // Too large to keep: hashed as it is built, and rebuilt in pass 2 if a later delta needs it.
      named(i, await hashDelta(delta, base), base.type);
      continue;
    }
    const out = buildDelta(delta, base);
    await resolve(i, out.type, out.wrapped, out.wrapped.length - out.data.length);
  }

  const checksum = await src.bytes(20);
  if (!(await src.atEnd())) throw new Error("the request body goes on after the pack's checksum");
  const computed = await trailer.digest();
  if (hex(computed) !== hex(checksum))
    throw new Error("the pack's checksum does not match its bytes");
  if (count === 0) return null;
  await closePack();

  // ── pass 2: objects whose base had left the cache (or was not yet known), from the stored pack ──
  // git writes a base before its deltas but often far before them, so a cache of recent objects misses
  // many. Now the waiting objects and the chains they need are known: one ranged read streams the stored
  // pack again, skips every byte nobody needs, and keeps each needed base only until its last delta.
  cache.clear();
  const packEnd = pos;
  const endOf = (i: number) => (i + 1 < count ? offsets[i + 1]! : packEnd);
  const isDelta = (i: number) => kinds[i] === OBJ_OFS_DELTA || kinds[i] === OBJ_REF_DELTA;
  /** The in-pack base of a delta, or -1 (outside the pack, or a ref-delta base not yet named). */
  const baseOf = (i: number) =>
    kinds[i] === OBJ_OFS_DELTA ? baseIndex[i]! : byOid.find(refBase.get(i)!);
  const maxRereads = opts.maxRereads ?? MAX_REREADS;
  let reads = 0;
  let waiting = pending;
  while (waiting.length) {
    if (++reads > maxRereads)
      throw new Error(`the pack's deltas did not resolve in ${maxRereads} reads of it`);
    // need[i]: how many objects this read will build from i's content.
    const need = new Int32Array(count);
    const stack: number[] = [];
    const mark = (b: number) => {
      stack.push(b);
      while (stack.length) {
        const x = stack.pop()!;
        // A named delta is rebuilt from its own base; a waiting one is in `waiting` and marks its own.
        if ((need[x] = need[x]! + 1) === 1 && isDelta(x) && types[x] !== 0) {
          const bx = baseOf(x);
          if (bx >= 0) stack.push(bx);
        }
      }
    };
    let first = waiting[0]!;
    for (const p of waiting) {
      const b = baseOf(p);
      if (b >= 0) mark(b);
    }
    for (let i = 0; i < first; i++) if (need[i]) first = Math.min(first, i);
    const last = waiting[waiting.length - 1]!;

    const body = await store.getStream(packKey, offsets[first]!, endOf(last) - offsets[first]!);
    if (!body) throw new Error("the stored pack cannot be read back");
    const again = ByteSource.fromStream(body);
    const kept = new Map<number, Resolved>();
    let keptBytes = 0;
    const take = (b: number): Resolved | undefined => {
      const hit = kept.get(b);
      if (hit && (need[b] = need[b]! - 1) === 0) {
        kept.delete(b);
        keptBytes -= cost(hit);
      }
      return hit;
    };
    const next: number[] = [];
    for (let i = first; i <= last; i++) {
      const length = endOf(i) - offsets[i]!;
      const waits = types[i] === 0;
      if (!waits && need[i] === 0) {
        await again.discard(length);
        continue;
      }
      const raw = await again.bytes(length);
      let at = 0;
      let c = raw[at++]!;
      let size = c & 15;
      let shift = 4;
      while (c & 0x80) {
        c = raw[at++]!;
        size += (c & 0x7f) * 2 ** shift;
        shift += 7;
      }
      if (kinds[i] === OBJ_OFS_DELTA) {
        do c = raw[at++]!;
        while (c & 0x80);
      } else if (kinds[i] === OBJ_REF_DELTA) at += 20;
      const data = inflateExact(raw.subarray(at), size, offsets[i]!);
      let value: Resolved | null = null;
      if (!isDelta(i)) value = { type: kinds[i] as BaseType, data };
      else {
        const b = baseOf(i);
        const base = b >= 0 ? take(b) : await external(refBase.get(i)!);
        if (base && need[i] === 0) {
          // Only its oid is wanted here.
          named(i, await hashDelta(data, base), base.type);
          continue;
        }
        if (base) {
          const out = buildDelta(data, base);
          if (waits) named(i, await sha1(out.wrapped), out.type);
          value = { type: out.type, data: out.data };
        }
      }
      if (!value) {
        if (waits) next.push(i);
        continue;
      }
      // Over the budget a base is not kept, and its deltas wait for the next read.
      if (need[i]! > 0 && (keptBytes + cost(value) <= cacheBytes || kept.size === 0)) {
        kept.set(i, value);
        keptBytes += cost(value);
      }
    }
    if (next.length === waiting.length) {
      const oid = refBase.get(next[0]!);
      throw new Error(
        `the pack needs ${oid ? hex(oid) : "a base"}, which the repository does not have`,
      );
    }
    waiting = next;
  }

  return {
    idx: await writeIdx(count, oids, crcs, offsets, checksum),
    objects: count,
    rereads: reads,
  };
}

function compareOid(oids: Uint8Array, a: number, b: number): number {
  const x = a * 20;
  const y = b * 20;
  for (let k = 0; k < 20; k++) {
    const d = oids[x + k]! - oids[y + k]!;
    if (d) return d;
  }
  return 0;
}

/** Objects of this pack by oid: open addressing over indexes into `oids`, 8 bytes per object. */
export class OidTable {
  private readonly slots: Int32Array;
  private readonly mask: number;
  constructor(
    private readonly oids: Uint8Array,
    count: number,
  ) {
    let size = 16;
    while (size < count * 2) size *= 2;
    this.slots = new Int32Array(size).fill(-1);
    this.mask = size - 1;
  }
  private slot(oid: Uint8Array, at: number): number {
    return (
      ((oid[at]! << 24) | (oid[at + 1]! << 16) | (oid[at + 2]! << 8) | oid[at + 3]!) & this.mask
    );
  }
  add(i: number): void {
    let s = this.slot(this.oids, i * 20);
    while (this.slots[s] !== -1) s = (s + 1) & this.mask;
    this.slots[s] = i;
  }
  /** The index of `oid`, or -1. */
  find(oid: Uint8Array): number {
    let s = this.slot(oid, 0);
    for (let i = this.slots[s]!; i !== -1; s = (s + 1) & this.mask, i = this.slots[s]!) {
      let k = 0;
      while (k < 20 && this.oids[i * 20 + k] === oid[k]) k++;
      if (k === 20) return i;
    }
    return -1;
  }
}

/** The pack index, version 2 (git's `Documentation/gitformat-pack.txt`). */
async function writeIdx(
  count: number,
  oids: Uint8Array,
  crcs: Uint32Array,
  offsets: Float64Array,
  packChecksum: Uint8Array,
): Promise<Uint8Array> {
  const order = Int32Array.from({ length: count }, (_, i) => i);
  order.sort((a, b) => compareOid(oids, a, b));
  let large = 0;
  for (let i = 0; i < count; i++) if (offsets[i]! >= 0x80000000) large++;
  const size = 8 + 256 * 4 + count * 28 + large * 8 + 40;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0xff744f63);
  v.setUint32(4, 2);
  const fanout = new Uint32Array(256);
  for (let i = 0; i < count; i++) fanout[oids[i * 20]!]!++;
  let running = 0;
  for (let b = 0; b < 256; b++) {
    running += fanout[b]!;
    v.setUint32(8 + b * 4, running);
  }
  const names = 8 + 1024;
  const crcAt = names + count * 20;
  const offAt = crcAt + count * 4;
  const largeAt = offAt + count * 4;
  let nextLarge = 0;
  for (let k = 0; k < count; k++) {
    const i = order[k]!;
    out.set(oids.subarray(i * 20, i * 20 + 20), names + k * 20);
    v.setUint32(crcAt + k * 4, crcs[i]!);
    const off = offsets[i]!;
    if (off < 0x80000000) v.setUint32(offAt + k * 4, off);
    else {
      v.setUint32(offAt + k * 4, (0x80000000 | nextLarge) >>> 0);
      v.setUint32(largeAt + nextLarge * 8, Math.floor(off / 2 ** 32));
      v.setUint32(largeAt + nextLarge * 8 + 4, off >>> 0);
      nextLarge++;
    }
  }
  out.set(packChecksum, size - 40);
  out.set(await sha1(out.subarray(0, size - 20)), size - 20);
  return out;
}
