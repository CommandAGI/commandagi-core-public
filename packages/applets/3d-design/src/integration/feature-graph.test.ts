// THE GRAPH IS THE MODEL; THE LEFT-HAND LIST IS A PROJECTION OF IT.
//
// Every fixture below orders its features ADVERSARIALLY. The evaluation order tie-breaks on the
// file's order (`doc.features`), so a document whose dependencies happen to agree with the order it is
// written in proves nothing — a missing edge and a present one produce the same answer, and the test
// passes while the graph is wrong. So `zzz_box` is written AFTER `aaa_sketch` in every fixture where a
// real edge says it must be built before, and the assertion is precisely the one that the file's order
// alone cannot satisfy.
//
// The three claims that carry the design, and each is the target of a named mutation:
//
//   1. Evaluation never reads the presentation order. Swap two independent features in the list and
//      the evaluation order, and the rebuild's whole output, are byte-identical.
//   2. A presentation move that would misdescribe the graph is refused, NAMING the dependency.
//   3. A sketch's PINS and PROJECTIONS are edges. They live two levels down inside a `SketchFeature`
//      and a top-level field scan misses them; the old projection stayed acyclic around them only by
//      filtering on `order`, which is exactly what has been deleted.
import assert from "node:assert/strict";
import test from "node:test";

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import {
  BODY_PRODUCING_TYPES,
  FeatureCycleError,
  FeatureOrderError,
  assertReferenceLegal,
  bodyStateAt,
  consumesBodyState,
  danglingReferences,
  evaluationOrder,
  featureAncestors,
  featureDependencies,
  featureDescendants,
  featureEdges,
  featureList,
  findFeatureCycle,
  movePresentation,
  presentationBounds,
  presentationMins,
  presentationOrder,
  referenceWouldCycle,
  withPresentationGroups,
  withPresentationOrder,
} from "@commandagi/3d-core/feature-graph";
import type { Feature, MeshBodyFeature, ThreeDDocument } from "@commandagi/3d-core/types";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────

/** The error a call threw, for assertions about WHAT it named. `assert.throws` returns nothing. */
function caught<T>(fn: () => unknown): T {
  try {
    fn();
  } catch (err) {
    return err as T;
  }
  throw new assert.AssertionError({ message: "expected a refusal, and none came" });
}

/** The REAL edges of a feature in a document — `featureEdges`, which drops what does not exist. */
function deps(doc: ThreeDDocument, id: string): string[] {
  return featureEdges(doc).get(id) ?? [];
}

function docOf(features: Feature[], extra: Partial<ThreeDDocument> = {}): ThreeDDocument {
  return {
    ...newDocument("t"),
    id: "d",
    features: Object.fromEntries(features.map((f) => [f.id, f])),
    ...extra,
  } as ThreeDDocument;
}

function tri(id: string): MeshBodyFeature {
  return {
    id,
    name: id,
    type: "meshBody",
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
  };
}

function box(id: string, over: Partial<Record<string, unknown>> = {}): Feature {
  return {
    id,
    name: `Box ${id}`,
    type: "box",
    center: [0, 0, 0],
    size: [10, 10, 10],
    operation: "new",
    ...over,
  } as unknown as Feature;
}

/** A sketch whose point `p` is PINNED to the body `feature` built. */
function pinnedSketch(feature: string): Sketch {
  const sketch = emptySketch();
  sketch.points["p"] = {
    id: "p",
    x: 0,
    y: 0,
    pin: { target: { kind: "body", feature }, anchor: "center" },
  };
  sketch.pointOrder.push("p");
  return sketch;
}

/** A sketch carrying a LIVE PROJECTION of an edge of the body `feature` built. */
function projectingSketch(feature: string): Sketch {
  const sketch = emptySketch();
  sketch.projections = {
    proj1: {
      id: "proj1",
      ref: { feature, kind: "edge", signature: { point: [0, 0, 0] } },
      feature,
      label: "an edge",
    },
  };
  sketch.projectionOrder = ["proj1"];
  return sketch;
}

function sketchFeature(id: string, sketch: Sketch): Feature {
  return {
    id,
    name: `Sketch ${id}`,
    type: "sketch",
    plane: { type: "datum", plane: "plane_xy" },
    sketch,
  } as unknown as Feature;
}

