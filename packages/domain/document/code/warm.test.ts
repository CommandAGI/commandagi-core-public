// A LANE OF OPENED DOCUMENTS KEEPS A FRESH WORKER WHILE A PERSON EDITS (docs/code-sandbox.md § in the browser: warm
// QuickJS workers). A pause of LANE_IDLE_MS replaces the worker that ran files (its memory never shrinks) with a fresh
// one, so the next edit pays no start; LANE_WARM_MS after the last run the lane stops it. The background lane stops at
// the pause. The Web Worker is a fake here: Node has none, and what is held is the lane's own bookkeeping.
//
// Run:  cd packages/domain/document && node --import tsx --test code/warm.test.ts
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { CODE_LIMITS } from "./bounds.js";
import { elementsOpenWarm, elementsStepWarm, LANE_IDLE_MS, LANE_WARM_MS, laneSpans, runWarm, warmFailures } from "./warm.js";

type Said = { spans?: number; start?: unknown; id?: number; elements?: { open?: boolean; base?: number[]; moved?: number[] } };
const workers: FakeWorker[] = [];
/** How the next workers behave, one entry each (none: well): `silent` never says it is ready; `dies` fails at its first run. */
const next: ("silent" | "dies")[] = [];
/** A place that loads no `blob:` worker (Node's module loader, a policy without `worker-src blob:`). */
let blobRefused = false;
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  onmessageerror: unknown = null;
  terminated = false;
  readonly kind = next.shift();
  readonly url: string;
  readonly name: string;
  constructor(url: string | URL, options?: { name?: string }) {
    this.url = String(url);
    this.name = options?.name ?? "";
    workers.push(this);
  }
  postMessage(m: Said) {
    const say = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data }));
    if (this.terminated) return;
    if (m.start) {
      if (blobRefused && this.url.startsWith("blob:")) return queueMicrotask(() => this.onerror?.({ message: "Received protocol 'blob:'" }));
      if (this.kind !== "silent") say({ ready: true });
      return;
    }
    // The worker's span ring (quickjs-worker.ts): one run it recorded.
    if (typeof m.spans === "number") return say({ spansOf: m.spans, drain: { source: this.name, origin: 0, on: true, dropped: 0, records: [{ span: "code:run", at: 1, ms: 2, text: "t1" }] } });
    if (this.kind === "dies") return queueMicrotask(() => this.onerror?.({ message: "out of memory" }));
    else if (m.id !== undefined && m.elements?.open) say({ id: m.id, ok: true, elements: { numbers: [] } });
    else if (m.id !== undefined && m.elements) say({ id: m.id, ok: true, elements: { step: { changes: [], before: {}, after: {}, moved: m.elements.moved } } });
    else if (m.id !== undefined) say({ id: m.id, ok: true, graph: { id: "", nodes: {} }, params: {}, logs: [] });
  }
  terminate() {
    this.terminated = true;
  }
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => queueMicrotask(r));
};

