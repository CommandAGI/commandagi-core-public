/**
 * **Repacking** — folding loose objects into a packfile so the GC mark reads them once, not one at a
 * time.
 *
 * Our serverless commit path writes every object LOOSE — a blob, a tree per directory level, a commit,
 * each its own store key. The GC mark (gc.ts) then pays one sequential store round-trip (~30–60ms) per
 * reachable loose object, so a long history's mark cost grows without bound and eventually exceeds what
 * one Worker request can finish (measured: ~3200 reads ≈ 95s). A *pack*, by contrast, is a single file:
 * fetched once, it serves every object inside it from the request's cache. So the fix for the mark's
 * wall-clock is to stop the objects being loose — pack them.
 *
 * What this does, and the one safety rule:
 *   1. Mark the reachable set (the same walk GC does), so we pack ONLY reachable objects. Packing
 *      garbage would preserve it forever (GC sweeps loose objects, never packs), so unreachable loose
 *      objects are left exactly where they are for GC to reclaim.
 *   2. Of those, take the ones currently LOOSE (objects already in a pack cost nothing to re-read and
 *      re-packing them is pure waste), up to {@link RepackOptions.maxObjects} — a big loose tail is
 *      packed incrementally over several runs rather than in one over-long request.
 *   3. Build a packfile from them (`git.packObjects`), and store it with its index under `objects/pack/`
 *      (`storePack`, the same path a push takes) so isomorphic-git can read objects out of it.
 *   4. ONLY after the pack + its index are written and verified readable, delete the loose copies.
 *
 * Rule (4) is the whole correctness story: a loose object is deleted solely because an identical,
 * readable copy now lives in the pack. If the pack or its index failed to write, or an object cannot be
 * read back from the pack, we delete NOTHING and report why — exactly the same "never act on an
 * untrusted state" discipline the GC mark follows. Repacking can always be retried; a lost object
 * cannot be recovered.
 *
 * Repacking reads every object it packs (blobs included — unlike the mark, which never reads a blob),
 * so a repack is *more* expensive than a mark of the same repo. That cost is paid once and amortised:
 * afterwards a GC mark of that repo reads blocks of the pack, not one object at a time. So repack runs rarely (on a threshold of
 * accumulated loose objects) and GC runs often.
 */
import git from "isomorphic-git";
import { ObjectStoreFs } from "./store";
import { looseKeyToOid } from "./gc";
import { ByteSource, storePack } from "./packfile";
import type { GitRepo } from "./types";

export interface RepackOptions {
  /** Don't bother packing a repo with fewer loose objects than this — a pack has fixed overhead and a
   *  handful of loose objects is cheap to read. */
  minLoose?: number;
  /** Cap on how many objects to pack in ONE run, so a huge loose tail is packed incrementally rather
   *  than in a single over-long request (each packed object is a store read to load its bytes). */
  maxObjects?: number;
  /** The GC mark's read budget, reused to bound the reachability walk this repack does first. */
  maxReads?: number;
  /** Cap on the loose-object listing (a truncated listing can't be trusted; see gc.ts). */
  maxKeys?: number;
  /** Build + index the pack but delete nothing (and, to keep it side-effect-free, don't persist the
   *  pack either) — report what a real run would fold. */
  dryRun?: boolean;
}

export type RepackResult =
  | {
      ok: true;
      /** Objects folded into a new pack and deleted loose (0 on a dry run — see `packable`). */
      packed: number;
      /** Objects a non-dry run would have packed. */
      packable: number;
      /** Loose objects before this run. */
      looseBefore: number;
      /** Loose objects remaining after (looseBefore − packed; a large tail shrinks over several runs). */
      looseAfter: number;
      /** The new pack's byte size (0 when nothing was packed / dry run). */
      packBytes: number;
      /** Store round-trips this repack spent (mark + loading each packed object's bytes). */
      reads: number;
      /** Set when the repo had too few loose objects to be worth packing. */
      skipped?: "below_threshold";
      dryRun: boolean;
    }
  | {
      ok: false;
      /** Why nothing was packed. Each means the resulting state could not be trusted, so no loose
       *  object was deleted. */
      error: "read_budget_exhausted" | "listing_truncated" | "unreadable_object" | "pack_failed";
      detail?: string;
    };

const DEFAULTS = {
  minLoose: 100,
  // Bounded like the GC mark: packing an object is a store read to load its bytes, so a run stays within
  // one request's wall clock. A repo above this packs the rest on its next repack.
  maxObjects: 5000,
  maxReads: 20_000,
  maxKeys: 100_000,
};

/**
 * Repack one repo's loose reachable objects into a single packfile. Idempotent and safe to run as often
 * as you like: a run that cannot complete a trustworthy pack deletes nothing and says why.
 */
