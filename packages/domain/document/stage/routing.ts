// GATING + HIERARCHY — the two graph rewrites the stage domain needs and the substrate cannot own.
//
// Both are pure `OpGraph → OpGraph` transforms over `@commandagi/document/graph`. Neither invents a new
// concept: gating writes the substrate's OWN `disabled` flag, and hierarchy rides `meta`, which the
// substrate already promises to round-trip without semantics.
//
// ── 1. GATING (what a `router` node's decision DOES) ────────────────────────────────────────────────
//
// `evaluateGraph` already excludes `disabled` nodes from the order and from `outputs`. A router therefore
// does not need — and must not have — a second mute mechanism: {@link applyGating} sets `disabled` on the
// nodes the router turned off, and everything downstream (evaluation, memoization, the node dock's own
// muted rendering) works with no further knowledge that routing exists.
//
// One thing the substrate cannot decide for us, because it is domain semantics: what a MUTED node in a
// CHAIN means. In the generic substrate a disabled node's consumers resolve to `undefined`, which is right
// for a graph where each node produces a distinct value. A stage chain is not that shape — a `bundle` wire
// is the SAME scene flowing through governing stages, so muting one link must let the scene past, not
// sever it. {@link STAGE_BYPASS} is the stage domain declaring, per node type, which output port is a
// pass-through of which input port. Gating rewires consumers across a bypassable muted node and leaves them
// pointing AT the muted node when there is none — a muted `group` genuinely contributes nothing, and a
// consumer of one honestly gets nothing.
//
// Two node types decide what gets gated, and they arrive at it differently. A `router` NAMES the nodes.
// A `choose` node names only the case roots it passed over, and {@link gatedCone} widens those to
// everything that exists only to feed them — the part of the decision that needs the whole graph and so
// cannot live in a node's own `evaluate`. Both end at the same `disabled` flag; there is still exactly one
// mute concept, and {@link STAGE_PINNED_INPUTS} is the single exception to bypass rewiring that a chooser's
// id-named cases require.
//
// ── 2. HIERARCHY (why 40 nodes stay readable) ───────────────────────────────────────────────────────
//
// Detail is only useful if it can be collapsed. A node declares its cluster with `meta.group` (a group id);
// the graph declares the clusters themselves in `meta.groups` (label + optional parent, so groups nest).
// {@link collapseGroups} folds each named group into ONE `cluster` node carrying the group's external
// wiring. It is a DISPLAY projection — the returned graph is for a dock to draw, never for
// `evaluateGraph` to run (the `cluster` type is deliberately in no registry).
//
// This is NOT the `container` node, and the two must not drift into one. A display group is a way of
// LOOKING at nodes that remain siblings in the flat map: wires cross it freely, evaluation is untouched,
// and collapsing changes nothing about the result. A container genuinely HOLDS its nodes — they are a
// subgraph in its params, reachable only through its inlet/outlet, and switching it off switches them all
// off. Keeping both is the point: you can fold a cluster you are not currently reading without committing
// to a boundary, and you can draw a boundary without it being a view state someone can toggle away.

import {
  parseVariadicPortId,
  wiresInto,
  variadicPortId,
  wire,
  wireOf,
  wiresOf,
  type GraphNode,
  type OpGraph,
  type PortBinding,
} from "../graph/index.js";

/**
 * A node with its wires rewritten PER LOGICAL PORT: `f` gets each single port's wire (as a list of one)
 * and each channel set's wires in order, and returns the wires that port should now hold. A single port
 * keeps the first (a port holds one wire; none left → empty); a channel set is rebuilt from the list,
 * de-duplicated, in order. Ports without wires are untouched.
 */
function rewireNode(
  node: GraphNode,
  f: (wires: PortBinding[], port: string) => PortBinding[],
  keep: (port: string) => boolean = () => false,
): GraphNode {
  const inputs: GraphNode["inputs"] = {};
  const sets = new Map<string, PortBinding[]>();
  for (const [port, value] of Object.entries(node.inputs)) {
    const set = parseVariadicPortId(port)?.set;
    if (set !== undefined && !keep(set)) {
      if (!sets.has(set)) sets.set(set, []);
      const w = wireOf(node, port);
      if (w) sets.get(set)!.push(w);
      continue;
    }
    const w = wireOf(node, port);
    if (!w || keep(set ?? port)) {
      inputs[port] = value;
      continue;
    }
    const next = f([w], port)[0];
    inputs[port] = next ? { ...(value as object), wire: next } : null;
  }
  for (const [set, list] of sets) {
    const uniq: PortBinding[] = [];
    for (const b of f(list, set))
      if (!uniq.some((u) => u.node === b.node && u.port === b.port)) uniq.push(b);
    uniq.forEach((b, i) => (inputs[variadicPortId(set, i + 1)] = wire(b.node, b.port)));
  }
  return { ...node, inputs };
}

