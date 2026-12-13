/**
 * Opening a repo, and resolving what a caller means by a ref.
 *
 * Everything else in this package starts here: `open()` produces a filesystem whose refs are already
 * materialized, so any isomorphic-git call can resolve `HEAD`, a branch or a tag by name — while the
 * {@link RefStore} remains the only thing that ever *writes* one.
 */
import git from "isomorphic-git";
import { ObjectStoreFs } from "./store";
import type { GitRepo, ObjectStore, RefRow } from "./types";

export interface OpenRepo {
  fs: ObjectStoreFs;
  /** Every ref, already staged into `fs`. */
  refs: RefRow[];
  defaultBranch: string;
  /** True when the repo has no refs at all — brand new, or never pushed to. */
  empty: boolean;
}

/** Open a repo's object store and stage its refs (plus a `HEAD` symref) into the filesystem. */
export async function open(repo: GitRepo): Promise<OpenRepo> {
  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();
  const refs = await repo.refs.list();
  for (const r of refs) fs.stage(`/${r.name}`, `${r.oid}\n`);
  const defaultBranch = repo.defaultBranch || "main";
  stageScaffold(fs, defaultBranch);
  return { fs, refs, defaultBranch, empty: refs.length === 0 };
}

/**
 * A bare repo's `HEAD` and `config`, staged and never written: isomorphic-git reads both, and the
 * {@link RefStore} (with the repo's row for `HEAD`) is the only writer of record. So the object store
 * holds objects, packs and `shallow`, and no ref.
 */
export function stageScaffold(fs: ObjectStoreFs, defaultBranch: string): void {
  fs.stage("/HEAD", `ref: refs/heads/${defaultBranch || "main"}\n`);
  fs.stage("/config", "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = true\n");
}

/** The commits a shallow repo has without their parents (git's `shallow` file); empty when complete. */
export async function readShallow(objects: ObjectStore): Promise<Set<string>> {
  const bytes = await objects.get("shallow");
  if (!bytes) return new Set();
  return new Set(new TextDecoder().decode(bytes).split("\n").filter((l) => /^[0-9a-f]{40}$/.test(l)));
}

/**
 * Resolve what a human or a URL means by a ref: a full ref name, a bare branch or tag name, `HEAD`,
 * or a raw oid — peeling an annotated tag to the commit it points at.
 */
export async function resolveCommit(fs: ObjectStoreFs, ref: string): Promise<string> {
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
  for (const candidate of [ref, `refs/heads/${ref}`, `refs/tags/${ref}`]) {
    try {
      const oid = await git.resolveRef({ fs, dir: "/", gitdir: "/", ref: candidate });
      try {
        const t = await git.readTag({ fs, dir: "/", gitdir: "/", oid });
        return t.tag.object;
      } catch {
        return oid; // lightweight tag / branch — already a commit
      }
    } catch {
      /* try the next spelling */
    }
  }
  throw new Error("bad_ref");
}
