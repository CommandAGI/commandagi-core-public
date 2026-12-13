/**
 * **Writing a commit without git** — no working tree, no index, no `git` binary.
 *
 * Blobs are written, trees are rebuilt by overlay, a commit object is written, and the branch moves by
 * compare-and-swap on the {@link RefStore}. The CAS is the whole safety story: the caller states the
 * branch tip it edited against, and a concurrent writer that moved the branch first makes this fail
 * `stale_ref` rather than orphaning that writer's commits.
 */
import git from "isomorphic-git";
import { open } from "./repo";
import { fromBase64 } from "./tree";
import { ZERO_OID, type Author, type CommitResult, type FileEdit, type GitRepo } from "./types";
import type { ObjectStoreFs } from "./store";

export interface CommitInput {
  branch?: string;
  message: string;
  edits: FileEdit[];
  author: Author;
  /** The branch tip the edits were made against; omit to accept whatever the tip is now. */
  expectedOid?: string | null;
}

/** A tree being built in memory: name → child dir, or name → blob entry. */
interface TreeDraft {
  dirs: Map<string, TreeDraft>;
  blobs: Map<string, { oid: string; mode: string } | null>;
}

function draft(): TreeDraft {
  return { dirs: new Map(), blobs: new Map() };
}

/**
 * Normalize an edit path, or reject it.
 *
 * A LEADING SLASH is normalized away, not refused: repo paths are root-relative, so `/src/x` names
 * exactly one file and every caller means the same thing by it. Everything genuinely ambiguous is
 * refused loudly instead — traversal (`..`), an empty segment (`a//b`, which two callers would spell
 * for two different reasons), and any attempt to write inside `.git`, which is not a path in the tree
 * at all but a way to describe the repository to itself.
 */
function normalizeEditPath(p: string): string | null {
  const clean = p.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!clean) return null;
  const segs = clean.split("/");
  // `.git` case-INSENSITIVELY: on a case-folding checkout (macOS, Windows) `.GIT/config` is `.git/config`,
  // and a repo carrying one is a repo that cannot be cloned cleanly.
  if (segs.some((s) => !s || s === "." || s === ".." || s.toLowerCase() === ".git")) return null;
  return segs.join("/");
}

/**
 * Recursively write the edited tree, layering `edits` over the base tree at `baseOid`.
 *
 * Written as an explicit overlay rather than "read everything, mutate, write everything" so the cost
 * is proportional to what CHANGED: an untouched subdirectory keeps its existing tree oid and is never
 * read at all. Editing one file in a large repo therefore writes a handful of tree objects, not a
 * transcription of the whole repository.
 */
async function writeTreeOverlay(
  fs: ObjectStoreFs,
  baseOid: string | null,
  edits: TreeDraft,
  isRoot: boolean,
): Promise<string | null> {
  // A failed base-tree read MUST propagate. Treating it as "the base tree was empty" would turn a
  // transient R2 hiccup into a valid commit that deletes every file the edit didn't mention — the CAS
  // would accept it (the tip never moved) and nothing downstream could tell it from an intentional
  // wipe. Failing the commit is the only safe reading of "I could not see what was there before".
  const base = baseOid
    ? await git.readTree({ fs, dir: "/", gitdir: "/", oid: baseOid })
    : { tree: [] as Awaited<ReturnType<typeof git.readTree>>["tree"] };

  const out: Array<{ mode: string; path: string; oid: string; type: "blob" | "tree" | "commit" }> =
    [];
  const handled = new Set<string>();

  for (const entry of base.tree) {
    handled.add(entry.path);
    if (edits.blobs.has(entry.path)) {
      const b = edits.blobs.get(entry.path)!;
      if (b === null) continue; // deleted
      // Preserve the existing mode so an executable file stays executable across an edit.
      out.push({
        mode: entry.mode === "100755" ? "100755" : b.mode,
        path: entry.path,
        oid: b.oid,
        type: "blob",
      });
      continue;
    }
    if (edits.dirs.has(entry.path)) {
      // A path that was a BLOB and is now a directory replaces the blob, the way git does it. Gating
      // this on `entry.type === "tree"` instead would re-emit the old blob and then skip the new
      // directory as already-handled — dropping the edit while reporting success.
      const sub = await writeTreeOverlay(
        fs,
        entry.type === "tree" ? entry.oid : null,
        edits.dirs.get(entry.path)!,
        false,
      );
      if (sub) out.push({ mode: "040000", path: entry.path, oid: sub, type: "tree" });
      continue; // an emptied subtree drops out of its parent, exactly as git does
    }
    out.push({
      mode: entry.mode,
      path: entry.path,
      oid: entry.oid,
      type: entry.type as "blob" | "tree" | "commit",
    });
  }

  for (const [name, b] of edits.blobs) {
    if (handled.has(name) || b === null) continue;
    out.push({ mode: b.mode, path: name, oid: b.oid, type: "blob" });
  }
  for (const [name, sub] of edits.dirs) {
    if (handled.has(name)) continue;
    const oid = await writeTreeOverlay(fs, null, sub, false);
    if (oid) out.push({ mode: "040000", path: name, oid, type: "tree" });
  }

  // An emptied SUBTREE drops out of its parent (git has no empty directories). An emptied ROOT is a
  // different thing entirely — it's a repo whose last file was deleted, which is a real commit against
  // the empty tree, not "nothing changed".
  if (!out.length && !isRoot) return null;
  return git.writeTree({ fs, dir: "/", gitdir: "/", tree: out });
}

