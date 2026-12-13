// CODE-DECLARED PARTS IN A CIRCUIT — a circuit's `code` nodes (docs/wave-h.md §3).
//
// A schematic in code may hold a code part (`<code name source inputs>`, a node of the built-in `code` op) naming a
// file (`blinker.circuit.ts`) that declares parts, nets and a board with the CommandAGI SDK. The circuit views read
// STRUCTURE (parts, nets, the board), so on open the file is run in the sandbox and what it declares is merged into the
// circuit under the code part's id (`expandCode`: `code/part_R1`, `code/net_GND`, `code/board`). The file is the source
// of truth for those nodes: an edit to one is WRITTEN BACK into the file (`writeDeclared`, through the schematic's
// write-back, `schematic/code-source.ts`), or refused with the reason when the file cannot say it (a computed
// attribute, the board). A file in the SDK's call form (`component({ … })`) is written into its calls' literals
// (`./circuit-calls.ts`). The schematic's own file holds the `<code>` element alone.
//
// PURE apart from `run` (the host's sandbox).

import {
  CODE_EXTENSIONS,
  CODE_MAP_META,
  CODE_META,
  makeCodeNode,
  collapseCode,
  expandGraphWithCode,
  hasCodeNodes,
  resolveCodePath,
  type CodeRun,
  type GraphNode,
  type OpGraph,
} from "@commandagi/document/graph";
import { resolveIdealSymbols } from "./schematic/authoring";
import { isCircuitOfCalls, writeBackCircuitCalls } from "./circuit-calls";
import { writeBackSheet } from "./schematic/code-source";
import { sourceLanguage } from "@commandagi/document/code/source";

export interface ExpandedCircuit {
  /** The circuit with every code node's declared parts merged in. */
  doc: OpGraph;
  /** That graph as it was expanded (what an edit is compared with), or null when there is no code node. */
  pristine: OpGraph | null;
  /** Per code node: why it could not be run or merged. */
  errors: Record<string, string>;
}

/** Run a circuit's code nodes and merge what they declare. */
export async function expandCircuitCode(doc: OpGraph, run: CodeRun): Promise<ExpandedCircuit> {
  if (!hasCodeNodes(doc)) return { doc, pristine: null, errors: {} };
  const ex = await expandGraphWithCode(doc, run);
  const errors = { ...ex.errors };
  for (const r of ex.requests) errors[r.node] ??= `${r.source} was not run`;
  const boards = Object.values(ex.graph.nodes).filter((n) => n.type === "eda.board");
  if (boards.length > 1)
    errors[Object.keys(ex.terminals)[0] ?? "code"] =
      `this circuit has ${boards.length} boards (${boards.map((b) => b.id).join(", ")}); a circuit has one`;
  const expanded = resolveIdealSymbols(ex.graph);
  return { doc: expanded, pristine: expanded, errors };
}

/**
 * The nodes code node `code` declared, with the ids its file gave them (without the `code/` prefix), and the map of
 * its file's calls when its run made one (Python, Rust): the graph its file's run gave, as the write-back reads it.
 */
export function declaredGraph(graph: OpGraph, code: string): OpGraph {
  const prefix = `${code}/`;
  const local = (id: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : id);
  const nodes: Record<string, GraphNode> = {};
  for (const node of Object.values(graph.nodes)) {
    if (node.meta?.[CODE_META] !== code) continue;
    const inputs: Record<string, unknown> = {};
    for (const [port, v] of Object.entries(node.inputs)) {
      const w = v as { wire?: { node: string; port: string } };
      inputs[port] = w && typeof w === "object" && w.wire ? { ...w, wire: { ...w.wire, node: local(w.wire.node) } } : v;
    }
    // In its own file the node is the file's, not a code part's.
    const { [CODE_META]: _code, ...meta } = node.meta ?? {};
    nodes[local(node.id)] = { ...node, id: local(node.id), inputs, meta };
  }
  const map = graph.nodes[code]?.meta?.[CODE_MAP_META];
  return { id: code, nodes, ...(map !== undefined ? { meta: { sourceMap: map } } : {}) };
}

/** What an edit writes into the code files it touched: each file's new text, or why one cannot say it. */
export type DeclaredWrites = { kind: "ok"; writes: { source: string; text: string }[] } | { kind: "refused"; reason: string; source: string };

/**
 * Write an edit of declared nodes back into their files. `texts` holds each code file's text as it was run (by the
 * code node's source); `pristine` is the circuit as the files declared it. Nodes the edit ADDED are the document's own
 * (they have no file), so they are written into the schematic's own file, as any edit there is.
 */
export function writeDeclared(next: OpGraph, pristine: OpGraph, texts: ReadonlyMap<string, string>): DeclaredWrites {
  const touched = new Map<string, string>();
  for (const edit of collapseCode(next, pristine).refused) if (edit.source) touched.set(edit.code, edit.source);
  const writes: { source: string; text: string }[] = [];
  for (const [code, source] of touched) {
    const text = texts.get(source);
    if (code.includes("/")) return { kind: "refused", reason: `${source} is declared inside another code part; edit it in its file`, source };
    if (text === undefined) return { kind: "refused", reason: `${source} has not been read, so this edit cannot be written to it`, source };
    const before = declaredGraph(pristine, code), after = declaredGraph(next, code);
    const language = sourceLanguage(source) ?? "tsx";
    const r = isCircuitOfCalls(before) ? writeBackCircuitCalls(text, before, after, language) : writeBackSheet(text, before, after, "Schematic", language);
    if (r.kind === "refused") return { kind: "refused", reason: `${source}: ${r.reason}`, source };
    if (r.text !== text) writes.push({ source, text: r.text });
  }
  return { kind: "ok", writes };
}

/**
 * Add a code part: a `code` node that runs `source` (a path relative to the circuit's file). Its id is the file's
 * name without its extensions (`blinker.circuit.ts` → `blinker`), made unique. What the file declares is merged in
 * when it runs (`expandCircuitCode`). → the graph and the new node's id.
 */
export function addCodePart(graph: OpGraph, source: string): { graph: OpGraph; code: string } {
  const path = source.trim();
  if (!path || path.startsWith("/") || !CODE_EXTENSIONS.some((x) => path.toLowerCase().endsWith(x)))
    throw new Error(`${path || "(none)"}: a code part is a ${CODE_EXTENSIONS.join(", ")} file, by its path from this circuit`);
  const base = (path.split("/").pop() ?? path).replace(/\..*$/, "").replace(/[^A-Za-z0-9_-]+/g, "_") || "code";
  let id = base;
  for (let n = 2; graph.nodes[id]; n++) id = `${base}_${n}`;
  return { graph: { ...graph, nodes: { ...graph.nodes, [id]: makeCodeNode(id, path) } }, code: id };
}

/** A code file's path relative to the project, from the document's path and the file's path relative to it. */
export function sourceBeside(documentPath: string, source: string): string {
  return resolveCodePath(documentPath, source);
}
