// RUNNING A CODE FILE IN ANY OF ITS THREE LANGUAGES, FOR A TEST — the way the sandbox runs it: a `.tsx` / `.jsx` / `.ts`
// in-process (`runCodeSource`, the runner the worker runs), a `.py` under Pyodide with the Python SDK's design package (as
// `./python-worker.ts` loads it), a `.rs` compiled by the local host (`local-host/rust.mjs`: cargo, the SDK crate,
// wasm32-unknown-unknown, offline) and run with no imports, mapped by `syn` (`./rust.ts`).
//
// A test that needs Python or Rust skips with `skipPython` / `skipRust` when the interpreter or the toolchain is not
// installed. A test that opens the Rust compile's scratch folder removes it (`closeLanguages`) in `after`.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonical } from "../graph/hash.js";
import { runCodeSource } from "./runner.js";
import type { CodeRunOutput, NumberTrace } from "./bounds.js";
import { languageTraceKey, movedText, pythonNumbers, rustInstrumented, rustNumbers, traceLanguage } from "./language-numbers.js";
import * as rust from "./rust.js";

/** A path in the repository. */
export const repo = (rel: string) => fileURLToPath(new URL(`../../../../${rel}`, import.meta.url));

const PYODIDE = repo("packages/domain/document/node_modules/pyodide/pyodide.mjs");
const PY_SDK = repo("sdk/python/commandagi");

/** Why Python cannot run here, or false. */
export const skipPython: string | false = !existsSync(PYODIDE)
  ? "Pyodide is not installed (pnpm install)"
  : !existsSync(path.join(PY_SDK, "design/__init__.py"))
    ? "needs the sdk/python submodule"
    : false;

const hasRustTarget = (() => {
  try {
    return execFileSync("rustup", ["target", "list", "--installed"], { encoding: "utf8" }).includes("wasm32-unknown-unknown");
  } catch {
    return false;
  }
})();
/** Why Rust cannot run here, or false. */
export const skipRust: string | false = !existsSync(repo("sdk/rust/src/design/mod.rs"))
  ? "needs the sdk/rust submodule"
  : !hasRustTarget
    ? "needs cargo and rustup target add wasm32-unknown-unknown"
    : false;

interface Py {
  runPython(code: string, opts?: { globals?: unknown }): unknown;
  toPy(v: unknown): { get(k: string): unknown; destroy(): void };
  FS: { mkdirTree(p: string): void; writeFile(p: string, text: string): void };
}
let pyodide: Promise<Py> | null = null;

/** Pyodide with the Python SDK's design package, as the sandbox loads it (`scripts/workbench/bundle.mjs` § python sdk). */
function python(): Promise<Py> {
  pyodide ??= (async () => {
    const { loadPyodide } = (await import(pathToFileURL(PYODIDE).href)) as { loadPyodide(o?: object): Promise<Py> };
    const py = await loadPyodide();
    py.FS.mkdirTree("/sdk/commandagi/design");
    py.FS.mkdirTree("/sdk/cadquery");
    for (const name of readdirSync(path.join(PY_SDK, "design")).filter((n) => n.endsWith(".py")))
      py.FS.writeFile(`/sdk/commandagi/design/${name}`, readFileSync(path.join(PY_SDK, "design", name), "utf8"));
    for (const name of ["__init__.py", "_generated.py"]) py.FS.writeFile(`/sdk/commandagi/${name}`, readFileSync(path.join(PY_SDK, name), "utf8"));
    py.FS.writeFile("/sdk/cadquery/__init__.py", "from commandagi.design.cadquery import *  # noqa: F401,F403\nfrom commandagi.design.cadquery import Workplane, Vector  # noqa: F401\n");
    py.runPython("import sys\nsys.path.insert(0, '/sdk')");
    return py;
  })();
  return pyodide;
}

interface RustHost {
  compileRust(input: { path: string; source: string }, opts: object): Promise<{ wasm: Uint8Array; ms: number; cached: boolean }>;
  buildRustMap(): Promise<string>;
}
let rustHost: Promise<{ host: RustHost; map: Uint8Array; cache: string }> | null = null;

