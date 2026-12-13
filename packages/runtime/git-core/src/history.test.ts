/**
 * Ground-truth test for the shell-less git reader: build a REAL repository with the REAL `git` CLI —
 * branches, a true merge commit, a lightweight tag and an annotated tag — then assert that
 * {@link readGitHistory}, which never invokes git and only reads bytes, reproduces exactly what git
 * itself reports.
 *
 * The oracle is git, not a hand-written expectation, which is the point: a fixture we authored could
 * encode the same misunderstanding as the parser. `git rev-list --parents`, `for-each-ref` and
 * `rev-parse` are independent of our object plumbing, so agreement is real evidence.
 *
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readHistoryOverBroker, discoverRepoRoot, type GitHostBroker } from "./hostfs";

/**
 * A {@link GitHostBroker} over local disk with the same export/containment semantics as the daemon's
 * `LocalFileBroker` — so the fs adapter is exercised through the real consent boundary, including the
 * ranged-read path, rather than against a permissive stub.
 */
function diskBroker(exports: Record<string, string>, maxRead = 512 * 1024): GitHostBroker {
  const resolve = (p: string): string => {
    const norm = p.replace(/^\/+|\/+$/g, "");
    const [name, ...rest] = norm.split("/");
    const root = name ? exports[name] : undefined;
    if (!root) throw new Error("not_exported");
    const abs = path.resolve(root, ...rest);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error("not_exported");
    return abs;
  };
  return {
    async stat(p) {
      if (!p.replace(/^\/+|\/+$/g, "")) return { exists: true, isDir: true, size: 0, mtime: 0 };
      try {
        const s = await fsp.stat(resolve(p));
        return { exists: true, isDir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs) };
      } catch {
        return { exists: false, isDir: false, size: 0, mtime: 0 };
      }
    },
    async list(p) {
      if (!p.replace(/^\/+|\/+$/g, ""))
        return Object.keys(exports).map((name) => ({ name, isDir: true, size: 0, mtime: 0 }));
      const abs = resolve(p);
      let names: string[];
      try {
        names = await fsp.readdir(abs);
      } catch (e) {
        throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
      }
      const out = [];
      for (const name of names) {
        try {
          const s = await fsp.stat(path.join(abs, name));
          out.push({ name, isDir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs) });
        } catch {
          /* skip */
        }
      }
      return out;
    },
    async read(p, opts) {
      const abs = resolve(p);
      const s = await fsp.stat(abs).catch(() => {
        throw new Error("not_found");
      });
      const offset = Math.max(0, opts.offset);
      const want = Math.max(0, Math.min(opts.length, maxRead));
      const end = Math.min(s.size, offset + want);
      const len = Math.max(0, end - offset);
      const buf = Buffer.alloc(len);
      if (len > 0) {
        const fh = await fsp.open(abs, "r");
        try {
          await fh.read(buf, 0, len, offset);
        } finally {
          await fh.close();
        }
      }
      return { bytes: new Uint8Array(buf), size: s.size, eof: end >= s.size };
    },
  };
}

