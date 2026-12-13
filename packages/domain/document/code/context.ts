// THE CODE RUNNER AS A SCRIPT FOR A CONTEXT OF ITS OWN — what the local host's sandbox evaluates inside a fresh
// `vm` context (`packages/runtime/local-host/code-child.mjs`), so a code file runs headless (the host, the
// `commandagi` CLI, MCP) with the same compiler, SDK and checks as the browser's worker.
//
// Bundled by scripts/workbench/bundle.mjs into dist-apps/code/context.js as one classic script (an IIFE). It
// defines one global, `__commandagiCode`, whose functions take and return STRINGS only: the host passes nothing
// of its own realm into the context, so a file finds no `process`, no `require` of Node's and no network there,
// and the context is created with code generation from strings turned off. The one function the host makes is
// the file's factory, which it compiles in this context with `vm.Script` (`factorySource`).

import { compileChecked, engineSyntaxError, factorySource, importsSyntaxError, importTableSource, runCompiled, type CodeFactory, type ImportedModule } from "./runner.js";
import { boundGraph, type CodeRunInput } from "./bounds.js";
import { PYTHON_RUN, PYTHON_SDK, PYTHON_SDK_ROOT, pythonError } from "./python.js";

interface Api {
  /** A TS / TSX / JS / JSX file compiled to the source of its factory (a function expression); `trace` as `CodeRunInput.trace`. */
  compile(path: string, source: string, trace?: boolean): string;
  /** The files a run imports by relative path (JSON `{ path: text }`) as the source of one expression (`importTableSource`). */
  imports(files: string): string;
  /**
   * A syntax error the engine found in a compiled factory (`compile`'s) or in the import table (`imports`'s; `factory`
   * is then null and `files` is the table's JSON), said at the author's line and column. `line` from 1, `column` from 0.
   */
  syntaxError(path: string, source: string, factory: string | null, files: string, message: string, line: number, column: number): string;
  /** Run a factory with the inputs (JSON `{ path, source, inputs }`; the source maps a JSX file) and its imports, and give the declaration back as JSON. */
  finish(factory: CodeFactory, input: string, imports?: Record<string, ImportedModule>): string;
  /** Check a declared graph (JSON) as every run is checked, and give it back as JSON. */
  bound(path: string, graph: string): string;
  /** What a Python run needs (text only). */
  python: { sdk: Record<string, string>; run: string; root: string };
  pythonError(message: string, sources?: Record<string, string>): string;
}

const api: Api = {
  compile: (path, source, trace) => factorySource(compileChecked(path, source, trace)),
  imports: (files) => importTableSource(JSON.parse(files) as Record<string, string>),
  syntaxError: (path, source, factory, files, message, line, column) =>
    (factory === null ? importsSyntaxError(JSON.parse(files) as Record<string, string>, message, line, column) : engineSyntaxError(path, source, factory, message, line, column)).message,
  finish(factory, input, imports) {
    const { path, source, inputs, trace } = JSON.parse(input) as { path: string; source?: string; inputs: Record<string, unknown>; trace?: CodeRunInput["trace"] };
    const logs: string[] = [];
    const run = { path, source: source ?? "", inputs: inputs ?? {}, ...(trace ? { trace } : {}) };
    return JSON.stringify(runCompiled(run, factory, logs, imports ?? {}));
  },
  bound: (path, graph) => JSON.stringify(boundGraph(path, JSON.parse(graph))),
  python: { sdk: PYTHON_SDK, run: PYTHON_RUN, root: PYTHON_SDK_ROOT },
  pythonError,
};

(globalThis as unknown as { __commandagiCode: Api }).__commandagiCode = api;
