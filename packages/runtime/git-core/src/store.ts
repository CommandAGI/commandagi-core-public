/**
 * An isomorphic-git filesystem over an {@link ObjectStore} — the bare repo, as a filesystem.
 *
 * isomorphic-git makes many small fs calls per operation, so the shape of this adapter is the whole
 * performance story:
 *
 *  - **`prime()` first.** One listing pulls every key + size into memory, after which readdir/stat and
 *    the hundreds of "does this loose object exist?" probes cost ZERO round-trips. Without it, a
 *    single clone or CI run is thousands of 404s.
 *  - **Packed objects by range.** isomorphic-git would read a whole `.pack` to get one object. Here it
 *    never sees a pack: `objects/pack/` lists empty, and a packed object is answered at its loose
 *    path, read by byte range through the `.idx` ({@link Packs}). So no read holds a whole pack, and a
 *    repo of any size can be browsed in a Worker's 128 MB (docs/api-worker.md § hosted repos).
 *  - **Write-through.** Writes land in the store immediately AND in the cache, so a freshly indexed
 *    pack is readable in the same request.
 *  - **`stage()`** writes to memory only — see the method for why refs must never round-trip here.
 *
 * Bare-repo only: no symlinks, no mode bits (nothing checks out a working tree here). Mount it at
 * isomorphic-git `dir = gitdir = "/"`; paths arrive as `/objects/…`, `/HEAD`, etc.
 */
import { Packs } from "./packs";
import { objectHeader, TYPE_NAME, type BaseType } from "./packfile";
import type { ObjectStore } from "./types";

const LOOSE = /^objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/;

/**
 * `bytes` as a zlib stream of stored (not compressed) blocks: what a loose object file is, without the
 * cost of compressing bytes that isomorphic-git inflates at once.
 */
