// DERIVED ANNOTATIONS — the four properties, each tested against something that is not this code.
//
// Every staleness test below drives an ACTUAL DOCUMENT EDIT through `addFeature` / `updateFeature` /
// `removeFeature`, a plane move, a parameter edit or a declared-state edit, and then reads the layer.
// None of them calls an invalidate function, because a mechanism that only invalidates when you ask it
// to is not invalidation.
//
// The fixtures are adversarial in the way `feature-graph.test.ts` established: `zzz_sketch` is an
// ANCESTOR of `aaa_extrude`, so a closure computed by anything resembling alphabetical order — or by
// "everything in the document" — gives a visibly different answer from the right one. The precision
// half is tested as hard as the invalidation half: an edit to a feature OUTSIDE the closure must leave
// the overlay FRESH, and a mechanism that invalidates everything passes the invalidation tests while
// being useless.
//
// The bilinear grid case is checked against the closed form (a bilinear patch over a rectangle is
// exactly the affine map, so the centre of a 3x3 lattice over [0,2]x[0,4] is (1,2,0) and every lattice
// point is arithmetic), not against whatever this implementation emits.
//
// TWO GUARDS FOR THIS LAW ARE NOT UNIT TESTS, AND ONLY ONE OF THEM LIVES HERE. "No derived annotation reaches the
// serialized bytes" reads the document's text and carries its own positive control, because the first
// version grepped the raw ZIP — where every entry is deflated, so no content string is findable and
// the assertion passed for a reason that had nothing to do with the property. The other —
// "the evaluation half does not import this module" — spans this package AND the editor's rebuild, so it
// lives in @commandagi/app-3d-design as src/integration/derived-annotations-evaluation-half.test.ts.

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";

import { emptyStepReport, type StepReport } from "./step-report.js";
import type { Anchor } from "./annotations";
import {
  DerivedAnchorError,
  DerivedAnnotationLayer,
  DerivedProducerError,
  DerivedProvenanceError,
  SurfaceFieldError,
  annotationFeatureRefs,
  derivedAnchor,
  derivedAnchorPoint,
  derivedFromStepReport,
  derivedMarker,
  derivedTrust,
  derivedWarnings,
  digestDelta,
  digestIsEmpty,
  fieldRange,
  isDerivedAnnotation,
  producerClosure,
  producerDigest,
  producerPlanes,
  provenanceFromStepReport,
  requirePointAnchor,
  sampleCount,
  stepReportConverged,
  surfaceField,
  surfaceFieldSamples,
  type AnnotationProducer,
  type DerivedAnnotation,
} from "./derived-annotations";
import { addFeature, newDocument, removeFeature, updateFeature } from "./document";
import { deserializeDocument, serializeDocument } from "./io";
import type { Feature, ThreeDDocument, TopoRef } from "./types";

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────

function caught<T>(fn: () => unknown): T {
  try {
    fn();
  } catch (err) {
    return err as T;
  }
  throw new assert.AssertionError({ message: "expected a refusal, and none came" });
}

function sketchFeature(id: string): Feature {
  return {
    id,
    name: `Sketch ${id}`,
    type: "sketch",
    plane: { type: "datum", plane: "plane_xy" },
    sketch: { points: {}, pointOrder: [], segments: {}, segmentOrder: [], constraints: {} },
  } as unknown as Feature;
}

function extrudeOf(id: string, sketchId: string, distance = 5): Feature {
  return {
    id,
    name: `Extrude ${id}`,
    type: "extrude",
    profile: { sketch: sketchId },
    distance,
    operation: "new",
  } as unknown as Feature;
}

function box(id: string): Feature {
  return {
    id,
    name: `Box ${id}`,
    type: "box",
    center: [0, 0, 0],
    size: [10, 10, 10],
    operation: "new",
  } as unknown as Feature;
}

/**
 * `zzz_sketch` → `aaa_extrude` → `mmm_fillet`, plus an UNRELATED `bbb_box`.
 *
 * A producer that reads `aaa_extrude` has closure {aaa_extrude, zzz_sketch} — it does NOT include the
 * fillet (a descendant is not an input) and does NOT include the box (no edge at all). Alphabetical
 * order would put the box between them, so a closure computed by position rather than by edges is
 * immediately visible. The sketch sits on `plane_xy`, so the closure's PLANE set is {plane_xy}.
 */
function boardDoc(): ThreeDDocument {
  let doc = newDocument("board");
  doc = addFeature(doc, sketchFeature("zzz_sketch"));
  doc = addFeature(doc, extrudeOf("aaa_extrude", "zzz_sketch"));
  doc = addFeature(doc, box("bbb_box"));
  doc = addFeature(doc, {
    id: "mmm_fillet",
    name: "Fillet",
    type: "fillet",
    radius: 1,
    edges: [{ feature: "aaa_extrude", kind: "edge", signature: { point: [0, 0, 0] } }],
  } as unknown as Feature);
  return doc;
}

const ROUTING: AnnotationProducer = {
  id: "routing",
  label: "Routing crosshairs",
  inputs: ["aaa_extrude"],
};

function face(point: [number, number, number] = [0, 0, 0]): TopoRef {
  return { kind: "face", signature: { point, normal: [0, 0, 1], area: 1 } };
}

