// THE INSIDE OF A RUN — what every sandbox runs on a compiled file: its one scope (`require` answers the SDK and the
// importers only, and the files it imports by relative path (`./imports.ts`); `console` is captured), the SDK's `declarationOf`, and the bounds. No compiler: the file arrives
// compiled (`./runner.ts` `compileChecked`). Thus the cloud's QuickJS context (`./quickjs-context.ts`) carries the SDK
// and these checks but not sucrase, and the browser's worker and the host's vm context run the same functions through
// `./runner.ts` `runCompiled`.
//
// PURE: no DOM, no I/O.

import * as design from "commandagi/src/design/index";
import * as jsxRuntime from "commandagi/src/design/jsx-runtime";
import { registerVocabulary } from "commandagi/src/design/documents";
import { triggersVocabulary } from "./triggers.js";
import { attachmentsVocabulary } from "./attachments.js";
import { elementValue, type ChangePath, type ElementChange } from "./element-changes.js";
import { boundable, childrenOf, compareRuns, declareStep, declareWhole, type Compared, type NodeSets, type RawGraph, type StepPatch, type StepRefusal } from "./declare-step.js";
import { boundDocument, boundGraph, CODE_LIMITS, type CodeDocument, type CodeRunInput, type CodeRunOutput, type NamedCodeDocument, type NumberTrace } from "./bounds.js";
import { resolveImport } from "./imports.js";
import { callEvaluations, HELPER_MODULE, leafKey, type HelperRecord, type HelperTable, type LeafPath } from "./helper-record.js";
import { probeNumbers, PROBE_LIMITS, probeClock, type Snapshot } from "./number-probe.js";
import type { CodeParam } from "../graph/code.js";
import type { OpGraph } from "../graph/types.js";

// A thread's triggers (`triggers.tsx`) and attachments (`attachments.tsx`) are documents a run declares: their vocabularies join the SDK's registry here,
// in the one module every runner (the cloud's QuickJS, the browser's worker, the host's sandbox) runs a file through.
// The SDK's own vocabularies (tasks, mounts, evals …) register themselves when `design` is imported.
registerVocabulary(triggersVocabulary);
registerVocabulary(attachmentsVocabulary);

/**
 * The modules a code file may import, by specifier. `evaluations` counts each JSX element's runs by its index; `trace`
 * marks each element a helper makes inside a call the file's text writes (`./helper-calls.ts`).
 */
export function sandboxModules(evaluations?: Map<number, number>, trace?: HelperTrace): Record<string, unknown> {
  const designModule = { __esModule: true, ...design };
  const counted = (fn: typeof jsxRuntime.jsx): typeof jsxRuntime.jsx => (type, props, key) => {
    const at = props?.__source;
    if (evaluations && typeof at === "number") evaluations.set(at, (evaluations.get(at) ?? 0) + 1);
    if (!trace || typeof type !== "string") return fn(type, props, key);
    if (trace.sink) {
      const el = fn(type, props, key);
      trace.sink.push(el);
      return el;
    }
    const top = trace.stack.at(-1);
    if (!top) return fn(type, props, key);
    if (trace.probe) {
      const el = fn(type, props, key);
      if (at === undefined) trace.probe.push(snapshotOf(type, props));
      return el;
    }
    let p = props;
    if (at === undefined) {
      const id = (props as { id?: unknown } | null)?.id;
      const n = trace.record.made.push({ call: top.k, run: trace.record.calls[top.k]?.count ?? 0, ...(typeof id === "string" ? { id } : {}), feeds: {} }) - 1;
      trace.made.push(snapshotOf(type, props));
      top.mine.push([top.all.length, n]);
      p = { ...props, __source: { helper: n } };
    }
    const el = fn(type, p, key);
    for (const f of trace.stack) f.all.push(el);
    return el;
  };
  const runtime = { __esModule: true, ...jsxRuntime, jsx: counted(jsxRuntime.jsx), jsxs: counted(jsxRuntime.jsxs), jsxDEV: counted(jsxRuntime.jsxDEV) };
  const jscad = { __esModule: true, default: design.jscadModeling, ...design.jscadModeling };
  const replicad = { __esModule: true, default: design.replicadModule, ...design.replicadModule };
  return {
    "commandagi/design": designModule,
    commandagi: designModule,
    "commandagi/jsx-runtime": runtime,
    "commandagi/jsx-dev-runtime": runtime,
    "@jscad/modeling": jscad,
    replicad,
    tscircuit: { __esModule: true },
    // A tscircuit file may still `import React from "react"` (it compiles with the automatic runtime, so this is unused).
    react: { __esModule: true, default: {} },
    [HELPER_MODULE]: {
      __esModule: true,
      trace: (table: HelperTable) => helperCall(trace, table),
      declared: (k: number, value: unknown) => declaredByCall(k, value, evaluations),
      // The file's numbers (`./file-numbers.ts`): as written, or as a probe moved them.
      numbers: (written: number[]) => {
        if (!trace) return written;
        trace.numbers ??= written;
        return trace.moved ?? written;
      },
    },
  };
}

