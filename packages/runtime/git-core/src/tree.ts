/**
 * Reading a commit's contents: one directory of its tree, or one file's bytes.
 *
 * Generic over {@link GitFsLike} for the same reason the history walk is — a repo we host and a repo
 * on a mounted machine differ only in where the bytes come from, and neither should need its own
 * implementation of "what files are in this commit".
 */
import git from "isomorphic-git";
import type { GitFsLike, TreeEntry } from "./types";

/** A tree listing is a UI affordance, not a filesystem crawl — cap the entries returned. */
export const MAX_TREE_ENTRIES = 2000;
/** Refuse to ship a blob bigger than this through a JSON API (no editor can use it either). */
export const MAX_BLOB_BYTES = 2 * 1024 * 1024;

export interface TreeListing {
  oid: string;
  entries: TreeEntry[];
  /** True when {@link MAX_TREE_ENTRIES} bit — the listing is a prefix, not the whole directory. */
  truncated: boolean;
}

/** List one directory of a commit's tree. `path` "" is the root. */
export async function readTree(
  fs: GitFsLike,
  commitOid: string,
  path: string,
  gitdir = "/",
): Promise<TreeListing> {
  const clean = path.replace(/^\/+|\/+$/g, "");
  const res = await git.readTree({
    fs,
    dir: "/",
    gitdir,
    oid: commitOid,
    ...(clean ? { filepath: clean } : {}),
  });
  const entries = res.tree.slice(0, MAX_TREE_ENTRIES).map((e) => ({
    name: e.path,
    path: clean ? `${clean}/${e.path}` : e.path,
    type: e.type as TreeEntry["type"],
    oid: e.oid,
    mode: e.mode,
  }));
  // Directories first, then names.
  entries.sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === "tree" ? -1 : 1,
  );
  return { oid: res.oid, entries, truncated: res.tree.length > MAX_TREE_ENTRIES };
}

export interface BlobContent {
  oid: string;
  size: number;
  encoding: "utf8" | "base64";
  content: string;
}

/**
 * Read one file out of a commit. Returns text when the bytes decode cleanly as UTF-8 and base64
 * otherwise — callers need to know which they got, so they are told rather than left to guess.
 */
export async function readBlob(
  fs: GitFsLike,
  commitOid: string,
  path: string,
  gitdir = "/",
): Promise<BlobContent> {
  const clean = path.replace(/^\/+/, "");
  if (!clean) throw new Error("no_path");
  const { blob, oid } = await git.readBlob({
    fs,
    dir: "/",
    gitdir,
    oid: commitOid,
    filepath: clean,
  });
  if (blob.byteLength > MAX_BLOB_BYTES) throw new Error("too_large");
  try {
    return {
      oid,
      size: blob.byteLength,
      encoding: "utf8",
      content: new TextDecoder("utf-8", { fatal: true }).decode(blob),
    };
  } catch {
    return { oid, size: blob.byteLength, encoding: "base64", content: toBase64(blob) };
  }
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
}
