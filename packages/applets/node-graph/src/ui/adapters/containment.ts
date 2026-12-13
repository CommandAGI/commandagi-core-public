// ─────────────────────────────────────────────────────────────────────────────
// NESTING — reading, editing and PRODUCING a graph that lives inside a node's params.
//
// The editor above this file has no concept of a "container". What it has is a strictly structural
// fact — SOME NODES HOLD A GRAPH — and three pure operations over it, all of which are ordinary
// `OpGraph → OpGraph` transforms so they inherit the substrate's undo, memoization and serialization
// without asking for anything new:
//
//   • {@link innerGraphOf} / {@link graphAtPath} — read down a path of holding nodes.
//   • {@link mutateAtPath}  — apply an edit at depth by rewriting the params of each node above it, so
//                             an inner edit IS an outer edit and there is one store, one undo history.
//   • {@link wrapSelection} — the authoring gesture: take nodes that are siblings and make them the
//                             inside of one new node, moving every crossing wire onto the boundary.
//
// WHY IT IS SHAPE-DRIVEN, NOT NAME-DRIVEN. Descent needs to know that a param is a graph; it does not
// need to know that the domain calls the holder a "container", and the moment this file knew that word
// the same machinery would stop working for the next domain that nests something. Reading is therefore
// pure shape (`{ nodes: {…} }`). Only CREATING a holder needs more — which node type to make, and which
// two types are the boundary — and that is a {@link NGContainment} descriptor, which a domain either
// declares or which {@link inferContainment} derives from the registry by port topology alone.
//
// WHY WRAPPING REFUSES RATHER THAN APPROXIMATES. A wrap is only worth having if the document means the
// same thing afterwards; a wrap that merges two upstreams because the boundary has one port has
// silently rewritten the graph, and the person's next reading of it is wrong. So every shape that
// cannot be expressed across a one-port boundary is a NAMED error that leaves the graph untouched.
// ─────────────────────────────────────────────────────────────────────────────

import { defaultInputsOf } from "@commandagi/document/graph/registry";
import type { InputSpec } from "@commandagi/document/graph/input-spec";
import {
  literals,
  mapWires,
  newNodeId,
  parseVariadicPortId,
  setLiterals,
  variadicPortId,
  wire,
  wiresOf,
  type GraphNode,
  type OpGraph,
  type PortBinding,
} from "@commandagi/document/graph";

// A structural view of just the registry facts this file needs — so it composes with any
// `OpRegistry<TCtx>` without dragging the domain's evaluation context through every signature.
interface PortShape {
  id: string;
  name: string;
  type: string;
}
export interface DefShape {
  type: string;
  category?: string;
  inputs: readonly PortShape[];
  /** channel sets (`in.1 … in.N`) — ports too, declared as a list. */
  variadic?: readonly PortShape[];
  outputs: readonly PortShape[];
  defaultInputs?: () => Record<string, unknown>;
  inputSpec?: InputSpec;
}

/** A def's declared input ports: its single ports, then its channel sets (as ports). */
function declaredInputs(def: DefShape | undefined): PortShape[] {
  return [...(def?.inputs ?? []), ...(def?.variadic ?? [])];
}

/** The concrete port key a wire lands on for a declared port: a set's first channel, else the port. */
function concretePort(def: DefShape | undefined, port: string): string {
  return def?.variadic?.some((v) => v.id === port) ? variadicPortId(port, 1) : port;
}

/** The declared type of a node's concrete input port (a channel's type is its set's). */
function inputPortType(def: DefShape | undefined, port: string): string | undefined {
  const set = parseVariadicPortId(port)?.set;
  return declaredInputs(def).find((p) => p.id === port || (set !== undefined && p.id === set))?.type;
}
export interface RegistryShape {
  get(type: string): DefShape | undefined;
  list(): DefShape[];
}

// ── Reading a nested graph ──────────────────────────────────────────────────────────────────────

/** Does this value have the shape of a graph? The whole of what descent needs to recognise. */
export function isGraphLike(value: unknown): value is OpGraph {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const nodes = (value as { nodes?: unknown }).nodes;
  return !!nodes && typeof nodes === "object" && !Array.isArray(nodes);
}

/**
 * The graph a node holds, and the param key it holds it under — or null for an ordinary node.
 *
 * First graph-shaped param wins, and a node with two would be a node with two insides, which no
 * boundary can address; the domain that invents one can declare which is meant.
 */
