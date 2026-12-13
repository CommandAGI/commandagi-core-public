// CODE NODES — a part of the graph authored as a source file (docs/wave-h.md §3).
//
// A code node is a node of the built-in `code` op (registered in every registry, like `input`). Its one
// input that is its own is `source`: a path to a `.ts` / `.tsx` / `.js` / `.jsx` / `.py` file, relative to
// the document that holds the node. Every OTHER port on the node is an input the file is run with (a
// literal, or a wire like any other port). Running the file — in a sandbox the host provides, never here —
// returns an op-graph subgraph declared with the CommandAGI SDK's primitives; the engine evaluates that
// subgraph, and the node outputs what it defines. In a graph editor the node is ONE OPAQUE BLOCK showing its
// file: the subgraph is not the document's, it is the file's, and it is edited by editing the file.
//
// Evaluation is synchronous and pure, but running a file is neither, so the two are bridged exactly as a
// live instance is (`./instance.ts`):
//   1. RUN (async, the host's): `CodeRun(source, inputs)` reads the file, runs it in the sandbox and gives
//      back a {@link CodeEntry} — the subgraph, the parameters the file declares, and the file's content
//      hash. Hosts cache by that hash plus the inputs (`../code/run.ts`).
//   2. EVALUATE (sync): `evaluateGraph(…, { code: resolver })` looks a node up by (source, inputs). A hit
//      evaluates the subgraph with the same registry; a miss is REPORTED (`codeRequests`), never guessed,
//      and {@link evaluateGraphWithCode} runs the misses and evaluates again.
// A node's memo key includes the file's content hash, so an edit to the file re-evaluates it and nothing
// else, and an unchanged file with unchanged inputs is never run twice.
//
// Engines that read a graph's STRUCTURE instead of evaluating it (the circuit views, the 3D kernel's
// feature list) use {@link expandCode}: the subgraph's nodes are merged in under the code node's id
// (`<code id>/<node id>`), marked `meta.code`, and never written back — {@link collapseCode} drops them
// again before a save, and refuses a save in which one of them was edited, naming the file to edit.

import { canonical } from "./hash.js";
import { isWire, type GraphNode, type OpGraph, type PortBinding } from "./types.js";
import type { OpDef } from "./registry.js";

/** The op type of a code node. */
export const CODE_OP = "code";
/** The port holding the source file's path (relative to the document that holds the node). */
export const CODE_SOURCE_PORT = "source";
/**
 * `meta` key on an expanded code node: the map of its file's calls, which a Python or Rust run computes
 * (`graph.meta.sourceMap`; `../code/source-map.ts`). The merged nodes keep their `meta.source`; with the map beside
 * them an edit to what the file declares is written into it (a JSX file is scanned when it is written, and has none).
 */
export const CODE_MAP_META = "sourceMap";

/** `meta` key on a node an expansion merged in: the id of the code node that declared it. */
export const CODE_META = "code";
/** The file extensions a code node runs. `.py` runs under Pyodide; `.rs` is compiled by the local host (on the hosted site, the platform). */
export const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".py", ".rs"] as const;

/** A parameter a code file declares (`export const params = { width: { default: 40, unit: "mm" } }`). */
export interface CodeParam {
  default: unknown;
  label?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  doc?: string;
}

/** What running a file gave: its subgraph and declared parameters, or why it failed. */
export interface CodeEntry {
  /** The file's content hash (what the result was computed from). */
  hash: string;
  graph?: OpGraph;
  params?: Record<string, CodeParam>;
  /** The run failed (a thrown error, a timeout, a refused import, an invalid graph). */
  error?: string;
  /** Anything the file printed, kept for the editor to show. */
  logs?: string[];
}

/** Run a code file with these inputs (the host's sandbox). */
export type CodeRun = (source: string, inputs: Record<string, unknown>) => Promise<CodeEntry>;

/** A parameter a file declares, as a PORT on its code block: typed by its default, holding that default until a
 *  literal is written on the node or a wire drives it (a wire overrides both). */
export interface CodeParamPort {
  id: string;
  type: "number" | "boolean" | "string" | "any";
  default: unknown;
  label?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  doc?: string;
}

/** The ports a file's declared parameters give its code block, in the order the file declares them. `source` is
 *  never one (it is the node's own port). */