/**
 * Per node type: which OUTPUT port is a pass-through of which INPUT port when the node is muted.
 *
 * `group`, `produce`, `source` and `output` are absent on purpose. A group SYNTHESIZES a bundle from its
 * own params, a PRODUCE node synthesizes one from its own program, a source synthesizes an emitter, and an
 * output consumes — none of the four is a link in a chain, so there is nothing for the scene to flow past.
 * Muting one of those really does mean "this contributes nothing", and its consumers should see exactly
 * that. Concretely, for a producer: it has no bundle inlet at all, so there is no input a bypass could
 * name; a muted producer's consumer resolves to `undefined`, which `mergeBundles` reads as no members —
 * and because a consumer is almost always a `group`'s channels, a gated definition cluster drops out of the
 * consolidated bundle while every other cluster keeps flowing. That is what makes "gate which objects
 * exist" work at all.
 *
 * `expand` and `aggregate` ARE links in a chain, and they get the ordinary pass-through. This is the
 * reading that matters: muting a population operator does not empty the wire, it leaves the population as
 * it was. A muted `expand` means "do not break the nation into firms" — the nation flows past intact — and
 * a muted `aggregate` means "leave the parts as parts". Anything else would make switching off a
 * refinement delete the thing being refined.
 */
export const STAGE_BYPASS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  solver: { out: "in" },
  resolution: { out: "in" },
  // MATERIALIZE bypasses for the same reading `resolution` does, and it is the important one to get
  // right: muting "tessellate this into triangles" must mean "proceed with the exact description you
  // already had", never "there is nothing here". A viewport downstream of a muted materialize node
  // should report that it has b-reps and no mesh — which is a legible, fixable state — rather than
  // render an empty scene that looks like an empty document.
  materialize: { out: "in" },
  expand: { out: "in" },
  aggregate: { out: "in" },
  expr: { out: "in" },
  router: { out: "in" },
  // A CONTAINER is a chain link like any other, whatever it holds: muting it means "do not run these
  // stages", never "delete the scene they were going to run on". One flag switches off everything inside,
  // because the inside is not separately addressable from out here — that is what a boundary is.
  //
  // BOTH loop-carried ports bypass, and they have to. A container's four boundary sides carry the same
  // set (`bundle` + `signal` — see `./graph.ts`'s fold section), so bypassing only the bundle would
  // make muting a temporal container DELETE the accumulator riding beside it: the scene would flow past
  // and the signals it was folded with would vanish, which is a different document rather than the same
  // one with a loop switched off.
  container: { out: "in", signals: "signals" },
  couple: { coarse: "coarse", fine: "fine" },
};

/**
 * Input ports whose bindings are NEVER rewired across a muted node.
 *
 * `choose` is the only member and the reason is specific to it: its cases name their branch by NODE ID, so
 * bypassing a muted case root would silently re-point the wire at whatever that root was reading, and the
 * chooser would then be selecting something no case names. Every other consumer here treats its inputs as
 * anonymous traffic to merge, which is exactly what makes bypassing safe for them and wrong for this one.
 * A pinned binding to a muted node resolves to `undefined` — which the chooser reads as "this branch is
 * switched off", the honest answer, and the ordinary state of the branches its own gate just killed.
 */
export const STAGE_PINNED_INPUTS: Readonly<Record<string, readonly string[]>> = {
  choose: ["options"],
};

/**
 * Widen a set of gate ROOTS to everything that exists ONLY to feed them.
 *
 * This is what a `choose` node's decision needs and cannot compute for itself: an `evaluate` sees its own
 * node and its resolved inputs, never the graph. A chooser names the case roots it passed over; the
 * branches behind those roots are usually several nodes deep, and gating only the root would leave the
 * rest of a discarded alternative running — a branch ending in two chained solver stages would still put
 * its first stage in the plan.
 *
 * The rule is one line and is deliberately conservative: a node is dead when EVERY consumer of it is dead,
 * counting the edges into `via` from the roots as severed (they are the chooser reading its alternatives,
 * not the alternatives being used). So a node that also feeds an output tap, another branch, or anything
 * else still live is NOT swept up — a shared upstream survives, and gating never removes something the rest
 * of the document is still using. A node with no consumers at all is left alone; it is not part of anyone's
 * branch. Nodes in a cycle are never marked dead (each waits on the other), which is correct — a cycle is
 * already reported by `evaluateGraph` and must not also silently vanish.
 */
