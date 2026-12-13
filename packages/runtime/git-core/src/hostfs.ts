/**
 * An **isomorphic-git filesystem backed by a HOST'S FILE BROKER** — the shell-less git reader
 * (docs/architecture/platform/NETWORK_FS.md §4b). Sibling of {@link ObjectStoreFs}: where that reads a repo we host out
 * of an object store, this reads a *user's working repo* off a mounted machine through the exports-scoped broker
 * (`fs_stat` / `fs_ls` / `fs_read_range`), DO→host, with NO shell and NO exec.
 *
 * Why this exists: git's history is pure on-disk data — refs, `packed-refs`, loose objects and packfiles
 * under `.git/`. Reading it needs only FILE READ, a strictly weaker capability than exec. A host that
 * exposes a `fileBroker` but no `shell` (every host in deployments/platform/cloudflare/web-app-worker, deployments/clients/expo-mobile-app) can therefore still answer
 * "what are the commits/branches/tags" — isomorphic-git does the object plumbing and never shells out.
 *
 * The cost model is the whole design. isomorphic-git issues HUNDREDS of small fs calls per `log`, and each
 * one here is a DO→host WebSocket round-trip (vs an R2 GET) — a naive adapter is unusably slow. Two caches
 * make it bounded:
 *   - **directory-derived stat**: `stat`/`lstat` NEVER hit the wire on their own. They read the *parent
 *     directory's* cached listing, so isomorphic-git's characteristic storm of "does this loose object
 *     exist?" probes across a 2-hex fanout dir costs ONE `fs_ls` for all 256 of them, then zero. This is
 *     the direct analogue of `ObjectStoreFs.prime()`, but demand-paged: we never enumerate a fanout dir the walk
 *     doesn't actually touch.
 *   - **file cache**: a packfile/`.idx` is fetched once and reused across every object read.
 * Files over the broker's 1 MiB per-op cap are pulled in sequential chunks (packfiles routinely exceed it).
 *
 * Read-only by construction: every mutating op throws `EROFS`. We are looking at someone's working tree.
 */

import { readHistory, resolveGitdir } from "./history";
import { readTree, readBlob, type BlobContent, type TreeListing } from "./tree";
import { showCommit } from "./diff";
import type { GitHistory } from "./types";

/** The narrow slice of the host file broker this fs needs. Implemented over the DO relay in `history.ts`;
 *  kept as an interface so the fs is testable against a plain in-memory/local-disk broker. Implementing it
 *  is all a new transport needs to do to get this package's ENTIRE read surface — history, tree, blob,
 *  and diffs — over that transport. */
export interface GitHostBroker {
  stat(path: string): Promise<{ exists: boolean; isDir: boolean; size: number; mtime: number }>;
  list(path: string): Promise<Array<{ name: string; isDir: boolean; size: number; mtime: number }>>;
  read(
    path: string,
    opts: { offset: number; length: number },
  ): Promise<{ bytes: Uint8Array; size: number; eof: boolean }>;
}

/** Per-op broker cap is 1 MiB (LocalFileBroker.MAX_READ); stay under it so base64 expansion has headroom. */
const CHUNK = 512 * 1024;

function enoent(path: string): Error {
  const e = new Error(`ENOENT: no such file or directory, '${path}'`) as Error & { code: string };
  e.code = "ENOENT";
  return e;
}

