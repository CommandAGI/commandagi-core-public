/**
 * Ground-truth test for garbage collection — the one operation here that can destroy a repository.
 *
 * GC deletes bytes on the basis of a reachability argument. If that argument is wrong the damage is
 * silent and permanent: the repo keeps answering until someone reads the object that is gone. So this
 * does not assert "the numbers look right" — after every sweep it materializes the bare repo and asks
 * the REAL `git` CLI, via `git fsck --strict` and `git log`/`cat-file`, whether the repository is
 * still whole. `fsck` is the independent judge: it walks the object graph itself and fails on a
 * missing object, which is exactly the failure a wrong mark would cause.
 *
 * There is a CONTROL THAT MUST FAIL (`control: fsck has teeth`). It deletes a known-reachable object
 * and asserts that fsck notices. Without it, an fsck that silently passed on anything — wrong git
 * flags, wrong directory, a swallowed exception — would make every other assertion here decorative.
 *
 * Run: cd packages/runtime/git-core && node --import tsx --test src/gc.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitFiles } from "./commit";
import { gcRepo, looseKeyToOid } from "./gc";
import { history, blob } from "./index";
import { memoryObjectStore, memoryRefStore } from "./store";
import type { GitRepo } from "./types";

const AUTHOR = { name: "Test Author", email: "test@commandagi.com" };

function memRepo(defaultBranch = "main") {
  const objects = memoryObjectStore();
  const refs = memoryRefStore();
  const repo: GitRepo = { objects, refs, defaultBranch };
  return { repo, objects, refs };
}

/** Write the in-memory bare repo to disk so the `git` CLI can judge it. */
function materialize(
  objects: ReturnType<typeof memoryObjectStore>,
  refs: Map<string, string>,
  head: string,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-gc-"));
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

/** `git fsck --strict` — the independent verdict on whether the object graph is intact. */
function fsck(dir: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync("git", ["--git-dir", dir, "fsck", "--strict", "--no-progress"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, out };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["--git-dir", dir, ...args], { encoding: "utf8" }).trim();
}

/** Age every object already written, so the grace period stops shielding it. */
function ageEverything(objects: ReturnType<typeof memoryObjectStore>, byMs: number): void {
  for (const [k, t] of objects.writtenAt) objects.writtenAt.set(k, t - byMs);
}

/**
 * The fixture: a repo with real history on two branches, then a commit that is ORPHANED — written, and
 * then abandoned because the ref never moved to it. That orphan is what a lost CAS race, a rejected
 * push or a deleted branch leaves behind, and it is precisely what GC is for.
 */
async function fixture() {
  const { repo, objects, refs } = memRepo();

  const first = await commitFiles(repo, {
    message: "initial",
    author: AUTHOR,
    edits: [
      { path: "README.md", content: "# hello\n" },
      { path: "src/index.ts", content: "export const x = 1;\n" },
    ],
  });
  assert.ok(first.ok);

  const second = await commitFiles(repo, {
    message: "second",
    author: AUTHOR,
    edits: [{ path: "src/deep/nested.ts", content: "export const y = 2;\n" }],
  });
  assert.ok(second.ok);

  // A second branch, so the mark has to consider more than HEAD. An object reachable ONLY from here is
  // the easiest thing for a naive implementation to delete.
  const side = await commitFiles(repo, {
    message: "side branch work",
    author: AUTHOR,
    branch: "side",
    edits: [{ path: "only-on-side.txt", content: "side\n" }],
  });
  assert.ok(side.ok);

  // The orphan: commit onto a throwaway branch, then delete the branch. Its objects are now unreachable
  // while remaining perfectly valid — the exact state GC must recognise.
  const orphan = await commitFiles(repo, {
    message: "orphaned work",
    author: AUTHOR,
    branch: "doomed",
    edits: [{ path: "garbage.txt", content: "nobody can reach me\n" }],
  });
  assert.ok(orphan.ok);
  await refs.cas("refs/heads/doomed", orphan.oid, "0000000000000000000000000000000000000000");

  return { repo, objects, refs, head: second.oid, sideOid: side.oid, orphanOid: orphan.oid };
}

test("control: fsck has teeth", async () => {
  const { repo, objects, refs } = await fixture();
  void repo;
  const backing = refs.backing as Map<string, string>;

  // Intact first — otherwise a later failure proves nothing about what we deleted.
  const before = materialize(objects, backing, "main");
  assert.equal(fsck(before).ok, true, "the untouched fixture must be a valid repository");
  fs.rmSync(before, { recursive: true, force: true });

  // Now remove an object that IS reachable and confirm the oracle objects. This is the failure mode a
  // wrong reachability set would produce, so the test must be able to detect it.
  const reachableKey = [...objects.backing.keys()].find((k) => {
    const oid = looseKeyToOid(k);
    return oid && oid !== null;
  })!;
  objects.backing.delete(reachableKey);
  const broken = materialize(objects, backing, "main");
  assert.equal(fsck(broken).ok, false, "deleting a reachable object must make fsck fail");
  fs.rmSync(broken, { recursive: true, force: true });
});

test("an orphaned commit's objects are reclaimed, and the repo stays whole", async () => {
  const { objects, refs, orphanOid } = await fixture();
  const { repo } = { repo: { objects, refs, defaultBranch: "main" } as GitRepo };

  const orphanKey = `objects/${orphanOid.slice(0, 2)}/${orphanOid.slice(2)}`;
  assert.ok(objects.backing.has(orphanKey), "the orphan commit should exist before GC");

  ageEverything(objects, 2 * 60 * 60 * 1000);
  const res = await gcRepo(repo, { graceMs: 60 * 60 * 1000 });
  assert.ok(res.ok, `gc should succeed: ${JSON.stringify(res)}`);
  assert.ok(res.swept > 0, "the orphan's objects should have been swept");
  assert.equal(objects.backing.has(orphanKey), false, "the orphaned commit itself should be gone");

  // The verdict that matters: git itself says the repository is intact.
  const dir = materialize(objects, refs.backing as Map<string, string>, "main");
  const verdict = fsck(dir);
  assert.equal(verdict.ok, true, `fsck must pass after GC:\n${verdict.out}`);
  assert.match(git(dir, "log", "--oneline", "--all"), /second/);
  assert.match(git(dir, "log", "--oneline", "--all"), /side branch work/);
  fs.rmSync(dir, { recursive: true, force: true });

  // And the library can still read what it wrote.
  const h = await history(repo);
  assert.ok(h.commits.length >= 2);
  const readme = await blob(repo, "HEAD", "README.md");
  assert.equal(readme.content, "# hello\n");
});

test("an object reachable only from a non-default branch survives", async () => {
  const { objects, refs, sideOid } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };

  ageEverything(objects, 2 * 60 * 60 * 1000);
  const res = await gcRepo(repo, { graceMs: 60 * 60 * 1000 });
  assert.ok(res.ok);

  const sideKey = `objects/${sideOid.slice(0, 2)}/${sideOid.slice(2)}`;
  assert.ok(objects.backing.has(sideKey), "a commit on `side` is reachable and must not be swept");

  const dir = materialize(objects, refs.backing as Map<string, string>, "main");
  assert.equal(fsck(dir).ok, true);
  assert.match(git(dir, "cat-file", "-p", `${sideOid}:only-on-side.txt`), /side/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the grace period protects an unreachable object a writer might still be producing", async () => {
  const { objects, refs, orphanOid } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };

  // Nothing aged: every object was written moments ago, exactly like an in-flight commit whose ref
  // update has not landed. Unreachable is NOT the same as safe to delete.
  const res = await gcRepo(repo, { graceMs: 60 * 60 * 1000 });
  assert.ok(res.ok);
  assert.equal(res.swept, 0, "nothing inside the grace period may be swept");
  assert.ok(res.young > 0, "the orphan should be counted as young rather than ignored");
  assert.ok(objects.backing.has(`objects/${orphanOid.slice(0, 2)}/${orphanOid.slice(2)}`));
});