export function gatedCone(graph: OpGraph, roots: readonly string[], via: string): Set<string> {
  const rootSet = new Set(roots.filter((id) => !!graph.nodes[id]));
  if (rootSet.size === 0) return new Set();

  /** node id → the nodes that read it, with the roots' wires into `via` severed. */
  const consumers = new Map<string, Set<string>>();
  for (const id of Object.keys(graph.nodes)) consumers.set(id, new Set());
  for (const [id, node] of Object.entries(graph.nodes)) {
    for (const { wire: b } of wiresOf(node)) {
      if (id === via && rootSet.has(b.node)) continue;
      consumers.get(b.node)?.add(id);
    }
  }

  const dead = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of Object.keys(graph.nodes)) {
      if (dead.has(id)) continue;
      const cs = consumers.get(id)!;
      if (!rootSet.has(id) && cs.size === 0) continue;
      let all = true;
      for (const c of cs) {
        if (!dead.has(c)) {
          all = false;
          break;
        }
      }
      if (!all) continue;
      dead.add(id);
      changed = true;
    }
  }
  return dead;
}

/**
 * Follow a binding through any muted nodes it lands on, to the first live producer.
 *
 * Returns a LIST because a bypassed node's own input may be a channel set: skipping a muted merge point must
 * keep every upstream it was merging, not silently pick one.
 */
function throughGating(
  binding: PortBinding,
  gated: ReadonlySet<string>,
  nodes: Record<string, GraphNode>,
  seen: ReadonlySet<string>,
): PortBinding[] {
  if (!gated.has(binding.node)) return [binding];
  const node = nodes[binding.node];
  if (!node) return [binding];
  const inPort = STAGE_BYPASS[node.type]?.[binding.port];
  // No bypass for this type/port: leave the binding pointing at the muted node. `evaluateGraph` resolves
  // it to `undefined`, which is the honest reading of "the thing you were reading is switched off".
  if (inPort === undefined) return [binding];
  if (seen.has(binding.node)) return [];
  const next = new Set(seen).add(binding.node);
  return wiresInto(node, inPort).flatMap((b) => throughGating(b, gated, nodes, next));
}

/**
 * Return a graph in which every node in `gated` is `disabled`, and every binding that pointed at a
 * bypassable gated node is rewired to what that node was reading. Returns the SAME graph object when
 * `gated` is empty, so an unrouted graph pays nothing.
 */
export function applyGating(graph: OpGraph, gated: ReadonlySet<string>): OpGraph {
  if (gated.size === 0) return graph;
  const nodes: Record<string, GraphNode> = {};
  for (const [id, node] of Object.entries(graph.nodes)) {
    const pinned = STAGE_PINNED_INPUTS[node.type];
    const { inputs } = rewireNode(
      node,
      (wires) => wires.flatMap((b) => throughGating(b, gated, graph.nodes, new Set([id]))),
      (port) => !!pinned?.includes(port),
    );
    nodes[id] = gated.has(id) ? { ...node, inputs, disabled: true } : { ...node, inputs };
  }
  return {
    ...graph,
    nodes,
    ...(graph.outputs ? { outputs: graph.outputs.filter((id) => !gated.has(id)) } : {}),
  };
}

// ── Hierarchy ───────────────────────────────────────────────────────────────────────────────────────

/** One declared cluster. `parent` nests it inside another, so a body can be systems inside regions. */
export interface StageGroupDef {
  label: string;
  parent?: string;
  /** Authoring hint: this group opens collapsed in the dock. Advisory — the view owns the live state. */
  collapsed?: boolean;
}

/** The groups declared on a graph (`meta.groups`), keyed by group id. */
export function stageGroups(graph: OpGraph): Record<string, StageGroupDef> {
  const raw = (graph.meta as { groups?: unknown } | undefined)?.groups;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, StageGroupDef> = {};
  for (const [id, def] of Object.entries(raw as Record<string, unknown>)) {
    if (!def || typeof def !== "object") continue;
    const d = def as { label?: unknown; parent?: unknown; collapsed?: unknown };
    out[id] = {
      label: typeof d.label === "string" ? d.label : id,
      ...(typeof d.parent === "string" ? { parent: d.parent } : {}),
      ...(d.collapsed === true ? { collapsed: true } : {}),
    };
  }
  return out;
}

