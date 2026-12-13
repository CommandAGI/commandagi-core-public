// THE RUST CODE WORKER — one Web Worker per run of a `.rs` code file.
//
// A browser cannot compile Rust: the page asks the local host to (`POST /code/rust`, `./client.ts`), and posts the
// compiled module here with the file's text and the source map module (`rs-map.wasm`, bundled beside this worker).
// Both are instantiated with no imports (`./rust.ts`), after the network globals are removed (`./lockdown.ts`); the
// worker's Content-Security-Policy (local-host/paths.mjs RUST_WORKER_CSP) allows WebAssembly and no connection at all.
// The page reads one answer and terminates the worker, or terminates it when the time limit passes.

import { lockDown } from "./lockdown.js";
import { runRust, runRustModule } from "./rust.js";
import { traceLanguage } from "./language-numbers.js";

lockDown(globalThis);

let busy = false;
globalThis.onmessage = (e: MessageEvent<{ path: string; source: string; wasm: ArrayBuffer; map: ArrayBuffer; inputs?: Record<string, unknown>; traced?: ArrayBuffer; trace?: unknown }>) => {
  if (busy) return;
  busy = true;
  const post = (m: unknown) => (globalThis as unknown as Worker).postMessage(m);
  post({ started: true });
  try {
    const out = runRust(e.data);
    // The 3D editor asks for the trace of the file's numbers: the file compiled with them read from a table (`traced`,
    // `./language-numbers.ts`) runs again with each table, or the trace given back is taken as it is.
    const { path, source, inputs, traced: instrumented, trace } = e.data;
    const traced = trace
      ? traceLanguage("rs", path, source, out.graph, (values) => {
          try {
            return instrumented ? runRustModule(instrumented, path, inputs ?? {}, values).graph : null;
          } catch {
            return null;
          }
        }, trace)
      : undefined;
    post({ ok: true, graph: out.graph, params: out.params, logs: out.logs, ...(out.document ? { document: out.document } : {}), ...(traced ? { trace: traced } : {}) });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err), logs: [] });
  }
};
