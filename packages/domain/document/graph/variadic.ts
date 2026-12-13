// CHANNELS — a variable list of ports, the one way many upstreams come into a node.
//
// A port holds at most one wire. A node that takes many inputs (a mixer, a video composite, a layer
// stack, a boolean union, a group) has a VARIADIC PORT SET instead: its channels are ports numbered
// `<set>.1 … <set>.N`, each one port with one wire (or a literal), and the NUMBER IS THE ORDER — written
// into the port id, present in the serialized node, visible on the node in an editor. The editor shows a
// set as a list with "+ Channel" at the bottom and "×" to the right of each channel.
//
//   inputs: {
//     "layers.1": { "wire": { "node": "v2", "port": "frames" } },
//     "layers.2": { "wire": { "node": "v1", "port": "frames" } },
//     "layers.3": null
//   }
//
// The port list is part of the node: every channel is MATERIALIZED in `inputs` (an empty one is an
// explicit `null`), so the node's count is the number of its channel keys — no separate count to keep in
// step. The op's definition (`OpDef.variadic`) says which sets exist, their port type and their bounds.
//
// Where the order is not the meaning (a mixer sums, a group unions, a timeline's clips carry their own
// start), the op simply reads the channels as a set; the numbers are still there, and harmless.
//
// Domain-neutral: this file knows no domain, no node type and no port name.

import { isWire, type GraphNode, type OpGraph, type Port, type PortBinding, type PortType } from "./types.js";

/**
 * The hard ceiling on a set's channel count, checked on every read and every write. A count is a number
 * in a document a stranger may have written; a document claiming 2^31 ports must fail at the read that
 * discovers it, not at the render that tries to draw them.
 */
// Routed supply nets can bind hundreds of conductors; keep a finite document bound.
export const MAX_VARIADIC_PORTS = 4096;

/** Separates a set id from its 1-based ordinal in a concrete port id (`"tracks.2"`). */
export const VARIADIC_SEPARATOR = ".";

/** ONE variable list of ports declared by an `OpDef`. */
export interface VariadicPortSet {
  /** Set id — the stem of every concrete port id (`"tracks"` → `"tracks.1"`, `"tracks.2"`, …). */
  id: string;
  /** Human label; a concrete port's label is this plus its ordinal (`"Track 2"`). */
  name: string;
  /** The value tag every channel carries. One set is one type — a mixed set is two sets. */
  type: PortType;
  /** Fewest channels this set may be shrunk to. Default 0. */
  min?: number;
  /** Most channels this set may be grown to. Default {@link MAX_VARIADIC_PORTS}; never above it. */
  max?: number;
  /** Channel count on a freshly created node. Default `min ?? 0`. */
  count?: number;
}

/** A set, or just its id where the bounds do not matter (defaults: 0…{@link MAX_VARIADIC_PORTS}). */
export type SetRef = VariadicPortSet | string;

function asSet(set: SetRef): VariadicPortSet {
  return typeof set === "string" ? { id: set, name: set, type: "any" } : set;
}

/** The lowest count a set admits (default 0). */
export function variadicMin(set: SetRef): number {
  return Math.max(0, asSet(set).min ?? 0);
}

/** The highest count a set admits (default — and never above — {@link MAX_VARIADIC_PORTS}). */
export function variadicMax(set: SetRef): number {
  return Math.min(MAX_VARIADIC_PORTS, asSet(set).max ?? MAX_VARIADIC_PORTS);
}

/** The count a freshly created node of this type starts with. */
export function variadicDefaultCount(set: SetRef): number {
  const s = asSet(set);
  return s.count ?? variadicMin(s);
}

/** The concrete port id for the `index`-th channel of a set. ONE-BASED: the number is shown to a person. */
export function variadicPortId(setId: string, index: number): string {
  if (!Number.isInteger(index) || index < 1) {
    throw new Error(`variadic port index must be a positive integer, got ${index} for set "${setId}"`);
  }
  return `${setId}${VARIADIC_SEPARATOR}${index}`;
}

