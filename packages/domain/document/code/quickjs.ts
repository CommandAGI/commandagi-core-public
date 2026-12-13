// THE CLOUD'S SANDBOX — a code file run inside QuickJS compiled to WebAssembly (docs/code-sandbox.md § the cloud).
//
// Cloudflare Workers forbid `eval` and `new Function`, so the api worker cannot make a factory in its own realm as the
// browser's worker and the host's vm context do. It runs the same runner in three steps:
//
//   1. here, in the worker's realm: `compileChecked` (the size bound, the JSX source map, sucrase);
//   2. inside a fresh QuickJS runtime and context per run: the context script (`./quickjs-context.ts`: the SDK and
//      `declareCompiled`, bundled by scripts/workbench/code-context.mjs) and then the compiled module, which QuickJS's
//      own compiler reads. The runtime has a memory limit, a stack limit and an interrupt handler for the time limit.
//      The context has JavaScript's own globals and nothing of the host's: no fetch, no timers, no I/O;
//   3. here again: the answer (one JSON string, size-checked before it is parsed) and `placeSources`.
//
// The QuickJS module (the WebAssembly) is the caller's: the api worker hands in the module wrangler compiled at upload
// (a Worker may not compile WebAssembly from bytes), and Node's tests load the same file from the package.

import type { QuickJSHandle } from "quickjs-emscripten-core";
import { CODE_LIMITS, type CodeRunInput, type CodeRunOutput } from "./bounds.js";
import { cloudRefusal, CodeRunError, QUICKJS_LIMITS, type QuickJSSandbox } from "./quickjs-limits.js";
import { compileChecked, compileNumbered, engineSyntaxError, importsSyntaxError, importTableSource, placeSources } from "./runner.js";
import { factorySource, type Declared, type ElementStep } from "./declare.js";
import type { FileNumber } from "./file-numbers.js";
import type { Snapshot } from "./number-probe.js";
import { snapshotOfText } from "./probe-snapshot.js";
import { NATIVE_METER_SOURCE, NATIVE_UNIT_BYTES } from "./native-meter.js";

/** What a run used: its interrupt checks and, after the file ran, the runtime's memory (bytes). */
export interface QuickJSUse {
  checks: number;
  memoryBytes: number;
}

export interface QuickJSRunOptions {
  timeoutMs?: number;
  memoryBytes?: number;
  maxChecks?: number;
  maxNativeUnits?: number;
  /** The clock (ms); the tests'. */
  now?: () => number;
  /** Told what the run used (the verification's measurements). */
  measure?: (use: QuickJSUse) => void;
}

/** A file open in QuickJS for probe runs (`./trace.ts`). Each run has the time and work bounds to itself. */
export interface QuickJSProbe {
  key: string;
  numbers: number[];
  made: Snapshot;
  /** The elements a run with these numbers made; null when it failed or passed its bound. */
  run(moved: number[]): Snapshot | null;
  close(): void;
}

/** Replaces Math.random with a generator (xorshift32) started from the run's own seed. */
const RESEED_SOURCE = `(function (seed) {
  var s = (seed >>> 0) || 1;
  Object.defineProperty(Math, "random", { writable: true, configurable: true, enumerable: false, value: function random() {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  } });
})`;

const said = (path: string, message: string) => (message.startsWith(path) ? message : `${path}: ${message}`);

/** Run a TS / TSX / JS / JSX file in a fresh QuickJS runtime. Throws a {@link CodeRunError} that says why it did not run. */
export function runInQuickJS(sandbox: QuickJSSandbox, input: CodeRunInput, opts: QuickJSRunOptions = {}): CodeRunOutput {
  const open = openRun(sandbox, input, opts);
  const { path } = input, { context, why, limit } = open;
  try {
    const declare = open.keep(context.getProp(context.global, "__commandagiDeclare"));
    const arg = open.keep(context.newString(JSON.stringify({ path, inputs: input.inputs ?? {}, ...(input.trace ? { trace: input.trace } : {}), ...(input.traceProbes === false ? { traceProbes: false } : {}) })));
    const ran = context.callFunction(declare, context.undefined, open.factory, arg, open.imports);
    if (ran.error) throw new CodeRunError(why(ran.error));
    open.keep(ran.value);
    if (context.typeof(ran.value) !== "string") throw new CodeRunError(`${path}: the sandbox gave no answer`);
    const text = context.getString(ran.value);
    open.measured();
    if (text.length > QUICKJS_LIMITS.maxAnswerBytes) throw new CodeRunError(`${path} declared an answer of ${text.length} bytes (the limit is ${QUICKJS_LIMITS.maxAnswerBytes})`);
    const answer = JSON.parse(text) as ({ ok: true } & Declared) | { ok: false; error: string; logs: string[] };
    if (!answer.ok) throw new CodeRunError(limit(answer.error) ?? said(path, answer.error), answer.logs.slice(0, CODE_LIMITS.maxLogLines));
    const { ok: _ok, ...declared } = answer;
    void _ok;
    return placeSources(input, declared);
  } catch (e) {
    if (e instanceof CodeRunError) e.stopped = open.stopped() ?? undefined;
    throw e;
  } finally {
    open.close();
  }
}

