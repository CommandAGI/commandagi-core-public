/**
 * **Reading history without git** — commits, branches, tags and merge topology, by parsing objects.
 *
 * Written against {@link GitFsLike}, not against a repo, and that is the point: the same walk serves a
 * repo we host (objects out of an {@link ObjectStore}) and a repo on someone's machine (its `.git`
 * read through a file broker, see `hostfs.ts`). Two very different transports, one implementation —
 * the alternative was a second history reader per transport, each with its own bugs.
 *
 * We walk the DAG ourselves rather than leaning on `git.log`: seed from HEAD plus every branch tip and
 * tag, then pop by committer timestamp. That yields the FULL parent set per commit (so a merge is
 * visibly a merge and the graph can be drawn), and it makes the traversal bound explicit — a repo with
 * 400k commits must not melt a Worker, so the walk is capped and reports whether it was truncated.
 */
import git from "isomorphic-git";
import type { GitFsLike, GitHistory, HistoryCommit, HistoryRef } from "./types";

const MAX_REFS = 500;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;

/**
 * Locate the git dir for a working tree (`<root>/.git`) or a bare repo (`<root>` itself).
 *
 * A missing marker means "not a repo"; ANY other failure — a consent refusal above all — must
 * propagate. Collapsing a refusal into "not a repository" would tell someone their repo doesn't exist
 * when the truth is their machine declined to share it, and those need different fixes.
 */
export async function resolveGitdir(fs: GitFsLike): Promise<string> {
  const probe = async (dir: string, marker: string) => {
    try {
      await fs.stat(`${dir}/${marker}`.replace(/\/+/g, "/"));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ENOENT|not_found/i.test(msg)) return false;
      throw err;
    }
  };
  if (await probe("/.git", "HEAD")) return "/.git";
  if (await probe("", "HEAD")) return "/";
  const e = new Error("not_a_repository") as Error & { code: string };
  e.code = "NOT_A_REPO";
  throw e;
}

/** Peel a ref to a commit sha. An annotated tag resolves to a tag object, which points at the commit. */
async function peel(
  fs: GitFsLike,
  gitdir: string,
  ref: string,
  cache: Record<string, unknown>,
): Promise<{ sha: string; tagSha?: string } | null> {
  try {
    const oid = await git.resolveRef({ fs, dir: "/", gitdir, ref });
    try {
      const t = await git.readTag({ fs, dir: "/", gitdir, oid, cache });
      return { sha: t.tag.object, tagSha: oid };
    } catch {
      return { sha: oid };
    }
  } catch {
    return null; // a ref that doesn't resolve (broken/partial clone) is skipped, not fatal
  }
}

async function refList(
  fs: GitFsLike,
  gitdir: string,
  names: string[],
  prefix: string,
  cache: Record<string, unknown>,
): Promise<HistoryRef[]> {
  const out: HistoryRef[] = [];
  for (const name of names.slice(0, MAX_REFS)) {
    const p = await peel(fs, gitdir, `${prefix}${name}`, cache);
    if (p) out.push({ name, sha: p.sha, ...(p.tagSha ? { tagSha: p.tagSha } : {}) });
  }
  return out;
}

/** An empty repo's history — a named HEAD and nothing else. Not an error; a fact. */
export function emptyHistory(defaultBranch: string): GitHistory {
  return {
    head: { branch: defaultBranch, sha: null, detached: false },
    commits: [],
    branches: [],
    remoteBranches: [],
    tags: [],
    truncated: false,
    roundTrips: 0,
  };
}

