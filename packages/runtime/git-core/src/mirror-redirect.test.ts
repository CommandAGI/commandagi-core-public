/**
 * A REMOTE'S REDIRECT STAYS ON ITS HOST (docs/namespace.md § git). A credential is held to the host it names before the
 * call; these hold it after the call has started. Two real servers on two ports of one address: a port is part of the
 * host, so B is another host. B holds a whole copy of the repository, so a request that reaches it succeeds, and the
 * count of B's requests is the evidence.
 *
 * Run:  cd packages/runtime/git-core && node --import tsx --test src/mirror-redirect.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { commitFiles } from "./commit";
import { fastForwardFromRemote, listRemoteBranches, pushMirror, syncMirror } from "./mirror";
import { memoryObjectStore, memoryRefStore } from "./store";
import { serve } from "./test-support";
import type { GitRepo } from "./types";

const author = { name: "T", email: "t@commandagi.com" };
const auth = { token: "owners-token" };

function memRepo(): GitRepo {
  return { objects: memoryObjectStore(), refs: memoryRefStore(), defaultBranch: "main" };
}

async function seeded(): Promise<GitRepo> {
  const repo = memRepo();
  assert.ok((await commitFiles(repo, { message: "a", edits: [{ path: "a.txt", content: "a\n" }], author })).ok);
  return repo;
}

interface Host {
  url: string;
  seen: string[];
  close: () => Promise<void>;
}

/** A server in front of `backend`. `redirect` names the Location and status of a request it does not pass on. */
async function hostOf(
  backend: string,
  redirect: (path: string, method: string) => { status: number; location: string } | null = () => null,
): Promise<Host> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      seen.push(`${req.method} ${req.url}`);
      const to = redirect(req.url!, req.method!);
      if (to) {
        res.writeHead(to.status, { location: to.location });
        return void res.end("moved");
      }
      const out = await fetch(backend + req.url!.replace(/^\/[^/?]*/, "/repo.git"), {
        method: req.method!,
        headers: { "content-type": req.headers["content-type"] ?? "application/octet-stream" },
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      res.writeHead(out.status, { "content-type": out.headers.get("content-type") ?? "" });
      res.end(Buffer.from(await out.arrayBuffer()));
    })().catch((e) => {
      res.writeHead(500);
      res.end(String(e));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** A repository served at A and at B. `redirect` gets B's url, so A can name it. */
async function twoHosts(
  redirect: (b: string) => (path: string, method: string) => { status: number; location: string } | null,
  fn: (a: Host, b: Host, repo: GitRepo) => Promise<void>,
): Promise<void> {
  const repo = await seeded();
  const backend = await serve(repo);
  const origin = new URL(backend.url).origin;
  const b = await hostOf(origin);
  const a = await hostOf(origin, redirect(b.url));
  try {
    await fn(a, b, repo);
  } finally {
    await Promise.all([a.close(), b.close(), backend.close()]);
  }
}

const fetchOf = (a: Host) => syncMirror(memRepo(), { url: `${a.url}/up.git`, plainHttp: true, auth, tags: false });

test("a redirect of info/refs to another port is refused, and that host receives nothing", async () => {
  for (const status of [301, 302, 303, 307, 308])
    await twoHosts(
      (b) => (path) => (path.includes("/info/refs") ? { status, location: `${b}${path}` } : null),
      async (a, b) => {
        const res = await fetchOf(a);
        assert.deepEqual(res, { ok: false, error: "redirect_refused" }, `${status}`);
        assert.deepEqual(b.seen, [], `${status}`);
      },
    );
});

test("a redirect of git-upload-pack to another port is refused, and that host receives nothing", async () => {
  await twoHosts(
    (b) => (path, method) => (method === "POST" ? { status: 307, location: `${b}${path}` } : null),
    async (a, b) => {
      assert.deepEqual(await fetchOf(a), { ok: false, error: "redirect_refused" });
      assert.deepEqual(b.seen, []);
    },
  );
});

test("a listing of the branches is held the same way: it throws the named refusal", async () => {
  await twoHosts(
    (b) => (path) => ({ status: 302, location: `${b}${path}` }),
    async (a, b) => {
      // listRemoteBranches takes https only, so the same request goes through a fetch that sees https.
      const real = globalThis.fetch;
      globalThis.fetch = ((input: string, init?: RequestInit) => real(String(input).replace("https://a.test", a.url), init)) as typeof fetch;
      try {
        await assert.rejects(listRemoteBranches({ url: "https://a.test/up.git", auth }), /redirect_refused/);
      } finally {
        globalThis.fetch = real;
      }
      assert.deepEqual(b.seen, []);
    },
  );
});

test("a redirect within the same host and port still works, the POST with its body", async () => {
  await twoHosts(
    () => (path) => (path.startsWith("/moved.git") ? { status: path.includes("info/refs") ? 302 : 307, location: path.replace("/moved.git", "/up.git") } : null),
    async (a, b, repo) => {
      const res = await syncMirror(memRepo(), { url: `${a.url}/moved.git`, plainHttp: true, auth, tags: false });
      assert.ok(res.ok, JSON.stringify(res));
      assert.deepEqual(res.state.refs, [{ name: "refs/remotes/origin/main", oid: await repo.refs.get("refs/heads/main") }]);
      assert.ok(a.seen.some((s) => s.startsWith("POST /up.git/git-upload-pack")), a.seen.join("\n"));
      assert.deepEqual(b.seen, []);
    },
  );
});

test("a 301 of a POST within the host keeps the POST: git-upload-pack answers no GET", async () => {
  await twoHosts(
    () => (path) => (path.startsWith("/moved.git") ? { status: 301, location: path.replace("/moved.git", "/up.git") } : null),
    async (a) => {
      const res = await syncMirror(memRepo(), { url: `${a.url}/moved.git`, plainHttp: true, auth, tags: false });
      assert.ok(res.ok, JSON.stringify(res));
      assert.ok(!a.seen.some((s) => s.startsWith("GET /up.git/git-upload-pack")), a.seen.join("\n"));
    },
  );
});

test("a host that redirects to itself without end is refused after a few requests", async () => {
  await twoHosts(
    () => (path) => ({ status: 302, location: path }),
    async (a) => {
      assert.deepEqual(await fetchOf(a), { ok: false, error: "redirect_refused" });
      assert.ok(a.seen.length <= 6, a.seen.join("\n"));
    },
  );
});

test("a redirect with no target, with a target that is no URL, or with a user in it is refused", async () => {
  for (const location of ["", "http://[", "http://me:pw@a.test/up.git"]) {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 302, headers: { location } })) as typeof fetch;
    try {
      assert.deepEqual(await syncMirror(memRepo(), { url: "http://a.test/up.git", plainHttp: true, auth }), { ok: false, error: "redirect_refused" }, location);
    } finally {
      globalThis.fetch = real;
    }
  }
});