test("a lane of opened documents keeps a fresh worker after a pause, until LANE_WARM_MS after its last run", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { Worker: g.Worker, location: g.location, fetch: g.fetch };
  g.Worker = FakeWorker;
  g.location = { href: "http://page.test/" };
  g.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8), text: async () => "// the worker's script" });
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const input = { path: "Part.3d.tsx", source: "", inputs: {} };
    const ran = runWarm(input, "http://page.test/");
    await settle();
    await ran;
    assert.equal(workers.length, 1);
    // The pause: the worker that ran is replaced by a fresh one.
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    assert.equal(workers.length, 2);
    assert.ok(workers[0]!.terminated && !workers[1]!.terminated);
    // A fresh worker that ran nothing stays through further pauses.
    mock.timers.tick(LANE_IDLE_MS * 3);
    await settle();
    assert.equal(workers.length, 2);
    assert.ok(!workers[1]!.terminated);
    // An edit's value trace holds the file open in a lane of its own, and steps it there.
    const held = elementsOpenWarm(input, "http://page.test/");
    await settle();
    assert.deepEqual(await held, { numbers: [] });
    const stepped = elementsStepWarm([1], [2], "http://page.test/");
    await settle();
    assert.deepEqual((await stepped)?.step, { changes: [], before: {}, after: {}, moved: [2] } as never);
    const sessionWorker = workers.pop()!;
    assert.ok(!sessionWorker.terminated);
    // The next edit runs on it, with no start.
    const next = runWarm(input, "http://page.test/");
    await settle();
    await next;
    assert.equal(workers.length, 2);
    // Long after the last run, the lane stops its worker and starts none.
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    mock.timers.tick(LANE_WARM_MS);
    await settle();
    assert.ok(workers.at(-1)!.terminated);
    const alive = workers.filter((w) => !w.terminated).length;
    assert.equal(alive, 0);
    // The background lane stops at the pause.
    const before = workers.length;
    const listed = runWarm(input, "http://page.test/", { background: true });
    await settle();
    await listed;
    assert.equal(workers.length, before + 1);
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    assert.equal(workers.length, before + 1);
    assert.ok(workers.at(-1)!.terminated);
  } finally {
    mock.timers.reset();
    Object.assign(g, saved);
  }
});

/** A page with the fake worker, under mocked timers. */
async function withLanes(body: () => Promise<void>) {
  const g = globalThis as Record<string, unknown>;
  const saved = { Worker: g.Worker, location: g.location, fetch: g.fetch };
  g.Worker = FakeWorker;
  g.location = { href: "http://page.test/" };
  g.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8), text: async () => "// the worker's script" });
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  workers.length = 0;
  next.length = 0;
  blobRefused = false;
  try {
    await body();
  } finally {
    mock.timers.reset();
    Object.assign(g, saved);
  }
}

// The 1970s office (2026-11-22): a lane's fresh worker, started after a pause while the page loaded its 106 placed
// models, never said it was ready, and the next edit waited 60 s for it and was refused ("the code sandbox did not start").
test("an edit never waits on a worker that does not start: the worker that ran answers until its replacement is ready", async () => {
  // Each base is a page of its own (the lanes are kept by base).
  const base = "http://page.test/a/";
  await withLanes(async () => {
    const input = { path: "Office.3d.tsx", source: "", inputs: {} };
    const first = runWarm(input, base);
    await settle();
    await first;
    const ran = workers.at(-1)!;
    // The pause: a replacement starts beside it, and never answers.
    next.push("silent");
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    const spare = workers.at(-1)!;
    assert.notEqual(spare, ran);
    assert.ok(!ran.terminated, "the worker that ran stays until its replacement is ready");
    // The edit runs at once on the worker that ran.
    let answered = false;
    const edit = runWarm(input, base).then(() => (answered = true));
    await settle();
    assert.ok(answered, "the edit did not wait for the replacement");
    await edit;
    // The replacement's start bound passes: it is dropped, with why, and the lane keeps its worker.
    const failed = warmFailures.start;
    mock.timers.tick(CODE_LIMITS.startTimeoutMs);
    await settle();
    assert.ok(spare.terminated);
    assert.equal(warmFailures.start, failed + 1);
    assert.match(warmFailures.why.at(-1)!.why, /no answer within 60 s/);
    assert.ok(!ran.terminated);
  });
});