function rustToolchain() {
  rustHost ??= (async () => {
    const host = (await import(pathToFileURL(repo("packages/runtime/local-host/rust.mjs")).href)) as RustHost;
    const map = await readFile(await host.buildRustMap());
    const cache = await mkdtemp(path.join(tmpdir(), "cagi-rust-"));
    return { host, map, cache };
  })();
  return rustHost;
}

/** Remove the Rust compile's scratch folder (call in `after`). */
export async function closeLanguages(): Promise<void> {
  if (!rustHost) return;
  const { cache } = await rustHost;
  rustHost = null;
  await rm(cache, { recursive: true, force: true });
}

/**
 * Run a code file of any language as the sandbox runs it: what the run answers. `trace`: trace the file's numbers as the
 * 3D editor asks (`CodeRunInput.trace`; a Python or Rust file through `./language-numbers.ts`, as the workers do).
 */
export async function runCode(file: string, source: string, inputs: Record<string, unknown> = {}, trace?: boolean | NumberTrace): Promise<CodeRunOutput> {
  if (/\.py$/i.test(file)) {
    const py = await python();
    const once = (text: string): CodeRunOutput => {
      const globals = py.toPy({ __source: text, __path: file, __inputs: JSON.stringify(inputs) });
      try {
        py.runPython("import json\nfrom commandagi.design import run_module\n__out = json.dumps(run_module(__source, __path, json.loads(__inputs)))", { globals });
        const out = JSON.parse(String(globals.get("__out"))) as CodeRunOutput;
        return { graph: out.graph, params: out.params ?? {}, logs: [], ...(out.document ? { document: out.document } : {}) };
      } finally {
        globals.destroy();
      }
    };
    const out = once(source);
    if (!trace) return out;
    const numbers = pythonNumbers(source);
    const traced = traceLanguage("py", file, source, out.graph, (values) => {
      try {
        return once(movedText(source, numbers, values)).graph;
      } catch {
        return null;
      }
    }, trace);
    return { ...out, ...(traced ? { trace: traced } : {}) };
  }
  if (/\.rs$/i.test(file)) {
    const { host, map, cache } = await rustToolchain();
    const { wasm } = await host.compileRust({ path: file, source }, { cache, sandbox: { rust, map } });
    const out = rust.runRust({ path: file, source, wasm, map, inputs });
    if (!trace) return out;
    const numbers = rustNumbers(source);
    const given = typeof trace === "object" && trace.key === languageTraceKey("rs", file, source, numbers) ? trace : undefined;
    // The file with its numbers read from a table: compiled once, run with each table the probe asks for.
    const instrumented = given ? null : (await host.compileRust({ path: file, source: rustInstrumented(source, numbers) }, { cache, sandbox: { rust, map } }).catch(() => null))?.wasm;
    const traced = traceLanguage("rs", file, source, out.graph, (values) => {
      try {
        return instrumented ? rust.runRustModule(instrumented, file, inputs, values).graph : null;
      } catch {
        return null;
      }
    }, given);
    return { ...out, ...(traced ? { trace: traced } : {}) };
  }
  return runCodeSource({ path: file, source, inputs, ...(trace ? { trace } : {}) });
}

/** What a run declares, as one comparable text: its graph or its document, with where each part was written left out. */
export function declaredMeaning(out: CodeRunOutput): string {
  // Where a part was written is a `meta`'s `source`, `sources` and `sourceMap` (a document's `sources` is beside it).
  const strip = (v: unknown, inMeta = false): unknown => {
    if (Array.isArray(v)) return v.map((x) => strip(x));
    if (!v || typeof v !== "object") return v;
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (inMeta && (k === "source" || k === "sources" || k === "sourceMap")) continue;
      const s = strip(x, k === "meta");
      // A `meta` that held only where a node was written says nothing.
      if (k === "meta" && s && typeof s === "object" && !Object.keys(s).length) continue;
      o[k] = s;
    }
    return o;
  };
  if (out.document) return canonical({ format: out.document.format, document: strip(out.document.document) });
  const { id: _id, ...graph } = out.graph as unknown as Record<string, unknown>;
  return canonical(strip(graph));
}
