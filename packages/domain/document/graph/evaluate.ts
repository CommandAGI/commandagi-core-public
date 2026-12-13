// EVALUATE — the op-graph REBUILD every editor needs, generalized. Given a graph, its domain registry,
// and a domain context, this:
//   1. topologically orders the nodes (Kahn's algorithm) over the input-binding edges;
//   2. detects CYCLES and REPORTS them (as per-node errors) instead of hanging;
//   3. evaluates each node in order, pulling the already-resolved outputs of its upstream bindings;
//   4. MEMOIZES BY CONTENT — see below.
//
// Pure: it calls each op's `evaluate` with the domain `ctx` and otherwise touches nothing outside the
// graph. No I/O, no filesystem, no fetch. A script may build, evaluate and compose graphs entirely in
// memory; nothing here ever needs a document to exist as a file.
//
// ## The memo is CONTENT-ADDRESSED (was: address-addressed)
//
// The cache used to be keyed by a node's **id**, with each node's key chaining the *structural hashes*
// of its upstream nodes. Both halves identified work by ADDRESS — a node id is the graph's equivalent
// of a file path — and both cost real recomputation:
//
//   • Keyed by id, two IDENTICAL subgraphs shared nothing. A script generating a hundred variant graphs
//     recomputed the common prefix a hundred times.
//   • Chained through *structural* hashes, ANY param change invalidated the entire descendant cone —
//     including a change whose output was identical. The cascade was unbounded and provably wasted.
//
// Now: a node's key is `(type, params, disabled, the CONTENT HASHES of the upstream OUTPUTS it reads)`,
// and the cache is keyed by that hash rather than by the node id. Two consequences, both load-bearing:
//
//   • **Structural sharing.** The same work hits the same entry across nodes, across graphs, and across
//     documents — a copy-pasted subtree and a script's hundredth variant reuse the first one's result.
//   • **The cascade STOPS at the first unchanged output.** A node whose params moved but whose outputs
//     did not now produces the same content hash, so its descendants hit their memo. This is the whole
//     point: invalidation follows data, not edits.
//
// ## When a value cannot be hashed
//
// `hashValue` refuses functions, live handles and opaque class instances rather than guessing
// ({@link ../graph/hash}). A node whose outputs are unhashable falls back to its STRUCTURAL identity —
// the node id plus its upstream structural signature — which is exactly the old behaviour, scoped to
// the nodes that need it. It is correct but unshared: such a node re-runs when anything upstream is
// touched. A domain that owns a big or opaque value declares `OpDef.hashOutputs` to supply its own
// identity and gets full content addressing back.
//
// This preserves the invariant the old comment stated and the old code could not enforce: a handle
// mutated IN PLACE is invisible to a structural hash. It still is — but such a node is now identified
// as unhashable and never serves a memo hit derived from its contents, so an in-place mutation can no
// longer be silently cached as unchanged.

import { assertPortPath, isNestedPort, isWire, setPortPath, upstreamIds, type OpGraph, type PortBinding } from "./types.js";
import type { OpRegistry } from "./registry.js";
import { withInputValues } from "./inputs.js";
import { DRIVES_PORT, driveRefusal, drivesOf, withField } from "./drives.js";
import { UNHASHABLE, canonical, hashOutputMap, hashString } from "./hash.js";
import {
  CODE_OP,
  CODE_SOURCE_PORT,
  codeInputsOf,
  codeOutputs,
  createCodeResolver,
  type CodeRequest,
  type CodeResolver,
  type CodeRun,
} from "./code.js";

/**
 * A node's memoized evaluation.
 *
 * `hash` is the node's INPUT key (what it was computed from); `contentHash` is the identity of what it
 * PRODUCED, which is what downstream nodes chain through. Keeping both is what lets the cascade stop:
 * a recompute that yields the same `contentHash` leaves every descendant key unchanged.
 */
