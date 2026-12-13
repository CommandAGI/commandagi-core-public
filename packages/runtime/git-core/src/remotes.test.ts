/**
 * The ref rules of docs/research/git-seams.md § 6 C3, against the git CLI as client and as remote:
 *
 * - the RefStore is the only ref writer: no `HEAD`, `config` or `refs/` key reaches the object store;
 * - a fetch writes `refs/remotes/<remote>/*` and tags only, so a local commit survives it;
 * - a push to a remote and a push to us are refused when they are not fast-forwards;
 * - receive-pack checks ref names and objects, and asks the owner before each update;
 * - a shallow mirror serves a clone, which is shallow too.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitFiles } from "./commit";
import { mergeBranches } from "./merge";
import { fastForwardFromRemote, pushMirror, syncMirror } from "./mirror";
import { checkRefName, receivePack } from "./protocol";
import { memoryObjectStore, memoryRefStore } from "./store";
import { objectsOf, run, runAsync, serve, upstream, withUpstream, workRepo } from "./test-support";
import { ZERO_OID, type GitRepo } from "./types";

const author = { name: "T", email: "t@commandagi.com" };
const URL_UP = "https://upstream.test/up.git";

function memRepo(): GitRepo & { objects: ReturnType<typeof memoryObjectStore> } {
  return { objects: memoryObjectStore(), refs: memoryRefStore(), defaultBranch: "main" };
}

/** A bare remote `up.git` holding `dir`'s `main` (or `ref` of it), served by `git http-backend`. */
async function remoteOf(dir: string, ref = "main") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-up-"));
  run(root, ["init", "-q", "--bare", "-b", "main", "up.git"]);
  run(dir, ["push", "-q", path.join(root, "up.git"), `${ref}:refs/heads/main`]);
  const up = await upstream(root);
  return { bare: path.join(root, "up.git"), up };
}

/** Keys of the object store that only a ref writer could have put there. */
function refKeys(repo: ReturnType<typeof memRepo>): string[] {
  return [...repo.objects.backing.keys()].filter(
    (k) => k === "HEAD" || k === "config" || k.startsWith("refs/") || k === "packed-refs",
  );
}

test("the ref store is the only ref writer: a fetch, a merge and a clone leave no ref in the object store", async () => {
  const dir = workRepo(4);
  const { up } = await remoteOf(dir);
  const repo = memRepo();
  const server = await serve(repo);
  try {
    await withUpstream(up.url, async () => {
      const res = await syncMirror(repo, { url: URL_UP });
      assert.ok(res.ok, JSON.stringify(res));
    });
    await fastForwardFromRemote(repo);
    // Two branches that both move: the merge is a real merge commit.
    const a = await commitFiles(repo, { message: "a", edits: [{ path: "a.txt", content: "a\n" }], author });
    assert.ok(a.ok);
    const base = (await repo.refs.get("refs/remotes/origin/main"))!;
    assert.ok(await repo.refs.cas("refs/heads/topic", null, base));
    const b = await commitFiles(repo, {
      message: "b",
      branch: "topic",
      edits: [{ path: "b.txt", content: "b\n" }],
      author,
    });
    assert.ok(b.ok, JSON.stringify(b));
    const merged = await mergeBranches(repo, "main", "topic", author);
    assert.ok(merged.ok && !merged.fastForward && !merged.alreadyMerged, JSON.stringify(merged));
    assert.equal(await repo.refs.get("refs/heads/main"), merged.oid);
    await withUpstream(up.url, async () => assert.ok((await syncMirror(repo, { url: URL_UP })).ok));
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-clone-"));
    await runAsync(clone, ["clone", "-q", "--bare", server.url, "c.git"]);
    assert.deepEqual(refKeys(repo), []);
  } finally {
    await server.close();
    await up.close();
  }
});

test("control: isomorphic-git left to itself writes refs into the object store", async () => {
  // The regression test above is only worth something if the writer it guards against is real.
  const { default: git } = await import("isomorphic-git");
  const { ObjectStoreFs } = await import("./store");
  const repo = memRepo();
  await git.init({ fs: new ObjectStoreFs(repo.objects), dir: "/", gitdir: "/", bare: true });
  assert.ok(refKeys(repo).includes("HEAD"));
});

