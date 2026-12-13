// AUTHORING — building documents in code, the way the sketch reads.
//
//     const layer1 = rect({ w: 200 });
//     const layer2 = blur(gradient({ ... }), { radius: 4 });
//     const image  = drawing({ layers: [layer1, layer2] });
//     await image.export("./out/image.png");
//
// ## Free functions, not a builder object
//
// Three shapes were available and this is the third:
//
//   1. an explicit document (`d.rect(...)`) — no ambient state, and ugliest;
//   2. an ambient/implicit document — prettiest, and hostile to a script generating a hundred
//      documents or to any concurrent use. Rejected;
//   3. free functions returning UNBOUND handles, with the document assembled at the end.
//
// (3) is what the sketch literally writes, and it works because a {@link NodeHandle} carries its OWN
// upstream subgraph rather than pointing into a graph that must already exist. Composing ops merges
// those subgraphs.
//
// The merge is only clean because node identity is CONTENT-DERIVED: an id is the hash of the node's
// type, its params and its upstream identities, so two identical subtrees are literally the same node
// and merging them is a no-op rather than a duplication. That property came from making the evaluation
// memo content-addressed (`graph/hash.ts`); before it, this API would have produced a graph with N
// copies of every shared prefix.
//
// ## Lazy construction, eager on demand
//
// An op function ADDS A NODE. It does not compute pixels. That is not ceremony, and the reason is a
// product reason rather than a performance one: **the graph IS the document.** If `rect(...)` returned
// a raster, `export()` could still write a PNG but `save()` would have nothing to save — you would
// hold the OUTPUT and not the DESIGN, and a 3D document that is a baked mesh rather than a feature tree is
// an export, not a CAD file. Parametric edit, re-render, fork-from-snapshot and agent editing all rest
// on the design surviving.
//
// When you DO want the value, {@link NodeHandle.execute} forces it — and costs nothing extra, because
// the memo is content-addressed: forcing a subgraph and then exporting the document that contains it
// reuses the identical cache entry. You cannot pay twice.
//
// One verb, deliberately. What varies between ops is the TYPE of what comes back, not the verb; a
// per-op verb vocabulary would be a second thing to keep in sync and a second thing to remember.

import { hashString, canonical } from "./graph/hash.js";
import { wire, wireOf, type GraphNode, type OpGraph } from "./graph/types.js";
import { variadicPortId } from "./graph/variadic.js";
import type { OpRegistry } from "./graph/registry.js";
import { evaluateGraph, type EvalCache } from "./graph/evaluate.js";
import { defaultsOf, resolveInputs, type InputSpec, type AuthoredInputs } from "./graph/input-spec.js";

/**
 * A value in a graph under construction: one output port of one node, carrying every node it depends
 * on.
 *
 * `nodes` is the handle's whole upstream cone. Holding it here rather than in an ambient graph is what
 * lets these functions be free — a handle is complete on its own, so it can be passed, stored, reused
 * across documents, or thrown away without anything else knowing.
 */
export interface NodeHandle {
  /** The node's id — a CONTENT hash, so identical subtrees share one id. */
  readonly id: string;
  /** Which of the node's output ports this handle refers to. */
  readonly port: string;
  /** This node and every node upstream of it. */
  readonly nodes: ReadonlyMap<string, GraphNode>;
}

/** Anything an op will accept where an input is expected. */
export type Input = NodeHandle | readonly NodeHandle[] | null | undefined;

function isHandle(v: unknown): v is NodeHandle {
  return typeof v === "object" && v !== null && "id" in v && "port" in v && "nodes" in v;
}

/** Merge every handle's upstream cone into one map. Identical ids collapse — that is the point. */
function mergeUpstream(inputs: readonly Input[]): Map<string, GraphNode> {
  const nodes = new Map<string, GraphNode>();
  for (const input of inputs) {
    if (!input) continue;
    for (const h of isHandle(input) ? [input] : input) {
      for (const [id, node] of h.nodes) nodes.set(id, node);
    }
  }
  return nodes;
}

/** Write one input into a port map: a handle is a wire on `port`; a list of handles is the channels
 *  `port.1 … port.N` (a port holds one wire; many upstreams are channels). */
function writeInput(into: GraphNode["inputs"], port: string, input: Input): void {
  if (!input) {
    into[port] = null;
    return;
  }
  if (isHandle(input)) {
    into[port] = wire(input.id, input.port);
    return;
  }
  input.forEach((h, i) => (into[variadicPortId(port, i + 1)] = wire(h.id, h.port)));
}

/**
 * Create a node and return a handle to one of its outputs.
 *
 * The id is derived from the node's CONTENT — its type, its canonical params, and the identities of
 * everything it reads. Two calls with the same arguments therefore produce the same id, so a subtree
 * built twice is one node and a document assembled from overlapping branches has no duplicates.
 */
