// THE RESOLVER SEAM — how a routed representation becomes bytes.
//
// A `Representation` in the stage graph is either already in the document (`feature`) or DEFERRED: an
// `asset` key like `"totalsegmentator:liver"`, `"adan:aorta"`, `"bigbrain:whole-brain-20um"`. Deferral is
// the whole reason the ladder is affordable — a member may declare a 20 µm whole-brain volume without
// anything ever fetching a terabyte. But deferral is only honest if there is a defined moment where the
// key DOES become data, and a defined failure when it cannot.
//
// This module is that moment. It is:
//
//   • a REGISTRY keyed by source prefix (`totalsegmentator:` → an R2 mesh fetch, `adan:` → a network
//     JSON, `physiome-cellml:` → a model handle, `neuromorpho:` → the SWC importer). Registration is how
//     a new dataset joins the atlas; no other file needs to change.
//   • MATERIALIZE-ON-ROUTE. `routedRepresentations` walks a compiled plan's outputs/stages and
//     `resolvePlan`/`resolveRepresentations` fetch ONLY the representations something actually routed to.
//     A declared-but-unrouted level is never touched. (This bullet named a `resolveBundle` that has never
//     existed; the three functions above are the real surface.)
//   • TRANSFORMS, the mirror of resolvers. A resolver answers "fetch the bytes at this key"; a transform
//     answers "compute this description FROM that one" — tessellate a `brep`, extrude a `planar`, inflate
//     a `medial`. A `materialize` node attaches a `derived` marker (`stage/graph.ts` {@link DerivedFrom})
//     and this module runs it, through the same cache, the same concurrency cap and the same LOUD
//     FAILURE rule. Registration is `registerRepresentationTransform`, and it is deliberately separate
//     from the resolver registry: resolvers key on a SOURCE PREFIX, transforms key on the operation, and
//     folding one into the other would mean encoding the source representation into a string.
//   • a BOUNDED CACHE keyed by asset key, with LRU eviction by declared `cost`, so routing the brain to
//     tissue twice fetches once and routing a hundred structures cannot pin unbounded bytes. "Fetches
//     once" holds ACROSS calls as well as within one: the cache also de-duplicates fetches that are still
//     in flight, so the viewport and the runtime resolving the same plan share one fetch rather than
//     racing to make two.
//   • LOUD FAILURE. An unknown prefix, a rejected fetch or a resolver returning nothing is a
//     `ResolutionFailure` naming the member, the key and the reason — never an empty body that renders
//     as "the liver is missing" and reads as "the liver is small".
//
// Pure orchestration: this file performs no I/O itself and imports no kernel. A resolver is supplied by
// whichever tier can actually fetch (the web editor's Drive/R2 client, the eval service's filesystem),
// which is why the same plan resolves identically in the browser and headlessly.

import type { Representation, ReprKind, ResolvedMember, ScaleLevel, StagePlan } from "./graph.js";

/** The prefix before the first `:` in an asset key — the registry's lookup key. */
export function assetSource(key: string): string {
  const i = key.indexOf(":");
  return i < 0 ? key : key.slice(0, i);
}

/** The part after the first `:` — what the resolver for that source interprets. */
export function assetPath(key: string): string {
  const i = key.indexOf(":");
  return i < 0 ? "" : key.slice(i + 1);
}

/**
 * What a resolver hands back. Deliberately NOT a feature: a resolved representation may be geometry, a
 * centerline network, a voxel volume, or an executable model handle, and forcing all of those through
 * the feature type would be the same collapse the representation ladder exists to avoid.
 */
export interface ResolvedRepresentation {
  /** The key that produced this. */
  key: string;
  /** The representation that was routed to. */
  representation: Representation;
  /**
   * The payload, interpreted by `representation.kind`:
   *   mesh/brep → `{ positions, indices, normals? }`   medial → a `VesselNetwork`-shaped graph
   *   volume    → `{ dims, spacing, origin, data }`    atoms  → `{ elements, positions, bonds }`
   *   state     → an opaque model handle the physiology layer understands
   * Left as `unknown` on purpose: the substrate must not grow a union of every domain payload.
   */
  payload: unknown;
  /** Bytes actually held, for cache accounting. Falls back to the declared `cost` when unknown. */
  bytes?: number;
  /** Provenance to carry into exports. */
  source?: string;
}