test("a merge with noUpdateBranch writes the commit and leaves the branch for the caller's CAS", async () => {
  const repo = memRepo();
  const first = await commitFiles(repo, { message: "1", edits: [{ path: "x", content: "1\n" }], author });
  assert.ok(first.ok);
  assert.ok(await repo.refs.cas("refs/heads/topic", null, first.oid));
  const t = await commitFiles(repo, { message: "t", branch: "topic", edits: [{ path: "t", content: "t\n" }], author });
  const m = await commitFiles(repo, { message: "m", edits: [{ path: "m", content: "m\n" }], author });
  assert.ok(t.ok && m.ok);
  const res = await mergeBranches(repo, "main", "topic", author, { noUpdateBranch: true });
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.from, m.oid);
  assert.notEqual(res.oid, m.oid);
  assert.equal(await repo.refs.get("refs/heads/main"), m.oid, "the branch did not move");
  assert.ok(await repo.refs.cas("refs/heads/main", res.from, res.oid));
  // A remote-tracking ref is a merge source by its full name.
  assert.ok(await repo.refs.cas("refs/remotes/origin/main", null, t.oid));
  const again = await mergeBranches(repo, "main", "refs/remotes/origin/main", author);
  assert.ok(again.ok && again.alreadyMerged);
});

test("a local commit on main survives a fetch that moves upstream main; a pull merges both", async () => {
  const dir = workRepo(3);
  const { bare, up } = await remoteOf(dir, "main~1");
  const repo = memRepo();
  try {
    await withUpstream(up.url, async () => {
      assert.ok((await syncMirror(repo, { url: URL_UP })).ok);
      await fastForwardFromRemote(repo);
      const local = await commitFiles(repo, {
        message: "made here, not pushed",
        edits: [{ path: "here.txt", content: "here\n" }],
        author,
      });
      assert.ok(local.ok);
      run(dir, ["push", "-q", bare, "main:refs/heads/main"]);
      const res = await syncMirror(repo, { url: URL_UP });
      assert.ok(res.ok, JSON.stringify(res));
      const upstreamTip = run(dir, ["rev-parse", "main"]).toString().trim();
      assert.equal(await repo.refs.get("refs/heads/main"), local.oid, "the fetch left main alone");
      assert.equal(await repo.refs.get("refs/remotes/origin/main"), upstreamTip);
      // The bare fast-forward leaves a branch with its own commits where it is.
      const ff = await fastForwardFromRemote(repo);
      assert.deepEqual(ff.diverged, ["refs/heads/main"]);
      assert.equal(await repo.refs.get("refs/heads/main"), local.oid);
      const pulled = await mergeBranches(repo, "main", "refs/remotes/origin/main", author);
      assert.ok(pulled.ok && !pulled.fastForward, JSON.stringify(pulled));
    });
  } finally {
    await up.close();
  }
});

test("a fetch prunes tracking refs of deleted branches and never clobbers a tag", async () => {
  const dir = workRepo(3);
  const { bare, up } = await remoteOf(dir);
  run(dir, ["push", "-q", bare, "main~1:refs/heads/old", "main~2:refs/tags/v1"]);
  const repo = memRepo();
  try {
    await withUpstream(up.url, async () => {
      assert.ok((await syncMirror(repo, { url: URL_UP, remote: "up" })).ok);
      assert.ok(await repo.refs.get("refs/remotes/up/old"));
      run(dir, ["push", "-q", bare, ":refs/heads/old", "+main:refs/tags/v1"]);
      // A fetch of named branches (a mount's) prunes only among them: `old` is gone upstream and still tracked.
      const only = await syncMirror(repo, { url: URL_UP, remote: "up", branches: ["main"] });
      assert.ok(only.ok, JSON.stringify(only));
      assert.deepEqual([only.state.pruned, only.state.advertised], [[], ["main"]]);
      assert.ok(await repo.refs.get("refs/remotes/up/old"));
      const res = await syncMirror(repo, { url: URL_UP, remote: "up" });
      assert.ok(res.ok, JSON.stringify(res));
      assert.deepEqual(res.state.pruned, ["refs/remotes/up/old"]);
      assert.deepEqual(res.state.rejected, [{ name: "refs/tags/v1", reason: "would clobber existing tag" }]);
      assert.equal(await repo.refs.get("refs/tags/v1"), run(dir, ["rev-parse", "main~2"]).toString().trim());
      const bad = await syncMirror(repo, { url: URL_UP, remote: "a/b" });
      assert.deepEqual(bad, { ok: false, error: "bad_remote_name" });
    });
  } finally {
    await up.close();
  }
});

