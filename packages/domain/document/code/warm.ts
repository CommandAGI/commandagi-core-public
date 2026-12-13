// THE PAGE'S WARM CODE WORKERS — the lanes that run `.ts` / `.tsx` / `.js` / `.jsx` files (`./quickjs-worker.ts`).
//
// These are the only place such a file runs, so nothing a file does can send it to another sandbox: its own failure (a
// throw, a bound) is the run's answer. A worker that does not start fails the files waiting for it, and the next file
// starts one again.

import { CODE_LIMITS, type CodeRunInput, type CodeRunOutput } from "./bounds.js";
import { CodeRunError } from "./quickjs-limits.js";
import type { ElementStep } from "./declare.js";
import type { FileNumber } from "./file-numbers.js";
import { spans, type SpanDrain } from "../../world/spans.js";
import { againOnDrop } from "../../world/read-retry.js";

/**
 * A page's bounds. The clock moves in a browser, so time holds the work, as the fresh worker's limit did; the memory is
 * this tab's own. The cloud's smaller ones exist because a Cloudflare Worker has 128 MB and a stopped clock.
 */
export const PAGE_QUICKJS_BOUNDS = {
  /** For the file's run, and for each probe run of a trace. */
  timeoutMs: CODE_LIMITS.timeoutMs,
  memoryBytes: 1024 * 1024 * 1024,
  maxChecks: Number.MAX_SAFE_INTEGER,
  maxNativeUnits: 32_768,
} as const;

/** How long a trace may take (`./trace.ts`). Closing the editor stops it sooner. */
export const PAGE_TRACE_MS = 600_000;

/** What a page says of a failed run: the words of the file's own error, not the sandbox's framing of it. */
export function pageRunFailure(path: string, e: unknown): { error: string; machinery?: true } {
  if (e instanceof CodeRunError) {
    if (e.stopped) return { error: `ran longer than ${Math.round(CODE_LIMITS.timeoutMs / 1000)} s and was stopped` };
    return { error: e.message.startsWith(`${path}: `) ? e.message.slice(path.length + 2) : e.message, ...(e.machinery ? { machinery: true as const } : {}) };
  }
  return { error: `the code sandbox failed while it ran ${path}: ${e instanceof Error ? e.message : String(e)}`, machinery: true };
}

/**
 * Failures of the sandbox itself on this page, for the events pane and the measurements: how many of each kind, how many
 * jobs were run again on a fresh worker, how many runs their caller stopped with their worker (`stopped`), and why each
 * failure happened (the last 32).
 */
export const warmFailures = { start: 0, run: 0, retried: 0, stopped: 0, why: [] as { at: number; lane: string; kind: "start" | "run"; why: string }[] };
function failure(lane: string, kind: "start" | "run", why: string) {
  warmFailures[kind]++;
  warmFailures.why.push({ at: Date.now(), lane, kind, why });
  if (warmFailures.why.length > 32) warmFailures.why.shift();
  console.warn(`the code sandbox ${kind === "start" ? "did not start" : "failed"} (${lane}): ${why}`);
}

/**
 * A file's run, or (`elements`) a message of the file held open for its edits' value traces (`./quickjs.ts`
 * openQuickJSElements): `{ open: true }` with the file, or `{ base, moved }`; its answer is the worker's `elements`.
 * `again`: the job waited on a worker that did not start or died, and is being run again on a fresh one (once).
 */
type Job = { id?: number; input?: CodeRunInput; elements?: Record<string, unknown>; resolve: (o: unknown) => void; reject: (e: Error) => void; again?: true };
export interface WarmOptions {
  /** A file only a list shows: its own lane, so it never delays an opened document. */
  background?: boolean;
  /**
   * Stops the run: one still waiting leaves the queue; one the worker holds stops with its worker, which a fresh one
   * replaces (QuickJS runs a file to its end, and a worker takes no message while it runs), the jobs held behind it
   * going to the fresh one. Rejected with an `AbortError`.
   */
  signal?: AbortSignal;
}

/** Why a run stopped because its caller no longer wanted it. */
export const aborted = () => Object.assign(new Error("the run was stopped: a newer one replaces it"), { name: "AbortError" });
type Assets = { wasm: ArrayBuffer; context: string };

