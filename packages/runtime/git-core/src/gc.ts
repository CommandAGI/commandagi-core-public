/**
 * **Garbage collection** — reclaiming objects nothing can reach any more.
 *
 * A repo only ever grows otherwise. Every serverless commit writes a blob, a tree per directory level
 * and a commit as separate keys; a lost ref CAS, a deleted branch, a rejected push and a force-push all
 * leave their objects behind with nothing pointing at them. That is not merely wasted storage: the
 * object store's `list()` is capped (an unbounded listing is an unbounded number of subrequests), and
 * past that cap the listing stops being proof of absence and degrades to a positive-only cache. So
 * unreclaimed garbage eventually costs correctness-adjacent behaviour, not just bytes.
 *
 * ## The one rule
 *
 * **Never sweep on an incomplete mark.** Deleting a reachable object corrupts the repository forever —
 * there is no recovery, no retry, and the damage surfaces later as a clone that fails half way. So the
 * bounds here ABORT the sweep rather than shrinking it: a partial reachability set is not a smaller
 * answer to the same question, it is a wrong one. A repo whose live history needs more work than one
 * request can afford is left completely untouched and says so.
 *
 * ## Why a ceiling exists at all — and what it actually guards (measured)
 *
 * The mark runs in one Worker request. The first guess was that the subrequest cap bounds it; a probe
 * (scripts/testing/probe-gc-ceiling.mjs) disproved that — a mark did **3200 object reads in one request** and
 * completed, so object-store reads do NOT count against the ~1000 fetch-subrequest limit. The real
 * constraint is **wall clock**: each loose read is a sequential store round-trip (~30–60ms), so the
 * cost is time, not subrequests. 3200 reads took ~95s. The ceiling therefore bounds how long one mark
 * may run before it risks the request's practical duration limit, and — since the cron sweep collects
 * several repos in one invocation — how much of that shared budget any single repo may take.
 *
 * {@link GcOptions.maxReads} is that bound. It counts STORE ROUND-TRIPS (`ObjectStoreFs.reads`), not
 * logical object reads: packed objects near each other share one 64 KiB block read. It aborts rather than
 * truncates — a mark stopped early is incomplete, and an incomplete mark must not sweep. Aborting is a
 * clean "refused, try next tick", never a half-swept repo.
 *
 * REPACKING is what keeps a mark cheap ({@link repackRepo}, repack.ts): it folds loose reachable
 * objects into a packfile the mark reads by range, block by block, where git keeps commits and trees
 * together. So a repo's mark costs one read per loose object, and one per block of a pack's commits and
 * trees (blobs are never read). A repo that has grown a large loose tail is only ever expensive until its next repack; a
 * per-owner override or an on-demand run covers the interim. This is why the budget counts round-trips:
 * without that, packing would shrink wall-clock but the logical-read counter would still refuse the
 * repo, and the fix would do nothing.
 *
 * ## Grace period
 *
 * An object written seconds ago whose ref update has not landed yet is *legitimately* unreachable — an
 * in-flight commit, a push being received. Sweeping it would delete live data from under a writer that
 * is still running. So an object is only ever a candidate once it is older than {@link GcOptions.graceMs}
 * (git's own answer to this is two weeks; ours is shorter because our writers are request-scoped, but
 * the reasoning is identical). This is why the store reports `uploadedAt`.
 *
 * ## Scope: loose objects only
 *
 * Packs are all-or-nothing — a pack is reachable if ANY object in it is, so reclaiming inside one means
 * rewriting it. This job collects loose objects, which is where our own writes accumulate; {@link
 * repackRepo} (repack.ts) is the complementary job that FOLDS loose reachable objects into a pack.
 * GC packs nothing and repack sweeps nothing — a repacked object is simply no longer loose, so GC stops
 * paying to read it, and any garbage repack left behind (it never packs unreachable objects) is still a
 * loose object GC will sweep on its next run.
 */
import git from "isomorphic-git";
import { ObjectStoreFs } from "./store";
import type { GitRepo } from "./types";