test("pushMirror refuses a non-fast-forward unless forced, and records what the remote now has", async () => {
  const dir = workRepo(3);
  const { bare, up } = await remoteOf(dir, "main~1");
  const repo = memRepo();
  try {
    await withUpstream(up.url, async () => {
      assert.ok((await syncMirror(repo, { url: URL_UP })).ok);
      await fastForwardFromRemote(repo);
      const mine = await commitFiles(repo, { message: "mine", edits: [{ path: "m.txt", content: "m\n" }], author });
      assert.ok(mine.ok);
      // A fast-forward goes through.
      const ok = await pushMirror(repo, { url: URL_UP, branch: "main" });
      assert.deepEqual(ok, { ok: true, oid: mine.oid });
      assert.equal(run(bare, ["rev-parse", "main"]).toString().trim(), mine.oid);
      assert.equal(await repo.refs.get("refs/remotes/origin/main"), mine.oid);
      // Someone else moves the remote; our next commit is not on top of theirs.
      run(dir, ["fetch", "-q", bare, "main"]);
      run(dir, ["checkout", "-q", "FETCH_HEAD"]);
      fs.writeFileSync(path.join(dir, "theirs.txt"), "theirs\n");
      run(dir, ["add", "-A"]);
      run(dir, ["commit", "-q", "-m", "theirs"]);
      run(dir, ["push", "-q", bare, "HEAD:refs/heads/main"]);
      const theirs = run(dir, ["rev-parse", "HEAD"]).toString().trim();
      const next = await commitFiles(repo, { message: "next", edits: [{ path: "n.txt", content: "n\n" }], author });
      assert.ok(next.ok);
      const refused = await pushMirror(repo, { url: URL_UP, branch: "main" });
      assert.deepEqual(refused, { ok: false, error: "non_fast_forward" });
      assert.equal(run(bare, ["rev-parse", "main"]).toString().trim(), theirs, "the remote kept theirs");
      const forced = await pushMirror(repo, { url: URL_UP, branch: "main", force: true });
      assert.deepEqual(forced, { ok: true, oid: next.oid });
      assert.equal(run(bare, ["rev-parse", "main"]).toString().trim(), next.oid);
    });
  } finally {
    await up.close();
  }
});

test("receive-pack refuses a non-fast-forward even when the client forces it, and reports only refs that moved", async () => {
  const dir = workRepo(4);
  const repo = memRepo();
  const moved: string[][] = [];
  const asked: string[] = [];
  const server = await serve(repo, {
    beforeUpdate: (name) => {
      asked.push(name);
      return name === "refs/heads/checked-out" ? "the folder has uncommitted changes" : "ok";
    },
    onMoved: (m) => void moved.push(m.map((u) => u.name)),
  });
  try {
    await runAsync(dir, ["push", "-q", server.url, "main:refs/heads/main", "main~1:refs/heads/topic"]);
    assert.deepEqual(moved, [["refs/heads/main", "refs/heads/topic"]]);
    const tip = run(dir, ["rev-parse", "main"]).toString().trim();

    // A rewrite of main, forced: refused, and main stays.
    await assert.rejects(
      runAsync(dir, ["push", "--force", server.url, "main~2:refs/heads/main"]),
      (e: Error & { stderr?: string }) => /non-fast-forward/.test(String(e.stderr)),
    );
    assert.equal(await repo.refs.get("refs/heads/main"), tip);

    // The owner refuses one ref; the others in the same push still move.
    asked.length = 0;
    moved.length = 0;
    await assert.rejects(
      runAsync(dir, ["push", server.url, "main:refs/heads/topic", "main:refs/heads/checked-out"]),
      (e: Error & { stderr?: string }) => /uncommitted changes/.test(String(e.stderr)),
    );
    assert.deepEqual(asked, ["refs/heads/topic", "refs/heads/checked-out"]);
    assert.deepEqual(moved, [["refs/heads/topic"]]);
    assert.equal(await repo.refs.get("refs/heads/checked-out"), null);

    // Deleting a branch is allowed; deleting the default branch is not.
    await runAsync(dir, ["push", "-q", server.url, ":refs/heads/topic"]);
    assert.equal(await repo.refs.get("refs/heads/topic"), null);
    await assert.rejects(
      runAsync(dir, ["push", server.url, ":refs/heads/main"]),
      (e: Error & { stderr?: string }) => /deletion of the current branch prohibited/.test(String(e.stderr)),
    );
    // A push that moved nothing reports nothing.
    moved.length = 0;
    await runAsync(dir, ["push", "-q", server.url, "main:refs/heads/main"]);
    assert.deepEqual(moved, []);
  } finally {
    await server.close();
  }
});