/**
 * What the page's code sandboxes start from, read once for the page: the shell's `code/documents.js` and an app's
 * bundle (the 3D app) each carry a copy of this module, and each read QuickJS (0.8 MB) for itself. On a cold link to a
 * part, on a 1.6 Mbit/s line, the 3D app's second read cost 5 s after the shell's (2026-11-24,
 * tests/workbench/browser_shipped_designs_cold.mjs). Kept on the page's global, by base. A worker is sent a copy of
 * the module's bytes (`slice`), so one read serves them all.
 */
const kept = ((globalThis as { __COMMANDAGI_CODE_ASSETS?: Map<string, Promise<Assets>> }).__COMMANDAGI_CODE_ASSETS ??= new Map());
export function assetsAt(base: string): Promise<Assets> {
  const at = (f: string) => fetch(new URL(`code/${f}`, new URL(base, location.href))).then((r) => {
    if (!r.ok) throw new Error(`code/${f}: ${r.status}`);
    return r;
  });
  let assets = kept.get(base);
  if (!assets) {
    // Each read whole (its body too) asked again when the network drops it (../../world/read-retry.js againOnDrop).
    const read: Promise<Assets> = Promise.all([againOnDrop(() => at("quickjs.wasm").then((r) => r.arrayBuffer())), againOnDrop(() => at("quickjs-context.js").then((r) => r.text()))]).then(([wasm, context]) => ({ wasm, context }));
    kept.set(base, read);
    read.catch(() => { if (kept.get(base) === read) kept.delete(base); });
    assets = read;
  }
  return assets;
}

/**
 * The worker's script, kept in this page as a Blob URL once it was read: every worker after the first starts from it,
 * with no request. On the 1970s office the page's connections to the host were held by its placed models' reads for
 * minutes, a fetch of the script took 28 to 39 s, and no worker that asked the host for it started within its 60 s bound
 * (docs/research/3d-performance.md § the office's code sandbox, and an edit of a computed number). A worker from a Blob
 * URL carries the page's policy (`worker-src blob:`), not the script's own `connect-src 'none'`: `lockDown` takes every
 * network door off its global before any message is read, and a file runs only inside QuickJS, whose one host function
 * is the work meter.
 */
type KeptScript = { base: string; url: string | null; reading: Promise<void> };
// On the page's global as the assets are (`assetsAt`): every copy of this module starts its workers from one read.
const scripts = globalThis as { __COMMANDAGI_CODE_SCRIPT?: KeptScript | null };
function keepScript(base: string): void {
  const script = scripts.__COMMANDAGI_CODE_SCRIPT ?? null;
  if (script?.base === base || typeof URL.createObjectURL !== "function" || typeof Blob === "undefined") return;
  const kept: KeptScript = { base, url: null, reading: Promise.resolve() };
  scripts.__COMMANDAGI_CODE_SCRIPT = kept;
  kept.reading = againOnDrop(() => fetch(new URL("code/quickjs-worker.js", new URL(base, location.href))).then((r) => (r.ok ? r.text() : null)))
    .then((text) => {
      if (text) kept.url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
      else if (scripts.__COMMANDAGI_CODE_SCRIPT === kept) scripts.__COMMANDAGI_CODE_SCRIPT = null;
    })
    .catch(() => {
      if (scripts.__COMMANDAGI_CODE_SCRIPT === kept) scripts.__COMMANDAGI_CODE_SCRIPT = null;
    });
}

/** Where a worker starts from: the kept script (no request), else the script on the host (the page's first worker). */
export function workerUrl(base: string): string | URL {
  keepScript(base);
  const script = scripts.__COMMANDAGI_CODE_SCRIPT;
  return (script?.base === base && script.url) || new URL("code/quickjs-worker.js", new URL(base, location.href));
}

/**
 * A worker the kept script could not start (a place that loads no `blob:` worker: a policy without `worker-src blob:`,
 * Node's module loader): this page starts every later worker from the host's script, and asks for it no more.
 */
function keptRefused(base: string, url: string | URL): boolean {
  const script = scripts.__COMMANDAGI_CODE_SCRIPT;
  if (script?.base !== base || !script.url || String(url) !== script.url) return false;
  URL.revokeObjectURL(script.url);
  scripts.__COMMANDAGI_CODE_SCRIPT = { base, url: null, reading: Promise.resolve() };
  return true;
}

/**
 * Files a worker holds at once. A file's answer must cross the page's main thread, and a busy page (measured in Chrome:
 * about 100 ms a turn in the tab in front) would otherwise set the pace of a run that takes 6 ms.
 */
const HELD = 8;

/** A worker being started: it answers `ready`, or its start fails (`fail`) at the start bound. */
type Starting = { worker: Worker; timer: ReturnType<typeof setTimeout> | undefined };