export function innerGraphOf(node: GraphNode | undefined): { key: string; graph: OpGraph } | null {
  if (!node) return null;
  for (const [key, value] of Object.entries(literals(node))) {
    if (isGraphLike(value)) return { key, graph: value };
  }
  return null;
}

/**
 * The graph at a path of holding nodes. `[]` is the graph itself; each further id is a node in the
 * graph before it. Returns null when the path is broken — the holder was deleted while it was open,
 * which the caller answers by returning the reader to a level that still exists.
 */
export function graphAtPath(root: OpGraph, path: readonly string[]): OpGraph | null {
  let graph: OpGraph = root;
  for (const id of path) {
    const inner = innerGraphOf(graph.nodes[id]);
    if (!inner) return null;
    graph = inner.graph;
  }
  return graph;
}

/**
 * Apply an edit to the graph at `path`, rewriting each holding node's params on the way back out.
 *
 * This is the whole reason an inner edit needs no second store: the result is one ordinary mutation of
 * the OUTER graph, so the host's undo sees one entry and the substrate's structural hash dirties
 * exactly the holder and its descendants.
 *
 * A broken path returns the graph UNCHANGED rather than throwing: the only way to get one is for the
 * holder to have been deleted between the gesture and its flush (a queued node-drag frame is the real
 * case), and taking down the store's mutate for it would lose the deletion too.
 */
export function mutateAtPath(
  root: OpGraph,
  path: readonly string[],
  fn: (g: OpGraph) => OpGraph,
): OpGraph {
  if (path.length === 0) return fn(root);
  const [head, ...rest] = path;
  const inner = innerGraphOf(root.nodes[head!]);
  if (!inner) return root;
  return setLiterals(root, head!, { [inner.key]: mutateAtPath(inner.graph, rest, fn) });
}

// ── The descriptor: what a domain must say before nesting can be AUTHORED ────────────────────────

/** One boundary port pair: an outer port on the holder, and the inner port that republishes it. */
export interface NGBoundaryPort {
  /** the port on the HOLDING node. */
  outerPort: string;
  /** the port on the boundary node INSIDE that carries the same value. */
  innerPort: string;
  type: string;
}

/**
 * Everything needed to CREATE nesting: which type holds a graph, under which key, and the two boundary
 * types with their port correspondence. Declared by a domain, or derived by {@link inferContainment}.
 */
export interface NGContainment {
  /** the node type that holds a graph. */
  type: string;
  /** the param key it holds it under. */
  graphParam: string;
  /** the node type that republishes the boundary INTO the inner graph (a source: no inputs). */
  entryType: string;
  /** the node type that is the inner graph's single exit. */
  exitType: string;
  /** inbound boundary ports, in the holder's port order. */
  entries: NGBoundaryPort[];
  /** the one outbound boundary port. `innerPort` is the exit node's INPUT — what inner producers feed. */
  exit: NGBoundaryPort;
}

/**
 * Derive a {@link NGContainment} from a registry, by SHAPE and PORT TOPOLOGY — never by type name.
 *
 * The rules, and why each is the honest reading:
 *   • The holder is the one type whose fresh params contain a graph. A type that starts life holding a
 *     graph is a type whose contents are its own business; nothing else in a registry looks like that.
 *   • The boundary types are the holder's own CATEGORY-mates — a domain that groups the three together
 *     has already said they belong to one another — split by the only structural difference there is:
 *     an entry has no inputs (it is a source), an exit has some.
 *   • Ports pair by TYPE. A boundary republishes a value; a pairing that changed the type would be a
 *     conversion, and nothing here is entitled to invent one.
 *
 * Anything ambiguous returns null and the editor simply never offers to wrap — a wrong guess here
 * would produce a plausible-looking graph that the domain then refuses, which is worse than no button.
 */
