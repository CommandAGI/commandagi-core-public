// THE DOCK'S GRAPH IS A VIEW OF THE FEATURE GRAPH — and, until this file, the least-covered module in
// the package. Its only coverage was one `makeHuman` path in `makeHumanOpGraph.test.ts`, while it
// carried the whole feature→node projection AND the edit that comes back the other way.
//
// What is asserted here is what changed when `order` stopped being the model:
//
//   • Every feature is a node. There is no list to be absent from, so nothing can be silently
//     unprojected — and the bindings are no longer filtered to "features earlier in `order`".
//   • `meta.x` is a CONSEQUENCE (topological depth) rather than a cause. It used to be seeded from the
//     `order` index and read back to re-derive `order`, which made a canvas coordinate part of the
//     document. Dragging a node now means nothing.
//   • Fan-in is a fan-in: several bindings on one port.
//   • A sketch's PINS and PROJECTIONS reach the dock, on the `on` port, instead of living two levels
//     down where no wire could show them.
//   • A connect that would close a loop is REFUSED, naming the path.
//   • A connect / disconnect on the body-state port edits `feature.consumes` — the edit `moveNode`
//     used to express sideways.
import assert from "node:assert/strict";
import test from "node:test";

import { upstreamIds, wiresOf, type OpGraph, type PortBinding } from "@commandagi/document/graph";
import { wiresInto } from "@commandagi/document/graph";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import {
  FeatureCycleError,
  evaluationOrder,
  presentationOrder,
  withPresentationOrder,
} from "@commandagi/3d-core/feature-graph";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import {
  applyOpGraphEdit,
  create3DFeatureRegistry,
  featureDocToOpGraph,
} from "./opgraph-projection";

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────

function caught<T>(fn: () => unknown): T {
  try {
    fn();
  } catch (err) {
    return err as T;
  }
  throw new assert.AssertionError({ message: "expected a refusal, and none came" });
}

function docOf(features: Feature[]): ThreeDDocument {
  return {
    ...newDocument("t"),
    id: "d",
    features: Object.fromEntries(features.map((f) => [f.id, f])),
  } as ThreeDDocument;
}

function box(id: string, over: Record<string, unknown> = {}): Feature {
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

function sketchFeature(id: string, sketch: Sketch = emptySketch()): Feature {
  return {
    id,
    name: `Sketch ${id}`,
    type: "sketch",
    plane: { type: "datum", plane: "plane_xy" },
    sketch,
  } as unknown as Feature;
}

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

function extrudeOf(id: string, sketchId: string, over: Record<string, unknown> = {}): Feature {
  return {
    id,
    name: `Extrude ${id}`,
    type: "extrude",
    profile: { sketch: sketchId },
    distance: 5,
    operation: "new",
    ...over,
  } as unknown as Feature;
}

function mirrorOf(id: string, seed: string): Feature {
  return {
    id,
    name: `Mirror ${id}`,
    type: "mirror",
    seedFeature: seed,
    plane: { type: "datum", plane: "plane_xy" },
  } as unknown as Feature;
}

/** The upstream node ids wired into one port of one node. */
function wired(graph: OpGraph, node: string, port: string): string[] {
  return wiresInto(graph.nodes[node]!, port).map((b: PortBinding) => b.node);
}

/** Repoint a SINGLE-binding reference port (profile / path / seed / basePlane). */
function repoint(graph: OpGraph, node: string, port: string, to: string | null): OpGraph {
  const n = graph.nodes[node]!;
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [node]: {
        ...n,
        inputs: { ...n.inputs, [port]: to ? { wire: { node: to, port: "out" } } : null },
      },
    },
  };
}

function rewire(graph: OpGraph, node: string, port: string, to: string[]): OpGraph {
  const n = graph.nodes[node]!;
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [node]: {
        ...n,
        inputs: {
          ...Object.fromEntries(Object.entries(n.inputs).filter(([k]) => !k.startsWith(port + "."))),
          ...Object.fromEntries(to.map((id, i) => [`${port}.${i + 1}`, { wire: { node: id, port: "out" } }])),
        },
      },
    },
  };
}

// ── The projection ──────────────────────────────────────────────────────────────────────────────

