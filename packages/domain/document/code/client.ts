// THE SANDBOX, FROM THE PAGE — run one code file and take one answer back. TS and JS run in the warm QuickJS workers
// (`./warm.ts`). The rest of this file is the fresh worker of Python and Rust.
//
// A fresh worker serves one run (`code/python-worker.js` for Python, `code/rust-worker.js` for Rust), served with a Content-Security-Policy that allows no network (Python's allows
// only the Pyodide release it loads, before the network globals are removed). A browser cannot compile Rust: the
// page asks the local host to (`POST /code/rust`, local-host/rust.mjs), and hands the worker the compiled module.
// The hosted site has no host: the shell compiles there through the platform (`__COMMANDAGI_RUST_COMPILE`, the 3D
// service's compile, docs/code-sandbox.md § Rust in the 3D service). The worker is terminated after its answer, on an
// error, or when the time limit passes — a file that loops forever is stopped, and nothing it started
// survives. Memory is bounded by the browser's own per-worker heap, not by us: there is no page API to set it.
//
// Hosts: every bundled editor finds the workers beside itself (`globalThis.__COMMANDAGI_WASM_BASE`, the
// dist-apps folder the workbench sets before it imports an app).

import { createCodeRun } from "./run.js";
import { CODE_LIMITS, codeLanguage } from "./bounds.js";
import { languageTraceKey, rustInstrumented, rustNumbers } from "./language-numbers.js";
import { elementsOpenWarm, elementsStepWarm, elementsValuesWarm, runWarm } from "./warm.js";
import type { ElementStep } from "./declare.js";
import type { FileNumber } from "./file-numbers.js";
import type { CodeRunInput, CodeRunOutput } from "./bounds.js";
import type { CodeRun, CodeEntry } from "../graph/code.js";

export interface WorkerSandboxOptions {
  /** The folder the code workers are served from (default: the workbench's dist-apps). */
  base?: string;
  /** How long a worker may take to start (default CODE_LIMITS.startTimeoutMs). */
  startTimeoutMs?: number;
  pythonTimeoutMs?: number;
  rustTimeoutMs?: number;
  /**
   * A file a list may show and nobody opened (a definition, a dashboard template or a proposal on the search path): run
   * in a queue of a quarter of the processors (`background`), so a page's opening does not wait for the CPU they take.
   */
  background?: boolean;
  /** Stops a `.ts`/`.tsx`/`.js`/`.jsx` run (`./warm.ts` WarmOptions `signal`). */
  signal?: AbortSignal;
}

/** The page's token for the local host's guarded routes: the host writes it into the page it serves. */
function pageToken(): string | null {
  const doc = (globalThis as { document?: { querySelector(s: string): { getAttribute(n: string): string | null } | null } }).document;
  return doc?.querySelector('meta[name="commandagi-window"]')?.getAttribute("content") ?? null;
}

/** Where a page with no local host has a `.rs` compiled: the shell sets it on the hosted site (backend.js `compileRust`). */
type HostedCompile = (input: { path: string; source: string }) => Promise<ArrayBuffer>;

/**
 * The local host compiles a `.rs` file to WebAssembly (cached by its content); a page with none (the hosted site) asks
 * the platform's 3D service through the shell. → the module's bytes.
 */
export async function compileRust(input: Pick<CodeRunInput, "path" | "source">): Promise<ArrayBuffer> {
  const token = pageToken();
  if (!token) {
    const hosted = (globalThis as { __COMMANDAGI_RUST_COMPILE?: HostedCompile }).__COMMANDAGI_RUST_COMPILE;
    if (typeof hosted === "function") return hosted({ path: input.path, source: input.source });
    throw new Error("a Rust file is compiled by the local host: open it in the desktop app, or in the page your local host serves");
  }
  const r = await fetch("/code/rust", { method: "POST", headers: { "content-type": "application/json", "x-commandagi-window": token }, body: JSON.stringify({ path: input.path, source: input.source }) });
  if (!r.ok) throw new Error((await r.text()) || `the local host could not compile ${input.path} (${r.status})`);
  return r.arrayBuffer();
}