/** Why a representation could not be resolved. Always names the member so the message is actionable. */
export interface ResolutionFailure {
  memberId: string;
  key: string;
  reason: "no-resolver" | "no-transform" | "not-found" | "rejected" | "empty";
  detail: string;
}

/** A resolver for one source prefix. Async because every real one fetches. */
export type RepresentationResolver = (
  key: string,
  representation: Representation,
  signal?: AbortSignal,
) => Promise<ResolvedRepresentation | null>;

const RESOLVERS = new Map<string, RepresentationResolver>();

/**
 * Register the resolver for a source prefix (`"totalsegmentator"`, `"adan"`, …). Last registration wins,
 * so a tier can override a default with one that reads from its own store.
 */
export function registerRepresentationResolver(source: string, r: RepresentationResolver): void {
  RESOLVERS.set(source, r);
}

export function getRepresentationResolver(source: string): RepresentationResolver | undefined {
  return RESOLVERS.get(source);
}

/** Every registered source prefix — what the atlas can currently materialize. */
export function listRepresentationResolvers(): string[] {
  return [...RESOLVERS.keys()].sort();
}

// ── Transforms: computing one description FROM another ───────────────────────────────────────────────

/**
 * Compute a representation from another one. The mirror of {@link RepresentationResolver}, and the
 * runtime half of a `materialize` node.
 *
 * `source` is the description the member was routed to (a `brep`, a `planar` layer stack, a `medial`
 * centerline); `target` is what to produce. A transform is responsible for OBTAINING its source —
 * usually it already has it (the source names a `feature` in the document the caller is holding), and
 * when the source is itself a deferred `asset` the transform resolves it through this same module. That
 * is deliberate: only the tier that can compute the transform can also decide how to get its input, and
 * pushing that decision up here would mean guessing.
 *
 * The one rule it shares with every resolver: **returning nothing, or an empty payload, is a FAILURE**.
 * A tessellator that hands back a mesh with no triangles produces a body that renders as absent, which
 * is indistinguishable from a body that was never there.
 */
export type RepresentationTransform = (
  source: Representation,
  target: {
    kind: ReprKind;
    level: ScaleLevel;
    /** `DerivedFrom.params` verbatim — a deflection, a layer stack, a sampling rate. */
    params?: Record<string, unknown>;
    /** The target's declared cost ceiling, when the `materialize` node set a budget. */
    budget?: number;
  },
  signal?: AbortSignal,
) => Promise<ResolvedRepresentation | null>;

const TRANSFORMS = new Map<string, RepresentationTransform>();

/**
 * Register the transform for a derivation name (`"tessellate"`, `"extrude"`, `"inflate"`). Last
 * registration wins, so a tier can override a default with one that computes the way it prefers — a
 * browser registering a WASM tessellator, a service registering one that shells out to a kernel.
 */
export function registerRepresentationTransform(via: string, t: RepresentationTransform): void {
  TRANSFORMS.set(via, t);
}

export function getRepresentationTransform(via: string): RepresentationTransform | undefined {
  return TRANSFORMS.get(via);
}

/** Every registered derivation — what this tier can currently COMPUTE, as opposed to fetch. */
export function listRepresentationTransforms(): string[] {
  return [...TRANSFORMS.keys()].sort();
}

/**
 * A stable cache/dedup key for a DERIVED representation.
 *
 * It must name everything that changes the answer and nothing that does not: the operation, what it is
 * producing, and the identity of what it is producing it from. Two members tessellating the same feature
 * at the same deflection are one unit of work — which is the whole reason the key exists — while the same
 * feature at a finer deflection is a different one.
 *
 * Deliberately NOT the member id: a key that included it would make the cache per-member and the
 * de-duplication that motivates this module impossible.
 */
