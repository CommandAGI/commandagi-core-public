/**
 * `planarDragCommit` — the whole of what a component drag commits, in ONE function.
 *
 * Both halves already existed and every caller spelled them out itself: the editor store's
 * `dragComponentInPlaneBy` wrote `planarDragBy` then `projectPadPins`, and EDA's 3D board tab was
 * about to write the identical pair a package away. This is the composition, and what the tests below
 * anchor is that the composition still walks the whole chain rather than half of it:
 *
 *     world delta → mate (u, v, θ) → placement → pad (u,v) → pinned sketch point → route
 *
 * Every expected number is a closed form off the DECLARED footprint. The fixture is deliberately the
 * same shape `pcb-mode.test.ts` uses — an 0805 whose pads are at ±1 mm about its own origin — so the
 * two files' numbers are comparable, and the route's `45` rule turns a pure-axial run into its own
 * length with no diagonal term.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument } from "./document";
import { documentPads, padId } from "./terminals";
import { emptySketch, type Sketch, type SketchPoint } from "./sketch/types";
import { COPPER_CONDUCTIVITY_S_PER_M, traceConductorPlan } from "./conductor";
import { planarDragCommit, projectPadPins } from "./pad-projection";
import { addPlanarMate, applyPlanarMates, planarDragBy, unheldComponents } from "./planar-mate";
import type {
  CopperLayerRef,
  DatumPlane,
  ExternalPartRef,
  PcbTraceFeature,
  SketchFeature,
  ThreeDDocument,
} from "./types";
import type { Id } from "./ids";

const F_CU: CopperLayerRef = { name: "F.Cu", plane: "plane_fcu" };
const R1_PAD1 = padId("r1", "F.Cu", "1");
const PLANE: DatumPlane = {
  id: "plane_fcu",
  name: "F.Cu",
  origin: [0, 0, 1.6],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

function sketchWith(points: Record<Id, [number, number]>): Sketch {
  const sketch = emptySketch();
  for (const [id, [x, y]] of Object.entries(points)) {
    sketch.points[id] = { id, x, y } as SketchPoint;
    sketch.pointOrder.push(id);
  }
  return sketch;
}

/** R1 held on F.Cu at (10, 0), one trace from its pad 1 to a fixed point at u = 30. */
function board(): ThreeDDocument {
  let doc = newDocument("board");
  doc = { ...doc, planes: { ...doc.planes, plane_fcu: PLANE } };

  const r1: ExternalPartRef = {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      libId: "Resistor_SMD:R_0805_2012Metric",
      layers: [F_CU],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
    },
    operation: "new",
  };
  const traceSketch: SketchFeature = {
    id: "s_t1",
    name: "s_t1",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch: sketchWith({ a: [9, 0], b: [30, 0] }),
  };
  const trace: PcbTraceFeature = {
    id: "t1",
    name: "Trace1",
    type: "pcbTrace",
    path: { sketch: "s_t1", points: ["a", "b"] },
    layer: F_CU,
    rule: "45",
    width: 0.25,
    conductor: {
      conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
      finishedThicknessMm: 0.035,
      dielectricEpsR: 4.4,
    },
    operation: "new",
  };
  // R2 is placed and NOT mated — the "free component" arm of the refusal, which is a different
  // sentence from "that feature is not a placed component at all".
  const r2: ExternalPartRef = { ...r1, id: "r2", name: "R2" };
  for (const feature of [r1, r2, traceSketch, trace]) doc = addFeature(doc, feature as never);
  doc = addPlanarMate(doc, { id: "pm_r1", component: "r1", plane: "plane_fcu", u: 10, v: 0 });
  const sketch = doc.features.s_t1 as SketchFeature;
  return {
    ...doc,
    features: {
      ...doc.features,
      s_t1: {
        ...sketch,
        sketch: {
          ...sketch.sketch,
          points: {
            ...sketch.sketch.points,
            a: {
              ...sketch.sketch.points.a!,
              pin: { target: { kind: "pad", pad: R1_PAD1, producer: "r1" }, anchor: "center" },
            },
          },
        },
      },
    },
  };
}

