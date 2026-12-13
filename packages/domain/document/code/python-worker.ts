// THE PYTHON CODE WORKER — one Web Worker per run of a `.py` code file, under Pyodide.
//
// Bundled by scripts/workbench/bundle.mjs into dist-apps/code/python-worker.js, with the Python SDK's design
// package (sdk/python/commandagi/design) embedded as text (`./python.ts`). Pyodide is SELF-HOSTED: the bundle
// copies its release (the `pyodide` package, pinned in this package) to dist-apps/code/pyodide/, beside this
// worker, so a Python part runs offline, on the local host and on the hosted site alike — nothing is fetched
// from anywhere else. The worker's Content-Security-Policy (local-host/paths.mjs PYTHON_WORKER_CSP) allows
// connections to this origin only (Pyodide's loader reads its wasm and standard library) and no code built
// from strings; once Pyodide and the SDK are in, the network globals are removed (`./lockdown.ts`) — Python's
// `js` bridge sees no `fetch` either — and then the file runs. `import cadquery as cq` is the SDK's
// CadQuery-style importer (structure only; OCCT does not run here).

import { lockDown } from "./lockdown.js";
import { boundDocument, boundGraph, type CodeDocument } from "./bounds.js";
import { PYTHON_RUN, PYTHON_SDK, PYTHON_SDK_ROOT, pythonError } from "./python.js";
import { movedText, pythonNumbers, traceLanguage } from "./language-numbers.js";

/** The folder the self-hosted Pyodide release is served from: `pyodide/` beside this worker. */
export const PYODIDE_DIR = "pyodide/";

/** Where a Python file and the files of its folder it was given (`files`, ./imports.ts gatherPythonFiles) are in Pyodide's memory. */
const PYTHON_FOLDER = "/project";

interface Pyodide {
  FS: { mkdirTree(p: string): void; writeFile(p: string, text: string): void; chdir(p: string): void };
  runPython(code: string, opts?: { globals?: unknown }): unknown;
  toPy(v: unknown): { get(k: string): unknown; destroy(): void };
}

let busy = false;
globalThis.onmessage = async (e: MessageEvent<{ path: string; source: string; inputs: Record<string, unknown>; files?: Record<string, string>; trace?: unknown }>) => {
  if (busy) return;
  busy = true;
  const logs: string[] = [];
  const post = (m: unknown) => (globalThis as unknown as Worker).postMessage(m);
  post({ started: true });
  try {
    const base = new URL(PYODIDE_DIR, import.meta.url).href;
    const { loadPyodide } = (await import(/* webpackIgnore: true */ base + "pyodide.mjs")) as {
      loadPyodide(o: { indexURL: string; stdout?: (s: string) => void; stderr?: (s: string) => void }): Promise<Pyodide>;
    };
    const py = await loadPyodide({ indexURL: base, stdout: (s) => logs.length < 200 && logs.push(s), stderr: (s) => logs.length < 200 && logs.push(s) });
    for (const [rel, text] of Object.entries(PYTHON_SDK)) {
      const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      if (dir) py.FS.mkdirTree(`${PYTHON_SDK_ROOT}/${dir}`);
      py.FS.writeFile(`${PYTHON_SDK_ROOT}/${rel}`, text);
    }
    py.runPython(`import sys\nsys.path.insert(0, '${PYTHON_SDK_ROOT}')`);
    const { path, source, inputs, files, trace } = e.data;
    // The file's folder, as far as it was given, in memory: its working directory and the first place `import` looks,
    // as the local host's runner has it (local-host/code-child.mjs). Its writes stay in memory.
    const at = (rel: string) => `${PYTHON_FOLDER}/${rel}`.replace(/\/(?:\.\/)+/g, "/");
    const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
    for (const [rel, text] of Object.entries(files ?? {})) {
      if (rel.startsWith("..") || typeof text !== "string") continue;
      py.FS.mkdirTree(dirOf(at(rel)));
      py.FS.writeFile(at(rel), text);
    }
    const own = dirOf(at(path));
    py.FS.mkdirTree(own);
    py.FS.chdir(own);
    py.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(own)})`);
    lockDown(globalThis);
    type Out = { graph: Parameters<typeof boundGraph>[1]; params: Record<string, unknown>; document?: CodeDocument };
    const once = (text: string): Out => {
      const globals = py.toPy({ __source: text, __path: at(path), __inputs: JSON.stringify(inputs ?? {}) });
      try {
        py.runPython(PYTHON_RUN, { globals });
        return JSON.parse(String(globals.get("__out"))) as Out;
      } finally {
        globals.destroy();
      }
    };
    const out = once(source);
    // The 3D editor asks for the trace of the file's numbers (`./language-numbers.ts`): the same Pyodide runs the file
    // again with them moved.
    const numbers = trace ? pythonNumbers(source) : [];
    const traced = trace
      ? traceLanguage("py", path, source, out.graph, (values) => {
          try {
            return once(movedText(source, numbers, values)).graph;
          } catch {
            return null;
          }
        }, trace)
      : undefined;
    post({ ok: true, graph: boundGraph(path, out.graph), params: out.params, logs, ...(out.document ? { document: boundDocument(path, out.document) } : {}), ...(traced ? { trace: traced } : {}) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    post({ ok: false, error: pythonError(msg, e.data ? { ...(e.data.files ?? {}), [e.data.path]: e.data.source } : {}), logs: [...logs, ...msg.split("\n").slice(-12)] });
  }
};
