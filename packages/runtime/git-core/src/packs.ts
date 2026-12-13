/**
 * **Reading objects from stored packs by byte range** — every read of a hosted repo goes through here,
 * so no read holds a whole pack.
 *
 * Why: a Worker has 128 MB, and a repo's packs can be far larger (this repository: 685 MiB). Each pack's
 * `.idx` (version 2, written by `storePack`) gives an object's offset; the object's bytes end where the
 * next object in the pack starts. One ranged read gets them. A delta names its base by offset (same pack)
 * or by oid (any pack, or a loose object); the chain is read the same way, back to a whole object, and
 * then applied forward.
 *
 * Memory is bounded by settings and by the size of one object, never by the pack:
 *  - each `.idx` is held as it is stored (28 bytes per object: 11 MiB for 406,000 objects), and, once an
 *    object's end is needed, its offsets in order (12 bytes per object);
 *  - pack bytes are read in blocks of {@link BLOCK} and the latest {@link BLOCK_CACHE} bytes of blocks are
 *    kept, so the many small objects near each other (commits, trees) cost one read per block;
 *  - resolved objects (delta bases) are kept in an LRU of {@link CACHE_BYTES}.
 */
import ZStream from "pako/lib/zlib/zstream.js";
import * as zlib from "pako/lib/zlib/inflate.js";
import {
  ByteSource,
  CACHE_BYTES,
  OBJ_OFS_DELTA,
  OBJ_REF_DELTA,
  ObjectCache,
  TYPE_NAME,
  buildDelta,
  hex,
  inflateExact,
  type BaseType,
  type GitObjectType,
  type Resolved,
} from "./packfile";
import type { ObjectStore } from "./types";

/** The unit of a cached pack read. */
const BLOCK = 64 * 1024;
/** Pack bytes kept from earlier reads. */
const BLOCK_CACHE = 8 * 1024 * 1024;
/** A read longer than this goes straight to the store and is not cached. */
const DIRECT_READ = 1024 * 1024;
/** Keys under `objects/pack/` to list; each pack is two keys. */
const MAX_PACK_KEYS = 20_000;

export interface GitObject {
  type: GitObjectType;
  data: Uint8Array;
}

/** An object's place: a pack and its offset in it. */
export interface Location {
  pack: PackIndex;
  offset: number;
}

/** The header of one entry of a pack. */
export interface EntryHeader {
  /** 1–4 (whole objects), 6 (offset delta) or 7 (ref delta). */
  kind: number;
  /** The inflated size: of the object, or of the delta. */
  size: number;
  /** Bytes of the header (with the delta's base offset or oid): the zlib stream starts here. */
  length: number;
  /** An offset delta's base, as an absolute offset in the same pack. */
  baseOffset?: number;
  /** A ref delta's base oid. */
  baseOid?: Uint8Array;
}

/** Parse the header of the entry whose bytes start `raw`. */
export function parseEntryHeader(raw: Uint8Array, offset: number): EntryHeader {
  let at = 0;
  let c = raw[at++]!;
  const kind = (c >> 4) & 7;
  let size = c & 15;
  let shift = 4;
  while (c & 0x80) {
    c = raw[at++]!;
    size += (c & 0x7f) * 2 ** shift;
    shift += 7;
  }
  if (kind === OBJ_OFS_DELTA) {
    c = raw[at++]!;
    let rel = c & 0x7f;
    while (c & 0x80) {
      c = raw[at++]!;
      rel = (rel + 1) * 128 + (c & 0x7f);
    }
    return { kind, size, length: at, baseOffset: offset - rel };
  }
  if (kind === OBJ_REF_DELTA)
    return { kind, size, length: at + 20, baseOid: raw.slice(at, at + 20) };
  if (kind < 1 || kind > 4) throw new Error(`object at ${offset} has the unknown type ${kind}`);
  return { kind, size, length: at };
}

/** A header can be at most this long: 10 bytes of type and size, then 20 of base oid or 10 of offset. */
export const MAX_HEADER = 32;