test("every feature is a node — nothing can be silently unprojected", () => {
  // Under `order` this was not true: a feature in the map but absent from the list had no node, drove
  // no rebuild, and reported nothing. There is no list to be absent from now.
  const doc = docOf([
    box("zzz_box"),
    sketchFeature("aaa_sketch"),
    extrudeOf("mmm_extrude", "aaa_sketch"),
  ]);
  const graph = featureDocToOpGraph(doc);
  for (const id of Object.keys(doc.features)) assert.ok(graph.nodes[id], `${id} has no node`);
  assert.deepEqual(graph.nodes.mmm_extrude!.type, "extrude");
  assert.deepEqual(graph.nodes.mmm_extrude!.label, "Extrude mmm_extrude");
});

test("`meta.x` is topological DEPTH, and it is a consequence rather than a cause", () => {
  const doc = docOf([
    box("zzz_box"),
    sketchFeature("aaa_sketch"),
    extrudeOf("mmm_extrude", "aaa_sketch"),
  ]);
  const graph = featureDocToOpGraph(doc);
  const depth = (id: string) => graph.nodes[id]!.meta!.depth as number;
  assert.equal(depth("zzz_box"), 0, "a root");
  assert.equal(depth("aaa_sketch"), 0, "also a root — nothing constrains it against the box");
  assert.equal(depth("mmm_extrude"), 1, "one edge downstream of the sketch");
  assert.equal(
    graph.nodes.mmm_extrude!.meta!.x,
    depth("mmm_extrude") * 200,
    "x follows the depth, not a list index",
  );
});

test("DRAGGING A NODE SIDEWAYS MEANS NOTHING — `moveNode` and `reorderByX` are gone", () => {
  // The old reverse map re-derived `order` by SORTING NODES ON `meta.x`. So a layout gesture was a
  // semantic edit, and an illegal one could not be refused because there was nothing to refuse it
  // against. Dragging is now a layout gesture and the document does not move.
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  doc = addFeature(doc, box("b2", { operation: "cut" }));
  doc = addFeature(doc, box("b3"));
  const before = featureDocToOpGraph(doc);
  const dragged: OpGraph = {
    ...before,
    nodes: {
      ...before.nodes,
      b3: { ...before.nodes.b3!, meta: { ...before.nodes.b3!.meta, x: -9999 } },
      b1: { ...before.nodes.b1!, meta: { ...before.nodes.b1!.meta, x: 9999 } },
    },
  };
  const next = applyOpGraphEdit(doc, before, dragged);
  assert.deepEqual(next.features, doc.features, "no feature changed");
  assert.deepEqual(presentationOrder(next), presentationOrder(doc), "the list did not move");
  assert.deepEqual(evaluationOrder(next), evaluationOrder(doc), "and neither did evaluation");
});

test("a node consuming several sketches takes them on one CHANNEL SET", () => {
  const loft = {
    id: "loft_1",
    name: "Loft",
    type: "loft",
    profiles: [{ sketch: "s_c" }, { sketch: "s_a" }, { sketch: "s_b" }],
    operation: "new",
  } as unknown as Feature;
  const graph = featureDocToOpGraph(
    docOf([sketchFeature("s_a"), sketchFeature("s_b"), sketchFeature("s_c"), loft]),
  );
  assert.deepEqual(wired(graph, "loft_1", "profiles"), ["s_c", "s_a", "s_b"]);
  assert.deepEqual(
    Object.keys(graph.nodes.loft_1!.inputs).filter((k) => k.startsWith("profiles.")),
    ["profiles.1", "profiles.2", "profiles.3"],
    "three channels of ONE set — not one wire to a feature holding a list",
  );
});

test("a sketch's PINS reach the dock, on the port that means 'the bodies this follows'", () => {
  const pinned = docOf([box("zzz_box"), sketchFeature("aaa_sketch", pinnedSketch("zzz_box"))]);
  assert.deepEqual(wired(featureDocToOpGraph(pinned), "aaa_sketch", "on"), ["zzz_box"]);

  // CONTROL: the same document with an unpinned sketch draws no wire, so the assertion above is about
  // the pin and not about the projection wiring everything to everything.
  const plain = docOf([box("zzz_box"), sketchFeature("aaa_sketch")]);
  assert.deepEqual(wired(featureDocToOpGraph(plain), "aaa_sketch", "on"), []);
});

