// The resolver seam: a deferred rung becomes bytes exactly when something routes to it, once per key,
// within a budget — and never silently becomes nothing.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { stage, stageGraph, stagePlan, type BundleMember } from "./graph.js";
import {
  RepresentationCache,
  applyResolution,
  assetPath,
  assetSource,
  clearRepresentationResolvers,
  describeFailures,
  listRepresentationResolvers,
  registerRepresentationResolver,
  registerRepresentationTransform,
  listRepresentationTransforms,
  derivationKey,
  resolvePlan,
  resolveRepresentations,
  routedRepresentations,
} from "./representation-resolver.js";

/** A member with a cheap organ rung and an enormous, deliberately-never-fetched tissue rung. */
function brain(): BundleMember {
  return {
    id: "structure:brain",
    name: "Brain",
    layer: "system:nervous",
    representations: [
      { level: "organ", kind: "mesh", asset: "atlas:brain", cost: 20_000 },
      { level: "tissue", kind: "volume", asset: "bigbrain:whole-brain-20um", cost: 5e9 },
    ],
  };
}

function mesh(n = 3): unknown {
  return { positions: new Float32Array(n * 3), indices: new Uint32Array(n) };
}

beforeEach(() => clearRepresentationResolvers());

test("asset keys split into a source and a path", () => {
  assert.equal(assetSource("totalsegmentator:liver"), "totalsegmentator");
  assert.equal(assetPath("totalsegmentator:liver"), "liver");
  assert.equal(assetSource("bare"), "bare");
  assert.equal(assetPath("bare"), "");
});

test("only the ROUTED rung is requested — a declared level nothing routed to is never touched", async () => {
  const fetched: string[] = [];
  registerRepresentationResolver("atlas", async (key, representation) => {
    fetched.push(key);
    return { key, representation, payload: mesh() };
  });
  registerRepresentationResolver("bigbrain", async (key, representation) => {
    fetched.push(key);
    return { key, representation, payload: mesh() };
  });

  const g = stage.group({ members: [brain()] }, [], "Body", "g");
  const r = stage.resolution({ level: "organ" }, ["g"], "Organ", "r");
  const o = stage.output({ role: "viewport" }, ["r"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, r, o]), {});

  const res = await resolvePlan(plan);
  assert.deepEqual(fetched, ["atlas:brain"], "the 5-billion-cell volume must not be fetched");
  assert.equal(res.failures.length, 0);
  assert.ok(res.resolved.get("structure:brain"));
});

test("routing DOWN the ladder fetches the finer rung, and only then", async () => {
  const fetched: string[] = [];
  for (const src of ["atlas", "bigbrain"]) {
    registerRepresentationResolver(src, async (key, representation) => {
      fetched.push(key);
      return { key, representation, payload: mesh(), bytes: 100 };
    });
  }
  const g = stage.group({ members: [brain()] }, [], "Body", "g");
  const r = stage.resolution({ level: "tissue" }, ["g"], "Tissue", "r");
  const o = stage.output({ role: "viewport" }, ["r"], "Viewport", "o");
  await resolvePlan(stagePlan(stageGraph("s", [g, r, o]), {}));
  assert.deepEqual(fetched, ["bigbrain:whole-brain-20um"]);
});

test("one key shared by many members fetches exactly once", async () => {
  let calls = 0;
  registerRepresentationResolver("atlas", async (key, representation) => {
    calls += 1;
    return { key, representation, payload: mesh() };
  });
  const ribs: BundleMember[] = Array.from({ length: 24 }, (_, i) => ({
    id: `structure:rib_${i}`,
    representations: [{ level: "organ", kind: "mesh", asset: "atlas:ribcage" }],
  }));
  const res = await resolveRepresentations(
    ribs.map((m) => ({ memberId: m.id, representation: m.representations[0]! })),
  );
  assert.equal(calls, 1, "24 ribs pointing at one archive must fetch once");
  assert.equal(res.resolved.size, 24, "…and all 24 must still get the payload");
});

test("an unknown source is a NAMED failure, never an empty body", async () => {
  const res = await resolveRepresentations([
    {
      memberId: "structure:liver",
      representation: { level: "organ", kind: "mesh", asset: "nope:liver" },
    },
  ]);
  assert.equal(res.resolved.size, 0);
  assert.equal(res.failures.length, 1);
  assert.equal(res.failures[0]!.reason, "no-resolver");
  assert.equal(res.failures[0]!.memberId, "structure:liver");
  assert.match(res.failures[0]!.detail, /nope/);
});

