/**
 * **BLAME — which commit last touched each line of a file.**
 *
 * `history.ts` answers "what happened to this repo" and `compare.ts` answers "what does this change
 * do". Blame answers the third question, the one a reader of unfamiliar code actually asks: *why is
 * this line here, and who do I ask about it.* It is the only read in this package keyed on a LINE
 * rather than on a commit or a path, which is what makes it the natural partner of the line-anchored
 * review surface `compare.ts` exists to feed — a review comment and a blame annotation point at the
 * same coordinate.
 *
 * ## How it works, and why this way
 *
 * Git's own blame walks history backwards carrying the lines it has not yet explained, and so does
 * this: start with every line of the file at `headOid` unattributed, diff each commit against its
 * first parent, attribute the lines that the diff shows as ADDED to that commit, and carry the rest
 * down to the parent under their parent-side line numbers. A line is attributed to the commit that
 * last CHANGED it; a line nobody has touched since it was written keeps its original commit however
 * many commits have edited its neighbours. That is the semantic, and it falls out of "carry the
 * unattributed lines down" rather than being special-cased anywhere.
 *
 * The diff is the one in `diff.ts`, read through `compare.ts`'s hunk parser — NOT a second differ.
 * A blame built on its own line-matching would disagree with the patch shown right next to it in the
 * UI, and there is no way for a reader to tell which of the two is lying. Sharing the LCS means the
 * annotation and the patch are the same claim rendered twice.
 *
 * ## Bounds
 *
 * This runs in a Worker, so every loop here is capped and says so:
 *
 *  - **the walk** stops after `maxCommits` commits VISITED (default 200), not after 200 commits that
 *    changed the file. Visiting is what costs — a commit read plus a path resolution each — so that is
 *    what the budget is denominated in. A repo whose history is longer than the budget is the normal
 *    case, not an error.
 *  - **the diff** is bounded by `unifiedDiff`'s own LCS cell cap, which declines a file rather than
 *    attempting an allocation that would take the isolate down. A declined diff ends the walk.
 *  - **path resolution** goes through `git.readBlob({ filepath })`, which walks only the trees along
 *    one path. `flattenTree` would flatten the WHOLE tree at every commit — for a 200-commit walk of a
 *    large repo that is hundreds of full-tree traversals to answer a question about one file.
 *
 * When the walk stops with lines still unexplained, those lines are attributed to the last commit
 * examined and `truncated` is set. That is git's own boundary behaviour (`git blame` marks a boundary
 * commit with `^` and attributes the remaining lines to it); the alternative — a line with no commit
 * on it — would force every consumer to render a hole.
 *
 * ## Known limit
 *
 * Only the FIRST parent is followed. For a merge whose file content came from the second parent, the
 * merge commit itself is credited rather than the branch it merged. Git's default blame searches all
 * parents to find the one that explains a line; doing that needs an N-way walk with its own bound, and
 * the honest thing is to name the gap here rather than let a reader assume otherwise.
 */
import git from "isomorphic-git";
import type { GitFsLike } from "./types";
import { unifiedDiff } from "./diff";
import { parseHunks, type DiffHunk } from "./compare";

/** Commits VISITED before the walk gives up. See the bounds note above. */
const DEFAULT_MAX_COMMITS = 200;

export interface BlameLine {
  /** 1-based line number in the file at `headOid`. */
  line: number;
  text: string;
  /** The commit that last changed this line. */
  commit: string;
  author: string;
  /** ms epoch (committer time — what `git log` orders by, and what `history.ts` reports). */
  at: number;
  subject: string;
}

export interface BlameResult {
  path: string;
  lines: BlameLine[];
  /** True when the walk stopped before every line was explained — see the boundary note above. */
  truncated: boolean;
}

/** What a blamed line needs to know about the commit it belongs to. */
interface CommitMeta {
  commit: string;
  author: string;
  at: number;
  subject: string;
}

