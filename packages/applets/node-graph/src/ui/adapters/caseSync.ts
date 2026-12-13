// Keeping a CASE TABLE and its WIRES in step, as an ordinary `OpGraph → OpGraph` edit.
//
// `../caseTable.ts` decides what the rows should be; this decides WHEN they are written. The answer is:
// in the same mutation as the wire change that caused it. Not in the render (a read that writes is how
// a store ends up with an edit nobody performed and undo cannot explain), and not in an effect after
// the fact (which is one frame during which the document is in a state its own domain rejects — and
// the stage domain rejects it loudly, so that frame is a red node on screen).
//
// One `connect` is therefore one undo step that both adds the wire and names the branch it created.

import { literalOf, setLiterals, wiresInto, type OpGraph } from "@commandagi/document/graph";
import { readCaseRows, reconcileCaseRows, writeCaseRows, type NGCaseKeys } from "../caseTable";

/**
 * A domain's declaration that one of its node types carries a case table.
 *
 * This is the one piece of nesting/branching support that CANNOT be inferred, and saying so is more
 * useful than a clever guess: a table of `{ name, node }` and a table of `{ when, enable }` are the
 * same empty array until someone has authored a row, and a graph substrate that mistook one for the
 * other would rewrite a router's cases as a chooser's. So the domain names it. The right long-term
 * home is the registry's own `OpDef` (or the editor-graph handle), beside `inputOptions`, which is
 * already the place a domain tells the editor what a param really is.
 */
export interface NGCaseTableSpec {
  /** the node type that carries the table. */
  nodeType: string;
  /** the param key the rows live under. */
  param: string;
  /** the input port whose wired upstream nodes ARE the rows. */
  sourcePort: string;
  /** per-row key names, when the domain spells them differently. */
  keys?: NGCaseKeys;
}

/** The spec covering a node type, if any. */
export function specFor(
  specs: readonly NGCaseTableSpec[],
  nodeType: string,
): NGCaseTableSpec | undefined {
  return specs.find((s) => s.nodeType === nodeType);
}

/** The upstream node ids wired into a port (its one wire, or its channels in order), de-duplicated. */
export function wiredInto(graph: OpGraph, nodeId: string, port: string): string[] {
  const out: string[] = [];
  for (const b of wiresInto(graph.nodes[nodeId], port))
    if (!out.includes(b.node)) out.push(b.node);
  return out;
}

/**
 * Bring every declared case table in the graph into agreement with its wires. Returns the SAME graph
 * object when nothing had to change, so a wire drag elsewhere costs nothing.
 */
export function syncCaseTables(graph: OpGraph, specs: readonly NGCaseTableSpec[]): OpGraph {
  if (specs.length === 0) return graph;
  let next = graph;
  for (const [id, node] of Object.entries(graph.nodes)) {
    const spec = specFor(specs, node.type);
    if (!spec) continue;
    const previous = literalOf(node, spec.param);
    const { rows, changed } = reconcileCaseRows(
      readCaseRows(previous, spec.keys),
      wiredInto(graph, id, spec.sourcePort),
      (upstream) => graph.nodes[upstream]?.label ?? graph.nodes[upstream]?.type,
    );
    if (!changed) continue;
    next = setLiterals(next, id, { [spec.param]: writeCaseRows(rows, previous, spec.keys) });
  }
  return next;
}