export interface CachedNode {
  hash: string;
  outputs: Record<string, unknown>;
  /** Content identity of `outputs`, or `undefined` when they could not be hashed. */
  contentHash?: string;
}

/**
 * Cross-call memo, keyed by a node's CONTENT-ADDRESSED input hash — not by node id.
 *
 * Pass the SAME cache into successive `evaluateGraph` calls for incremental rebuilds, and pass it
 * across DIFFERENT graphs to share identical work between them.
 */
export type EvalCache = Map<string, CachedNode>;

export interface EvaluateOptions {
  /**
   * Values for the graph's own inputs (`./inputs.ts`), by input name — what evaluating a graph "with
   * these inputs" means. Absent names keep their defaults.
   */
  inputs?: Record<string, unknown>;
  /** Evaluate these nodes and their active dependencies only. Omitted preserves all-node evaluation;
   * [] is an intentionally empty demand. Missing requested IDs are reported in errors. */
  targetNodeIds?: readonly string[];
  /** Reuse (and update) this cache so only nodes whose input hash changed are recomputed. */
  cache?: EvalCache;
  /**
   * Entries to keep in `cache` after this evaluation. The cache is content-addressed, so it is no
   * longer bounded by "the nodes in this graph" — that is the point of it, and it means the bound has
   * to be stated rather than derived. Least-recently-used entries beyond this are evicted.
   *
   * Default {@link DEFAULT_CACHE_LIMIT}. Pass `Infinity` for a caller that manages its own lifetime
   * (a one-shot script, a headless render).
   */
  cacheLimit?: number;
  /**
   * Files already run for this graph's code nodes (`./code.ts`). A code node whose (source, inputs) is not
   * here is reported in `codeRequests` and errors "not run yet"; without a resolver every code node does.
   */
  code?: CodeResolver;
}

/**
 * Entries retained in an {@link EvalCache} by default.
 *
 * MEMORY, stated rather than assumed: the cache holds each entry's OUTPUTS, and for a mesh-bearing
 * domain those are megabytes each. The previous, id-keyed cache was implicitly bounded by the node
 * count of the current graph (tens to low hundreds) because it evicted anything not in this graph.
 * Content addressing removes that bound on purpose — cross-graph reuse is the feature — so the bound
 * becomes a stated policy, and this default is deliberately within an order of magnitude of the old
 * effective one rather than as large as sharing would like.
 *
 * Two callers should override it: an editor whose outputs are heavy may pass its own graph size (giving
 * up cross-document sharing to hold memory flat), and a script generating documents in bulk should pass
 * something much larger, or `Infinity`, since that is exactly the workload the sharing exists for.
 */
export const DEFAULT_CACHE_LIMIT = 1024;

export interface EvaluateResult {
  /** Per node: its outputs keyed by output port id. Skipped (disabled / cyclic) nodes are absent. */
  outputs: Record<string, Record<string, unknown>>;
  /** Per node: an error message (unregistered type, thrown evaluate, or "cycle"). */
  errors: Record<string, string>;
  /** The evaluation order actually used (topological; cyclic nodes are excluded). */
  order: string[];
  /**
   * Per node: the content identity of its outputs, when they could be hashed.
   *
   * Exported because it is the useful half for callers doing their own downstream caching (a renderer
   * keying a GPU upload, a thumbnailer, an exporter deciding whether to re-emit). Absent for a node
   * whose outputs are unhashable, which is a real answer — "this value has no content identity" — and
   * must not be read as "unchanged".
   */
  contentHashes: Record<string, string>;
  /** Code nodes whose file has not been run with the inputs they resolved to (`evaluateGraphWithCode`
   *  runs these and evaluates again). Includes requests from nested subgraphs. */
  codeRequests: CodeRequest[];
}

/**
 * Topologically order + evaluate an op graph. Disabled nodes are excluded from the order (and from
 * `outputs`); their downstream inputs resolve to `undefined`. Cyclic nodes are reported in `errors`
 * (message `"cycle"`) and skipped — evaluation never hangs.
 */