/**
 * Map the given NEW-side line numbers back to their line numbers on the OLD side of a patch, or to
 * `null` for a line the patch ADDED (i.e. one that has no old-side ancestor, so the commit that
 * produced this patch is the commit that put it there).
 *
 * Exported and pure because it is the whole of blame's correctness: everything else in this file is
 * bookkeeping around it. It takes hunks rather than patch text so it can be pinned against hunks
 * typed out from git's own `diff` output, not only against what `unifiedDiff` happens to emit —
 * a mapper tested solely on its sibling writer would agree with a wrong writer.
 *
 * Lines OUTSIDE every hunk are unchanged and shift by the running difference the earlier hunks have
 * accumulated between the two sides. That arithmetic — rather than requiring hunks to carry context —
 * is why the walk can ask for `context = 0` patches, which is a large constant factor on a big file.
 */
export function traceLines(hunks: DiffHunk[], lines: number[]): Map<number, number | null> {
  const explicit = new Map<number, number | null>();
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.kind === "add") explicit.set(l.newLine!, null);
      else if (l.kind === "context") explicit.set(l.newLine!, l.oldLine);
    }
  }
  // Sorted by new-side position so the offset scan below can stop at the first hunk that has not
  // ended yet. parseHunks already yields patch order, but a hand-written patch is a legal input.
  const bounds = hunks
    .map((h) => ({
      end: h.newStart + h.newLines,
      offset: h.oldStart + h.oldLines - (h.newStart + h.newLines),
    }))
    .sort((a, b) => a.end - b.end);

  const out = new Map<number, number | null>();
  for (const line of lines) {
    const known = explicit.get(line);
    if (known !== undefined) {
      out.set(line, known);
      continue;
    }
    let offset = 0;
    for (const b of bounds) {
      if (b.end > line) break;
      offset = b.offset;
    }
    out.set(line, line + offset);
  }
  return out;
}

/**
 * Split text into lines the same way `unifiedDiff` does, because the line numbers this file reasons
 * about are the ones that appear in its patches. A private copy of the same three lines is worth far
 * less than the bug where blame counts lines one way and the patch another.
 */
