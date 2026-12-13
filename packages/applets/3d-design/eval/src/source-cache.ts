// THE SOURCES OF AN ASSEMBLY, BUILT TOGETHER AND KEPT (`ui/model/sources.ts`). Each placed STEP or IGES file of a request
// is a source: built once by a kernel worker of a pool, kept in memory, and kept between opens by its sha256 and the
// kernel's build (`store`). A file that changed has another sha256, and another kernel another build: both miss and are
// built again, so a kept source is always the one this kernel would build. No Node module here: the page bundles it.
import { buildSource, sourceBytes, sourceKey, type BuiltSource } from "@commandagi/app-3d-design/ui/model/sources";
import { KEPT_DATABASE, ask, done, keptDatabase } from "@commandagi/app-3d-design/sim/kept-db";

/** Where built sources are kept between opens, by `<kernel build>|<sourceKey>`. */
export type SourceStore = KeptStore<BuiltSource>;

/** A store of kept builds between opens, by key: a placed file's source, or a placed document's build. */
export interface KeptStore<T> {
  get(key: string): Promise<T | undefined>;
  put(key: string, value: T): Promise<void>;
}

/** Builds one source in a kernel of its own: a pool of workers (`./engine-worker.ts`). */
export type SourceBuilder = (format: "step" | "iges", data: string) => Promise<BuiltSource>;

export interface SourceOptions {
  store?: SourceStore;
  pool?: SourceBuilder;
  /** The fewest bytes of files to build before the pool is asked: a small assembly is built where it is. */
  poolFromBytes?: number;
  /** The most bytes of sources kept in memory. */
  memoryBytes?: number;
}

type Part = { format?: unknown; data?: unknown; sha256?: unknown };
const plain = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o);
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * `prepare(parts)` → the request's placed files with each STEP and IGES file's sha256 (so the rebuild finds its source),
 * and its sources: from memory, else a build already started, else the store, else built (by the pool when the files to
 * build are large, else here by `local`), largest first. A source that fails to build is left out: the rebuild imports
 * its file and says why.
 *
 * `warm(parts)` starts the same builds and does not wait for them: the page sends each placed file as soon as it has
 * read it, while it still runs the assembly's code and reads its other files, and the `prepare` of the observe that
 * follows waits for what is building. A warm build always goes to the pool, so this kernel stays free for the request.
 */
export function createSourceProvider(build: string, local: (format: "step" | "iges", data: string) => BuiltSource, options: SourceOptions = {}) {
  const { store, pool, poolFromBytes = 2 * 1024 * 1024, memoryBytes = 768 * 1024 * 1024 } = options;
  const memory = new Map<string, { source: BuiltSource; bytes: number }>();
  /** The builds started and not yet kept, by their source key: a file asked for twice is built once. */
  const building = new Map<string, Promise<BuiltSource | undefined>>();
  let held = 0;
  const keep = (key: string, source: BuiltSource) => {
    if (memory.has(key)) return;
    const bytes = sourceBytes(source);
    memory.set(key, { source, bytes });
    held += bytes;
    for (const [k, v] of memory) {
      if (held <= memoryBytes) break;
      memory.delete(k);
      held -= v.bytes;
    }
  };
  /** What the last prepare did, for a caller's report: sources found in memory, in the store, and built. */
  const counts = { memory: 0, store: 0, built: 0 };
  type File = { format: "step" | "iges"; data: string };
  /** The request's STEP and IGES files by their source keys, and `parts` with each one's sha256 named. */
  async function filesOf(parts: Record<string, unknown>) {
    const named: Record<string, unknown> = {};
    const wanted = new Map<string, File>();
    for (const [k, v] of Object.entries(parts)) {
      const p = v as Part;
      if (!plain(p) || typeof p.data !== "string" || (p.format !== "step" && p.format !== "iges")) {
        named[k] = v;
        continue;
      }
      const sha256 = typeof p.sha256 === "string" ? p.sha256 : hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(p.data)));
      named[k] = { ...p, sha256 };
      wanted.set(sourceKey(p.format, sha256), { format: p.format, data: p.data });
    }
    return { named, wanted };
  }
  /** The source in memory (the most recently read), or undefined. */
  const inMemory = (key: string) => {
    const kept = memory.get(key);
    if (!kept) return undefined;
    memory.delete(key);
    memory.set(key, kept);
    return kept.source;
  };
  /** Build `file` with `builder` once, keep it, and store it; a build that fails is undefined. */
  function start(key: string, file: File, builder: SourceBuilder): Promise<BuiltSource | undefined> {
    const run = (async () => {
      const stored = await store?.get(`${build}|${key}`).catch(() => undefined);
      if (stored) {
        keep(key, stored);
        counts.store++;
        return stored;
      }
      // A pool that fails a file (its worker could not start) leaves it to this kernel.
      const source = await builder(file.format, file.data).catch(() => (builder === pool ? Promise.resolve().then(() => local(file.format, file.data)).catch(() => undefined) : undefined));
      if (!source) return undefined;
      counts.built++;
      keep(key, source);
      void store?.put(`${build}|${key}`, source).catch(() => undefined);
      return source;
    })().finally(() => building.delete(key));
    building.set(key, run);
    return run;
  }
  async function prepare(parts: unknown): Promise<{ parts: unknown; sources: Map<string, BuiltSource> }> {
    const sources = new Map<string, BuiltSource>();
    if (!plain(parts)) return { parts, sources };
    const { named, wanted } = await filesOf(parts);
    const waits: Promise<void>[] = [];
    const missing: [string, File][] = [];
    for (const [key, file] of wanted) {
      const kept = inMemory(key);
      if (kept) {
        sources.set(key, kept);
        counts.memory++;
        continue;
      }
      const started = building.get(key);
      if (started) waits.push(started.then((s) => void (s && sources.set(key, s))));
      else missing.push([key, file]);
    }
    // The largest files first, so the longest builds start at once and the small ones fill the workers after.
    missing.sort(([, a], [, b]) => b.data.length - a.data.length);
    const bytes = missing.reduce((n, [, f]) => n + f.data.length, 0);
    const builder: SourceBuilder = pool && bytes >= poolFromBytes ? pool : async (format, data) => local(format, data);
    for (const [key, file] of missing) waits.push(start(key, file, builder).then((s) => void (s && sources.set(key, s))));
    await Promise.all(waits);
    return { parts: named, sources };
  }
  /** Start building the sources of `parts` that are not kept or building; the number started. */
  async function warm(parts: unknown): Promise<number> {
    if (!plain(parts)) return 0;
    const { wanted } = await filesOf(parts);
    let started = 0;
    for (const [key, file] of wanted) {
      if (memory.has(key) || building.has(key)) continue;
      void start(key, file, pool ?? (async (format, data) => local(format, data)));
      started++;
    }
    return started;
  }
  return { prepare, warm, counts };
}

