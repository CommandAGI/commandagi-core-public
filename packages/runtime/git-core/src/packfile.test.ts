/**
 * A pushed pack is stored and indexed as it streams (packfile.ts); a clone or fetch is sent as a stream
 * made from the stored packs (packsend.ts); a mirror stores upstream's pack the same way. The oracle is
 * the git CLI: our `.idx` must be byte for byte the one `git index-pack` writes, a real `git push` /
 * `git clone` / `git fetch` against the smart-HTTP server must round-trip with `git fsck --strict` clean,
 * and a mirror of a repo served by `git http-backend` must hold what upstream holds.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ByteSource, storePack } from "./packfile";
import { memoryObjectStore, memoryRefStore } from "./store";
import { commitFiles } from "./commit";
import { fastForwardFromRemote, syncMirror } from "./mirror";
import { objectsOf, run, runAsync, serve, upstream, withUpstream, workRepo } from "./test-support";
import type { GitRepo } from "./types";

test("the .idx of a stored pack is the one git index-pack writes, with or without a delta-base cache", async () => {
  const dir = workRepo(12);
  // Without the flag pack-objects writes ref-deltas; with it, offset deltas (what a push sends).
  for (const flags of [[], ["--delta-base-offset"]])
    for (const cacheBytes of [undefined, 0]) {
      const pack = run(dir, ["pack-objects", "--stdout", "--revs", "-q", ...flags], "main\n");
      const packFile = path.join(dir, "p.pack");
      fs.writeFileSync(packFile, pack);
      run(dir, ["index-pack", "-o", path.join(dir, "p.idx"), packFile]);
      const golden = fs.readFileSync(path.join(dir, "p.idx"));
      const deltas = run(dir, ["verify-pack", "-v", path.join(dir, "p.idx")]).toString();
      assert.match(deltas, /chain length = [2-9]/, "the fixture has delta chains");
      fs.rmSync(path.join(dir, "p.idx"));
      await storeAndCompare(pack, golden, cacheBytes, flags.join(" "));
    }
});

async function storeAndCompare(
  pack: Buffer,
  golden: Buffer,
  cacheBytes: number | undefined,
  label: string,
) {
  {
    const objects = memoryObjectStore();
    // Small chunks: object headers and zlib streams cross chunk edges.
    let at = 0;
    const src = new ByteSource(async () => {
      if (at >= pack.length) return null;
      const chunk = new Uint8Array(pack.subarray(at, at + 777));
      at += 777;
      return chunk;
    });
    const stored = await storePack(objects, src, {
      cacheBytes,
      // No cache: each read resolves the deltas of about one base, and how many bases a pack has depends on how
      // pack-objects ordered it (threads), so the default cap is not a bound here.
      maxRereads: cacheBytes === 0 ? 1000 : undefined,
    });
    assert.ok(stored);
    const idx = objects.backing.get(`objects/pack/${stored.name}.idx`)!;
    assert.deepEqual(Buffer.from(idx), golden, `idx (${label}, cacheBytes=${cacheBytes})`);
    assert.deepEqual(Buffer.from(objects.backing.get(`objects/pack/${stored.name}.pack`)!), pack);
    if (cacheBytes === 0) assert.ok(stored.rereads > 0, "with no cache, deltas are read back");
    else assert.equal(stored.rereads, 0, "with the cache, the stream alone resolves the deltas");
  }
}

test("a damaged pack is refused and leaves nothing readable", async () => {
  const dir = workRepo(3);
  const pack = run(dir, ["pack-objects", "--stdout", "--revs", "-q"], "main\n");
  const damaged = new Uint8Array(pack);
  damaged[Math.floor(pack.length / 2)]! ^= 0xff;
  const objects = memoryObjectStore();
  await assert.rejects(storePack(objects, ByteSource.fromBytes(damaged)));
  assert.deepEqual([...objects.backing.keys()], []);
});

test("git push in two steps (the second a thin pack), then git clone, round-trips byte for byte", async () => {
  const dir = workRepo(8);
  const repo: GitRepo = {
    objects: memoryObjectStore(),
    refs: memoryRefStore(),
    defaultBranch: "main",
  };
  const server = await serve(repo);
  try {
    await runAsync(dir, ["push", "-q", server.url, "main~3:refs/heads/main"]);
    await runAsync(dir, ["push", "-q", server.url, "main:refs/heads/main"]);
    assert.equal(
      await repo.refs.get("refs/heads/main"),
      run(dir, ["rev-parse", "main"]).toString().trim(),
    );
    // The second pack is thin (its ref-deltas name bases of the first): git alone cannot index it.
    const packs = [...(repo.objects as ReturnType<typeof memoryObjectStore>).backing]
      .filter(([k]) => k.endsWith(".pack"))
      .map(([, v]) => v);
    assert.equal(packs.length, 2);
    const thin = packs.filter((p) => {
      const f = path.join(dir, "thin.pack");
      fs.writeFileSync(f, p);
      try {
        run(dir, ["index-pack", f]);
        return false;
      } catch {
        return true;
      } finally {
        fs.rmSync(f);
        fs.rmSync(path.join(dir, "thin.idx"), { force: true });
      }
    });
    assert.equal(thin.length, 1, "one pushed pack is thin");
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-clone-"));
    await runAsync(clone, ["clone", "-q", "--bare", server.url, "c.git"]);
    run(path.join(clone, "c.git"), ["fsck", "--strict", "--no-dangling"]);
    const all = (cwd: string) =>
      run(cwd, ["rev-list", "--objects", "main"]).toString().split("\n").sort().join("\n");
    assert.equal(all(path.join(clone, "c.git")), all(dir));
  } finally {
    await server.close();
  }
});

test("a clone of packs that share objects, and of loose objects, is one valid pack; a fetch sends only what is new", async () => {
  const dir = workRepo(40);
  const repo: GitRepo = {
    objects: memoryObjectStore(),
    refs: memoryRefStore(),
    defaultBranch: "main",
  };
  // Two stored packs that overlap (the second holds all of the first, with offset deltas), so a clone
  // skips objects inside a pack and must rewrite the offset deltas after them.
  for (const tip of ["main~25", "main~20"]) {
    const pack = run(dir, ["pack-objects", "--stdout", "--revs", "--delta-base-offset", "-q"], `${tip}\n`);
    assert.ok(await storePack(repo.objects, ByteSource.fromBytes(new Uint8Array(pack))));
  }
  await repo.refs.cas("refs/heads/main", null, run(dir, ["rev-parse", "main~20"]).toString().trim());
  // A commit made through the API is loose objects.
  const made = await commitFiles(repo, {
    message: "an API commit",
    edits: [{ path: "d0/api.txt", content: "written through the API\n" }],
    author: { name: "T", email: "t@commandagi.com" },
  });
  assert.ok(made.ok);
  const server = await serve(repo);
  try {
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-clone-"));
    const bare = path.join(clone, "c.git");
    await runAsync(clone, ["clone", "-q", "--bare", server.url, "c.git"]);
    run(bare, ["fsck", "--strict"]);
    assert.equal(run(bare, ["rev-parse", "main"]).toString().trim(), made.oid);

    // The server moves on (a branch of 20 more commits on the history before the API commit); the clone
    // has 21 commits, so git negotiates over more than one round of haves.
    await runAsync(dir, ["push", "-q", server.url, "main:refs/heads/next"]);
    const stored = () => {
      const v = run(bare, ["count-objects", "-v"]).toString();
      return Number(/^count: (\d+)/m.exec(v)![1]) + Number(/^in-pack: (\d+)/m.exec(v)![1]);
    };
    const before = stored();
    await runAsync(bare, ["fetch", "-q", server.url, "+next:main"]);
    run(bare, ["fsck", "--strict"]);
    assert.equal(objectsOf(bare), objectsOf(dir));
    const fetched = stored() - before;
    const added = run(dir, ["rev-list", "--objects", "main", "^main~20"]).toString().trim().split("\n");
    assert.equal(fetched, added.length, "the fetch sent the objects the new commits add, no more");
  } finally {
    await server.close();
  }
});

test("a mirror stores upstream's packs as they stream, and follows upstream with a thin fetch", async () => {
  const dir = workRepo(10);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-upstream-"));
  run(root, ["init", "-q", "--bare", "-b", "main", "up.git"]);
  run(dir, ["push", "-q", path.join(root, "up.git"), "main~4:refs/heads/main"]);
  run(dir, ["tag", "-a", "-m", "first", "v1", "main~6"]);
  run(dir, ["push", "-q", path.join(root, "up.git"), "v1"]);
  const up = await upstream(root);
  const repo: GitRepo = {
    objects: memoryObjectStore(),
    refs: memoryRefStore(),
    defaultBranch: "main",
  };
  const server = await serve(repo);
  try {
    await withUpstream(up.url, async () => {
      const first = await syncMirror(repo, { url: "https://upstream.test/up.git" });
      assert.ok(first.ok, JSON.stringify(first));
      run(dir, ["push", "-q", path.join(root, "up.git"), "main:refs/heads/main"]);
      const second = await syncMirror(repo, { url: "https://upstream.test/up.git" });
      assert.ok(second.ok, JSON.stringify(second));
      assert.equal(second.state.head, "main");
    });
    const tip = run(dir, ["rev-parse", "main"]).toString().trim();
    assert.equal(await repo.refs.get("refs/remotes/origin/main"), tip);
    assert.equal(await repo.refs.get("refs/heads/main"), null, "a fetch writes no branch");
    assert.equal(await repo.refs.get("refs/tags/v1"), run(dir, ["rev-parse", "v1"]).toString().trim());
    const keys = [...(repo.objects as ReturnType<typeof memoryObjectStore>).backing.keys()];
    assert.equal(keys.filter((k) => k.endsWith(".idx")).length, 2, "each sync stored one pack");
    assert.equal(keys.filter((k) => /^objects\/[0-9a-f]{2}\//.test(k)).length, 0, "nothing loose");

    // A bare mirror's branches come from its remote by an explicit fast-forward.
    const ff = await fastForwardFromRemote(repo);
    assert.deepEqual(ff.created, [{ name: "refs/heads/main", oid: tip }]);
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-clone-"));
    await runAsync(clone, ["clone", "-q", "--bare", server.url, "c.git"]);
    run(path.join(clone, "c.git"), ["fsck", "--strict"]);
    assert.equal(objectsOf(path.join(clone, "c.git")), objectsOf(dir));
  } finally {
    await server.close();
    await up.close();
  }
});