/**
 * A call of the SDK ran (`./call-source.ts`): the node of a part or a circuit it returned keeps the call, unless a call
 * inside it already did (`subtract(plate, cylinder(…))` returns the cylinder). Other graphs' nodes are not edited by call.
 */
function declaredByCall(k: number, value: unknown, evaluations?: Map<number, number>): unknown {
  const key = callEvaluations(k);
  if (evaluations) evaluations.set(key, (evaluations.get(key) ?? 0) + 1);
  if (value instanceof design.NodeRef && (value.scope.meta.domain === "cad" || value.scope.meta.domain === "eda")) {
    const node = value.scope.nodes[value.id];
    if (node && node.meta?.source === undefined) node.meta = { ...node.meta, source: { call: k } };
  }
  return value;
}

// ── The helpers' elements (`./helper-calls.ts`) ─────────────────────────────────────────────────────────────────────

/** A call of the file's text running now: the elements made inside it, and those its helper made itself (index, marker). */
interface Frame {
  k: number;
  all: unknown[];
  mine: [at: number, made: number][];
}
interface CallRecord {
  k: number;
  self: unknown;
  fn: (...args: unknown[]) => unknown;
  args: unknown[];
}
/** One run's trace: the record it returns, the calls running now, and the elements a probe makes (`sink`). */
export interface HelperTrace {
  record: HelperRecord;
  table: HelperTable;
  stack: Frame[];
  sink: unknown[] | null;
  results: WeakMap<object, CallRecord>;
  /** Helper calls the probes may still make in this run. */
  budget: number;
  /** The elements the markers name, as `./number-probe.ts` compares them. */
  made: Snapshot;
  /** The file's numbers as written (when it was instrumented with them), and as a probe run moved them. */
  numbers?: number[];
  moved?: number[];
  /** A probe run of the file's numbers: the elements helpers made, in the markers' order (no marker is given). */
  probe?: Snapshot;
}
/** The probes one run may make: past this a file's other helper values are not traced, and are refused by name. */
const PROBE_BUDGET = 4000;

export function helperTrace(): HelperTrace {
  return { record: { calls: {}, made: [], leaves: {} }, table: [], stack: [], sink: null, results: new WeakMap(), budget: PROBE_BUDGET, made: [] };
}

function snapshotOf(type: unknown, props: unknown): Snapshot[number] {
  const { children: _c, __source: _s, ...rest } = (props ?? {}) as Record<string, unknown>;
  return { type, props: rest };
}

const valueAt = (v: unknown, path: LeafPath): unknown => path.reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k as string] : undefined), v);
/** `args` with the leaf at `path` set to `x`; only the arrays and objects along the path are copied. */
function withLeaf(args: unknown[], path: LeafPath, x: number): unknown[] {
  const put = (v: unknown, i: number): unknown => {
    if (i === path.length) return x;
    const copy = (Array.isArray(v) ? [...v] : { ...(v as Record<string, unknown>) }) as Record<string, unknown>;
    copy[path[i] as string] = put(copy[path[i] as string], i + 1);
    return copy;
  };
  return put(args, 0) as unknown[];
}
/** A rate as the simple fraction it is (a helper halves a diameter; a probe's rounding is 1e-6 of a millimetre). */
function snapped(rate: number): number {
  for (let q = 1; q <= 64; q++) {
    const p = Math.round(rate * q);
    if (Math.abs(p / q - rate) <= 1e-5 * Math.max(1, Math.abs(rate))) return p / q;
  }
  return rate;
}
const stable = (v: unknown): string => {
  try {
    return JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x)) ?? "";
  } catch {
    return String(v);
  }
};
const propsOf = (el: unknown): Record<string, unknown> => {
  const { children: _c, ...rest } = ((el as { props?: Record<string, unknown> })?.props ?? {}) as Record<string, unknown>;
  return rest;
};