test("https is not downgraded: http on the same name is another host", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (input: string) => {
    asked.push(String(input));
    return new Response(null, { status: 302, headers: { location: "http://a.test/up.git/info/refs" } });
  }) as typeof fetch;
  try {
    assert.deepEqual(await syncMirror(memRepo(), { url: "https://a.test/up.git", auth }), { ok: false, error: "redirect_refused" });
    assert.equal(asked.length, 1);
  } finally {
    globalThis.fetch = real;
  }
});

test("a push is held at both of its requests: the advertisement and the pack", async () => {
  const opts = (a: Host) => ({ url: `${a.url}/up.git`, plainHttp: true, auth, branch: "main", force: true });
  await twoHosts(
    (b) => (path) => (path.includes("service=git-receive-pack") ? { status: 302, location: `${b}${path}` } : null),
    async (a, b) => {
      assert.deepEqual(await pushMirror(await seeded(), opts(a)), { ok: false, error: "redirect_refused" });
      assert.deepEqual(b.seen, []);
    },
  );
  await twoHosts(
    (b) => (path, method) => (method === "POST" ? { status: 307, location: `${b}${path}` } : null),
    async (a, b) => {
      const mine = memRepo();
      assert.ok((await commitFiles(mine, { message: "mine", edits: [{ path: "m.txt", content: "m\n" }], author })).ok);
      assert.deepEqual(await pushMirror(mine, opts(a)), { ok: false, error: "redirect_refused" });
      assert.deepEqual(b.seen, []);
    },
  );
});

test("a push through a redirect within the host still lands", async () => {
  await twoHosts(
    () => (path) => (path.startsWith("/moved.git") ? { status: path.includes("info/refs") ? 302 : 307, location: path.replace("/moved.git", "/up.git") } : null),
    async (a, b, repo) => {
      const mine = memRepo();
      assert.ok((await syncMirror(mine, { url: `${a.url}/up.git`, plainHttp: true, auth, tags: false })).ok);
      await fastForwardFromRemote(mine);
      const made = await commitFiles(mine, { message: "mine", edits: [{ path: "m.txt", content: "m\n" }], author });
      assert.ok(made.ok);
      const res = await pushMirror(mine, { url: `${a.url}/moved.git`, plainHttp: true, auth, branch: "main", force: true });
      assert.ok(res.ok, JSON.stringify(res));
      assert.equal(await repo.refs.get("refs/heads/main"), made.oid);
      assert.deepEqual(b.seen, []);
    },
  );
});
