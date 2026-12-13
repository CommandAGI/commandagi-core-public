// The page's sandbox under a page load: every file on a folder's search path asks for a run at once.
// A fake Worker stands at the edge Node has no Web Worker for. It models what the browser does to many workers at
// once: they share the processor, so each one loads (and runs) more slowly the more are alive.
// Run:  cd packages/domain/document && node --import tsx --test code/client.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInWorker } from "./client.js";

// A world whose worker misses its start is missing from the page until the page reloads. 175 workers loading together
// (2026-10-10: an example of 31 worlds, its definitions and dashboards) each loaded more slowly than the start bound.
test("a folder of 175 files on a busy machine: every file answers, those that missed their start in a second try", async () => {
  const TICK = 5, LOAD = 10, START = 1000;
  const alive = new Set<FakeWorker>();
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    loading = LOAD;
    asked = false;
    constructor() { alive.add(this); }
    postMessage() { this.asked = true; }
    terminate() { alive.delete(this); }
    step(cpu: number) {
      if (this.loading > 0) this.loading -= cpu;
      else if (this.asked) { this.asked = false; this.onmessage?.({ data: { started: true } }); this.onmessage?.({ data: { ok: true, graph: { nodes: [] }, params: {} } }); }
    }
  }
  const cpu = setInterval(() => { for (const w of [...alive]) w.step(TICK / alive.size); }, TICK);
  const g = globalThis as Record<string, unknown>;
  const before = { Worker: g.Worker, location: g.location };
  g.Worker = FakeWorker;
  g.location = { href: "https://example.test/" };
  try {
    const files = Array.from({ length: 175 }, (_, i) => `worlds/w${i}/world.py`);
    const answers = await Promise.all(files.map((path) => runInWorker({ path, source: "" } as never, { base: "https://example.test/", startTimeoutMs: START, pythonTimeoutMs: 300 }).then(() => "ok", (e: Error) => e.message)));
    assert.deepEqual(answers.filter((a) => a !== "ok"), []);
  } finally {
    clearInterval(cpu);
    Object.assign(g, before);
  }
});

test("a page that asks for many runs at once gets every file's answer, and a file that runs forever is still stopped", async () => {
  // Together, the workers take longer to load than a run's limit; each run itself is short.
  const TICK = 5, LOAD = 30, RUN = 5, LIMIT = 300;
  const alive = new Set<FakeWorker>();
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    loading = LOAD;
    running: number | null = null;
    asked = false;
    constructor(_url: URL, readonly o: { name: string }) { alive.add(this); }
    postMessage() { this.asked = true; }
    terminate() { alive.delete(this); }
    step(cpu: number) {
      if (this.loading > 0) this.loading -= cpu;
      else if (this.asked && this.running === null) {
        this.running = this.o.name.includes("forever") ? Infinity : RUN;
        this.onmessage?.({ data: { started: true } });
      } else if (this.running !== null && (this.running -= cpu) <= 0) this.onmessage?.({ data: { ok: true, graph: { nodes: [] }, params: {} } });
    }
  }
  // Processor sharing: each tick's CPU time is split among the workers alive.
  const cpu = setInterval(() => { for (const w of [...alive]) w.step(TICK / alive.size); }, TICK);
  const g = globalThis as Record<string, unknown>;
  const before = { Worker: g.Worker, location: g.location };
  g.Worker = FakeWorker;
  g.location = { href: "https://example.test/" };
  const run = (path: string) => runInWorker({ path, source: "" } as never, { base: "https://example.test/", pythonTimeoutMs: LIMIT }).then(() => "ok", (e: Error) => e.message);
  try {
    const files = Array.from({ length: 40 }, (_, i) => `worlds/w${i}/world.py`);
    const forever = run("worlds/forever/world.py"), runs = files.map(run);
    assert.deepEqual(await Promise.all(runs), files.map(() => "ok"));
    assert.match(await forever, /ran longer than \d+ s and was stopped/);
    assert.equal(alive.size, 0);
  } finally {
    clearInterval(cpu);
    Object.assign(g, before);
  }
});

// What only a list shows runs in the background (2026-11-07): the exocortex helmet's open started 407 workers in its
// first 12 s for cloud://home/user-commandagi/global's definitions and dashboards, and read its own files only at 11.7 s.
test("a document opened while a folder's catalogs run in the background answers first; the background holds a quarter of the processors", async () => {
  const TICK = 5, LOAD = 20, RUN = 5;
  const alive = new Set<FakeWorker>();
  let mostBackground = 0;
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    loading = LOAD;
    running: number | null = null;
    asked = false;
    constructor(_url: URL, readonly o: { name: string }) {
      alive.add(this);
      mostBackground = Math.max(mostBackground, [...alive].filter((w) => w.o.name.includes("/devices/")).length);
    }
    postMessage() { this.asked = true; }
    terminate() { alive.delete(this); }
    step(cpu: number) {
      if (this.loading > 0) this.loading -= cpu;
      else if (this.asked && this.running === null) {
        this.running = RUN;
        this.onmessage?.({ data: { started: true } });
      } else if (this.running !== null && (this.running -= cpu) <= 0) this.onmessage?.({ data: { ok: true, graph: { nodes: [] }, params: {} } });
    }
  }
  const cpu = setInterval(() => { for (const w of [...alive]) w.step(TICK / alive.size); }, TICK);
  const g = globalThis as Record<string, unknown>;
  const before = { Worker: g.Worker, location: g.location };
  g.Worker = FakeWorker;
  g.location = { href: "https://example.test/" };
  const done: string[] = [];
  const run = (path: string, background: boolean) =>
    runInWorker({ path, source: "" } as never, { base: "https://example.test/", background }).then(() => void done.push(path));
  try {
    const catalog = Array.from({ length: 192 }, (_, i) => run(`devices/d${i}/definition.py`, true));
    const opened = run("cad/Helmet.3d.py", false);
    await Promise.all([opened, ...catalog]);
    const quarter = Math.max(1, Math.floor(Math.max(2, navigator.hardwareConcurrency ?? 4) / 4));
    assert.ok(mostBackground <= quarter, `${mostBackground} background workers at once (a quarter: ${quarter})`);
    assert.ok(done.indexOf("cad/Helmet.3d.py") <= quarter, `the opened document answered ${done.indexOf("cad/Helmet.3d.py") + 1}th`);
    assert.equal(done.length, 193);
  } finally {
    clearInterval(cpu);
    Object.assign(g, before);
  }
});