function crosshair(id: string, at: [number, number, number] = [1, 2, 3]): DerivedAnnotation {
  const anchor: Anchor = { type: "point", at };
  return derivedMarker({ id, producer: "routing", anchor, text: "a route is needed here" });
}

/** A report that says a solve hit its sweep bound without reaching tolerance. */
function nonConverged(): StepReport {
  const r = emptyStepReport(0.01);
  r.advanced = 0.01;
  r.solvers = ["electroquasistatic"];
  r.degradations.push({
    code: "solve-not-converged",
    detail: "residual 4.2e-2 after 200 sweeps, tolerance 1e-6",
    severity: "approximation",
    solver: "electroquasistatic",
  });
  return r;
}

function converged(): StepReport {
  const r = emptyStepReport(0.01);
  r.advanced = 0.01;
  r.solvers = ["electroquasistatic"];
  return r;
}

function heatmap(id: string, report: StepReport): DerivedAnnotation {
  return derivedFromStepReport({
    id,
    producer: "thermal",
    field: surfaceField({
      faces: [face([0, 0, 0]), face([10, 0, 0])],
      sampling: { kind: "perFace" },
      values: [301, 355],
      quantity: { name: "temperature", unit: "K" },
    }),
    report,
  });
}

// ── 1. NO PERSISTENCE ───────────────────────────────────────────────────────────────────────────

test("a round-trip through the graph drops nothing, because there is nothing to drop", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1"), crosshair("d2", [4, 5, 6])]);
  assert.equal(layer.size, 1);

  const back = deserializeDocument(serializeDocument(doc));
  assert.deepEqual(back, doc);
  // The derived set is still live and still outside the document — it was never in the bytes.
  const read = layer.read(doc, "routing");
  assert.equal(read?.status, "fresh");
});

/** The document's text: its graph, as the 3D service and the agent's tools exchange it. */
function documentText(doc: ThreeDDocument): string {
  return serializeDocument(doc);
}

test("no derived annotation reaches the serialized bytes — WITH the control that proves the grep works", () => {
  // THE FIRST VERSION OF THIS TEST COULD NOT FAIL. It grepped the bytes while the file was a DEFLATE
  // ZIP, so no content string was present in those bytes at all. Measured: an AUTHORED annotation carrying the
  // exact search string is not findable either. The assertion passed for a reason unrelated to the
  // property, which is the "green tick that means not examined" this repo has a rule about.
  //
  // So: decompress, and carry the POSITIVE CONTROL in the same test. An authored note IS found; the
  // derived marker published against the same document is NOT.
  const doc = {
    ...boardDoc(),
    annotations: [
      {
        id: "a1",
        type: "note",
        text: "AUTHORED-CONTROL-STRING",
        anchor: { type: "point", at: [0, 0, 0] },
      },
    ],
  } as unknown as ThreeDDocument;
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);

  const text = documentText(doc);
  assert.ok(
    text.includes("AUTHORED-CONTROL-STRING"),
    "the control string is IN the document and was not found in the decompressed entries — this " +
      "guard cannot see content, so its negative assertions would mean nothing",
  );
  assert.ok(!text.includes("a route is needed here"));
  assert.ok(!text.includes("derivedMarker"));
});

test("a value that has been through JSON can never be a derived annotation", () => {
  // The brand is a symbol, and JSON.stringify drops symbol-keyed properties unconditionally. This is
  // the arithmetic behind "unrepresentable": persistence cannot round-trip one even by accident.
  const live = crosshair("d1");
  assert.equal(isDerivedAnnotation(live), true);
  const roundTripped: unknown = JSON.parse(JSON.stringify(live));
  assert.equal(isDerivedAnnotation(roundTripped), false);
  assert.deepEqual(Object.keys(roundTripped as object).includes("type"), true);
});

test("a derived annotation is frozen — a projection for a human, never a value to edit", () => {
  const live = crosshair("d1") as DerivedAnnotation & { text: string };
  assert.equal(Object.isFrozen(live), true);
  assert.throws(() => {
    "use strict";
    (live as { text: string }).text = "rewritten";
  });
});

// ── 2. A PRODUCER IT DIES WITH ──────────────────────────────────────────────────────────────────

test("the input closure is the graph's answer: the input plus its ancestors, and nothing else", () => {
  const doc = boardDoc();
  // NOT the fillet (a descendant), NOT the box (unrelated), and the sketch is included though it
  // sorts LAST alphabetically.
  assert.deepEqual(producerClosure(doc, ROUTING), ["aaa_extrude", "zzz_sketch"]);
  // And the PLANE the closure is built on — a reference `featureEdges` drops because it is not a
  // feature, which is exactly why it had to be collected separately.
  assert.deepEqual(producerPlanes(doc, ROUTING), ["plane_xy"]);
});

test("a producer naming a feature the document does not have is REFUSED, naming it", () => {
  const doc = boardDoc();
  const err = caught<DerivedProducerError>(() =>
    producerClosure(doc, { id: "p", label: "P", inputs: ["ghost"] }),
  );
  assert.equal(err.name, "DerivedProducerError");
  assert.match(err.message, /ghost/);
});

test("publishing an annotation that belongs to another producer is REFUSED", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  const err = caught<DerivedProducerError>(() =>
    layer.publish(doc, { ...ROUTING, id: "thermal" }, [crosshair("d1")]),
  );
  assert.equal(err.name, "DerivedProducerError");
  assert.match(err.message, /routing/);
  assert.match(err.message, /thermal/);
});