function oidBytes(oid: string): Uint8Array {
  const out = new Uint8Array(20);
  for (let i = 0; i < 20; i++) out[i] = parseInt(oid.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** One stored pack: its `.idx` (version 2), read in place. */
export class PackIndex {
  readonly count: number;
  private readonly view: DataView;
  private readonly namesAt = 8 + 1024;
  private readonly offAt: number;
  private readonly largeAt: number;
  /** Offsets in pack order, and each one's position in the `.idx`. Built when first needed. */
  private sorted: Float64Array | null = null;
  private sortedPos: Int32Array | null = null;

  constructor(
    /** `objects/pack/<name>.pack`. */
    readonly packKey: string,
    readonly idx: Uint8Array,
    /** The `.pack` file's size; its objects end 20 bytes before (the checksum). */
    readonly packSize: number,
    /** A number for this pack, unique among the packs of one reader. */
    readonly id: number,
  ) {
    this.view = new DataView(idx.buffer, idx.byteOffset, idx.byteLength);
    if (this.view.getUint32(0) !== 0xff744f63 || this.view.getUint32(4) !== 2)
      throw new Error(`${packKey}: the index is not a version 2 pack index`);
    this.count = this.view.getUint32(8 + 255 * 4);
    this.offAt = this.namesAt + this.count * 24;
    this.largeAt = this.offAt + this.count * 4;
  }

  /** The position of `oid` in the `.idx`, or -1. */
  find(oid: Uint8Array): number {
    const first = oid[0]!;
    let lo = first ? this.view.getUint32(8 + (first - 1) * 4) : 0;
    let hi = this.view.getUint32(8 + first * 4) - 1;
    const idx = this.idx;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const at = this.namesAt + mid * 20;
      let d = 0;
      for (let k = 0; k < 20 && d === 0; k++) d = idx[at + k]! - oid[k]!;
      if (d === 0) return mid;
      if (d < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  oidAt(pos: number): Uint8Array {
    return this.idx.subarray(this.namesAt + pos * 20, this.namesAt + pos * 20 + 20);
  }

  offsetAt(pos: number): number {
    const off = this.view.getUint32(this.offAt + pos * 4);
    if (!(off & 0x80000000)) return off;
    const at = this.largeAt + (off & 0x7fffffff) * 8;
    return this.view.getUint32(at) * 2 ** 32 + this.view.getUint32(at + 4);
  }

  /** The offsets of the pack's objects in pack order, and each one's `.idx` position. */
  order(): { offsets: Float64Array; positions: Int32Array } {
    if (!this.sorted) {
      const offsets = new Float64Array(this.count);
      for (let i = 0; i < this.count; i++) offsets[i] = this.offsetAt(i);
      const positions = Int32Array.from({ length: this.count }, (_, i) => i);
      positions.sort((a, b) => offsets[a]! - offsets[b]!);
      const sorted = new Float64Array(this.count);
      for (let k = 0; k < this.count; k++) sorted[k] = offsets[positions[k]!]!;
      this.sorted = sorted;
      this.sortedPos = positions;
    }
    return { offsets: this.sorted, positions: this.sortedPos! };
  }

  /** The rank (pack order) of the object at `offset`, or -1. */
  rankOf(offset: number): number {
    const { offsets } = this.order();
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid] === offset) return mid;
      if (offsets[mid]! < offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  /** Where the object at `offset` ends: the next object's offset, or the checksum. */
  endOf(offset: number): number {
    const rank = this.rankOf(offset);
    if (rank < 0) throw new Error(`${this.packKey} has no object at ${offset}`);
    const { offsets } = this.order();
    return rank + 1 < offsets.length ? offsets[rank + 1]! : this.packSize - 20;
  }

  /** The oid of the object at `offset`. */
  oidAtOffset(offset: number): Uint8Array {
    const rank = this.rankOf(offset);
    if (rank < 0) throw new Error(`${this.packKey} has no object at ${offset}`);
    return this.oidAt(this.order().positions[rank]!);
  }
}

/** Least recently used pack blocks, bounded by their total size. */
class BlockCache {
  private readonly map = new Map<string, Uint8Array>();
  private bytes = 0;
  get(key: string): Uint8Array | undefined {
    const hit = this.map.get(key);
    if (hit) {
      this.map.delete(key);
      this.map.set(key, hit);
    }
    return hit;
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
  put(key: string, block: Uint8Array): void {
    if (this.map.has(key)) return;
    this.map.set(key, block);
    this.bytes += block.length;
    for (const [k, v] of this.map) {
      if (this.bytes <= BLOCK_CACHE) break;
      this.map.delete(k);
      this.bytes -= v.length;
    }
  }
}

/** Read a whole stream into one array of `length` bytes. */
async function readAll(stream: ReadableStream<Uint8Array>, length: number): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  const reader = stream.getReader();
  let got = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (got + value.length > length) throw new Error("the store gave more bytes than asked for");
    out.set(value, got);
    got += value.length;
  }
  if (got !== length) throw new Error(`the store gave ${got} bytes, not ${length}`);
  return out;
}

/** Inflate a whole zlib stream of unknown size (a loose object). */
export function inflateAll(input: Uint8Array): Uint8Array {
  const strm = new ZStream();
  zlib.inflateInit2(strm, 15);
  strm.input = input;
  strm.next_in = 0;
  strm.avail_in = input.length;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const out = new Uint8Array(Math.max(1 << 16, input.length * 2));
    strm.output = out;
    strm.next_out = 0;
    strm.avail_out = out.length;
    const status = zlib.inflate(strm, 0);
    parts.push(out.subarray(0, strm.next_out));
    total += strm.next_out;
    if (status === 1) break;
    if (status !== 0 || (strm.next_out === 0 && strm.avail_in === 0))
      throw new Error(`a loose object does not inflate: ${strm.msg || status}`);
  }
  zlib.inflateEnd(strm);
  if (parts.length === 1) return parts[0]!;
  const all = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** A loose object's bytes (inflated `<type> <size>\0<content>`) as type and content. */
export function parseLoose(wrapped: Uint8Array, oid: string): GitObject {
  const nul = wrapped.indexOf(0);
  const head = new TextDecoder().decode(wrapped.subarray(0, nul));
  const m = /^(commit|tree|blob|tag) (\d+)$/.exec(head);
  if (!m || Number(m[2]) !== wrapped.length - nul - 1)
    throw new Error(`loose object ${oid} has a bad header`);
  return { type: m[1] as GitObjectType, data: wrapped.subarray(nul + 1) };
}

export const looseKey = (oid: string) => `objects/${oid.slice(0, 2)}/${oid.slice(2)}`;

/**
 * The packs of one repo, and its loose objects, read by range. Open one per request: it does not see a
 * pack stored after it was opened.
 */
export class Packs {
  /** Store round-trips spent (each `.idx`, each block or direct range, each loose object). */
  reads = 0;
  private readonly blocks = new BlockCache();
  private readonly objects: ObjectCache;

  private constructor(
    private readonly store: ObjectStore,
    readonly packs: PackIndex[],
    cacheBytes: number,
  ) {
    this.objects = new ObjectCache(cacheBytes);
  }

  /**
   * Load every pack's `.idx`. `listing` is the repo's keys when the caller already has them; a pack
   * whose `.idx` is missing is not yet stored (or failed) and is not read.
   */
  static async open(
    store: ObjectStore,
    listing?: Iterable<{ key: string; size: number }>,
    opts: { cacheBytes?: number } = {},
  ): Promise<Packs> {
    const keys =
      listing ?? (await store.list("objects/pack/", MAX_PACK_KEYS)).slice(0, MAX_PACK_KEYS);
    const sizes = new Map<string, number>();
    for (const { key, size } of keys)
      if (key.startsWith("objects/pack/pack-")) sizes.set(key, size);
    const packs: PackIndex[] = [];
    let reads = 0;
    for (const [key, size] of sizes) {
      if (!key.endsWith(".pack")) continue;
      const idxKey = key.replace(/\.pack$/, ".idx");
      if (!sizes.has(idxKey)) continue;
      reads++;
      const idx = await store.get(idxKey);
      if (!idx) continue;
      packs.push(new PackIndex(key, idx, size, packs.length));
    }
    const out = new Packs(store, packs, opts.cacheBytes ?? CACHE_BYTES);
    out.reads = reads;
    return out;
  }

  /** Where `oid` is in a pack, or null (it may be loose). */
  locate(oid: string | Uint8Array): Location | null {
    const bytes = typeof oid === "string" ? oidBytes(oid) : oid;
    for (const pack of this.packs) {
      const pos = pack.find(bytes);
      if (pos >= 0) return { pack, offset: pack.offsetAt(pos) };
    }
    return null;
  }

  /** Bytes `[start, end)` of a pack. Small ranges go through the block cache. */
  async bytes(pack: PackIndex, start: number, end: number): Promise<Uint8Array> {
    if (end - start > DIRECT_READ) {
      this.reads++;
      const body = await this.store.getStream(pack.packKey, start, end - start);
      if (!body) throw new Error(`${pack.packKey} cannot be read`);
      return readAll(body, end - start);
    }
    const first = Math.floor(start / BLOCK);
    const last = Math.floor((end - 1) / BLOCK);
    const blocks: Uint8Array[] = [];
    let b = first;
    while (b <= last) {
      const cached = this.blocks.get(`${pack.id}:${b}`);
      if (cached) {
        blocks.push(cached);
        b++;
        continue;
      }
      // The missing blocks from here on, in one read.
      let to = b;
      while (to < last && !this.blocks.has(`${pack.id}:${to + 1}`)) to++;
      const from = b * BLOCK;
      const until = Math.min((to + 1) * BLOCK, pack.packSize);
      this.reads++;
      const body = await this.store.getStream(pack.packKey, from, until - from);
      if (!body) throw new Error(`${pack.packKey} cannot be read`);
      const got = await readAll(body, until - from);
      for (let k = b; k <= to; k++) {
        const piece = got.slice((k - b) * BLOCK, Math.min((k - b + 1) * BLOCK, got.length));
        this.blocks.put(`${pack.id}:${k}`, piece);
        blocks.push(piece);
      }
      b = to + 1;
    }
    const out = new Uint8Array(end - start);
    let at = 0;
    let pos = first * BLOCK;
    for (const block of blocks) {
      const from = Math.max(start - pos, 0);
      const to = Math.min(end - pos, block.length);
      if (to > from) {
        out.set(block.subarray(from, to), at);
        at += to - from;
      }
      pos += block.length;
    }
    return out;
  }

  /** The bytes `[start, end)` of a pack as a stream (a large object copied as it is). */
  async stream(pack: PackIndex, start: number, end: number): Promise<ByteSource> {
    this.reads++;
    const body = await this.store.getStream(pack.packKey, start, end - start);
    if (!body) throw new Error(`${pack.packKey} cannot be read`);
    return ByteSource.fromStream(body);
  }

  /** The header of the entry at `offset`. */
  async header(pack: PackIndex, offset: number): Promise<EntryHeader> {
    const end = Math.min(pack.endOf(offset), offset + MAX_HEADER);
    return parseEntryHeader(await this.bytes(pack, offset, end), offset);
  }

  /** A loose object, or null. */
  async readLoose(oid: string): Promise<GitObject | null> {
    this.reads++;
    const raw = await this.store.get(looseKey(oid));
    return raw ? parseLoose(inflateAll(raw), oid) : null;
  }

  /** An object from a pack or loose, or null when the repo does not have it. */
  async read(oid: string): Promise<GitObject | null> {
    const at = this.locate(oid);
    if (at) return this.readAt(at.pack, at.offset);
    return this.readLoose(oid);
  }

  /** The object at `offset` of `pack`, its delta chain resolved by ranged reads. */
  async readAt(pack: PackIndex, offset: number): Promise<GitObject> {
    const chain: Array<{ key: number; delta: Uint8Array }> = [];
    let base: Resolved | null = null;
    let cur = { pack, offset };
    for (;;) {
      const key = cur.pack.id * 2 ** 40 + cur.offset;
      const hit = this.objects.get(key);
      if (hit) {
        base = hit;
        break;
      }
      const raw = await this.bytes(cur.pack, cur.offset, cur.pack.endOf(cur.offset));
      const head = parseEntryHeader(raw, cur.offset);
      const data = inflateExact(raw.subarray(head.length), head.size, cur.offset);
      if (head.kind < OBJ_OFS_DELTA) {
        base = { type: head.kind as BaseType, data };
        this.objects.put(key, base);
        break;
      }
      chain.push({ key, delta: data });
      if (chain.length > 10_000) throw new Error(`a delta chain at ${offset} does not end`);
      if (head.baseOffset !== undefined) {
        cur = { pack: cur.pack, offset: head.baseOffset };
        continue;
      }
      const at = this.locate(head.baseOid!);
      if (at) {
        cur = at;
        continue;
      }
      const loose = await this.readLoose(hex(head.baseOid!));
      if (!loose) throw new Error(`the repository lacks ${hex(head.baseOid!)}, a delta base`);
      base = { type: TYPE_NAME.indexOf(loose.type) as BaseType, data: loose.data };
      break;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const out = buildDelta(chain[i]!.delta, base!);
      base = { type: out.type, data: out.data };
      this.objects.put(chain[i]!.key, base);
    }
    return { type: TYPE_NAME[base!.type] as GitObjectType, data: base!.data };
  }
}