class Lane {
  private worker: Worker | null = null;
  private ready = false;
  /**
   * The fresh worker that replaces one that ran files, started while that one still answers: the lane swaps to it once
   * it is ready and nothing is held, so an edit never waits on a worker that is starting (or never starts).
   */
  private spare: (Starting & { ready: boolean }) | null = null;
  private readonly held: Job[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private ids = 0;
  private readonly queue: Job[] = [];
  /** Whether this worker ran a file (its memory grew), and when this lane last answered one. */
  private ranSinceBoot = false;
  private lastRun = 0;
  /**
   * `holds`: the lane's worker holds files open (the value trace's lane): a fresh worker would lose them, so it is kept
   * through pauses until LANE_WARM_MS after its last job, then stopped.
   */
  constructor(private readonly base: string, private readonly name: string, private readonly background = false, private readonly holds = false) {}
  get load() { return this.queue.length + this.held.length; }

  /** The span rings asked of this lane's worker, by number: their answer (`drain`), or null when it is gone. */
  private readonly drains = new Map<number, { worker: Worker; done: (d: SpanDrain | null) => void }>();
  private drained(worker: Worker, n: number, d: SpanDrain | null) {
    const asked = this.drains.get(n);
    if (!asked || asked.worker !== worker) return;
    this.drains.delete(n);
    asked.done(d);
  }

  /**
   * This lane's worker's span ring, taken (`spans.js` drain), or null: no worker, or none answered within `waitMs` (a
   * run in hand holds its thread). `on` turns its recorder on or off after the take.
   */
  spans(n: number, on: boolean | undefined, waitMs: number): Promise<SpanDrain | null> {
    const worker = this.worker;
    if (!worker || !this.ready) return Promise.resolve(null);
    return new Promise((resolve) => {
      const late = setTimeout(() => {
        this.drains.delete(n);
        resolve(null);
      }, waitMs);
      (late as { unref?: () => void }).unref?.();
      this.drains.set(n, { worker, done: (d) => { clearTimeout(late); resolve(d); } });
      worker.postMessage({ spans: n, ...(typeof on === "boolean" ? { on } : {}) });
    });
  }

  run(input: CodeRunInput | undefined, elements?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    clearTimeout(this.idle);
    if (signal?.aborted) return Promise.reject(aborted());
    return new Promise((resolve, reject) => {
      const job: Job = { ...(input ? { input } : {}), ...(elements ? { elements } : {}), resolve, reject };
      if (signal) {
        const stop = () => this.cancel(job);
        signal.addEventListener("abort", stop, { once: true });
        job.resolve = (o) => (signal.removeEventListener("abort", stop), resolve(o));
        job.reject = (e) => (signal.removeEventListener("abort", stop), reject(e));
      }
      this.queue.push(job);
      this.pump();
    });
  }

  /** A job its caller stopped: out of the queue, or (held by the worker) stopped with its worker. */
  private cancel(job: Job) {
    const queued = this.queue.indexOf(job);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      return job.reject(aborted());
    }
    const held = this.held.indexOf(job);
    if (held < 0) return;
    this.held.splice(held, 1);
    job.reject(aborted());
    // The worker runs in order: the jobs held with it have not run, or run again on the fresh one.
    this.queue.unshift(...this.held.splice(0));
    this.stop();
    warmFailures.stopped++;
    this.pump();
  }

  private stop() {
    clearTimeout(this.timer);
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
  }

  private dropSpare() {
    if (!this.spare) return;
    clearTimeout(this.spare.timer);
    this.spare.worker.terminate();
    this.spare = null;
  }

  /**
   * A job that met a sandbox failure (a worker that did not start, or that died under it) runs once more on a fresh
   * worker; one that met it twice is told why. → whether it goes again.
   */
  private again(job: Job, why: string): boolean {
    if (job.again) {
      job.reject(new Error(why));
      return false;
    }
    job.again = true;
    warmFailures.retried++;
    return true;
  }

  /** The worker did not start: every file waiting for it, none of it having run, goes once more to a fresh worker. */
  private notStarted(why: string) {
    this.stop();
    failure(this.name, "start", why);
    const waiting = [...this.held.splice(0), ...this.queue.splice(0)];
    this.queue.push(...waiting.filter((job) => this.again(job, `the code sandbox did not start: ${why}`)));
    this.pump();
  }