/** The group id a node declares, if any. */
export function groupOf(node: GraphNode | undefined): string | undefined {
  const g = (node?.meta as { group?: unknown } | undefined)?.group;
  return typeof g === "string" ? g : undefined;
}

/** Node ids per declared group, in graph order — what a dock needs to draw a cluster's contents. */
export function nodesByGroup(graph: OpGraph): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const id of Object.keys(graph.nodes)) {
    const g = groupOf(graph.nodes[id]);
    if (!g) continue;
    (out[g] ??= []).push(id);
  }
  return out;
}

/** The outermost collapsed group containing `group`, walking the parent chain. */
function collapsedAncestor(
  group: string,
  groups: Record<string, StageGroupDef>,
  collapsed: ReadonlySet<string>,
): string | undefined {
  let hit: string | undefined;
  const seen = new Set<string>();
  for (let g: string | undefined = group; g && !seen.has(g); g = groups[g]?.parent) {
    seen.add(g);
    if (collapsed.has(g)) hit = g;
  }
  return hit;
}

/** The node id a collapsed group folds into. */
export function clusterId(group: string): string {
  return `cluster:${group}`;
}

/**
 * Fold every named group into a single `cluster` node, hoisting its external wiring.
 *
 * A DISPLAY graph: `cluster` is in no registry, so this result is for a dock to draw and never for
 * `evaluateGraph` to run. Bindings entirely inside a cluster disappear (they are the cluster's internals);
 * bindings crossing the boundary are kept and re-pointed at the cluster. Nested collapsed groups fold into
 * their OUTERMOST collapsed ancestor, so collapsing "body" also swallows "body/circulatory".
 */
export function collapseGroups(graph: OpGraph, collapse: readonly string[]): OpGraph {
  const groups = stageGroups(graph);
  const wanted = new Set(collapse.filter((g) => groups[g]));
  if (wanted.size === 0) return graph;

  /** node id → the cluster node it was folded into. */
  const folded = new Map<string, string>();
  /** cluster id → the group it came from, and its member node ids. */
  const members = new Map<string, string[]>();
  for (const id of Object.keys(graph.nodes)) {
    const g = groupOf(graph.nodes[id]);
    if (!g) continue;
    const outer = collapsedAncestor(g, groups, wanted);
    if (!outer) continue;
    const cid = clusterId(outer);
    folded.set(id, cid);
    const list = members.get(cid);
    if (list) list.push(id);
    else members.set(cid, [id]);
  }
  if (folded.size === 0) return graph;

  const redirect = (b: PortBinding): PortBinding => {
    const cid = folded.get(b.node);
    return cid ? { node: cid, port: "out" } : b;
  };

  const nodes: Record<string, GraphNode> = {};
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (folded.has(id)) continue;
    const { inputs } = rewireNode(node, (wires) => wires.map(redirect));
    nodes[id] = { ...node, inputs };
  }

  for (const [cid, ids] of members) {
    const inside = new Set(ids);
    const external: PortBinding[] = [];
    let x = Infinity;
    let y = Infinity;
    for (const id of ids) {
      const n = graph.nodes[id]!;
      const meta = n.meta as { x?: number; y?: number } | undefined;
      if (typeof meta?.x === "number") x = Math.min(x, meta.x);
      if (typeof meta?.y === "number") y = Math.min(y, meta.y);
      for (const { wire: b } of wiresOf(n)) {
        if (inside.has(b.node)) continue;
        const rb = redirect(b);
        if (rb.node === cid) continue;
        if (!external.some((u) => u.node === rb.node && u.port === rb.port)) external.push(rb);
      }
    }
    const group = cid.slice("cluster:".length);
    nodes[cid] = {
      id: cid,
      type: "cluster",
      label: `${groups[group]?.label ?? group} · ${ids.length}`,
      inputs: {
        group,
        nodes: ids,
        ...Object.fromEntries(external.map((b, i) => [variadicPortId("in", i + 1), wire(b.node, b.port)])),
      },
      meta: {
        ...(groups[group]?.parent ? { group: groups[group]!.parent } : {}),
        cluster: group,
        ...(Number.isFinite(x) ? { x } : {}),
        ...(Number.isFinite(y) ? { y } : {}),
      },
    };
  }

  return {
    ...graph,
    nodes,
    ...(graph.outputs ? { outputs: graph.outputs.map((id) => folded.get(id) ?? id) } : {}),
  };
}