test("a job whose worker does not start, or dies under it, runs once more on a fresh worker; twice is said", async () => {
  const base = "http://page.test/b/";
  await withLanes(async () => {
    const input = { path: "Office.3d.tsx", source: "", inputs: {} };
    // A worker that never starts: after its bound the job goes to a fresh one, and runs.
    next.push("silent");
    const retried = warmFailures.retried;
    const ran = runWarm(input, base);
    await settle();
    mock.timers.tick(CODE_LIMITS.startTimeoutMs);
    await settle();
    assert.deepEqual((await ran).graph, { id: "", nodes: {} });
    assert.equal(warmFailures.retried, retried + 1);
  });
  await withLanes(async () => {
    const input = { path: "Office.3d.tsx", source: "", inputs: {} };
    const at = "http://page.test/c/";
    // A worker that dies under a run: the run goes to a fresh worker, and the failure is recorded with its words.
    next.push("dies");
    const ran = runWarm(input, at);
    await settle();
    assert.deepEqual((await ran).graph, { id: "", nodes: {} });
    assert.match(warmFailures.why.at(-1)!.why, /out of memory/);
    // Twice: the job is told why, and is not run a third time.
    next.push("dies", "dies");
    const twice = runWarm(input, `${at}twice/`);
    await settle();
    await assert.rejects(twice, /the code sandbox failed: out of memory/);
  });
});

// The 1970s office (2026-11-23): the page's connections to the host were held by its placed models' reads, and a fresh
// worker that asked the host for its script did not start within 60 s. The script is read once and kept.
test("a worker after the first starts from the script kept in the page: no request, so busy connections do not hold it", async () => {
  const base = "http://page.test/e/";
  await withLanes(async () => {
    const g = globalThis as Record<string, unknown>;
    const input = { path: "Office.3d.tsx", source: "", inputs: {} };
    const first = runWarm(input, base);
    await settle();
    await first;
    assert.match(workers[0]!.url, /code\/quickjs-worker\.js$/, "the page's first worker is the host's script");
    // Every request from now on waits forever: the page's connections are held.
    let asked = 0;
    g.fetch = () => {
      asked++;
      return new Promise(() => {});
    };
    // The pause: its replacement starts from the kept script, at once.
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    const fresh = workers.at(-1)!;
    assert.match(fresh.url, /^blob:/, `the replacement starts from the kept script (${fresh.url})`);
    assert.ok(workers[0]!.terminated, "and took the place of the one that ran");
    let answered = false;
    const edit = runWarm(input, base).then(() => (answered = true));
    await settle();
    assert.ok(answered, "the edit ran on it");
    await edit;
    assert.equal(asked, 0, "no request was made");
  });
});

// document-surfaces-dom.test.mjs (2026-11-24): in Node a worker cannot load a `blob:` URL, and every worker after the
// first failed to start from the kept script: "the code sandbox did not start". A browser policy without
// `worker-src blob:` refuses it the same way.
test("a worker the kept script cannot start starts from the host's script, and the page keeps to the host's after", async () => {
  const base = "http://page.test/f/";
  await withLanes(async () => {
    blobRefused = true;
    const input = { path: "dgs10.script.tsx", source: "", inputs: {} };
    const first = runWarm(input, base);
    await settle();
    await first;
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    const urls = workers.map((w) => w.url);
    assert.ok(urls.some((u) => u.startsWith("blob:")), `the replacement tried the kept script (${urls})`);
    const fresh = workers.at(-1)!;
    assert.match(fresh.url, /code\/quickjs-worker\.js$/, `and started again from the host's (${urls})`);
    let answered = false;
    const edit = runWarm(input, base).then(() => (answered = true));
    await settle();
    assert.ok(answered, "the edit ran on it");
    await edit;
    const seen = workers.length;
    mock.timers.tick(LANE_IDLE_MS);
    await settle();
    assert.ok(workers.slice(seen).every((w) => !w.url.startsWith("blob:")), "no later worker tries the kept script");
    assert.deepEqual(warmFailures.why.filter((f) => /blob/.test(f.why)), [], "the kept script's refusal is not a failure of the sandbox");
  });
});