  /**
   * The run in hand ended without an answer. A worker that failed under it (`machinery`) is the sandbox's failure: the
   * run goes once more to a fresh worker. A run past its bound is the file's own. The worker runs in order, so the files
   * held behind it have not started: they go first to a new worker.
   */
  private lost(message: string, machinery = false) {
    const job = this.held.shift();
    this.queue.unshift(...this.held.splice(0));
    this.stop();
    if (machinery) failure(this.name, "run", message);
    if (job && machinery) {
      if (this.again(job, message)) this.queue.unshift(job);
    } else job?.reject(new Error(message));
    this.pump();
  }

  /** Start a worker: `onReady` when it answers it is ready, `onFail` with why when it does not within the start bound. */
  private start(onReady: () => void, onFail: (why: string) => void, onAnswer: (d: Answer) => void): Starting | null {
    let worker: Worker;
    const url = workerUrl(this.base);
    try {
      worker = new Worker(url, { type: "module", name: `code ${this.name}` });
    } catch (e) {
      if (keptRefused(this.base, url)) return this.start(onReady, onFail, onAnswer);
      onFail(e instanceof Error ? e.message : String(e));
      return null;
    }
    let ready = false;
    const starting: Starting = { worker, timer: undefined };
    const fail = (why: string, loading = false) => {
      if (ready) return;
      ready = true;
      clearTimeout(starting.timer);
      // The kept script did not load where the host's may: start again from the host's, as this same start. (A
      // worker that loaded and is slow to answer is not the script's failure.)
      if (loading && keptRefused(this.base, url)) {
        worker.terminate();
        const again = this.start(onReady, onFail, onAnswer);
        if (!again) return;
        if (this.worker === worker) (this.worker = again.worker), (this.timer = again.timer);
        if (this.spare?.worker === worker) (this.spare.worker = again.worker), (this.spare.timer = again.timer);
        starting.worker = again.worker;
        starting.timer = again.timer;
        return;
      }
      onFail(why);
    };
    starting.timer = setTimeout(() => fail(`no answer within ${Math.round(CODE_LIMITS.startTimeoutMs / 1000)} s`), CODE_LIMITS.startTimeoutMs);
    worker.onmessage = (e: MessageEvent) => {
      const d = e.data as Answer;
      if (d?.spansOf !== undefined) return this.drained(worker, d.spansOf, d.drain ?? null);
      if (d?.ready === undefined) return onAnswer(d);
      if (!d.ready) return fail(d.error ?? "it gave no reason");
      if (ready) return;
      ready = true;
      clearTimeout(starting.timer);
      // A page that records spans has its lanes record them too.
      if (spans.on) worker.postMessage({ spans: 0, on: true });
      onReady();
    };
    worker.onerror = (e) => {
      if (!ready) fail(e.message || "the worker failed to load", true);
      else if (this.worker === worker) this.lost(`the code sandbox failed${e.message ? `: ${e.message}` : ""}`, true);
      else if (this.spare?.worker === worker) this.dropSpare();
    };
    worker.onmessageerror = () => {
      if (this.worker === worker) this.lost("the sandbox's answer could not be read", true);
    };
    assetsAt(this.base).then(
      (a) => worker.postMessage({ start: { wasm: a.wasm.slice(0), context: a.context } }),
      (e) => fail(e instanceof Error ? e.message : String(e)),
    );
    return starting;
  }

  private boot() {
    this.ranSinceBoot = false;
    // A spare already started takes the place of a new worker.
    if (this.spare) {
      const spare = this.spare;
      this.spare = null;
      this.worker = spare.worker;
      if (spare.ready) {
        this.ready = true;
        return this.pump();
      }
      // Its start bound runs on; its ready or its failure is the lane's now.
      this.timer = spare.timer;
      return;
    }
    let started: Starting | null = null;
    started = this.start(
      () => {
        if (this.worker !== started?.worker) return;
        this.timer = undefined;
        this.ready = true;
        this.pump();
      },
      (why) => {
        if (started && this.worker !== started.worker) return;
        this.notStarted(why);
      },
      (d) => {
        if (this.worker === started?.worker) this.answer(d);
      },
    );
    if (!started) return;
    this.worker = started.worker;
    this.timer = started.timer;
  }