test("an annotation's own TopoRefs are dependency edges, and publishing OUTSIDE the closure is REFUSED", () => {
  // L2, applied to the derived layer itself. `SurfaceField.faces` and a marker's `topo` anchor carry
  // `TopoRef.feature` — the same handle `featureDependencies` treats as an edge for every feature in
  // the document. An overlay pinned to `bbb_box` from a producer that declared `aaa_extrude` would
  // survive every edit to the box it is drawn on, which is the exact failure W11 exists to prevent.
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  const onTheBox = derivedFromStepReport({
    id: "h1",
    producer: "routing",
    field: surfaceField({
      faces: [{ ...face([0, 0, 0]), feature: "bbb_box" }],
      sampling: { kind: "perFace" },
      values: [310],
      quantity: { name: "temperature", unit: "K" },
    }),
    report: converged(),
  });
  assert.deepEqual(annotationFeatureRefs(onTheBox), ["bbb_box"]);

  const err = caught<DerivedProducerError>(() => layer.publish(doc, ROUTING, [onTheBox]));
  assert.equal(err.name, "DerivedProducerError");
  assert.match(err.message, /bbb_box/);
  assert.match(err.message, /aaa_extrude, zzz_sketch/);
  assert.equal(layer.size, 0);

  // The same overlay from a producer that DID declare the box is accepted, and then dies with it.
  const boxProducer: AnnotationProducer = {
    id: "routing",
    label: "Box thermal",
    inputs: ["bbb_box"],
  };
  layer.publish(doc, boxProducer, [onTheBox]);
  assert.equal(layer.read(doc, "routing")?.status, "fresh");
  const resized = updateFeature(doc, "bbb_box", {
    size: [50, 50, 10],
  } as unknown as Partial<Feature>);
  assert.equal(layer.read(resized, "routing")?.status, "stale");
});

test("a marker's topo anchor is an edge too, not only a field's faces", () => {
  const pinned = derivedMarker({
    id: "d9",
    producer: "routing",
    anchor: { type: "topo", ref: { ...face([1, 1, 0]), feature: "bbb_box" } },
    text: "a route is needed here",
  });
  assert.deepEqual(annotationFeatureRefs(pinned), ["bbb_box"]);
  assert.deepEqual(annotationFeatureRefs(crosshair("d1")), []);
});

test("editing the input feature KILLS the overlay, and names it — through a real document edit", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);
  assert.equal(layer.read(doc, "routing")?.status, "fresh");

  const edited = updateFeature(doc, "aaa_extrude", { distance: 9 } as Partial<Feature>);
  const read = layer.read(edited, "routing");
  assert.equal(read?.status, "stale");
  assert.deepEqual(read?.status === "stale" ? read.changed.changed : null, ["aaa_extrude"]);
});

test("editing an ANCESTOR of the input kills it too — 'stale' is transitive, as the graph is", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);

  const edited = updateFeature(doc, "zzz_sketch", { name: "Sketch, renamed" } as Partial<Feature>);
  const read = layer.read(edited, "routing");
  assert.equal(read?.status, "stale");
  assert.deepEqual(read?.status === "stale" ? read.changed.changed : null, ["zzz_sketch"]);
});

test("MOVING THE PLANE THE PART IS BUILT ON kills it — the stackup is not outside the closure", () => {
  // W4 puts the copper LAYER PLANES in `doc.planes` and a `pcbTrace`'s `layer.plane` is a plane id,
  // so a board-thickness or layer-z edit moves every trace on it while touching no feature's JSON.
  // A features-only digest called that fresh. Here the sketch sits on `plane_xy`; moving it moves the
  // extrude built from it.
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);
  assert.equal(layer.read(doc, "routing")?.status, "fresh");

  const moved: ThreeDDocument = {
    ...doc,
    planes: { ...doc.planes, plane_xy: { ...doc.planes.plane_xy!, origin: [0, 0, 5] } },
  };
  const read = layer.read(moved, "routing");
  assert.equal(read?.status, "stale");
  assert.deepEqual(read?.status === "stale" ? read.changed.planes : null, ["plane_xy"]);

  // A plane NOTHING in the closure is built on leaves it alone — invalidating everything is not
  // invalidation.
  const layer2 = new DerivedAnnotationLayer();
  layer2.publish(doc, ROUTING, [crosshair("d1")]);
  const other: ThreeDDocument = {
    ...doc,
    planes: { ...doc.planes, plane_yz: { ...doc.planes.plane_yz!, origin: [3, 0, 0] } },
  };
  assert.equal(layer2.read(other, "routing")?.status, "fresh");
});

