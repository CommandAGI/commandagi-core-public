/**
 * Ground-truth test for serverless git — commits written with no working tree, no index and no `git`
 * binary, then verified by the REAL `git` CLI reading the resulting object store off disk.
 *
 * The oracle is git itself, deliberately. The writer and the reader here share an object-plumbing
 * library, so a round-trip through both would pass just as happily if a tree were encoded wrong in a
 * self-consistent way. Materializing the bare repo and asking `git log` / `git ls-tree` / `git cat-file`
 * what is in it is an independent check: if `git` agrees, these are real git objects, not a private
 * dialect.
 *
 * Everything runs on the package's own in-memory stores, so the whole suite is offline and instant —
 * which is itself evidence the abstraction holds: not one line here mentions R2, D1 or a Worker.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitFiles } from "./commit";
import { history, tree, blob, show } from "./index";
import { open } from "./repo";
import { memoryObjectStore, memoryRefStore } from "./store";
import type { GitRepo } from "./types";

/** A repo backed by two Maps — the reference implementation of the package's storage seam. */
function memRepo(defaultBranch = "main") {
  const objects = memoryObjectStore();
  const refs = memoryRefStore();
  const repo: GitRepo = { objects, refs, defaultBranch };
  return { repo, objects, refs };
}

/**
 * Write the in-memory bare repo out as a real `.git` directory so the `git` CLI can read it. Refs live
 * outside the object store by design, so they are materialized here the way a real bare repo spells
 * them — which is also a check that nothing ever depended on them being in the object store.
 */