/** Read a concrete port id back into its set + ordinal, or `null` when the id is not one. */
export function parseVariadicPortId(portId: string): { set: string; index: number } | null {
  const cut = portId.lastIndexOf(VARIADIC_SEPARATOR);
  if (cut <= 0 || cut === portId.length - 1) return null;
  const tail = portId.slice(cut + 1);
  if (!/^[1-9][0-9]*$/.test(tail)) return null;
  const index = Number(tail);
  if (!Number.isInteger(index) || index < 1 || index > MAX_VARIADIC_PORTS) return null;
  return { set: portId.slice(0, cut), index };
}

/** The variadic set with this id on a def, or `undefined`. */
export function variadicSet(
  def: { variadic?: VariadicPortSet[] } | undefined,
  setId: string,
): VariadicPortSet | undefined {
  return def?.variadic?.find((s) => s.id === setId);
}

/**
 * This node's channel COUNT for a set: the highest channel number among its ports (a gap is an empty
 * channel). A port numbered past {@link MAX_VARIADIC_PORTS} is a malformed document and throws.
 */
export function variadicCount(node: GraphNode | undefined, set: SetRef): number {
  const id = asSet(set).id;
  let count = 0;
  if (!node) return 0;
  for (const key of Object.keys(node.inputs)) {
    if (!key.startsWith(id + VARIADIC_SEPARATOR)) continue;
    const tail = key.slice(id.length + 1);
    if (!/^[1-9][0-9]*$/.test(tail)) continue;
    const n = Number(tail);
    if (n > MAX_VARIADIC_PORTS) {
      throw new Error(
        `node "${node.id}" has channel ${key} past the ceiling of ${MAX_VARIADIC_PORTS} for set "${id}"`,
      );
    }
    if (n > count) count = n;
  }
  return count;
}

/** Fresh `inputs` for a node with these sets: each set's default count of empty channels. */
export function variadicDefaultInputs(sets: VariadicPortSet[] | undefined): Record<string, null> {
  const out: Record<string, null> = {};
  for (const s of sets ?? []) for (let i = 1; i <= variadicDefaultCount(s); i++) out[variadicPortId(s.id, i)] = null;
  return out;
}

/** The concrete, numbered {@link Port}s a set expands to at a given count — the ports an editor draws. */
export function variadicPorts(set: VariadicPortSet, count: number): Port[] {
  const ports: Port[] = [];
  for (let i = 1; i <= count; i++) {
    ports.push({ id: variadicPortId(set.id, i), name: `${set.name} ${i}`, type: set.type });
  }
  return ports;
}

/** Every input port this NODE has: the def's fixed inputs, then each set's channels in declaration order. */
export function expandedInputs(
  def: { inputs: Port[]; variadic?: VariadicPortSet[] },
  node: GraphNode,
): Port[] {
  if (!def.variadic?.length) return def.inputs;
  const out = [...def.inputs];
  for (const set of def.variadic) out.push(...variadicPorts(set, variadicCount(node, set)));
  return out;
}

/** A set's raw channel values in order (a literal, a wire or `null` each); gaps are `null`. */
export function orderedEntries(node: GraphNode | undefined, set: SetRef): unknown[] {
  const id = asSet(set).id;
  const count = variadicCount(node, set);
  const out: unknown[] = [];
  for (let i = 1; i <= count; i++) out.push(node!.inputs[variadicPortId(id, i)] ?? null);
  return out;
}

/** A set's wires as an INDEX-ALIGNED list: entry `i` is the wire on channel `i + 1`, `null` if none. */
export function orderedBindings(node: GraphNode | undefined, set: SetRef): (PortBinding | null)[] {
  return orderedEntries(node, set).map((v) => (isWire(v) ? v.wire : null));
}

/** The wires actually present, in channel order. */
export function connectedBindings(node: GraphNode | undefined, set: SetRef): PortBinding[] {
  return orderedBindings(node, set).filter((b): b is PortBinding => b !== null);
}

/**
 * The wires into `port` on a node: its one wire when `port` is a single port, else the channel set
 * `port`'s wires in channel order. For readers that take either shape by name (a port id that is a
 * single port on one op and a channel set on another); a node has one or the other, never both.
 */