export function codeParamPorts(params: Record<string, CodeParam> | undefined | null): CodeParamPort[] {
  const out: CodeParamPort[] = [];
  for (const [id, p] of Object.entries(params ?? {})) {
    if (id === CODE_SOURCE_PORT || !p || typeof p !== "object") continue;
    const d = p.default;
    const type = typeof d === "number" ? "number" : typeof d === "boolean" ? "boolean" : typeof d === "string" ? "string" : "any";
    out.push({
      id,
      type,
      default: d,
      ...(p.label ? { label: p.label } : {}),
      ...(p.unit ? { unit: p.unit } : {}),
      ...(typeof p.min === "number" ? { min: p.min } : {}),
      ...(typeof p.max === "number" ? { max: p.max } : {}),
      ...(typeof p.step === "number" ? { step: p.step } : {}),
      ...(p.doc ? { doc: p.doc } : {}),
    });
  }
  return out;
}

/** A request evaluation could not answer without running a file. */
export interface CodeRequest {
  /** The code node (in the graph it was found in). */
  node: string;
  source: string;
  inputs: Record<string, unknown>;
}

/** Synchronous lookup of files already run, by (source, inputs). */
export interface CodeResolver {
  get(source: string, inputs: Record<string, unknown>): CodeEntry | undefined;
  set(source: string, inputs: Record<string, unknown>, entry: CodeEntry): void;
  /** The parameters a file declared the last time it ran (whatever its inputs), for its block's ports. */
  paramsOf?(source: string): Record<string, CodeParam> | undefined;
  /** The parameters the file declared in an earlier run and does not declare now: their ports are stale, and
   *  the values the nodes keep for them are not inputs (`codeInputsOf`, `pruneCodeInputs`). */
  droppedParamsOf?(source: string): string[] | undefined;
}

/** The built-in `code` op every registry carries. Evaluated by `evaluateGraph` itself (it needs the
 *  resolver and the registry), so its own `evaluate` only says so when called without one. */
export const graphCodeDef: OpDef<any> = {
  type: CODE_OP,
  category: "graph",
  inputs: [],
  outputs: [{ id: "out", name: "Out", type: "any" }],
  inputSpec: {
    source: {
      type: "string",
      default: "",
      label: "Source",
      doc: "the file this node runs (.ts, .tsx, .js, .jsx or .py), relative to this document",
    },
  },
  evaluate: () => {
    throw new Error("a code node is evaluated with a code resolver (evaluateGraph's `code` option)");
  },
};

/** Whether a node is a code node. */
export function isCodeNode(node: GraphNode | undefined): boolean {
  return node?.type === CODE_OP;
}

/** A code node's source path, when it is a literal. */
export function codeSource(node: GraphNode | undefined): string | undefined {
  const v = node?.inputs[CODE_SOURCE_PORT];
  return typeof v === "string" && v ? v : undefined;
}

/** A new code node running `source` with these inputs. */
export function makeCodeNode(
  id: string,
  source: string,
  inputs: Record<string, unknown> = {},
  label?: string,
): GraphNode {
  return {
    id,
    type: CODE_OP,
    label: label ?? source.split("/").pop() ?? source,
    inputs: { [CODE_SOURCE_PORT]: source, ...inputs },
  };
}

/** The inputs a code node's file runs with, from its RESOLVED ports (every port but `source`; empty
 *  ports are left out, so the file's own default applies). A parameter the file STOPPED declaring (`dropped`)
 *  is not an input any more, so the value left on the node does not reach the file. An input the file never
 *  declared as a parameter — a `<code inputs>` value, say — is an ordinary input and stays. */
