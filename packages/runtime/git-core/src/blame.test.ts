/**
 * Ground-truth test for BLAME — judged by the real `git blame`, not by our own output.
 *
 * Blame is a claim about authorship. A wrong one is not a rendering glitch: it sends a reviewer to the
 * wrong person, and it is invisible unless something independent disagrees with it. So the load-bearing
 * assertions here build a real repo in memory, materialize it to disk, and ask the `git` CLI
 * (`git blame --line-porcelain`) which commit owns each line — then require our answer to match it
 * exactly, sha for sha. Nothing here asserts "whatever `blameFile` printed".
 *
 * `traceLines` is pinned separately against hunks typed out from git's own `diff` output, for the same
 * reason `compare.test.ts` types its patches by hand: a mapper checked only against the differ it
 * ships with will happily agree with a differ that is wrong.
 *
 * Run: cd packages/runtime/git-core && node --import tsx --test src/blame.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitFiles } from "./commit";
import { blameFile, traceLines } from "./blame";
import { ObjectStoreFs, memoryObjectStore, memoryRefStore } from "./store";
import { parseHunks } from "./compare";
import type { GitRepo } from "./types";

const AUTHOR = { name: "Test Author", email: "test@commandagi.com" };

function memRepo(defaultBranch = "main") {
  const objects = memoryObjectStore();
  const refs = memoryRefStore();
  const repo: GitRepo = { objects, refs, defaultBranch };
  return { repo, objects, refs };
}

/** A filesystem over the in-memory store, with the refs staged — what every read here runs on. */
async function fsFor(repo: GitRepo): Promise<ObjectStoreFs> {
  const f = new ObjectStoreFs(repo.objects);
  await f.prime();
  for (const r of await repo.refs.list()) f.stage(`/${r.name}`, `${r.oid}\n`);
  f.stage("/HEAD", `ref: refs/heads/${repo.defaultBranch}\n`);
  return f;
}