export async function readHistory(
  fs: GitFsLike,
  opts: { gitdir?: string; limit?: number } = {},
): Promise<GitHistory> {
  const limit = Math.min(Math.max(1, opts.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const gitdir = opts.gitdir ?? (await resolveGitdir(fs));
  const dir = "/";
  // One object cache shared by every isomorphic-git call: the pack index is parsed once, and an object
  // read twice — as a walk seed and again when popped — is inflated once. Without it the seed pass
  // would double the CPU of the whole read.
  const cache: Record<string, unknown> = {};

  let branch: string | null = null;
  try {
    branch = (await git.currentBranch({ fs, dir, gitdir, fullname: false })) ?? null;
  } catch {
    /* unborn HEAD (fresh `git init`) — no branch yet */
  }
  let headSha: string | null = null;
  try {
    headSha = await git.resolveRef({ fs, dir, gitdir, ref: "HEAD" });
  } catch {
    /* unborn HEAD — no commits at all */
  }

  const [localNames, remoteNames, tagNames] = await Promise.all([
    git.listBranches({ fs, dir, gitdir }).catch(() => [] as string[]),
    git.listBranches({ fs, dir, gitdir, remote: "origin" }).catch(() => [] as string[]),
    git.listTags({ fs, dir, gitdir }).catch(() => [] as string[]),
  ]);

  const branches = await refList(fs, gitdir, localNames, "refs/heads/", cache);
  const remoteBranches = await refList(fs, gitdir, remoteNames, "refs/remotes/origin/", cache);
  const tags = await refList(fs, gitdir, tagNames, "refs/tags/", cache);

  // Seed from HEAD + every branch tip + every tag, so commits reachable only from a non-checked-out
  // branch (or only from a tag) still appear — that is the whole point of showing refs.
  const seeds = new Set<string>();
  if (headSha) seeds.add(headSha);
  for (const b of [...branches, ...remoteBranches]) seeds.add(b.sha);
  for (const t of tags) seeds.add(t.sha);

  const commits: HistoryCommit[] = [];
  const seen = new Set<string>();
  /** Frontier keyed by oid (so a commit reachable many ways is queued once) → real committer time. */
  const frontier = new Map<string, number>();

  const readOne = async (oid: string) => {
    try {
      return await git.readCommit({ fs, dir, gitdir, oid, cache });
    } catch {
      return null; // a tag pointing at a blob/tree, or an object missing from a shallow clone
    }
  };

  // Resolve each seed's REAL timestamp before walking. Seeding at a shared sentinel priority instead
  // silently made the result "some arbitrary ref tips" rather than "the newest N commits": a repo with
  // more tags than `limit` spent the entire budget popping tips and never descended. The object cache
  // makes the re-read of a seed that later gets popped nearly free, so this costs bytes once, not twice.
  for (const s of seeds) {
    const r = await readOne(s);
    if (r) frontier.set(s, r.commit.committer?.timestamp ?? r.commit.author?.timestamp ?? 0);
  }

  while (frontier.size > 0 && commits.length < limit) {
    let bestOid = "";
    let bestAt = -1;
    for (const [oid, at] of frontier) {
      if (at > bestAt) {
        bestAt = at;
        bestOid = oid;
      }
    }
    frontier.delete(bestOid);
    if (seen.has(bestOid)) continue;
    seen.add(bestOid);

    const read = await readOne(bestOid);
    if (!read) continue;
    const c = read.commit;
    const message = c.message ?? "";
    const nl = message.indexOf("\n");
    commits.push({
      sha: read.oid,
      parents: c.parent ?? [],
      author: c.author?.name ?? "",
      email: c.author?.email ?? "",
      at: (c.committer?.timestamp ?? c.author?.timestamp ?? 0) * 1000,
      subject: (nl === -1 ? message : message.slice(0, nl)).trim(),
      body: (nl === -1 ? "" : message.slice(nl + 1)).trim(),
    });

    for (const p of c.parent ?? []) {
      if (seen.has(p) || frontier.has(p)) continue;
      const pr = await readOne(p);
      if (pr) frontier.set(p, pr.commit.committer?.timestamp ?? pr.commit.author?.timestamp ?? 0);
    }
  }

  commits.sort((a, b) => b.at - a.at);

  return {
    head: { branch, sha: headSha, detached: !branch && !!headSha },
    commits,
    branches,
    remoteBranches,
    tags,
    truncated: frontier.size > 0,
    roundTrips: fs.roundTrips ?? 0,
  };
}