function splitLines(text: string): string[] {
  if (text === "") return [];
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

/**
 * One path's blob at one commit, or null when the path does not exist there.
 *
 * `text: null` means the blob is binary or over the diff cap — a real file we cannot line-attribute,
 * which is a different answer from "absent" and must not be collapsed into it.
 *
 * Only a *missing path* is swallowed. Any other failure propagates: a store read that failed would
 * otherwise be indistinguishable from "the file was created at this commit", and blame would credit
 * an innocent commit with the entire file rather than reporting an outage.
 */
async function blobAt(
  fs: GitFsLike,
  gitdir: string,
  commitOid: string,
  path: string,
  cache: Record<string, unknown>,
): Promise<{ oid: string; text: string | null } | null> {
  let read;
  try {
    read = await git.readBlob({ fs, dir: "/", gitdir, oid: commitOid, filepath: path, cache });
  } catch (err) {
    const code = (err as { code?: string }).code;
    // NotFoundError: no such path here. ObjectTypeError: the path exists but is a tree/submodule at
    // this commit, which for the purpose of blaming a FILE is the same "no file here".
    if (code === "NotFoundError" || code === "ObjectTypeError") return null;
    throw err;
  }
  const bytes = read.blob;
  if (bytes.byteLength > 512 * 1024) return { oid: read.oid, text: null };
  try {
    return { oid: read.oid, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { oid: read.oid, text: null };
  }
}

function metaOf(read: {
  oid: string;
  commit: {
    message?: string;
    author?: { name?: string; timestamp?: number };
    committer?: { timestamp?: number };
  };
}): CommitMeta {
  const c = read.commit;
  const message = c.message ?? "";
  const nl = message.indexOf("\n");
  return {
    commit: read.oid,
    author: c.author?.name ?? "",
    at: (c.committer?.timestamp ?? c.author?.timestamp ?? 0) * 1000,
    subject: (nl === -1 ? message : message.slice(0, nl)).trim(),
  };
}

/**
 * Blame `path` as it stands at `headOid`.
 *
 * Throws `not_found` when the path does not exist at head — the caller asked about a file that isn't
 * there, and an empty blame would read as "a file with no lines", which is a different fact.
 *
 * A binary or over-cap file at head returns NO lines with `truncated: true`. It exists, we simply
 * cannot express it as lines; saying so is what lets the UI show "binary file" rather than an empty
 * annotation gutter that reads as an empty file.
 */
export async function blameFile(
  fs: GitFsLike,
  headOid: string,
  path: string,
  opts: { gitdir?: string; maxCommits?: number } = {},
): Promise<BlameResult> {
  const gitdir = opts.gitdir ?? "/";
  const maxCommits = Math.max(1, opts.maxCommits ?? DEFAULT_MAX_COMMITS);
  // One object cache across every isomorphic-git call in the walk: consecutive commits share almost
  // all of their trees, so without it the same tree object is inflated once per commit visited.
  const cache: Record<string, unknown> = {};

  const head = await blobAt(fs, gitdir, headOid, path, cache);
  if (!head) throw new Error("not_found");
  if (head.text === null) return { path, lines: [], truncated: true };

  const text = splitLines(head.text);
  /** Head line index (0-based) → its 1-based line number in the version at the commit being examined. */
  let cursor = new Map<number, number>();
  for (let i = 0; i < text.length; i++) cursor.set(i, i + 1);
  const attributed = new Map<number, CommitMeta>();

  let commitOid: string | null = headOid;
  let currentText = head.text;
  let currentBlobOid = head.oid;
  let visited = 0;
  let truncated = false;
  /** The oldest commit examined — the boundary the remaining lines belong to if the walk is cut short. */
  let boundary: CommitMeta | null = null;

  while (commitOid && cursor.size > 0) {
    if (visited >= maxCommits) {
      truncated = true;
      break;
    }
    visited++;
    const read = await git.readCommit({ fs, dir: "/", gitdir, oid: commitOid, cache });
    const meta = metaOf(read);
    boundary = meta;

    const parent = read.commit.parent?.[0] ?? null;
    const parentBlob = parent ? await blobAt(fs, gitdir, parent, path, cache) : null;
    if (!parentBlob) {
      // A root commit, or the commit that created the file. Either way nothing older can explain any
      // remaining line, so they are all this commit's — and the walk is COMPLETE, not truncated.
      for (const i of cursor.keys()) attributed.set(i, meta);
      cursor.clear();
      break;
    }
    if (parentBlob.text === null) {
      // The file was binary (or over the cap) before this commit. We cannot line up the two sides, and
      // guessing would put the wrong author on real lines, so we stop and report the walk as cut short.
      truncated = true;
      break;
    }

    if (parentBlob.oid !== currentBlobOid) {
      const d = unifiedDiff(parentBlob.text, currentText, path, "modified", 0);
      if (d.declined) {
        // The LCS declined this pair (see MAX_DIFF_CELLS in diff.ts). No attribution is better than an
        // invented one; the boundary sweep below credits what is left and `truncated` says why.
        truncated = true;
        break;
      }
      const trace = traceLines(parseHunks(d.patch), [...cursor.values()]);
      for (const [index, line] of [...cursor]) {
        const old = trace.get(line) ?? null;
        if (old === null) {
          attributed.set(index, meta);
          cursor.delete(index);
        } else {
          cursor.set(index, old);
        }
      }
    }
    // An unchanged blob oid means this commit did not touch the file at all: every line keeps its
    // number and carries straight through. Skipping the diff there is what makes blaming a file in a
    // busy repo affordable — most commits in the walk are about something else entirely.

    commitOid = parent;
    currentText = parentBlob.text;
    currentBlobOid = parentBlob.oid;
  }

  // Whatever the walk could not explain belongs to the boundary commit — git's `^` semantics. `boundary`
  // is only null if the loop never ran, which means the file at head has no lines at all.
  if (cursor.size > 0) {
    truncated = true;
    if (boundary) for (const i of cursor.keys()) attributed.set(i, boundary);
  }

  return {
    path,
    lines: text.map((line, i) => {
      const meta = attributed.get(i)!;
      return {
        line: i + 1,
        text: line,
        commit: meta.commit,
        author: meta.author,
        at: meta.at,
        subject: meta.subject,
      };
    }),
    truncated,
  };
}