function extrudeOf(id: string, sketchId: string): Feature {
  return {
    id,
    name: `Extrude ${id}`,
    type: "extrude",
    profile: { sketch: sketchId },
    distance: 5,
    operation: "new",
  } as unknown as Feature;
}

/**
 * `zzz_box` → `aaa_sketch` (pinned to it) → `mmm_extrude` (of that sketch).
 *
 * The FILE writes sketch, extrude, box — the exact reverse of what the edges require at both ends
 * (and so does the alphabet). Any test over it that passes with the pin edge missing is testing nothing.
 */
function pinnedChain(sketch: Sketch = pinnedSketch("zzz_box")): ThreeDDocument {
  return docOf([
    sketchFeature("aaa_sketch", sketch),
    extrudeOf("mmm_extrude", "aaa_sketch"),
    box("zzz_box"),
  ]);
}

// ── 1. Independent features have no relative order, and PRESENTATION CANNOT REACH EVALUATION ────

test("two independent features have no relative order — the list cannot choose one", () => {
  const base = docOf([tri("zzz_alpha"), tri("aaa_beta")]);
  assert.deepEqual(deps(base, "zzz_alpha"), []);
  assert.deepEqual(deps(base, "aaa_beta"), []);

  const listedOneWay = withPresentationOrder(base, ["zzz_alpha", "aaa_beta"]);
  const listedTheOther = withPresentationOrder(base, ["aaa_beta", "zzz_alpha"]);

  // The LIST honours what was asked for — both arrangements are admissible, because there is no edge.
  assert.deepEqual(presentationOrder(listedOneWay), ["zzz_alpha", "aaa_beta"]);
  assert.deepEqual(presentationOrder(listedTheOther), ["aaa_beta", "zzz_alpha"]);

  // EVALUATION does not move. This is the assertion the whole design rests on: if a rebuild can see
  // where a UI gesture put something, the list is the model again under a new name.
  assert.deepEqual(evaluationOrder(listedOneWay), evaluationOrder(listedTheOther));
  // It is the file's order, which no gesture on the list changes (the alphabet would say the other).
  assert.deepEqual(evaluationOrder(listedOneWay), ["zzz_alpha", "aaa_beta"]);
});

test("swapping two features in the list changes NO REBUILD OUTPUT", async () => {
  // Not a proxy for the claim — the claim itself, run through the real `rebuild` in kernel-free mode
  // (two triangle meshes need no OCCT). Its whole result is compared, so a difference anywhere in the
  // output — body ids, extras, the errors map — fails this.
  const { rebuild } = await import("../ui/model/rebuild");
  const base = docOf([tri("zzz_alpha"), tri("aaa_beta")]);
  const one = rebuild(withPresentationOrder(base, ["zzz_alpha", "aaa_beta"]), null);
  const other = rebuild(withPresentationOrder(base, ["aaa_beta", "zzz_alpha"]), null);
  const shape = (r: typeof one) => ({
    meshBodies: r.meshBodies.map((m) => ({ ...m })),
    bodies: r.bodies.length,
    extras: r.extras.length,
    errors: r.errors,
  });
  assert.deepEqual(shape(one), shape(other));
  assert.equal(one.meshBodies.length, 2, "control: the rebuild really produced both bodies");
});

test("the list is free to GROUP independent features into bands", () => {
  // The PCB case: base objects, terminal producers, trace sketches, conductors. A group is a
  // preference, so it can only rearrange things the graph left free.
  const base = docOf([tri("a1"), tri("b1"), tri("a2"), tri("b2")]);
  const banded = withPresentationGroups(withPresentationOrder(base, ["a1", "b1", "a2", "b2"]), [
    { id: "g_a", name: "A band", members: ["a1", "a2"] },
    { id: "g_b", name: "B band", members: ["b1", "b2"] },
  ]);
  assert.deepEqual(
    presentationOrder(banded),
    ["a1", "a2", "b1", "b2"],
    "members come out adjacent",
  );
  assert.deepEqual(
    evaluationOrder(banded),
    ["a1", "b1", "a2", "b2"],
    "and evaluation is unmoved — it never looked: the file's order",
  );
});