test("a resolver that throws, returns nothing, or returns an EMPTY mesh all fail loudly", async () => {
  registerRepresentationResolver("boom", async () => {
    throw new Error("network down");
  });
  registerRepresentationResolver("none", async () => null);
  registerRepresentationResolver("empty", async (key, representation) => ({
    key,
    representation,
    payload: { positions: new Float32Array(0), indices: new Uint32Array(0) },
  }));

  const res = await resolveRepresentations([
    { memberId: "a", representation: { level: "organ", kind: "mesh", asset: "boom:x" } },
    { memberId: "b", representation: { level: "organ", kind: "mesh", asset: "none:x" } },
    { memberId: "c", representation: { level: "organ", kind: "mesh", asset: "empty:x" } },
  ]);
  const byMember = new Map(res.failures.map((f) => [f.memberId, f.reason]));
  assert.equal(byMember.get("a"), "rejected");
  assert.equal(byMember.get("b"), "not-found");
  assert.equal(
    byMember.get("c"),
    "empty",
    "an empty mesh reads as 'absent', so it must be a failure",
  );
  assert.match(describeFailures(res.failures), /rejected|not-found|empty/);
});

test("the cache serves repeats and evicts least-recently-used within its budget", async () => {
  let calls = 0;
  registerRepresentationResolver("atlas", async (key, representation) => {
    calls += 1;
    return { key, representation, payload: mesh(), bytes: 40 };
  });
  const cache = new RepresentationCache(100);
  const req = (id: string) => ({
    memberId: id,
    representation: { level: "organ" as const, kind: "mesh" as const, asset: `atlas:${id}` },
  });

  await resolveRepresentations([req("a"), req("b")], { cache, concurrency: 1 });
  assert.equal(calls, 2);
  await resolveRepresentations([req("a")], { cache });
  assert.equal(calls, 2, "a cached key is not re-fetched");

  // c pushes the budget over → the least-recently-used (b) is evicted, a survives (just used).
  await resolveRepresentations([req("c")], { cache, concurrency: 1 });
  assert.equal(cache.count, 2);
  await resolveRepresentations([req("a")], { cache });
  assert.equal(calls, 3, "a was retained");
  await resolveRepresentations([req("b")], { cache, concurrency: 1 });
  assert.equal(calls, 4, "b was evicted and had to be re-fetched");
});

test("a repeated put REPLACES: `held` is always the bytes actually retained", () => {
  // Regression: `entries.set` overwrote the entry but `held += bytes` still charged for it, so one
  // 300-byte entry re-put four times read as 1200 bytes held. Past the budget the eviction loop could
  // never satisfy itself and the cache degraded permanently to a single entry.
  const cache = new RepresentationCache(1000);
  const rep = { level: "organ" as const, kind: "mesh" as const, asset: "atlas:a" };
  const entry = (key: string) => ({ key, representation: rep, payload: mesh(), bytes: 300 });

  for (let i = 1; i <= 4; i += 1) {
    cache.put("a", entry("a"));
    assert.equal(cache.size, 300, `after put #${i} of the same 300-byte entry`);
    assert.equal(cache.count, 1);
    cache.checkInvariant();
  }
  cache.put("b", entry("b"));
  assert.equal(cache.size, 600, "a second distinct entry adds its bytes and nothing else");
  assert.equal(cache.count, 2, "the repeats must not have evicted anything");
  cache.checkInvariant();
});

test("the cache still holds several entries after many repeats — it cannot wedge to one", () => {
  const cache = new RepresentationCache(1000);
  const rep = { level: "organ" as const, kind: "mesh" as const, asset: "atlas:x" };
  const entry = (key: string) => ({ key, representation: rep, payload: mesh(), bytes: 300 });

  for (let i = 0; i < 20; i += 1) cache.put("a", entry("a"));
  cache.put("b", entry("b"));
  cache.put("c", entry("c"));
  assert.equal(cache.count, 3, "three 300-byte entries fit in a 1000-byte budget");
  assert.equal(cache.size, 900);
  cache.checkInvariant();

  // A fourth genuinely does not fit: exactly ONE least-recently-used entry goes.
  cache.put("d", entry("d"));
  assert.equal(cache.count, 3, "eviction trims to the budget, it does not empty the cache");
  assert.equal(cache.size, 900);
  assert.equal(cache.get("a"), undefined, "'a' was the least recently used");
  assert.ok(cache.get("b") && cache.get("c") && cache.get("d"));
  cache.checkInvariant();
});