/** The function an instrumented file calls each helper through: it runs the call, then traces the elements it made. */
function helperCall(trace: HelperTrace | undefined, table: HelperTable) {
  if (trace) trace.table = table;
  return (k: number, self: unknown, fn: (...a: unknown[]) => unknown, ...args: unknown[]): unknown => {
    if (!trace || trace.sink) return Reflect.apply(fn, self, args);
    if (trace.probe) {
      trace.stack.push({ k, all: [], mine: [] });
      try {
        return Reflect.apply(fn, self, args);
      } finally {
        trace.stack.pop();
      }
    }
    const ran = (trace.record.calls[k] ??= { count: 0, values: args.flatMap((a, i) => (typeof a === "string" || typeof a === "boolean" ? [] : [i])) });
    if (ran.count < 64) (ran.texts ??= []).push(args.slice(0, 8).map((a) => (typeof a === "string" ? a : null)));
    ran.count++;
    const frame: Frame = { k, all: [], mine: [] };
    trace.stack.push(frame);
    let result: unknown;
    try {
      result = Reflect.apply(fn, self, args);
    } finally {
      trace.stack.pop();
    }
    const rec: CallRecord = { k, self, fn, args };
    if (result && typeof result === "object") trace.results.set(result, rec);
    // A probe runs the helper again: only a helper that gives back what it makes may be run again. One that puts its
    // elements into a list it is handed (`addBeam(parts, …)`) would put them there again at each probe: every element
    // it made was declared twice and more (2026-11-21, a building library's `member(p, …)`: 19 copies of each).
    if (frame.mine.length && givesBack(result, frame.all)) probe(trace, frame, rec);
    return result;
  };
}

/** Whether every element a call made is in what it returned (its arrays, and the elements' children), at any depth. */
function givesBack(result: unknown, made: unknown[]): boolean {
  if (!made.length) return true;
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number): void => {
    if (!v || typeof v !== "object" || seen.has(v) || depth > 64 || seen.size > 200_000) return;
    seen.add(v);
    if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else {
      const children = (v as { props?: { children?: unknown } }).props?.children;
      if (children !== undefined) walk(children, depth + 1);
    }
  };
  walk(result, 0);
  return made.every((el) => !el || typeof el !== "object" || seen.has(el));
}

/** Each number of a call's arguments (and of the calls it is given): its key, its value, and the call run again with it moved. */
function leavesOf(trace: HelperTrace, rec: CallRecord): { key: string; value: number; again: (x: number) => unknown }[] {
  const t = trace.table[rec.k];
  if (!t) return [];
  const out: { key: string; value: number; again: (x: number) => unknown }[] = [];
  for (const path of [...t.lits, ...t.comp]) {
    const v = valueAt(rec.args, path);
    if (typeof v === "number" && Number.isFinite(v)) out.push({ key: leafKey(rec.k, path), value: v, again: (x) => Reflect.apply(rec.fn, rec.self, withLeaf(rec.args, path, x)) });
  }
  for (const [i, k2] of Object.entries(t.nested)) {
    const given = rec.args[Number(i)];
    const inner = given && typeof given === "object" ? trace.results.get(given) : undefined;
    if (!inner || inner.k !== k2) continue;
    for (const l of leavesOf(trace, inner))
      out.push({ ...l, again: (x) => Reflect.apply(rec.fn, rec.self, rec.args.map((a, j) => (j === Number(i) ? l.again(x) : a))) });
  }
  return out;
}

/**
 * Move each number of the call a little each way and run it again: each prop of the elements its helper made that moves
 * is fed by that number, at the rate it moves (null when the two ways disagree: not in proportion).
 */