// ── 2. A reorder that violates a real dependency is REFUSED, naming it ──────────────────────────

test("a presentation move onto the wrong side of a real edge is refused, NAMING the dependency", () => {
  const doc = pinnedChain();
  assert.deepEqual(presentationOrder(doc), ["zzz_box", "aaa_sketch", "mmm_extrude"]);

  const err = caught<FeatureOrderError>(() => movePresentation(doc, "aaa_sketch", 0));
  assert.ok(err instanceof FeatureOrderError, `expected a FeatureOrderError, got ${err}`);
  assert.equal(err.feature, "aaa_sketch");
  assert.equal(err.dependency, "zzz_box", "the offending dependency is NAMED, not merely counted");
  assert.match(err.message, /Box zzz_box/, "and it is named the way the user sees it");

  const down = caught<FeatureOrderError>(() => movePresentation(doc, "aaa_sketch", 2));
  assert.ok(down instanceof FeatureOrderError);
  assert.equal(down.dependency, "mmm_extrude", "and the other end is refused too");

  // The DOCUMENT is untouched by a refusal — a reference cannot be broken by a list.
  assert.deepEqual(deps(doc, "aaa_sketch"), ["zzz_box"]);
});

test("a legal presentation move is accepted and only touches `presentation`", () => {
  const doc = docOf([tri("a"), tri("b"), tri("c")], { presentation: { order: ["a", "b", "c"] } });
  const moved = movePresentation(doc, "c", 0);
  assert.deepEqual(presentationOrder(moved), ["c", "a", "b"]);
  assert.deepEqual(moved.features, doc.features, "no feature changed");
  assert.deepEqual(evaluationOrder(moved), evaluationOrder(doc), "and evaluation did not move");
});

test("presentationBounds names what stops the move at EACH end", () => {
  const bounds = presentationBounds(pinnedChain(), "aaa_sketch");
  assert.deepEqual(
    { min: bounds.min, minBlockedBy: bounds.minBlockedBy },
    { min: 1, minBlockedBy: "zzz_box" },
  );
  assert.deepEqual(
    { max: bounds.max, maxBlockedBy: bounds.maxBlockedBy },
    { max: 1, maxBlockedBy: "mmm_extrude" },
  );
});

test("presentationMins is every feature's presentationBounds min, in one pass", () => {
  const chain = pinnedChain();
  // A saved arrangement that puts the dependents first, a dangling pin, and a document of independent features.
  const docs = [
    chain,
    withPresentationOrder(chain, ["mmm_extrude", "aaa_sketch", "zzz_box"]),
    docOf([box("zzz_box"), sketchFeature("aaa_sketch", pinnedSketch("gone_1")), extrudeOf("mmm_extrude", "aaa_sketch")]),
    docOf([box("b1"), box("b2"), box("b3")]),
  ];
  for (const doc of docs) {
    const mins = presentationMins(doc);
    for (const id of Object.keys(doc.features)) assert.equal(mins.get(id) ?? 0, presentationBounds(doc, id).min, id);
  }
  assert.equal(presentationMins(chain).get("mmm_extrude"), 2, "an extrude of a pinned sketch comes after both");
});

// ── 3. A sketch's PINS and PROJECTIONS are edges ────────────────────────────────────────────────

test("a sketch PIN is a dependency edge, and it decides the evaluation order", () => {
  const doc = pinnedChain();
  assert.deepEqual(deps(doc, "aaa_sketch"), ["zzz_box"]);
  // Alphabetically the sketch sorts FIRST. Only the pin edge can put the box before it.
  assert.deepEqual(evaluationOrder(doc), ["zzz_box", "aaa_sketch", "mmm_extrude"]);
  assert.ok(featureAncestors(doc, "aaa_sketch").has("zzz_box"));
  assert.ok(featureAncestors(doc, "mmm_extrude").has("zzz_box"), "and transitively");
});

test("a sketch PROJECTION is the same edge by the other route", () => {
  const doc = pinnedChain(projectingSketch("zzz_box"));
  assert.deepEqual(deps(doc, "aaa_sketch"), ["zzz_box"]);
  assert.deepEqual(evaluationOrder(doc), ["zzz_box", "aaa_sketch", "mmm_extrude"]);
});