export function wiresInto(node: GraphNode | undefined, port: string): PortBinding[] {
  const one = node?.inputs[port];
  if (isWire(one)) return [one.wire];
  return connectedBindings(node, port);
}

/**
 * A node's SETTINGS from its resolved ports: every port except the named data ports and the channels of
 * the named sets, with empty ports left out. For an op whose output is "its settings" (a source that
 * publishes what it holds) — read from the resolved ports, so a wired setting takes effect.
 */
export function settingsFrom(
  inputs: Record<string, unknown>,
  dataPorts: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(inputs)) {
    if (v === undefined || dataPorts.includes(k)) continue;
    const set = parseVariadicPortId(k)?.set;
    if (set !== undefined && dataPorts.includes(set)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * A set's already-resolved VALUES in channel order — what an `OpDef.evaluate` reads. Empty channels
 * resolve to `undefined` and are KEPT (an op that wants only the filled ones filters).
 */
export function orderedValues(
  node: GraphNode | undefined,
  set: SetRef,
  resolved: Record<string, unknown>,
): unknown[] {
  const id = asSet(set).id;
  const count = variadicCount(node, set);
  const out: unknown[] = [];
  for (let i = 1; i <= count; i++) out.push(resolved[variadicPortId(id, i)]);
  return out;
}

/** A set's resolved values in channel order with the empty channels dropped. */
export function channelValues(
  node: GraphNode | undefined,
  set: SetRef,
  resolved: Record<string, unknown>,
): unknown[] {
  return orderedValues(node, set, resolved).filter((v) => v !== undefined);
}

/**
 * An `inputs` fragment for a set from an ordered list of wires — every channel MATERIALIZED, empties as
 * explicit `null`.
 */
export function variadicInputs(
  set: SetRef,
  bindings: readonly (PortBinding | null | undefined)[],
): Record<string, unknown> {
  const id = asSet(set).id;
  const inputs: Record<string, unknown> = {};
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    inputs[variadicPortId(id, i + 1)] = b ? { wire: { node: b.node, port: b.port } } : null;
  }
  return inputs;
}

// ── Mutators — pure `OpGraph → OpGraph`, like everything in ./mutate.ts ─────────────────────────────

function nodeOrThrow(graph: OpGraph, nodeId: string, what: string): GraphNode {
  const node = graph.nodes[nodeId];
  if (!node) throw new Error(`${what}: no node "${nodeId}" in graph "${graph.id}"`);
  return node;
}

/** Write a node with a set's channels rebuilt from an ordered entry list. */
function writeSet(graph: OpGraph, node: GraphNode, set: SetRef, entries: readonly unknown[]): OpGraph {
  const id = asSet(set).id;
  const inputs: GraphNode["inputs"] = {};
  // Keep every port that is NOT one of this set's channels; the set's channels are rewritten wholesale,
  // so a shrink genuinely REMOVES the keys rather than leaving orphans a later grow would resurrect.
  for (const [portId, value] of Object.entries(node.inputs)) {
    if (parseVariadicPortId(portId)?.set === id) continue;
    inputs[portId] = value;
  }
  entries.forEach((v, i) => (inputs[variadicPortId(id, i + 1)] = v ?? null));
  return { ...graph, nodes: { ...graph.nodes, [node.id]: { ...node, inputs } } };
}

/** The channels a shrink to `count` would REMOVE and that carry a wire. */
export function variadicShrinkBlockers(node: GraphNode, set: SetRef, count: number): string[] {
  const bindings = orderedBindings(node, set);
  const blockers: string[] = [];
  for (let i = count; i < bindings.length; i++) {
    if (bindings[i]) blockers.push(variadicPortId(asSet(set).id, i + 1));
  }
  return blockers;
}

/**
 * Set a set's channel count. A shrink removes the HIGHEST-NUMBERED channels and never renumbers the
 * rest; a shrink over a wired channel THROWS (naming it) unless `detach: true`. A grow adds empty ones.
 */
export function setVariadicCount(
  graph: OpGraph,
  nodeId: string,
  set: SetRef,
  count: number,
  opts?: { detach?: boolean },
): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, nodeId, `setVariadicCount("${s.id}")`);
  const lo = variadicMin(s);
  const hi = variadicMax(s);
  if (!Number.isInteger(count) || count < lo || count > hi) {
    throw new Error(
      `port count ${count} is outside the range set "${s.id}" declares (${lo}…${hi}) on node "${nodeId}"`,
    );
  }
  const current = orderedEntries(node, s);
  if (count < current.length && !opts?.detach) {
    const blockers = variadicShrinkBlockers(node, s, count);
    if (blockers.length) {
      throw new Error(
        `shrinking "${s.id}" on node "${nodeId}" from ${current.length} to ${count} would disconnect ` +
          `${blockers.join(", ")}. Unwire those channels first, or pass { detach: true } to drop them on purpose.`,
      );
    }
  }
  const next: unknown[] = [];
  for (let i = 0; i < count; i++) next.push(current[i] ?? null);
  return writeSet(graph, node, s, next);
}

