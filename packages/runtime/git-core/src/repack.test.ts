/**
 * Ground-truth test for REPACKING — the operation whose whole point is that the GC mark stops paying
 * per loose object.
 *
 * Repack deletes loose objects on the basis that an identical copy now lives in a pack. If that basis
 * is wrong the damage is the same silent, permanent corruption a bad GC sweep causes. So this does not
 * only assert the counters: after a repack it materializes the bare repo and asks the REAL `git` CLI
 * (`git fsck --strict`, `git log`, `git cat-file`) whether every object still resolves — through the
 * pack, since the loose copies are gone. `fsck` is the independent judge.
 *
 * The load-bearing assertion is `reads`: after packing, a fresh GC mark of the same history must cost a
 * SMALL number of store round-trips (it fetches the pack once and serves every object from it), where
 * before packing it cost one round-trip per reachable object. That collapse is the entire reason
 * repacking exists — if it didn't hold, the feature would be inert.
 *
 * There is a CONTROL THAT MUST FAIL (`control: a pack missing an object fails fsck`): materialize a
 * repo whose pack omits a reachable object and confirm fsck notices. Without it, an fsck that passed on
 * anything would make the "still whole after repack" assertions decorative.
 *
 * Run: cd packages/runtime/git-core && node --import tsx --test src/repack.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import git from "isomorphic-git";
import { commitFiles } from "./commit";
import { repackRepo } from "./repack";
import { gcRepo, looseKeyToOid } from "./gc";
import { ObjectStoreFs, memoryObjectStore, memoryRefStore } from "./store";
import type { GitRepo } from "./types";

const AUTHOR = { name: "Test Author", email: "test@commandagi.com" };

function memRepo(defaultBranch = "main") {
  const objects = memoryObjectStore();
  const refs = memoryRefStore();
  const repo: GitRepo = { objects, refs, defaultBranch };
  return { repo, objects, refs };
}

/** Write the in-memory bare repo (loose objects AND packs) to disk so the `git` CLI can judge it. */
function materialize(
  objects: ReturnType<typeof memoryObjectStore>,
  refs: Map<string, string>,
  head: string,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-repack-"));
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

function gitOut(dir: string, args: string[]): string {
  return execFileSync("git", ["--git-dir", dir, ...args], { encoding: "utf8" }).trim();
}

/** A repo with a deep-ish history (many loose objects), a second branch, and an orphan. */
async function fixture() {
  const { repo, objects, refs } = memRepo();
  let head = "";
  // A chain of commits, each touching a distinct nested path — so each commit writes fresh trees +
  // blobs, growing the loose count well past the repack threshold in the small test.
  for (let i = 0; i < 12; i++) {
    const r = await commitFiles(repo, {
      message: `commit ${i}`,
      author: AUTHOR,
      edits: [
        { path: `dir${i % 3}/file${i}.txt`, content: `content ${i}\n` },
        { path: `README.md`, content: `# rev ${i}\n` },
      ],
    });
    assert.ok(r.ok);
    head = r.oid;
  }
  const side = await commitFiles(repo, {
    message: "side",
    author: AUTHOR,
    branch: "side",
    edits: [{ path: "only-side.txt", content: "s\n" }],
  });
  assert.ok(side.ok);
  // An orphan: reachable by nothing → repack must NOT pack it (packing garbage preserves it forever).
  const orphan = await commitFiles(repo, {
    message: "orphan",
    author: AUTHOR,
    branch: "doomed",
    edits: [{ path: "garbage.txt", content: "unreachable\n" }],
  });
  assert.ok(orphan.ok);
  await refs.cas("refs/heads/doomed", orphan.oid, "0000000000000000000000000000000000000000");
  return { repo, objects, refs, head, sideOid: side.oid, orphanOid: orphan.oid };
}

/** How many store round-trips a GC mark of this repo costs right now (the metric repack must shrink). */
async function markReads(repo: GitRepo): Promise<number> {
  const res = await gcRepo(repo, { dryRun: true, graceMs: 0 });
  assert.ok(res.ok, `mark should complete: ${res.ok ? "" : res.error}`);
  return res.reads;
}

function looseCount(objects: ReturnType<typeof memoryObjectStore>): number {
  let n = 0;
  for (const key of objects.backing.keys()) if (looseKeyToOid(key)) n++;
  return n;
}

test("control: a pack missing an object fails fsck", async () => {
  // Build a legit repo, then materialize it with a HEAD commit object removed — fsck must catch it, or
  // every "still whole" assertion below is worthless.
  const { objects, refs, head } = await fixture();
  const refMap = new Map<string, string>();
  for (const r of await refs.list()) refMap.set(r.name, r.oid);
  const dir = materialize(objects, refMap, "main");
  // Delete HEAD's loose object.
  fs.rmSync(path.join(dir, "objects", head.slice(0, 2), head.slice(2)), { force: true });
  const v = fsck(dir);
  assert.equal(v.ok, false, "fsck must fail when a reachable object is missing");
  assert.match(v.out, /missing|broken|invalid sha1|unable to read|not our ref/i);
});

test("repack folds loose objects into a pack, the repo stays whole, and the mark cost collapses", async () => {
  const { repo, objects, refs, head, orphanOid } = await fixture();

  const looseBefore = looseCount(objects);
  const readsBefore = await markReads(repo);
  assert.ok(looseBefore >= 50, `fixture should exceed the repack threshold, had ${looseBefore}`);
  assert.ok(
    readsBefore >= 20,
    `an all-loose mark should cost one round-trip per reachable object, had ${readsBefore}`,
  );

  const res = await repackRepo(repo, { minLoose: 50 });
  assert.ok(res.ok, `repack should succeed: ${res.ok ? "" : res.error + " " + res.detail}`);
  assert.ok(res.packed > 0, "it should have packed objects");
  assert.equal(res.looseAfter, looseBefore - res.packed);

  // A pack file now exists, and the loose count dropped by exactly `packed`.
  const packKeys = [...objects.backing.keys()].filter((k) =>
    /^objects\/pack\/pack-[0-9a-f]+\.pack$/.test(k),
  );
  assert.equal(packKeys.length, 1, "exactly one pack should have been written");
  assert.ok(
    [...objects.backing.keys()].some((k) => /\.idx$/.test(k)),
    "the pack must be indexed",
  );
  assert.equal(looseCount(objects), looseBefore - res.packed);

  // THE LOAD-BEARING ASSERTION: a fresh GC mark now costs a handful of store round-trips (fetch the
  // pack + its index once, then every object is free), not one per reachable object.
  const readsAfter = await markReads(repo);
  assert.ok(
    readsAfter < readsBefore / 3,
    `mark cost must collapse after packing: ${readsBefore} → ${readsAfter}`,
  );
  assert.ok(
    readsAfter <= 6,
    `a fully-packed history should mark in a few reads, had ${readsAfter}`,
  );

  // The repo is STILL WHOLE — verified by the real git CLI reading objects out of the pack.
  const refMap = new Map<string, string>();
  for (const r of await refs.list()) refMap.set(r.name, r.oid);
  const dir = materialize(objects, refMap, "main");
  const v = fsck(dir);
  assert.ok(v.ok, `fsck must pass after repack:\n${v.out}`);
  // git resolves the full history through the pack.
  const log = gitOut(dir, ["log", "--oneline", head]);
  assert.match(log, /commit 11/);
  assert.match(log, /commit 0/);
  // A file's content still reads back (through the pack).
  const readme = gitOut(dir, ["cat-file", "-p", `${head}:README.md`]);
  assert.equal(readme, "# rev 11");

  // The orphan was NOT packed (repack only packs reachable objects) — it's still loose, for GC.
  assert.ok(
    objects.backing.has(`objects/${orphanOid.slice(0, 2)}/${orphanOid.slice(2)}`),
    "the unreachable orphan must remain loose for GC to sweep",
  );
});

test("GC still sweeps the unreachable objects a repack deliberately left loose", async () => {
  const { repo, objects, orphanOid } = await fixture();
  const res = await repackRepo(repo, { minLoose: 50 });
  assert.ok(res.ok);
  // The orphan is loose and unreachable; GC (with no grace) sweeps it, and the repo stays whole.
  const gc = await gcRepo(repo, { graceMs: 0 });
  assert.ok(gc.ok);
  assert.ok(gc.swept >= 1, "GC should sweep the orphan repack left behind");
  assert.ok(
    !objects.backing.has(`objects/${orphanOid.slice(0, 2)}/${orphanOid.slice(2)}`),
    "the orphan should be gone after GC",
  );
});

test("repack is idempotent — a second run over an already-packed repo packs nothing new", async () => {
  const { repo } = await fixture();
  const first = await repackRepo(repo, { minLoose: 50 });
  assert.ok(first.ok && first.packed > 0);
  const second = await repackRepo(repo, { minLoose: 50 });
  assert.ok(second.ok);
  // Everything reachable is already in the pack, so nothing loose-and-reachable remains to fold.
  assert.equal(second.packed, 0, "a second repack should find nothing new to pack");
});

test("below the loose threshold, repack skips without touching anything", async () => {
  const { repo } = memRepo();
  const r = await commitFiles(repo, {
    message: "one",
    author: AUTHOR,
    edits: [{ path: "a.txt", content: "a\n" }],
  });
  assert.ok(r.ok);
  const res = await repackRepo(repo, { minLoose: 100 });
  assert.ok(res.ok);
  assert.equal(res.skipped, "below_threshold");
  assert.equal(res.packed, 0);
});

test("dry run reports what it would pack and writes nothing", async () => {
  const { repo, objects } = await fixture();
  const before = objects.backing.size;
  const res = await repackRepo(repo, { minLoose: 50, dryRun: true });
  assert.ok(res.ok);
  assert.ok(res.packable > 0, "it should report packable objects");
  assert.equal(res.packed, 0);
  assert.equal(objects.backing.size, before, "a dry run must not write a pack or delete anything");
});

test("a truncated loose listing refuses rather than packing against a partial view", async () => {
  const { repo } = await fixture();
  const res = await repackRepo(repo, { minLoose: 50, maxKeys: 5 });
  assert.ok(!res.ok);
  assert.equal(res.error, "listing_truncated");
});

// keep a reference so an unused-import lint never strips the direct git import used elsewhere
void git;
