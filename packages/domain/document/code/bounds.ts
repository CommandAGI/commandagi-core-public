// What every code run is held to, whatever language it is in: the limits, the file kinds, and the checks
// a declared graph passes before it leaves the sandbox.

import { CODE_OP, CODE_SOURCE_PORT, resolveCodePath, type CodeParam } from "../graph/code.js";
import type { OpGraph } from "../graph/types.js";

/** The bounds a run is held to. The time bound is enforced by whoever runs the worker (`./client.ts`). */
export const CODE_LIMITS = {
  /** Wall-clock time for one TS / JS run, including compiling, from when its worker takes the request. */
  timeoutMs: 10_000,
  /** Wall-clock time for a worker to load and take the request (many load at once when a page opens a folder), or the
   * language's limit when that is longer. A Rust file's compile by the local host is in this bound. */
  startTimeoutMs: 60_000,
  /** Wall-clock time for one Python run, including starting Pyodide (a first start downloads it). */
  pythonTimeoutMs: 60_000,
  /** Wall-clock time for one Rust run in the page, and the bound on the local host compiling it (a first compile builds the SDK). */
  rustTimeoutMs: 180_000,
  /**
   * The source file. Sized for a real board in code: the exocortex hub (10,367 tracks, 1,646 vias, 128 zones) is a
   * 2.7 MB `.pcb.tsx` that declares 13,042 nodes, so this holds a board about three times as large.
   */
  maxSourceBytes: 8_000_000,
  /** The declared graph, as JSON (before the source map is placed). */
  maxGraphBytes: 32_000_000,
  maxNodes: 60_000,
  /** Lines a run may print (kept for the editor). */
  maxLogLines: 200,
} as const;

// What a run takes and gives back. They live here, not in `./runner.ts`, so the page side (`./client.ts`, `./run.ts`)
// names them without loading the runner, which imports the SDK's design primitives (the `sdk/typescript` submodule,
// which no deployable's build fetches).
export interface CodeRunInput {
  /** The file's path, relative to the opened document's folder (what the code node names). */
  path: string;
  source: string;
  inputs: Record<string, unknown>;
  /**
   * The text of each file the file imports by a relative path (its imports' imports too), by path in the frame of
   * `path` (`./imports.ts` gathers them). A run reads no file: a relative import not given here is refused.
   */
  files?: Record<string, string>;
  /**
   * Trace each number the file writes to the props of the elements its helpers make (`./number-probe.ts`): the run
   * takes many runs of the file, within bounds. The 3D editor asks for it, to write an edit into the number that sets it,
   * and gives back the trace its last run made (`CodeRunOutput.trace`): a file that differs from that run's only in
   * the values of its numbers and makes the same elements takes it as it is.
   */
  trace?: boolean | NumberTrace;
  /** False: use the trace given when it holds for this file, and make none (a page makes its traces apart: `./trace.ts`). */
  traceProbes?: boolean;
}

/** A run's trace of a file's numbers, and the key of what it was made of (the file but its numbers' values). */
export interface NumberTrace {
  key: string;
  numbers: import("./helper-record.js").NumberRecord;
}

export interface CodeRunOutput {
  graph: OpGraph;
  params: Record<string, CodeParam>;
  logs: string[];
  /** A document the file declared that is not a graph (a workbook, a page, a company, an RFC, a case); its graph is then empty. */
  document?: CodeDocument;
  /**
   * Every document declared by the module across its default and named exports (content-defined artifact types,
   * independent of filename extension or `export default` alone). Present when one or more exports declare documents.
   */
  documents?: NamedCodeDocument[];
  /** The trace of the file's numbers, when the run was asked for it (`CodeRunInput.trace`). */
  trace?: NumberTrace;
}

/** A document a code file declared, and where each of its parts was written (`ElementSource`s, by key). */
export interface CodeDocument {
  format: string;
  document: Record<string, unknown>;
  sources: Record<string, unknown>;
}

/** A declared document tagged with the module export name (`"default"`, `"main"`, or a named export) that produced it. */
export interface NamedCodeDocument extends CodeDocument {
  exportName: string;
}

/** Check a declared document against the size bound. */
export function boundDocument(path: string, doc: CodeDocument): CodeDocument {
  if (!doc || typeof doc !== "object" || typeof doc.format !== "string" || !doc.document || typeof doc.document !== "object")
    throw new Error(`${path} did not declare a document`);
  const size = JSON.stringify(doc).length;
  if (size > CODE_LIMITS.maxGraphBytes) throw new Error(`${path} declared a document of ${size} bytes (the limit is ${CODE_LIMITS.maxGraphBytes})`);
  return { format: doc.format, document: doc.document, sources: doc.sources && typeof doc.sources === "object" ? doc.sources : {} };
}

/** The file kinds a code node runs, by extension. */
export function codeLanguage(path: string): "ts" | "tsx" | "js" | "jsx" | "py" | "rs" | null {
  const m = /\.(tsx?|jsx?|py|rs)$/i.exec(path);
  return m ? (m[1]!.toLowerCase() as "ts") : null;
}

/** Check a declared graph against the bounds and its shape, and rewrite its code nodes' sources relative to
 *  the opened document. */
export function boundGraph(path: string, graph: OpGraph): OpGraph {
  if (!graph || typeof graph !== "object" || typeof graph.id !== "string" || !graph.nodes || typeof graph.nodes !== "object")
    throw new Error(`${path} did not declare an op graph`);
  const nodes = Object.entries(graph.nodes);
  if (nodes.length > CODE_LIMITS.maxNodes) throw new Error(`${path} declared ${nodes.length} nodes (the limit is ${CODE_LIMITS.maxNodes})`);
  const size = JSON.stringify(graph).length;
  if (size > CODE_LIMITS.maxGraphBytes) throw new Error(`${path} declared a graph of ${size} bytes (the limit is ${CODE_LIMITS.maxGraphBytes})`);
  for (const [id, n] of nodes) {
    if (!n || n.id !== id || typeof n.type !== "string" || !n.inputs || typeof n.inputs !== "object")
      throw new Error(`${path}: node ${id} is not { id, type, inputs }`);
    if (n.type !== CODE_OP) continue;
    const src = n.inputs[CODE_SOURCE_PORT];
    if (typeof src !== "string" || !src) throw new Error(`${path}: code node ${n.id} names no source`);
    n.inputs[CODE_SOURCE_PORT] = resolveCodePath(path, src);
  }
  return graph;
}