/** Insert an EMPTY channel at `index` (1-based), shifting every channel from `index` up by one. */
export function insertVariadicPort(graph: OpGraph, nodeId: string, set: SetRef, index: number): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, nodeId, `insertVariadicPort("${s.id}")`);
  const current = orderedEntries(node, s);
  if (!Number.isInteger(index) || index < 1 || index > current.length + 1) {
    throw new Error(
      `cannot insert at ${index} into "${s.id}" on node "${nodeId}": it has ${current.length} channel(s), ` +
        `so the insertable positions are 1…${current.length + 1}`,
    );
  }
  const hi = variadicMax(s);
  if (current.length + 1 > hi) {
    throw new Error(`set "${s.id}" on node "${nodeId}" is already at its maximum of ${hi} channels`);
  }
  const next = [...current];
  next.splice(index - 1, 0, null);
  return writeSet(graph, node, s, next);
}

/** "+ Channel": append one empty channel at the end of a set. */
export function addChannel(graph: OpGraph, nodeId: string, set: SetRef): OpGraph {
  const node = nodeOrThrow(graph, nodeId, `addChannel("${asSet(set).id}")`);
  return insertVariadicPort(graph, nodeId, set, variadicCount(node, set) + 1);
}

/**
 * Remove the channel at `index` (1-based) and COMPACT — every higher channel shifts down one. Refuses a
 * wired channel unless `detach: true` (the "×" beside a channel passes it: the person asked).
 */
export function removeVariadicPort(
  graph: OpGraph,
  nodeId: string,
  set: SetRef,
  index: number,
  opts?: { detach?: boolean },
): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, nodeId, `removeVariadicPort("${s.id}")`);
  const current = orderedEntries(node, s);
  if (!Number.isInteger(index) || index < 1 || index > current.length) {
    throw new Error(
      `cannot remove channel ${index} of "${s.id}" on node "${nodeId}": it has ${current.length} channel(s)`,
    );
  }
  if (current.length - 1 < variadicMin(s)) {
    throw new Error(`set "${s.id}" on node "${nodeId}" is already at its minimum of ${variadicMin(s)} channels`);
  }
  if (isWire(current[index - 1]) && !opts?.detach) {
    throw new Error(
      `channel ${variadicPortId(s.id, index)} on node "${nodeId}" carries a wire; pass { detach: true } to ` +
        `drop it on purpose`,
    );
  }
  const next = [...current];
  next.splice(index - 1, 1);
  return writeSet(graph, node, s, next);
}

/** Move channel `from` to position `to`, sliding the channels in between. The count never changes. */
export function moveVariadicBinding(
  graph: OpGraph,
  nodeId: string,
  set: SetRef,
  from: number,
  to: number,
): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, nodeId, `moveVariadicBinding("${s.id}")`);
  const current = orderedEntries(node, s);
  for (const [label, i] of [
    ["from", from],
    ["to", to],
  ] as const) {
    if (!Number.isInteger(i) || i < 1 || i > current.length) {
      throw new Error(`cannot move ${label}=${i} within "${s.id}" on node "${nodeId}": its channels are 1…${current.length}`);
    }
  }
  if (from === to) return graph;
  const next = [...current];
  const [moved] = next.splice(from - 1, 1);
  next.splice(to - 1, 0, moved ?? null);
  return writeSet(graph, node, s, next);
}

