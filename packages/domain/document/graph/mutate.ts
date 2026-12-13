// MUTATE — pure, immutable graph edits, mirroring 3D's document helpers (`packages/domain/3d-core/document.ts`:
// addFeature/removeFeature/… each returning a NEW document). Every function here returns a NEW OpGraph
// and never touches the input, so the editor's undo/redo + React state stay trivial. Wires to a removed
// node are pruned automatically.

import { customAlphabet } from "nanoid";
import { isWire, type GraphNode, type NodeInputs, type OpGraph, type PortBinding } from "./types.js";

const gen = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 10);

/**
 * A type as an id's prefix. An id has no colon (`sdk/typescript` design/ontology: a wire names `node:port`), and a
 * generative node's type carries one (`gen:text-to-image.flux-schnell`), so the prefix is the letters and digits of
 * the type; a type with none of them is just `node`.
 */
function idPrefix(type: string): string {
  const prefix = String(type).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return prefix || "node";
}

/** A short, collision-resistant node id, prefixed by its op type (e.g. `blur_a1b2c3d4e5`). */
export function newNodeId(type: string): string {
  return `${idPrefix(type)}_${gen()}`;
}

/**
 * A readable id for a node added to `graph`: its op type and the lowest number the graph does not use
 * (`gradient_1`, `gradient_2`). A graph in code writes each node's id as its element's key, so the id is text a
 * person reads and an agent looks for; the editor's random suffix would be noise in their file. Once written, the id
 * never changes: a reorder or a move keeps it, and a removed id is free for the next node of that type.
 */
export function nextNodeId(graph: OpGraph, type: string): string {
  // A node id has no colon in code (a wire names "node:port"), and a generator's type does (`gen:text-to-image.flux`).
  const stem = type.replaceAll(":", "_");
  for (let n = 1; ; n++) {
    const id = `${stem}_${n}`;
    if (!Object.hasOwn(graph.nodes, id)) return id;
  }
}

/** An empty graph. */
export function createGraph(
  id: string = `graph_${gen()}`,
  meta?: Record<string, unknown>,
): OpGraph {
  return { id, nodes: {}, outputs: [], ...(meta ? { meta } : {}) };
}

/** Add (or replace, if the id already exists) a node. */
export function addNode(graph: OpGraph, node: GraphNode): OpGraph {
  return { ...graph, nodes: { ...graph.nodes, [node.id]: node } };
}

/** What a port holds once its wire is taken away: the literal it kept, else an empty port. */
function unwired(value: unknown): unknown {
  return isWire(value) ? (value.value === undefined ? null : value.value) : value;
}

/**
 * A node's port map with every wire passed through `f`: return a binding to keep (or re-point) it,
 * `null` to cut it (the port falls back to its kept literal, or empty). Returns the same node when
 * nothing changed.
 */
export function mapWires(
  node: GraphNode,
  f: (wire: PortBinding, port: string) => PortBinding | null,
): GraphNode {
  let changed = false;
  const inputs: NodeInputs = {};
  for (const [port, value] of Object.entries(node.inputs)) {
    if (!isWire(value)) {
      inputs[port] = value;
      continue;
    }
    const next = f(value.wire, port);
    if (next === value.wire) inputs[port] = value;
    else {
      changed = true;
      inputs[port] = next ? { ...value, wire: next } : unwired(value);
    }
  }
  return changed ? { ...node, inputs } : node;
}

/**
 * Remove a node, CUT every wire that referenced it (each such port falls back to its kept literal, or
 * empty), and drop it from `outputs`.
 */
export function removeNode(graph: OpGraph, id: string): OpGraph {
  const nodes: Record<string, GraphNode> = {};
  for (const [nid, node] of Object.entries(graph.nodes)) {
    if (nid === id) continue;
    nodes[nid] = mapWires(node, (w) => (w.node === id ? null : w));
  }
  const outputs = graph.outputs?.filter((o) => o !== id);
  return { ...graph, nodes, ...(outputs ? { outputs } : {}) };
}

/**
 * Wire `from`'s output `fromPort` into `to`'s port `toInput`. A port holds ONE wire, so this replaces any
 * wire already there; a literal the port held is kept beside the wire (ignored while wired, back when
 * unwired). No-op if either node is missing. Many upstreams into one node are channels
 * (`./variadic.ts` `appendChannel`), never a second wire on one port.
 */
export function connect(
  graph: OpGraph,
  from: string,
  fromPort: string,
  to: string,
  toInput: string,
): OpGraph {
  const toNode = graph.nodes[to];
  if (!toNode || !graph.nodes[from]) return graph;
  const prev = toNode.inputs[toInput];
  const kept = unwired(prev);
  const next =
    kept === null || kept === undefined
      ? { wire: { node: from, port: fromPort } }
      : { wire: { node: from, port: fromPort }, value: kept };
  const node: GraphNode = { ...toNode, inputs: { ...toNode.inputs, [toInput]: next } };
  return { ...graph, nodes: { ...graph.nodes, [to]: node } };
}

/**
 * Take the wire off `to`'s port `toInput`; the port falls back to the literal it kept (or empty). With
 * `from` given, only a wire from that upstream (and port) is taken. No-op when there is no such wire.
 */
export function disconnect(
  graph: OpGraph,
  to: string,
  toInput: string,
  from?: { node: string; port?: string },
): OpGraph {
  const toNode = graph.nodes[to];
  const current = toNode?.inputs[toInput];
  if (!toNode || !isWire(current)) return graph;
  if (from && !(current.wire.node === from.node && (from.port === undefined || current.wire.port === from.port)))
    return graph;
  const node: GraphNode = { ...toNode, inputs: { ...toNode.inputs, [toInput]: unwired(current) } };
  return { ...graph, nodes: { ...graph.nodes, [to]: node } };
}

/**
 * Set literal values on a node's ports (like 3D's `updateFeature`). A wired port keeps its wire and
 * stores the literal beside it. No-op if the node is absent.
 */
export function setLiterals(graph: OpGraph, id: string, patch: Record<string, unknown>): OpGraph {
  const node = graph.nodes[id];
  if (!node) return graph;
  const inputs: NodeInputs = { ...node.inputs };
  for (const [port, value] of Object.entries(patch)) {
    const prev = inputs[port];
    inputs[port] = isWire(prev) ? { ...prev, value } : value;
  }
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...node, inputs } } };
}

/** Set a node's canvas layout position in `meta.x` / `meta.y` (node-graph editor placement). */
export function moveNode(graph: OpGraph, id: string, x: number, y: number): OpGraph {
  const node = graph.nodes[id];
  if (!node) return graph;
  const next: GraphNode = { ...node, meta: { ...node.meta, x, y } };
  return { ...graph, nodes: { ...graph.nodes, [id]: next } };
}

/** Toggle (or set) a node's `disabled` flag — mute/unmute without deleting it. */
export function setDisabled(graph: OpGraph, id: string, disabled: boolean): OpGraph {
  const node = graph.nodes[id];
  if (!node) return graph;
  const next: GraphNode = { ...node, disabled };
  return { ...graph, nodes: { ...graph.nodes, [id]: next } };
}

/** Declare a node as a terminal output (idempotent). */
export function setOutput(graph: OpGraph, id: string, isOutput: boolean): OpGraph {
  const current = graph.outputs ?? [];
  const has = current.includes(id);
  if (isOutput === has) return graph;
  const outputs = isOutput ? [...current, id] : current.filter((o) => o !== id);
  return { ...graph, outputs };
}