export function evaluateGraph<TCtx>(
  graph0: OpGraph,
  registry: OpRegistry<TCtx>,
  ctx: TCtx,
  opts?: EvaluateOptions,
): EvaluateResult {
  // The graph's own inputs first: each given value replaces its input node's `value` literal, so it flows
  // into that node's hash below and incremental memoization stays correct. Same graph when none given.
  const graph = withInputValues(graph0, opts?.inputs);
  const nodes = graph.nodes;
  const ids = Object.keys(nodes);
  /** Per node: the input nodes whose drives reach a field of it (`./drives.ts`). */
  const drives = new Map<string, { input: string; field: string }[]>();
  /** Per target: the input nodes that drive it, so a demanded target evaluates its inputs first. */
  const driveSources = new Map<string, string[]>();
  /** Drives that name a node this graph does not have: reported on the input that wrote them. */
  const driveMisses: { input: string; target: string }[] = [];
  for (const id of ids) {
    for (const d of drivesOf(nodes[id])) {
      if (!nodes[d.target]) {
        driveMisses.push({ input: id, target: d.target });
        continue;
      }
      const list = drives.get(d.target) ?? [];
      list.push({ input: id, field: d.field });
      drives.set(d.target, list);
      const sources = driveSources.get(d.target) ?? [];
      sources.push(id);
      driveSources.set(d.target, sources);
    }
  }
  let demanded: Set<string> | undefined;
  const missingTargets: string[] = [];
  if (opts?.targetNodeIds !== undefined) {
    demanded = new Set<string>();
    const pending = [...opts.targetNodeIds];
    for (const id of opts.targetNodeIds) if (!nodes[id]) missingTargets.push(id);
    while (pending.length) {
      const id = pending.pop()!;
      if (demanded.has(id)) continue;
      demanded.add(id);
      const node = nodes[id];
      if (!node || node.disabled === true) continue;
      pending.push(...upstreamIds(node), ...(driveSources.get(id) ?? []));
    }
  }
  const active = new Set(
    ids.filter((id) => nodes[id]?.disabled !== true && (!demanded || demanded.has(id))),
  );

  // ── Build the dependency edges (upstream → this) over ACTIVE nodes only ──────────────────────────
  // `deps[id]` = the distinct active upstream node ids this node's inputs bind to.
  const deps = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const id of active) {
    deps.set(id, new Set());
    indegree.set(id, 0);
  }
  for (const id of active) {
    const node = nodes[id]!;
    const upstreams = deps.get(id)!;
    for (const up of upstreamIds(node)) if (active.has(up)) upstreams.add(up);
    // A driven field waits for the input that gives it its value.
    for (const d of drives.get(id) ?? []) if (active.has(d.input)) upstreams.add(d.input);
  }
  // indegree = how many upstreams each node waits on.
  for (const [id, ups] of deps) indegree.set(id, ups.size);

  // Reverse adjacency (upstream → its dependents) for Kahn relaxation.
  const dependents = new Map<string, string[]>();
  for (const id of active) dependents.set(id, []);
  for (const [id, ups] of deps) {
    for (const u of ups) dependents.get(u)!.push(id);
  }

  // ── Kahn's algorithm ─────────────────────────────────────────────────────────────────────────────
  const queue: string[] = [];
  for (const id of active) if (indegree.get(id) === 0) queue.push(id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const d of dependents.get(id) ?? []) {
      const next = (indegree.get(d) ?? 0) - 1;
      indegree.set(d, next);
      if (next === 0) queue.push(d);
    }
  }

  const errors: Record<string, string> = {};
  for (const id of missingTargets) errors[id] = "requested evaluation target is missing";
  // Any active node not in `order` is part of (or downstream of) a cycle.
  const ordered = new Set(order);
  for (const id of active) if (!ordered.has(id)) errors[id] = "cycle";

  // A drive to a node this graph does not have would otherwise do nothing without a word: name it on the
  // input that wrote it (`./drives.ts`: reported, not guessed). Only an input that runs is held to it.
  for (const m of driveMisses)
    if (active.has(m.input))
      errors[m.input] ??= `drives a field of "${m.target}", and this graph has no node "${m.target}"`;

  // Two inputs driving ONE field break the one-wire rule inside an object. Report it on the target, which
  // then produces nothing, rather than let the later input win in silence.
  const driveConflicts = new Map<string, string>();
  {
    const taken = new Map<string, string>();
    for (const [target, list] of drives) {
      for (const d of list) {
        if (!active.has(d.input)) continue;
        const key = target + "\u0000" + d.field;
        const prev = taken.get(key);
        if (prev === undefined) taken.set(key, d.input);
        else driveConflicts.set(target, `inputs "${prev}" and "${d.input}" both drive "${d.field}"; a field holds one drive`);
      }
    }
  }

  // ── Evaluate in order, with CONTENT-ADDRESSED memoization ────────────────────────────────────────
  const cache = opts?.cache;
  const limit = opts?.cacheLimit ?? DEFAULT_CACHE_LIMIT;
  /** Per node: the identity DOWNSTREAM nodes chain through — the content hash where one exists, else a
   *  structural fallback that is unique to this node in this graph. */
  const identity = new Map<string, string>();
  const outputs: Record<string, Record<string, unknown>> = {};
  const contentHashes: Record<string, string> = {};
  /** Cache keys touched this pass, in order, so LRU eviction can keep the live set. */
  const touched: string[] = [];

  const resolve = (binding: PortBinding): unknown => {
    const upOut = outputs[binding.node];
    return upOut ? upOut[binding.port] : undefined;
  };

  const codeRequests: CodeRequest[] = [];
  const resolvePorts = (node: (typeof nodes)[string]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const nested: [string, unknown][] = [];
    for (const port of Object.keys(node.inputs)) {
      const value = node.inputs[port];
      const resolved = isWire(value) ? resolve(value.wire) : value === null ? undefined : value;
      // A nested port (`spec.transpose`) is applied into its base object after the base's own value,
      // so a wire drives one field of an object port without replacing the rest of the object.
      if (isNestedPort(port)) {
        if (resolved !== undefined) nested.push([port, resolved]);
      } else out[port] = resolved;
    }
    for (const [port, value] of nested) setPortPath(out, port, value);
    return out;
  };

  for (const id of order) {
    const node = nodes[id]!;
    const def = registry.get(node.type);

    // A port path that could reach a prototype is refused as this node's error, not thrown out of the
    // whole evaluation (resolving a port is where the path is applied).
    try {
      for (const port of Object.keys(node.inputs)) if (isNestedPort(port)) assertPortPath(port);
    } catch (err) {
      errors[id] = err instanceof Error ? err.message : String(err);
      identity.set(id, "!" + id);
      continue;
    }

    // A CODE NODE: its file's run (by source + resolved inputs) must already be known. The file's content
    // hash joins the node's key, so editing the file re-evaluates it; an unknown run is reported, not guessed.
    let codeRun: { source: string; inputs: Record<string, unknown>; hash: string; entry: NonNullable<ReturnType<CodeResolver["get"]>> } | null = null;
    if (node.type === CODE_OP) {
      const ports = resolvePorts(node);
      const source = typeof ports[CODE_SOURCE_PORT] === "string" ? (ports[CODE_SOURCE_PORT] as string) : "";
      // A parameter the file stopped declaring is not an input: its left-over value on the node is not
      // passed, so the file's own default applies and the run key matches a fresh node's.
      const inputs = codeInputsOf(ports, opts?.code?.droppedParamsOf?.(source));
      const entry = source ? opts?.code?.get(source, inputs) : undefined;
      if (!source) {
        errors[id] = "this code node names no source file";
        identity.set(id, "!code:" + id);
        continue;
      }
      if (!entry) {
        errors[id] = `${source} has not been run with these inputs`;
        codeRequests.push({ node: id, source, inputs });
        identity.set(id, "!code:" + id);
        continue;
      }
      if (entry.error || !entry.graph) {
        errors[id] = entry.error ?? `${source} declared no graph`;
        identity.set(id, "!code:" + entry.hash + ":" + id);
        continue;
      }
      codeRun = { source, inputs, hash: entry.hash, entry };
    }

    // The node's INPUT key: its own identity, the LITERALS of its unwired ports, and the CONTENT
    // identities of the upstream outputs its wired ports read (a wired port's kept literal is ignored).
    // `identity` holds a content hash wherever one could be computed, so this key is content-addressed
    // exactly as far as the data allows and degrades per node, never globally.
    const literalPorts: Record<string, unknown> = {};
    const wireSig: string[] = [];
    for (const port of Object.keys(node.inputs).sort()) {
      const v = node.inputs[port];
      if (isWire(v)) wireSig.push(port + "=" + (identity.get(v.wire.node) ?? "∅") + ":" + v.wire.port);
      else literalPorts[port] = v;
    }
    // A driven field is part of this node's inputs: the driving input's content decides it.
    for (const d of drives.get(id) ?? []) if (id !== d.input) wireSig.push(`${DRIVES_PORT}:${d.field}=${identity.get(d.input) ?? "∅"}`);
    const hash = hashString(
      node.type +
        "\u0000" +
        (node.disabled ? "!" : "") +
        canonical(literalPorts) +
        "\u0000" +
        wireSig.join("|") +
        (codeRun ? "\u0000#" + codeRun.hash : ""),
    );

    if (!def && !codeRun) {
      errors[id] = 'unknown op type "' + node.type + '"';
      // No output, so nothing downstream can chain through a content hash. Fall back to a structural
      // identity so descendants still key deterministically off "this node produced nothing".
      identity.set(id, "!" + hash);
      continue;
    }

    // ── Memo hit ──────────────────────────────────────────────────────────────────────────────────
    // Keyed by the input hash, so this hits across node ids, across graphs and across documents.
    const cached = cache?.get(hash);
    if (cached) {
      outputs[id] = cached.outputs;
      if (cached.contentHash !== undefined) {
        contentHashes[id] = cached.contentHash;
        identity.set(id, cached.contentHash);
      } else {
        identity.set(id, "u" + hash);
      }
      // Refresh recency: delete + re-set moves it to the end of the Map's insertion order.
      cache!.delete(hash);
      cache!.set(hash, cached);
      touched.push(hash);
      continue;
    }

    // Resolve each port: a wire to its upstream output (undefined when that upstream produced nothing),
    // otherwise its literal. An empty port (`null`) resolves to undefined.
    let resolved = resolvePorts(node);

    // A field an input drives is written into the resolved ports before the op reads them (`./drives.ts`).
    const driven = drives.get(id);
    if (driven?.length) {
      const conflict = driveConflicts.get(id);
      if (conflict) {
        errors[id] = conflict;
        identity.set(id, "!" + hash);
        continue;
      }
      const refusal = driven.map((d) => driveRefusal(d, resolved)).find((r) => r !== undefined);
      if (refusal) {
        errors[id] = `${driven.find((d) => driveRefusal(d, resolved))!.input} ${refusal}`;
        identity.set(id, "!" + hash);
        continue;
      }
      for (const d of driven) resolved = withField(resolved, d.field, outputs[d.input]?.value);
    }

    try {
      let out: Record<string, unknown>;
      if (codeRun) {
        // The file's subgraph, evaluated with the same registry, context, cache and resolver. Its own code
        // nodes' misses surface here as this graph's requests.
        const sub = codeRun.entry.graph!;
        const res = evaluateGraph(sub, registry, ctx, { ...(cache ? { cache, cacheLimit: limit } : {}), ...(opts?.code ? { code: opts.code } : {}) });
        codeRequests.push(...res.codeRequests);
        const failed = Object.entries(res.errors);
        if (failed.length && !res.codeRequests.length)
          throw new Error(`${codeRun.source}: ${failed.slice(0, 3).map(([n, e]) => `${n}: ${e}`).join("; ")}`);
        if (res.codeRequests.length) {
          errors[id] = `${codeRun.source} runs code that has not been run yet`;
          identity.set(id, "!" + hash);
          continue;
        }
        out = codeOutputs(sub, res.outputs);
      } else out = def!.evaluate(node, resolved, ctx);
      outputs[id] = out;

      // ── Content identity of what this node PRODUCED ─────────────────────────────────────────────
      // A domain that knows its own values best supplies `hashOutputs`; otherwise the structural
      // hasher tries, and may honestly refuse.
      let content: string | undefined;
      const own = def?.hashOutputs?.(out, node);
      if (typeof own === "string" && own.length > 0) {
        content = hashString("x" + own);
      } else if (own !== null) {
        const h = hashOutputMap(out);
        if (h !== UNHASHABLE) content = h;
      }

      if (content !== undefined) {
        contentHashes[id] = content;
        identity.set(id, content);
      } else {
        // Unhashable: descendants chain through this node's INPUT hash instead. Correct (it still
        // changes whenever anything upstream changes) but unshared, and it never claims two different
        // opaque values are the same.
        identity.set(id, "u" + hash);
      }

      cache?.set(hash, { hash, outputs: out, contentHash: content });
      touched.push(hash);
    } catch (err) {
      errors[id] = err instanceof Error ? err.message : String(err);
      identity.set(id, "!" + hash);
    }
  }

  // ── Bound the cache ──────────────────────────────────────────────────────────────────────────────
  // A content-addressed cache is no longer scoped to "the nodes in this graph" — that is precisely what
  // makes it shareable, and it means the bound is a policy rather than a consequence. Keep every entry
  // this pass touched (they are the live set), then drop least-recently-used entries beyond the limit.
  if (cache && Number.isFinite(limit) && cache.size > limit) {
    const keep = new Set(touched);
    for (const key of [...cache.keys()]) {
      if (cache.size <= limit) break;
      if (!keep.has(key)) cache.delete(key);
    }
  }

  return { outputs, errors, order, contentHashes, codeRequests };
}