export function derivationKey(rep: Representation): string {
  const d = rep.derived;
  if (!d) return "";
  const src =
    d.from.asset ?? (d.from.feature ? `feature:${d.from.feature}` : `inline:${d.from.kind}`);
  // Sorted entries, so two params objects that differ only in key order are ONE key rather than two.
  const params = d.params
    ? JSON.stringify(Object.entries(d.params).sort(([a], [b]) => a.localeCompare(b)))
    : "";
  return `derive:${d.via}/${rep.kind}@${rep.level}/${d.from.kind}@${d.from.level}/${src}${params ? `#${params}` : ""}`;
}

/** Drop a registration. Tests use this to keep the module-level registry isolated. */
export function clearRepresentationResolvers(): void {
  RESOLVERS.clear();
  TRANSFORMS.clear();
}

// ── The cache ────────────────────────────────────────────────────────────────────────────────────────

interface CacheEntry {
  value: ResolvedRepresentation;
  bytes: number;
  /** Monotonic use counter — the LRU ordering. */
  used: number;
}

/**
 * A bounded, LRU cache over resolved representations. The budget is in the same unit `Representation.cost`
 * uses, so a member that declares a 5-billion-cell volume is accounted for at that size even before its
 * resolver reports real bytes — otherwise the first fetch of something enormous would blow the budget
 * before the cache could know to refuse it.
 */
export class RepresentationCache {
  private entries = new Map<string, CacheEntry>();
  private clock = 0;
  private held = 0;
  /**
   * Fetches currently running, keyed the same way as `entries`. This is what makes the cache's "fetches
   * once" claim true ACROSS calls: `resolveRepresentations` de-duplicates within one call, but the
   * viewport and the runtime resolving the same plan are two calls, and without this both would miss,
   * both would fetch, and both would `put`.
   */
  private inflight = new Map<string, Promise<ResolvedRepresentation | null>>();

  constructor(private readonly budget = 2e8) {}

  get size(): number {
    return this.held;
  }

  get count(): number {
    return this.entries.size;
  }

  /** How many fetches are in flight right now — observability for the dock and for tests. */
  get pending(): number {
    return this.inflight.size;
  }

