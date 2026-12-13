// W16 WIDENED `PlaneRef` WITH A THIRD KIND, AND THIS IS THE SWEEP OF EVERYTHING THAT READS ONE.
//
// Adding `{type:"unwrap"}` beside `{type:"datum"}` and `{type:"face"}` is a SILENT widening: every
// `=== "datum" ? … : …` in the tree keeps compiling and starts lying. Two resolvers were caught when
// the kind landed (`resolvePlaneFrame` and `documentPlaneFrame`, which read `ref.ref?.signature` —
// `undefined` for an unwrap — and answered anyway); `conductor.ts`'s refusal was NOT, and told the
// author their unwrap-mounted sketch was drawn on "a model face". A refusal that names the wrong
// thing is worse than no refusal, because it sends the reader somewhere else to look.
//
// The compiler cannot catch a ternary on a discriminant. It CAN catch a switch, which is why the fix
// was a switch — and this file is the behavioural half, so the next widening fails a test as well as
// (eventually) a build.

import { strict as assert } from "node:assert";
import test from "node:test";
import { COPPER_CONDUCTIVITY_S_PER_M, traceConductorPlan } from "../conductor";
import type { ConductorElectrical } from "../materials";
import type { Feature, PcbTraceFeature, ThreeDDocument } from "../types";
import { emptySketch, type Sketch } from "../sketch/types";
import { bevelAtlas } from "./fixtures";

const COPPER: ConductorElectrical = {
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};

/**
 * Two REAL points on the run.
 *
 * They were `emptySketch()` when this file was written, which was harmless while the plane check ran
 * first and became a silent pass-through the moment the order changed: an unwrap-mounted run now
 * LIFTS, so the points are read, and a run with no points refuses `path-point-missing` before any of
 * the sentences this file is about is ever produced. A fixture that cannot reach the code under test
 * is a green tick meaning "not examined".
 */
function twoPoints(): Sketch {
  const sketch = emptySketch();
  sketch.points.p0 = { id: "p0", x: -15, y: 10 } as never;
  sketch.points.p1 = { id: "p1", x: -10, y: 10 } as never;
  sketch.pointOrder.push("p0", "p1");
  return sketch;
}

function traceOnSketchPlane(sketchPlane: Feature): { doc: ThreeDDocument; trace: PcbTraceFeature } {
  const trace: PcbTraceFeature = {
    id: "t1",
    type: "pcbTrace",
    name: "run",
    path: { sketch: "sk", points: ["p0", "p1"] },
    layer: { name: "F.Cu", plane: "plane_fcu" },
    rule: "any",
    width: 0.3,
    conductor: COPPER,
    operation: "add",
  } as PcbTraceFeature;
  const doc = {
    features: { sk: sketchPlane, t1: trace },
    order: ["sk", "t1"],
  } as unknown as ThreeDDocument;
  return { doc, trace };
}

test("a sketch on an UNWRAP plane is refused by NAME, not called 'a model face'", () => {
  const atlas = bevelAtlas();
  const sketch = {
    id: "sk",
    type: "sketch",
    name: "trace",
    plane: { type: "unwrap", domain: atlas },
    sketch: twoPoints(),
  } as Feature;
  const { doc, trace } = traceOnSketchPlane(sketch);
  const plan = traceConductorPlan(doc, trace);
  // W5 CHANGED WHAT IS BEING REFUSED, AND THE CHANGE IS THE POINT. An unwrap-mounted run is no
  // longer refused for being unwrapped — that is clause 4, and a conductor on a curved surface goes
  // through this very function. What is refused is the DISAGREEMENT this fixture still carries: a
  // conductor whose sketch is on an atlas AND whose copper layer also names a datum plane. The
  // sentence is what this file guards, and it still names the atlas rather than "a model face".
  assert.ok("kind" in plan, "two accounts of one surface disagree, so this must refuse");
  assert.equal("kind" in plan && plan.code, "layer-plane-on-an-unwrapped-surface");
  const message = "kind" in plan ? plan.detail : "";
  assert.match(message, /UNWRAPPED sketch plane "unwrap_bevel"/);
  assert.match(message, /atlas of 5 flattened face\(s\)/);
  assert.doesNotMatch(message, /a model face/, "that is the OTHER kind, and this is not it");
});

test("a sketch on a model FACE still says so — the sweep did not rename the kind it already had", () => {
  const sketch = {
    id: "sk",
    type: "sketch",
    name: "trace",
    plane: {
      type: "face",
      ref: { feature: "extrude1", kind: "face", signature: { point: [0, 0, 0], normal: [0, 0, 1] } },
    },
    sketch: twoPoints(),
  } as Feature;
  const { doc, trace } = traceOnSketchPlane(sketch);
  const plan = traceConductorPlan(doc, trace);
  assert.equal("kind" in plan && plan.code, "sketch-not-on-its-layer-plane");
  assert.match("kind" in plan ? plan.detail : "", /drawn on a model face/);
});

test("a sketch on the WRONG DATUM plane names that plane, which is the case that always worked", () => {
  const sketch = {
    id: "sk",
    type: "sketch",
    name: "trace",
    plane: { type: "datum", plane: "plane_bcu" },
    sketch: twoPoints(),
  } as Feature;
  const { doc, trace } = traceOnSketchPlane(sketch);
  const plan = traceConductorPlan(doc, trace);
  assert.match("kind" in plan ? plan.detail : "", /datum plane "plane_bcu"/);
});