export interface GcOptions {
  /** An object younger than this is never swept — it may belong to a writer still running. */
  graceMs?: number;
  /**
   * The one cost bound: how many OBJECT READS the mark may perform before it aborts.
   *
   * This is denominated in store reads because that is the resource with a real ceiling — a Worker
   * caps subrequests per request, and the mark reads each commit and each tree from the store (a blob
   * is never read; the mark only needs its oid, which the tree already gave). Packed objects are
   * effectively free — a pack is one fetch that then serves every object in it from cache — so the
   * reads that count are the loose ones, which is exactly what GC removes. The default leaves headroom
   * under the platform ceiling so the abort is ours (graceful, stamps gc_at) rather than the platform's
   * (an uncaught kill mid-mark).
   */
  maxReads?: number;
  /** Cap on the loose-object listing. Distinct from `maxReads`: a truncated listing is not a cost
   *  problem but a CORRECTNESS one — a prefix cannot prove absence, so it aborts the sweep. */
  maxKeys?: number;
  /** Report what WOULD be swept without deleting anything. */
  dryRun?: boolean;
}

export type GcResult =
  | {
      ok: true;
      /** Objects deleted (0 on a dry run — see `sweepable`). */
      swept: number;
      /** Bytes reclaimed (or that would be). */
      bytes: number;
      /** Unreachable objects old enough to sweep. */
      sweepable: number;
      /** Unreachable but still inside the grace period — left alone, will be caught next run. */
      young: number;
      /** Objects the mark reached. */
      reachable: number;
      /** Store reads the mark spent (commits + trees) — the resource `maxReads` bounds. */
      reads: number;
      /** Loose objects examined. */
      loose: number;
      dryRun: boolean;
    }
  | {
      ok: false;
      /** Why nothing was swept. Every one of these means "the mark could not be trusted". */
      error: "read_budget_exhausted" | "listing_truncated" | "unreadable_object";
      detail?: string;
    };

const DEFAULTS = {
  // Long enough to outlive any request that could still be writing (a mirror fetch is the longest),
  // short enough that a busy repo does not carry a day of garbage.
  graceMs: 60 * 60 * 1000,
  // Sized from measurement (scripts/testing/probe-gc-ceiling.mjs): a mark did 3200 reads in one request in
  // ~95s, so the constraint is wall clock (~30–60ms/read), not the subrequest cap. 3000 keeps a single
  // mark near ~2min worst case — comfortable for an on-demand run and, batched a few repos deep, inside
  // the cron invocation budget. The deployments/platform/cloudflare/api-worker layer raises this per-owner and caps it per cron batch; a
  // direct caller (a test) gets this. A repo needing more is left untouched, never half-swept.
  maxReads: 3000,
  // The listing is paged (~1000 keys/page), so this is ~100 pages — itself a cost, but the harder
  // limit it enforces is correctness: past it a miss can no longer prove an object absent.
  maxKeys: 100_000,
};

/** `objects/ab/cdef…` → `abcdef…`, or null when the key is not a loose object (a pack, or `info/`). */
export function looseKeyToOid(key: string): string | null {
  const m = /^objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/.exec(key);
  return m ? m[1]! + m[2]! : null;
}

/**
 * Collect every oid reachable from the repo's refs: each commit, its tree, and every tree/blob below.
 *
 * Returns null when a bound is hit or an object cannot be read — the caller must then sweep nothing.
 * Trees are memoised by oid, which is what keeps a deep history affordable: the same directory tree
 * appears in every commit that did not change it, and is walked once.
 */
async function markReachable(
  fs: ObjectStoreFs,
  tips: string[],
  maxReads: number,
): Promise<
  | { reachable: Set<string>; reads: number }
  | { error: "read_budget_exhausted" | "unreadable_object"; detail?: string }