/** A 3D document held open in QuickJS for its edits' value traces (`./declare.ts` elementSession). */
export interface QuickJSElements {
  /** The numbers of the file the session moves: their places in its text and their values. */
  numbers: FileNumber[];
  /** The changes between the elements made with `base` and with `moved` (a value for each of `numbers`), or null. */
  step(base: number[], moved: number[]): ElementStep | null;
  /** The value at `target` in a run with each of `runs` (`./declare.ts` ElementSession `values`), or null. */
  values(target: { id: string; prop: (string | number)[] }, runs: number[][]): (number | null)[] | null;
  close(): void;
}

/**
 * Open a TS / TSX / JS / JSX 3D document for its edits' value traces: compiled once with its numbers read from a table
 * (`./runner.ts` compileNumbered), run once, then run again with numbers moved, with no compile and no new runtime.
 * Each step has the time and work bounds to itself. `prime`: the opened run's graph is read too (an open ahead of an
 * edit). Null when the file is not such a document; throws as `runInQuickJS` does when it does not run.
 */
export function openQuickJSElements(sandbox: QuickJSSandbox, input: CodeRunInput, opts: QuickJSRunOptions = {}, prime = false): QuickJSElements | null {
  const open = openRun(sandbox, input, opts, true);
  const { context, why } = open;
  const text = (h: QuickJSHandle) => {
    const out = context.getString(h);
    h.dispose();
    return out;
  };
  let keep = false;
  try {
    const start = open.keep(context.getProp(context.global, "__commandagiElementsOpen"));
    const arg = open.keep(context.newString(JSON.stringify({ path: input.path, inputs: input.inputs ?? {}, ...(prime ? { prime } : {}) })));
    const opened = context.callFunction(start, context.undefined, open.factory, arg, open.imports);
    if (opened.error) throw new CodeRunError(why(opened.error));
    const said = JSON.parse(text(opened.value)) as { numbers: number[] | null } | null;
    if (!said) return null;
    const step = open.keep(context.getProp(context.global, "__commandagiElementsStep"));
    const valuesOf = open.keep(context.getProp(context.global, "__commandagiElementsValues"));
    keep = true;
    return {
      numbers: said.numbers ? open.numbers : [],
      step(base, moved) {
        open.renew();
        const asked = context.newString(JSON.stringify({ base, moved }));
        const ran = context.callFunction(step, context.undefined, asked);
        asked.dispose();
        if (ran.error) {
          ran.error.dispose();
          return null;
        }
        const out = text(ran.value);
        return out === "null" ? null : (JSON.parse(out) as ElementStep);
      },
      values(target, runs) {
        open.renew();
        const asked = context.newString(JSON.stringify({ target, runs }));
        const ran = context.callFunction(valuesOf, context.undefined, asked);
        asked.dispose();
        if (ran.error) {
          ran.error.dispose();
          return null;
        }
        const out = text(ran.value);
        return out === "null" ? null : (JSON.parse(out) as (number | null)[]);
      },
      close: () => open.close(),
    };
  } finally {
    if (!keep) open.close();
  }
}

/**
 * Open a file for probe runs: it runs once, compiled with its numbers read from a table. → null when it has nothing to
 * trace. Throws as {@link runInQuickJS} does when it does not run.
 */
