// TRACING A FILE'S NUMBERS FROM THE PAGE (docs/formats.md § the file's own numbers). A trace reruns the file up to 2,000
// times, and those runs do not depend on one another, so they are shared among warm QuickJS workers: about half the
// processors, at most 6, and half of that while nobody waits. One more worker leads (`./trace-coordinator.ts`). A trace
// made before is taken from this page's memory, or from the browser's keep (`./trace-store.ts`).

import { assetsAt, warmFailures, workerUrl, PAGE_TRACE_MS } from "./warm.js";
import { hashString } from "../graph/hash.js";
import type { CodeRunInput, NumberTrace } from "./bounds.js";
import type { CoordinatorSays } from "./trace-coordinator.js";
import type { TraceKeep } from "./trace-store.js";

export interface TraceJob {
  /** The trace; null when the file has none, or the trace failed or was stopped. */
  done: Promise<NumberTrace | null>;
  /** Someone waits: use every worker, and ignore the pause. */
  hurry(): void;
  /** The person is working in the page: hold the runs (a job someone waits for is not held). */
  pause(paused: boolean): void;
  cancel(): void;
  /** Told how many runs are done. */
  onRuns(tell: (runs: number) => void): void;
}

export const traceWorkers = (cores: number) => Math.min(6, Math.max(1, Math.floor(cores / 2)));
export const backgroundWorkers = (cores: number) => Math.max(1, Math.floor(traceWorkers(cores) / 2));

const made = new Map<string, NumberTrace>();
const MADE_KEPT = 16;
function remember(trace: NumberTrace) {
  made.delete(trace.key);
  made.set(trace.key, trace);
  if (made.size > MADE_KEPT) made.delete(made.keys().next().value!);
}

/** Where a trace is kept, for the sandbox `build` that makes it; null: it is not kept. */
export type KeepFor = (build: string) => TraceKeep | null;
let builds: { context: string; build: string } | null = null;
/** A kept trace is good only for the sandbox that made it. */
function buildOf(context: string): string {
  if (builds?.context !== context) builds = { context, build: hashString(context) };
  return builds.build;
}

/** A background trace waits for the one before it: a page traces one file at a time unless someone is waiting. */
let backgroundTurn: Promise<unknown> = Promise.resolve();

function startTrace(input: CodeRunInput, base: string, keepFor: KeepFor, background: boolean): TraceJob {
  const cores = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 4;
  const all = traceWorkers(cores);
  let waited = !background, paused = false, ended = false, begun = false, proceeding = false, probers = 0;
  let lead: Worker | null = null, assets: { wasm: ArrayBuffer; context: string } | null = null, keep: TraceKeep | null = null;
  const workers: Worker[] = [];
  let tell: (runs: number) => void = () => {};
  let finish!: (t: NumberTrace | null) => void;
  const done = new Promise<NumberTrace | null>((resolve) => (finish = resolve));
  const limit = () => (waited ? all : backgroundWorkers(cores));
  const end = (t: NumberTrace | null) => {
    if (ended) return;
    ended = true;
    clearTimeout(deadline);
    for (const w of workers) w.terminate();
    finish(t);
  };
  const deadline = setTimeout(() => end(null), PAGE_TRACE_MS);
  const failed = (why: string) => {
    warmFailures.run++;
    console.warn(`the trace of ${input.path} failed: ${why}`);
    end(null);
  };
  const worker = () => {
    const w = new Worker(workerUrl(base), { type: "module", name: "code trace" });
    w.onerror = (e) => failed(e.message || "a worker failed");
    workers.push(w);
    return w;
  };
  const addProber = () => {
    const w = worker(), { port1, port2 } = new MessageChannel();
    probers++;
    w.postMessage({ start: { wasm: assets!.wasm.slice(0), context: assets!.context } });
    w.postMessage({ probe: input, port: port1 }, [port1]);
    lead!.postMessage({ addProber: port2 }, [port2]);
  };
  const spread = () => {
    lead?.postMessage({ limit: limit() });
    if (proceeding) while (!ended && probers < limit()) addProber();
  };
  const hear = async (m: CoordinatorSays) => {
    if ("failed" in m) return failed(m.failed);
    if ("runs" in m) return tell(m.runs);
    if ("trace" in m) {
      if (m.trace) {
        remember(m.trace);
        void keep?.put(m.trace);
      }
      return end(m.trace);
    }
    const hit = made.get(m.key) ?? (await keep?.get(m.key)) ?? null;
    if (hit) {
      remember(hit);
      return end(hit);
    }
    proceeding = true;
    lead!.postMessage({ proceed: true });
    spread();
  };
  const begin = async () => {
    if (begun || ended) return;
    begun = true;
    try {
      assets = await assetsAt(base);
      if (ended) return;
      keep = keepFor(buildOf(assets.context));
      lead = worker();
      lead.onmessage = (e: MessageEvent<CoordinatorSays>) => void hear(e.data);
      lead.postMessage({ coordinate: { limit: limit() } });
      lead.postMessage({ paused: paused && !waited });
      addProber();
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e));
    }
  };
  if (background) {
    const turn = backgroundTurn.then(begin);
    backgroundTurn = turn.then(() => done);
  } else void begin();
  return {
    done,
    hurry() {
      waited = true;
      void begin();
      lead?.postMessage({ paused: false });
      spread();
    },
    pause(on) {
      paused = on;
      if (!waited) lead?.postMessage({ paused: on });
    },
    cancel: () => end(null),
    onRuns(t) {
      tell = t;
    },
  };
}

export interface NumberTraces {
  /** The job for this text of the file, joined when one is running. `background`: nobody waits for it yet. */
  of(input: CodeRunInput, opts?: { background?: boolean }): TraceJob;
  /** The person is working in the page, or stopped. */
  pause(paused: boolean): void;
  cancelAll(): void;
}

/** One editor's traces. `keep`: where they are kept for this document, when they may be. */
export function numberTraces(base: () => string | null, keep: KeepFor): NumberTraces {
  const jobs = new Map<string, TraceJob>();
  let paused = false;
  return {
    of(input, { background = false } = {}) {
      const id = hashString(JSON.stringify([input.path, input.source, input.files ?? {}]));
      let job = jobs.get(id);
      if (!job) {
        const at = base();
        if (!at) throw new Error("this page has no code sandbox (the workbench's app bundle is not loaded)");
        job = startTrace({ path: input.path, source: input.source, inputs: input.inputs ?? {}, ...(input.files ? { files: input.files } : {}) }, at, keep, background);
        jobs.set(id, job);
        job.pause(paused);
        void job.done.then(() => jobs.delete(id));
      }
      if (!background) job.hurry();
      return job;
    },
    pause(on) {
      paused = on;
      for (const j of jobs.values()) j.pause(on);
    },
    cancelAll() {
      for (const j of jobs.values()) j.cancel();
    },
  };
}