  /** Start a fresh worker beside the one that ran files; the lane swaps to it when it is ready and nothing is held. */
  private refresh() {
    if (this.spare) return;
    let made: Starting | null = null;
    made = this.start(
      () => {
        if (!this.spare || this.spare.worker !== made?.worker) {
          // The lane took it in place of its own (`boot`): it is the lane's worker now.
          if (this.worker === made?.worker) {
            this.timer = undefined;
            this.ready = true;
            this.pump();
          }
          return;
        }
        this.spare.ready = true;
        this.swap();
      },
      (why) => {
        if (this.spare?.worker === made?.worker) {
          // The worker that answers stays; a later pause tries again.
          this.spare = null;
          made?.worker.terminate();
          failure(this.name, "start", why);
          this.idle = setTimeout(() => this.rest(), LANE_IDLE_MS);
          (this.idle as { unref?: () => void }).unref?.();
        } else if (this.worker === made?.worker) this.notStarted(why);
      },
      (d) => {
        if (this.worker === made?.worker) this.answer(d);
      },
    );
    if (made) this.spare = { ...made, ready: false };
  }

  /** The spare is ready and the worker in place holds nothing: the spare takes its place. */
  private swap() {
    if (!this.spare?.ready || this.held.length || !this.worker) return;
    const spare = this.spare;
    this.spare = null;
    this.worker.terminate();
    this.worker = spare.worker;
    this.ready = true;
    this.ranSinceBoot = false;
    this.pump();
  }

  /** QuickJS stops the file at its bound. This is for a builtin that does not come back to the interpreter, or a worker that died. */
  private watch() {
    clearTimeout(this.timer);
    if (this.held.length) this.timer = setTimeout(() => this.lost(`the code sandbox gave no answer ${Math.round(CODE_LIMITS.timeoutMs / 1000) + 5} s into a run bounded at ${Math.round(CODE_LIMITS.timeoutMs / 1000)} s`, true), CODE_LIMITS.timeoutMs + 5_000);
  }

  private answer(d: Answer) {
    const job = this.held[0];
    if (!job || d.id !== job.id) return;
    this.held.shift();
    clearTimeout(this.timer);
    this.ranSinceBoot = true;
    this.lastRun = Date.now();
    const logs = Array.isArray(d.logs) ? d.logs.filter((l): l is string => typeof l === "string").slice(0, CODE_LIMITS.maxLogLines) : [];
    if (job.elements && d.ok === true) job.resolve(d.elements ?? null);
    else if (d.ok === true && d.graph && typeof d.graph === "object")
      job.resolve({ graph: d.graph as CodeRunOutput["graph"], params: (d.params ?? {}) as CodeRunOutput["params"], logs, ...(d.document && typeof d.document === "object" ? { document: d.document as CodeRunOutput["document"] } : {}), ...(d.trace && typeof d.trace === "object" ? { trace: d.trace as CodeRunOutput["trace"] } : {}) });
    else {
      if (d.machinery) failure(this.name, "run", typeof d.error === "string" ? d.error : "no reason given");
      job.reject(new Error(typeof d.error === "string" ? d.error : "the sandbox gave no answer"));
    }
    if (!this.held.length) this.swap();
    this.pump();
  }

  /**
   * Nothing ran for LANE_IDLE_MS. A worker that ran files is stopped (its memory never shrinks). A lane of opened
   * documents that ran one within LANE_WARM_MS starts a fresh worker beside it and swaps to it when it is ready, and
   * keeps it until then. A lane whose worker holds files open keeps that worker until then.
   */
  private rest() {
    if (this.held.length || this.queue.length) return;
    const warmFor = this.background ? 0 : this.lastRun + LANE_WARM_MS - Date.now();
    if (warmFor <= 0) {
      this.dropSpare();
      return this.stop();
    }
    if (this.ranSinceBoot && !this.holds) return this.refresh();
    this.idle = setTimeout(() => this.rest(), warmFor);
    (this.idle as { unref?: () => void }).unref?.();
  }

  private pump() {
    if (!this.worker) {
      if (this.queue.length) this.boot();
      return;
    }
    if (!this.ready) return;
    while (this.held.length < HELD && this.queue.length) {
      const job = this.queue.shift()!;
      job.id = ++this.ids;
      this.held.push(job);
      this.worker.postMessage({ id: job.id, ...(job.input ? { input: job.input } : {}), ...(job.elements ? { elements: job.elements } : {}) });
    }
    this.watch();
    // A lane with nothing to run stops its worker after a while: its interpreter's memory never shrinks, and a factory's
    // open ran its hall's and its library's files in lanes that then held gigabytes (2026-11-21). The next file starts one.
    clearTimeout(this.idle);
    if (!this.held.length && !this.queue.length) {
      this.idle = setTimeout(() => this.rest(), LANE_IDLE_MS);
      (this.idle as { unref?: () => void }).unref?.();
    }
  }
}