/** A receive-pack request of bare commands, with no pack: what a client that lies would send. */
function commandsOnly(lines: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const parts = lines.map((l, i) => {
    const text = i === 0 ? `${l}\0report-status\n` : `${l}\n`;
    return `${(enc.encode(text).length + 4).toString(16).padStart(4, "0")}${text}`;
  });
  const bytes = enc.encode(`${parts.join("")}0000`);
  return new ReadableStream({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
}

test("receive-pack checks ref names and that the new objects exist", async () => {
  const repo = memRepo();
  const made = await commitFiles(repo, { message: "1", edits: [{ path: "x", content: "1\n" }], author });
  assert.ok(made.ok);
  const missing = "1234567890123456789012345678901234567890";
  const res = await receivePack(
    repo,
    commandsOnly([
      `${ZERO_OID} ${missing} refs/heads/ghost`,
      `${ZERO_OID} ${made.oid} refs/heads/a..b`,
      `${ZERO_OID} ${made.oid} refs/heads/x.lock`,
      `${ZERO_OID} ${made.oid} HEAD`,
      `${ZERO_OID} ${made.oid} refs/heads/ok`,
    ]),
  );
  const report = await res.text();
  assert.match(report, /ng refs\/heads\/ghost missing necessary objects/);
  assert.match(report, /ng refs\/heads\/a\.\.b funny refname/);
  assert.match(report, /ng refs\/heads\/x\.lock funny refname/);
  assert.match(report, /ng HEAD funny refname/);
  assert.match(report, /ok refs\/heads\/ok/);
  assert.equal(await repo.refs.get("refs/heads/ghost"), null);

  // An update to where the ref already is: reported ok, asked about and moved never.
  const calls: string[] = [];
  const noop = await receivePack(repo, commandsOnly([`${made.oid} ${made.oid} refs/heads/ok`]), {
    beforeUpdate: () => (calls.push("before"), "ok"),
    onMoved: () => void calls.push("moved"),
  });
  assert.match(await noop.text(), /ok refs\/heads\/ok/);
  assert.deepEqual(calls, []);

  for (const good of ["refs/heads/main", "refs/heads/feature/x-1", "refs/tags/v1.0.0", "refs/remotes/origin/main"])
    assert.equal(checkRefName(good), null, good);
  for (const bad of ["refs/heads", "main", "refs/heads/a b", "refs/heads/a~1", "refs/heads/.x", "refs/heads/x/", "refs/heads/a@{1}", "refs/heads/a:b", "refs/heads/a//b"])
    assert.equal(checkRefName(bad), "funny refname", bad);
});

test("a shallow mirror serves a clone, which is shallow too, and a fetch into it; --depth and --deepen are served", async () => {
  const dir = workRepo(8);
  const { bare, up } = await remoteOf(dir, "main~2");
  const repo = memRepo();
  const server = await serve(repo);
  try {
    await withUpstream(up.url, async () => {
      const res = await syncMirror(repo, { url: URL_UP, depth: 2 });
      assert.ok(res.ok && res.state.shallow, JSON.stringify(res));
    });
    await fastForwardFromRemote(repo);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-clone-"));
    const clone = path.join(work, "c");
    await runAsync(work, ["clone", "-q", server.url, "c"]);
    run(clone, ["fsck", "--strict"]);
    assert.equal(run(clone, ["rev-parse", "--is-shallow-repository"]).toString().trim(), "true");
    assert.equal(run(clone, ["rev-list", "--count", "HEAD"]).toString().trim(), "2");

    // Upstream moves on; the mirror fetches and fast-forwards; the shallow clone fetches from us.
    run(dir, ["push", "-q", bare, "main:refs/heads/main"]);
    await withUpstream(up.url, async () => {
      const res = await syncMirror(repo, { url: URL_UP, depth: 2 });
      assert.ok(res.ok, JSON.stringify(res));
    });
    assert.equal((await fastForwardFromRemote(repo)).moved.length, 1);
    await runAsync(clone, ["pull", "-q", "--ff-only"]);
    run(clone, ["fsck", "--strict"]);
    assert.equal(run(clone, ["rev-parse", "HEAD"]).toString().trim(), run(dir, ["rev-parse", "main"]).toString().trim());

    // A `--depth 1` clone is served: one commit from the tip, its parent the shallow boundary.
    await runAsync(work, ["clone", "-q", "--depth", "1", server.url, "d"]);
    run(path.join(work, "d"), ["fsck", "--strict"]);
    assert.equal(run(path.join(work, "d"), ["rev-parse", "--is-shallow-repository"]).toString().trim(), "true");
    assert.equal(run(path.join(work, "d"), ["rev-list", "--count", "HEAD"]).toString().trim(), "1");

    // Deepen it by fetching more history; the boundary moves past the tip's parent.
    await runAsync(path.join(work, "d"), ["fetch", "-q", "--depth", "3", "origin"]);
    run(path.join(work, "d"), ["fsck", "--strict"]);
    assert.equal(run(path.join(work, "d"), ["rev-list", "--count", "HEAD"]).toString().trim(), "3");
    assert.equal(run(path.join(work, "d"), ["rev-parse", "HEAD~2"]).toString().trim(), run(dir, ["rev-parse", "main~2"]).toString().trim());

    // `--deepen` is relative to the current boundary; a mirror's own depth bounds how far it goes.
    await runAsync(path.join(work, "d"), ["fetch", "-q", "--deepen", "2", "origin"]);
    run(path.join(work, "d"), ["fsck", "--strict"]);
    assert.equal(run(path.join(work, "d"), ["rev-list", "--count", "HEAD"]).toString().trim(), "4");
    assert.equal(run(path.join(work, "d"), ["rev-parse", "HEAD~3"]).toString().trim(), run(dir, ["rev-parse", "main~3"]).toString().trim());
    // A full clone of a complete repo is unchanged by the shallow support.
    const whole = memRepo();
    const wholeServer = await serve(whole);
    try {
      await runAsync(dir, ["push", "-q", wholeServer.url, "main:refs/heads/main"]);
      await runAsync(work, ["clone", "-q", "--bare", wholeServer.url, "w.git"]);
      assert.equal(objectsOf(path.join(work, "w.git")), objectsOf(dir));
      assert.equal(run(path.join(work, "w.git"), ["rev-parse", "--is-shallow-repository"]).toString().trim(), "false");
    } finally {
      await wholeServer.close();
    }
  } finally {
    await server.close();
    await up.close();
  }
});

test("a fetch over maxPackBytes stores nothing readable and answers too_large; under it, the same fetch lands", async () => {
  const dir = workRepo(3);
  const { up } = await remoteOf(dir);
  const repo = memRepo();
  try {
    await withUpstream(up.url, async () => {
      const big = await syncMirror(repo, { url: URL_UP, maxPackBytes: 64 });
      assert.deepEqual(big, { ok: false, error: "too_large", head: "main" }, "the remote's HEAD, read before the pack was refused");
      assert.deepEqual(await repo.refs.list(), []);
      assert.deepEqual([...repo.objects.backing.keys()].filter((k) => k.endsWith(".idx")), [], "no pack is readable");
      const fits = await syncMirror(repo, { url: URL_UP, maxPackBytes: 1 << 20 });
      assert.ok(fits.ok, JSON.stringify(fits));
      assert.equal(await repo.refs.get("refs/remotes/origin/main"), run(dir, ["rev-parse", "main"]).toString().trim());
    });
  } finally {
    await up.close();
  }
});