test("DECLARED non-graph state — environment, dynamics, bodyMeta — is digested; undeclared is not", () => {
  // A thermal overlay is computed at one ambient temperature, one solver spec and one copper
  // conductivity. None is a feature, `inputs` refuses anything that is not one, and the first version
  // therefore made the dependency IMPOSSIBLE TO DECLARE: all three could be edited and the overlay
  // still read `fresh`.
  const doc = boardDoc();
  const thermal: AnnotationProducer = {
    id: "thermal",
    label: "Thermal",
    inputs: ["aaa_extrude"],
    reads: ["environment", "dynamics", "bodyMeta"],
  };

  const cases: [string, ThreeDDocument][] = [
    [
      "environment",
      {
        ...doc,
        environment: { ...doc.environment, dryBulbTemperatureK: 350 },
      } as unknown as ThreeDDocument,
    ],
    [
      "dynamics",
      { ...doc, dynamics: { gravity: [0, 0, -3.7] } } as unknown as unknown as ThreeDDocument,
    ],
    [
      "bodyMeta",
      {
        ...doc,
        bodyMeta: { b1: { name: "trace", material: "copper" } },
      } as unknown as unknown as ThreeDDocument,
    ],
  ];
  for (const [name, edited] of cases) {
    const layer = new DerivedAnnotationLayer();
    layer.publish(doc, thermal, [heatmap("h1", converged())]);
    const read = layer.read(edited, "thermal");
    assert.equal(read?.status, "stale", `${name} moved and the overlay stayed fresh`);
    assert.deepEqual(read?.status === "stale" ? read.changed.document : null, [name]);
  }

  // A producer that did NOT declare them is not invalidated by them: precision is half the property.
  for (const [, edited] of cases) {
    const layer = new DerivedAnnotationLayer();
    layer.publish(doc, ROUTING, [crosshair("d1")]);
    assert.equal(layer.read(edited, "routing")?.status, "fresh");
  }
});

test("deleting an input kills it, and the removal is named rather than swallowed", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);

  const read = layer.read(removeFeature(doc, "aaa_extrude"), "routing");
  assert.equal(read?.status, "stale");
  assert.deepEqual(read?.status === "stale" ? read.changed.removed : null, ["aaa_extrude"]);
});

test("an edit OUTSIDE the closure leaves it FRESH — invalidating everything is not invalidation", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);

  // The unrelated box, and the fillet that CONSUMES the input — a descendant is not a dependency.
  const a = updateFeature(doc, "bbb_box", { name: "Box, renamed" } as Partial<Feature>);
  assert.equal(layer.read(a, "routing")?.status, "fresh");
  const b = updateFeature(a, "mmm_fillet", { radius: 3 } as Partial<Feature>);
  assert.equal(layer.read(b, "routing")?.status, "fresh");
  // And a brand-new downstream feature is still not an input.
  const c = addFeature(b, box("ccc_box2"));
  assert.equal(layer.read(c, "routing")?.status, "fresh");
});

test("a parameter BOUND into the closure kills it; one bound elsewhere does not", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  const withParams: ThreeDDocument = {
    ...doc,
    parameters: {
      depth: { name: "depth", value: 5, bindings: [{ target: "aaa_extrude", field: "distance" }] },
      boxSize: { name: "boxSize", value: 10, bindings: [{ target: "bbb_box", field: "size.0" }] },
      inert: { name: "inert", value: 1 },
    },
  };
  layer.publish(withParams, ROUTING, [crosshair("d1")]);

  const elsewhere: ThreeDDocument = {
    ...withParams,
    parameters: {
      ...withParams.parameters,
      boxSize: { name: "boxSize", value: 99, bindings: [{ target: "bbb_box", field: "size.0" }] },
    },
  };
  assert.equal(layer.read(elsewhere, "routing")?.status, "fresh");

  const inside: ThreeDDocument = {
    ...withParams,
    parameters: {
      ...withParams.parameters,
      depth: { name: "depth", value: 12, bindings: [{ target: "aaa_extrude", field: "distance" }] },
    },
  };
  const read = layer.read(inside, "routing");
  assert.equal(read?.status, "stale");
  assert.deepEqual(read?.status === "stale" ? read.changed.parameters : null, ["depth"]);
});

test("RETARGETING a bound parameter kills it too, with the value untouched", () => {
  // `applyParameters` writes `p.value` into `features[b.target][b.field]` before every rebuild, so
  // `{value:5, bindings:[extrude.distance]}` and `{value:5, bindings:[extrude.taperAngle]}` are two
  // different solids from the same number. A digest over `param.value` alone left the ENTIRE binding
  // axis — retarget, retype, add a second binding — invisible.
  const doc = boardDoc();
  const withParams: ThreeDDocument = {
    ...doc,
    parameters: {
      depth: { name: "depth", value: 5, bindings: [{ target: "aaa_extrude", field: "distance" }] },
    },
  };

  const rebound: ThreeDDocument = {
    ...withParams,
    parameters: {
      depth: {
        name: "depth",
        value: 5,
        bindings: [{ target: "aaa_extrude", field: "taperAngle" }],
      },
    },
  };
  const added: ThreeDDocument = {
    ...withParams,
    parameters: {
      depth: {
        name: "depth",
        value: 5,
        bindings: [
          { target: "aaa_extrude", field: "distance" },
          { target: "aaa_extrude", field: "taperAngle" },
        ],
      },
    },
  };
  for (const [name, edited] of [
    ["retargeted", rebound],
    ["a second binding", added],
  ] as const) {
    const layer = new DerivedAnnotationLayer();
    layer.publish(withParams, ROUTING, [crosshair("d1")]);
    const read = layer.read(edited, "routing");
    assert.equal(read?.status, "stale", `${name} moved the geometry and the overlay stayed fresh`);
    assert.deepEqual(read?.status === "stale" ? read.changed.parameters : null, ["depth"]);
  }
});