// THE LANES' SPANS (docs/code-sandbox.md § the lanes' spans): the page's span reader takes each lane's ring through its
// worker, named by the lane.
test("each code lane with a worker gives its span ring to the page's reader", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { Worker: g.Worker, location: g.location, fetch: g.fetch };
  g.Worker = FakeWorker;
  g.location = { href: "http://page.test/" };
  g.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8), text: async () => "// the worker's script" });
  try {
    const base = "http://spans.test/";
    const ran = runWarm({ path: "Part.3d.tsx", source: "", inputs: {} }, base);
    await settle();
    await ran;
    const held = elementsOpenWarm({ path: "Part.3d.tsx", source: "", inputs: {} }, base);
    await settle();
    await held;
    const drains = await laneSpans({ waitMs: 1000 });
    assert.deepEqual(drains.map((d) => d.source).sort(), ["code open 1", "code value trace"]);
    assert.deepEqual(drains[0]!.records.map((r) => r.span), ["code:run"]);
    assert.equal((globalThis as { __COMMANDAGI_CODE_LANES?: { spans?: unknown } }).__COMMANDAGI_CODE_LANES?.spans, laneSpans);
  } finally {
    Object.assign(g, saved);
  }
});

// THE VALUE TRACE'S LANE HOLDS FILES OPEN (docs/code-sandbox.md § the session opened ahead): a fresh worker would lose
// them, so a pause keeps its worker, and the first edit after it finds the file open.
test("the value trace's lane keeps its worker through a pause, until LANE_WARM_MS after its last job", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { Worker: g.Worker, location: g.location, fetch: g.fetch };
  g.Worker = FakeWorker;
  g.location = { href: "http://page.test/" };
  g.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8), text: async () => "// the worker's script" });
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const base = "http://holds.test/";
    const before = workers.length;
    const held = elementsOpenWarm({ path: "Part.3d.tsx", source: "", inputs: {} }, base, true);
    await settle();
    await held;
    const lane = workers.slice(before);
    assert.equal(lane.length, 1);
    mock.timers.tick(LANE_IDLE_MS * 4);
    await settle();
    assert.equal(workers.length, before + 1, "no fresh worker took its place");
    assert.ok(!lane[0]!.terminated, "the worker that holds the file stays");
    mock.timers.tick(LANE_WARM_MS);
    await settle();
    assert.ok(lane[0]!.terminated, "stopped once no edit came for LANE_WARM_MS");
  } finally {
    mock.timers.reset();
    Object.assign(g, saved);
  }
});

// A RUN ITS CALLER STOPS (docs/code-sandbox.md § the check after the build): one still queued leaves the queue; one the
// worker holds stops with its worker, and the jobs held behind it run on a fresh one.
test("a run its caller stops leaves the queue, or stops with its worker while the jobs behind it run on a fresh one", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { Worker: g.Worker, location: g.location, fetch: g.fetch };
  // Workers that answer a run only when told.
  const answers: (() => void)[] = [];
  class Slow extends FakeWorker {
    override postMessage(m: Said) {
      if (m.start || this.terminated) return super.postMessage(m);
      answers.push(() => super.postMessage(m));
    }
  }
  g.Worker = Slow;
  g.location = { href: "http://page.test/" };
  g.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8), text: async () => "// the worker's script" });
  try {
    const base = "http://stop.test/";
    const first = new AbortController(), queued = new AbortController();
    const before = workers.length;
    const a = runWarm({ path: "a.3d.tsx", source: "", inputs: {} }, base, { signal: first.signal });
    const b = runWarm({ path: "b.3d.tsx", source: "", inputs: {} }, base);
    await settle();
    first.abort();
    await assert.rejects(a, (e: Error) => e.name === "AbortError");
    assert.ok(workers[before]!.terminated, "the worker that held it stopped");
    await settle();
    assert.equal(workers.length, before + 2, "a fresh worker took the jobs behind it");
    answers.splice(0).forEach((f) => f());
    await settle();
    assert.ok(await b, "the job held behind it ran on the fresh worker");
    const c = runWarm({ path: "c.3d.tsx", source: "", inputs: {} }, base, { signal: queued.signal });
    queued.abort();
    await assert.rejects(c, (e: Error) => e.name === "AbortError");
  } finally {
    Object.assign(g, saved);
  }
});