type Answer = { spansOf?: number; drain?: SpanDrain; ready?: boolean; error?: string; id?: number; ok?: boolean; elements?: unknown; graph?: unknown; params?: unknown; logs?: unknown; document?: unknown; trace?: unknown; machinery?: boolean };

/** How long a lane with nothing to run keeps its worker (ms). */
export const LANE_IDLE_MS = 15_000;
/**
 * How long after its last run a lane of opened documents keeps a fresh worker started (ms): the next edit after a pause
 * then pays no start (about 110 ms of QuickJS's image, docs/research/3d-performance.md § the code-run gap).
 */
export const LANE_WARM_MS = 600_000;

let lanes: { base: string; open: Lane[]; background: Lane } | null = null;

/** The lane a file runs in: the background one, else the open lane holding the fewest. */
function lane(base: string, options: WarmOptions): Lane {
  if (lanes?.base !== base) {
    const cores = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 4;
    lanes = { base, open: Array.from({ length: cores >= 4 ? 2 : 1 }, (_, i) => new Lane(base, `open ${i + 1}`)), background: new Lane(base, "background", true) };
  }
  return options.background ? lanes.background : lanes.open.reduce((a, b) => (b.load < a.load ? b : a));
}

/** Run a file in a warm worker. */
export function runWarm(input: CodeRunInput, base: string, options: WarmOptions = {}): Promise<CodeRunOutput> {
  return lane(base, options).run(input, undefined, options.signal) as Promise<CodeRunOutput>;
}

/**
 * The lane that holds the open document's file for its edits' value traces: its own worker, so a session held there is
 * not wiped by the other files' runs. A session lost with its worker (a pause, a failure) answers null, and is opened again.
 */
let sessions: { base: string; lane: Lane } | null = null;
const sessionLane = (base: string) => (sessions?.base === base ? sessions : (sessions = { base, lane: new Lane(base, "value trace", false, true) })).lane;

let drainsAsked = 0;
/**
 * Every code lane's span ring, taken: `[{ source: 'code <lane>', origin, on, dropped, records }]` (`spans.js` drain), for
 * the page's span reader (`packages/appkit/workbench/span-reader.js`, through `globalThis.__COMMANDAGI_CODE_LANES`). A
 * lane with no worker, or one busy past `waitMs`, is left out and read the next time.
 */
export async function laneSpans({ on, waitMs = 5000 }: { on?: boolean; waitMs?: number } = {}): Promise<SpanDrain[]> {
  const all = [...(lanes ? [...lanes.open, lanes.background] : []), ...(sessions ? [sessions.lane] : [])];
  const got = await Promise.all(all.map((l) => l.spans(++drainsAsked, on, waitMs)));
  return got.filter((d): d is SpanDrain => d !== null);
}
(globalThis as { __COMMANDAGI_CODE_LANES?: unknown }).__COMMANDAGI_CODE_LANES = { spans: laneSpans };

/**
 * Hold `input` open for its edits' value traces: the numbers the session moves, or null (not a 3D document made by a
 * function). The worker holds each file by its path (the `key` a step or a read of values names), a few at once.
 */
export function elementsOpenWarm(input: CodeRunInput, base: string, prime = false): Promise<{ numbers: FileNumber[] } | null> {
  return sessionLane(base).run(input, { open: true, key: input.path, ...(prime ? { prime } : {}) }) as Promise<{ numbers: FileNumber[] } | null>;
}

/** One value trace of the file held open (`base`, `moved`: a value for each of its numbers): `{ step }`, or null when none is held. */
export function elementsStepWarm(baseValues: number[], moved: number[], base: string, text?: string, key?: string): Promise<{ step: ElementStep | null } | null> {
  return sessionLane(base).run(undefined, { base: baseValues, moved, ...(text ? { text } : {}), ...(key ? { key } : {}) }) as Promise<{ step: ElementStep | null } | null>;
}

/** The value at `target` in a run of the file held open with each of `runs` (`./value-sources.ts`): null when none is held. */
export function elementsValuesWarm(target: { id: string; prop: (string | number)[] }, runs: number[][], base: string, key?: string): Promise<(number | null)[] | null> {
  return sessionLane(base).run(undefined, { values: { target, runs }, ...(key ? { key } : {}) }) as Promise<(number | null)[] | null>;
}
