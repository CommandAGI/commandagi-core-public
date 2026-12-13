// INSTANCE — a graph used inside another graph.
//
// A graph with inputs (`./inputs.ts`) is a parametric asset. Using it in another graph is a node whose
// PORTS ARE THOSE INPUTS: the outer node's port `width` holds a literal or a wire, exactly like any other
// port, and evaluating the node evaluates the inner graph with `width` set to that value. Two ways in:
//   • MERGE (insert, it stays editable). The sub-graph's nodes become native nodes in the host, re-id'd
//     under a namespace, its wires re-pointed, its input nodes kept as host input nodes (namespaced) with
//     the chosen values — so the inserted content stays parametric.
//   • INSTANCE (live reference). One node holds the nested document's ref in its `__instance` port and the
//     sub-graph's inputs as its other ports; the domain registers an op whose `evaluate` calls
//     {@link evaluateInstance}.
//
// No I/O of its own: `mergeSubGraph` takes an already-parsed sub-`OpGraph`; the live path
// (`prepareInstances` / `evaluateInstance`) takes an INJECTED `load` for the domain's async unpack and
// otherwise stays pure. See "Live instance resolution" below.

import { evaluateGraph, type EvalCache } from "./evaluate.js";
import { graphInputs, isGraphInput, setGraphInputValue } from "./inputs.js";
import { mapWires, newNodeId } from "./mutate.js";
import type { OpRegistry } from "./registry.js";
import { literalOf, literals, type GraphNode, type OpGraph } from "./types.js";

/** A locator for a nested document — a public-library asset path, or a file by path. */
export interface PackageRef {
  /** A public-asset-bucket path (zero-copy URL reference). */
  assetPath?: string;
  /** A document file, by path relative to the referring document's folder. */
  path?: string;
  /** Display name (UI/label). */
  name?: string;
  /** Which of the nested document's own artboards the instance shows (a video's `<composition artboard>`); absent: its
   *  own frame. Not part of the ref's key: one load serves every artboard. */
  artboard?: string;
}

/** The port under which an instance node holds its reference. */
export const INSTANCE_REF_KEY = "__instance";

/**
 * Build a live INSTANCE node of the given domain op `type` referencing a nested document. `values` are
 * the nested graph's inputs by name (each becomes a port of this node); `extra` are the domain op's own
 * ports (a placement, a start time).
 */
export function makeInstanceNode(
  type: string,
  ref: PackageRef,
  values?: Record<string, unknown>,
  extra?: Record<string, unknown>,
): GraphNode {
  return {
    id: newNodeId(type),
    type,
    label: ref.name,
    inputs: { [INSTANCE_REF_KEY]: ref, ...values, ...extra },
  };
}

/** Read an instance node's ref back out. */
export function instanceRef(node: GraphNode): PackageRef | undefined {
  const ref = literalOf(node, INSTANCE_REF_KEY);
  return ref && typeof ref === "object" ? (ref as PackageRef) : undefined;
}

/** An instance node's input values for its nested graph: every literal port except the ref. */
export function instanceValues(node: GraphNode): Record<string, unknown> {
  const { [INSTANCE_REF_KEY]: _ref, ...rest } = literals(node);
  return rest;
}

/**
 * MERGE a sub-graph into `host` as native, editable nodes. Every sub node is cloned under a fresh id
 * (`<namespace>__<id>`), its wires re-pointed at the clones; the sub's input nodes come along as host
 * input nodes (so the content stays parametric) with `values` (by the sub's input name) applied. Returns
 * the new host graph plus `rootNodeIds` — the cloned ids of the sub's terminal outputs, for the caller to
 * wire into the host.
 */