/**
 * Commit files into a repo. The one write in this package, and the only place a ref moves.
 */
export async function commitFiles(repo: GitRepo, input: CommitInput): Promise<CommitResult> {
  if (!input.edits.length) return { ok: false, error: "no_changes" };

  const { fs, defaultBranch } = await open(repo);
  const branch = input.branch || defaultBranch;
  const refName = `refs/heads/${branch}`;
  const tip = await repo.refs.get(refName);
  if (input.expectedOid !== undefined && (input.expectedOid ?? null) !== (tip ?? null))
    return { ok: false, error: "stale_ref" };

  // Stage every edit into a draft tree, writing blobs as we go.
  const root = draft();
  for (const edit of input.edits) {
    const path = normalizeEditPath(edit.path);
    if (!path) return { ok: false, error: "bad_path" };
    const segs = path.split("/");
    const name = segs.pop()!;
    let node = root;
    for (const seg of segs) {
      if (!node.dirs.has(seg)) node.dirs.set(seg, draft());
      node = node.dirs.get(seg)!;
    }
    if (edit.content === null) {
      node.blobs.set(name, null);
      continue;
    }
    const bytes =
      edit.encoding === "base64"
        ? fromBase64(edit.content)
        : new TextEncoder().encode(edit.content);
    const oid = await git.writeBlob({ fs, dir: "/", gitdir: "/", blob: bytes });
    node.blobs.set(name, { oid, mode: "100644" });
  }

  let baseTree: string | null = null;
  if (tip) {
    const parentCommit = await git
      .readCommit({ fs, dir: "/", gitdir: "/", oid: tip })
      .catch(() => null);
    if (!parentCommit) return { ok: false, error: "bad_ref" };
    baseTree = parentCommit.commit.tree;
  }
  const tree = await writeTreeOverlay(fs, baseTree, root, true);
  if (!tree) return { ok: false, error: "no_changes" };
  // An edit that reproduces the existing tree byte-for-byte is a no-op, not an empty commit.
  if (baseTree && tree === baseTree) return { ok: false, error: "no_changes" };

  // Timestamps are seconds; git's timezone offset is minutes WEST of UTC, and this runs in UTC, so 0
  // is correct here rather than merely convenient.
  const when = { timestamp: Math.floor(Date.now() / 1000), timezoneOffset: 0 };
  const oid = await git.writeCommit({
    fs,
    dir: "/",
    gitdir: "/",
    commit: {
      tree,
      parent: tip ? [tip] : [],
      author: { ...input.author, ...when },
      committer: { ...input.author, ...when },
      message: input.message.endsWith("\n") ? input.message : `${input.message}\n`,
    },
  });

  if (!(await repo.refs.cas(refName, tip, oid))) return { ok: false, error: "stale_ref" };
  return { ok: true, oid, branch, parents: tip ? [tip] : [] };
}

/** Delete a branch, refusing if it moved since the caller looked. */
export async function deleteBranch(
  repo: GitRepo,
  branch: string,
  expectedOid?: string | null,
): Promise<boolean> {
  const name = `refs/heads/${branch}`;
  const tip = expectedOid !== undefined ? expectedOid : await repo.refs.get(name);
  return repo.refs.cas(name, tip ?? null, ZERO_OID);
}

/** Point a branch at an existing commit (create it if absent). Used for branching and resets. */
export async function setBranch(
  repo: GitRepo,
  branch: string,
  oid: string,
  expectedOid: string | null = null,
): Promise<boolean> {
  return repo.refs.cas(`refs/heads/${branch}`, expectedOid, oid);
}