export function node(
  type: string,
  params: Record<string, unknown>,
  inputs: Record<string, Input> = {},
  outPort = "out",
): NodeHandle {
  const nodes = mergeUpstream(Object.values(inputs));
  const wires: GraphNode["inputs"] = {};
  for (const [port, input] of Object.entries(inputs)) writeInput(wires, port, input);

  const upstreamSig = Object.keys(wires)
    .sort()
    .map((port) => {
      const w = wireOf({ id: "", type, inputs: wires }, port);
      return `${port}=${w ? `${w.node}:${w.port}` : ""}`;
    })
    .join("|");
  const id = `${type}-${hashString(`${type} ${canonical(params)} ${upstreamSig}`)}`;

  nodes.set(id, { id, type, inputs: { ...params, ...wires } });
  return { id, port: outPort, nodes };
}

/**
 * Turn one registered op into an authoring FUNCTION, typed by its own input spec.
 *
 * ```ts
 * export const rect = defineOp(drawRegistry, "rect", RECT_PARAMS);
 * rect({ w: 200 });          // typed against RECT_PARAMS; `wdith` is a compile error
 * ```
 *
 * The spec is passed rather than read off the registry at runtime because TYPES have to come from a
 * value the compiler can see. It is the SAME object the op declares, so the function and the engine
 * cannot disagree about what an input is — which is the whole reason this is not code generation: there
 * is no emitted file to go stale.
 */
export function defineOp<S extends InputSpec>(
  type: string,
  spec: S,
  opts?: { inputs?: readonly string[]; outPort?: string },
): (params?: AuthoredInputs<S>, inputs?: Record<string, Input>) => NodeHandle {
  return (params, inputs = {}) =>
    node(type, resolveInputs(spec, params ?? {}) as Record<string, unknown>, inputs, opts?.outPort);
}

/**
 * The same, for an op whose FIRST argument is its input — the shape a modifier reads best in.
 *
 * ```ts
 * export const blur = defineModifier("blur", BLUR_PARAMS, "in");
 * blur(layer, { radius: 4 });
 * ```
 */
export function defineModifier<S extends InputSpec>(
  type: string,
  spec: S,
  inPort = "in",
  opts?: { outPort?: string },
): (input: Input, params?: AuthoredInputs<S>) => NodeHandle {
  return (input, params) =>
    node(
      type,
      resolveInputs(spec, params ?? {}) as Record<string, unknown>,
      { [inPort]: input },
      opts?.outPort,
    );
}

/**
 * The {@link OpGraph} a handle (or several) describes — the bridge from authoring to everything else.
 *
 * `outputs` names the terminal nodes, so an editor opening the document knows what to render without
 * re-deriving it from the topology.
 */
export function graphOf(handles: Input, id = "graph"): OpGraph {
  const list = !handles ? [] : isHandle(handles) ? [handles] : [...handles];
  const nodes: Record<string, GraphNode> = {};
  for (const [nid, n] of mergeUpstream(list)) nodes[nid] = n;
  return { id, nodes, outputs: list.map((h) => h.id) };
}

/**
 * EVALUATE a handle and return the value on its port — the "just do the thing" verb.
 *
 * Async because forcing a value may need work an op cannot do synchronously (resolving a deferred
 * asset, reaching a kernel that no longer runs in-process). The signature does not change when an op
 * later needs that, which is why it is async even where today's registries are not.
 *
 * Pass a shared `cache` across calls — and across documents — to make repeated forcing free. Because
 * the memo is content-addressed, a handle forced here and then exported as part of a document reuses
 * the same entry rather than recomputing.
 */
export async function execute<TCtx>(
  handle: NodeHandle,
  registry: OpRegistry<TCtx>,
  ctx: TCtx,
  opts?: { cache?: EvalCache },
): Promise<unknown> {
  const res = evaluateGraph(graphOf(handle), registry, ctx, opts);
  const err = res.errors[handle.id];
  // A failed node THROWS here rather than resolving to undefined. `evaluateGraph` collects errors
  // because a whole-document rebuild must not stop at the first bad node; a caller who asked for ONE
  // value wants to know it could not be produced.
  if (err) throw new Error(`${handle.id}: ${err}`);
  return res.outputs[handle.id]?.[handle.port];
}

/** Every issue in a handle's whole subgraph — unregistered types, thrown ops, cycles. */
export function problems<TCtx>(
  handles: Input,
  registry: OpRegistry<TCtx>,
  ctx: TCtx,
): Record<string, string> {
  return evaluateGraph(graphOf(handles), registry, ctx).errors;
}

export { defaultsOf, resolveInputs };