export function openQuickJSProbe(sandbox: QuickJSSandbox, input: CodeRunInput, opts: QuickJSRunOptions = {}): QuickJSProbe | null {
  const open = openRun(sandbox, { ...input, trace: true }, opts);
  const { path } = input, { context, why } = open;
  const text = (h: QuickJSHandle) => {
    const out = context.getString(h);
    h.dispose();
    return out;
  };
  let keep = false;
  try {
    const start = open.keep(context.getProp(context.global, "__commandagiProbeOpen"));
    const arg = open.keep(context.newString(JSON.stringify({ path, inputs: input.inputs ?? {} })));
    const opened = context.callFunction(start, context.undefined, open.factory, arg, open.imports);
    if (opened.error) throw new CodeRunError(why(opened.error));
    const said = text(opened.value);
    if (said === "null") return null;
    const line = said.indexOf("\n");
    const first = { ...(JSON.parse(said.slice(0, line)) as { key: string; numbers: number[] }), made: snapshotOfText(said.slice(line + 1)) };
    const step = open.keep(context.getProp(context.global, "__commandagiProbeRun"));
    keep = true;
    return {
      ...first,
      run(moved) {
        open.renew();
        const values = context.newString(JSON.stringify(moved));
        const ran = context.callFunction(step, context.undefined, values);
        values.dispose();
        if (ran.error) {
          ran.error.dispose();
          return null;
        }
        const out = text(ran.value);
        return out === "null" ? null : snapshotOfText(out);
      },
      close: () => open.close(),
    };
  } finally {
    if (!keep) open.close();
  }
}

