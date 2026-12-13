/**
 * **Diffing without git** — `git show --stat --patch` text, computed from objects.
 *
 * Generic over {@link GitFsLike}, so the same engine explains a commit in a repo we host and a commit
 * in a repo on a mounted machine. That generality is what let the machine-coupled surface stop
 * shelling out to `git show` for diffs: reading a commit is reading objects, wherever they live.
 */
import git from "isomorphic-git";
import type { GitFsLike } from "./types";

/** Cap the patch we will compute/ship, so one enormous commit can't eat the Worker's CPU budget. */
const MAX_PATCH_BYTES = 200_000;
/**
 * Cap on the paths a DIFF will walk. Deliberately much larger than a directory listing's cap: a
 * listing that stops early is a shortened menu, but a diff that stops early is a WRONG ANSWER about
 * what a commit did. Both report when they bite rather than quietly shrinking.
 */
const MAX_DIFF_PATHS = 20_000;
/** Files larger than this are summarized rather than diffed (the same call `git` makes for binaries). */
const MAX_DIFF_FILE_BYTES = 512 * 1024;
/**
 * Cap on LCS table cells (~16MB as a Uint32Array). Bytes do not bound lines — a 500KB lockfile is
 * ~20k lines, whose O(n·m) table would want ~1.6GB against a Worker's 128MB heap — so the line-space
 * cost is bounded on its own terms, not left to follow from {@link MAX_DIFF_FILE_BYTES}.
 */
const MAX_DIFF_CELLS = 4_000_000;

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
  before: string | null;
  after: string | null;
  binary: boolean;
  /** Set when the file's mode changed (e.g. `chmod +x`), which may be the ONLY thing that changed. */
  modeChange?: { from: string; to: string };
}

/**
 * Flatten a commit's tree to path → `{ oid, mode }`, bounded (see {@link MAX_DIFF_PATHS}).
 *
 * The MODE is part of the identity, not decoration: `chmod +x script.sh` changes a file without
 * changing a byte of it, and keying on the oid alone would render that commit as empty.
 */
export async function flattenTree(
  fs: GitFsLike,
  commitOid: string | null,
  gitdir = "/",
): Promise<{ paths: Map<string, { oid: string; mode: string }>; truncated: boolean }> {
  const out = new Map<string, { oid: string; mode: string }>();
  let truncated = false;
  if (!commitOid) return { paths: out, truncated };
  const walk = async (oid: string, prefix: string, depth: number): Promise<void> => {
    if (out.size >= MAX_DIFF_PATHS || depth > 32) {
      truncated = true;
      return;
    }
    const t = await git.readTree({ fs, dir: "/", gitdir, oid }).catch(() => null);
    if (!t) return;
    for (const e of t.tree) {
      const p = prefix ? `${prefix}/${e.path}` : e.path;
      if (e.type === "tree") await walk(e.oid, p, depth + 1);
      else if (e.type === "blob") out.set(p, { oid: e.oid, mode: e.mode });
    }
  };
  const c = await git.readCommit({ fs, dir: "/", gitdir, oid: commitOid }).catch(() => null);
  if (c) await walk(c.commit.tree, "", 0);
  return { paths: out, truncated };
}

/** Decode a blob as text, or report it binary — the same "does this decode as UTF-8" test as `readRepoBlob`. */
async function blobText(
  fs: GitFsLike,
  oid: string,
  gitdir = "/",
): Promise<{ text: string | null; size: number }> {
  const { blob } = await git
    .readBlob({ fs, dir: "/", gitdir, oid })
    .catch(() => ({ blob: null as Uint8Array | null }));
  if (!blob) return { text: null, size: 0 };
  if (blob.byteLength > MAX_DIFF_FILE_BYTES) return { text: null, size: blob.byteLength };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(blob), size: blob.byteLength };
  } catch {
    return { text: null, size: blob.byteLength };
  }
}

/**
 * Split into lines, remembering whether the text ended with a newline.
 *
 * The trailing newline is a real difference — stripping it makes a commit that removes the final
 * newline render as "0 insertions, 0 deletions" with an empty patch, i.e. as no change at all. Git
 * shows it as a hunk plus `\ No newline at end of file`, and so do we.
 */
function splitLines(text: string): { lines: string[]; newlineAtEof: boolean } {
  if (text === "") return { lines: [], newlineAtEof: true };
  const newlineAtEof = text.endsWith("\n");
  return { lines: (newlineAtEof ? text.slice(0, -1) : text).split("\n"), newlineAtEof };
}

const NO_NEWLINE = "\\ No newline at end of file";

/**
 * Longest-common-subsequence line diff, emitted as unified hunks.
 *
 * A full Myers implementation is not warranted here — but O(n·m) memory is, so the table is bounded
 * EXPLICITLY rather than implicitly by the byte cap upstream. Bytes don't bound lines: a 500KB
 * lockfile is ~20k lines, whose table would be ~1.6GB against a 128MB Worker heap — an allocation
 * that fails hard, taking the whole `show` with it. Past the cell budget we decline the file and say
 * so, which is the same contract as "binary" or "too large": a summarized file, never a wrong patch.
 */
