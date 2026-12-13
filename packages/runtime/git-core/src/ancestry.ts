/**
 * Ancestry over the stored objects: the fast-forward test of a push, a mirror push and a branch
 * that follows its remote. It reads commits through {@link Packs} (packed or loose), so it needs no
 * refs and stages nothing.
 */
import type { Packs } from "./packs";
import { parseCommit, type CommitInfo } from "./packsend";

/** Clock skew allowed between a commit and its parents (git's own slop for date-ordered walks). */
const SKEW_SECONDS = 86_400;

/** The commit `oid`, a tag peeled to its commit, or null when it is missing or not a commit. */
export async function peelToCommit(packs: Packs, oid: string): Promise<string | null> {
  for (let hops = 0; hops < 16; hops++) {
    const obj = await packs.read(oid).catch(() => null);
    if (!obj) return null;
    if (obj.type === "commit") return oid;
    if (obj.type !== "tag") return null;
    const m = /^object ([0-9a-f]{40})/m.exec(new TextDecoder().decode(obj.data));
    if (!m) return null;
    oid = m[1]!;
  }
  return null;
}

async function commitOf(packs: Packs, oid: string): Promise<CommitInfo | null> {
  const obj = await packs.read(oid).catch(() => null);
  return obj && obj.type === "commit" ? parseCommit(obj.data) : null;
}

/**
 * Whether `ancestor` is `tip` or reachable from `tip` by parents. A missing commit (a shallow
 * boundary, objects never fetched) ends that path: the answer is false unless another path proves it,
 * so "unknown" is never taken as a fast-forward.
 */
export async function isAncestor(
  packs: Packs,
  ancestor: string,
  tip: string,
  opts: { limit?: number } = {},
): Promise<boolean> {
  if (ancestor === tip) return true;
  const base = await commitOf(packs, ancestor);
  if (!base) return false;
  const floor = base.time - SKEW_SECONDS;
  const limit = opts.limit ?? 200_000;
  const seen = new Set<string>([tip]);
  const queue: CommitInfo[] = [];
  const first = await commitOf(packs, tip);
  if (first) queue.push(first);
  for (let at = 0; at < queue.length; at++) {
    if (seen.size > limit) return false;
    const info = queue[at]!;
    for (const p of info.parents) {
      if (p === ancestor) return true;
      if (seen.has(p)) continue;
      seen.add(p);
      const parent = await commitOf(packs, p);
      if (parent && parent.time >= floor) queue.push(parent);
    }
  }
  return false;
}