test("two overlapping resolutions of one key share ONE fetch", async () => {
  // The viewport and the runtime resolving the same plan are two calls. Per-call de-duplication does not
  // reach across them, so without an in-flight map both miss the cache, both fetch and both put.
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  registerRepresentationResolver("atlas", async (key, representation) => {
    calls += 1;
    await gate;
    return { key, representation, payload: mesh(), bytes: 40 };
  });

  const cache = new RepresentationCache(1000);
  const req = (memberId: string) => ({
    memberId,
    representation: { level: "organ" as const, kind: "mesh" as const, asset: "atlas:brain" },
  });
  const viewport = resolveRepresentations([req("structure:brain")], { cache });
  const runtime = resolveRepresentations([req("structure:brain-again")], { cache });
  assert.equal(cache.pending, 1, "the second resolution joined the fetch already in flight");

  release();
  const [a, b] = await Promise.all([viewport, runtime]);
  assert.equal(calls, 1, "routing the brain twice at once must fetch once");
  assert.equal(
    a.resolved.get("structure:brain")!.payload,
    b.resolved.get("structure:brain-again")!.payload,
  );
  assert.equal(cache.count, 1);
  assert.equal(cache.size, 40, "…and it must be charged for once");
  assert.equal(cache.pending, 0);
  cache.checkInvariant();
});

test("a failed fetch is RETRIED, never remembered as a failure", async () => {
  // Both callers that joined the one in-flight fetch see its rejection — they asked at the same moment.
  // A later caller re-fetches: caching the failure would make one transient rejection a permanently
  // missing structure, and a failure holds no bytes for the budget to protect.
  let calls = 0;
  registerRepresentationResolver("atlas", async (key, representation) => {
    calls += 1;
    if (calls === 1) throw new Error("network down");
    return { key, representation, payload: mesh(), bytes: 40 };
  });
  const cache = new RepresentationCache(1000);
  const req = (memberId: string) => ({
    memberId,
    representation: { level: "organ" as const, kind: "mesh" as const, asset: "atlas:brain" },
  });

  const [a, b] = await Promise.all([
    resolveRepresentations([req("m1")], { cache }),
    resolveRepresentations([req("m2")], { cache }),
  ]);
  assert.equal(calls, 1, "the joined callers shared the one failing fetch");
  assert.equal(a.failures[0]!.reason, "rejected");
  assert.equal(
    b.failures[0]!.reason,
    "rejected",
    "a joined caller must be told, not silently given nothing",
  );

  const retry = await resolveRepresentations([req("m3")], { cache });
  assert.equal(calls, 2, "the next resolution tries again");
  assert.ok(retry.resolved.get("m3"));
  cache.checkInvariant();
});

test("an item larger than the whole budget is returned but never retained", async () => {
  registerRepresentationResolver("bigbrain", async (key, representation) => ({
    key,
    representation,
    payload: mesh(),
    bytes: 5e9,
  }));
  const cache = new RepresentationCache(1e6);
  const req = {
    memberId: "structure:brain",
    representation: { level: "tissue" as const, kind: "volume" as const, asset: "bigbrain:x" },
  };
  const res = await resolveRepresentations([req], { cache });
  assert.equal(res.resolved.size, 1, "the caller still gets it");
  assert.equal(cache.count, 0, "…but holding it would evict everything else to keep one thing");
});

test("a representation already in the document is not a fetch and not a failure", async () => {
  const res = await resolveRepresentations([
    { memberId: "box1", representation: { level: "organ", kind: "brep", feature: "box1" } },
  ]);
  assert.equal(res.resolved.size, 0);
  assert.equal(res.failures.length, 0);
});

test("applyResolution drops failures instead of letting them pass as geometry", () => {
  const members = [
    {
      id: "a",
      active: { level: "organ" as const, kind: "mesh" as const },
      representations: [],
      governedBy: [],
    },
    {
      id: "b",
      active: { level: "organ" as const, kind: "mesh" as const },
      representations: [],
      governedBy: [],
    },
  ];
  const result = {
    resolved: new Map([["a", { key: "k", representation: members[0]!.active, payload: mesh() }]]),
    failures: [{ memberId: "b", key: "k2", reason: "not-found" as const, detail: "x" }],
  };
  const { members: out, missing } = applyResolution(members, result);
  assert.deepEqual(
    out.map((m) => m.id),
    ["a"],
  );
  assert.ok(out[0]!.payload);
  assert.deepEqual(missing, ["b"]);
});