export { buildSource };

/** The browser's store of built sources: the kept builds' IndexedDB database, per site (origin; sim/kept-db.ts). */
export const SOURCE_DATABASE = KEPT_DATABASE;

/**
 * Built sources kept in IndexedDB (`SOURCE_DATABASE`): the sources themselves, and beside them each one's size and when
 * it was last read, so the store stays under `capBytes` by forgetting the least recently read. Deleting the database
 * (the 3D app's "clear the kept 3D builds" in settings → apps) forgets them all; an open connection closes when asked.
 */
export function indexedDbSourceStore(capBytes = 1024 * 1024 * 1024): SourceStore {
  return indexedDbKeptStore(sourceBytes, capBytes);
}

/**
 * Kept builds of any kind in the same store as the sources, under one cap: the page's kernel keeps a placed document's
 * build there too (`ui/model/placed-builds.ts`), under keys of its own (`<kernel build>|placed:<key>`).
 */
export function indexedDbKeptStore<T>(bytesOf: (value: T) => number, capBytes = 1024 * 1024 * 1024): KeptStore<T> {
  const open = keptDatabase();
  return {
    async get(key) {
      const d = await open();
      const t = d.transaction(["sources", "index"], "readwrite");
      const source = (await ask(t.objectStore("sources").get(key))) as T | undefined;
      if (source) {
        const entry = (await ask(t.objectStore("index").get(key))) as { bytes: number; read: number } | undefined;
        t.objectStore("index").put({ bytes: entry?.bytes ?? bytesOf(source), read: Date.now() }, key);
      }
      await done(t);
      return source;
    },
    async put(key, source) {
      const d = await open();
      const bytes = bytesOf(source);
      const t = d.transaction(["sources", "index"], "readwrite");
      t.objectStore("sources").put(source, key);
      t.objectStore("index").put({ bytes, read: Date.now() }, key);
      await done(t);
      // Over the cap: forget the least recently read until it fits.
      const r = d.transaction("index", "readonly");
      const keys = (await ask(r.objectStore("index").getAllKeys())) as string[];
      const entries = (await ask(r.objectStore("index").getAll())) as { bytes: number; read: number }[];
      let total = entries.reduce((n, e) => n + e.bytes, 0);
      if (total <= capBytes) return;
      const order = keys.map((k, i) => ({ k, ...entries[i]! })).sort((a, b) => a.read - b.read);
      const w = d.transaction(["sources", "index"], "readwrite");
      for (const e of order) {
        if (total <= capBytes) break;
        w.objectStore("sources").delete(e.k);
        w.objectStore("index").delete(e.k);
        total -= e.bytes;
      }
      await done(w);
    },
  };
}
