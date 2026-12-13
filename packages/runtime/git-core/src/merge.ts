/**
 * **Merging without a working tree** — fast-forward, or a 3-way tree merge writing a merge commit,
 * straight onto the object store. Conflicts abort cleanly (there is no working tree to leave dirty)
 * and surface as `conflict`.
 *
 * isomorphic-git never moves a ref here (`noUpdateBranch`): the {@link RefStore} is the only ref
 * writer, so a merge leaves no `refs/heads/*` file in the object store.
 *
 * Bounded by the host's CPU/memory like the rest of this package; large or contentious merges are the
 * spill-to-a-real-machine case.
 */
import git from "isomorphic-git";
import { open } from "./repo";
import type { Author, GitRepo } from "./types";

export type MergeResult =
  | {
      ok: true;
      /** The merged commit: the merge commit, the fast-forwarded tip, or the unchanged tip. */
      oid: string;
      /** The target branch's tip the merge started from: the `old` of the caller's CAS. */
      from: string;
      fastForward: boolean;
      /** The source was already in the target: `oid === from`, nothing to move. */
      alreadyMerged: boolean;
    }
  | { ok: false; conflict: true }
  | { ok: false; error: string };

export interface MergeOptions {
  /**
   * Compute the merge and write its objects, but leave the branch where it is. The caller moves it
   * with a CAS from `from` to `oid` when it is ready (a working tree is written first, the ref last).
   */
  noUpdateBranch?: boolean;
}

/**
 * Merge `source` into the branch `targetBranch`. `source` is a branch name, or a full ref name
 * (`refs/remotes/origin/main`, `refs/tags/v1`).
 */
export async function mergeBranches(
  repo: GitRepo,
  targetBranch: string,
  source: string,
  author: Author,
  opts: MergeOptions = {},
): Promise<MergeResult> {
  const targetRef = `refs/heads/${targetBranch}`;
  const sourceRef = source.startsWith("refs/") ? source : `refs/heads/${source}`;
  const targetOid = await repo.refs.get(targetRef);
  const sourceOid = await repo.refs.get(sourceRef);
  if (!targetOid || !sourceOid) return { ok: false, error: "branch not found" };

  // `open` already staged every ref into the fs, so isomorphic-git can resolve `ours`/`theirs`
  // without either of them being written to the object store.
  const { fs } = await open(repo);
  const sourceName = source.startsWith("refs/")
    ? source.replace(/^refs\/(heads|remotes|tags)\//, "")
    : `branch '${source}'`;

  try {
    const res = await git.merge({
      fs,
      dir: "/",
      gitdir: "/",
      ours: targetRef,
      theirs: sourceRef,
      fastForward: true,
      noUpdateBranch: true,
      abortOnConflict: true,
      author: { name: author.name, email: author.email },
      committer: { name: author.name, email: author.email },
      message: `Merge ${sourceName} into ${targetBranch}`,
      cache: {},
    });
    const oid = res.oid;
    if (!oid) return { ok: false, error: "merge produced no commit" };
    const alreadyMerged = !!res.alreadyMerged || oid === targetOid;
    const done = {
      ok: true as const,
      oid,
      from: targetOid,
      fastForward: !!res.fastForward,
      alreadyMerged,
    };
    if (opts.noUpdateBranch || alreadyMerged) return done;
    // CAS off the pre-merge oid, so a push that landed while the merge computed wins instead of being
    // overwritten by it.
    if (!(await repo.refs.cas(targetRef, targetOid, oid))) return { ok: false, error: "stale_ref" };
    return done;
  } catch (e) {
    const name = (e as { code?: string; name?: string })?.code || (e as Error)?.name || "";
    if (/Conflict/i.test(name) || /conflict/i.test(String((e as Error)?.message)))
      return { ok: false, conflict: true };
    return { ok: false, error: String((e as Error)?.message ?? "merge failed").slice(0, 160) };
  }
}