test("a stale read is DURABLE — the notice survives being read, and drop() is what ends it", () => {
  // The first version DELETED the entry as it reported it, so the notice was delivered exactly once:
  // a viewport that read first got `stale`, the legend beside it got `undefined`, `readAll` returned
  // `[]`, and a React render that was discarded consumed the only copy. The module's own invariant is
  // that an overlay must not silently vanish; a one-shot notice IS that vanishing, one frame later.
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);
  const edited = updateFeature(doc, "aaa_extrude", { distance: 9 } as Partial<Feature>);

  for (const reader of ["viewport", "legend", "a third frame"]) {
    const read = layer.read(edited, "routing");
    assert.equal(read?.status, "stale", `${reader} lost the notice`);
    assert.deepEqual(read?.status === "stale" ? read.changed.changed : null, ["aaa_extrude"]);
  }
  // The ANNOTATIONS are gone the moment it died: a tombstone holds none, and `size` counts live ones.
  assert.equal(layer.size, 0);
  assert.equal("annotations" in (layer.read(edited, "routing") as object), false);
  // And it does not come back when the document is reverted: what was computed is gone.
  assert.equal(layer.read(doc, "routing")?.status, "stale");
  // Only an explicit drop ends the notice — and then the producer really is unknown.
  layer.drop("routing");
  assert.equal(layer.read(edited, "routing"), undefined);
  assert.deepEqual(layer.producers(), []);
});

test("republishing revives a dead producer, which is the only other way the notice ends", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);
  const edited = updateFeature(doc, "aaa_extrude", { distance: 9 } as Partial<Feature>);
  assert.equal(layer.read(edited, "routing")?.status, "stale");

  layer.publish(edited, ROUTING, [crosshair("d1")]);
  const read = layer.read(edited, "routing");
  assert.equal(read?.status, "fresh");
  assert.deepEqual(read?.status === "fresh" ? read.annotations.map((a) => a.id) : null, ["d1"]);
  assert.equal(layer.size, 1);
});

test("a stale read carries NO annotations — a vanished overlay must not read as 'nothing to report'", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  layer.publish(doc, ROUTING, [crosshair("d1")]);
  const read = layer.read(
    updateFeature(doc, "aaa_extrude", { distance: 9 } as Partial<Feature>),
    "routing",
  );
  assert.equal(read?.status, "stale");
  assert.equal("annotations" in (read as object), false);
});

test("readAll reads every producer against the document, and keeps reporting the dead", () => {
  const doc = boardDoc();
  const layer = new DerivedAnnotationLayer();
  const thermal: AnnotationProducer = { id: "thermal", label: "Thermal", inputs: ["bbb_box"] };
  layer.publish(doc, ROUTING, [crosshair("d1")]);
  layer.publish(doc, thermal, [heatmap("h1", converged())]);
  assert.deepEqual(
    layer.readAll(doc).map((r) => [r.producer.id, r.status]),
    [
      ["routing", "fresh"],
      ["thermal", "fresh"],
    ],
  );

  const edited = updateFeature(doc, "bbb_box", { name: "moved" } as Partial<Feature>);
  for (const pass of [1, 2]) {
    assert.deepEqual(
      layer.readAll(edited).map((r) => [r.producer.id, r.status]),
      [
        ["routing", "fresh"],
        ["thermal", "stale"],
      ],
      `pass ${pass}: the dead producer stopped reporting`,
    );
  }
  assert.deepEqual(
    layer.producers().map((p) => p.id),
    ["routing", "thermal"],
  );
  assert.equal(layer.size, 1);
});

test("digestDelta names additions, removals, edits and parameters separately", () => {
  const doc = boardDoc();
  const before = producerDigest(doc, ROUTING);
  assert.equal(digestIsEmpty(digestDelta(before, producerDigest(doc, ROUTING))), true);

  // Give the extrude a second profile so its closure GAINS the box: an added closure member.
  const wider = updateFeature(doc, "aaa_extrude", {
    profiles: [{ sketch: "zzz_sketch" }],
    consumes: ["bbb_box"],
  } as unknown as Partial<Feature>);
  const delta = digestDelta(before, producerDigest(wider, ROUTING));
  assert.deepEqual(delta.added, ["bbb_box"]);
  assert.deepEqual(delta.changed, ["aaa_extrude"]);
  assert.deepEqual(delta.removed, []);
  assert.deepEqual(delta.planes, []);
  assert.deepEqual(delta.document, []);
});

// ── 3. A SURFACE-FIELD ANCHOR ───────────────────────────────────────────────────────────────────

test("a field whose sample count contradicts its declared layout is REFUSED, with both numbers", () => {
  const err = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face(), face([1, 0, 0]), face([2, 0, 0])],
      sampling: { kind: "perFace" },
      values: [1, 2],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.equal(err.name, "SurfaceFieldError");
  assert.match(err.message, /3 sample/);
  assert.match(err.message, /2 were given/);
});

test("a uvGrid that names a face it does not have, or a lattice below 1x1, is REFUSED", () => {
  const bad = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face()],
      sampling: {
        kind: "uvGrid",
        face: 3,
        nu: 2,
        nv: 2,
        corners: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
        ],
      },
      values: [1, 2, 3, 4],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(bad.message, /face index 3/);
  const degenerate = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face()],
      sampling: {
        kind: "uvGrid",
        face: 0,
        nu: 0,
        nv: 2,
        corners: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
        ],
      },
      values: [],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(degenerate.message, /nu >= 1/);
});

