// @commandagi/document/code — running a graph's code nodes (docs/wave-h.md §3).
//
// What an editor imports: `workerCodeRun(readSibling)` gives the `CodeRun` its graph evaluation
// (`evaluateGraphWithCode`) or structure expansion (`expandCode`) needs; each file runs in a fresh Web Worker
// with no network and a time limit, cached by content hash + inputs. The sandbox's own modules (the compiler,
// the SDK, Pyodide) are in the workers, not here: `./runner.ts` is imported by the worker and by tests only.
export { createCodeRun, type CreateCodeRunOptions } from "./run.js";
export { elementSessions, runInWorker, workerCodeRun, codeWorkerBase, hostCodeRunner, type WorkerSandboxOptions } from "./client.js";
export { numberTraces, type NumberTraces, type TraceJob } from "./trace.js";
export { traceKeep } from "./trace-store.js";
export { CODE_LIMITS, codeLanguage, boundGraph } from "./bounds.js";
export { gatherImports, gatherPythonFiles } from "./imports.js";
export type { CodeDocument, CodeRunInput, CodeRunOutput, NumberTrace } from "./bounds.js";