// The warm workers: a fake Worker again, and the page's two fetches answered here.
function warmPage(answer: (worker: { post: (m: unknown) => void; url: string }, m: { start?: unknown; id?: number; input?: { path: string } }) => void) {
  const made: string[] = [];
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    url: string;
    constructor(url: URL) { this.url = String(url); made.push(this.url); }
    post = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data }));
    postMessage(m: never) { answer(this, m); }
    terminate() {}
  }
  const g = globalThis as Record<string, unknown>, before = { Worker: g.Worker, location: g.location, fetch: g.fetch };
  g.Worker = FakeWorker;
  g.location = { href: "https://example.test/" };
  g.fetch = async () => new Response("x");
  return { made, restore: () => Object.assign(g, before) };
}
let page = 0;
const base = () => `https://example.test/page${++page}/`;

test("a file's own failure is its answer: no other sandbox is started for it", async () => {
  const p = warmPage((w, m) => m.start ? w.post({ ready: true }) : w.post({ id: m.id, ok: false, error: "no such part", logs: [] }));
  try {
    await assert.rejects(runInWorker({ path: "a.task.tsx", source: "" } as never, { base: base() }), /^Error: no such part$/);
    assert.deepEqual(p.made.map((u) => u.split("/").pop()), ["quickjs-worker.js"]);
  } finally { p.restore(); }
});

test("a worker that does not start says so, and the next file starts one again", async () => {
  let starts = 0;
  const p = warmPage((w, m) => { if (m.start) w.post(++starts === 1 ? { ready: false, error: "no memory" } : { ready: true }); else w.post({ id: m.id, ok: true, graph: { nodes: {} }, logs: [] }); });
  try {
    const at = base();
    await assert.rejects(runInWorker({ path: "a.tsx", source: "" } as never, { base: at }), /the code sandbox did not start: no memory/);
    assert.ok(await runInWorker({ path: "a.tsx", source: "" } as never, { base: at }));
    assert.ok(p.made.every((u) => u.endsWith("quickjs-worker.js")));
  } finally { p.restore(); }
});

test("what only a list shows waits in its own lane and does not delay an opened file", async () => {
  const held: (() => void)[] = [];
  const p = warmPage((w, m) => {
    if (m.start) return w.post({ ready: true });
    const done = () => w.post({ id: m.id, ok: true, graph: { nodes: {} }, logs: [] });
    if (m.input!.path.startsWith("list")) held.push(done); else done();
  });
  try {
    const at = base(), listed = runInWorker({ path: "list.tsx", source: "" } as never, { base: at, background: true });
    await runInWorker({ path: "open.tsx", source: "" } as never, { base: at });
    while (!held.length) await new Promise((r) => setTimeout(r, 1));
    held[0]!();
    await listed;
  } finally { p.restore(); }
});

test("a file that never answers fails alone: the files held behind it run in a new worker", async () => {
  const realTimeout = globalThis.setTimeout;
  const fire: (() => void)[] = [];
  (globalThis as { setTimeout: unknown }).setTimeout = (f: () => void, ms: number) => (ms >= 10_000 ? (fire.push(f), 0) : realTimeout(f, ms));
  let workers = 0;
  const p = warmPage((w, m) => {
    if (m.start) { workers++; return w.post({ ready: true }); }
    if (workers === 1) return; // the first worker hangs on its first file and holds the next
    w.post({ id: m.id, ok: true, graph: { nodes: {} }, logs: [] });
  });
  try {
    const at = base();
    const stuck = runInWorker({ path: "stuck.tsx", source: "" } as never, { base: at, background: true }).then(() => "answered", (e: Error) => e.message);
    const behind = runInWorker({ path: "behind.tsx", source: "" } as never, { base: at, background: true }).then(() => "answered", (e: Error) => e.message);
    while (!fire.length || workers < 1) await new Promise((r) => realTimeout(r, 1));
    await new Promise((r) => realTimeout(r, 5));
    fire.at(-1)!();
    assert.equal(await stuck, "ran longer than 10 s and was stopped");
    assert.equal(await behind, "answered");
    assert.equal(workers, 2);
  } finally { globalThis.setTimeout = realTimeout; p.restore(); }
});