export function inferContainment(registry: RegistryShape): NGContainment | null {
  let holder: DefShape | undefined;
  let graphParam: string | undefined;
  for (const def of registry.list()) {
    let params: Record<string, unknown>;
    try {
      params = defaultInputsOf(def);
    } catch {
      continue; // a def whose defaults throw tells us nothing; it is certainly not the holder.
    }
    for (const [key, value] of Object.entries(params)) {
      if (!isGraphLike(value)) continue;
      if (holder) return null; // two holders: ambiguous, so say nothing.
      holder = def;
      graphParam = key;
    }
  }
  if (!holder || !graphParam) return null;

  const siblings = registry
    .list()
    .filter((d) => d.type !== holder!.type && d.category === holder!.category);
  const entryDefs = siblings.filter((d) => declaredInputs(d).length === 0 && d.outputs.length > 0);
  const exitDefs = siblings.filter((d) => declaredInputs(d).length > 0);
  if (entryDefs.length !== 1 || exitDefs.length !== 1) return null;
  const entryDef = entryDefs[0]!;
  const exitDef = exitDefs[0]!;

  // Inbound: each holder input port, paired with the entry node's output of the same type.
  const usedInner = new Set<string>();
  const entries: NGBoundaryPort[] = [];
  for (const p of declaredInputs(holder)) {
    const match = entryDef.outputs.find((o) => o.type === p.type && !usedInner.has(o.id));
    if (!match) continue; // a holder port with no inner counterpart cannot carry a crossing.
    usedInner.add(match.id);
    entries.push({ outerPort: p.id, innerPort: match.id, type: p.type });
  }
  if (entries.length === 0) return null;

  // Outbound: the holder output whose type the exit node accepts on an input.
  let exit: NGBoundaryPort | null = null;
  for (const p of holder.outputs) {
    const match = declaredInputs(exitDef).find((i) => i.type === p.type);
    if (!match) continue;
    exit = { outerPort: p.id, innerPort: match.id, type: p.type };
    break;
  }
  if (!exit) return null;

  return {
    type: holder.type,
    graphParam,
    entryType: entryDef.type,
    exitType: exitDef.type,
    entries,
    exit,
  };
}

// ── The wrap ────────────────────────────────────────────────────────────────────────────────────

export interface WrapOptions {
  containment: NGContainment;
  registry: RegistryShape;
  /** id factory, injected so a test can be deterministic. */
  newId?: (type: string) => string;
  /** label for the new holder. */
  label?: string;
}

const GAP = 320;

function bindingKey(b: PortBinding): string {
  return `${b.node}::${b.port}`;
}

function metaXY(node: GraphNode | undefined): { x: number; y: number } {
  const meta = (node?.meta ?? {}) as { x?: unknown; y?: unknown };
  return {
    x: typeof meta.x === "number" ? meta.x : 0,
    y: typeof meta.y === "number" ? meta.y : 0,
  };
}

function outputPortType(
  registry: RegistryShape,
  graph: OpGraph,
  b: PortBinding,
): string | undefined {
  const node = graph.nodes[b.node];
  if (!node) return undefined;
  return registry.get(node.type)?.outputs.find((p) => p.id === b.port)?.type;
}

function firstOutputPort(registry: RegistryShape, node: GraphNode): PortShape | undefined {
  return registry.get(node.type)?.outputs[0];
}

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function nameList(ids: readonly string[]): string {
  return ids.slice(0, 6).join(", ") + (ids.length > 6 ? ` (+${ids.length - 6} more)` : "");
}

/**
 * Move `ids` into a new holder node's own graph, inserting the boundary nodes and rewiring every wire
 * that crossed the selection onto them. Pure: a new graph out, the input untouched.
 *
 * SEMANTICS-PRESERVING, or a thrown error. The preserved property is the strong one — every node that
 * remains outside resolves the same values it did before — and it holds because of three facts that
 * are each checked rather than assumed:
 *
 *   1. Each inner binding that pointed outside now points at the entry node, and the entry node
 *      republishes exactly the holder's input, which is bound to exactly that former upstream. One
 *      source in, one source out: the value on the wire is untouched, it just travels through two more
 *      hops that are defined to forward it.
 *   2. Each outer binding that pointed inside now points at the holder's output, which is defined as
 *      the exit node's input, which is bound to exactly that former inner producer. Same argument,
 *      mirrored.
 *   3. Everything a one-port boundary cannot express — two upstreams feeding the selection through one
 *      port type, two inner producers read from outside, a crossing whose type the boundary has no
 *      port for — is REFUSED here, so there is no case in which the rewiring above merges or drops a
 *      wire and calls it a wrap.
 *
 * Node ids are preserved throughout: a selection, a saved reference and a solver instance all key off
 * them, and a gesture that renamed things while moving them would break every one of those quietly.
 */