export async function repackRepo(repo: GitRepo, opts: RepackOptions = {}): Promise<RepackResult> {
  const limits = { ...DEFAULTS, ...opts };
  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();

  // The full loose listing. A truncated listing can't prove which objects exist, so — as in GC — we
  // refuse rather than pack against a partial view. (Ask for one over the cap to detect truncation.)
  const listed = await repo.objects.list("objects/", limits.maxKeys + 1);
  if (listed.length > limits.maxKeys)
    return { ok: false, error: "listing_truncated", detail: `> ${limits.maxKeys} keys` };
  const looseOids = new Set<string>();
  for (const obj of listed) {
    const oid = looseKeyToOid(obj.key);
    if (oid) looseOids.add(oid);
  }
  const looseBefore = looseOids.size;
  if (looseBefore < limits.minLoose) {
    return {
      ok: true,
      packed: 0,
      packable: 0,
      looseBefore,
      looseAfter: looseBefore,
      packBytes: 0,
      reads: fs.reads,
      skipped: "below_threshold",
      dryRun: !!limits.dryRun,
    };
  }

  // Mark reachability so we pack ONLY reachable objects (packing garbage would preserve it forever).
  const refs = await repo.refs.list();
  const tips = [...new Set(refs.map((r) => r.oid))].filter((oid) => /^[0-9a-f]{40}$/.test(oid));
  const marked = await markReachableOids(fs, tips, limits.maxReads);
  if ("error" in marked)
    return { ok: false, error: marked.error, ...(marked.detail ? { detail: marked.detail } : {}) };

  // Reachable AND currently loose, capped — the objects worth folding. Objects already in a pack are
  // skipped (re-packing them is pure waste); unreachable loose objects are left for GC.
  const toPack: string[] = [];
  for (const oid of marked.reachable) {
    if (looseOids.has(oid)) toPack.push(oid);
    if (toPack.length >= limits.maxObjects) break;
  }
  if (toPack.length === 0) {
    return {
      ok: true,
      packed: 0,
      packable: 0,
      looseBefore,
      looseAfter: looseBefore,
      packBytes: 0,
      reads: fs.reads,
      dryRun: !!limits.dryRun,
    };
  }

  if (limits.dryRun) {
    return {
      ok: true,
      packed: 0,
      packable: toPack.length,
      looseBefore,
      looseAfter: looseBefore,
      packBytes: 0,
      reads: fs.reads,
      dryRun: true,
    };
  }

  // Build the pack (this reads every object's bytes), then store it with its index.
  const cache: Record<string, unknown> = {};
  let packBytes = 0;
  let packName: string;
  try {
    const { packfile, filename } = await git.packObjects({
      fs,
      dir: "/",
      gitdir: "/",
      oids: toPack,
      write: false,
      cache,
    });
    if (!packfile || !filename)
      return { ok: false, error: "pack_failed", detail: "packObjects returned no packfile" };
    packBytes = packfile.byteLength;
    // Stored the one way every pack is stored (packfile.ts), so a repack and a push leave the same files.
    const stored = await storePack(repo.objects, ByteSource.fromBytes(packfile));
    if (!stored) return { ok: false, error: "pack_failed", detail: "the pack has no objects" };
    packName = `${stored.name}.pack`;
  } catch (e) {
    return { ok: false, error: "pack_failed", detail: String((e as Error)?.message ?? e) };
  }

  // VERIFY before deleting: every object we're about to remove loose must read back out of the new
  // pack. We prove it by reading from a FRESH fs (no loose bytes in its cache), so a hit can only have
  // come from the pack. If any object won't read, delete nothing — the loose copies are still the truth.
  const verifyFs = new ObjectStoreFs(repo.objects);
  await verifyFs.prime();
  for (const oid of toPack) {
    try {
      await git.readObject({
        fs: verifyFs,
        dir: "/",
        gitdir: "/",
        oid,
        format: "deflated",
        cache: {},
      });
    } catch (e) {
      return {
        ok: false,
        error: "pack_failed",
        detail: `packed object ${oid} not readable from ${packName}: ${String((e as Error)?.message ?? e)}`,
      };
    }
  }

  // Safe now: identical, readable copies live in the pack. Delete the loose objects.
  let packed = 0;
  for (const oid of toPack) {
    await repo.objects.delete(`objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
    packed++;
  }

  return {
    ok: true,
    packed,
    packable: toPack.length,
    looseBefore,
    looseAfter: looseBefore - packed,
    packBytes,
    reads: fs.reads,
    dryRun: false,
  };
}

/**
 * The reachability walk repack needs — the same shape GC's mark uses, bounded on store round-trips
 * (`fs.reads`). Kept here rather than exported from gc.ts because repack only needs the oid set, and a
 * second small walker is cheaper to reason about than a shared one with two callers' concerns.
 */
async function markReachableOids(
  fs: ObjectStoreFs,
  tips: string[],
  maxReads: number,
): Promise<
  | { reachable: Set<string> }
  | { error: "read_budget_exhausted" | "unreadable_object"; detail?: string }
> {
  const reachable = new Set<string>();
  const seenTrees = new Set<string>();
  const seenCommits = new Set<string>();
  const queue = [...tips];
  const BUDGET = "read_budget_exhausted" as const;
  const over = () => fs.reads > maxReads;

  const walkTree = async (oid: string): Promise<string | null> => {
    if (seenTrees.has(oid)) return null;
    seenTrees.add(oid);
    reachable.add(oid);
    if (over()) return BUDGET;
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
        reachable.add(e.oid); // a blob: reachable, packable, never read here (the tree gave its oid)
      }
    }
    return null;
  };

  while (queue.length) {
    const oid = queue.pop()!;
    if (seenCommits.has(oid)) continue;
    seenCommits.add(oid);
    reachable.add(oid);
    if (over()) return { error: BUDGET, detail: `> ${maxReads} reads` };
    let commit;
    try {
      commit = (await git.readCommit({ fs, dir: "/", gitdir: "/", oid })).commit;
    } catch (e) {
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
  return { reachable };
}