  get(key: string): ResolvedRepresentation | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    e.used = ++this.clock;
    return e.value;
  }

  /**
   * Insert, evicting least-recently-used entries until the budget fits. An item LARGER than the whole
   * budget is returned to the caller but never retained — caching it would evict everything else to hold
   * one thing, and the next request would do it again.
   *
   * A `put` on a key already held is a REPLACEMENT, not an addition: the prior entry's bytes are released
   * before the new ones are counted. Getting that wrong is not a rounding error — `held` drifts upward on
   * every repeat, `size` becomes a number no consumer can trust, and once the phantom bytes exceed the
   * budget the eviction loop can never satisfy it, so the cache degrades permanently to a single entry.
   */
  put(key: string, value: ResolvedRepresentation): void {
    const bytes = value.bytes ?? value.representation.cost ?? 1;
    const prior = this.entries.get(key);
    if (prior) {
      // Release before counting. Also drops the stale value: a key resolves to one thing, and leaving the
      // old payload behind while charging for the new one would make `held` and `entries` disagree.
      this.entries.delete(key);
      this.held -= prior.bytes;
    }
    if (bytes > this.budget) return;
    this.entries.set(key, { value, bytes, used: ++this.clock });
    this.held += bytes;
    while (this.held > this.budget) {
      let oldest: string | null = null;
      let oldestUse = Infinity;
      for (const [k, e] of this.entries) {
        if (e.used < oldestUse && k !== key) {
          oldest = k;
          oldestUse = e.used;
        }
      }
      if (!oldest) {
        // Unreachable with correct accounting: the only entry left is `key`, and an item bigger than the
        // budget was refused above. Reaching here means `held` no longer describes what is retained, so
        // say so rather than silently leaving the cache over budget forever.
        throw new Error(
          `RepresentationCache accounting is broken: held=${this.held} exceeds budget=${this.budget} ` +
            `with only "${key}" (${bytes}) retained`,
        );
      }
      this.held -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
  }

  /**
   * Run `fetch` for `key`, or join the one already running. The failure policy is RETRY, NOT REMEMBER: a
   * rejected fetch is forgotten when it settles, so the next resolution tries again. Caching the failure
   * would turn one transient rejection into a structure that is permanently missing from the atlas with
   * no way back short of clearing the cache — and a failure holds no bytes, so there is nothing for the
   * budget to protect. Callers that joined the SAME in-flight fetch do all observe its rejection: they
   * asked at the same moment and one fetch answered them all.
   */
  resolveOnce(
    key: string,
    fetch: () => Promise<ResolvedRepresentation | null>,
  ): Promise<ResolvedRepresentation | null> {
    const running = this.inflight.get(key);
    if (running) return running;
    const started = fetch();
    this.inflight.set(key, started);
    const forget = (): void => {
      if (this.inflight.get(key) === started) this.inflight.delete(key);
    };
    // Both arms, so a rejection is forgotten too and never surfaces as an unhandled rejection here — the
    // awaiting caller in `resolveRepresentations` is the one that reports it.
    started.then(forget, forget);
    return started;
  }

  /**
   * Drop everything RETAINED. Fetches already in flight are deliberately left alone: they hold no budget,
   * their waiters are already attached, and forgetting them would let the very next request start a
   * duplicate of a fetch that is about to answer.
   */
  clear(): void {
    this.entries.clear();
    this.held = 0;
  }

  /**
   * The accounting invariant: `held` is exactly the sum of the retained entries' bytes. Throws, naming
   * both numbers, when it is not. Not called on the hot path (it is O(entries)) — it is the assertion a
   * test makes after a sequence of puts, which is the only way a drift like double-counting a repeat
   * shows up before it silently wedges a running session.
   */
  checkInvariant(): void {
    let sum = 0;
    for (const e of this.entries.values()) sum += e.bytes;
    if (sum !== this.held) {
      throw new Error(
        `RepresentationCache invariant violated: held=${this.held} but the ${this.entries.size} retained ` +
          `entries sum to ${sum}`,
      );
    }
    if (this.held > this.budget) {
      throw new Error(
        `RepresentationCache is over budget: held=${this.held} > budget=${this.budget}`,
      );
    }
  }
}

// ── Resolution ───────────────────────────────────────────────────────────────────────────────────────

export interface ResolveOptions {
  cache?: RepresentationCache;
  signal?: AbortSignal;
  /** Cap on concurrent resolver calls. Atlas routing asks for a hundred structures at once. */
  concurrency?: number;
}

export interface ResolveResult {
  /** Successfully materialized, keyed by member id. */
  resolved: Map<string, ResolvedRepresentation>;
  /** Everything that could not be materialized, each naming its member and reason. */
  failures: ResolutionFailure[];
}

/** One unit of work: a member and the representation something routed it to. */
export interface ResolutionRequest {
  memberId: string;
  representation: Representation;
}

/**
 * Resolve a set of routed representations. Requests whose representation is already IN the document
 * (`feature` set, no `asset`, no `derived`) resolve to nothing and are not failures — they are already
 * materialized; the caller reads them off the feature doc.
 *
 * TWO KINDS OF WORK, ONE PIPELINE. An `asset` representation is FETCHED by a resolver keyed on its
 * source prefix; a `derived` one is COMPUTED by a transform keyed on its operation. They share the
 * cache, the concurrency cap, the de-duplication and the failure vocabulary, because the thing that
 * makes those worth having — a hundred members asking for one expensive artifact — is identical in both
 * cases. What differs is only which registry answers, and that is decided per key below.
 *
 * `derived` WINS over `asset` when a representation somehow carries both. A derivation names its source
 * explicitly (`derived.from`), so the two are not competing descriptions of where the bytes are: the
 * asset is where the SOURCE lives, and fetching it instead of transforming it would hand the caller the
 * wrong kind entirely.
 */