/** A fresh runtime with the context script, the meter, the compiled file and its imports in it. */
function openRun(sandbox: QuickJSSandbox, input: CodeRunInput, opts: QuickJSRunOptions, numbered = false) {
  const { path } = input;
  const refused = cloudRefusal(path);
  if (refused) throw new CodeRunError(refused);
  let js: string;
  let numbers: FileNumber[] = [];
  // The files it imports by relative path, as one expression QuickJS evaluates: `{ "<path>": factory | { json } }`.
  let table: string;
  try {
    if (numbered) ({ js, numbers } = compileNumbered(path, input.source));
    else js = compileChecked(path, input.source, input.trace);
    table = importTableSource(input.files);
  } catch (e) {
    throw new CodeRunError(said(path, e instanceof Error ? e.message : String(e)));
  }
  const timeoutMs = opts.timeoutMs ?? QUICKJS_LIMITS.timeoutMs;
  const memoryBytes = opts.memoryBytes ?? QUICKJS_LIMITS.memoryBytes;
  const maxChecks = opts.maxChecks ?? QUICKJS_LIMITS.maxChecks;
  const maxNative = opts.maxNativeUnits ?? QUICKJS_LIMITS.maxNativeUnits;
  const now = opts.now ?? Date.now;
  let deadline = now() + timeoutMs;
  let checks = 0;
  // The units of the builtins' work (./native-meter.ts), bounded apart from the interpreter's checks.
  let charged = 0;
  let interrupted: "work" | "native" | null = null;
  const runtime = sandbox.quickjs.newRuntime({
    memoryLimitBytes: memoryBytes,
    maxStackSizeBytes: QUICKJS_LIMITS.stackBytes,
    interruptHandler: () => {
      if (++checks > maxChecks || now() > deadline) interrupted = "work";
      else if (charged > maxNative) interrupted = "native";
      return interrupted !== null;
    },
  });
  const context = runtime.newContext();
  const handles: QuickJSHandle[] = [];
  const close = () => {
    for (const h of handles.reverse()) if (h.alive) h.dispose();
    handles.length = 0;
    context.dispose();
    runtime.dispose();
  };
  const limit = (message: string): string | null =>
    interrupted === "native"
      ? `${path} ran longer than its bound (${(maxNative * NATIVE_UNIT_BYTES) / 2 ** 20} MB of the builtins' work)`
      : interrupted
      ? `${path} ran longer than its bound (${timeoutMs} ms, or ${maxChecks} interrupt checks where the clock does not move)`
      : /out of memory/i.test(message)
        ? `${path} used more than ${memoryBytes / 1024 / 1024} MB`
        // QuickJS throws null when it has no memory left to make the error.
        : message === "null"
          ? `${path} threw null, or used more than ${memoryBytes / 1024 / 1024} MB`
          : null;
  const why = (h: QuickJSHandle): string => {
    const e = context.dump(h) as { name?: string; message?: string } | string;
    h.dispose();
    const message = typeof e === "object" && e ? `${e.name ? `${e.name}: ` : ""}${e.message ?? ""}` : String(e);
    return limit(message) ?? said(path, message);
  };
  // A syntax error QuickJS found in a compiled text, at the author's place: QuickJS says the line and column (from 1) of
  // the token after the bad one, in the stack's first frame.
  const placed = (h: QuickJSHandle, place: (said: string, line: number, column: number) => Error): string => {
    const e = context.dump(h) as { name?: string; message?: string; stack?: string } | string;
    const at = typeof e === "object" && e?.name === "SyntaxError" ? /:(\d+):(\d+)\s*$/m.exec(e.stack?.split("\n")[0] ?? "") : null;
    if (!at) return why(h);
    h.dispose();
    return place(e && typeof e === "object" ? (e.message ?? "") : "", Number(at[1]), Number(at[2]) - 1).message;
  };
  try {
    if (sandbox.image?.restore(runtime, context)) {
      // The image holds the bounds it was made under; this run's are its own.
      runtime.setMemoryLimit(memoryBytes);
      runtime.setMaxStackSize(QUICKJS_LIMITS.stackBytes);
      // QuickJS seeds Math.random when a context is made, so every run from one image would draw the same numbers.
      const reseeded = context.evalCode(RESEED_SOURCE, "commandagi-seed.js");
      if (reseeded.error) throw new CodeRunError(`${path}: the sandbox did not start (${why(reseeded.error)})`, [], true);
      handles.push(reseeded.value);
      const seed = context.newNumber(sandbox.image.seed());
      handles.push(seed);
      const seeded = context.callFunction(reseeded.value, context.undefined, seed);
      if (seeded.error) throw new CodeRunError(`${path}: the sandbox did not start (${why(seeded.error)})`, [], true);
      seeded.value.dispose();
    } else {
      const loaded = context.evalCode(sandbox.context, "commandagi-context.js");
      if (loaded.error) throw new CodeRunError(`${path}: the sandbox did not start (${why(loaded.error)})`, [], true);
      handles.push(loaded.value);
    }
    // The meter follows the SDK, so the SDK's own reads are unmetered but every call the file makes is not.
    const charge = context.newFunction("__commandagiCharge", (units) => {
      charged += context.getNumber(units);
      // A catch cannot keep the file alive: the throw stops this call and the next interrupt check stops the run.
      if (charged > maxNative) {
        interrupted = "native";
        throw new Error("work bound");
      }
    });
    handles.push(charge);
    const metered = context.evalCode(NATIVE_METER_SOURCE, "commandagi-meter.js");
    if (metered.error) throw new CodeRunError(`${path}: the sandbox did not start (${why(metered.error)})`, [], true);
    handles.push(metered.value);
    const installed = context.callFunction(metered.value, context.undefined, charge);
    if (installed.error) throw new CodeRunError(`${path}: the sandbox did not start (${why(installed.error)})`, [], true);
    installed.value.dispose();
    const factory = factorySource(js);
    const made = context.evalCode(factory, path);
    if (made.error) throw new CodeRunError(placed(made.error, (said, line, column) => engineSyntaxError(path, input.source, factory, said, line, column, true)));
    handles.push(made.value);
    const imports = context.evalCode(table, `${path} (its imports)`);
    if (imports.error) throw new CodeRunError(placed(imports.error, (said, line, column) => importsSyntaxError(input.files ?? {}, said, line, column, true)));
    handles.push(imports.value);
    return {
      context,
      why,
      limit,
      factory: made.value,
      numbers,
      imports: imports.value,
      keep: (h: QuickJSHandle) => (handles.push(h), h),
      stopped: () => interrupted,
      renew: () => {
        deadline = now() + timeoutMs;
        checks = 0;
        charged = 0;
        interrupted = null;
      },
      measured: () => {
        if (!opts.measure) return;
        const usage = runtime.computeMemoryUsage();
        const used = (context.dump(usage) as { memory_used_size?: number }).memory_used_size ?? 0;
        usage.dispose();
        opts.measure({ checks: checks + charged, memoryBytes: used });
      },
      close,
    };
  } catch (e) {
    if (e instanceof CodeRunError && interrupted) e.stopped = interrupted;
    close();
    throw e;
  }
}