function erofs(op: string): Error {
  const e = new Error(`EROFS: read-only filesystem, ${op}`) as Error & { code: string };
  e.code = "EROFS";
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

function statOf(type: "file" | "dir", size: number, mtimeMs = 0): StatLike {
  return {
    type,
    mode: type === "file" ? 0o100644 : 0o040000,
    size,
    mtimeMs,
    ctimeMs: mtimeMs,
    ino: 0,
    uid: 1,
    gid: 1,
    dev: 1,
    isFile: () => type === "file",
    isDirectory: () => type === "dir",
    isSymbolicLink: () => false,
  };
}

interface DirEntry {
  isDir: boolean;
  size: number;
  mtime: number;
}

export class GitHostFs {
  /** isomorphic-git accepts `{ promises }`; we are both the fs and its promises object. */
  readonly promises: GitHostFs;
  private readonly broker: GitHostBroker;
  private readonly root: string;
  private readonly fileCache = new Map<string, Uint8Array>();
  /** dir (fs-relative, "" = repo root) → its listing, or `null` when the dir is known ABSENT. The null
   *  entry matters as much as the map: it makes a repeat probe into a missing dir free. */
  private readonly dirCache = new Map<string, Map<string, DirEntry> | null>();
  /** In-flight listings, so a burst of concurrent stats in one dir collapses to a single `fs_ls`. */
  private readonly dirInflight = new Map<string, Promise<Map<string, DirEntry> | null>>();
  private reads = 0;

  constructor(broker: GitHostBroker, root: string) {
    this.broker = broker;
    this.root = root.replace(/^\/+|\/+$/g, "");
    this.promises = this;
  }

  /** Round-trips spent — surfaced on the response so a pathological repo is diagnosable, not just slow. */
  get roundTrips(): number {
    return this.reads + this.dirCache.size;
  }

  private rel(path: string): string {
    return path.replace(/^\/+/, "").replace(/\/+$/, "");
  }

  private hostPath(rel: string): string {
    return [this.root, rel].filter(Boolean).join("/");
  }

  private split(rel: string): { dir: string; name: string } {
    const i = rel.lastIndexOf("/");
    return i === -1 ? { dir: "", name: rel } : { dir: rel.slice(0, i), name: rel.slice(i + 1) };
  }

  /** The cached listing of `dir`, fetching it once. `null` ⇒ the directory does not exist. */
  private async listing(dir: string): Promise<Map<string, DirEntry> | null> {
    const hit = this.dirCache.get(dir);
    if (hit !== undefined) return hit;
    const flight = this.dirInflight.get(dir);
    if (flight) return flight;
    const p = (async () => {
      let map: Map<string, DirEntry> | null;
      try {
        const entries = await this.broker.list(this.hostPath(dir));
        map = new Map(
          entries.map((e) => [e.name, { isDir: e.isDir, size: e.size, mtime: e.mtime }]),
        );
      } catch (err) {
        // `not_found` is a legitimate answer (git probes dirs that needn't exist, e.g. `refs/tags`).
        // Anything else — `not_exported` above all — is a real failure the caller must see.
        const msg = err instanceof Error ? err.message : String(err);
        if (!/not_found|ENOENT/i.test(msg)) throw err;
        map = null;
      }
      this.dirCache.set(dir, map);
      this.dirInflight.delete(dir);
      return map;
    })();
    this.dirInflight.set(dir, p);
    return p;
  }

  async readFile(
    path: string,
    opts?: { encoding?: string } | string,
  ): Promise<Uint8Array | string> {
    const rel = this.rel(path);
    let bytes = this.fileCache.get(rel);
    if (!bytes) {
      // Consult the parent listing first: a loose object that isn't there costs no round-trip at all,
      // which is the difference between a usable `log` and hundreds of wasted probes.
      const { dir, name } = this.split(rel);
      const dirMap = await this.listing(dir);
      const entry = dirMap?.get(name);
      if (!entry) throw enoent(path);
      if (entry.isDir) {
        const e = new Error(`EISDIR: illegal operation on a directory, '${path}'`) as Error & {
          code: string;
        };
        e.code = "EISDIR";
        throw e;
      }
      bytes = await this.readWhole(rel, entry.size);
      this.fileCache.set(rel, bytes);
    }
    const encoding = typeof opts === "string" ? opts : opts?.encoding;
    return encoding ? new TextDecoder().decode(bytes) : bytes;
  }

  /**
   * Pull a whole file, chunking past the broker's per-op cap (packfiles are routinely tens of MiB).
   *
   * The loop is unconditional on purpose: a broker is free to return FEWER bytes than we asked for — its
   * own cap is its business and may be smaller than {@link CHUNK}. Short-circuiting on `hintedSize <=
   * CHUNK` silently truncated every file on such a broker, which surfaced as "this repo has no commits"
   * rather than as an error. Trust only the returned byte count and `eof`.
   */
  private async readWhole(rel: string, hintedSize: number): Promise<Uint8Array> {
    const host = this.hostPath(rel);
    const parts: Uint8Array[] = [];
    let offset = 0;
    let total = hintedSize;
    for (;;) {
      this.reads++;
      const r = await this.broker.read(host, { offset, length: CHUNK });
      if (r.bytes.byteLength > 0) {
        parts.push(r.bytes);
        offset += r.bytes.byteLength;
      }
      total = r.size || total;
      // A zero-byte answer that isn't eof means the broker can't advance — stop rather than spin forever.
      if (r.eof || r.bytes.byteLength === 0) break;
      if (total > 0 && offset >= total) break;
    }
    const out = new Uint8Array(offset);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  }

  async readdir(path: string): Promise<string[]> {
    const rel = this.rel(path);
    const map = await this.listing(rel);
    if (!map) throw enoent(path);
    return [...map.keys()];
  }

  async stat(path: string): Promise<StatLike> {
    const rel = this.rel(path);
    if (rel === "") return statOf("dir", 0);
    const cached = this.fileCache.get(rel);
    if (cached) return statOf("file", cached.byteLength);
    // Derived from the parent listing — never its own round-trip. See the class note.
    const { dir, name } = this.split(rel);
    const map = await this.listing(dir);
    const entry = map?.get(name);
    if (!entry) throw enoent(path);
    return statOf(entry.isDir ? "dir" : "file", entry.size, entry.mtime);
  }

  lstat(path: string): Promise<StatLike> {
    return this.stat(path);
  }

  // The broker exposes no symlink metadata (it stats through links), so a repo whose `.git` is a symlink
  // farm degrades to "target not found" rather than silently reading the wrong bytes.
  async readlink(path: string): Promise<never> {
    throw enoent(path);
  }

  async writeFile(): Promise<never> {
    throw erofs("writeFile");
  }
  async unlink(): Promise<never> {
    throw erofs("unlink");
  }
  async mkdir(): Promise<never> {
    throw erofs("mkdir");
  }
  async rmdir(): Promise<never> {
    throw erofs("rmdir");
  }
  async symlink(): Promise<never> {
    throw erofs("symlink");
  }
  async chmod(): Promise<void> {
    /* no mode bits over the broker — no-op rather than a throw, git calls this opportunistically. */
  }
}

// ── The mounted-machine entry points ─────────────────────────────────────────────────────────────
// A machine's working repo gets this package's whole READ surface — history, tree, blob, and diffs —
// by implementing nothing but the broker above. These are the ergonomic wrappers for that case.

/**
 * Find a repo among the host's exported roots, for the case where the caller knows a machine but not a
 * path. Probes each export, then one level of its children — deliberately shallow, because this is a
 * convenience, not a filesystem crawl. Returns the first broker path holding a `.git`, or null.
 */
export async function discoverRepoRoot(broker: GitHostBroker): Promise<string | null> {
  const hasGit = async (p: string) => {
    try {
      return (await broker.list(p)).some((e) => e.name === ".git" && e.isDir);
    } catch {
      return false;
    }
  };
  let exports: Array<{ name: string; isDir: boolean }>;
  try {
    exports = await broker.list("");
  } catch {
    return null;
  }
  for (const e of exports) {
    if (e.isDir && (await hasGit(e.name))) return e.name;
  }
  for (const e of exports) {
    if (!e.isDir) continue;
    let kids: Array<{ name: string; isDir: boolean }>;
    try {
      kids = await broker.list(e.name);
    } catch {
      continue;
    }
    for (const k of kids) {
      if (!k.isDir || k.name === ".git") continue;
      if (await hasGit(`${e.name}/${k.name}`)) return `${e.name}/${k.name}`;
    }
  }
  return null;
}

/** Open a machine's repo at `root` (`<export>` or `<export>/sub`), resolving its git dir. */
export async function openHostRepo(
  broker: GitHostBroker,
  root: string,
): Promise<{ fs: GitHostFs; gitdir: string }> {
  const fs = new GitHostFs(broker, root);
  return { fs, gitdir: await resolveGitdir(fs) };
}

export async function readHistoryOverBroker(
  broker: GitHostBroker,
  root: string,
  opts: { limit?: number } = {},
): Promise<GitHistory> {
  const { fs, gitdir } = await openHostRepo(broker, root);
  return readHistory(fs, { gitdir, ...opts });
}

export async function readTreeOverBroker(
  broker: GitHostBroker,
  root: string,
  commitOid: string,
  path: string,
): Promise<TreeListing> {
  const { fs, gitdir } = await openHostRepo(broker, root);
  return readTree(fs, commitOid, path, gitdir);
}

export async function readBlobOverBroker(
  broker: GitHostBroker,
  root: string,
  commitOid: string,
  path: string,
): Promise<BlobContent> {
  const { fs, gitdir } = await openHostRepo(broker, root);
  return readBlob(fs, commitOid, path, gitdir);
}

/**
 * A commit's diff, from a MACHINE's repo — the same engine that explains a hosted repo's commit.
 * This is what let the machine-coupled surface stop shelling out to `git show`: reading a commit is
 * reading objects, and a file broker can read objects.
 */
export async function showCommitOverBroker(
  broker: GitHostBroker,
  root: string,
  oid: string,
): Promise<string> {
  const { fs, gitdir } = await openHostRepo(broker, root);
  return showCommit(fs, oid, gitdir);
}
