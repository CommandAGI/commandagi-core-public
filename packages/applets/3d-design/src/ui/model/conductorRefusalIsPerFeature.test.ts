/**
 * A CONDUCTOR'S REFUSAL IS RECORDED AGAINST ITS OWN FEATURE. IT DOES NOT ABORT THE REBUILD.
 *
 * An adversarial pass read `rebuild.ts`'s Band-④ arm — `conductorPlan`, then `buildTraceSolid`, both
 * called without a local `try` — and concluded that "a trace drawn on an unwrapped surface aborts the
 * rebuild rather than producing a body". Measured here, it does not: `rebuild` evaluates every
 * feature inside a `try/catch` that writes `errors[fid]` (`rebuild.ts`'s evaluation loop), which is
 * the channel the whole file uses to say "this one feature could not be built, and here is why". A
 * throw in the conductor arm is a per-feature error exactly like a missing fillet face.
 *
 * The distinction is not pedantic. "Aborts the rebuild" means one bad conductor takes the other forty
 * features down; "records an error" means the board still builds and one trace is reported. Only the
 * second is true, and the tests below fail if it stops being.
 *
 * ── AND THE UNWRAP CASE NOW BUILDS, WHICH IS WHAT W6 CHANGED ────────────────────────────────────
 *
 * This file used to record the opposite, measured and correct at the time: a trace on an unwrapped
 * surface never reached `buildTraceSolid` in production, because the SKETCH refused first —
 * `resolvePlaneFrame` has no origin, normal or x-axis for an atlas of curved charts — and the
 * conductor's arm reported `sketch … did not evaluate` two stages before the geometry it was about.
 * Clause 4 was left NOT MET rather than papered over.
 *
 * W6 removed BOTH obstacles, and neither by adding a case. `SolvedSketchInfo.frame` became
 * `SolvedSketchInfo.mount` (a plane's frame OR an atlas — PlaneGCS always worked in an abstract 2D
 * domain, so the solve was never what stood in the way), and `buildTraceSolid` stopped taking a frame
 * at all: the plan carries the SURFACES its copper lies on, one for a datum plane and several for a
 * moulded corner. So the test below is the same document as before and now asserts a BODY.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";
import { barrelAtlas, BARREL_RADIUS } from "@commandagi/3d-core/unwrap";
import type {
  MoleculeFeature,
  PcbTraceFeature,
  SketchFeature,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import { rebuild } from "./rebuild";

function sketchWith(points: Record<string, [number, number]>): Sketch {
  const s = emptySketch();
  for (const [id, [x, y]] of Object.entries(points)) {
    s.points[id] = { id, x, y } as (typeof s.points)[string];
    s.pointOrder.push(id);
  }
  return s;
}

/** A viewport-native feature that needs no kernel — the "other forty features" of the claim. */
const WATER: MoleculeFeature = {
  id: "m_water",
  name: "Water",
  type: "molecule",
  positions: [0, 0, 0, 0.96, 0, 0, -0.24, 0.93, 0],
  elements: [8, 1, 1],
  bonds: [0, 1, 0, 2],
};

/** A run drawn in a barrel's unwrapped domain: a half wrap at height 15 mm. */
function barrelRun(): ThreeDDocument {
  const circumference = 2 * Math.PI * BARREL_RADIUS;
  let doc = newDocument("conformal");
  doc = addFeature(doc, {
    id: "s_mid",
    name: "s_mid",
    type: "sketch",
    plane: { type: "unwrap", domain: barrelAtlas() },
    sketch: sketchWith({ p0: [0, 15], p1: [circumference / 2, 15] }),
  } as SketchFeature);
  doc = addFeature(doc, {
    id: "t_mid",
    name: "conformal run",
    type: "pcbTrace",
    path: { sketch: "s_mid", points: ["p0", "p1"] },
    layer: { name: "Surface.Cu" },
    rule: "any",
    width: 0.3,
    conductor: { conductivitySPerM: 5.8e7, finishedThicknessMm: 0.035, dielectricEpsR: 4.4 },
    operation: "new",
  } as PcbTraceFeature);
  return addFeature(doc, WATER);
}

/**
 * A solver stub that solves to exactly what it was given — an UNCONSTRAINED sketch's answer.
 *
 * It hands the same coordinates back rather than `null`, because writing the solve back is what the
 * conductor's own points are read from afterwards: a stub that forgot them would produce a run at
 * (0,0) and the test would be about the stub.
 */