/**
 * The local host's door to run a host code part of the document at `document` (an address): `POST /code/host`
 * (local-host/host-code.mjs), under the page's person's code grant. → null where the page has no local host (the
 * hosted site, the phone): a host code part then shows the last result its folder holds.
 */
export function hostCodeRunner(document: string | null | undefined): ((code: { source: string; inputs: Record<string, unknown>; host: unknown }) => Promise<never>) | null {
  const token = pageToken();
  if (!token || !document) return null;
  return async (code) => {
    const r = await fetch("/code/host", { method: "POST", headers: { "content-type": "application/json", "x-commandagi-window": token }, body: JSON.stringify({ document, code }) });
    // The answer names each output by reference (its path, address, size and SHA-256): the page reads a STEP output
    // from the drive, never as text inside this JSON. A failed program's answer carries its exit code and stderr tail.
    const body = (await r.json().catch(() => null)) as { error?: string; exitCode?: number; stderr?: string } | null;
    if (!r.ok)
      throw Object.assign(new Error(body?.error ?? `the local host could not run ${code.source} (${r.status})`), {
        status: r.status,
        ...(body?.exitCode !== undefined ? { exitCode: body.exitCode, stderr: body.stderr ?? "" } : {}),
      });
    return body as never;
  };
}

let rustMap: Promise<ArrayBuffer> | null = null;
/** The Rust source map module (`rs-map.wasm`, beside the workers), fetched once. */
function rustMapModule(base: string): Promise<ArrayBuffer> {
  rustMap ??= fetch(new URL("code/rs-map.wasm", new URL(base, location.href))).then((r) => {
    if (!r.ok) throw new Error("this build has no Rust source map (code/rs-map.wasm): it was bundled without cargo");
    return r.arrayBuffer();
  });
  rustMap.catch(() => (rustMap = null));
  return rustMap;
}