test("a captured topology selection reaches the dock on the References port", () => {
  const fillet = {
    id: "f1",
    name: "Fillet",
    type: "fillet",
    edges: [{ feature: "zzz_box", kind: "edge", signature: { point: [0, 0, 0] } }],
    radius: 1,
    consumes: ["zzz_box"],
  } as unknown as Feature;
  const graph = featureDocToOpGraph(docOf([box("zzz_box"), fillet]));
  // The body-state edge takes the typed port; the captured edge is the same feature, already claimed,
  // so `refs` stays empty rather than drawing the same wire twice.
  assert.deepEqual(wired(graph, "f1", "on"), ["zzz_box"]);
  assert.deepEqual(wired(graph, "f1", "refs"), []);

  // A selection whose feature is NOT in `consumes` is an edge the typed ports do not own, and it must
  // still be drawn — an edge the rebuild obeys and the picture omits is how the two start to disagree.
  const axisRevolve = {
    id: "r1",
    name: "Revolve",
    type: "revolve",
    profile: { sketch: "s1" },
    axis: { type: "sketchLine", sketch: "s2", segment: "seg" },
    angle: 1,
    operation: "new",
  } as unknown as Feature;
  const g2 = featureDocToOpGraph(docOf([sketchFeature("s1"), sketchFeature("s2"), axisRevolve]));
  assert.deepEqual(wired(g2, "r1", "profile"), ["s1"]);
  assert.deepEqual(wired(g2, "r1", "refs"), ["s2"], "the axis sketch is an edge and it is drawn");
});

test("terminal outputs are the features nothing else references", () => {
  const doc = docOf([sketchFeature("s1"), extrudeOf("e1", "s1"), mirrorOf("m1", "e1")]);
  const graph = featureDocToOpGraph(doc);
  // `mergeStageNodes` appends the stage graph and takes over `outputs` with its own taps, so the
  // question is asked of the EDGES: which feature nodes does nothing downstream bind to.
  // Only the FEATURE half: the stage graph's `group` node wires every feature into itself by design
  // (that is what "the geometry goes somewhere" means), so counting its bindings would make every
  // feature non-terminal and the question unanswerable.
  const referenced = new Set<string>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (!doc.features[id]) continue;
    for (const up of upstreamIds(node)) referenced.add(up);
  }
  const terminals = Object.keys(doc.features).filter((id) => !referenced.has(id));
  assert.deepEqual(terminals, ["m1"], "the mirror is the result; the sketch it grew from is not");
});

// ── The edit that comes back ────────────────────────────────────────────────────────────────────

test("a projection that is applied unchanged changes nothing", () => {
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  doc = addFeature(doc, sketchFeature("s1"));
  doc = addFeature(doc, extrudeOf("e1", "s1"));
  const graph = featureDocToOpGraph(doc);
  const next = applyOpGraphEdit(doc, graph, graph);
  assert.deepEqual(next.features, doc.features);
  assert.deepEqual(presentationOrder(next), presentationOrder(doc));
});

test("a param edit round-trips onto the feature", () => {
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  const before = featureDocToOpGraph(doc);
  const after: OpGraph = {
    ...before,
    nodes: {
      ...before.nodes,
      b1: { ...before.nodes.b1!, inputs: { ...before.nodes.b1!.inputs, size: [1, 2, 3] } },
    },
  };
  const next = applyOpGraphEdit(doc, before, after);
  assert.deepEqual((next.features.b1 as unknown as { size: number[] }).size, [1, 2, 3]);
});

test("connecting the BODY-STATE port edits `consumes` — and disconnecting it is honoured", () => {
  let doc = newDocument("t");
  doc = addFeature(doc, box("b1"));
  doc = addFeature(doc, box("b3"));
  doc = addFeature(doc, box("b2", { operation: "cut" }));
  assert.deepEqual((doc.features.b2 as unknown as { consumes: string[] }).consumes, ["b1", "b3"]);

  const before = featureDocToOpGraph(doc);
  assert.deepEqual(wired(before, "b2", "base"), ["b1", "b3"]);

  // Narrow it to one body. Under the old projection a disconnect was a no-op everywhere; here it is
  // the only way to say "cut only this one", and saying it is the point of the edge existing.
  const narrowed = applyOpGraphEdit(doc, before, rewire(before, "b2", "base", ["b1"]));
  assert.deepEqual((narrowed.features.b2 as unknown as { consumes: string[] }).consumes, ["b1"]);
  assert.deepEqual(
    evaluationOrder(narrowed).indexOf("b1") < evaluationOrder(narrowed).indexOf("b2"),
    true,
  );

  // …and dropping it entirely leaves a cut that reads nothing, which the document now states plainly
  // rather than leaving to whatever happened to precede it in a list.
  const detached = applyOpGraphEdit(doc, before, rewire(before, "b2", "base", []));
  assert.deepEqual((detached.features.b2 as unknown as { consumes: string[] }).consumes, []);
});