export function wrapSelection(graph: OpGraph, ids: readonly string[], opts: WrapOptions): OpGraph {
  const { containment, registry } = opts;
  const newId = opts.newId ?? newNodeId;

  const inside = new Set(ids.filter((id) => !!graph.nodes[id]));
  if (inside.size === 0) throw new Error("Select the nodes to wrap first.");

  const boundaryTypes = new Set([containment.entryType, containment.exitType]);
  const boundary = [...inside].filter((id) => boundaryTypes.has(graph.nodes[id]!.type));
  if (boundary.length) {
    throw new Error(
      `${nameList(boundary)} ${boundary.length === 1 ? "is" : "are"} a boundary of the graph you are in — ` +
        `wrapping it would leave this level without one. Select the nodes between the boundaries instead.`,
    );
  }

  // ── Crossings IN: distinct outer source ports read by the selection, grouped by value type. ──
  const inbound = new Map<string, { binding: PortBinding; type: string }>();
  for (const id of inside) {
    const node = graph.nodes[id]!;
    const def = registry.get(node.type);
    for (const { port, wire: b } of wiresOf(node)) {
      {
        if (inside.has(b.node)) continue;
        const type = outputPortType(registry, graph, b) ?? inputPortType(def, port);
        if (!type) {
          throw new Error(
            `the wire from "${b.node}" into "${id}" has no known port type, so there is no way to tell ` +
              `which boundary port it should cross. Nothing was changed.`,
          );
        }
        inbound.set(bindingKey(b), { binding: b, type });
      }
    }
  }

  const byType = new Map<string, PortBinding[]>();
  for (const { binding, type } of inbound.values()) {
    const list = byType.get(type);
    if (list) list.push(binding);
    else byType.set(type, [binding]);
  }
  for (const [type, sources] of byType) {
    const entry = containment.entries.find((e) => e.type === type);
    if (!entry) {
      throw new Error(
        `a "${type}" wire crosses into this selection and the boundary has no "${type}" port, so the ` +
          `wrapped nodes could never receive it. Include the node it comes from, or leave it outside.`,
      );
    }
    if (sources.length > 1) {
      throw new Error(
        `${sources.length} different upstream ports feed this selection through its "${type}" input ` +
          `(${nameList(sources.map((s) => s.node))}), and the boundary has one. Merge them into a single ` +
          `node first, or include them in the selection.`,
      );
    }
  }

  // ── Crossings OUT: inner producers read from outside, INCLUDING by the document's own output taps. ──
  const outbound = new Map<string, PortBinding>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (inside.has(id)) continue;
    for (const { wire: b } of wiresOf(node)) {
      if (!inside.has(b.node)) continue;
      outbound.set(bindingKey(b), b);
    }
  }
  for (const id of graph.outputs ?? []) {
    if (!inside.has(id)) continue;
    const port = firstOutputPort(registry, graph.nodes[id]!);
    if (!port) {
      throw new Error(
        `"${id}" is one of this graph's outputs but has no output port to read — nothing was changed.`,
      );
    }
    outbound.set(bindingKey({ node: id, port: port.id }), { node: id, port: port.id });
  }
  if (outbound.size > 1) {
    throw new Error(
      `${outbound.size} of the selected nodes are read from outside it ` +
        `(${nameList([...outbound.values()].map((b) => b.node))}), and a wrapped subgraph has one exit. ` +
        `Wrap a part of it whose result leaves through a single node.`,
    );
  }

  let exitSource = [...outbound.values()][0];
  if (exitSource && outputPortType(registry, graph, exitSource) !== containment.exit.type) {
    throw new Error(
      `"${exitSource.node}" leaves this selection as a "${outputPortType(registry, graph, exitSource) ?? "?"}" ` +
        `value and the boundary's exit carries "${containment.exit.type}". Nothing was changed.`,
    );
  }
  if (!exitSource) {
    // Nothing outside reads the selection. The exit still has to exist (a subgraph with no way out is
    // not a subgraph), so it is wired to a node whose output nothing INSIDE reads either — the natural
    // end of the thing being wrapped. Which one it is cannot change the document: no one reads it.
    const readInside = new Set<string>();
    for (const id of inside) {
      for (const { wire: b } of wiresOf(graph.nodes[id])) if (inside.has(b.node)) readInside.add(b.node);
    }
    const terminals = [...inside].filter((id) => !readInside.has(id));
    for (const id of terminals.length ? terminals : [...inside]) {
      const port = registry
        .get(graph.nodes[id]!.type)
        ?.outputs.find((p) => p.type === containment.exit.type);
      if (port) {
        exitSource = { node: id, port: port.id };
        break;
      }
    }
  }
  if (!exitSource) {
    throw new Error(
      `none of the selected nodes produce a "${containment.exit.type}" value, so nothing could leave the ` +
        `wrapped subgraph. Nothing was changed.`,
    );
  }

  // ── Build the inner graph. ──
  const innerIds = new Set(inside);
  const entryId = uniqueId(newId(containment.entryType), innerIds);
  innerIds.add(entryId);
  const exitId = uniqueId(newId(containment.exitType), innerIds);
  innerIds.add(exitId);

  const entryPortFor = new Map<string, string>();
  for (const e of containment.entries) entryPortFor.set(e.type, e.innerPort);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const innerNodes: Record<string, GraphNode> = {};
  for (const id of inside) {
    const node = graph.nodes[id]!;
    const def = registry.get(node.type);
    innerNodes[id] = mapWires(node, (b, port) => {
      if (inside.has(b.node)) return b;
      const type = outputPortType(registry, graph, b) ?? inputPortType(def, port) ?? "";
      return { node: entryId, port: entryPortFor.get(type)! };
    });
    const { x, y } = metaXY(node);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  const entryDef = registry.get(containment.entryType);
  const exitDef = registry.get(containment.exitType);
  innerNodes[entryId] = {
    id: entryId,
    type: containment.entryType,
    inputs: defaultInputsOf(entryDef),
    meta: { x: minX - GAP, y: (minY + maxY) / 2 },
  };
  const exitInputs: GraphNode["inputs"] = defaultInputsOf(exitDef);
  for (const p of exitDef?.inputs ?? []) exitInputs[p.id] = null;
  exitInputs[concretePort(exitDef, containment.exit.innerPort)] = wire(exitSource.node, exitSource.port);
  innerNodes[exitId] = {
    id: exitId,
    type: containment.exitType,
    inputs: exitInputs,
    meta: { x: maxX + GAP, y: (minY + maxY) / 2 },
  };

  const innerGraph: OpGraph = {
    id: `${graph.id}:sub_${Object.keys(graph.nodes).length}`,
    nodes: innerNodes,
    // The domain tag rides along — a nested graph is the same KIND of document as the one it sits in,
    // and anything reading `meta.domain` to decide how to draw it must reach the same answer inside.
    ...(graph.meta?.domain !== undefined ? { meta: { domain: graph.meta.domain } } : {}),
  };

  // ── Build the holder and the outer graph. ──
  const outerTaken = new Set(Object.keys(graph.nodes));
  const holderId = uniqueId(newId(containment.type), outerTaken);
  const holderDef = registry.get(containment.type);
  const holderInputs: GraphNode["inputs"] = {
    ...defaultInputsOf(holderDef),
    [containment.graphParam]: innerGraph,
  };
  for (const p of holderDef?.inputs ?? []) holderInputs[p.id] = null;
  for (const [type, sources] of byType) {
    const entry = containment.entries.find((e) => e.type === type)!;
    holderInputs[concretePort(holderDef, entry.outerPort)] = wire(sources[0]!.node, sources[0]!.port);
  }
  const holder: GraphNode = {
    id: holderId,
    type: containment.type,
    ...(opts.label ? { label: opts.label } : {}),
    inputs: holderInputs,
    meta: { x: minX, y: minY },
  };

  const exitKey = bindingKey(exitSource);
  const redirect = (b: PortBinding): PortBinding =>
    bindingKey(b) === exitKey ? { node: holderId, port: containment.exit.outerPort } : b;

  const outerNodes: Record<string, GraphNode> = {};
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (inside.has(id)) continue;
    outerNodes[id] = mapWires(node, redirect);
  }
  outerNodes[holderId] = holder;

  let outputs = graph.outputs;
  if (outputs) {
    const mapped: string[] = [];
    for (const id of outputs) {
      const next = inside.has(id) ? holderId : id;
      if (!mapped.includes(next)) mapped.push(next);
    }
    outputs = mapped;
  }

  return { ...graph, nodes: outerNodes, ...(outputs ? { outputs } : {}) };
}
