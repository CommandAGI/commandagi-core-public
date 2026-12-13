/**
 * **@commandagi/git-core — serverless git.**
 *
 * A complete git implementation with no Cloudflare, no D1, no R2, no HTTP framework and no React in
 * it. It reads (history, tree, blob, diff), writes (commit, merge), speaks the smart-HTTP wire
 * protocol and lays out a commit graph.
 *
 * ## The seam
 *
 * Everything is written against two interfaces — {@link ObjectStore} (immutable objects) and
 * {@link RefStore} (mutable refs, moved only by compare-and-swap). A `GitRepo` is those two plus a
 * default branch. Implement them over anything and the WHOLE surface comes with it:
 *
 * | backing                        | how                                              | status |
 * |--------------------------------|--------------------------------------------------|--------|
 * | repos we host                  | object store over R2, ref store over D1           | live   |
 * | a connected host's working repo| read its `.git` through the file broker (`hostfs`)| read-only, live |
 * | a foreign remote (GitHub, …)   | fetch it into our store — `mirror.ts`             | live   |
 *
 * The read path has a second, weaker seam: {@link GitFsLike}. History, tree, blob and diff need only a
 * filesystem, so they work over `hostfs` — a connected host's working repo — without that transport
 * implementing object storage at all. Writes and the wire protocol need the full `GitRepo`.
 *
 * A foreign repository is deliberately NOT a fourth kind of repo. `mirror.ts` fetches it into an
 * ordinary object store, after which it is indistinguishable from anything else here — no capability
 * matrix, no per-host adapter, no "this kind of repo can't do that".
 *
 * ## What is deliberately absent
 *
 * A working tree. A repo here is objects and refs. The files a folder repository checks out are the
 * API worker's (`data/repo-tree.ts`), written through its files door.
 */
export * from "./types";
export { ObjectStoreFs, memoryObjectStore, memoryRefStore } from "./store";
export { open, resolveCommit, stageScaffold, readShallow, type OpenRepo } from "./repo";
export { isAncestor, peelToCommit } from "./ancestry";
export { readHistory, resolveGitdir, emptyHistory } from "./history";
export {
  readTree,
  readBlob,
  toBase64,
  fromBase64,
  MAX_TREE_ENTRIES,
  MAX_BLOB_BYTES,
  type TreeListing,
  type BlobContent,
} from "./tree";
export { showCommit, type ChangedFile } from "./diff";
export { blameFile, traceLines, type BlameLine, type BlameResult } from "./blame";
export {
  compareCommits,
  diffCommits,
  mergeBase,
  parseHunks,
  type CompareResult,
  type DiffHunk,
  type DiffLine,
  type FileDiff,
} from "./compare";
export { commitFiles, deleteBranch, setBranch, type CommitInput } from "./commit";
export { mergeBranches, type MergeResult, type MergeOptions } from "./merge";
export {
  infoRefs,
  uploadPack,
  receivePack,
  checkRefName,
  type ReceiveOptions,
  type RefUpdate,
} from "./protocol";
export {
  layoutGraph,
  refBadges,
  type CommitGraph,
  type GraphRow,
  type GraphEdge,
  type RefBadge,
  type RefBadgeKind,
} from "./graph";
export { gcRepo, looseKeyToOid, type GcOptions, type GcResult } from "./gc";
export { parseIgnore, ignored, type IgnoreFile, type IgnoreRule } from "./ignore";
export { repackRepo, type RepackOptions, type RepackResult } from "./repack";
export {
  syncMirror,
  listRemoteBranches,
  pushMirror,
  fastForwardFromRemote,
  type PushResult,
  type MirrorOptions,
  type MirrorState,
  type MirrorResult,
  type MirrorAuth,
} from "./mirror";
export {
  GitHostFs,
  discoverRepoRoot,
  openHostRepo,
  readHistoryOverBroker,
  readTreeOverBroker,
  readBlobOverBroker,
  showCommitOverBroker,
  type GitHostBroker,
} from "./hostfs";

import { open } from "./repo";
import { readHistory, emptyHistory } from "./history";
import { readTree, readBlob } from "./tree";
import { showCommit } from "./diff";
import { resolveCommit } from "./repo";
import type { BlobContent, TreeListing } from "./tree";
import type { GitHistory, GitRepo } from "./types";

// ── Repo-level convenience: the read operations, taking a GitRepo instead of a filesystem ────────
// The fs-level functions above are the general ones (they also serve a mounted machine); these are the
// ergonomic wrappers a hosted-repo caller wants, so no consumer has to remember to `open` first.

export async function history(repo: GitRepo, limit?: number): Promise<GitHistory> {
  const opened = await open(repo);
  // An empty repo is not an error: one created a second ago has no refs and no objects, and the
  // honest answer is an empty history with a named HEAD, not a 404.
  if (opened.empty) return emptyHistory(opened.defaultBranch);
  return readHistory(opened.fs, { gitdir: "/", ...(limit ? { limit } : {}) });
}

export async function tree(repo: GitRepo, ref: string, path: string): Promise<TreeListing> {
  const { fs } = await open(repo);
  return readTree(fs, await resolveCommit(fs, ref), path);
}

export async function blob(repo: GitRepo, ref: string, path: string): Promise<BlobContent> {
  const { fs } = await open(repo);
  return readBlob(fs, await resolveCommit(fs, ref), path);
}

export async function show(repo: GitRepo, oid: string): Promise<string> {
  const { fs } = await open(repo);
  return showCommit(fs, oid);
}