test("A FIELD WITH NO SAMPLES IS REFUSED — an empty range is a legend of nothing", () => {
  // `{kind:"scatter", at: []}` with `values: []` passed the cardinality check (0 === 0) and produced a
  // field whose `fieldRange` was `{min: Infinity, max: -Infinity}`.
  const err = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face()],
      sampling: { kind: "scatter", at: [] },
      values: [],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.equal(err.name, "SurfaceFieldError");
  assert.match(err.message, /no samples/);
});

test("A NON-FINITE SAMPLE IS REFUSED — a diverged solve must not render as a constant field", () => {
  // NaN normalises to `t = 0` through the same branch that makes a genuine constant field 0, so an
  // all-NaN field and a real uniform one were the same picture with no warning between them.
  for (const bad of [NaN, Infinity, -Infinity]) {
    const err = caught<SurfaceFieldError>(() =>
      surfaceField({
        faces: [face(), face([1, 0, 0])],
        sampling: { kind: "perFace" },
        values: [300, bad],
        quantity: { name: "temperature", unit: "K" },
      }),
    );
    assert.equal(err.name, "SurfaceFieldError");
    assert.match(err.message, /Sample 1 of this temperature field/);
  }
  // And the half that hides best: ONE bad sample among healthy ones. `[300, NaN]` used to give
  // range {300,300} and t = [0,0], drawing the broken face in the same colour as the good one.
  const err = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face(), face([1, 0, 0])],
      sampling: { kind: "perFace" },
      values: [NaN, NaN],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(err.message, /Sample 0/);
});

test("L4 — a uvGrid must span the face it NAMES, not four numbers beside it", () => {
  // `sampling.face` was a declared reference that constrained nothing past its bounds check: a lattice
  // could name a face at the origin and put itself a kilometre away on non-planar corners, and the
  // samples were positioned purely from `corners` (`surfaceFieldSamples` never reads `face`).
  const away = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face([0, 0, 0])],
      sampling: {
        kind: "uvGrid",
        face: 0,
        nu: 3,
        nv: 3,
        corners: [
          [1000, 0, 0],
          [1000, 0, 500],
          [0, 1000, -700],
          [-3000, 4, 9],
        ],
      },
      values: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(away.message, /off the\s+plane of face 0|off the plane of face 0/);

  // A geometrically degenerate lattice — four coincident corners — puts every sample on one point.
  const collapsed = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face([0, 0, 0])],
      sampling: {
        kind: "uvGrid",
        face: 0,
        nu: 3,
        nv: 3,
        corners: [
          [7, 7, 0],
          [7, 7, 0],
          [7, 7, 0],
          [7, 7, 0],
        ],
      },
      values: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(collapsed.message, /degenerate/);

  // Collinear corners are degenerate too: a lattice with no second direction is a line, not a patch.
  const collinear = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face([0, 0, 0])],
      sampling: {
        kind: "uvGrid",
        face: 0,
        nu: 2,
        nv: 2,
        corners: [
          [0, 0, 0],
          [2, 0, 0],
          [4, 0, 0],
          [6, 0, 0],
        ],
      },
      values: [1, 2, 3, 4],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(collinear.message, /degenerate/);
});

test("L4 — a scatter sample must lie on a face the field NAMES", () => {
  const err = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [face([0, 0, 0])],
      sampling: {
        kind: "scatter",
        at: [
          [1, 1, 0],
          [999, 999, 999],
        ],
      },
      values: [300, 400],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.equal(err.name, "SurfaceFieldError");
  assert.match(err.message, /Scatter position 1/);
  assert.match(err.message, /plane of none/);

  // A face that does not say WHERE IT IS cannot hold a field at all — the check would be vacuous.
  const noNormal = caught<SurfaceFieldError>(() =>
    surfaceField({
      faces: [{ kind: "face", signature: { point: [0, 0, 0] } }],
      sampling: { kind: "perFace" },
      values: [300],
      quantity: { name: "temperature", unit: "K" },
    }),
  );
  assert.match(noNormal.message, /declares no normal/);
});

test("sampleCount is the declared layout's own arithmetic", () => {
  const faces = [face(), face([1, 0, 0])];
  assert.equal(sampleCount({ kind: "perFace" }, faces), 2);
  assert.equal(
    sampleCount(
      {
        kind: "scatter",
        at: [
          [0, 0, 0],
          [1, 1, 1],
          [2, 2, 2],
        ],
      },
      faces,
    ),
    3,
  );
  assert.equal(
    sampleCount(
      {
        kind: "uvGrid",
        face: 0,
        nu: 4,
        nv: 3,
        corners: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
        ],
      },
      faces,
    ),
    12,
  );
});

test("a perFace field samples at the faces' own signature points", () => {
  const field = surfaceField({
    faces: [face([0, 0, 0]), face([10, 0, 0])],
    sampling: { kind: "perFace" },
    values: [300, 400],
    quantity: { name: "temperature", unit: "K" },
  });
  assert.deepEqual(fieldRange(field), { min: 300, max: 400 });
  assert.deepEqual(
    surfaceFieldSamples(field).map((s) => [s.at, s.value, s.t]),
    [
      [[0, 0, 0], 300, 0],
      [[10, 0, 0], 400, 1],
    ],
  );
});