export function codeInputsOf(
  resolved: Record<string, unknown>,
  dropped?: readonly string[] | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(resolved)) {
    if (k === CODE_SOURCE_PORT || v === undefined || v === null) continue;
    if (dropped?.includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/** The inputs of a code node (or a 3D code feature's `inputs`) that are WIRES, by port. */
export function codeWiredInputs(inputs: Record<string, unknown>): string[] {
  return Object.entries(inputs)
    .filter(([k, v]) => k !== CODE_SOURCE_PORT && isWire(v))
    .map(([k]) => k);
}

/**
 * Why a code node cannot be read where a view reads STRUCTURE instead of evaluating it: its file takes VALUES as
 * its parameters, and a wire is a value only where the graph is evaluated. One sentence, said by every such view.
 */
export function codeWiredMessage(source: string, wired: readonly string[]): string {
  return `${source}: inputs ${wired.join(", ")} are wired; this view needs them as values`;
}

/** The node without the inputs for parameters its file stopped declaring (every other input, `source`
 *  included, stays). `dropped` is `CodeResolver.droppedParamsOf`, so an input the file never called a
 *  parameter is never touched; the node itself is returned when there is nothing to remove. */
export function pruneCodeInputs(
  node: GraphNode,
  dropped: readonly string[] | undefined,
): GraphNode {
  if (!dropped?.length) return node;
  const stale = Object.keys(node.inputs).filter(
    (k) => k !== CODE_SOURCE_PORT && !k.startsWith("__") && dropped.includes(k),
  );
  if (!stale.length) return node;
  const inputs: GraphNode["inputs"] = { ...node.inputs };
  for (const k of stale) delete inputs[k];
  return { ...node, inputs };
}

/** The literal inputs of a code node (for callers that cannot evaluate: expansion, preparation). Wired
 *  ports are reported in `wired` rather than guessed. A port the file's parameters no longer declare is
 *  reported in `stale` (its value is not an input), so a caller can drop it and asks for the run a fresh
 *  node would ask for. */
export function codeLiteralInputs(
  node: GraphNode,
  dropped?: readonly string[] | undefined,
): { inputs: Record<string, unknown>; wired: string[]; stale: string[] } {
  const inputs: Record<string, unknown> = {};
  const wired = codeWiredInputs(node.inputs).filter((k) => !dropped?.includes(k));
  const stale: string[] = [];
  for (const [k, v] of Object.entries(node.inputs)) {
    if (k === CODE_SOURCE_PORT) continue;
    if (dropped?.includes(k)) {
      stale.push(k);
      continue;
    }
    if (isWire(v)) continue;
    if (v !== null && v !== undefined) inputs[k] = v;
  }
  return { inputs, wired, stale };
}

/** The lookup key of a run: the source path and its inputs, canonically. */
export function codeKey(source: string, inputs: Record<string, unknown>): string {
  return source + "\u0000" + canonical(inputs);
}

/** An empty resolver. */
export function createCodeResolver(): CodeResolver {
  const entries = new Map<string, CodeEntry>();
  const params = new Map<string, Record<string, CodeParam>>();
  // Every name a file has ever declared as a parameter, so one it drops is known to be a dropped PARAMETER
  // rather than an input the file never called a parameter (which must keep its value).
  const ever = new Map<string, Set<string>>();
  return {
    get: (source, inputs) => entries.get(codeKey(source, inputs)),
    set: (source, inputs, entry) => {
      entries.set(codeKey(source, inputs), entry);
      if (entry.params) {
        params.set(source, entry.params);
        const names = ever.get(source) ?? new Set<string>();
        for (const k of Object.keys(entry.params)) names.add(k);
        ever.set(source, names);
      }
    },
    paramsOf: (source) => params.get(source),
    droppedParamsOf: (source) => {
      const names = ever.get(source);
      if (!names) return undefined;
      const now = params.get(source) ?? {};
      return [...names].filter((k) => !(k in now));
    },
  };
}

/**
 * A code node's `source` resolved against the folder of the file that holds it, as a path relative to the
 * same base `fromFile` is relative to (it may start with `../`). A file's own code nodes are rewritten this
 * way when it is run, so every source in an expanded graph is relative to the document that was opened; the
 * host refuses a path that leaves the project when it reads it.
 */
export function resolveCodePath(fromFile: string, source: string): string {
  if (source.startsWith("/")) throw new Error(`${source}: a code node names its file relative to the document that holds it`);
  const dir = fromFile.includes("/") ? fromFile.slice(0, fromFile.lastIndexOf("/")) : "";
  const out: string[] = [];
  for (const p of (dir ? dir.split("/") : []).concat(source.split("/"))) {
    if (!p || p === ".") continue;
    if (p === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

/** The value a code node outputs for a subgraph's evaluated outputs: its first terminal's `out` port
 *  (else that terminal's first port), plus every terminal by id. */
export function codeOutputs(
  sub: OpGraph,
  outputs: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const terminals = sub.outputs?.length ? sub.outputs : [];
  for (const id of terminals) {
    const o = outputs[id];
    if (!o) continue;
    out[id] = "out" in o ? o.out : Object.values(o)[0];
  }
  const first = terminals[0];
  out.out = first !== undefined ? out[first] : undefined;
  return out;
}

// ── Structure-reading engines: expand and collapse ──────────────────────────────────────────────────

/** A merged node's id: `<code node id>/<id in the file's subgraph>`. */
export function derivedId(codeNode: string, subId: string): string {
  return `${codeNode}/${subId}`;
}

/** Whether a node was merged in from a code node's file (and is therefore never saved). */
export function isCodeDerived(node: GraphNode | undefined): boolean {
  return typeof node?.meta?.[CODE_META] === "string";
}

export interface ExpandResult {
  /** The graph with every resolvable code node's subgraph merged in (the code nodes stay). */
  graph: OpGraph;
  /** Per code node: why it could not be expanded (not run yet, a failed run, a wired input). */
  errors: Record<string, string>;
  /** Runs expansion needed and the resolver did not have. */
  requests: CodeRequest[];
  /** Per code node: the terminal nodes (merged ids) its file defines. */
  terminals: Record<string, string[]>;
}

/**
 * Merge every code node's subgraph into the graph, recursively (a file may declare code nodes of its own),
 * under the code node's id. Wires inside a subgraph are re-pointed at the merged ids; a wire elsewhere to a
 * code node's `out` is left alone (an engine that follows it uses `terminals`). A code node whose inputs are
 * wired cannot be expanded without evaluating, and says so.
 */
export function expandCode(
  graph: OpGraph,
  resolver: CodeResolver,
  opts: { maxDepth?: number } = {},
): ExpandResult {
  const nodes: Record<string, GraphNode> = { ...graph.nodes };
  const errors: Record<string, string> = {};
  const requests: CodeRequest[] = [];
  const terminals: Record<string, string[]> = {};
  const maxDepth = opts.maxDepth ?? 8;

  const expandOne = (codeId: string, node: GraphNode, depth: number): void => {
    if (node.disabled) return;
    const source = codeSource(node);
    if (!source) {
      errors[codeId] = "this code node names no source file";
      return;
    }
    const { inputs, wired } = codeLiteralInputs(node, resolver.droppedParamsOf?.(source));
    if (wired.length) {
      errors[codeId] = codeWiredMessage(source, wired);
      return;
    }
    const entry = resolver.get(source, inputs);
    if (!entry) {
      requests.push({ node: codeId, source, inputs });
      return;
    }
    if (entry.error || !entry.graph) {
      errors[codeId] = entry.error ?? `${source} declared no graph`;
      return;
    }
    const sub = entry.graph;
    const remap = (id: string) => (sub.nodes[id] ? derivedId(codeId, id) : id);
    for (const [subId, subNode] of Object.entries(sub.nodes)) {
      const id = derivedId(codeId, subId);
      const inputsOut: Record<string, unknown> = {};
      for (const [port, v] of Object.entries(subNode.inputs)) {
        inputsOut[port] = isWire(v) ? { ...v, wire: { node: remap(v.wire.node), port: v.wire.port } } : v;
      }
      const merged: GraphNode = {
        ...subNode,
        id,
        inputs: inputsOut,
        meta: { ...(subNode.meta ?? {}), [CODE_META]: codeId },
      };
      nodes[id] = merged;
      if (subNode.type === CODE_OP) {
        if (depth >= maxDepth) errors[id] = "code nodes nest too deep";
        else expandOne(id, merged, depth + 1);
      }
    }
    terminals[codeId] = (sub.outputs ?? []).filter((id) => sub.nodes[id]).map((id) => derivedId(codeId, id));
    const map = sub.meta?.sourceMap;
    if (map !== undefined) nodes[codeId] = { ...nodes[codeId]!, meta: { ...(nodes[codeId]!.meta ?? {}), [CODE_MAP_META]: map } };
  };

  for (const [id, node] of Object.entries(graph.nodes)) if (node.type === CODE_OP) expandOne(id, node, 0);
  return { graph: { ...graph, nodes }, errors, requests, terminals };
}

/**
 * Expand a graph's code nodes, running whatever files expansion needs (`run`, the host's sandbox) until
 * nothing is missing or `maxPasses` is spent. A failed run is the code node's error. The resolver keeps runs
 * across calls.
 */
export async function expandGraphWithCode(
  graph: OpGraph,
  run: CodeRun,
  opts: { resolver?: CodeResolver; maxPasses?: number } = {},
): Promise<ExpandResult & { resolver: CodeResolver }> {
  const resolver = opts.resolver ?? createCodeResolver();
  let result = expandCode(graph, resolver);
  for (let pass = 1; pass < (opts.maxPasses ?? 8) && result.requests.length; pass++) {
    await Promise.all(
      result.requests.map(async (req) => {
        if (resolver.get(req.source, req.inputs)) return;
        let entry: CodeEntry;
        try {
          entry = await run(req.source, req.inputs);
        } catch (e) {
          entry = { hash: "", error: e instanceof Error ? e.message : String(e) };
        }
        resolver.set(req.source, req.inputs, entry);
      }),
    );
    result = expandCode(graph, resolver);
  }
  return { ...result, resolver };
}

/** Whether a graph holds any code node. */
export function hasCodeNodes(graph: OpGraph | null | undefined): boolean {
  return !!graph && Object.values(graph.nodes).some((n) => n.type === CODE_OP);
}

/** The graph as a graph editor shows it: each code node one opaque block, the nodes its file declares hidden. */
export function codeBlockView(graph: OpGraph): OpGraph {
  if (!Object.values(graph.nodes).some(isCodeDerived)) return graph;
  const nodes: Record<string, GraphNode> = {};
  for (const [id, n] of Object.entries(graph.nodes)) if (!isCodeDerived(n)) nodes[id] = n;
  return { ...graph, nodes };
}

/** Put an edited block view back over the whole graph: the declared nodes it hid come back unchanged, and a
 *  declared node whose code node was deleted in the view goes with it. */
export function mergeCodeBlockView(whole: OpGraph, view: OpGraph): OpGraph {
  const nodes: Record<string, GraphNode> = { ...view.nodes };
  for (const [id, n] of Object.entries(whole.nodes)) {
    if (!isCodeDerived(n)) continue;
    const root = (n.meta![CODE_META] as string).split("/")[0]!;
    if (view.nodes[root]?.type === CODE_OP) nodes[id] = n;
  }
  return { ...view, nodes };
}

/** A node the save refused: it came from a file, and it was changed in the editor. */
export interface CodeEdit {
  node: string;
  /** The code node that declared it. */
  code: string;
  /** That code node's source file. */
  source?: string;
}

/**
 * The graph without the nodes expansion merged in — what is written to disk. When `pristine` (the graph as
 * it was expanded) is given, a merged node that was changed or deleted since is REFUSED: the change would
 * vanish on the next open, so the caller is told which file declares it instead of the edit being dropped.
 * Wires from kept nodes to merged nodes are kept: they name nodes the file declares, and resolve again
 * when it is next expanded.
 */
export function collapseCode(graph: OpGraph, pristine?: OpGraph): { graph: OpGraph; refused: CodeEdit[] } {
  const nodes: Record<string, GraphNode> = {};
  const refused: CodeEdit[] = [];
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!isCodeDerived(node)) nodes[id] = node;
  }
  if (pristine) {
    for (const [id, before] of Object.entries(pristine.nodes)) {
      if (!isCodeDerived(before)) continue;
      const after = graph.nodes[id];
      if (after && substance(after) === substance(before)) continue;
      const code = before.meta![CODE_META] as string;
      refused.push({ node: id, code, source: codeSource(pristine.nodes[code] ?? graph.nodes[code]) });
    }
  }
  return { graph: { ...graph, nodes }, refused };
}

/** What a node MEANS (its layout and other meta are not a change to it). */
function substance(node: GraphNode): string {
  return canonical({ type: node.type, label: node.label ?? null, inputs: node.inputs, disabled: !!node.disabled });
}

/** Why a save was refused, in words, naming the files to edit. */
export function codeEditMessage(refused: CodeEdit[]): string {
  const files = [...new Set(refused.map((r) => r.source ?? r.code))];
  return `${refused.length === 1 ? "a node" : `${refused.length} nodes`} declared by ${files.join(", ")} ` +
    `changed here (${refused.slice(0, 4).map((r) => r.node).join(", ")}${refused.length > 4 ? ", …" : ""}); ` +
    `code-declared parts are edited in their file`;
}

/** Re-point a wire at a code node's `out` to the first terminal its file defines, when known. */
export function throughCode(binding: PortBinding, terminals: Record<string, string[]>): PortBinding {
  const t = terminals[binding.node];
  if (!t || !t.length || binding.port !== "out") return binding;
  return { node: t[0]!, port: "out" };
}