/** Build a repo with real git: two branches, a real merge, a lightweight tag and an annotated tag. */
function makeFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-githist-"));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Ada Lovelace",
    GIT_AUTHOR_EMAIL: "ada@example.com",
    GIT_COMMITTER_NAME: "Ada Lovelace",
    GIT_COMMITTER_EMAIL: "ada@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  let clock = 1_700_000_000;
  const git = (...args: string[]) => {
    clock += 60;
    execFileSync("git", args, {
      cwd: dir,
      env: { ...env, GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` },
      stdio: "pipe",
    });
  };
  const write = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), body);

  git("init", "-q", "-b", "main");
  write("a.txt", "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first commit");
  git("tag", "v0.1.0"); // lightweight

  write("a.txt", "one\ntwo\n");
  git("commit", "-q", "-am", "second commit\n\nWith a body paragraph.");

  git("checkout", "-q", "-b", "feature");
  write("b.txt", "feature\n");
  git("add", "b.txt");
  git("commit", "-q", "-m", "feature work");

  git("checkout", "-q", "main");
  write("c.txt", "main\n");
  git("add", "c.txt");
  git("commit", "-q", "-m", "main work");

  // A true merge — two parents. This is the topology the old `git log` line never surfaced.
  git("merge", "-q", "--no-ff", "feature", "-m", "merge feature into main");
  git("tag", "-a", "v1.0.0", "-m", "release one"); // annotated → a tag OBJECT, must be peeled
  return dir;
}

function gitOut(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    stdio: "pipe",
  })
    .toString()
    .trim();
}

test("shell-less git history matches real git", async (t) => {
  const dir = makeFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const broker = diskBroker({ repo: dir });
  const h = await readHistoryOverBroker(broker, "repo", { limit: 100 });

  await t.test("HEAD matches rev-parse", () => {
    assert.equal(h.head.branch, gitOut(dir, "rev-parse", "--abbrev-ref", "HEAD"));
    assert.equal(h.head.sha, gitOut(dir, "rev-parse", "HEAD"));
    assert.equal(h.head.detached, false);
  });

  await t.test("branches match for-each-ref", () => {
    const expected = gitOut(dir, "for-each-ref", "--format=%(refname:short)", "refs/heads")
      .split("\n")
      .sort();
    assert.deepEqual(h.branches.map((b) => b.name).sort(), expected);
    for (const b of h.branches)
      assert.equal(b.sha, gitOut(dir, "rev-parse", b.name), `branch ${b.name} sha`);
  });

  await t.test("tags match, and an annotated tag is peeled to its commit", () => {
    assert.deepEqual(h.tags.map((x) => x.name).sort(), gitOut(dir, "tag", "-l").split("\n").sort());
    for (const tg of h.tags) {
      // `<tag>^{commit}` is git's own peel — the annotated case must land on the commit, not the tag object.
      assert.equal(
        tg.sha,
        gitOut(dir, "rev-parse", `${tg.name}^{commit}`),
        `tag ${tg.name} peeled`,
      );
    }
    const annotated = h.tags.find((x) => x.name === "v1.0.0");
    assert.ok(annotated, "annotated tag present");
    assert.equal(
      annotated.tagSha,
      gitOut(dir, "rev-parse", "v1.0.0"),
      "annotated tag object sha retained",
    );
    assert.notEqual(annotated.tagSha, annotated.sha, "a tag OBJECT is not its commit");
    assert.equal(
      h.tags.find((x) => x.name === "v0.1.0")?.tagSha,
      undefined,
      "lightweight tag has no tag object",
    );
  });

  await t.test("every commit's parent set matches rev-list --parents (merge topology)", () => {
    for (const c of h.commits) {
      const line = gitOut(dir, "rev-list", "--parents", "-n", "1", c.sha).split(/\s+/);
      assert.deepEqual(c.parents, line.slice(1), `parents of ${c.sha.slice(0, 7)}`);
    }
  });

  await t.test("the merge commit is present with two parents", () => {
    const merges = h.commits.filter((c) => c.parents.length > 1);
    assert.equal(merges.length, 1, "exactly one merge in the fixture");
    assert.equal(merges[0]!.subject, "merge feature into main");
    // Independently: git's own count of merges reachable from all refs.
    assert.equal(gitOut(dir, "rev-list", "--all", "--merges", "--count"), "1");
  });

  await t.test("commit metadata matches git show", () => {
    for (const c of h.commits) {
      assert.equal(
        c.subject,
        gitOut(dir, "show", "-s", "--format=%s", c.sha),
        `subject of ${c.sha.slice(0, 7)}`,
      );
      assert.equal(c.author, gitOut(dir, "show", "-s", "--format=%an", c.sha));
      assert.equal(c.email, gitOut(dir, "show", "-s", "--format=%ae", c.sha));
      assert.equal(c.at, Number(gitOut(dir, "show", "-s", "--format=%ct", c.sha)) * 1000);
      assert.equal(
        c.body,
        gitOut(dir, "show", "-s", "--format=%b", c.sha).trim(),
        `body of ${c.sha.slice(0, 7)}`,
      );
    }
  });

  await t.test("reaches every commit in the repo, across branches", () => {
    const all = gitOut(dir, "rev-list", "--all").split("\n").sort();
    assert.deepEqual(h.commits.map((c) => c.sha).sort(), all);
    assert.equal(h.truncated, false);
    // The feature branch's commit is reachable ONLY via a non-checked-out tip + the merge — its presence
    // is what proves branch-tip seeding works rather than a plain HEAD walk.
    assert.ok(h.commits.some((c) => c.subject === "feature work"));
  });

  await t.test("commits are ordered newest-first", () => {
    for (let i = 1; i < h.commits.length; i++)
      assert.ok(h.commits[i - 1]!.at >= h.commits[i]!.at, "non-increasing commit time");
  });

});

/**
 * Regression: a repo with MORE TAGS THAN `limit`. Seeding every ref at one shared sentinel priority made
 * the walk spend its whole budget popping tag tips without ever descending — on the real commandagi repo
 * (198 tags) the result overlapped `git log --all -n 200` by ONE commit out of 200 while looking perfectly
 * healthy. The output must be the newest N commits, which is exactly what `git log --all -n N` returns.
 */
test("a tag-heavy repo still returns the NEWEST commits, not arbitrary ref tips", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-tagheavy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Ada",
    GIT_AUTHOR_EMAIL: "ada@example.com",
    GIT_COMMITTER_NAME: "Ada",
    GIT_COMMITTER_EMAIL: "ada@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  let clock = 1_700_000_000;
  const git = (...args: string[]) => {
    clock += 60;
    execFileSync("git", args, {
      cwd: dir,
      env: { ...env, GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` },
      stdio: "pipe",
    });
  };
  git("init", "-q", "-b", "main");
  // 40 commits, each tagged — so tags (40) far exceed the limit (10) we then ask for.
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(path.join(dir, "f.txt"), `rev ${i}\n`);
    git("add", "f.txt");
    git("commit", "-q", "-m", `commit ${i}`);
    git("tag", `v0.0.${i}`);
  }

  const limit = 10;
  const h = await readHistoryOverBroker(diskBroker({ repo: dir }), "repo", { limit });
  const expected = gitOut(dir, "log", "--all", `-n`, String(limit), "--pretty=%H").split("\n");
  assert.equal(h.tags.length, 40, "fixture really is tag-heavy");
  assert.equal(h.commits.length, limit);
  assert.deepEqual(
    h.commits.map((c) => c.sha),
    expected,
    "must equal `git log --all -n <limit>`, in order",
  );
  assert.equal(h.truncated, true, "the walk was capped, and says so");
});