test("a SCATTER field renders at the positions it declared — each one, in order", () => {
  // The third of the three sampling kinds, and the one no test touched: a mutation that emitted every
  // scatter sample at `faces[0].signature.point` SURVIVED the whole suite, so a heatmap declared as
  // explicit world positions could be drawn entirely at one corner with everything green.
  //
  // The positions are asymmetric and their pairing with the values is deliberate: a `map` that
  // dropped the index, reversed the array, or read `field.faces` instead of `sampling.at` gives a
  // visibly different answer from all three assertions below.
  const at: [number, number, number][] = [
    [3, 0, 0],
    [0, 7, 0],
    [-2, -5, 0],
  ];
  const field = surfaceField({
    faces: [face([0, 0, 0]), face([100, 0, 0])],
    sampling: { kind: "scatter", at },
    values: [310, 290, 300],
    quantity: { name: "temperature", unit: "K" },
  });
  const samples = surfaceFieldSamples(field);
  assert.deepEqual(
    samples.map((s) => s.at),
    at,
  );
  assert.deepEqual(
    samples.map((s) => s.value),
    [310, 290, 300],
  );
  // Range 290..310, so t is (v - 290) / 20 — arithmetic, not whatever this code emits.
  assert.deepEqual(
    samples.map((s) => s.t),
    [1, 0, 0.5],
  );
});

test("a uvGrid lattice lands on the closed form, not on whatever this code emits", () => {
  // A bilinear patch over the rectangle [0,2] x [0,4] in z=0 IS the affine map (u,v) -> (2u, 4v, 0),
  // so every lattice point is arithmetic rather than something read off this implementation.
  //
  // The lattice is 3x2 ON PURPOSE. A square one cannot tell row-major from column-major, and cannot
  // tell `nu` from `nv` — the two mistakes most available here — so a square fixture would leave both
  // unguarded while looking thorough.
  const field = surfaceField({
    faces: [face()],
    sampling: {
      kind: "uvGrid",
      face: 0,
      nu: 3,
      nv: 2,
      corners: [
        [0, 0, 0],
        [2, 0, 0],
        [0, 4, 0],
        [2, 4, 0],
      ],
    },
    values: [0, 1, 2, 3, 4, 5],
    quantity: { name: "current density", unit: "A/m^2" },
  });
  const samples = surfaceFieldSamples(field);
  assert.equal(samples.length, 6);
  // u in {0, 0.5, 1} runs FASTEST (x = 0,1,2); v in {0, 1} is the outer index (y = 0 then 4).
  assert.deepEqual(
    samples.map((s) => s.at),
    [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
      [0, 4, 0],
      [1, 4, 0],
      [2, 4, 0],
    ],
  );
  // t is the position in the field's own range: 0..5 normalizes to k/5.
  assert.deepEqual(
    samples.map((s) => s.t),
    [0, 1 / 5, 2 / 5, 3 / 5, 4 / 5, 1],
  );
});

test("a single-column lattice is still positioned, not divided by zero", () => {
  // nu = 1 makes the u denominator zero. The sample sits at u = 0 — the corner it was declared from —
  // rather than at NaN, which would render as a hole in the middle of a heatmap.
  const field = surfaceField({
    faces: [face()],
    sampling: {
      kind: "uvGrid",
      face: 0,
      nu: 1,
      nv: 3,
      corners: [
        [0, 0, 0],
        [2, 0, 0],
        [0, 4, 0],
        [2, 4, 0],
      ],
    },
    values: [1, 2, 3],
    quantity: { name: "temperature", unit: "K" },
  });
  assert.deepEqual(
    surfaceFieldSamples(field).map((s) => s.at),
    [
      [0, 0, 0],
      [0, 2, 0],
      [0, 4, 0],
    ],
  );
});

test("a constant field normalizes to 0 everywhere — never NaN, which would render as a hole", () => {
  const field = surfaceField({
    faces: [face(), face([1, 0, 0])],
    sampling: { kind: "perFace" },
    values: [310, 310],
    quantity: { name: "temperature", unit: "K" },
  });
  assert.deepEqual(
    surfaceFieldSamples(field).map((s) => s.t),
    [0, 0],
  );
});

test("a point-anchored consumer does not silently render a field as a point", () => {
  const marker = crosshair("d1", [1, 2, 3]);
  const overlay = heatmap("h1", converged());

  assert.deepEqual(derivedAnchorPoint(marker), [1, 2, 3]);
  assert.equal(derivedAnchorPoint(overlay), null);

  assert.deepEqual(requirePointAnchor(marker), [1, 2, 3]);
  const err = caught<DerivedAnchorError>(() => requirePointAnchor(overlay));
  assert.equal(err.name, "DerivedAnchorError");
  assert.match(err.message, /temperature/);
  assert.match(err.message, /no single point/);

  assert.equal(derivedAnchor(marker).kind, "anchor");
  assert.equal(derivedAnchor(overlay).kind, "surfaceField");
});

// ── 4. A DEGRADATION THAT IS NOT REPORTED IS A LIE ──────────────────────────────────────────────

test("an overlay from a non-converged solve SAYS SO", () => {
  const overlay = heatmap("h1", nonConverged());
  assert.equal(overlay.provenance.kind, "solved");
  assert.equal(overlay.provenance.kind === "solved" && overlay.provenance.converged, false);
  assert.equal(derivedTrust(overlay), "unreliable");
  assert.ok(derivedWarnings(overlay).some((w) => /did not converge/.test(w)));
  // The solver's own detail — the residual and the tolerance — reaches the legend verbatim.
  assert.ok(derivedWarnings(overlay).some((w) => /residual 4\.2e-2/.test(w)));
});