function probe(trace: HelperTrace, frame: Frame, rec: CallRecord): void {
  const mine = new Map(frame.mine);
  for (const leaf of leavesOf(trace, rec)) {
    if (trace.budget < 2) return;
    const d = leaf.value === 0 ? 0.05 : Math.abs(leaf.value) * 0.05;
    const runs: unknown[][] = [];
    for (const step of [d, -d]) {
      trace.budget--;
      trace.sink = [];
      try {
        leaf.again(leaf.value + step);
        runs.push(trace.sink);
      } catch {
        // The helper refuses the moved value: this number is not traced.
      } finally {
        trace.sink = null;
      }
    }
    if (runs.length < 2) continue;
    const seen = (trace.record.leaves[leaf.key] ??= { touches: 0, shapes: false });
    if (runs.some((r) => r.length !== frame.all.length || r.some((el, i) => (el as { type?: string })?.type !== (frame.all[i] as { type?: string })?.type))) {
      seen.shapes = true;
      continue;
    }
    frame.all.forEach((el, i) => {
      const was = propsOf(el), up = propsOf(runs[0]![i]), down = propsOf(runs[1]![i]);
      const made = mine.get(i);
      for (const prop of new Set([...Object.keys(was), ...Object.keys(up), ...Object.keys(down)])) {
        const o = was[prop], a = up[prop], b = down[prop];
        let rate: number | null;
        if (typeof o === "number" && typeof a === "number" && typeof b === "number") {
          if (a === o && b === o) continue;
          const r1 = (a - o) / d, r2 = (o - b) / d;
          rate = Math.abs(r1 - r2) <= 1e-4 * Math.max(1, Math.abs(r1)) ? snapped((r1 + r2) / 2) : null;
        } else if (stable(o) === stable(a) && stable(o) === stable(b)) continue;
        else rate = null;
        seen.touches++;
        if (made !== undefined) (trace.record.made[made]!.feeds[prop] ??= []).push([leaf.key, rate]);
      }
    });
  }
}

/** A compiled file as a function of its one scope. */
export type CodeFactory = (
  require: (spec: string) => unknown,
  module: { exports: Record<string, unknown> },
  exports: Record<string, unknown>,
  console: Record<string, (...args: unknown[]) => void>,
) => void;

/** The compiled file wrapped as a function expression of its one scope (what a host compiles in its sandbox). */
export function factorySource(js: string): string {
  return `(function (require, module, exports, console) {\n${js}\n})`;
}

const STEM = /\.(part|circuit|graph|sch|pcb|3d|draw|nest|paint|img|sheet|page|deck|vid|mus|company|rfc|case|opgraph|dashboard|geo)?\.?(tsx?|jsx?)$/i;

/** What a compiled file declared, checked, before its elements are placed in the text: how often each element ran, by index. */
export interface Declared extends CodeRunOutput {
  evaluations: Record<number, number>;
  /** What the run traced of the elements helpers made in calls the file writes (`./helper-calls.ts`). */
  helpers?: HelperRecord;
}

/** A file a run may import by a relative path, compiled by the host: its factory, or a JSON file's value. */
export type ImportedModule = CodeFactory | { json: unknown };

const NON_ARTIFACT_EXPORTS = new Set(["__esModule", "params", "getParameterDefinitions"]);

function readDocumentValue(raw: unknown, inputs: Record<string, unknown>, replicad?: unknown): CodeDocument | null {
  if (raw === undefined || raw === null) return null;
  let value: unknown = raw;
  if (typeof value === "function") {
    value = replicad ? (value as (r: unknown, p: unknown) => unknown)(replicad, inputs) : (value as (p: unknown) => unknown)(inputs);
  }
  const office = design.isOfficeRoot(value) ? design.readOffice(value) : null;
  const doc = office ? ("document" in office ? office.document : null) : (design.documentOf(value) ?? design.ontologyDocumentOf(value));
  return (doc as CodeDocument | null) ?? null;
}

/** Collect every declared document exported by a module (default, main, and named exports) so artifact typing depends on code, not filenames or default-only conventions. */
function collectNamedDocuments(
  path: string,
  exports: Record<string, unknown>,
  inputs: Record<string, unknown>,
  replicad: unknown,
  primary?: { exportName: string; doc?: CodeDocument },
): NamedCodeDocument[] {
  const found: NamedCodeDocument[] = [];
  if (primary?.doc) found.push({ ...primary.doc, sources: { ...primary.doc.sources }, exportName: primary.exportName });
  for (const [exportName, raw] of Object.entries(exports)) {
    if (NON_ARTIFACT_EXPORTS.has(exportName)) continue;
    if (primary && exportName === primary.exportName) continue;
    try {
      const doc = readDocumentValue(raw, inputs, replicad);
      if (doc) found.push({ ...boundDocument(path, doc), exportName });
    } catch {
      // Named helper functions that are not self-contained artifact declarations are skipped.
    }
  }
  return found;
}