function gcs() {
  const points = new Map<number, { x: number; y: number }>();
  let next = 1;
  return {
    createGroup: () => ({}),
    addPoint2d: (_g: unknown, x: number, y: number) => {
      const h = next++;
      points.set(h, { x, y });
      return h;
    },
    addLine2d: () => next++,
    addCircle2d: () => next++,
    addArc2d: () => next++,
    solve: () => ({ status: "ok", dof: 0, conflicting: [], redundant: [] }),
    freeGroup: () => {},
    destroyGroup: () => {},
    getPoint2d: (h: number) => points.get(h) ?? null,
  } as never;
}

/** A kernel that builds nothing and records the surface every patch was built on. */
function recordingKernel() {
  const patches: string[] = [];
  let next = 1;
  const occ = {
    makeSurfacePatch: (surface: { kind: string }) => (patches.push(surface.kind), next++),
    thicken: () => next++,
    fuse: () => next++,
    cut: () => next++,
    makeCylinder: () => next++,
    mesh: () => ({
      positions: new Float32Array(),
      normals: new Float32Array(),
      indices: new Uint32Array(),
    }),
  } as never;
  return { kernel: { occ, gcs: gcs() } as never, patches };
}

test("W6 — a CURVED run REBUILDS, and its patch is on the barrel rather than on a plane near it", () => {
  const { kernel, patches } = recordingKernel();
  const result = rebuild(barrelRun(), kernel);

  // THE CLAIM W5 COULD NOT MAKE: a body, from the production rebuild, for a conductor on a curved
  // surface. One body and no body are different results, and this used to be no body.
  assert.deepEqual(result.errors, {}, `the curved run built without a per-feature error`);
  assert.equal(result.bodies.length, 1, "ONE body");
  assert.deepEqual(patches, ["cylinder"], "built ON the barrel, not on a plane somewhere near it");

  // And the rest of the document still builds — the original claim of this file, unchanged.
  assert.equal(result.extras.length, 1);
  assert.equal(result.extras[0]?.kind, "molecule");
});

test("a sketch on an unwrapped atlas is still refused anything that projects through ONE plane", () => {
  // The atlas has no single frame, so a PIN — a point of the model projected onto the sketch plane —
  // has nowhere to project through. It is refused by name rather than silently skipped: a pin that
  // quietly stops following the model is the failure band ③ exists to prevent.
  //
  // THE PIN IS ON THE POINT (`SketchPoint.pin`), because that is where a document carries one. This
  // test used to add a sketch-level `pins` map — a field no sketch has, and exactly the field the
  // rebuild's guard read — so the test and the guard agreed with each other and with no real document,
  // and a genuinely pinned sketch on an atlas was never refused (S8; sketchMount.test.ts).
  const { kernel } = recordingKernel();
  const doc = barrelRun();
  const sketch = doc.features.s_mid as SketchFeature;
  const pinned: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_mid: {
        ...sketch,
        sketch: {
          ...sketch.sketch,
          points: {
            ...sketch.sketch.points,
            p0: {
              ...sketch.sketch.points.p0!,
              pin: { target: { kind: "body", feature: "m_water" }, anchor: "centroid" },
            },
          },
        },
      } as SketchFeature,
    },
  };
  const result = rebuild(pinned, kernel);
  assert.match(result.errors.s_mid ?? "", /pinned points/);
  assert.match(result.errors.s_mid ?? "", /unwrapped domain/);
});

test("a PLANAR conductor whose plan refuses is reported the same way, not thrown", () => {
  // The same channel, on the path the rebuild really takes for a flat board: a trace that states no
  // electrical properties. `conductorPlan` refuses by name and the arm throws that name; the catch
  // turns it into `errors[id]` and everything else still builds.
  let doc = newDocument("flat");
  doc = {
    ...doc,
    planes: {
      ...doc.planes,
      plane_fcu: {
        id: "plane_fcu",
        name: "F.Cu",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
    },
  };
  doc = addFeature(doc, {
    id: "s_flat",
    name: "s_flat",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch: sketchWith({ a: [0, 0], b: [10, 0] }),
  } as SketchFeature);
  doc = addFeature(doc, {
    id: "t_flat",
    name: "unstated",
    type: "pcbTrace",
    path: { sketch: "s_flat", points: ["a", "b"] },
    layer: { name: "F.Cu", plane: "plane_fcu" },
    rule: "any",
    width: 0.25,
    // NO `conductor` block: the one thing `conductorPlan` refuses rather than defaults.
    operation: "new",
  } as unknown as PcbTraceFeature);
  doc = addFeature(doc, WATER);

  const result = rebuild(doc, null);
  assert.equal(result.extras.length, 1, "the molecule beside it still built");
  const said = result.errors.t_flat;
  assert.ok(said, `no error recorded; errors: ${JSON.stringify(result.errors)}`);
  assert.match(said, /conductor-property-unstated/);
  assert.match(said, /believed/, "and the refusal says why it is not defaulted");
});