export function mergeSubGraph(
  host: OpGraph,
  sub: OpGraph,
  opts?: { values?: Record<string, unknown>; namespace?: string },
): { graph: OpGraph; rootNodeIds: string[] } {
  const ns = opts?.namespace ?? newNodeId("inst");
  const idMap = new Map<string, string>();
  for (const oldId of Object.keys(sub.nodes)) idMap.set(oldId, `${ns}__${oldId}`);
  const remap = (id: string) => idMap.get(id) ?? id;

  let valued = sub;
  for (const [name, value] of Object.entries(opts?.values ?? {})) {
    if (value !== undefined && isGraphInput(sub.nodes[name])) valued = setGraphInputValue(valued, name, value);
  }

  const clonedNodes: Record<string, GraphNode> = { ...host.nodes };
  for (const [oldId, node] of Object.entries(valued.nodes)) {
    const newId = remap(oldId);
    const rewired = mapWires(node, (w) => ({ node: remap(w.node), port: w.port }));
    clonedNodes[newId] = { ...rewired, id: newId };
  }
  const graph: OpGraph = { ...host, nodes: clonedNodes };
  const rootNodeIds = (sub.outputs ?? []).map(remap);
  return { graph, rootNodeIds };
}

// ── Live instance resolution: async load → sync evaluate ────────────────────────────────────────────
//
// Evaluation is synchronous + pure, but a live instance node references an EXTERNAL package that must be
// loaded (async ZIP unpack + asset hydration) before it can be evaluated. The seam that bridges the two:
//   1. ASYNC PREP (host, off the eval path): `prepareInstances(graph, load)` walks the graph for instance
//      refs (recursively through loaded sub-graphs), calls the domain's `load` I/O for each, and returns a
//      SYNCHRONOUS `InstanceResolver`.
//   2. SYNC EVAL: the domain threads that resolver into its eval `ctx` and registers an `instance` OpDef
//      whose `evaluate` calls `evaluateInstance` — a sync lookup + sub-graph evaluation.
// This is why a nested comp renders live WITHOUT copying the sub-package's blobs into the host: the sub is
// evaluated in its OWN resolved context (its assets intact), not flattened into the parent.

/** A nested document loaded + ready for SYNCHRONOUS evaluation: its sub-graph plus an optional domain
 *  sub-eval `ctx` (e.g. an asset store scoped to this package's blobs). */
export interface ResolvedInstance<TCtx = unknown> {
  graph: OpGraph;
  /** Domain ctx for evaluating THIS sub-graph (its own hydrated assets). Falls back to the caller's ctx. */
  ctx?: TCtx;
}

/** Synchronous lookup of a pre-loaded nested package by ref. Populated asynchronously by {@link prepareInstances}. */
export interface InstanceResolver<TCtx = unknown> {
  /**
   * `values`: what the instance gives the nested document's parameters, for a domain whose nested document is run
   * with them (a drawing in code): there one file run with two sets of values is two entries. A domain whose nested
   * graph takes them as graph inputs at evaluation ignores it.
   */
  get(ref: PackageRef, values?: Record<string, unknown>): ResolvedInstance<TCtx> | undefined;
}

/** A stable string key for a {@link PackageRef} (dedupe + resolver map keying). */
export function packageRefKey(ref: PackageRef): string {
  if (ref.assetPath) return `asset:${ref.assetPath}`;
  if (ref.path) return `file:${ref.path}`;
  return `name:${ref.name ?? ""}`;
}

/** Every instance ref directly present in a graph (one level; {@link prepareInstances} recurses). */
export function collectInstanceRefs(graph: OpGraph): PackageRef[] {
  const out: PackageRef[] = [];
  for (const node of Object.values(graph.nodes)) {
    const ref = instanceRef(node);
    if (ref) out.push(ref);
  }
  return out;
}

/** A persistent, caller-held cache of successfully-loaded packages, reused across {@link prepareInstances}
 *  calls so rebuilds don't re-fetch. Holds ONLY successful loads (failures/misses are retried next call).
 *  Invalidate by deleting a `packageRefKey(ref)` entry (or `.clear()`) when a referenced source changes. */