test("stage colliders are routed too — an obstacle nobody fetched is not an obstacle", () => {
  const g = stage.group({ members: [brain()] }, [], "Body", "g");
  const colliders = stage.group(
    {
      members: [
        {
          id: "structure:skull",
          representations: [{ level: "organ", kind: "mesh", asset: "atlas:skull" }],
        },
      ],
    },
    [],
    "Colliders",
    "c",
  );
  const s = stage.solver({ solver: "soft" }, ["g"], { colliders: ["c"] }, "Deform", "s");
  const o = stage.output({ role: "viewport" }, ["s"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, colliders, s, o]), {});

  const ids = routedRepresentations(plan)
    .map((r) => r.memberId)
    .sort();
  assert.deepEqual(ids, ["structure:brain", "structure:skull"]);
});

test("the registry reports what the atlas can currently materialize", () => {
  registerRepresentationResolver("adan", async () => null);
  registerRepresentationResolver("totalsegmentator", async () => null);
  assert.deepEqual(listRepresentationResolvers(), ["adan", "totalsegmentator"]);
});

// ── Transforms: computing a description instead of fetching one ──────────────────────────────────────
//
// A `materialize` node attaches a `derived` marker; these are the tests that it becomes bytes through the
// same cache, the same de-duplication and the same loud-failure rule an `asset` key does. The point of
// running both through one pipeline is that the expensive property — a hundred members asking for one
// artifact — is identical whether that artifact is fetched or computed.

/** A document with one exact b-rep, the shape a CAD part actually has. */
const CAD: Record<string, BundleMember> = {
  "part-a": {
    id: "part-a",
    name: "Block",
    representations: [{ level: "organ", kind: "brep", feature: "part-a" }],
  },
  "part-b": {
    id: "part-b",
    name: "Bracket",
    representations: [{ level: "organ", kind: "brep", feature: "part-b" }],
  },
};
const cad = (id: string) => CAD[id] ?? null;

/** `… → materialize(mesh) → output.materialized`, the shape the 3D viewport compiles to. */
function tessellatedPlan(features: string[], params: Record<string, unknown> = {}) {
  return stagePlan(
    stageGraph("s", [
      stage.group({ features }, [], "Bodies", "g"),
      stage.materialize({ kind: "mesh", ...params }, ["g"], "Materialize", "m"),
      stage.output({ role: "viewport" }, ["g"], "Viewport", "o", { materialized: ["m"] }),
    ]),
    { features: cad },
  );
}

test("a routed DERIVATION is computed by its transform, and the source is handed over whole", async () => {
  const seen: { kind: string; feature?: string; target: string }[] = [];
  registerRepresentationTransform("tessellate", async (source, target) => {
    seen.push({ kind: source.kind, feature: source.feature, target: target.kind });
    return { key: "t", representation: { ...source, kind: target.kind }, payload: mesh() };
  });

  const out = await resolvePlan(tessellatedPlan(["part-a"]));
  assert.deepEqual(out.failures, []);
  assert.ok(out.resolved.get("part-a"), "the member must come back materialized");
  // The transform is told what it is transforming FROM, not merely that something needs a mesh.
  assert.deepEqual(seen, [{ kind: "brep", feature: "part-a", target: "mesh" }]);
});

test("the MATERIALIZED list wins over the abstract one — otherwise the graph fetches what it asked to transform", () => {
  const reqs = routedRepresentations(tessellatedPlan(["part-a"]));
  assert.equal(
    reqs.length,
    1,
    "one member, one request — the two tap lists are not two units of work",
  );
  assert.equal(reqs[0]!.representation.kind, "mesh");
  assert.equal(reqs[0]!.representation.derived!.via, "tessellate");
});

test("an unregistered transform is a NAMED failure that says what this tier cannot do", async () => {
  // Nothing registered — this tier can fetch, but it cannot tessellate.
  const out = await resolvePlan(tessellatedPlan(["part-a"]));
  assert.equal(out.resolved.size, 0);
  assert.equal(out.failures.length, 1);
  const f = out.failures[0]!;
  assert.equal(f.reason, "no-transform");
  assert.equal(f.memberId, "part-a");
  assert.match(
    f.detail,
    /brep → mesh/,
    "the message must name the derivation that could not be done",
  );
  assert.match(f.detail, /registerRepresentationTransform/, "…and how to fix it");
});