test("history reads a repo larger than one broker chunk", async (t) => {
  // Force chunking: a tiny per-op cap makes every pack/loose read take the multi-chunk path, which is the
  // packfile case in production. The result must be byte-identical to the unchunked read.
  const dir = makeFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["gc", "-q", "--aggressive"], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    stdio: "pipe",
  });

  const whole = await readHistoryOverBroker(diskBroker({ repo: dir }), "repo", { limit: 100 });
  const chunked = await readHistoryOverBroker(diskBroker({ repo: dir }, 64), "repo", {
    limit: 100,
  });
  assert.deepEqual(
    chunked.commits.map((c) => [c.sha, c.parents, c.subject]),
    whole.commits.map((c) => [c.sha, c.parents, c.subject]),
    "chunked reads must reconstruct identical history",
  );
  // `gc` packs the objects; if it didn't, this test would silently only exercise loose objects.
  assert.ok(fs.existsSync(path.join(dir, ".git", "objects", "pack")), "objects were packed");
});

test("the export allowlist is the consent boundary", async (t) => {
  const dir = makeFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The repo exists, but is not exported under the name asked for → not_exported, never a silent read.
  await assert.rejects(
    () => readHistoryOverBroker(diskBroker({ other: dir }), "repo", {}),
    /not_exported/,
  );
  // Traversal out of an export is refused too.
  await assert.rejects(
    () => readHistoryOverBroker(diskBroker({ repo: dir }), "repo/../../etc", {}),
    /not_exported|not_a_repository/,
  );
});

test("a non-repository is reported as such, not as an empty history", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-norepo-"));
  fs.writeFileSync(path.join(dir, "readme.txt"), "not a repo\n");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(
    () => readHistoryOverBroker(diskBroker({ plain: dir }), "plain", {}),
    /not_a_repository/,
  );
});

test("discoverRepoRoot finds a repo nested under an export", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-disc-"));
  const repo = makeFixture();
  const nested = path.join(parent, "projects");
  fs.mkdirSync(nested, { recursive: true });
  fs.cpSync(repo, path.join(nested, "myrepo"), { recursive: true });
  t.after(() => {
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  assert.equal(await discoverRepoRoot(diskBroker({ home: nested })), "home/myrepo");
  // A direct export OF the repo resolves to the export itself, not a child.
  assert.equal(await discoverRepoRoot(diskBroker({ code: path.join(nested, "myrepo") })), "code");
  // Nothing to find ⇒ null, so the route can answer `no_repo_found` instead of a bogus empty history.
  assert.equal(await discoverRepoRoot(diskBroker({ empty: parent })), null);
});