export async function resolveRepresentations(
  requests: readonly ResolutionRequest[],
  opts: ResolveOptions = {},
): Promise<ResolveResult> {
  const cache = opts.cache;
  const resolved = new Map<string, ResolvedRepresentation>();
  const failures: ResolutionFailure[] = [];

  // De-duplicate by key: 24 ribs pointing at one atlas archive must fetch once, and 24 bodies
  // tessellating one feature at one deflection must compute once.
  const byKey = new Map<string, ResolutionRequest[]>();
  for (const req of requests) {
    const rep = req.representation;
    const key = rep.derived ? derivationKey(rep) : rep.asset;
    if (!key) continue; // already in the document — nothing to fetch and nothing to compute.
    const list = byKey.get(key);
    if (list) list.push(req);
    else byKey.set(key, [req]);
  }

  const keys = [...byKey.keys()];
  const limit = Math.max(1, opts.concurrency ?? 8);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++;
      if (i >= keys.length) return;
      const key = keys[i]!;
      const group = byKey.get(key)!;
      const rep = group[0]!.representation;

      const cached = cache?.get(key);
      if (cached) {
        for (const r of group) resolved.set(r.memberId, cached);
        continue;
      }

      // Pick the registry this key is answered by, and build the thunk that runs it. Both arms produce
      // the same shape so the cache/failure handling below is written once — a second copy of it is how
      // the two halves would drift.
      const derived = rep.derived;
      let run: (() => Promise<ResolvedRepresentation | null>) | null = null;
      /** What to call the answering side in every failure message for this key. */
      let who: string;

      if (derived) {
        who = `transform "${derived.via}"`;
        const transform = TRANSFORMS.get(derived.via);
        if (!transform) {
          for (const r of group) {
            failures.push({
              memberId: r.memberId,
              key,
              reason: "no-transform",
              detail:
                `no transform registered for "${derived.via}" — this tier cannot derive ` +
                `${derived.from.kind} → ${rep.kind}. Register one with ` +
                `registerRepresentationTransform("${derived.via}", …), or route to a description that ` +
                `already exists. Registered here: ${listRepresentationTransforms().join(", ") || "(none)"}.`,
            });
          }
          continue;
        }
        const target = {
          kind: rep.kind,
          level: rep.level,
          ...(derived.params ? { params: derived.params } : {}),
          ...(rep.cost !== undefined ? { budget: rep.cost } : {}),
        };
        run = () => transform(derived.from, target, opts.signal);
      } else {
        const source = assetSource(key);
        who = `resolver for "${source}"`;
        const resolver = RESOLVERS.get(source);
        if (!resolver) {
          for (const r of group) {
            failures.push({
              memberId: r.memberId,
              key,
              reason: "no-resolver",
              detail: `no resolver registered for source "${source}" — register one with registerRepresentationResolver()`,
            });
          }
          continue;
        }
        run = () => resolver(key, rep, opts.signal);
      }

      let value: ResolvedRepresentation | null = null;
      try {
        // With a cache, join whatever work is already running for this key — the de-duplication above is
        // per-call, and two overlapping resolutions of one plan are two calls.
        value = cache ? await cache.resolveOnce(key, run) : await run();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        for (const r of group)
          failures.push({ memberId: r.memberId, key, reason: "rejected", detail });
        continue;
      }
      if (!value) {
        for (const r of group) {
          failures.push({
            memberId: r.memberId,
            key,
            reason: "not-found",
            detail: `${who} returned nothing for "${derived ? key : assetPath(key)}"`,
          });
        }
        continue;
      }
      if (isEmptyPayload(value.payload)) {
        for (const r of group) {
          failures.push({
            memberId: r.memberId,
            key,
            reason: "empty",
            detail: `${who} returned an empty payload for "${derived ? key : assetPath(key)}"`,
          });
        }
        continue;
      }
      cache?.put(key, value);
      for (const r of group) resolved.set(r.memberId, value);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, keys.length) }, worker));
  return { resolved, failures };
}

/**
 * An empty payload is a failure, not a result. A resolver that hands back a mesh with no triangles
 * produces a member that renders as absent — indistinguishable from a structure that is genuinely not
 * there, which is exactly the confusion this atlas exists to remove.
 */