/**
 * Evaluate a graph whose code nodes may need their files run: evaluate, run every file evaluation asked
 * for (`run`, the host's sandbox), and evaluate again, until nothing is missing or `maxPasses` is spent.
 * A run that fails is remembered as a failure (the node errors with the run's message) and not retried in
 * this call. Pass a `resolver` to keep runs across calls (an editor re-evaluating after an edit).
 */
export async function evaluateGraphWithCode<TCtx>(
  graph: OpGraph,
  registry: OpRegistry<TCtx>,
  ctx: TCtx,
  run: CodeRun,
  opts: Omit<EvaluateOptions, "code"> & { resolver?: CodeResolver; maxPasses?: number } = {},
): Promise<EvaluateResult & { resolver: CodeResolver }> {
  const { resolver = createCodeResolver(), maxPasses = 8, ...rest } = opts;
  let result = evaluateGraph(graph, registry, ctx, { ...rest, code: resolver });
  for (let pass = 1; pass < maxPasses && result.codeRequests.length; pass++) {
    const seen = new Set<string>();
    await Promise.all(
      result.codeRequests.map(async (req) => {
        const key = req.source + "\u0000" + canonical(req.inputs);
        if (seen.has(key) || resolver.get(req.source, req.inputs)) return;
        seen.add(key);
        let entry;
        try {
          entry = await run(req.source, req.inputs);
        } catch (e) {
          entry = { hash: "", error: e instanceof Error ? e.message : String(e) };
        }
        resolver.set(req.source, req.inputs, entry);
      }),
    );
    result = evaluateGraph(graph, registry, ctx, { ...rest, code: resolver });
  }
  return { ...result, resolver };
}