/** Run a compiled file's factory and read its declaration, held to the bounds. `imports` are its relative imports, by path. */
export function declareCompiled(input: CodeRunInput, factory: CodeFactory, logs: string[] = [], imports: Record<string, ImportedModule> = {}): Declared {
  const { path, inputs } = input;
  const { exports, imported, evaluations, trace } = loadModule(path, factory, logs, imports, helperTrace());
  const options = declarationOptions(path, imported);
  const hasPrimaryExport = exports.default !== undefined || exports.main !== undefined;
  let graph: OpGraph;
  let params: Record<string, CodeParam>;
  let declared: CodeDocument | undefined;
  let documents: NamedCodeDocument[];
  if (hasPrimaryExport) {
    const res = design.declarationOf(exports, inputs, options);
    graph = boundGraph(path, res.graph as OpGraph);
    params = res.params as Record<string, CodeParam>;
    declared = res.document ? boundDocument(path, res.document) : undefined;
    const primaryName = exports.default !== undefined ? "default" : "main";
    documents = collectNamedDocuments(path, exports, inputs, options.replicad, { exportName: primaryName, doc: declared });
  } else {
    documents = collectNamedDocuments(path, exports, inputs, options.replicad);
    if (documents.length > 0) {
      const first = documents[0]!;
      declared = { format: first.format, document: first.document, sources: { ...first.sources } };
      graph = boundGraph(path, { id: options.name ?? "Document", nodes: {} } as OpGraph);
      params = {};
    } else {
      const res = design.declarationOf(exports, inputs, options);
      graph = boundGraph(path, res.graph as OpGraph);
      params = res.params as Record<string, CodeParam>;
      declared = res.document ? boundDocument(path, res.document) : undefined;
    }
  }
  let numberTrace: NumberTrace | undefined;
  if (input.trace && trace.numbers && trace.made.length) {
    const numbers = tracedNumbers(input, factory, imports, trace.numbers, trace.made, probeRun(path, factory, imports, inputs, options));
    if (numbers) {
      trace.record.numbers = numbers.numbers;
      numberTrace = numbers;
    }
  }
  return {
    graph,
    params,
    logs,
    ...(declared ? { document: declared } : {}),
    ...(documents.length ? { documents } : {}),
    evaluations: Object.fromEntries(evaluations),
    ...(trace.record.made.length ? { helpers: trace.record } : {}),
    ...(numberTrace ? { trace: numberTrace } : {}),
  };
}

/**
 * What a step whose elements have another shape declares (`./declare-step.ts`): the graph before `placeSources`, how
 * often each element ran, and what changed in the graph. `whole`: the SDK read every element (the step could not be
 * read element by element).
 */
export interface StepDeclared {
  /** The whole graph: when the step was read whole (`whole`). */
  graph?: OpGraph;
  /**
   * Else what differs from the run before's graph, which the page holds placed: the graph's id and view, its nodes'
   * order, the nodes added or changed (`fresh`, as the SDK made them), and each kept node's own `meta` before it was
   * placed (the element indices and helper markers its sources name; null: none). The kept nodes' inputs are the page's,
 * but for the numbers a step set in them (`sets`: a node whose numbers alone changed is not sent).
   */
  parts?: { id: string; meta?: Record<string, unknown>; order: string[]; fresh: Record<string, OpGraph["nodes"][string]>; kept: Record<string, Record<string, unknown> | null>; sets: NodeSets };
  evaluations: Record<number, number>;
  helpers?: HelperRecord;
  patch: StepPatch;
  /** Why the step was read whole, not from the run before (`./declare-step.ts` StepRefusal). */
  whole?: StepRefusal | "unread";
}
/** One edit's value trace (`ElementSession.step`): the numbers that changed (null: another shape) and each run's helper record. */
export interface ElementStep {
  changes: ElementChange[] | null;
  before: HelperRecord;
  after: HelperRecord;
  /** Another shape: what the run after declares, read from the run before (`./declare-step.ts`); absent when it fails. */
  declared?: StepDeclared;
}
/** A file held open for its value traces: the numbers it was compiled with (`./file-numbers.ts`), and its runs with others. */
export interface ElementSession {
  numbers: number[] | null;
  /** The elements made with `moved` against those made with `base` (each a value for every number of the file). */
  step(base: number[], moved: number[]): ElementStep | null;
  /**
   * The value at `target` (`./element-changes.ts` elementValue) in a run with each of `runs` (a value for every number of the
   * file): null for a run that fails, or has no such value. An edit of one value finds the numbers that move it.
   */
  values(target: { id: string; prop: ChangePath }, runs: number[][]): (number | null)[];
  /** Read the opened run's elements into its graph now (the SDK's whole reading), so a later shape step pays only its own. */
  prime(): boolean;
}