export type InstanceLoadCache<TCtx = unknown> = Map<string, ResolvedInstance<TCtx>>;

/**
 * Async-load every nested package referenced by `graph` (recursively through loaded sub-graphs, deduped by
 * ref key, cycle-guarded by depth) into a synchronous {@link InstanceResolver}. `load` performs the domain
 * I/O (fetch bytes → unpack → hydrate assets → `{ graph, ctx }`); a ref that fails to load resolves to
 * `undefined` (its instance node renders empty rather than throwing). Call this in the host's async rebuild
 * BEFORE `evaluateGraph`, then pass the resolver into the domain eval ctx.
 *
 * Pass `opts.cache` (a caller-persisted {@link InstanceLoadCache}) to make rebuilds incremental: a ref
 * already loaded successfully is reused without re-fetching; only new/failed refs hit `load`. The caller
 * invalidates by deleting the ref's key (or clearing the cache) when the source changes.
 */
export async function prepareInstances<TCtx = unknown>(
  graph: OpGraph,
  load: (ref: PackageRef) => Promise<ResolvedInstance<TCtx> | undefined>,
  opts?: { maxDepth?: number; cache?: InstanceLoadCache<TCtx> },
): Promise<InstanceResolver<TCtx>> {
  const resolved = new Map<string, ResolvedInstance<TCtx> | undefined>();
  const visited = new Set<string>(); // per-call dedupe + cycle guard (independent of the persistent cache)
  const cache = opts?.cache;
  const maxDepth = opts?.maxDepth ?? 8;
  const walk = async (g: OpGraph, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    for (const ref of collectInstanceRefs(g)) {
      const key = packageRefKey(ref);
      if (visited.has(key)) continue;
      visited.add(key);
      let hit = cache?.get(key);
      if (!hit) {
        hit = (await load(ref).catch(() => undefined)) ?? undefined;
        if (hit && cache) cache.set(key, hit); // cache only successful loads
      }
      resolved.set(key, hit);
      if (hit) await walk(hit.graph, depth + 1);
    }
  };
  await walk(graph, 0);
  return { get: (ref) => resolved.get(packageRefKey(ref)) };
}

/**
 * Evaluate a live instance node's referenced sub-graph and return its terminal output on `outputPort`.
 * Called from a domain's `instance` OpDef.evaluate with the node's RESOLVED ports: every port named like
 * one of the sub-graph's inputs (a literal or a wire, resolved) becomes that input's value. Evaluates the
 * sub with the SAME domain registry + the sub's own ctx and maps its first terminal output value onto
 * `outputPort`. Returns `{ [outputPort]: undefined }` when the ref is unresolved (not yet loaded / failed).
 */
export function evaluateInstance<TCtx>(
  node: GraphNode,
  inputs: Record<string, unknown>,
  o: {
    resolver: InstanceResolver<TCtx>;
    registry: OpRegistry<TCtx>;
    /** Fallback ctx when the resolved instance carries none (also used for nested-instance resolution). */
    ctx: TCtx;
    outputPort: string;
    /** Optional per-instance memo cache (keep sub-eval incremental; omit for correctness-first). */
    cache?: EvalCache;
  },
): Record<string, unknown> {
  const ref = instanceRef(node);
  const resolved = ref ? o.resolver.get(ref) : undefined;
  if (!resolved) return { [o.outputPort]: undefined };
  const sub = resolved.graph;
  const values: Record<string, unknown> = {};
  for (const { name } of graphInputs(sub)) if (inputs[name] !== undefined) values[name] = inputs[name];
  const subCtx = resolved.ctx ?? o.ctx;
  const res = evaluateGraph(sub, o.registry, subCtx, { inputs: values, ...(o.cache ? { cache: o.cache } : {}) });
  const termId = (sub.outputs ?? [])[0];
  const term = termId ? res.outputs[termId] : undefined;
  const value = term ? Object.values(term)[0] : undefined;
  return { [o.outputPort]: value };
}