function materialize(
  objects: ReturnType<typeof memoryObjectStore>,
  refs: Map<string, string>,
  head: string,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-bare-"));
  for (const [key, bytes] of objects.backing) {
    const abs = path.join(dir, key);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from(bytes));
  }
  for (const [name, oid] of refs) {
    const abs = path.join(dir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${oid}\n`);
  }
  fs.writeFileSync(path.join(dir, "HEAD"), `ref: refs/heads/${head}\n`);
  fs.writeFileSync(
    path.join(dir, "config"),
    "[core]\n\trepositoryformatversion = 0\n\tbare = true\n",
  );
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["--git-dir", dir, ...args], { encoding: "utf8" }).trim();
}

const AUTHOR = { name: "Test Author", email: "test@commandagi.com" };

/** Build the fixture: two serverless commits, the second editing, adding (nested) and deleting. */
async function fixture() {
  const { repo, objects, refs } = memRepo();

  const first = await commitFiles(repo, {
    message: "initial commit",
    author: AUTHOR,
    edits: [
      { path: "README.md", content: "# hello\n" },
      { path: "src/index.ts", content: "export const x = 1;\n" },
      { path: "drop-me.txt", content: "temporary\n" },
    ],
    expectedOid: null,
  });
  assert.equal(first.ok, true, "first commit should land on an empty repo");

  const second = await commitFiles(repo, {
    message: "edit, add nested, delete",
    author: AUTHOR,
    edits: [
      { path: "README.md", content: "# hello world\n" },
      { path: "src/deep/nested/file.txt", content: "deep\n" },
      { path: "drop-me.txt", content: null },
    ],
    expectedOid: first.ok ? first.oid : null,
  });
  assert.equal(second.ok, true, "second commit should land on the tip it declared");

  return { repo, objects, refs, first, second };
}

test("serverless commits are real git objects (oracle: the git CLI)", async () => {
  const { repo, objects, refs, first, second } = await fixture();
  assert.ok(first.ok && second.ok);
  const dir = materialize(objects, refs.backing, "main");

  // The branch is where we said we put it, and the DAG is what we said we wrote.
  assert.equal(git(dir, "rev-parse", "refs/heads/main"), second.oid);
  assert.deepEqual(
    git(dir, "log", "--format=%H%x1f%s", "main")
      .split("\n")
      .map((l) => l.split("\x1f")),
    [
      [second.oid, "edit, add nested, delete"],
      [first.oid, "initial commit"],
    ],
  );
  // Parentage: the second commit's sole parent is the first, per git's own rev-list.
  assert.equal(
    git(dir, "rev-list", "--parents", "-n", "1", second.oid),
    `${second.oid} ${first.oid}`,
  );
  assert.equal(
    git(dir, "log", "--format=%an <%ae>", "-n", "1", "main"),
    `${AUTHOR.name} <${AUTHOR.email}>`,
  );

  // Tree contents, per git: the edit applied, the nested path exists at full depth, the delete is gone.
  const tracked = git(dir, "ls-tree", "-r", "--name-only", "main").split("\n").sort();
  assert.deepEqual(tracked, ["README.md", "src/deep/nested/file.txt", "src/index.ts"]);
  assert.equal(git(dir, "cat-file", "-p", "main:README.md"), "# hello world");
  assert.equal(git(dir, "cat-file", "-p", "main:src/deep/nested/file.txt"), "deep");
  // The untouched file kept the SAME blob oid across the second commit — the overlay rewrote only what
  // changed rather than transcribing the tree (the property the whole write path is built around).
  assert.equal(
    git(dir, "rev-parse", `${first.oid}:src/index.ts`),
    git(dir, "rev-parse", `${second.oid}:src/index.ts`),
  );

  // git's own integrity check over everything we wrote.
  assert.doesNotThrow(() => git(dir, "fsck", "--strict", "--no-dangling"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("our readers agree with git on the same repo", async () => {
  const { repo, objects, refs, second } = await fixture();
  assert.ok(second.ok);
  const dir = materialize(objects, refs.backing, "main");

  const hist = await history(repo);
  assert.deepEqual(
    hist.commits.map((c: { sha: string }) => c.sha),
    git(dir, "log", "--format=%H", "main").split("\n"),
  );
  assert.equal(hist.head.branch, git(dir, "symbolic-ref", "--short", "HEAD"));
  assert.deepEqual(
    hist.branches.map((b: { name: string; sha: string }) => `${b.name} ${b.sha}`),
    [`main ${git(dir, "rev-parse", "main")}`],
  );

  // Tree listing at the root and one level down, against `git ls-tree`.
  const root = await tree(repo, "HEAD", "");
  assert.deepEqual(
    root.entries.map((e) => e.name).sort(),
    git(dir, "ls-tree", "--name-only", "main").split("\n").sort(),
  );
  const src = await tree(repo, "HEAD", "src");
  assert.deepEqual(
    src.entries.map((e) => e.path).sort(),
    git(dir, "ls-tree", "--name-only", "main:src")
      .split("\n")
      .map((n) => `src/${n}`)
      .sort(),
  );

  // Blob bytes, against `git cat-file`.
  const readme = await blob(repo, "HEAD", "README.md");
  assert.equal(readme.encoding, "utf8");
  assert.equal(readme.content.trimEnd(), git(dir, "cat-file", "-p", "main:README.md"));
  assert.equal(readme.oid, git(dir, "rev-parse", "main:README.md"));

  fs.rmSync(dir, { recursive: true, force: true });
});

test("binary content survives the round trip as base64", async () => {
  const { repo, objects, refs } = memRepo();
  // A byte sequence that is not valid UTF-8, so the reader MUST choose base64.
  const bytes = new Uint8Array([0x00, 0xff, 0xfe, 0x42, 0x80]);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = Buffer.from(bytes).toString("base64");

  const res = await commitFiles(repo, {
    message: "binary",
    author: AUTHOR,
    edits: [{ path: "blob.bin", content: b64, encoding: "base64" }],
    expectedOid: null,
  });
  assert.equal(res.ok, true);

  const readBin = await blob(repo, "HEAD", "blob.bin");
  assert.equal(readBin.encoding, "base64");
  assert.equal(readBin.content, b64);

  // git agrees on the byte count, independently of our decoding.
  const dir = materialize(objects, refs.backing, "main");
  assert.equal(git(dir, "cat-file", "-s", "main:blob.bin"), String(bytes.byteLength));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a stale expectedOid loses the race instead of clobbering it", async () => {
  const { repo, objects, refs, second } = await fixture();
  assert.ok(second.ok);
  const tipBefore = refs.backing.get("refs/heads/main");

  const stale = await commitFiles(repo, {
    message: "based on an old tip",
    author: AUTHOR,
    edits: [{ path: "README.md", content: "# clobbered\n" }],
    expectedOid: "0".repeat(40),
  });
  assert.deepEqual(stale, { ok: false, error: "stale_ref" });
  assert.equal(refs.backing.get("refs/heads/main"), tipBefore, "the branch must not have moved");
});

test("an edit that changes nothing is a no-op, not an empty commit", async () => {
  const { repo, objects, refs, second } = await fixture();
  assert.ok(second.ok);
  const res = await commitFiles(repo, {
    message: "same bytes",
    author: AUTHOR,
    edits: [{ path: "README.md", content: "# hello world\n" }],
    expectedOid: second.oid,
  });
  assert.deepEqual(res, { ok: false, error: "no_changes" });
  assert.equal(refs.backing.get("refs/heads/main"), second.oid);
});

test("path traversal is refused before anything is written", async () => {
  const { repo, objects, refs } = memRepo();
  for (const bad of ["../escape.txt", "a/../../b.txt", ".git/config", "a//b.txt", "..", ""]) {
    const res = await commitFiles(repo, {
      message: "nope",
      author: AUTHOR,
      edits: [{ path: bad, content: "x" }],
      expectedOid: null,
    });
    assert.deepEqual(res, { ok: false, error: "bad_path" }, `"${bad}" must be refused`);
  }
  assert.equal(refs.backing.size, 0, "no ref may move when an edit is refused");

  // A leading slash is root-relative, not an escape: it must land at the repo root, and git must see
  // the file at exactly that path (no empty leading path component in the tree).
  const rooted = await commitFiles(repo, {
    message: "root-relative",
    author: AUTHOR,
    edits: [{ path: "/abs.txt", content: "ok\n" }],
    expectedOid: null,
  });
  assert.equal(rooted.ok, true);
  const dir = materialize(objects, refs.backing, "main");
  assert.deepEqual(git(dir, "ls-tree", "-r", "--name-only", "main").split("\n"), ["abs.txt"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the serverless patch agrees with git's own patch", async () => {
  const { repo, objects, refs, second } = await fixture();
  assert.ok(second.ok);
  const dir = materialize(objects, refs.backing, "main");

  const ours = await show(repo, second.oid);

  // Header facts, per git.
  assert.match(ours, new RegExp(`^commit ${second.oid}`));
  assert.ok(ours.includes(`Author: ${AUTHOR.name} <${AUTHOR.email}>`));
  assert.ok(ours.includes("edit, add nested, delete"));

  // The set of changed paths must match `git show --name-only` exactly — the property that would break
  // first if the tree walk missed a nested directory or a deletion.
  const gitPaths = git(dir, "show", "--name-only", "--format=", second.oid)
    .split("\n")
    .filter(Boolean)
    .sort();
  const ourPaths = [...ours.matchAll(/^diff --git a\/(.+?) b\//gm)].map((m) => m[1]!).sort();
  assert.deepEqual(ourPaths, gitPaths);
  assert.deepEqual(ourPaths, ["README.md", "drop-me.txt", "src/deep/nested/file.txt"]);

  // Insertion/deletion counts must match git's shortstat, independently computed.
  const shortstat = git(dir, "show", "--shortstat", "--format=", second.oid);
  const gitAdded = Number(shortstat.match(/(\d+) insertion/)?.[1] ?? 0);
  const gitRemoved = Number(shortstat.match(/(\d+) deletion/)?.[1] ?? 0);
  const ourAdded = Number(ours.match(/(\d+) insertion/)?.[1] ?? 0);
  const ourRemoved = Number(ours.match(/(\d+) deletion/)?.[1] ?? 0);
  assert.equal(ourAdded, gitAdded);
  assert.equal(ourRemoved, gitRemoved);

  // And the actual +/- content lines match git's, per file (hunk headers/context framing may differ in
  // whitespace, but WHAT changed may not).
  const changedLines = (text: string) =>
    text
      .split("\n")
      .filter(
        (l) =>
          (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---"),
      )
      .sort();
  assert.deepEqual(
    changedLines(ours),
    changedLines(git(dir, "show", "--format=", "-U3", second.oid)),
  );

  fs.rmSync(dir, { recursive: true, force: true });
});

test("a modification's patch is a real unified hunk", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "base",
    author: AUTHOR,
    edits: [
      {
        path: "f.txt",
        content: Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
      },
    ],
    expectedOid: null,
  });
  assert.ok(first.ok);
  // Change one line in the middle: the hunk must be local, not a whole-file rewrite.
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  lines[9] = "line 10 CHANGED";
  const second = await commitFiles(repo, {
    message: "tweak",
    author: AUTHOR,
    edits: [{ path: "f.txt", content: lines.join("\n") + "\n" }],
    expectedOid: first.oid,
  });
  assert.ok(second.ok);

  const ours = await show(repo, second.oid);
  assert.ok(ours.includes("-line 10"), "the old line is removed");
  assert.ok(ours.includes("+line 10 CHANGED"), "the new line is added");
  assert.ok(!ours.includes("-line 1\n"), "untouched lines must NOT appear as removals");
  assert.equal((ours.match(/^\+(?!\+\+)/gm) ?? []).length, 1, "exactly one insertion");
  assert.equal((ours.match(/^-(?!--)/gm) ?? []).length, 1, "exactly one deletion");

  const dir = materialize(objects, refs.backing, "main");
  assert.deepEqual(
    [...ours.matchAll(/^@@ .+ @@/gm)].map(() => true),
    [...git(dir, "show", "--format=", "-U3", second.oid).matchAll(/^@@ .+ @@/gm)].map(() => true),
    "same number of hunks as git",
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── Regressions: each of these is a bug that shipped in the first cut of this file ───────────────

test("deleting the last file commits the empty tree instead of reporting no_changes", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "one file",
    author: AUTHOR,
    edits: [{ path: "only.txt", content: "bye\n" }],
    expectedOid: null,
  });
  assert.ok(first.ok);

  const wipe = await commitFiles(repo, {
    message: "delete it",
    author: AUTHOR,
    edits: [{ path: "only.txt", content: null }],
    expectedOid: first.oid,
  });
  assert.equal(wipe.ok, true, "deleting the last file must be a real commit, not no_changes");

  const dir = materialize(objects, refs.backing, "main");
  // git's canonical empty tree — proof we wrote the real thing, not a special case of our own.
  assert.equal(
    git(dir, "rev-parse", `${wipe.ok ? wipe.oid : ""}^{tree}`),
    "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  );
  assert.equal(git(dir, "ls-tree", "-r", "--name-only", "main"), "");
  assert.doesNotThrow(() => git(dir, "fsck", "--strict", "--no-dangling"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a path that was a file becomes a directory (and vice versa)", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "foo is a file",
    author: AUTHOR,
    edits: [{ path: "foo", content: "i am a file\n" }],
    expectedOid: null,
  });
  assert.ok(first.ok);

  // The old blob `foo` must be REPLACED by a tree — not silently re-emitted while the edit is dropped.
  const second = await commitFiles(repo, {
    message: "foo is a directory",
    author: AUTHOR,
    edits: [{ path: "foo/bar.txt", content: "i am nested\n" }],
    expectedOid: first.oid,
  });
  assert.equal(second.ok, true, "the blob→tree replacement must commit, not report no_changes");

  const dir = materialize(objects, refs.backing, "main");
  assert.deepEqual(git(dir, "ls-tree", "-r", "--name-only", "main").split("\n"), ["foo/bar.txt"]);
  assert.equal(git(dir, "cat-file", "-p", "main:foo/bar.txt"), "i am nested");
  assert.doesNotThrow(() => git(dir, "fsck", "--strict", "--no-dangling"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a failed base-tree read aborts the commit instead of wiping the repo", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "two files",
    author: AUTHOR,
    edits: [
      { path: "a.txt", content: "a\n" },
      { path: "b.txt", content: "b\n" },
    ],
    expectedOid: null,
  });
  assert.ok(first.ok);
  const tipBefore = refs.backing.get("refs/heads/main");

  // A bucket whose reads fail, standing in for a transient R2 failure. The old code treated an
  // unreadable base tree as "the base tree was empty" and happily committed a repo-wide deletion.
  const broken = { ...objects, get: async () => null };
  const res = await commitFiles(
    { ...repo, objects: broken },
    {
      message: "edit one file",
      author: AUTHOR,
      edits: [{ path: "a.txt", content: "a edited\n" }],
      expectedOid: first.oid,
    },
  ).then(
    (r) => r,
    () => ({ ok: false, error: "threw" }) as const,
  );

  assert.equal(res.ok, false, "an unreadable base tree must not produce a commit");
  assert.equal(refs.backing.get("refs/heads/main"), tipBefore, "the branch must not move");
  const dir = materialize(objects, refs.backing, "main");
  assert.deepEqual(
    git(dir, "ls-tree", "-r", "--name-only", "main").split("\n").sort(),
    ["a.txt", "b.txt"],
    "both files survive",
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test("removing the trailing newline is a visible change, marked the way git marks it", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "with newline",
    author: AUTHOR,
    edits: [{ path: "f.txt", content: "hello\n" }],
    expectedOid: null,
  });
  assert.ok(first.ok);
  const second = await commitFiles(repo, {
    message: "without newline",
    author: AUTHOR,
    edits: [{ path: "f.txt", content: "hello" }],
    expectedOid: first.oid,
  });
  assert.equal(second.ok, true, "the trailing newline alone is a real change");

  const ours = await show(repo, second.ok ? second.oid : "");
  assert.ok(ours.includes("\\ No newline at end of file"), "the marker git uses must be present");
  assert.ok(!/0 insertions/.test(ours), "it must not render as an empty change");

  // git agrees this is one insertion and one deletion.
  const dir = materialize(objects, refs.backing, "main");
  const shortstat = git(dir, "show", "--shortstat", "--format=", second.ok ? second.oid : "");
  assert.match(shortstat, /1 insertion/);
  assert.match(shortstat, /1 deletion/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an added empty file is not rendered as a deletion", async () => {
  const { repo, objects, refs } = memRepo();
  const res = await commitFiles(repo, {
    message: "add an empty file",
    author: AUTHOR,
    edits: [{ path: "empty.txt", content: "" }],
    expectedOid: null,
  });
  assert.equal(res.ok, true);
  const ours = await show(repo, res.ok ? res.oid : "");
  // Keying /dev/null off content emptiness (rather than status) put it on BOTH sides here, which reads
  // as a file that was deleted — of a file that was just created.
  assert.ok(ours.includes("--- /dev/null"), "the source side is /dev/null for an addition");
  assert.ok(
    !ours.includes("+++ /dev/null"),
    "the target side must NOT be /dev/null for an addition",
  );

  const dir = materialize(objects, refs.backing, "main");
  assert.equal(git(dir, "ls-tree", "-r", "--name-only", "main"), "empty.txt");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a file with more lines than the diff budget is declined, not fatal", async () => {
  const { repo, objects, refs } = memRepo();
  // The dangerous shape is SHORT lines: 100k of them is only ~200KB, so it sails past the 512KB byte
  // cap and lands in the LCS table — where (n+1)·(m+1) ≈ 1e10 cells is past Uint32Array's max length.
  // The old code threw a RangeError there and took the whole `show` down with it. Bytes never bounded
  // lines; this is the case that proves it.
  const big = (marker: string) => Array.from({ length: 100_000 }, () => marker).join("\n") + "\n";
  const first = await commitFiles(repo, {
    message: "big",
    author: AUTHOR,
    edits: [{ path: "big.txt", content: big("a") }],
    expectedOid: null,
  });
  assert.ok(first.ok);
  const second = await commitFiles(repo, {
    message: "big edit",
    author: AUTHOR,
    edits: [{ path: "big.txt", content: big("b") }],
    expectedOid: first.oid,
  });
  assert.ok(second.ok);

  const ours = await show(repo, second.oid);
  assert.ok(ours.startsWith(`commit ${second.oid}`), "the commit still renders");
  assert.ok(/too large to diff/.test(ours), "and says why the patch is missing");
});

test("a repo too large to list fully still reads correctly (degraded prime)", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "a repo with real content",
    author: AUTHOR,
    edits: [
      { path: "README.md", content: "# big\n" },
      { path: "src/a.ts", content: "export const a = 1;\n" },
      { path: "src/deep/b.ts", content: "export const b = 2;\n" },
    ],
    expectedOid: null,
  });
  assert.ok(first.ok);

  // Force the truncated case: cap the listing FAR below the object count, so the key map is a prefix
  // of the repo rather than the whole of it. Treating that map as authoritative is the bug — every
  // object it happened not to list would answer ENOENT and the repo would look corrupt, not slow.
  const { ObjectStoreFs } = await import("./store");
  const original = ObjectStoreFs.PRIME_LIMIT;
  ObjectStoreFs.PRIME_LIMIT = 1;
  try {
    const hist = await history(repo);
    assert.equal(hist.commits.length, 1, "history must still read with a truncated key map");
    assert.equal(hist.commits[0]!.subject, "a repo with real content");

    const listing = await tree(repo, "HEAD", "");
    assert.deepEqual(listing.entries.map((e: { name: string }) => e.name).sort(), [
      "README.md",
      "src",
    ]);

    const readme = await blob(repo, "HEAD", "README.md");
    assert.equal(readme.content, "# big\n", "a blob must still be readable");

    const nested = await blob(repo, "HEAD", "src/deep/b.ts");
    assert.equal(nested.content, "export const b = 2;\n");

    // And a commit still lands while degraded.
    const second = await commitFiles(repo, {
      message: "written while degraded",
      author: AUTHOR,
      edits: [{ path: "README.md", content: "# bigger\n" }],
      expectedOid: first.oid,
    });
    assert.equal(second.ok, true, "commits must still work with a truncated key map");
  } finally {
    ObjectStoreFs.PRIME_LIMIT = original;
  }

  // git agrees the repo is intact after all of that.
  const dir = materialize(objects, refs.backing, "main");
  assert.doesNotThrow(() => git(dir, "fsck", "--strict", "--no-dangling"));
  assert.equal(git(dir, "cat-file", "-p", "main:README.md"), "# bigger");
  fs.rmSync(dir, { recursive: true, force: true });
});
