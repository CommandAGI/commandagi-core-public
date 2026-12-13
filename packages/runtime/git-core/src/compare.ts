/**
 * COMPARING TWO COMMITS — the diff a pull request is, as STRUCTURE rather than as a wall of text.
 *
 * `showCommit` (`diff.ts`) renders one commit against its first parent and returns `git show` text: a
 * single flat string. That is exactly right for "look at this commit" and it is unusable for review,
 * for one reason — a review comment is attached to a LINE (`IssueAnchor` in `@commandagi/core` is
 * `{path, line, side, commit}`), and a string cannot report which line a click landed on. Every
 * line-anchored comment surface that has ever worked is built on hunks.
 *
 * So this module adds the two things a pull request needs and a single-commit `show` does not:
 *
 *  - **an arbitrary base↔head diff.** A PR is not a commit; it is the difference between a branch and
 *    where it left the target. That means a MERGE BASE, not `head~1` — diffing head against the target
 *    tip would show every change the target gained meanwhile as if the PR had removed it, which is the
 *    classic wrong diff.
 *  - **hunks as data.** Parsed from the unified patch the existing LCS already produces, rather than
 *    from a second diff implementation: the patch text is the thing that has been exercised, and a
 *    reader of it is far easier to keep honest than a second differ that could disagree with it.
 */
import git from "isomorphic-git";
import type { GitFsLike } from "./types";
import { flattenTree, unifiedDiff, type ChangedFile } from "./diff";

/** One line of a hunk, with the numbers on BOTH sides — a comment may anchor to either. */
export interface DiffLine {
  kind: "context" | "add" | "del";
  /** 1-based line number on the old side; null for an added line. */
  oldLine: number | null;
  /** 1-based line number on the new side; null for a deleted line. */
  newLine: number | null;
  /** The line's text, without its leading marker. */
  text: string;
}

/** One `@@` hunk. */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** The `@@ … @@ <section>` trailer git emits, when present. */
  heading: string;
  lines: DiffLine[];
}

/** One file's change, with its hunks. */
export interface FileDiff {
  path: string;
  status: ChangedFile["status"];
  added: number;
  removed: number;
  binary: boolean;
  /** True when the patch was declined (too large / too many cells) — a summarized file, never a wrong
   *  patch. The UI must say so rather than render an empty diff, which reads as "no changes". */
  truncated: boolean;
  modeChange?: { from: string; to: string };
  hunks: DiffHunk[];
}