/** Where the workbench serves its bundled workers from. */
export function codeWorkerBase(): string | null {
  const base = (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
  return typeof base === "string" && base ? (base.endsWith("/") ? base : base + "/") : null;
}

// A page opened in a folder asks to run every world, definition and dashboard on its search path at once (175 for one
// example). They load together, which is fastest (a queue of 8 was measured slower, docs/code-sandbox.md). On a
// machine busy enough that a worker misses its start bound, that file is run again in a queue of one worker per
// processor: it ran none of its code, and without a second try its world is missing from the page until a reload.
const cap = Math.max(2, (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 4);
let alive = 0;
const waiting: (() => void)[] = [];
function turn(): Promise<() => void> {
  const release = () => { alive--; waiting.shift()?.(); };
  if (alive < cap) { alive++; return Promise.resolve(release); }
  return new Promise((r) => waiting.push(() => { alive++; r(release); }));
}
// The catalogs on a search path (cloud://home/user-commandagi/global alone has 107 device definitions and 85 dashboard templates) ran at once
// with the document opened: the exocortex helmet's open started 407 workers in its first 12 s, 154 s of CPU, and read
// its own files only at 11.7 s (docs/verification.md, 2026-11-07). The worlds still run at once (the world view waits
// for them, docs/code-sandbox.md); what only a list shows waits its turn here.
const backgroundCap = Math.max(1, Math.floor(cap / 4));
let backgroundAlive = 0;
const backgroundWaiting: (() => void)[] = [];
function backgroundTurn(): Promise<() => void> {
  const release = () => { backgroundAlive--; backgroundWaiting.shift()?.(); };
  if (backgroundAlive < backgroundCap) { backgroundAlive++; return Promise.resolve(release); }
  return new Promise((r) => backgroundWaiting.push(() => { backgroundAlive++; r(release); }));
}
class NotStarted extends Error {}

/** Run one code file: Python and Rust in a fresh worker, everything else in a warm one (`./warm.ts`). */
export async function runInWorker(input: CodeRunInput, opts: WorkerSandboxOptions = {}): Promise<CodeRunOutput> {
  const language = codeLanguage(input.path);
  if (language === "py" || language === "rs") return runFresh(input, opts);
  const base = opts.base ?? codeWorkerBase();
  if (!base) throw new Error("this page has no code sandbox (the workbench's app bundle is not loaded)");
  if (typeof Worker === "undefined") throw new Error("this page cannot start a worker, so it cannot run code");
  return runWarm(input, base, { ...(opts.background ? { background: true } : {}), ...(opts.signal ? { signal: opts.signal } : {}) });
}

/**
 * A `.ts` / `.tsx` / `.js` / `.jsx` 3D document held open in a warm worker for its edits' value traces (`./declare.ts`
 * elementSession): `open` → the numbers it moves (null: not such a document, or this page cannot run code); `step` →
 * the changes between two runs with other values (null: the session is gone, open it again).
 */
export const elementSessions = {
  /** `prime`: opened ahead of an edit, so the opened run's graph is read too (`./declare.ts` ElementSession `prime`). */
  async open(input: CodeRunInput, opts: Pick<WorkerSandboxOptions, "base"> & { prime?: boolean } = {}): Promise<{ numbers: FileNumber[] } | null> {
    const language = codeLanguage(input.path);
    const base = opts.base ?? codeWorkerBase();
    if (language === "py" || language === "rs" || !base || typeof Worker === "undefined") return null;
    return elementsOpenWarm(input, base, !!opts.prime);
  },
  /**
   * `text`: the revision of the text the step is of (`./revision.ts`), the tag of the lane's span. `key`: the path of the
   * file held open (a worker holds a few: each editor's own).
   */
  async step(baseValues: number[], moved: number[], opts: Pick<WorkerSandboxOptions, "base"> & { text?: string; key?: string } = {}): Promise<{ step: ElementStep | null } | null> {
    const base = opts.base ?? codeWorkerBase();
    return base ? elementsStepWarm(baseValues, moved, base, opts.text, opts.key) : null;
  },
  /** The value at `target` in a run with each of `runs` (`./value-sources.ts`); null: the session is gone. */
  async values(target: { id: string; prop: (string | number)[] }, runs: number[][], opts: Pick<WorkerSandboxOptions, "base"> & { key?: string } = {}): Promise<(number | null)[] | null> {
    const base = opts.base ?? codeWorkerBase();
    return base ? elementsValuesWarm(target, runs, base, opts.key) : null;
  },
};

/** Run one code file in a fresh worker; one that does not start is run again in turn (see `turn`). */
async function runFresh(input: CodeRunInput, opts: WorkerSandboxOptions): Promise<CodeRunOutput> {
  if (opts.background) {
    const release = await backgroundTurn();
    try {
      return await runFresh(input, { ...opts, background: false });
    } finally {
      release();
    }
  }
  for (let tries = 1; ; tries++) {
    try {
      if (tries === 1) return await runNow(input, opts);
      const release = await turn();
      try { return await runNow(input, opts); } finally { release(); }
    } catch (e) {
      if (!(e instanceof NotStarted) || tries === 3) throw e;
    }
  }
}

function runNow(input: CodeRunInput, opts: WorkerSandboxOptions): Promise<CodeRunOutput> {
  const base = opts.base ?? codeWorkerBase();
  if (!base) return Promise.reject(new Error("this page has no code sandbox (the workbench's app bundle is not loaded)"));
  if (typeof Worker === "undefined") return Promise.reject(new Error("this page cannot start a worker, so it cannot run code"));
  const language = codeLanguage(input.path);
  const python = language === "py", rust = !python;
  const limit = python ? (opts.pythonTimeoutMs ?? CODE_LIMITS.pythonTimeoutMs) : (opts.rustTimeoutMs ?? CODE_LIMITS.rustTimeoutMs);
  // A Rust file is compiled first, by the local host; the worker gets the module and the source map's.
  // Traced (the 3D editor), it is compiled a second time with its numbers read from a table (`./language-numbers.ts`),
  // unless the trace given back is still the file's.
  const traceIt = rust && !!input.trace;
  const numbers = traceIt ? rustNumbers(input.source) : [];
  const fresh = traceIt && !(typeof input.trace === "object" && input.trace.key === languageTraceKey("rs", input.path, input.source, numbers));
  const ready: Promise<Record<string, unknown>> = rust
    ? Promise.all([
        compileRust(input),
        rustMapModule(base),
        fresh ? compileRust({ ...input, source: rustInstrumented(input.source, numbers) }).catch(() => null) : null,
      ]).then(([wasm, map, traced]) => ({ path: input.path, source: input.source, wasm, map, inputs: input.inputs ?? {}, ...(traceIt ? { trace: input.trace, ...(traced ? { traced } : {}) } : {}) }))
    : Promise.resolve(input as unknown as Record<string, unknown>);
  return new Promise<CodeRunOutput>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL(python ? "code/python-worker.js" : "code/rust-worker.js", new URL(base, location.href)), { type: "module", name: `code ${input.path}` });
    } catch (e) {
      reject(new Error(`the code sandbox could not start: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    let settled = false;
    const finish = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      f();
    };
    // The time limit is the file's: it starts when the worker takes the request (`started`). If the limit counted
    // the worker's loading, a file that runs in a fraction of a second would be stopped on a busy machine, and its
    // world would be missing from the page. Loading has its own bound (docs/code-sandbox.md).
    const load = Math.max(opts.startTimeoutMs ?? CODE_LIMITS.startTimeoutMs, limit);
    let timer = setTimeout(
      () => finish(() => reject(new NotStarted(`the code sandbox did not start within ${Math.round(load / 1000)} s`))),
      load,
    );
    worker.onmessage = (e: MessageEvent) => {
      const d = e.data as { started?: boolean; ok?: boolean; graph?: unknown; params?: unknown; error?: unknown; logs?: unknown; document?: unknown; trace?: unknown };
      if (d?.started === true) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(() => reject(new Error(`ran longer than ${Math.round(limit / 1000)} s and was stopped`))), limit);
        return;
      }
      const logs = Array.isArray(d?.logs) ? d.logs.filter((l): l is string => typeof l === "string").slice(0, CODE_LIMITS.maxLogLines) : [];
      if (d?.ok === true && d.graph && typeof d.graph === "object")
        finish(() => resolve({ graph: d.graph as CodeRunOutput["graph"], params: (d.params ?? {}) as CodeRunOutput["params"], logs, ...(d.document && typeof d.document === "object" ? { document: d.document as CodeRunOutput["document"] } : {}), ...(d.trace && typeof d.trace === "object" ? { trace: d.trace as CodeRunOutput["trace"] } : {}) }));
      else finish(() => reject(new Error(typeof d?.error === "string" ? d.error : "the sandbox gave no answer")));
    };
    worker.onerror = (e) => finish(() => reject(new Error(e.message || "the code sandbox failed")));
    worker.onmessageerror = () => finish(() => reject(new Error("the sandbox's answer could not be read")));
    ready.then(
      (message) => {
        if (!settled) worker.postMessage(message, rust ? [message.wasm as ArrayBuffer, ...(message.traced ? [message.traced as ArrayBuffer] : [])] : []);
      },
      (e) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });
}

/**
 * The `CodeRun` an editor uses: read a code file through the editor's `readSibling` (paths relative to the
 * opened document), run it in a worker, cache by content hash + inputs. One per open document.
 */
export function workerCodeRun(
  readSibling: (path: string) => Promise<ArrayBuffer | Uint8Array | string | null>,
  opts: WorkerSandboxOptions = {},
): ReturnType<typeof createCodeRun> {
  return createCodeRun({
    read: async (path) => {
      const raw = await readSibling(path);
      if (raw === null || raw === undefined) return null;
      return typeof raw === "string" ? raw : new TextDecoder().decode(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
    },
    execute: (input) => runInWorker(input, opts),
  });
}