const traceLength = (doc: ThreeDDocument): number => {
  const plan = traceConductorPlan(doc, doc.features.t1 as PcbTraceFeature);
  assert.ok(!("kind" in plan), `plan refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) throw new Error("unreachable");
  return plan.lengthMm;
};

test("ONE COMMIT walks the whole chain: mate → placement → pad → pinned point → route", () => {
  const before = board();
  assert.equal(traceLength(before), 21); // 30 − 9

  // A world delta of +4 mm in u, taken in the plane (its normal component is zero).
  const committed = planarDragCommit(before, "r1", { translation: [4, 0, 0] });

  assert.equal(committed.mate.u, 14); // 10 + 4
  assert.equal(committed.mate.v, 0);
  assert.ok(Math.abs(committed.residual.offPlaneMm) < 1e-12);

  const r1 = committed.doc.features.r1 as ExternalPartRef;
  assert.deepEqual(r1.placement.position, [14, 0, 1.6]);
  const pad1 = documentPads(committed.doc).find((pad) => pad.id === R1_PAD1);
  assert.deepEqual(pad1?.at, [13, 0]); // 14 − 1

  // …and the pinned endpoint followed IN THE SAME COMMIT, which is the half a caller that forgot
  // `projectPadPins` would silently drop.
  assert.equal(committed.moved.length, 1);
  assert.deepEqual(committed.moved[0]!.from, [9, 0]);
  assert.deepEqual(committed.moved[0]!.to, [13, 0]);
  assert.deepEqual(committed.lost, []);
  assert.equal(traceLength(committed.doc), 17); // 30 − 13
});

test("IT IS THE COMPOSITION, not a second derivation — byte-for-byte with its two halves", () => {
  const doc = board();
  const composed = planarDragCommit(doc, "r1", { translation: [4, 0, 0] });
  const byHand = projectPadPins(planarDragBy(doc, "r1", { translation: [4, 0, 0] }).doc);
  assert.deepEqual(composed.doc, byHand.doc);
  assert.deepEqual(composed.moved, byHand.moved);
});

/**
 * THE MUST-FAIL CONTROL, and it is the brief's own: "write a 2D position the mate does not hold →
 * the component snaps back and a test catches it."
 *
 * The gesture that looks like it works is writing `feature.placement` — which is what
 * `store.movePartLive` did before it was routed through the door. The write lands, the document reads
 * correctly, and then the very next rebuild re-derives the pose from (u, v, θ) and the part is back
 * where it started. `unheldComponents` names it BEFORE that happens, and the pads never moved at all.
 */
test("A 2D POSITION THE MATE DOES NOT HOLD SNAPS BACK, and is named before it does", () => {
  const doc = board();
  const r1 = doc.features.r1 as ExternalPartRef;
  const behindTheMate: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      r1: { ...r1, placement: { ...r1.placement, position: [14, 0, 1.6] } },
    },
  };

  // It is named, by component and by kind, with the sentence saying what disagrees.
  const unheld = unheldComponents(behindTheMate);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.component, "r1");
  assert.equal(unheld[0]!.kind, "placement-disagrees");

  // And the rebuild puts it back: the placement returns to the mate's (10, 0), not to the 14 written.
  const rebuilt = applyPlanarMates(behindTheMate);
  assert.deepEqual((rebuilt.features.r1 as ExternalPartRef).placement.position, [10, 0, 1.6]);
  assert.deepEqual(unheldComponents(rebuilt), []);

  // THE PADS FOLLOW THE STRAY WRITE TOO, and then come back with it — measured here rather than
  // assumed. `documentPads` derives a pad from `feature.placement`, so a placement written behind the
  // mate's back moves the copper as well as the model: the picture is entirely convincing right up
  // until the rebuild, which is precisely what makes this the control the brief asks for. (`kind:
  // "body-transform"` is the OTHER shape, where the body moves and the pads do not.)
  assert.deepEqual(documentPads(behindTheMate).find((pad) => pad.id === R1_PAD1)?.at, [13, 0]);
  assert.deepEqual(documentPads(rebuilt).find((pad) => pad.id === R1_PAD1)?.at, [9, 0]);

  // POSITIVE CONTROL — the SAME 4 mm move through the door survives the same rebuild.
  const committed = planarDragCommit(doc, "r1", { translation: [4, 0, 0] });
  assert.deepEqual(unheldComponents(committed.doc), []);
  assert.deepEqual(
    (applyPlanarMates(committed.doc).features.r1 as ExternalPartRef).placement.position,
    [14, 0, 1.6],
  );
});

test("an unmated component and a non-component are refused by DIFFERENT sentences", () => {
  const doc = board();
  // A placed part nobody constrained: there is no plane to drag it in, and the refusal says so
  // rather than falling back to writing its placement.
  assert.throws(
    () => planarDragCommit(doc, "r2", { translation: [1, 0, 0] }),
    /not held by a planar assembly constraint, so there is no plane to drag it in/,
  );
  // A sketch is not a placed component at all — a different failure and a different sentence, which
  // is the point of naming what failed instead of returning null from both.
  assert.throws(
    () => planarDragCommit(doc, "s_t1", { translation: [1, 0, 0] }),
    /is a "sketch", not a placed component/,
  );
});