test("an overlay from a converged solve claims nothing more than that", () => {
  const overlay = heatmap("h1", converged());
  assert.equal(overlay.provenance.kind === "solved" && overlay.provenance.converged, true);
  assert.deepEqual(derivedWarnings(overlay), []);
  assert.equal(derivedTrust(overlay), "trusted");
  assert.equal(overlay.severity, "info");
});

test("convergence is read off the report's closed vocabulary, not asserted by a caller", () => {
  assert.equal(stepReportConverged(converged()), true);
  assert.equal(stepReportConverged(nonConverged()), false);
  const prov = provenanceFromStepReport(nonConverged());
  assert.deepEqual(prov, {
    kind: "solved",
    converged: false,
    requested: 0.01,
    advanced: 0.01,
    deterministic: true,
  });
});

test("A REPORT IN WHICH NO SOLVER RAN IS REFUSED — nothing ran, so there is no solve to be OF", () => {
  // `emptyStepReport(dt)` has `solvers: []` and no degradations, so every convergence question it was
  // asked came back clean: `converged: true`, `derivedTrust` `trusted`. A solve that never happened
  // claimed convergence, which is the plausible-wrong-answer class with the volume turned all the way
  // down.
  const err = caught<DerivedProvenanceError>(() => provenanceFromStepReport(emptyStepReport(0.01)));
  assert.equal(err.name, "DerivedProvenanceError");
  assert.match(err.message, /names no solver/);
  assert.throws(() => heatmap("h1", emptyStepReport(0.01)), /names no solver/);
});

test("a clamped step is a degradation the overlay carries, with both numbers", () => {
  const r = emptyStepReport(0.02);
  r.advanced = 0.005;
  r.solvers = ["rigid"];
  r.degradations.push({
    code: "step-clamped",
    detail: "requested 0.02s, advanced 0.005s",
    severity: "clamped",
  });
  const overlay = heatmap("h1", r);
  const warnings = derivedWarnings(overlay);
  assert.ok(warnings.some((w) => /advanced 0\.005s of the 0\.02s asked for/.test(w)));
  assert.ok(warnings.some((w) => /step-clamped/.test(w)));
  assert.equal(derivedTrust(overlay), "degraded");
});

test("SEVERITY AND TRUST ARE ONE DERIVATION — the badge cannot be quieter than the record", () => {
  // They were two derivations and they disagreed. `derivedFromStepReport` defaulted `severity` to
  // `info` for any CONVERGED solve, while `derivedTrust` returned `unreliable` for any `dropped` or
  // `refused` degradation — so an overlay whose stage was REFUSED (nothing ran) carried
  // `severity: "info"`, and `severity` is the field a viewer badges by.
  const dropped = converged();
  dropped.degradations.push({
    code: "contact-dropped",
    detail: "1 contact not resolved",
    severity: "dropped",
  });
  const overlay = heatmap("h1", dropped);
  assert.equal(derivedTrust(overlay), "unreliable");
  assert.equal(overlay.severity, "error");

  const refused = converged();
  refused.degradations.push({
    code: "stage-skipped",
    detail: "no kernel for this stage",
    severity: "refused",
  });
  assert.equal(derivedTrust(heatmap("h2", refused)), "unreliable");
  assert.equal(heatmap("h2", refused).severity, "error");

  // A producer may RAISE its own severity and may never lower it below the floor its trust implies.
  const quiet = derivedFromStepReport({
    id: "h3",
    producer: "thermal",
    field: surfaceField({
      faces: [face()],
      sampling: { kind: "perFace" },
      values: [300],
      quantity: { name: "temperature", unit: "K" },
    }),
    report: nonConverged(),
    severity: "info",
  });
  assert.equal(quiet.severity, "error");

  const loud = derivedMarker({
    id: "d1",
    producer: "routing",
    anchor: { type: "point", at: [0, 0, 0] },
    text: "a route is needed here",
    severity: "error",
  });
  assert.equal(derivedTrust(loud), "trusted");
  assert.equal(loud.severity, "error");

  // A clamped step is `degraded`, so its floor is `warning` rather than `error`.
  const clamped = converged();
  clamped.advanced = 0.005;
  clamped.degradations.push({ code: "step-clamped", detail: "clamped", severity: "clamped" });
  assert.equal(heatmap("h4", clamped).severity, "warning");
});

test("a dropped contact makes an overlay unreliable even when the solve converged", () => {
  const r = converged();
  r.degradations.push({
    code: "contact-dropped",
    detail: "1 contact not resolved",
    severity: "dropped",
  });
  assert.equal(derivedTrust(heatmap("h1", r)), "unreliable");
});

test("a non-deterministic run says so, because two runs of it will not agree", () => {
  const r = converged();
  r.deterministic = false;
  assert.ok(derivedWarnings(heatmap("h1", r)).some((w) => /non-deterministic/.test(w)));
});

test("a computed marker has nothing to converge and does not pretend otherwise", () => {
  const marker = crosshair("d1");
  assert.deepEqual(marker.provenance, { kind: "computed" });
  assert.deepEqual(derivedWarnings(marker), []);
  assert.equal(derivedTrust(marker), "trusted");
  assert.equal(marker.severity, "warning");
});
