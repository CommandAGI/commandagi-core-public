// THE DOCUMENT SESSION (src/session.ts, the editor's client ui/store/session-client.ts; docs/local-platform.md § kernels,
// the document session). The real service, its real kernel and real sockets: a session is opened, edited and acknowledged;
// each build streams only the bodies it changed, and what the client assembles is what the stateless observe answers for
// the same text; a dropped socket resumes from the last entry read; entries delivered twice and out of order are read once,
// in order; two clients race on one document; an artifact read needs the session's read token; the same messages work
// over HTTPS; a private document is refused by a service in the cloud.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DocumentSession, httpSession, SessionUnavailable, webSocketSession, type SessionConnect, type SessionTransport } from "@commandagi/app-3d-design/ui/store/session-client";
import type { LogEntry, Reply } from "@commandagi/app-3d-design/ui/model/session-protocol";
import { blocks } from "./blocks.js";

const serviceDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

interface Service {
  url: string;
  token: string;
  proc: ChildProcess;
  words: () => string;
}

async function startService(env: Record<string, string> = {}): Promise<Service> {
  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  const proc = spawn(process.execPath, [join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs"), "src/main.ts"], {
    cwd: serviceDir,
    env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let words = "";
  proc.stdout!.on("data", (c) => (words = (words + c).slice(-4000)));
  proc.stderr!.on("data", (c) => (words = (words + c).slice(-4000)));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 600; i++) {
    const ok = await fetch(`${url}/healthz`).then((r) => r.text(), () => "");
    if (ok === "ok") return { url, token, proc, words: () => words };
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error(`the service did not start: ${words}`);
}

/** The stateless observe of `text`: what the session's answer must equal. */
async function stateless(s: Service, text: string) {
  const bytes = Buffer.from(text, "utf8");
  const body = JSON.stringify({ inputs: { doc: { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") } }, params: { digest: "d" } });
  const r = await fetch(`${s.url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json" }, body });
  assert.equal(r.status, 200);
  return (await r.json()).result as { observation: { bodies: unknown[]; errors: unknown }; meshes: { id: string }[] };
}

/** What two answers must share: each body's observation and triangles, and the errors. Times and digests differ. */
const sameBuild = (a: { observation: { bodies: unknown[]; errors: unknown }; meshes: { id: string }[] }) => ({
  bodies: a.observation.bodies,
  errors: a.observation.errors,
  meshes: [...a.meshes].sort((x, y) => (x.id < y.id ? -1 : 1)),
});

/** A socket the test can cut, and every message it delivered. */
function recorded(connect: SessionConnect) {
  const seen: (LogEntry | Reply)[] = [];
  const sockets: SessionTransport[] = [];
  const wrapped: SessionConnect = async () => {
    const t = await connect();
    sockets.push(t);
    t.onMessage((m) => seen.push(m));
    return t;
  };
  return { connect: wrapped, seen, sockets };
}

let service: Service;
let cloud: Service;
before(async () => {
  [service, cloud] = await Promise.all([startService(), startService({ KERNEL_PLACE: "cloud" })]);
});
after(() => {
  service?.proc.kill();
  cloud?.proc.kill();
});

const socketTo = (s: Service) => webSocketSession(`${s.url.replace("http", "ws")}/v1/session`, { headers: { authorization: `Bearer ${s.token}` } });

test("an edit is acknowledged as a revision, and its build streams only the body it changed", async () => {
  const r = recorded(socketTo(service));
  const session = new DocumentSession(r.connect);
  try {
    const first = blocks(4);
    const a = await session.observe(first, "first");
    assert.ok(a);
    assert.equal(a.observation.digest, "first");
    assert.equal(a.rev, 1);
    assert.deepEqual(sameBuild(a), sameBuild(await stateless(service, first)));
    const bodiesAtOpen = r.seen.filter((m) => m.t === "body").length;
    assert.equal(bodiesAtOpen, 5, "the first build sends every body");

    const second = blocks(4, { 2: 17 });
    const b = await session.observe(second, "second");
    assert.ok(b);
    assert.equal(b.rev, 2);
    assert.equal(b.observation.digest, "second");
    const acked = r.seen.filter((m): m is Extract<LogEntry, { t: "rev" }> => m.t === "rev");
    assert.deepEqual(acked.map((m) => [m.rev, m.base, /:e\d+$/.test(m.cid ?? "")]), [[2, 1, true]]);
    const streamed = r.seen.filter((m): m is Extract<LogEntry, { t: "body" }> => m.t === "body").slice(bodiesAtOpen);
    assert.equal(streamed.length, 1, "only the edited block's body is sent again");
    assert.equal(streamed[0]!.rev, 2);
    assert.deepEqual(sameBuild(b), sameBuild(await stateless(service, second)));
    // The bodies the edit did not reach keep the revision that made them.
    const revs = Object.values(session.bodyRevisions()).sort();
    assert.deepEqual(revs, [1, 1, 1, 1, 2]);

    // The same text again is the last build, with no edit sent.
    const again = await session.observe(second, "again");
    assert.equal(again?.rev, 2);
    assert.equal(r.seen.filter((m) => m.t === "rev").length, 1);
  } finally {
    session.close();
  }
});

test("a dropped socket resumes from the last entry read, and is sent only what it missed", async () => {
  const r = recorded(socketTo(service));
  const session = new DocumentSession(r.connect, { backoff: [20] });
  try {
    await session.observe(blocks(3), "a");
    const readBefore = session.seq;
    // The edit goes, and the socket is cut before its answer can arrive.
    const edited = blocks(3, { 1: 25 });
    const asked = session.observe(edited, "b");
    await new Promise((res) => setTimeout(res, 0));
    r.sockets[0]!.close();
    const b = await asked;
    assert.equal(r.sockets.length, 2, "it dialled once more");
    assert.ok(b);
    assert.deepEqual(sameBuild(b), sameBuild(await stateless(service, edited)));
    const afterDrop = r.seen.slice(r.seen.findIndex((m) => m.t === "resumed" || m.t === "snapshot"));
    assert.ok(!r.seen.some((m) => m.t === "snapshot"), "the log still held what was missed: no snapshot");
    // Every entry sent after the drop is one this client had not read; none twice.
    const entries = r.seen.filter((m): m is LogEntry => "seq" in m && m.t !== ("resumed" as never));
    const seqs = entries.map((e) => e.seq);
    assert.ok(seqs.every((s, i) => i === 0 || s > seqs[i - 1]! || s <= readBefore), "entries arrive in order");
    assert.equal(new Set(seqs).size, seqs.length, "no entry is sent twice");
    assert.ok(afterDrop.length >= 1);
  } finally {
    session.close();
  }
});

test("entries delivered twice and out of order are read once, in order", async () => {
  // A transport that holds each batch of entries and delivers it reversed, each entry twice.
  const shuffled: SessionConnect = async () => {
    const t = await socketTo(service)();
    const listeners = new Set<(m: LogEntry | Reply) => void>();
    let held: LogEntry[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    t.onMessage((m) => {
      if (!("seq" in m) || m.t === ("resumed" as never)) return listeners.forEach((fn) => fn(m));
      held.push(m as LogEntry);
      timer ??= setTimeout(() => {
        const batch = held.reverse();
        held = [];
        timer = null;
        for (const e of [...batch, ...batch]) listeners.forEach((fn) => fn(e));
      }, 30);
    });
    return { ...t, onMessage: (fn) => void listeners.add(fn) };
  };
  const session = new DocumentSession(shuffled);
  try {
    await session.observe(blocks(3), "a");
    const edited = blocks(3, { 0: 31, 2: 4 });
    const b = await session.observe(edited, "b");
    assert.ok(b);
    assert.deepEqual(sameBuild(b), sameBuild(await stateless(service, edited)));
  } finally {
    session.close();
  }
});

test("two clients race on one document: edits that do not overlap both land; overlapping ones end on the newer", async () => {
  const a = new DocumentSession(socketTo(service));
  try {
    const start = blocks(3);
    await a.observe(start, "a0");
    const b = new DocumentSession(socketTo(service), { join: a.session! });
    try {
      await b.observe(start, "b0");
      // Two edits on revision 1, of two different blocks: the second is moved over the first.
      const byA = blocks(3, { 0: 12 });
      const byB = blocks(3, { 2: 14 });
      const [ra, rb] = await Promise.all([a.observe(byA, "a1"), b.observe(byB, "b1")]);
      const merged = blocks(3, { 0: 12, 2: 14 });
      // Each was answered by a build that has its own edit: one is revision 2, the other 3, which has both.
      assert.deepEqual([ra!.rev, rb!.rev].sort(), [2, 3]);
      // Asked for the merged text, each finds it is the session's: no edit, the build of revision 3.
      const [fromA, both] = await Promise.all([a.observe(merged, "a2"), b.observe(merged, "b2")]);
      assert.equal(a.text, merged);
      assert.equal(b.text, merged);
      assert.equal(fromA?.rev, 3);
      assert.equal(both?.rev, 3);
      assert.deepEqual(sameBuild(both!), sameBuild(await stateless(service, merged)));

      // Both change block 1's height: one is moved over the other or refused and sent again; the text is one of theirs.
      const tallA = blocks(3, { 0: 12, 1: 21, 2: 14 });
      const tallB = blocks(3, { 0: 12, 1: 23, 2: 14 });
      await Promise.all([a.observe(tallA, "a3"), b.observe(tallB, "b3")]);
      await a.observe(a.text, "a4");
      assert.equal(a.text, b.text);
      assert.ok([tallA, tallB].includes(a.text), "the session holds one client's text, not a mixture");
    } finally {
      b.close();
    }
  } finally {
    a.close();
  }
});

test("an artifact of a revision is read with the session's read token, and refused without it", async () => {
  const session = new DocumentSession(socketTo(service));
  try {
    const text = blocks(2);
    const answer = await session.observe(text, "x");
    const body = answer!.observation.bodies[1]!.id;
    const brep = await session.read(1, "brep", body);
    assert.match(brep, /^DBRep_DrawableShape|CASCADE Topology/m);
    const step = await session.read(1, "step");
    assert.match(step, /ISO-10303-21/);
    // The same read with another token is refused.
    const raw = await socketTo(service)();
    const replies: (LogEntry | Reply)[] = [];
    raw.onMessage((m) => replies.push(m));
    raw.send({ t: "read", session: session.session!, cid: "x", token: "not-the-token", rev: 1, what: "brep", body });
    for (let i = 0; i < 100 && !replies.length; i++) await new Promise((r) => setTimeout(r, 10));
    raw.close();
    assert.equal(replies[0]?.t, "refused");
    assert.equal((replies[0] as Extract<Reply, { t: "refused" }>).reason, "token");
  } finally {
    session.close();
  }
});

test("the same messages over HTTPS: open, edit, poll", async () => {
  const post = async (body: Record<string, unknown>, signal: AbortSignal) => {
    const r = await fetch(`${service.url}/v1/session`, { method: "POST", headers: { authorization: `Bearer ${service.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const session = new DocumentSession(httpSession(post, { wait: 2000 }));
  try {
    const first = blocks(2);
    const a = await session.observe(first, "h1");
    assert.deepEqual(sameBuild(a!), sameBuild(await stateless(service, first)));
    const edited = blocks(2, { 1: 9 });
    const b = await session.observe(edited, "h2");
    assert.equal(b?.rev, 2);
    assert.deepEqual(sameBuild(b!), sameBuild(await stateless(service, edited)));
  } finally {
    session.close();
  }
});

// The page's session is a socket, else the same messages over HTTPS (ThreeDEditor.tsx `eitherSession`). With both doors
// unreachable, the HTTPS transport is made with no request and closes at its first send; each dial made another, and the
// editor waited on "Rebuilding" forever instead of falling back to the stateless observe (2026-11-22, a slow link with the
// session's door refused: tests/workbench/browser_cad_realtime_measure.mjs). A close before the service said anything is
// a failed dial, and the observe is refused as unavailable after the attempts.
test("a session whose doors cannot be reached is refused as unavailable, so the editor builds without it", async () => {
  let posts = 0;
  const unreachable = async () => {
    posts++;
    throw new TypeError("Failed to fetch");
  };
  const noSocket: SessionConnect = () => Promise.reject(new Error("no socket at ws://127.0.0.1:9/"));
  const connect: SessionConnect = async () => {
    try {
      return await noSocket();
    } catch {
      return httpSession(unreachable, { wait: 50 })();
    }
  };
  const session = new DocumentSession(connect, { attempts: 3, backoff: [5] });
  try {
    const t0 = Date.now();
    await assert.rejects(session.observe(blocks(1), "u1"), (e: unknown) => e instanceof SessionUnavailable && /could not be reached/.test((e as Error).message));
    assert.ok(Date.now() - t0 < 5000, "refused at once, not after a wait");
    assert.ok(posts >= 3 && posts < 20, `each attempt sent, a bounded number of times (${posts})`);
  } finally {
    session.close();
  }
});

test("a private document is not opened by a service in the cloud", async () => {
  const session = new DocumentSession(socketTo(cloud), { private: true });
  try {
    await assert.rejects(session.observe(blocks(1), "p"), (e: unknown) => e instanceof SessionUnavailable && (e as SessionUnavailable).reason === "private");
  } finally {
    session.close();
  }
  // The same document, not private, opens there.
  const open = new DocumentSession(socketTo(cloud));
  try {
    assert.ok(await open.observe(blocks(1), "q"));
  } finally {
    open.close();
  }
});

test("with prediction on, a number stepped twice is built a third time while the session idles", async () => {
  const health = async () => (await (await fetch(`${service.url}/v1/health`, { headers: { authorization: `Bearer ${service.token}` } })).json()).rebuilds as { built: number; kept: number };
  const idle = () => new Promise((r) => setTimeout(r, 300));
  const stepped = async (predict: boolean, n: number, from: number) => {
    const session = new DocumentSession(socketTo(service), { predict });
    try {
      await session.observe(blocks(n), "p0");
      await session.observe(blocks(n, { 3: from + 1 }), "p1");
      await session.observe(blocks(n, { 3: from + 2 }), "p2");
      await idle();
      const before = await health();
      const third = await session.observe(blocks(n, { 3: from + 3 }), "p3");
      assert.equal(third?.rev, 4);
      await idle();
      const after = await health();
      return { built: after.built - before.built, kept: after.kept - before.kept };
    } finally {
      session.close();
    }
  };
  // On: the third step's text was built while the session idled, so its edit finds it kept; the fourth is guessed meanwhile.
  assert.deepEqual(await stepped(true, 5, 40), { built: 1, kept: 1 });
  // Off (the default): nothing is guessed; the third step is built when it is asked for.
  assert.deepEqual(await stepped(false, 6, 60), { built: 1, kept: 0 });
});

// What the cloud's session object drives (api-worker threed-session-do.ts `service` with `live`): one HTTPS request whose
// answer is lines, each log entry as the build makes it. On a document of independent branches the first body leaves
// the service before the build's end.
test("over HTTPS with stream, each entry is a line as the build makes it, until the build's end", async () => {
  const { branchesSource } = await import("./bench-docs.js");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const { documentOfGraph } = await import("@commandagi/app-3d-design/ui/model/code-source");
  const { serializeDocument } = await import("@commandagi/3d-core/io");
  const text = serializeDocument(documentOfGraph(runCodeSource({ path: "B.3d.tsx", source: branchesSource(6, { join: false }), inputs: {} }).graph));
  const lines = async (body: Record<string, unknown>) => {
    const t0 = performance.now();
    const r = await fetch(`${service.url}/v1/session`, { method: "POST", headers: { authorization: `Bearer ${service.token}`, "content-type": "application/json" }, body: JSON.stringify({ ...body, stream: true }) });
    assert.equal(r.headers.get("content-type"), "application/x-ndjson");
    const got: { m: { t: string; seq?: number; session?: string }; at: number }[] = [];
    const reader = r.body!.getReader(), decoder = new TextDecoder();
    let rest = "";
    for (let x = await reader.read(); !x.done; x = await reader.read()) {
      rest += decoder.decode(x.value, { stream: true });
      for (let i; (i = rest.indexOf("\n")) >= 0; rest = rest.slice(i + 1)) got.push({ m: JSON.parse(rest.slice(0, i)), at: performance.now() - t0 });
    }
    return got;
  };
  const opened = await lines({ messages: [{ t: "open", text }], wait: 20000 });
  const session = (opened.find((x) => x.m.t === "opened")!.m as { session: string }).session;
  const kinds = opened.map((x) => x.m.t);
  assert.deepEqual([kinds[0], kinds.at(-2), kinds.at(-1)], ["opened", "built", "end"]);
  const bodies = opened.filter((x) => x.m.t === "body"), built = opened.find((x) => x.m.t === "built")!;
  assert.equal(bodies.length, 6);
  assert.ok(bodies[0]!.at < built.at * 0.6, `the first body at ${bodies[0]!.at.toFixed(0)} ms, the build's end at ${built.at.toFixed(0)} ms`);
  // An edit and the entries after its own: its revision, then its build's one changed body, then its end.
  const seq = opened.at(-1)!.m.seq!;
  const edited = text.replace('"radius":5,', '"radius":5.5,');
  const at = edited.indexOf('"radius":5.5,');
  const edit = await lines({ session, after: seq, wait: 20000, messages: [{ t: "edit", session, cid: "e1", base: 1, splice: { at: 0, del: text.length, ins: edited }, sha: createHash("sha256").update(edited).digest("hex") }] });
  assert.ok(at > 0);
  assert.deepEqual(edit.map((x) => x.m.t).filter((t) => t !== "resumed"), ["rev", "body", "built", "end"]);
});