function isEmptyPayload(payload: unknown): boolean {
  if (payload == null) return true;
  const lengthOf = (v: unknown): number | null => {
    if (Array.isArray(v)) return v.length;
    // Typed arrays carry `length`; a bare DataView does not, and has nothing to be empty about.
    if (ArrayBuffer.isView(v)) {
      const len = (v as unknown as { length?: unknown }).length;
      return typeof len === "number" ? len : null;
    }
    return null;
  };
  const own = lengthOf(payload);
  if (own !== null) return own === 0;
  if (typeof payload === "object") {
    const p = payload as Record<string, unknown>;
    for (const field of ["positions", "data", "elements", "nodes", "segments"]) {
      const len = lengthOf(p[field]);
      if (len !== null) return len === 0;
    }
    return Object.keys(p).length === 0;
  }
  return false;
}

// ── Materialize-on-route: what a compiled plan actually asks for ─────────────────────────────────────

/**
 * The representations a plan ROUTED to — every member on an output tap, plus every member a solver stage
 * governs. Deliberately NOT "every representation every member declares": a member may carry six rungs
 * and this returns the one rung the graph selected, which is the entire point of deferral.
 *
 * Deduplicated by member: a structure that both reaches the viewport and is governed by a stage is one
 * request, because a `resolution` node gave it ONE active representation on that path.
 */
export function routedRepresentations(plan: StagePlan): ResolutionRequest[] {
  const byMember = new Map<string, Representation>();
  // A tap's MATERIALIZED list first, and that precedence is the point of the port. Both lists describe
  // the same members; the materialized one is the description the surface actually consumes, so when a
  // tap has both, the derived representation is what must be produced. Reading `members` first would
  // route to the exact b-rep and hand the viewport something it cannot draw — the graph would say
  // "tessellate this" and the resolver would fetch the thing it was told to tessellate.
  for (const tap of plan.outputs) {
    for (const m of tap.materialized ?? []) byMember.set(m.id, m.representation);
  }
  for (const tap of plan.outputs) {
    for (const m of tap.members) if (!byMember.has(m.id)) byMember.set(m.id, m.representation);
  }
  for (const s of plan.stages) {
    for (const m of s.members) if (!byMember.has(m.id)) byMember.set(m.id, m.representation);
    for (const c of s.colliders) if (!byMember.has(c.id)) byMember.set(c.id, c.representation);
  }
  return [...byMember].map(([memberId, representation]) => ({ memberId, representation }));
}

/** Resolve exactly what a compiled plan routed to. The one call a runtime or viewport makes. */
export async function resolvePlan(
  plan: StagePlan,
  opts: ResolveOptions = {},
): Promise<ResolveResult> {
  return resolveRepresentations(routedRepresentations(plan), opts);
}

/**
 * Attach resolved payloads onto a plan's members for a consumer that wants one object. Members whose
 * representation lives in the document are passed through untouched; members that FAILED are dropped
 * from the returned list and reported, so no caller can accidentally treat a failure as geometry.
 */
export function applyResolution(
  members: readonly ResolvedMember[],
  result: ResolveResult,
): { members: (ResolvedMember & { payload?: unknown })[]; missing: string[] } {
  const failed = new Set(result.failures.map((f) => f.memberId));
  const out: (ResolvedMember & { payload?: unknown })[] = [];
  const missing: string[] = [];
  for (const m of members) {
    if (failed.has(m.id)) {
      missing.push(m.id);
      continue;
    }
    const r = result.resolved.get(m.id);
    out.push(r ? { ...m, payload: r.payload } : m);
  }
  return { members: out, missing };
}

/** A one-line, human-readable summary of what failed — for a dock error badge or a CI log. */
export function describeFailures(failures: readonly ResolutionFailure[]): string {
  if (failures.length === 0) return "";
  const byReason = new Map<string, string[]>();
  for (const f of failures) {
    const list = byReason.get(f.reason) ?? [];
    list.push(f.memberId);
    byReason.set(f.reason, list);
  }
  return [...byReason]
    .map(([reason, ids]) => {
      const head = ids.slice(0, 5).join(", ");
      const more = ids.length > 5 ? ` (+${ids.length - 5} more)` : "";
      return `${reason}: ${head}${more}`;
    })
    .join(" · ");
}
