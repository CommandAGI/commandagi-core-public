/**
 * The two storage seams every other module in this package is written against.
 *
 * Git needs exactly two things from the outside world: somewhere to keep immutable objects, and
 * somewhere to keep mutable refs. Naming them as interfaces — rather than reaching for R2 and D1
 * directly — is what makes this package a LIBRARY instead of a feature of one Worker. The same code
 * then serves the API worker (R2 + D1), a test (two in-memory Maps, no network), a future serverless
 * shell, and whatever comes after, because none of them appear in the git logic at all.
 *
 * The split matters beyond portability: objects are content-addressed and may be written freely, while
 * refs are the only place two writers can collide. Putting refs behind an interface whose single
 * mutating method is a compare-and-swap makes that the one rule an implementation has to get right.
 */

/** Immutable, content-addressed storage: git objects and packs, keyed by path. */
export interface ObjectStore {
  get(key: string): Promise<Uint8Array | null>;
  /** Bytes `[offset, offset + length)` of `key` as a stream, or null when the key does not exist. */
  getStream(
    key: string,
    offset: number,
    length: number,
  ): Promise<ReadableStream<Uint8Array> | null>;
  put(key: string, bytes: Uint8Array): Promise<void>;
  /**
   * Store `key` from chunks that arrive one at a time (a pushed pack: its size is not known before its
   * end, and it can be larger than the memory of the request that receives it).
   */
  writer(key: string): ObjectWriter;
  delete(key: string): Promise<void>;
  /**
   * Keys under `prefix`, with sizes and (where the store knows it) write times. Used once per open to
   * make metadata reads free, and by GC to tell a stale object from one a writer is still producing.
   *
   * `limit` caps how many to return, and an implementation MUST respect it — an unbounded listing of a
   * large repo is an unbounded number of round-trips, which the caller may not be able to afford. When
   * more keys exist than `limit`, returning `limit + 1` (or simply stopping) is how the caller learns
   * the listing was truncated; it then treats the result as a cache rather than as ground truth.
   *
   * `uploadedAt` (ms epoch) is OPTIONAL: a store that cannot report it makes GC treat every object as
   * too young to sweep, which is the safe direction — nothing is deleted rather than something that
   * might still be in flight.
   */
  list(
    prefix: string,
    limit?: number,
  ): Promise<Array<{ key: string; size: number; uploadedAt?: number }>>;
}

/** A file being written in parts. Nothing is readable at the key before `close()` resolves. */
export interface ObjectWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** Drop what was written. Nothing is stored. */
  abort(): Promise<void>;
}

export interface RefRow {
  /** Full ref name, e.g. `refs/heads/main`. */
  name: string;
  oid: string;
}

/**
 * Mutable ref storage. `cas` is the ONLY mutation, deliberately.
 *
 * An implementation MUST make the compare and the write atomic. A read followed by a write is not a
 * compare-and-swap however fast the store is: two writers that both observe the same tip will both
 * pass the check and both write, and the loser's commits are left unreachable. Every safety property
 * this package offers — `expectedOid` → `stale_ref`, push rejection, merge — reduces to this holding.
 */
export interface RefStore {
  list(): Promise<RefRow[]>;
  get(name: string): Promise<string | null>;
  /**
   * Move `name` from `oldOid` to `newOid`, atomically. `oldOid` null means "must not exist yet";
   * `newOid` {@link ZERO_OID} means delete. Returns false when the expectation did not hold.
   */
  cas(name: string, oldOid: string | null, newOid: string): Promise<boolean>;
}

/** git's all-zero oid — "no such ref", in both the ref-update and wire-protocol senses. */
export const ZERO_OID = "0000000000000000000000000000000000000000";

/** The empty tree's oid. A repo whose last file was deleted commits against this. */
export const EMPTY_TREE_OID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * A repository: object storage, ref storage, and the branch `HEAD` names. That is the whole of what
 * this package needs to know — not who owns it, whether it is public, or where it is served from.
 */
export interface GitRepo {
  objects: ObjectStore;
  refs: RefStore;
  /** The branch `HEAD` points at, whether or not it exists yet. */
  defaultBranch: string;
}

/**
 * Any isomorphic-git filesystem this package can run over. Written structurally so the same readers
 * serve an object store and a remote host's `.git` (see `hostfs.ts`) without knowing which they have.
 */
export interface GitFsLike {
  readFile(path: string, opts?: never): Promise<Uint8Array | string>;
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<unknown>;
  lstat(path: string): Promise<unknown>;
  readlink(path: string): Promise<string>;
  writeFile(path: string, data: never): Promise<unknown>;
  unlink(path: string): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  rmdir(path: string): Promise<unknown>;
  symlink(target: string, path: string): Promise<unknown>;
  /** Remote round-trips spent, when the transport has any — the honest cost signal for a host fs. */
  roundTrips?: number;
}

// ── Shared read models ───────────────────────────────────────────────────────────────────────────

export interface HistoryCommit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  /** ms epoch (committer time — what `git log` orders by). */
  at: number;
  subject: string;
  body: string;
}

export interface HistoryRef {
  name: string;
  sha: string;
  /** For an annotated tag, the tag object's own sha (`sha` is the peeled commit). */
  tagSha?: string;
}

export interface GitHistory {
  head: { branch: string | null; sha: string | null; detached: boolean };
  commits: HistoryCommit[];
  branches: HistoryRef[];
  remoteBranches: HistoryRef[];
  tags: HistoryRef[];
  /** True when the commit cap stopped the walk before the DAG was exhausted. */
  truncated: boolean;
  /** Remote round-trips spent (0 when the transport is local). */
  roundTrips: number;
}

export interface TreeEntry {
  name: string;
  path: string;
  type: "blob" | "tree" | "commit";
  oid: string;
  /** Git mode as a string ("100644", "100755", "040000", "120000" symlink, "160000" submodule). */
  mode: string;
}

export interface FileEdit {
  path: string;
  /** UTF-8 text, or base64 when `encoding` says so. `null` deletes the path. */
  content: string | null;
  encoding?: "utf8" | "base64";
}

export interface Author {
  name: string;
  email: string;
}

export type CommitResult =
  | { ok: true; oid: string; branch: string; parents: string[] }
  | { ok: false; error: "bad_ref" | "no_changes" | "stale_ref" | "bad_path" };