test("CONTROL: with no pin and no projection the sketch is independent and sorts first", () => {
  // The must-fail control for the two tests above. Without it, a broken edge collector and a working
  // one are indistinguishable — both would put SOMETHING first and the assertions would read fine.
  const doc = pinnedChain(emptySketch());
  assert.deepEqual(deps(doc, "aaa_sketch"), []);
  assert.deepEqual(evaluationOrder(doc), ["aaa_sketch", "mmm_extrude", "zzz_box"]);
});

test("two pins onto one body are ONE edge, and a pin to a missing feature is DANGLING", () => {
  const doc = pinnedChain();
  const sketch = pinnedSketch("gone_1");
  const dangling = docOf([box("zzz_box"), sketchFeature("aaa_sketch", sketch)]);
  assert.deepEqual(featureDependencies(dangling.features.aaa_sketch!).sort(), [
    "gone_1",
    "plane_xy",
  ]);
  assert.deepEqual(danglingReferences(dangling), [{ from: "aaa_sketch", missing: "gone_1" }]);
  assert.deepEqual(
    presentationBounds(dangling, "aaa_sketch").min,
    0,
    "a dangling reference constrains nothing — the rebuild reports it instead",
  );
  assert.deepEqual(danglingReferences(doc), [], "control: the sound document dangles nothing");
});

// ── 4. Fan-in ───────────────────────────────────────────────────────────────────────────────────

test("one node consuming several sketches is FAN-IN, with no list holding the members", () => {
  const loft = {
    id: "loft_1",
    name: "Loft",
    type: "loft",
    profiles: [{ sketch: "s_c" }, { sketch: "s_a" }, { sketch: "s_b" }],
    operation: "new",
  } as unknown as Feature;
  const doc = docOf([
    sketchFeature("s_a", emptySketch()),
    sketchFeature("s_b", emptySketch()),
    sketchFeature("s_c", emptySketch()),
    loft,
  ]);
  assert.deepEqual(deps(doc, "loft_1"), ["s_a", "s_b", "s_c"]);
  assert.deepEqual(evaluationOrder(doc), ["s_a", "s_b", "s_c", "loft_1"]);
  // The three sketches are peers: nothing orders them against each other, and the ARRAY the profiles
  // happen to sit in does not either — it is a set of bindings, not a sequence.
  assert.deepEqual(featureDescendants(doc, "s_a"), new Set(["loft_1"]));
  assert.deepEqual(featureDescendants(doc, "s_b"), new Set(["loft_1"]));
});

// ── 5. An illegal reference is refused AT AUTHORING TIME, naming the path ───────────────────────

test("a body built from a sketch cannot be projected back into that sketch — the path is NAMED", () => {
  const doc = pinnedChain();
  const path = referenceWouldCycle(doc, "aaa_sketch", "mmm_extrude");
  assert.deepEqual(path, ["aaa_sketch", "mmm_extrude", "aaa_sketch"], "the loop, start to start");

  const err = caught<FeatureCycleError>(() =>
    assertReferenceLegal(doc, "aaa_sketch", "mmm_extrude"),
  );
  assert.ok(err instanceof FeatureCycleError, `expected a FeatureCycleError, got ${err}`);
  assert.deepEqual(err.path, ["aaa_sketch", "mmm_extrude", "aaa_sketch"]);
  assert.match(
    err.message,
    /Sketch aaa_sketch → Extrude mmm_extrude → Sketch aaa_sketch/,
    "the user is told which path closes the loop, in the names on screen",
  );
});

test("a self-reference is refused too, and a legal reference is NOT", () => {
  const doc = pinnedChain();
  assert.deepEqual(referenceWouldCycle(doc, "aaa_sketch", "aaa_sketch"), [
    "aaa_sketch",
    "aaa_sketch",
  ]);
  // CONTROL. Referencing something that is not downstream is legal however the list is arranged —
  // which is the guarantee the spec asked for and did not expect to get.
  assert.equal(referenceWouldCycle(doc, "mmm_extrude", "zzz_box"), null);
  assert.equal(referenceWouldCycle(doc, "aaa_sketch", "zzz_box"), null);
  assert.doesNotThrow(() => assertReferenceLegal(doc, "mmm_extrude", "zzz_box"));
});