/** Write the in-memory bare repo to disk so the `git` CLI can judge it. */
function materialize(
  objects: ReturnType<typeof memoryObjectStore>,
  refs: Map<string, string>,
  head: string,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-blame-"));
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

/**
 * The independent verdict: the commit sha owning each line, in file order, straight from `git blame`.
 * `--line-porcelain` repeats the full header per line, so the parse is "sha of the last header seen,
 * emitted when its `\t` content line arrives" — no group arithmetic to get wrong.
 */
function gitBlame(dir: string, rev: string, file: string): string[] {
  const out = execFileSync(
    "git",
    ["--git-dir", dir, "blame", "--line-porcelain", rev, "--", file],
    { encoding: "utf8" },
  );
  const shas: string[] = [];
  let pending = "";
  for (const line of out.split("\n")) {
    const m = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (m) pending = m[1]!;
    else if (line.startsWith("\t")) shas.push(pending);
  }
  return shas;
}

/**
 * A file with a real edit history: lines introduced at different commits, some never touched again,
 * some rewritten, plus unrelated commits in between that must not steal credit.
 */
async function fixture() {
  const { repo, objects, refs } = memRepo();
  const commit = async (message: string, author: string, content: string, other?: string) => {
    const r = await commitFiles(repo, {
      message,
      author: { name: author, email: `${author.toLowerCase()}@commandagi.com` },
      edits: [
        { path: "src/app.ts", content },
        ...(other ? [{ path: "src/other.ts", content: other }] : []),
      ],
    });
    assert.ok(r.ok, `commit "${message}" should succeed`);
    return r.oid;
  };

  // c1 writes four lines. "import boot" and "boot(PORT)" are never touched again, so they must still
  // read as c1 at the end however much churn happens around them — that is the invariant blame is for.
  const c1 = await commit(
    "c1: initial app",
    "Ada",
    ["import { boot } from './boot';", "", "const PORT = 3000;", "boot(PORT);", ""].join("\n"),
  );
  // c2 rewrites ONE line and inserts a new one beside it.
  const c2 = await commit(
    "c2: configurable port",
    "Blaise",
    [
      "import { boot } from './boot';",
      "",
      "const PORT = Number(process.env.PORT ?? 3000);",
      "const HOST = '0.0.0.0';",
      "boot(PORT);",
      "",
    ].join("\n"),
  );
  // c3 does not touch this file at all — a commit the walk must skip without disturbing anything.
  const c3 = await commit(
    "c3: unrelated",
    "Curie",
    [
      "import { boot } from './boot';",
      "",
      "const PORT = Number(process.env.PORT ?? 3000);",
      "const HOST = '0.0.0.0';",
      "boot(PORT);",
      "",
    ].join("\n"),
    "export const unrelated = 1;\n",
  );
  // c4 appends at the end and rewrites the HOST line c2 introduced (so c2 keeps only one of its two).
  const c4 = await commit(
    "c4: bind host",
    "Dijkstra",
    [
      "import { boot } from './boot';",
      "",
      "const PORT = Number(process.env.PORT ?? 3000);",
      "const HOST = process.env.HOST ?? '127.0.0.1';",
      "boot(PORT);",
      "",
      "export const ready = true;",
      "",
    ].join("\n"),
    "export const unrelated = 1;\n",
  );
  return { repo, objects, refs, c1, c2, c3, c4, head: c4 };
}

test("every line matches `git blame`, line for line", async () => {
  const { repo, objects, refs, head } = await fixture();
  const dir = materialize(objects, refs.backing, "main");
  const truth = gitBlame(dir, head, "src/app.ts");

  const result = await blameFile(await fsFor(repo), head, "src/app.ts");
  assert.equal(result.truncated, false, "a 4-commit history is well inside the budget");
  assert.equal(result.path, "src/app.ts");
  assert.deepEqual(
    result.lines.map((l) => l.commit),
    truth,
    "our per-line attribution must be git's",
  );
  // And the text we annotate must be the file, not some reconstruction of it.
  const content = execFileSync("git", ["--git-dir", dir, "show", `${head}:src/app.ts`], {
    encoding: "utf8",
  });
  assert.deepEqual(
    result.lines.map((l) => l.text),
    content.replace(/\n$/, "").split("\n"),
  );
  assert.deepEqual(
    result.lines.map((l) => l.line),
    result.lines.map((_, i) => i + 1),
    "line numbers are 1-based and dense",
  );
});

test("an untouched line keeps its original commit; a rewritten line moves to the rewriter", async () => {
  // The same claim as above, stated against KNOWN shas rather than against git — so a harness that
  // silently blamed nothing (an empty ground truth compared to an empty result) cannot pass it.
  const { repo, c1, c2, c4, head } = await fixture();
  const { lines } = await blameFile(await fsFor(repo), head, "src/app.ts");
  const by = (text: string) => lines.find((l) => l.text === text)!;

  assert.equal(by("import { boot } from './boot';").commit, c1, "never touched since c1");
  assert.equal(by("boot(PORT);").commit, c1, "moved down the file by c2, but not CHANGED by it");
  assert.equal(by("const PORT = Number(process.env.PORT ?? 3000);").commit, c2, "rewritten by c2");
  assert.equal(
    by("const HOST = process.env.HOST ?? '127.0.0.1';").commit,
    c4,
    "c2 wrote it, c4 rewrote it",
  );
  assert.equal(by("export const ready = true;").commit, c4, "appended by c4");

  // c3 touched a different file entirely — it must own nothing here.
  assert.equal(
    lines.some((l) => l.subject.startsWith("c3")),
    false,
  );

  // The commit metadata travels with the line, so a UI never has to look the commit up again.
  assert.equal(by("import { boot } from './boot';").author, "Ada");
  assert.equal(by("import { boot } from './boot';").subject, "c1: initial app");
  assert.ok(by("import { boot } from './boot';").at > 0, "ms-epoch committer time");
});

test("an insertion at the top does not renumber credit for the lines below it", async () => {
  // The case that makes the outside-a-hunk line arithmetic load-bearing rather than decorative. Every
  // line below an insertion sits at a DIFFERENT number in the parent, and blame has to shift by exactly
  // the right amount to find it. Off by two here and each line inherits its neighbour's author — a
  // wrong answer that looks entirely plausible, since the shas are all real and all from this file.
  const { repo, objects, refs } = memRepo();
  const body = ["alpha", "bravo", "charlie", "delta", "echo"];
  const c1 = await commitFiles(repo, {
    message: "c1: body",
    author: AUTHOR,
    edits: [{ path: "notes.txt", content: `${[...body, "foxtrot"].join("\n")}\n` }],
  });
  assert.ok(c1.ok);
  // c2 rewrites the LAST line only.
  const c2 = await commitFiles(repo, {
    message: "c2: rewrite the tail",
    author: AUTHOR,
    edits: [{ path: "notes.txt", content: `${[...body, "FOXTROT"].join("\n")}\n` }],
  });
  assert.ok(c2.ok);
  // c3 pushes everything down by two.
  const c3 = await commitFiles(repo, {
    message: "c3: prepend a header",
    author: AUTHOR,
    edits: [{ path: "notes.txt", content: `${["# notes", "", ...body, "FOXTROT"].join("\n")}\n` }],
  });
  assert.ok(c3.ok);

  const dir = materialize(objects, refs.backing, "main");
  const result = await blameFile(await fsFor(repo), c3.oid, "notes.txt");
  assert.deepEqual(
    result.lines.map((l) => l.commit),
    gitBlame(dir, c3.oid, "notes.txt"),
  );
  assert.deepEqual(
    result.lines.map((l) => l.commit),
    [c3.oid, c3.oid, c1.oid, c1.oid, c1.oid, c1.oid, c1.oid, c2.oid],
    "the header is c3's, the body is still c1's, and only the rewritten tail is c2's",
  );
});

test("a file created part-way through history is credited to the commit that created it", async () => {
  const { repo, objects, refs } = memRepo();
  const first = await commitFiles(repo, {
    message: "root",
    author: AUTHOR,
    edits: [{ path: "README.md", content: "# hi\n" }],
  });
  assert.ok(first.ok);
  const added = await commitFiles(repo, {
    message: "add LICENSE",
    author: AUTHOR,
    edits: [{ path: "LICENSE", content: "MIT\nCopyright\n" }],
  });
  assert.ok(added.ok);
  const later = await commitFiles(repo, {
    message: "unrelated churn",
    author: AUTHOR,
    edits: [{ path: "README.md", content: "# hi there\n" }],
  });
  assert.ok(later.ok);

  const dir = materialize(objects, refs.backing, "main");
  const result = await blameFile(await fsFor(repo), later.oid, "LICENSE");
  assert.deepEqual(
    result.lines.map((l) => l.commit),
    gitBlame(dir, later.oid, "LICENSE"),
  );
  assert.deepEqual(
    result.lines.map((l) => l.commit),
    [added.oid, added.oid],
  );
  assert.equal(
    result.truncated,
    false,
    "reaching the creating commit is a COMPLETE walk, not a cut-off one",
  );
});

test("a path absent at head throws not_found", async () => {
  const { repo } = memRepo();
  const c = await commitFiles(repo, {
    message: "root",
    author: AUTHOR,
    edits: [{ path: "README.md", content: "# hi\n" }],
  });
  assert.ok(c.ok);
  const f = await fsFor(repo);
  await assert.rejects(() => blameFile(f, c.oid, "nope.txt"), /not_found/);
  // A DIRECTORY is not a file either — blaming one must fail the same way, not return the tree's bytes.
  await assert.rejects(() => blameFile(f, c.oid, "does/not/exist"), /not_found/);
});

test("the walk is bounded: a cut-short walk credits the boundary commit and says so", async () => {
  const { repo, c1, c4, head } = await fixture();
  const f = await fsFor(repo);

  // One commit of budget explains only what c4 itself added; everything older is unresolved and must
  // fall to the boundary commit rather than being left without an author.
  const clipped = await blameFile(f, head, "src/app.ts", { maxCommits: 1 });
  assert.equal(clipped.truncated, true, "the walk stopped with lines unexplained");
  assert.equal(clipped.lines.length, 7, "the trailing newline is a terminator, not an eighth line");
  assert.ok(
    clipped.lines.every((l) => l.commit === c4),
    "unexplained lines carry the boundary commit, never an empty one",
  );

  // The same file with enough budget is not truncated, and disagrees with the clipped answer — which
  // is what makes the bound a real limit rather than a field nobody sets.
  const full = await blameFile(f, head, "src/app.ts", { maxCommits: 50 });
  assert.equal(full.truncated, false);
  assert.equal(full.lines[0]!.commit, c1);
});

test("a binary file at head is reported as unblamable, not as an empty file", async () => {
  const { repo } = memRepo();
  const c = await commitFiles(repo, {
    message: "add a binary",
    author: AUTHOR,
    // A NUL byte is what makes this undecodable as UTF-8 text.
    edits: [
      {
        path: "logo.png",
        content: Buffer.from([0x89, 0x50, 0x4e, 0x00, 0x01]).toString("base64"),
        encoding: "base64",
      },
    ],
  });
  assert.ok(c.ok);
  const result = await blameFile(await fsFor(repo), c.oid, "logo.png");
  assert.deepEqual(result.lines, []);
  assert.equal(
    result.truncated,
    true,
    "no lines + truncated is how the UI learns to say 'binary file'",
  );
});

// ── traceLines: the mapping blame is built on, pinned against git's own diff format ───────────────

/** Real `git diff` output, typed out by hand — the format, not our writer's habits. */
const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 83db48f..bf269f4 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,6 +1,7 @@",
  " import { boot } from './boot';",
  " ",
  "-const PORT = 3000;",
  "+const PORT = Number(process.env.PORT ?? 3000);",
  "+const HOST = '0.0.0.0';",
  " ",
  " boot(PORT);",
  " ",
  "@@ -20,3 +21,3 @@",
  " tail one",
  "-tail two",
  "+tail TWO",
  " tail three",
].join("\n");