> {
  const reachable = new Set<string>();
  const seenTrees = new Set<string>();
  const queue = [...tips];
  const seenCommits = new Set<string>();
  // The budget is denominated in STORE ROUND-TRIPS, not logical object reads — `fs.reads` counts only
  // fetches that actually hit the store (a cache miss). A loose object is one round-trip; PACKED objects
  // share block reads (64 KiB each, packs.ts). That is what makes repacking cut the mark's cost.
  const BUDGET = "read_budget_exhausted" as const;
  const overBudget = () => fs.reads > maxReads;

  const walkTree = async (oid: string): Promise<string | null> => {
    if (seenTrees.has(oid)) return null;
    seenTrees.add(oid);
    reachable.add(oid);
    if (overBudget()) return BUDGET;
    let entries;
    try {
      entries = (await git.readTree({ fs, dir: "/", gitdir: "/", oid })).tree;
    } catch (e) {
      return `unreadable tree ${oid}: ${String((e as Error)?.message ?? e)}`;
    }
    for (const e of entries) {
      if (e.type === "tree") {
        const err = await walkTree(e.oid);
        if (err) return err;
      } else {
        // A blob (or a submodule commit, which we simply keep — it names an object we don't host).
        // Recorded as reachable, never read: the tree already told us its oid.
        reachable.add(e.oid);
      }
    }
    return null;
  };

  while (queue.length) {
    const oid = queue.pop()!;
    if (seenCommits.has(oid)) continue;
    seenCommits.add(oid);
    reachable.add(oid);
    if (overBudget()) return { error: BUDGET, detail: `> ${maxReads} reads` };

    let commit;
    try {
      commit = (await git.readCommit({ fs, dir: "/", gitdir: "/", oid })).commit;
    } catch (e) {
      // A tip we cannot read might be a tag object or a shallow boundary. Either way the mark is
      // incomplete, and an incomplete mark must not become a sweep.
      return {
        error: "unreadable_object",
        detail: `commit ${oid}: ${String((e as Error)?.message ?? e)}`,
      };
    }
    const err = await walkTree(commit.tree);
    if (err)
      return err === BUDGET
        ? { error: BUDGET, detail: `> ${maxReads} reads` }
        : { error: "unreadable_object", detail: err };
    for (const p of commit.parent) queue.push(p);
  }

  return { reachable, reads: fs.reads };
}

/**
 * Mark and sweep one repo. Safe to run as often as you like: it is idempotent, and a run that cannot
 * complete its mark deletes nothing and reports why.
 */
export async function gcRepo(repo: GitRepo, opts: GcOptions = {}): Promise<GcResult> {
  const limits = { ...DEFAULTS, ...opts };
  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();

  // Every ref is a root. Note this reads refs FIRST: a branch created after this point has its objects
  // treated as unreachable, which the grace period is exactly what protects.
  const refs = await repo.refs.list();
  const tips = [...new Set(refs.map((r) => r.oid))].filter((oid) => /^[0-9a-f]{40}$/.test(oid));

  const marked = await markReachable(fs, tips, limits.maxReads);
  if ("error" in marked)
    return { ok: false, error: marked.error, ...(marked.detail ? { detail: marked.detail } : {}) };

  // Ask for one more than the cap: getting it back means the listing was a prefix, and a prefix cannot
  // prove absence — the objects beyond it would all look unreachable.
  const listed = await repo.objects.list("objects/", limits.maxKeys + 1);
  if (listed.length > limits.maxKeys)
    return { ok: false, error: "listing_truncated", detail: `> ${limits.maxKeys} keys` };

  const cutoff = Date.now() - limits.graceMs;
  let swept = 0;
  let bytes = 0;
  let young = 0;
  let loose = 0;

  for (const obj of listed) {
    const oid = looseKeyToOid(obj.key);
    if (!oid) continue; // a pack, or an index — never touched here
    loose++;
    if (marked.reachable.has(oid)) continue;
    // No timestamp means we cannot prove the object is old enough — treat it as young and try again
    // next run, rather than guessing about something we would delete irreversibly.
    if (obj.uploadedAt === undefined || obj.uploadedAt > cutoff) {
      young++;
      continue;
    }
    swept++;
    bytes += obj.size;
    if (!limits.dryRun) await repo.objects.delete(obj.key);
  }

  return {
    ok: true,
    swept: limits.dryRun ? 0 : swept,
    bytes,
    sweepable: swept,
    young,
    reachable: marked.reachable.size,
    reads: marked.reads,
    loose,
    dryRun: !!limits.dryRun,
  };
}