/**
 * A 3D document held open for the value traces of its edits (`./literal-edit.ts` elementEditGraph): its default export
 * run with the file's numbers read from the table it was compiled with (`./runner.ts` compileNumbered), and run again
 * with others moved, without the SDK's reading of its elements into a graph (most of a run). Each step compares the
 * elements of the two runs (`./element-changes.ts`), so only the changes leave the sandbox. A step to elements of
 * another shape is declared from the run before it (`./declare-step.ts`): only the elements that changed are read.
 * Null when the file is not a 3D document made by a plain function (parameters, replicad, JSCAD, a graph).
 */
export function elementSession(input: CodeRunInput, factory: CodeFactory, imports: Record<string, ImportedModule> = {}): ElementSession | null {
  const { path, inputs } = input;
  let name = "Part";
  type Run = { key: string; tree: design.DesignElement; helpers: HelperRecord; numbers: number[] | null; evaluations: Map<number, number>; graph?: RawGraph | null };
  const made = (moved?: number[]): Omit<Run, "key"> | null => {
    const t = helperTrace();
    if (moved) t.moved = moved;
    const { exports, imported, trace, evaluations } = loadModule(path, factory, [], imports, t);
    const value = exports.default ?? exports.main;
    if (typeof value !== "function" || exports.params || exports.getParameterDefinitions || imported.has("replicad") || imported.has("@jscad/modeling")) return null;
    const root = (value as (p: unknown) => unknown)(inputs ?? {});
    if (!design.isThreeD(root)) return null;
    name = declarationOptions(path, imported).name;
    return { tree: root, helpers: trace.record, numbers: trace.numbers ?? null, evaluations };
  };
  const first = made();
  if (!first) return null;
  // The runs a step may start from: the one the file opened with, and the last (a drag steps from each to the next).
  const opened: Run = { key: JSON.stringify(first.numbers), ...first };
  let last = opened;
  /** A run's graph: read from the opened run's, else whole; null when the SDK refuses its elements. */
  const graphOf = (run: Run): RawGraph | null => {
    if (run.graph !== undefined) return run.graph;
    const from = run !== opened && opened.graph ? declareStep({ tree: opened.tree, graph: opened.graph }, run.tree, name) : null;
    try {
      run.graph = from?.graph ?? declareWhole(run.tree, name);
    } catch {
      run.graph = null;
    }
    return run.graph;
  };
  const shaped = (from: Run, now: Run, known: Compared): StepDeclared | undefined => {
    const before = graphOf(from);
    let whole: StepRefusal | "unread" | undefined = before ? undefined : "unread";
    const stepped = before ? declareStep({ tree: from.tree, graph: before }, now.tree, name, (r) => void (whole ??= r), known) : null;
    let graph = stepped?.graph;
    if (!graph) {
      try {
        graph = declareWhole(now.tree, name);
        whole ??= "unread";
      } catch {
        now.graph = null;
        return undefined;
      }
    }
    now.graph = graph;
    const patch = stepped?.patch ?? { added: Object.keys(graph.nodes).filter((id) => !before?.nodes[id]), removed: Object.keys(before?.nodes ?? {}).filter((id) => !graph!.nodes[id]), changed: [], read: childrenOf(now.tree.props.children)?.length ?? 0, set: 0 };
    // Read from the run before: only what differs leaves the sandbox (the Router's whole graph is 240 kB of JSON).
    let parts: StepDeclared["parts"];
    if (stepped) {
      const fresh: NonNullable<StepDeclared["parts"]>["fresh"] = {}, kept: NonNullable<StepDeclared["parts"]>["kept"] = {};
      const changed = new Set(stepped.patch.changed);
      for (const [id, n] of Object.entries(graph.nodes)) {
        if (!before!.nodes[id] || (changed.has(id) && !stepped.sets[id])) fresh[id] = n as unknown as OpGraph["nodes"][string];
        else kept[id] = (n.meta as Record<string, unknown> | undefined) ?? null;
      }
      parts = { id: graph.id, ...(graph.meta ? { meta: graph.meta } : {}), order: Object.keys(graph.nodes), fresh, kept, sets: stepped.sets };
    }
    return {
      // Bounded where it is placed (`./literal-edit.ts` shapeEditGraph): its size is read there, not stringified twice here.
      ...(parts ? { parts } : { graph: boundable(graph) }),
      evaluations: Object.fromEntries(now.evaluations),
      ...(now.helpers.made.length ? { helpers: now.helpers } : {}),
      patch,
      ...(!stepped && whole ? { whole } : {}),
    };
  };
  return {
    numbers: first.numbers,
    step(base, moved) {
      const key = JSON.stringify(base);
      let from = last.key === key ? last : opened.key === key ? opened : null;
      if (!from) {
        const again = made(base);
        if (!again) return null;
        from = { key, ...again };
      }
      const got = made(moved);
      if (!got) return null;
      const now: Run = { key: JSON.stringify(moved), ...got };
      // Each element compared once: the numbers that changed, else (another shape) each element's own comparison.
      const { changes, known } = compareRuns(from.tree, now.tree, helpersMade(from.helpers) !== helpersMade(now.helpers));
      const out: ElementStep = { changes, before: from.helpers, after: now.helpers };
      if (!changes) {
        const declared = shaped(from, now, known);
        if (declared) out.declared = declared;
      }
      last = now;
      return out;
    },
    values(target, runs) {
      return runs.map((moved) => {
        try {
          const run = made(moved);
          return run ? elementValue(run.tree, target.id, target.prop) : null;
        } catch {
          return null;
        }
      });
    },
    prime: () => graphOf(opened) !== null,
  };
}