export function unifiedDiff(
  before: string,
  after: string,
  path: string,
  status: ChangedFile["status"],
  context = 3,
): { patch: string; added: number; removed: number; declined?: boolean } {
  const { lines: a, newlineAtEof: aNl } = splitLines(before);
  const { lines: b, newlineAtEof: bNl } = splitLines(after);

  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) {
    return {
      patch: [
        `diff --git a/${path} b/${path}`,
        `File too large to diff (${n} → ${m} lines); showing counts only.`,
      ].join("\n"),
      added: status === "deleted" ? 0 : m,
      removed: status === "added" ? 0 : n,
      declined: true,
    };
  }
  const lcs: Uint32Array = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[at(i, j)] =
        a[i] === b[j]
          ? lcs[at(i + 1, j + 1)]! + 1
          : Math.max(lcs[at(i + 1, j)]!, lcs[at(i, j + 1)]!);
    }
  }
  // Walk the table into an edit script. Each op remembers which side-indices it consumed, so the
  // emitter can tell when it is printing the FINAL line of either side (where the no-newline marker goes).
  type Op = { kind: " " | "-" | "+"; line: string; ai: number; bi: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i]!, ai: i, bi: j });
      i++;
      j++;
    } else if (lcs[at(i + 1, j)]! >= lcs[at(i, j + 1)]!) {
      ops.push({ kind: "-", line: a[i]!, ai: i, bi: -1 });
      i++;
    } else {
      ops.push({ kind: "+", line: b[j]!, ai: -1, bi: j });
      j++;
    }
  }
  for (; i < n; i++) ops.push({ kind: "-", line: a[i]!, ai: i, bi: -1 });
  for (; j < m; j++) ops.push({ kind: "+", line: b[j]!, ai: -1, bi: j });

  let added = ops.filter((o) => o.kind === "+").length;
  let removed = ops.filter((o) => o.kind === "-").length;
  // A file whose ONLY change is its trailing newline has no differing lines, yet it is not unchanged.
  // Git renders it as the last line replacing itself (`-x` / `+x`) with the marker on whichever side
  // lacks the newline; splitting the final context op into that pair reproduces exactly that.
  if (!added && !removed) {
    if (aNl === bNl) {
      // No lines differ. For a MODIFIED file that means nothing to show — but an added or deleted
      // EMPTY file is a real change with no lines in it, and git still prints its header stanza.
      // Returning "" for those made creating an empty file look like it never happened.
      if (status === "modified") return { patch: "", added: 0, removed: 0 };
      return {
        patch: [
          `diff --git a/${path} b/${path}`,
          status === "added" ? "new file mode 100644" : "deleted file mode 100644",
          `--- ${status === "added" ? "/dev/null" : `a/${path}`}`,
          `+++ ${status === "deleted" ? "/dev/null" : `b/${path}`}`,
        ].join("\n"),
        added: 0,
        removed: 0,
      };
    }
    const last = ops.pop();
    if (last) {
      ops.push(
        { kind: "-", line: last.line, ai: last.ai, bi: -1 },
        { kind: "+", line: last.line, ai: -1, bi: last.bi },
      );
      added = 1;
      removed = 1;
    }
  }

  // Group changed ops into hunks with `context` unchanged lines around them.
  const changed = ops.map((o) => o.kind !== " ");
  const keep = new Array<boolean>(ops.length).fill(false);
  for (let k = 0; k < ops.length; k++) {
    if (!changed[k]) continue;
    for (let d = Math.max(0, k - context); d <= Math.min(ops.length - 1, k + context); d++)
      keep[d] = true;
  }

  // The /dev/null side comes from the file's STATUS, not from whether its content happens to be empty.
  // Truncating a file to zero bytes is a modification; keying off emptiness would render it as a
  // deletion of a file that still exists (and an added empty file as a no-op on /dev/null).
  const lines: string[] = [
    `diff --git a/${path} b/${path}`,
    `--- ${status === "added" ? "/dev/null" : `a/${path}`}`,
    `+++ ${status === "deleted" ? "/dev/null" : `b/${path}`}`,
  ];
  let k = 0;
  let aLine = 1;
  let bLine = 1;
  while (k < ops.length) {
    if (!keep[k]) {
      if (ops[k]!.kind !== "+") aLine++;
      if (ops[k]!.kind !== "-") bLine++;
      k++;
      continue;
    }
    const startA = aLine;
    const startB = bLine;
    const body: string[] = [];
    let countA = 0;
    let countB = 0;
    while (k < ops.length && keep[k]) {
      const op = ops[k]!;
      body.push(`${op.kind}${op.line}`);
      // `\ No newline at end of file` belongs directly after the last line of a side that lacks one —
      // once per emitted line, even when both sides end at it.
      if (
        (!aNl && op.kind !== "+" && op.ai === n - 1) ||
        (!bNl && op.kind !== "-" && op.bi === m - 1)
      )
        body.push(NO_NEWLINE);
      if (op.kind !== "+") {
        aLine++;
        countA++;
      }
      if (op.kind !== "-") {
        bLine++;
        countB++;
      }
      k++;
    }
    lines.push(`@@ -${startA},${countA} +${startB},${countB} @@`);
    lines.push(...body);
  }
  return { patch: lines.join("\n"), added, removed };
}