export function zlibStored(bytes: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(2 + blocks * 5 + bytes.length + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let at = 2;
  for (let b = 0; b < blocks; b++) {
    const from = b * 65535;
    const len = Math.min(65535, bytes.length - from);
    out[at++] = b === blocks - 1 ? 1 : 0;
    out[at++] = len & 0xff;
    out[at++] = len >> 8;
    out[at++] = ~len & 0xff;
    out[at++] = (~len >> 8) & 0xff;
    out.set(bytes.subarray(from, from + len), at);
    at += len;
  }
  let a = 1;
  let d = 0;
  for (let i = 0; i < bytes.length; ) {
    const stop = Math.min(bytes.length, i + 5552);
    for (; i < stop; i++) {
      a += bytes[i]!;
      d += a;
    }
    a %= 65521;
    d %= 65521;
  }
  new DataView(out.buffer).setUint32(at, ((d << 16) | a) >>> 0);
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function enoent(path: string): Error {
  const e = new Error(`ENOENT: no such file or directory, '${path}'`) as Error & { code: string };
  e.code = "ENOENT";
  return e;
}

interface StatLike {
  type: "file" | "dir";
  mode: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  uid: number;
  gid: number;
  dev: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

function statOf(type: "file" | "dir", size: number): StatLike {
  return {
    type,
    mode: type === "file" ? 0o100644 : 0o040000,
    size,
    mtimeMs: 0,
    ctimeMs: 0,
    ino: 0,
    uid: 1,
    gid: 1,
    dev: 1,
    isFile: () => type === "file",
    isDirectory: () => type === "dir",
    isSymbolicLink: () => false,
  };
}

export class ObjectStoreFs {
  /** isomorphic-git accepts `{ promises }`; we are both the fs and its promises object. */
  readonly promises: ObjectStoreFs;
  private readonly store: ObjectStore;
  private readonly prefix: string;
  private readonly cache = new Map<string, Uint8Array>();
  private readonly written = new Set<string>();
  /** After prime(): rel → size for every key under the prefix. Null until primed. */
  private keys: Map<string, number> | null = null;
  /** Count of actual store round-trips (`store.get` calls that missed the cache). This is the real cost
   *  a Worker request pays — each is a sequential ~30–60ms fetch — so it, not the number of LOGICAL
   *  object reads, is what the GC mark budgets against. Packed objects share block reads ({@link reads}
   *  adds the packs' own), which is why repacking cuts the mark's read cost. */
  private storeReads = 0;
  /** The repo's packs, opened at the first object a loose read does not find. */
  private packs: Promise<Packs> | null = null;

  /** Actual store round-trips spent so far (cache misses and pack reads). See {@link storeReads}. */
  get reads(): number {
    return this.storeReads + (this.openedPacks?.reads ?? 0);
  }
  private openedPacks: Packs | null = null;

  /** The repo's packs, read by range (also what `uploadPack` and a thin push use). */
  packed(): Promise<Packs> {
    this.packs ??= (async () => {
      const listing =
        this.keys && this.keysComplete
          ? [...this.keys].map(([key, size]) => ({ key, size }))
          : undefined;
      const packs = await Packs.open(this.scoped(), listing);
      this.openedPacks = packs;
      return packs;
    })();
    return this.packs;
  }

  /** The loose objects' oids, from the listing; null when the listing was not complete. */
  looseOids(): string[] | null {
    if (!this.keys || !this.keysComplete) return null;
    const out: string[] = [];
    for (const k of this.keys.keys()) {
      const m = LOOSE.exec(k);
      if (m) out.push(m[1]! + m[2]!);
    }
    return out;
  }

  /** The store as the repo sees it: keys relative to {@link prefix}. */
  private scoped(): ObjectStore {
    if (!this.prefix) return this.store;
    const { store, prefix } = this;
    return {
      get: (key) => store.get(prefix + key),
      getStream: (key, offset, length) => store.getStream(prefix + key, offset, length),
      put: (key, bytes) => store.put(prefix + key, bytes),
      writer: (key) => store.writer(prefix + key),
      delete: (key) => store.delete(prefix + key),
      list: async (p, limit) =>
        (await store.list(prefix + p, limit)).map((o) => ({ ...o, key: o.key.slice(prefix.length) })),
    };
  }

  /** A packed object at its loose path: the bytes of a loose object file, or null. */
  private async fromPack(rel: string): Promise<Uint8Array | null> {
    const m = LOOSE.exec(rel);
    if (!m) return null;
    const packs = await this.packed();
    const at = packs.locate(m[1]! + m[2]!);
    if (!at) return null;
    const { type, data } = await packs.readAt(at.pack, at.offset);
    const head = objectHeader(TYPE_NAME.indexOf(type) as BaseType, data.length);
    const wrapped = new Uint8Array(head.length + data.length);
    wrapped.set(head);
    wrapped.set(data, head.length);
    return zlibStored(wrapped);
  }

  /** Whether a packed object is at this loose path. */
  private async inPack(rel: string): Promise<boolean> {
    const m = LOOSE.exec(rel);
    return !!m && !!(await this.packed()).locate(m[1]! + m[2]!);
  }

  constructor(store: ObjectStore, prefix = "") {
    this.store = store;
    this.prefix = prefix ? (prefix.endsWith("/") ? prefix : `${prefix}/`) : "";
    this.promises = this;
  }

  /**
   * Pull the key listing into memory so subsequent metadata ops never touch the store.
   *
   * BOUNDED, and the bound changes what the map means. Below the cap the listing is COMPLETE, so a key
   * missing from it is proof the object does not exist and the read can be skipped — that is the whole
   * win, and it is what kills the loose-object probe storm. Above the cap the listing is a PREFIX, and
   * treating it as authoritative would answer ENOENT for objects that are really there: a repo that
   * appears corrupt rather than slow. So a truncated prime degrades to a positive-only cache — a hit
   * still avoids a fetch, a miss falls through to the store.
   *
   * The cap matters now in a way it did not before: mirrors pull in foreign repos of arbitrary size,
   * and our own commit path writes loose objects (a blob, a tree per level, a commit — each its own
   * key), so a long-lived repo accumulates them. Listing is paged, so an unbounded prime is also an
   * unbounded number of subrequests, which a Worker will refuse outright.
   */
  async prime(limit = ObjectStoreFs.PRIME_LIMIT): Promise<void> {
    const keys = new Map<string, number>();
    const listing = await this.store.list(this.prefix, limit + 1);
    for (const o of listing.slice(0, limit)) keys.set(o.key.slice(this.prefix.length), o.size);
    this.keys = keys;
    this.keysComplete = listing.length <= limit;
  }

  /** Keys to page in before giving up on a complete map (~a few MB of Map, tens of list pages). */
  static PRIME_LIMIT = 50_000;

  /** True when {@link keys} is the whole listing, so a miss is proof of absence. */
  private keysComplete = false;

  /** Whether the last prime saw the entire repo — false means large-repo degraded mode. */
  get primedFully(): boolean {
    return this.keys !== null && this.keysComplete;
  }

  private rel(path: string): string {
    return path.replace(/^\/+/, "");
  }
  private key(rel: string): string {
    return this.prefix + rel;
  }

  async readFile(
    path: string,
    opts?: { encoding?: string } | string,
  ): Promise<Uint8Array | string> {
    const rel = this.rel(path);
    let bytes = this.cache.get(rel);
    if (!bytes) {
      // A packed object first (its place is in memory); not cached here: the packs keep their own
      // bounded caches.
      const packed = this.keys?.has(rel) ? null : await this.fromPack(rel);
      if (packed) bytes = packed;
      else {
        // A miss is proof of absence ONLY when the map is complete; otherwise fall through and ask.
        if (this.keys && this.keysComplete && !this.keys.has(rel)) throw enoent(path);
        this.storeReads++;
        const got = await this.store.get(this.key(rel));
        if (!got) throw enoent(path);
        bytes = got;
        this.cache.set(rel, bytes);
      }
    }
    const encoding = typeof opts === "string" ? opts : opts?.encoding;
    return encoding ? dec.decode(bytes) : bytes;
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const rel = this.rel(path);
    const bytes =
      typeof data === "string"
        ? enc.encode(data)
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data);
    this.cache.set(rel, bytes);
    this.written.add(rel);
    this.keys?.set(rel, bytes.byteLength);
    await this.store.put(this.key(rel), bytes);
  }

  /**
   * Write into the in-memory layer ONLY — never to the object store.
   *
   * This exists for refs. Refs live in a {@link RefStore}, not in the object store: that store is the
   * transactional source of truth a push compare-and-swaps. isomorphic-git, though, resolves
   * `HEAD`/`refs/heads/*` through the filesystem, so every read has to materialize them somewhere.
   * Doing that with `writeFile` would put a ref file into the object store on every READ — a second,
   * silently-diverging copy of the one piece of state that must have exactly one owner, at the cost of
   * a write per page view. Staging keeps the reader honest: refs enter the fs, the ref store stays the
   * only writer of record, and nothing outlives the request.
   */
  stage(path: string, data: Uint8Array | string): void {
    const rel = this.rel(path);
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    this.cache.set(rel, bytes);
    this.keys?.set(rel, bytes.byteLength);
  }

  async unlink(path: string): Promise<void> {
    const rel = this.rel(path);
    this.cache.delete(rel);
    this.written.delete(rel);
    this.keys?.delete(rel);
    await this.store.delete(this.key(rel));
  }

  async readdir(path: string): Promise<string[]> {
    const rel = this.rel(path);
    // isomorphic-git reads a listed pack whole; its objects are answered at their loose paths instead.
    if (rel.replace(/\/+$/, "") === "objects/pack") return [];
    const base = rel ? rel.replace(/\/?$/, "/") : "";
    const names = new Set<string>();
    if (this.keys && this.keysComplete) {
      for (const k of this.keys.keys()) {
        if (base && !k.startsWith(base)) continue;
        const seg = k.slice(base.length).split("/")[0];
        if (seg) names.add(seg);
      }
      return [...names];
    }
    for (const o of await this.store.list(this.key(base), ObjectStoreFs.PRIME_LIMIT)) {
      const seg = o.key.slice(this.key(base).length).split("/")[0];
      if (seg) names.add(seg);
    }
    // Merge write-through keys (a listing can lag a same-request put).
    for (const w of this.written) {
      if (!base || w.startsWith(base)) {
        const seg = w.slice(base.length).split("/")[0];
        if (seg) names.add(seg);
      }
    }
    return [...names];
  }

  async mkdir(): Promise<void> {
    /* object stores have no directories — they exist implicitly via key prefixes. */
  }
  async rmdir(): Promise<void> {
    /* no-op (see mkdir). */
  }

  async stat(path: string): Promise<StatLike> {
    const rel = this.rel(path);
    if (rel === "") return statOf("dir", 0);
    if (this.cache.has(rel)) return statOf("file", this.cache.get(rel)!.byteLength);
    if (this.keys) {
      const size = this.keys.get(rel);
      if (size !== undefined) return statOf("file", size);
      for (const k of this.keys.keys()) if (k.startsWith(`${rel}/`)) return statOf("dir", 0);
      if (await this.inPack(rel)) return statOf("file", 0);
      // Complete map → the miss is authoritative. Partial → fall through to the store below.
      if (this.keysComplete) throw enoent(path);
    }
    this.storeReads++;
    const direct = await this.store.get(this.key(rel));
    if (direct) {
      this.cache.set(rel, direct);
      return statOf("file", direct.byteLength);
    }
    const under = await this.store.list(this.key(`${rel}/`), 1);
    if (under.length) return statOf("dir", 0);
    if (await this.inPack(rel)) return statOf("file", 0);
    throw enoent(path);
  }
  lstat(path: string): Promise<StatLike> {
    return this.stat(path);
  }

  async readlink(path: string): Promise<never> {
    throw enoent(path); // bare repos have no symlinks
  }
  async symlink(): Promise<void> {
    throw new Error("ENOSYS: symlink not supported on the bare-repo fs");
  }
  async chmod(): Promise<void> {
    /* no mode bits here — no-op. */
  }
}

/** An {@link ObjectStore} over a plain Map. The reference implementation, and what tests run on. */
export function memoryObjectStore(
  backing = new Map<string, Uint8Array>(),
): ObjectStore & { backing: Map<string, Uint8Array>; writtenAt: Map<string, number> } {
  // Write times, so a test can age an object past a grace period without waiting for one. A real store
  // gets these from the backend (R2's `uploaded`); here they are just recorded on write.
  const writtenAt = new Map<string, number>();
  return {
    backing,
    writtenAt,
    async get(key) {
      return backing.get(key) ?? null;
    },
    async getStream(key, offset, length) {
      const bytes = backing.get(key);
      if (!bytes) return null;
      // In parts, as a network body arrives.
      let at = offset;
      const end = Math.min(offset + length, bytes.length);
      return new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (at >= end) return ctrl.close();
          ctrl.enqueue(bytes.slice(at, Math.min(at + 65536, end)));
          at += 65536;
        },
      });
    },
    async put(key, bytes) {
      backing.set(key, bytes);
      if (!writtenAt.has(key)) writtenAt.set(key, Date.now());
    },
    writer(key) {
      const parts: Uint8Array[] = [];
      return {
        async write(chunk) {
          parts.push(chunk.slice());
        },
        async close() {
          const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
          let at = 0;
          for (const p of parts) {
            all.set(p, at);
            at += p.length;
          }
          backing.set(key, all);
          if (!writtenAt.has(key)) writtenAt.set(key, Date.now());
        },
        async abort() {
          parts.length = 0;
        },
      };
    },
    async delete(key) {
      backing.delete(key);
      writtenAt.delete(key);
    },
    async list(prefix, limit) {
      const out: Array<{ key: string; size: number; uploadedAt?: number }> = [];
      for (const [key, v] of backing) {
        if (!key.startsWith(prefix)) continue;
        out.push({ key, size: v.byteLength, uploadedAt: writtenAt.get(key) });
        if (limit !== undefined && out.length >= limit) break;
      }
      return out;
    },
  };
}

/** A {@link RefStore} over a plain Map, with a genuine (single-threaded) compare-and-swap. */
export function memoryRefStore(backing = new Map<string, string>()) {
  return {
    backing,
    async list() {
      return [...backing]
        .map(([name, oid]) => ({ name, oid }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async get(name: string) {
      return backing.get(name) ?? null;
    },
    async cas(name: string, oldOid: string | null, newOid: string) {
      const ZERO = "0000000000000000000000000000000000000000";
      const expected = oldOid === ZERO ? null : oldOid;
      if ((backing.get(name) ?? null) !== (expected ?? null)) return false;
      if (newOid === ZERO) backing.delete(name);
      else backing.set(name, newOid);
      return true;
    },
  };
}