/** What a run's helpers made, in order: two runs whose helpers made the same number their elements alike. */
const helpersMade = (r: HelperRecord) => r.made.map((m) => `${m.call}:${m.run ?? ""}:${m.id ?? ""}`).join("\n");

const declarationOptions = (path: string, imported: Set<string>) => ({
  name: (path.split("/").pop() ?? path).replace(STEM, "") || "Part",
  ...(imported.has("replicad") ? { replicad: design.replicadModule } : {}),
});

/** One probe run: the file again with its numbers moved, and the elements helpers made (null: it failed). */
function probeRun(path: string, factory: CodeFactory, imports: Record<string, ImportedModule>, inputs: Record<string, unknown>, options: { name: string; replicad?: unknown }) {
  return (moved: number[]): Snapshot | null => {
    const t = helperTrace();
    t.moved = moved;
    t.probe = [];
    try {
      const run = loadModule(path, factory, [], imports, t);
      if (!madeByCall(run.exports, inputs, options)) design.declarationOf(run.exports, inputs, options);
      return t.probe;
    } catch {
      return null;
    }
  };
}

/** A file ready for probe runs made one by one by its host (`./quickjs.ts` openQuickJSProbe). */
export interface OpenedProbe {
  key: string;
  numbers: number[];
  made: Snapshot;
  run(moved: number[]): Snapshot | null;
}

/** Run the file once and hold what its probe runs need; null when it has nothing to trace. */
export function openNumberProbe(input: CodeRunInput, factory: CodeFactory, imports: Record<string, ImportedModule> = {}): OpenedProbe | null {
  const { path, inputs } = input;
  const { exports, imported, trace } = loadModule(path, factory, [], imports, helperTrace());
  const options = declarationOptions(path, imported);
  design.declarationOf(exports, inputs, options);
  if (!trace.numbers || !trace.made.length) return null;
  return { key: traceKey(input, factory, imports, trace.numbers, trace.made), numbers: trace.numbers, made: trace.made, run: probeRun(path, factory, imports, inputs, options) };
}

/**
 * Run a compiled file's factory in its one scope: its exports, what it imported, and how often each element ran. A
 * relative import is answered from `imports` (the files the host gathered, `./imports.ts`), each run once and shared.
 */
