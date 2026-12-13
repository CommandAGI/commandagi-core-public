/**
 * DETERMINISTIC NODE IDS — so a generated document is byte-identical on every run.
 *
 * A node id is DOCUMENT-LOCAL: nothing outside a deck, a drawing or a photo names it, so replacing a
 * random id with a positional one changes nothing about how the document behaves. What it changes is
 * whether re-running a generator produces a diff.
 *
 * That matters more than it sounds. The seeded templates and the mock population are checked in, and
 * `--check` on their generators is a real gate: "the files on disk are what the builders emit today".
 * With random ids that gate can only ever say "everything changed", so it says nothing.
 *
 * A JSON document can be normalised by walking it and rewriting every `id` VALUE — which is what the
 * template author used to do, for a flat model. A GRAPH cannot: its ids appear as the keys of the node
 * map, inside every input binding, in `outputs`, and in whatever domain meta references a node (a
 * deck's slide list, a Draw page's `compositeId`). Rewriting only the `id` fields produces a graph
 * whose edges point at nodes that no longer exist — a document that looks fine and renders empty.
 *
 * So this is the graph-aware version, and it lives here because every graph-native format needs it.
 */

import { mapWires } from "./mutate.js";
import { wireOf, type OpGraph } from "./types.js";

/** Every node id in the graph, in a deterministic first-seen order (outputs first, then insertion). */
function orderedIds(graph: OpGraph): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (id: string): void => {
    if (!graph.nodes[id] || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  // Outputs first, then each node's inputs depth-first — a topological-ish order that does not depend
  // on how the generator happened to insert nodes.
  for (const id of graph.outputs ?? []) {
    push(id);
    walkInputs(graph, id, push, new Set());
  }
  for (const id of Object.keys(graph.nodes)) push(id);
  return out;
}

function walkInputs(
  graph: OpGraph,
  id: string,
  push: (id: string) => void,
  guard: Set<string>,
): void {
  if (guard.has(id)) return;
  guard.add(id);
  const node = graph.nodes[id];
  if (!node) return;
  for (const key of Object.keys(node.inputs).sort()) {
    const binding = wireOf(node, key);
    if (!binding) continue;
    push(binding.node);
    walkInputs(graph, binding.node, push, guard);
  }
}

/**
 * Rewrite every node id to `<prefix><n>`, following the graph's own structure.
 *
 * `metaIdKeys` names the `graph.meta` fields that hold node ids for a domain — a deck's `slides`, a
 * Draw page's `compositeId`. They are domain facts, so the domain passes them; the alternative is this
 * file guessing, and a guess that misses one produces exactly the silently-broken document above.
 */
export function withStableNodeIds(
  graph: OpGraph,
  prefix = "n",
  options: { metaIdKeys?: readonly string[]; id?: string } = {},
): OpGraph {
  const order = orderedIds(graph);
  const map = new Map<string, string>();
  order.forEach((id, i) => map.set(id, `${prefix}${i + 1}`));
  const rename = (id: string): string => map.get(id) ?? id;

  const nodes: OpGraph["nodes"] = {};
  for (const oldId of order) {
    const node = graph.nodes[oldId]!;
    const rewired = mapWires(node, (w) => ({ ...w, node: rename(w.node) }));
    nodes[rename(oldId)] = { ...rewired, id: rename(oldId) };
  }

  const meta = { ...(graph.meta ?? {}) };
  for (const key of options.metaIdKeys ?? []) {
    const value = meta[key];
    if (typeof value === "string") meta[key] = rename(value);
    else if (Array.isArray(value)) meta[key] = value.map((v) => (typeof v === "string" ? rename(v) : renameDeep(v, rename)));
    else if (value && typeof value === "object") meta[key] = renameDeep(value, rename);
  }

  return {
    ...graph,
    id: options.id ?? graph.id,
    nodes,
    outputs: (graph.outputs ?? []).map(rename),
    meta,
  };
}

/** Rename any string in a meta value that names a node. Used for a page list, a slide list, and the like. */
function renameDeep(value: unknown, rename: (id: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => renameDeep(v, rename));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = typeof v === "string" ? rename(v) : renameDeep(v, rename);
    }
    return out;
  }
  return value;
}