/**
 * Render one commit the way `git show --stat --patch` does — header, stat block, then per-file patches
 * — so the SAME viewer that renders a shell's `git show` output renders this one, unchanged.
 *
 * Against the first parent only, which is what `git show` does for a merge too.
 */
export async function showCommit(fs: GitFsLike, oid: string, gitdir = "/"): Promise<string> {
  const read = await git.readCommit({ fs, dir: "/", gitdir, oid }).catch(() => null);
  if (!read) throw new Error("not_found");
  const c = read.commit;
  const parent = c.parent?.[0] ?? null;

  const [before, after] = await Promise.all([
    flattenTree(fs, parent, gitdir),
    flattenTree(fs, oid, gitdir),
  ]);
  const beforeTree = before.paths;
  const afterTree = after.paths;
  const paths = [...new Set([...beforeTree.keys(), ...afterTree.keys()])].sort();
  const changes: ChangedFile[] = [];
  for (const p of paths) {
    const b = beforeTree.get(p) ?? null;
    const a = afterTree.get(p) ?? null;
    if (b && a && b.oid === a.oid && b.mode === a.mode) continue;
    const [bt, at2] = await Promise.all([
      b ? blobText(fs, b.oid, gitdir) : Promise.resolve({ text: "", size: 0 }),
      a ? blobText(fs, a.oid, gitdir) : Promise.resolve({ text: "", size: 0 }),
    ]);
    changes.push({
      path: p,
      status: !b ? "added" : !a ? "deleted" : "modified",
      before: bt.text,
      after: at2.text,
      binary: (b !== null && bt.text === null) || (a !== null && at2.text === null),
      ...(b && a && b.mode !== a.mode ? { modeChange: { from: b.mode, to: a.mode } } : {}),
    });
  }

  const when = c.committer?.timestamp ?? c.author?.timestamp ?? 0;
  const head = [
    `commit ${read.oid}`,
    ...(c.parent && c.parent.length > 1
      ? [`Merge: ${c.parent.map((p) => p.slice(0, 7)).join(" ")}`]
      : []),
    `Author: ${c.author?.name ?? ""} <${c.author?.email ?? ""}>`,
    `Date:   ${when ? new Date(when * 1000).toUTCString() : "unknown"}`,
    "",
    ...(c.message ?? "")
      .trimEnd()
      .split("\n")
      .map((l) => `    ${l}`),
    "",
  ];

  const stat: string[] = [];
  const patches: string[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  let budget = MAX_PATCH_BYTES;
  let dropped = false;
  for (const ch of changes) {
    if (ch.binary) {
      stat.push(` ${ch.path} | Bin`);
      patches.push(`diff --git a/${ch.path} b/${ch.path}`, `Binary files differ`);
      continue;
    }
    const { patch, added, removed } = unifiedDiff(
      ch.before ?? "",
      ch.after ?? "",
      ch.path,
      ch.status,
    );
    totalAdded += added;
    totalRemoved += removed;
    const mode = ch.modeChange ? ` (mode ${ch.modeChange.from} → ${ch.modeChange.to})` : "";
    stat.push(
      ` ${ch.path} | ${added + removed} ${"+".repeat(Math.min(added, 40))}${"-".repeat(Math.min(removed, 40))}${mode}`,
    );
    if (patch) {
      if (budget > 0) {
        patches.push(patch);
        budget -= patch.length;
      } else {
        dropped = true;
      }
    } else if (ch.modeChange) {
      // Nothing to diff, but something DID change — a mode-only change still deserves a stanza.
      patches.push(
        `diff --git a/${ch.path} b/${ch.path}`,
        `old mode ${ch.modeChange.from}`,
        `new mode ${ch.modeChange.to}`,
      );
    }
  }
  // Only claim truncation when a patch was actually withheld — a budget consumed exactly to zero has
  // dropped nothing, and saying otherwise sends the reader looking for changes that are all present.
  if (dropped) patches.push("", `… patch truncated at ${MAX_PATCH_BYTES / 1000}KB.`);
  // A walk that hit the path cap means this is not the whole commit. Say so — a diff silently missing
  // files reads exactly like a commit that didn't touch them.
  if (before.truncated || after.truncated) {
    patches.push(
      "",
      `… this commit touches more than ${MAX_DIFF_PATHS} paths; the comparison above is incomplete.`,
    );
  }
  if (changes.length) {
    stat.push(
      ` ${changes.length} file${changes.length === 1 ? "" : "s"} changed, ${totalAdded} insertion${totalAdded === 1 ? "" : "s"}(+), ${totalRemoved} deletion${totalRemoved === 1 ? "" : "s"}(-)`,
    );
  }

  return [...head, ...stat, "", ...patches].join("\n").trimEnd() || "(empty commit)";
}