test("a connect that would close a loop is REFUSED, naming the path", () => {
  // m1 mirrors e1; m2 mirrors m1. Pointing m1's seed at m2 closes m1 → m2 → m1.
  const doc = docOf([
    sketchFeature("s1"),
    extrudeOf("e1", "s1"),
    mirrorOf("m1", "e1"),
    mirrorOf("m2", "m1"),
  ]);
  const before = featureDocToOpGraph(doc);
  assert.deepEqual(wired(before, "m2", "seed"), ["m1"]);

  const err = caught<FeatureCycleError>(() =>
    applyOpGraphEdit(doc, before, repoint(before, "m1", "seed", "m2")),
  );
  assert.ok(err instanceof FeatureCycleError, `expected a FeatureCycleError, got ${err}`);
  assert.deepEqual(err.path, ["m1", "m2", "m1"]);
  assert.match(err.message, /Mirror m1 → Mirror m2 → Mirror m1/);

  // CONTROL: repointing m1's seed at something that is NOT downstream is accepted, so the refusal
  // above is about the loop and not about seed edits in general.
  const ok = applyOpGraphEdit(doc, before, repoint(before, "m2", "seed", "e1"));
  assert.equal((ok.features.m2 as unknown as { seedFeature: string }).seedFeature, "e1");
});

test("the registry describes a feature type without pretending to evaluate it", () => {
  const registry = create3DFeatureRegistry();
  const extrude = registry.get("extrude");
  assert.ok(extrude);
  assert.deepEqual(
    [...extrude.inputs, ...(extrude.variadic ?? [])].map((p) => p.id),
    ["profile", "base", "refs"],
  );
  // The no-op is deliberate and load-bearing: geometry is an OpenCASCADE artifact, and a graph whose
  // evaluation is delegated to a kernel is still a graph. What must NOT happen is this quietly
  // becoming a second, drifting rebuild.
  assert.deepEqual(extrude.evaluate({} as never, {}, undefined as never), {});
});

test("a saved arrangement decides only where nodes are DRAWN", () => {
  const doc = docOf([box("zzz_a"), box("aaa_b")]);
  const one = featureDocToOpGraph(withPresentationOrder(doc, ["zzz_a", "aaa_b"]));
  const other = featureDocToOpGraph(withPresentationOrder(doc, ["aaa_b", "zzz_a"]));
  const edges = (g: OpGraph) =>
    Object.fromEntries(
      Object.entries(g.nodes).map(([id, n]) => [
        id,
        Object.fromEntries(
          wiresOf(n).map(({ port, wire: b }) => [port, b.node]),
        ),
      ]),
    );
  assert.deepEqual(edges(one), edges(other), "the same edges either way");
  assert.notDeepEqual(
    one.nodes.zzz_a!.meta!.presentationIndex,
    other.nodes.zzz_a!.meta!.presentationIndex,
    "control: the arrangement really did change",
  );
});

test("a sweep along a curve in space wires the curve to its path, and rewiring the path writes what it names", () => {
  const curve = { id: "lead", name: "Lead", type: "curve", kind: "helix", radius: 10, pitch: 5, turns: 2 } as unknown as Feature;
  const guide = { id: "rail", name: "Rail", type: "curve", kind: "spline", points: [[0, 0, 0], [5, 5, 5]] } as unknown as Feature;
  const sweep = { id: "coil", name: "Coil", type: "sweep", profile: { sketch: "s1" }, path: { curve: "lead" }, frame: "guide", guide: "rail", operation: "new" } as unknown as Feature;
  const doc = docOf([sketchFeature("s1"), sketchFeature("s2"), curve, guide, sweep]);
  // The curve and the guide come before the sweep in every order: they are its references.
  const order = evaluationOrder(doc);
  assert.ok(order.indexOf("lead") < order.indexOf("coil") && order.indexOf("rail") < order.indexOf("coil"), order.join(" "));
  const before = featureDocToOpGraph(doc);
  assert.deepEqual(wired(before, "coil", "path"), ["lead"]);
  // To a sketch, the path is that sketch's chain; back to the curve, the curve.
  const toSketch = applyOpGraphEdit(doc, before, repoint(before, "coil", "path", "s2"));
  assert.deepEqual((toSketch.features.coil as unknown as { path: unknown }).path, { sketch: "s2" });
  const again = featureDocToOpGraph(toSketch);
  const back = applyOpGraphEdit(toSketch, again, repoint(again, "coil", "path", "lead"));
  assert.deepEqual((back.features.coil as unknown as { path: unknown }).path, { curve: "lead" });
});