test("a transform returning an EMPTY mesh is a failure, not a body that renders as absent", async () => {
  registerRepresentationTransform("tessellate", async (source, target) => ({
    key: "t",
    representation: { ...source, kind: target.kind },
    payload: { positions: new Float32Array(0), indices: new Uint32Array(0) },
  }));
  const out = await resolvePlan(tessellatedPlan(["part-a"]));
  assert.equal(out.resolved.size, 0);
  assert.equal(out.failures[0]!.reason, "empty");
});

test("two members tessellating ONE feature at ONE deflection are ONE unit of work", async () => {
  let calls = 0;
  registerRepresentationTransform("tessellate", async (source, target) => {
    calls++;
    return { key: "t", representation: { ...source, kind: target.kind }, payload: mesh() };
  });

  // Same feature named twice: the de-duplication that motivates keying at all.
  const plan = stagePlan(
    stageGraph("s", [
      stage.group(
        { members: [CAD["part-a"]!, { ...CAD["part-a"]!, id: "instance-2" }] },
        [],
        "B",
        "g",
      ),
      stage.materialize({ kind: "mesh" }, ["g"], "M", "m"),
      stage.output({}, ["g"], "V", "o", { materialized: ["m"] }),
    ]),
    { features: cad },
  );
  const out = await resolveRepresentations(routedRepresentations(plan), {
    cache: new RepresentationCache(1e7),
  });
  assert.equal(out.failures.length, 0);
  assert.equal(out.resolved.size, 2, "both members get the artifact…");
  assert.equal(calls, 1, "…and it was computed once");
});

test("the derivation key separates what changes the answer from what does not", () => {
  const base = (params?: Record<string, unknown>) => ({
    level: "organ" as const,
    kind: "mesh" as const,
    derived: {
      from: { level: "organ" as const, kind: "brep" as const, feature: "part-a" },
      via: "tessellate",
      ...(params ? { params } : {}),
    },
  });

  // Two parts are two units of work.
  assert.notEqual(
    derivationKey(base()),
    derivationKey({
      ...base(),
      derived: { ...base().derived, from: { level: "organ", kind: "brep", feature: "part-b" } },
    }),
  );
  // A finer deflection is a DIFFERENT unit of work, not a cache hit on the coarse one.
  assert.notEqual(
    derivationKey(base({ deflection: 0.1 })),
    derivationKey(base({ deflection: 0.01 })),
  );
  // Key ORDER in the params object is not a difference — that would double every cache entry by accident.
  assert.equal(
    derivationKey(base({ deflection: 0.1, angular: 0.5 })),
    derivationKey(base({ angular: 0.5, deflection: 0.1 })),
  );
  // A member id is deliberately NOT in the key: including it would make the cache per-member and the
  // de-duplication above impossible.
  assert.match(derivationKey(base()), /^derive:tessellate\/mesh@organ\/brep@organ\/feature:part-a/);
});

test("the registry reports what this tier can COMPUTE, separately from what it can fetch", () => {
  registerRepresentationTransform("tessellate", async () => null);
  registerRepresentationTransform("extrude", async () => null);
  registerRepresentationResolver("atlas", async () => null);
  // Two registries, two questions. A tier that can fetch an atlas mesh but cannot tessellate a b-rep is a
  // real and common state (the browser, after OCCT moves server-side), and one list could not say it.
  assert.deepEqual(listRepresentationTransforms(), ["extrude", "tessellate"]);
  assert.deepEqual(listRepresentationResolvers(), ["atlas"]);
});

test("a derivation whose SOURCE is a deferred asset still routes as a derivation", async () => {
  // The atlas case: the b-rep is not in the document, it is a library key. The transform is handed the
  // asset representation and is responsible for obtaining it — only the tier that can compute can decide
  // how to get its input, which is why this is not resolved for it here.
  let sourceAsset: string | undefined;
  registerRepresentationTransform("tessellate", async (source, target) => {
    sourceAsset = source.asset;
    return { key: "t", representation: { ...source, kind: target.kind }, payload: mesh() };
  });
  const member: BundleMember = {
    id: "structure:femur",
    representations: [{ level: "organ", kind: "brep", asset: "atlas:femur", cost: 9000 }],
  };
  const plan = stagePlan(
    stageGraph("s", [
      stage.group({ members: [member] }, [], "B", "g"),
      stage.materialize({ kind: "mesh" }, ["g"], "M", "m"),
      stage.output({}, ["g"], "V", "o", { materialized: ["m"] }),
    ]),
    { features: cad },
  );
  const out = await resolvePlan(plan);
  assert.deepEqual(out.failures, []);
  assert.equal(sourceAsset, "atlas:femur", "the transform must see where its source lives");
});