export interface CompareResult {
  /** The merge base the diff was taken from — the commit the two histories last shared. */
  base: string;
  /** The head commit the diff was taken to. */
  head: string;
  /** True when no merge base exists (unrelated histories); the diff is then base-empty → head. */
  unrelated: boolean;
  files: FileDiff[];
  /** True when the change set was bounded — more paths changed than we will walk. */
  truncated: boolean;
  /** Commits on head that are not on base, newest first. */
  commits: { sha: string; subject: string; author: string; at: number }[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/**
 * Parse a unified patch into hunks.
 *
 * A reader of a format we also WRITE, which is what makes it safe: `unifiedDiff` emits the standard
 * shape, and the tests feed this hand-written patches taken from git's own output rather than only
 * round-tripping our own. Anything before the first `@@` (the `diff --git`/`---`/`+++` preamble) is
 * skipped, so a full `git show` body parses as well as a bare patch.
 */
export function parseHunks(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    const m = HUNK_RE.exec(line);
    if (m) {
      current = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        heading: (m[5] ?? "").trim(),
        lines: [],
      };
      oldNo = current.oldStart;
      newNo = current.newStart;
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    // `\ No newline at end of file` annotates the PREVIOUS line and consumes no line number.
    if (line.startsWith("\\")) continue;
    if (line.startsWith("+")) {
      current.lines.push({ kind: "add", oldLine: null, newLine: newNo++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      current.lines.push({ kind: "del", oldLine: oldNo++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(" ") || line === "") {
      // A context line. An EMPTY string is a context line whose content is empty — git writes a bare
      // space, but trailing whitespace is stripped by editors and mail, so accepting both is what makes
      // a pasted patch parse.
      current.lines.push({
        kind: "context",
        oldLine: oldNo++,
        newLine: newNo++,
        text: line.slice(1),
      });
    } else {
      // Anything else ends the hunk (the next file's `diff --git` header, or trailing prose).
      current = null;
    }
  }
  return hunks;
}

/**
 * The merge base of two commits, or null when their histories are unrelated.
 *
 * Unrelated is a real answer, not an error: a branch pushed from a separate history is something people
 * genuinely do, and the honest diff is then "everything head has". Returning null lets the caller say
 * so instead of failing.
 */
export async function mergeBase(
  fs: GitFsLike,
  a: string,
  b: string,
  gitdir = "/",
): Promise<string | null> {
  const found = (await git
    .findMergeBase({ fs, dir: "/", gitdir, oids: [a, b] })
    .catch(() => [])) as unknown[];
  const first = found[0];
  return typeof first === "string" ? first : null;
}

/** Every change between two trees, with hunks. `baseOid` may be null (an empty tree — everything added). */
export async function diffCommits(
  fs: GitFsLike,
  baseOid: string | null,
  headOid: string,
  gitdir = "/",
): Promise<{ files: FileDiff[]; truncated: boolean }> {
  const [before, after] = await Promise.all([
    flattenTree(fs, baseOid, gitdir),
    flattenTree(fs, headOid, gitdir),
  ]);
  const paths = [...new Set([...before.paths.keys(), ...after.paths.keys()])].sort();
  const files: FileDiff[] = [];
  for (const path of paths) {
    const b = before.paths.get(path) ?? null;
    const a = after.paths.get(path) ?? null;
    if (b && a && b.oid === a.oid && b.mode === a.mode) continue;
    const [bt, at] = await Promise.all([
      b ? readBlobText(fs, b.oid, gitdir) : Promise.resolve({ text: "", size: 0 }),
      a ? readBlobText(fs, a.oid, gitdir) : Promise.resolve({ text: "", size: 0 }),
    ]);
    const status: ChangedFile["status"] = !b ? "added" : !a ? "deleted" : "modified";
    const binary = (b !== null && bt.text === null) || (a !== null && at.text === null);
    if (binary) {
      files.push({
        path,
        status,
        added: 0,
        removed: 0,
        binary: true,
        truncated: false,
        hunks: [],
        ...(b && a && b.mode !== a.mode ? { modeChange: { from: b.mode, to: a.mode } } : {}),
      });
      continue;
    }
    const d = unifiedDiff(bt.text ?? "", at.text ?? "", path, status);
    files.push({
      path,
      status,
      added: d.added,
      removed: d.removed,
      binary: false,
      truncated: d.declined === true,
      hunks: d.declined ? [] : parseHunks(d.patch),
      ...(b && a && b.mode !== a.mode ? { modeChange: { from: b.mode, to: a.mode } } : {}),
    });
  }
  return { files, truncated: before.truncated || after.truncated };
}

/** Read a blob as text, mirroring `diff.ts`'s caps. `text: null` means binary or over the cap. */
async function readBlobText(
  fs: GitFsLike,
  oid: string,
  gitdir: string,
): Promise<{ text: string | null; size: number }> {
  const { blob } = await git.readBlob({ fs, dir: "/", gitdir, oid }).catch(() => ({ blob: null }));
  if (!blob) return { text: null, size: 0 };
  const bytes = blob as Uint8Array;
  if (bytes.byteLength > 512 * 1024) return { text: null, size: bytes.byteLength };
  // A NUL byte is the same binary test git uses, and it is the one that matters here: an empty search
  // for it is exactly how a binary file gets rendered as a garbage patch.
  if (bytes.includes(0)) return { text: null, size: bytes.byteLength };
  return { text: new TextDecoder().decode(bytes), size: bytes.byteLength };
}

/**
 * COMPARE TWO REFS — what a pull request shows.
 *
 * The diff is taken from the MERGE BASE, not from the target's tip. Diffing against the tip shows every
 * change the target branch gained since the PR forked as though this PR had reverted them, which is the
 * single most common way a review UI lies about what is being proposed.
 */
export async function compareCommits(
  fs: GitFsLike,
  baseOid: string,
  headOid: string,
  opts: { gitdir?: string; commitLimit?: number } = {},
): Promise<CompareResult> {
  const gitdir = opts.gitdir ?? "/";
  const base = await mergeBase(fs, baseOid, headOid, gitdir);
  const { files, truncated } = await diffCommits(fs, base, headOid, gitdir);
  return {
    base: base ?? "",
    head: headOid,
    unrelated: base === null,
    files,
    truncated,
    commits: await commitsBetween(fs, base, headOid, gitdir, opts.commitLimit ?? 100),
  };
}

/** Commits reachable from `head` but not from `base`, newest first. */
async function commitsBetween(
  fs: GitFsLike,
  base: string | null,
  head: string,
  gitdir: string,
  limit: number,
): Promise<CompareResult["commits"]> {
  const out: CompareResult["commits"] = [];
  const seen = new Set<string>();
  const queue = [head];
  while (queue.length && out.length < limit) {
    const oid = queue.shift()!;
    if (!oid || oid === base || seen.has(oid)) continue;
    seen.add(oid);
    const read = await git.readCommit({ fs, dir: "/", gitdir, oid }).catch(() => null);
    if (!read) continue;
    const c = read.commit;
    out.push({
      sha: read.oid,
      subject: (c.message ?? "").split("\n")[0] ?? "",
      author: c.author?.name ?? "",
      at: (c.committer?.timestamp ?? c.author?.timestamp ?? 0) * 1000,
    });
    for (const p of c.parent ?? []) queue.push(p);
  }
  return out.sort((a, b) => b.at - a.at);
}