/**
 * Wire an upstream output into channel `index`. Refuses a channel the node does not have — growing the
 * set is a decision about the node's shape and is made on its own ({@link addChannel}).
 */
export function connectVariadic(
  graph: OpGraph,
  from: string,
  fromPort: string,
  to: string,
  set: SetRef,
  index: number,
): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, to, `connectVariadic("${s.id}")`);
  if (!graph.nodes[from]) {
    throw new Error(`connectVariadic("${s.id}"): no upstream node "${from}" in graph "${graph.id}"`);
  }
  const count = variadicCount(node, s);
  if (!Number.isInteger(index) || index < 1 || index > count) {
    throw new Error(
      `node "${to}" has ${count} "${s.id}" channel(s); channel ${index} does not exist. Add it first ` +
        `(addChannel / setVariadicCount) — a wire never silently creates the port it lands on.`,
    );
  }
  const entries = orderedEntries(node, s);
  entries[index - 1] = { wire: { node: from, port: fromPort } };
  return writeSet(graph, node, s, entries);
}

/** Add a channel at the end of a set and wire `from`'s `fromPort` into it — "+ Channel", then connect. */
export function appendChannel(
  graph: OpGraph,
  from: string,
  fromPort: string,
  to: string,
  set: SetRef,
): OpGraph {
  const node = graph.nodes[to];
  if (!node || !graph.nodes[from]) return graph;
  const grown = addChannel(graph, to, set);
  return connectVariadic(grown, from, fromPort, to, set, variadicCount(grown.nodes[to]!, set));
}

/**
 * Remove the channel of set `set` wired from `from` (and its `port`, when given) — "×" on that channel:
 * the channel goes and the ones above it close up. No-op when no channel is wired from there.
 */
export function removeChannelFrom(
  graph: OpGraph,
  to: string,
  set: SetRef,
  from: { node: string; port?: string },
): OpGraph {
  const node = graph.nodes[to];
  if (!node) return graph;
  const index = orderedBindings(node, set).findIndex(
    (b) => !!b && b.node === from.node && (from.port === undefined || b.port === from.port),
  );
  return index < 0 ? graph : removeVariadicPort(graph, to, set, index + 1, { detach: true });
}

/** Clear one channel's wire, leaving the channel (and every other channel's number) where it is. */
export function disconnectVariadic(graph: OpGraph, to: string, set: SetRef, index: number): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, to, `disconnectVariadic("${s.id}")`);
  const entries = orderedEntries(node, s);
  if (!Number.isInteger(index) || index < 1 || index > entries.length) {
    throw new Error(`cannot disconnect channel ${index} of "${s.id}" on node "${to}": its channels are 1…${entries.length}`);
  }
  const prev = entries[index - 1];
  entries[index - 1] = isWire(prev) ? (prev.value ?? null) : prev;
  return writeSet(graph, node, s, entries);
}

/** Rebuild a set from an ordered list of wires, resizing to match — "here is the whole layer stack now". */
export function setVariadicBindings(
  graph: OpGraph,
  nodeId: string,
  set: SetRef,
  bindings: readonly (PortBinding | null)[],
): OpGraph {
  const s = asSet(set);
  const node = nodeOrThrow(graph, nodeId, `setVariadicBindings("${s.id}")`);
  const lo = variadicMin(s);
  const hi = variadicMax(s);
  if (bindings.length < lo || bindings.length > hi) {
    throw new Error(`cannot give node "${nodeId}" ${bindings.length} "${s.id}" channel(s): the set declares ${lo}…${hi}`);
  }
  return writeSet(
    graph,
    node,
    s,
    bindings.map((b) => (b ? { wire: { node: b.node, port: b.port } } : null)),
  );
}