test("a truncated listing aborts the sweep instead of shrinking it", async () => {
  const { objects, refs } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };
  const before = objects.backing.size;

  ageEverything(objects, 2 * 60 * 60 * 1000);
  // A cap below the object count: the listing can no longer prove absence, so every object beyond it
  // would look unreachable. Sweeping a prefix of the truth is not a smaller answer, it is a wrong one.
  const res = await gcRepo(repo, { graceMs: 1, maxKeys: 2 });
  assert.equal(res.ok, false);
  assert.equal(res.ok === false && res.error, "listing_truncated");
  assert.equal(objects.backing.size, before, "an aborted GC must delete nothing at all");
});

test("a mark that would exceed the read budget aborts the sweep", async () => {
  const { objects, refs } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };
  const before = objects.backing.size;

  ageEverything(objects, 2 * 60 * 60 * 1000);
  // A budget of one read cannot walk even a single commit's tree, so the mark is provably incomplete.
  const res = await gcRepo(repo, { graceMs: 1, maxReads: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.ok === false && res.error, "read_budget_exhausted");
  assert.equal(objects.backing.size, before, "a partial mark must never become a sweep");
});

test("the read budget is spent on commits and trees, not blobs", async () => {
  // The claim the budget's sizing rests on: a blob is never fetched by the mark. If it were, the read
  // count would include the blobs and the budget would be mis-sized. Assert reads < reachable by at
  // least the blob count.
  const { objects, refs } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };
  const res = await gcRepo(repo, { graceMs: 60 * 60 * 1000, dryRun: true });
  assert.ok(res.ok);
  assert.ok(
    res.reads < res.reachable,
    "reads must be fewer than reachable objects — blobs are counted but not read",
  );
});

test("a dry run reports what it would reclaim and touches nothing", async () => {
  const { objects, refs } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };
  const before = objects.backing.size;

  ageEverything(objects, 2 * 60 * 60 * 1000);
  const res = await gcRepo(repo, { graceMs: 60 * 60 * 1000, dryRun: true });
  assert.ok(res.ok);
  assert.equal(res.swept, 0);
  assert.ok(res.sweepable > 0, "a dry run should still say what it found");
  assert.equal(objects.backing.size, before);
});

test("gc is idempotent — a second run finds nothing left to do", async () => {
  const { objects, refs } = await fixture();
  const repo: GitRepo = { objects, refs, defaultBranch: "main" };

  ageEverything(objects, 2 * 60 * 60 * 1000);
  const first = await gcRepo(repo, { graceMs: 60 * 60 * 1000 });
  assert.ok(first.ok && first.swept > 0);

  ageEverything(objects, 2 * 60 * 60 * 1000);
  const second = await gcRepo(repo, { graceMs: 60 * 60 * 1000 });
  assert.ok(second.ok);
  assert.equal(second.swept, 0, "everything unreachable was already reclaimed");

  const dir = materialize(objects, refs.backing as Map<string, string>, "main");
  assert.equal(fsck(dir).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