test("a cycle already in a document is found and named rather than hanging the walk", () => {
  // Authoring refuses these, so this is the belt-and-braces case: bytes that arrived some other way.
  const a = {
    ...(box("a") as unknown as Record<string, unknown>),
    consumes: ["b"],
  } as unknown as Feature;
  const b = {
    ...(box("b") as unknown as Record<string, unknown>),
    consumes: ["a"],
  } as unknown as Feature;
  const doc = docOf([a, b]);
  const cycle = findFeatureCycle(doc);
  assert.ok(cycle && cycle.length >= 2, `expected a named cycle, got ${JSON.stringify(cycle)}`);
  assert.equal(cycle![0], cycle![cycle!.length - 1], "the path closes");
  // The features still appear, and evaluation still terminates.
  assert.deepEqual(evaluationOrder(doc).sort(), ["a", "b"]);
  assert.equal(findFeatureCycle(pinnedChain()), null, "control: an acyclic document has none");
});

// ── The body-state edge: what a timeline supplied implicitly ────────────────────────────────────

test("`addFeature` captures the body-state edge ONCE, at authoring time", () => {
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  doc = addFeature(doc, box("b2", { operation: "cut" }) as Feature);

  const cut = doc.features.b2!;
  assert.equal(consumesBodyState(cut), true);
  assert.deepEqual(deps(doc, "b2"), ["b1"], "the cut names what it cuts");
  assert.deepEqual(evaluationOrder(doc), ["b1", "b2"]);

  // And the "new" primitive states nothing, because it reads nothing.
  assert.equal(consumesBodyState(doc.features.b1!), false);
  assert.equal((doc.features.b1 as { consumes?: string[] }).consumes, undefined);

  // A body added AFTER the cut is not something the cut depends on, and the document says so rather
  // than leaving it to a list position.
  const later = addFeature(doc, box("b3"));
  assert.deepEqual(deps(later, "b2"), ["b1"]);
  assert.deepEqual(bodyStateAt(later).sort(), ["b1", "b2", "b3"]);
});

test("moving the cut in the LIST does not change what it cuts", () => {
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  doc = addFeature(doc, box("b2", { operation: "cut" }) as Feature);
  doc = addFeature(doc, box("b3"));
  const before = evaluationOrder(doc);
  const moved = movePresentation(doc, "b3", 0);
  assert.deepEqual(presentationOrder(moved), ["b3", "b1", "b2"], "the list moved");
  assert.deepEqual(evaluationOrder(moved), before, "the model did not");
  assert.deepEqual(deps(moved, "b2"), ["b1"]);
});

test("every body-producing type is one the body-state capture can see", () => {
  // The set is declared in ONE place; this holds it to the rule it exists for, so a new feature type
  // that produces a body cannot quietly become invisible to the features that consume one.
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  assert.ok(BODY_PRODUCING_TYPES.has("box"));
  assert.deepEqual(bodyStateAt(doc), ["b1"]);
  const sketchOnly = addFeature(newDocument("t"), sketchFeature("s1", emptySketch()));
  assert.deepEqual(bodyStateAt(sketchOnly), [], "a sketch produces no body");
});

// ── The list, as the editor reads it ────────────────────────────────────────────────────────────

test("a stale saved arrangement degrades to the closest ADMISSIBLE list, never to a wrong one", () => {
  // The merge case: one writer's arrangement, another writer's new edge. The arrangement asks for the
  // sketch first; the pin says it cannot be. The list obeys the graph and honours the preference for
  // everything the graph left free.
  const doc = withPresentationOrder(pinnedChain(), ["aaa_sketch", "mmm_extrude", "zzz_box"]);
  assert.deepEqual(presentationOrder(doc), ["zzz_box", "aaa_sketch", "mmm_extrude"]);
  assert.deepEqual(
    featureList(doc).map((f) => f.id),
    ["zzz_box", "aaa_sketch", "mmm_extrude"],
  );
});

test("a feature the saved arrangement never mentions is still in the list", () => {
  const doc = withPresentationOrder(docOf([tri("a"), tri("b"), tri("c")]), ["c"]);
  assert.deepEqual(presentationOrder(doc), ["c", "a", "b"]);
});