function loadModule(path: string, factory: CodeFactory, logs: string[], imports: Record<string, ImportedModule>, trace: HelperTrace) {
  const evaluations = new Map<number, number>();
  const modules = sandboxModules(evaluations, trace);
  const imported = new Set<string>();
  const loaded = new Map<string, { exports: Record<string, unknown> }>();
  const say = (...args: unknown[]) => {
    if (logs.length < CODE_LIMITS.maxLogLines) logs.push(args.map((a) => (typeof a === "string" ? a : safeJson(a))).join(" "));
  };
  const cons = { log: say, info: say, warn: say, error: say, debug: say };
  const requireFrom = (from: string) => (spec: string): unknown => {
    if (spec.startsWith("./") || spec.startsWith("../")) {
      const target = resolveImport(from, spec);
      const have = loaded.get(target);
      if (have) return have.exports;
      const given = Object.prototype.hasOwnProperty.call(imports, target) ? imports[target] : undefined;
      if (given === undefined) throw new Error(`${from} imports ${spec} (${target}), which this run was not given: a runner gathers a file's relative imports before it runs it`);
      if (typeof given !== "function") return given.json;
      // Registered before it runs, so an import cycle sees the exports made so far (as CommonJS does).
      const mod: { exports: Record<string, unknown> } = { exports: {} };
      loaded.set(target, mod);
      given(requireFrom(target), mod, mod.exports, cons);
      return mod.exports;
    }
    if (!(spec in modules))
      throw new Error(spec.startsWith("/")
        ? `${from} imports ${spec}: a code file imports another file by a path relative to itself ("./x.tsx", "../x.tsx")`
        : `a code file imports commandagi/design, @jscad/modeling, replicad and files by relative path (not ${spec})`);
    imported.add(spec);
    return modules[spec];
  };
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  // The file's one scope: its imports come through `require`; `console` is captured.
  factory(requireFrom(path), mod, mod.exports, cons);
  return { exports: mod.exports, imported, evaluations, trace };
}

// ── The file's own numbers (`./file-numbers.ts`, `./number-probe.ts`) ────────────────────────────────────────────

const clock = probeClock;

/**
 * Make a file's elements as `design.declarationOf` does, without reading them into a graph (most of a run's time): call
 * its default export. False when that is not all the run does (parameters, a component an element names, no function).
 */
function madeByCall(mod: Record<string, unknown>, inputs: Record<string, unknown>, options: { replicad?: unknown }): boolean {
  const value = mod.default ?? mod.main;
  if (typeof value !== "function" || mod.params || mod.getParameterDefinitions) return false;
  const made = options.replicad ? (value as (r: unknown, p: unknown) => unknown)(options.replicad, inputs) : (value as (p: unknown) => unknown)(inputs);
  const open: unknown[] = [made];
  for (let seen = 0; open.length && seen < 200_000; seen++) {
    const v = open.pop();
    if (Array.isArray(v)) open.push(...v);
    else if (v && typeof v === "object" && "type" in v && "props" in v) {
      if (typeof (v as { type: unknown }).type === "function") return false;
      open.push((v as { props: { children?: unknown } }).props?.children);
    }
  }
  return !open.length;
}

/**
 * The trace of the file's numbers: the one the run was given back (`CodeRunInput.trace`), when the file is the same but
 * for the values of its numbers and makes the same elements (an edit of a number, an undo), else a probe of it.
 */
function tracedNumbers(input: CodeRunInput, factory: CodeFactory, imports: Record<string, ImportedModule>, numbers: number[], made: Snapshot, run: (moved: number[]) => Snapshot | null): NumberTrace | null {
  const key = traceKey(input, factory, imports, numbers, made);
  const given = input.trace;
  if (given && typeof given === "object" && given.key === key) return given;
  if (input.traceProbes === false) return null;
  const record = probeNumbers(numbers, made, run, { ...PROBE_LIMITS, now: clock });
  return record ? { key, numbers: record } : null;
}

/** What a trace is good for: the file but the values of its numbers, its inputs, its imports, the elements it makes. */
function traceKey(input: CodeRunInput, factory: CodeFactory, imports: Record<string, ImportedModule>, numbers: number[], made: Snapshot): string {
  return digest([
    input.path,
    safeJson(input.inputs),
    String(factory).replace(/__commandagiN = [^[]*\[[^\]]*\]/, ""),
    String(numbers.length),
    ...Object.entries(imports).map(([p, m]) => `${p}\0${typeof m === "function" ? String(m) : safeJson(m.json)}`),
    ...made.map((el) => `${String(el.type)}#${String(el.props.id ?? "")}`),
  ].join("\0"));
}

/** A short digest of a text (FNV-1a, two lanes): the key a trace is given back under. */
function digest(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}