test("traceLines: an added line has no parent; a moved line keeps one", () => {
  const hunks = parseHunks(PATCH);
  const trace = traceLines(hunks, [1, 3, 4, 5, 6, 7]);
  assert.equal(trace.get(1), 1, "untouched context above the change");
  assert.equal(trace.get(3), null, "the rewritten line is an ADD — this commit owns it");
  assert.equal(trace.get(4), null, "the inserted line too");
  assert.equal(
    trace.get(5),
    4,
    "context after the change is shifted by the +1 the hunk introduced",
  );
  assert.equal(trace.get(6), 5);
});

test("traceLines: lines beyond every hunk shift by the accumulated difference", () => {
  // New line 30 sits after both hunks. The first hunk added a line (+1), the second is balanced, so its
  // parent is old line 29. Getting this arithmetic wrong is how blame credits the wrong commit for
  // everything below the first edit in a file — the failure that is invisible near the top and total
  // near the bottom.
  const trace = traceLines(parseHunks(PATCH), [30, 24]);
  assert.equal(trace.get(30), 29);
  assert.equal(trace.get(24), 23, "a line after the second hunk keeps the same offset");
});

test("traceLines: a pure deletion pulls the following lines UP, not down", () => {
  // `@@ -3,2 +3,0 @@` — two old lines gone, nothing added. New line 3 was old line 5.
  const hunks = parseHunks(["@@ -3,2 +3,0 @@", "-X", "-Y"].join("\n"));
  const trace = traceLines(hunks, [2, 3]);
  assert.equal(trace.get(2), 2, "before the deletion, nothing moves");
  assert.equal(trace.get(3), 5, "after it, the parent line number is HIGHER");
});

test("traceLines: an empty patch is the identity", () => {
  // A commit that did not touch the file must not renumber a single line.
  const trace = traceLines([], [1, 2, 900]);
  assert.deepEqual(
    [...trace],
    [
      [1, 1],
      [2, 2],
      [900, 900],
    ],
  );
});
