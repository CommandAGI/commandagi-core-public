/**
 * CLAUSE 4, THE HALF THAT IS THE WHOLE ARGUMENT: a via is CONSTRAINABLE BY MACHINERY THAT ALREADY
 * EXISTS.
 *
 * "Being a sketch POINT rather than a bare placement is the entire benefit: vias become constrainable
 * by machinery that already exists. A separate via placement type would rebuild all of that, worse."
 *
 * A structural test — "the constraint typechecks against the via's points" — would be a claim about
 * TypeScript, not about the design. So this file drives the REAL SOLVER: FreeCAD's PlaneGCS, the same
 * WASM build the editor loads, through the same `solveSketch` the rebuild calls. Three of the sixteen
 * existing `ConstraintKind`s — `distance`, `midpoint`, `symmetric` — are authored against a via's own
 * placement points, solved, and then read back through `viaPlan`/`terminalPadsOf`.
 *
 * The last step is the one that matters. `viaPlan` READS the sketch points on every call, so a solved
 * coordinate reaches the barrel and the pads with nothing to go stale; a via that stored its own
 * position would pass a constraint test and produce geometry somewhere else. That is what is actually
 * being demonstrated, and a structural assertion could not see it.
 *
 * ANCHORS. Every expected number below is a closed form of the constraint's own definition —
 * `|V − P| = 0.5`, `V = (A + B)/2`, `V₂ = mirror(V₁)` — never a value read off a first run.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { GcsApiImpl } from "@commandagi/gcs-core";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { solveSketch } from "../ui/model/sketch/solver";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import {
  emptySketch,
  type Sketch,
  type SketchConstraint,
  type SketchPoint,
} from "@commandagi/3d-core/sketch/types";
import type {
  CopperLayerRef,
  GenerateViaFeature,
  SketchFeature,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import type { Id } from "@commandagi/3d-core/ids";
import type { ConductorElectrical } from "@commandagi/3d-core/materials";
import { COPPER_CONDUCTIVITY_S_PER_M, viaPlan } from "@commandagi/3d-core/conductor";
import { terminalPadsOf } from "@commandagi/3d-core/terminals";

const COPPER: ConductorElectrical = {
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};
const F_CU: CopperLayerRef = { name: "F.Cu", plane: "plane_fcu" };
const B_CU: CopperLayerRef = { name: "B.Cu", plane: "plane_bcu" };

/** The real PlaneGCS (`@commandagi/gcs-core`), 497 KB, booting in tens of milliseconds. */
const realSolver = createNodePlaneGcs;

interface PointSpec {
  at: [number, number];
  fixed?: boolean;
}

function sketchOf(
  points: Record<Id, PointSpec>,
  segments: Record<Id, [Id, Id]>,
  constraints: SketchConstraint[],
): Sketch {
  const sketch = emptySketch();
  for (const [id, spec] of Object.entries(points)) {
    sketch.points[id] = {
      id,
      x: spec.at[0],
      y: spec.at[1],
      ...(spec.fixed ? { fixed: true } : {}),
    } as SketchPoint;
    sketch.pointOrder.push(id);
  }
  for (const [id, [a, b]] of Object.entries(segments)) {
    sketch.segments[id] = { id, type: "line", a, b };
    sketch.segmentOrder.push(id);
  }
  for (const c of constraints) {
    sketch.constraints[c.id] = c;
    sketch.constraintOrder.push(c.id);
  }
  return sketch;
}

function docWithVia(sketch: Sketch, viaPoints: Id[]): ThreeDDocument {
  let doc = newDocument("via constraints");
  doc = {
    ...doc,
    planes: {
      ...doc.planes,
      plane_fcu: {
        id: "plane_fcu",
        name: "F.Cu",
        origin: [0, 0, 1.6],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
      plane_bcu: {
        id: "plane_bcu",
        name: "B.Cu",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
    },
  };
  const s: SketchFeature = {
    id: "s",
    name: "s",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch,
  };
  const via: GenerateViaFeature = {
    id: "v",
    name: "Via",
    type: "generateVia",
    at: { sketch: "s", points: viaPoints },
    layers: [F_CU, B_CU],
    drillMm: 0.3,
    padDiameterMm: 0.6,
    conductor: COPPER,
    operation: "new",
  };
  doc = addFeature(doc, s as never);
  doc = addFeature(doc, via as never);
  return doc;
}

/** Solve the document's sketch with the real solver and hand back the solved document. */
function solved(doc: ThreeDDocument, gcs: GcsApiImpl): { doc: ThreeDDocument; status: string } {
  const feature = doc.features.s as SketchFeature;
  const copy: Sketch = JSON.parse(JSON.stringify(feature.sketch));
  const result = solveSketch(copy, gcs as never);
  return {
    status: result.status,
    doc: { ...doc, features: { ...doc.features, s: { ...feature, sketch: copy } } },
  };
}

const at = (doc: ThreeDDocument, id: Id): [number, number] => {
  const p = (doc.features.s as SketchFeature).sketch.points[id]!;
  return [p.x, p.y];
};
const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) < tol;

test("clause 4 — `distance` on a via point: the real solver places the via 0.5 mm from a pad", async () => {
  const gcs = await realSolver();
  // `pad` stands in for the projected footprint pad: a point the model fixes. `v` is the via.
  const sketch = sketchOf({ pad: { at: [0, 0], fixed: true }, v: { at: [3, 0] } }, {}, [
    { id: "c", kind: "distance", entities: ["pad", "v"], value: 0.5 },
  ]);
  const { doc, status } = solved(docWithVia(sketch, ["v"]), gcs);
  assert.notEqual(status, "inconsistent");

  const [x, y] = at(doc, "v");
  assert.ok(near(Math.hypot(x, y), 0.5), `|v − pad| should be 0.5 mm, got ${Math.hypot(x, y)}`);

  // THE POINT OF THE CLAUSE: the barrel and its pads are AT the solved position, because they read it.
  const plan = viaPlan(doc, doc.features.v as GenerateViaFeature);
  assert.ok(!("kind" in plan), JSON.stringify(plan));
  if ("kind" in plan) return;
  assert.deepEqual(plan.barrels[0]!.at, [x, y]);
  for (const pad of terminalPadsOf(doc, doc.features.v!) ?? []) assert.deepEqual(pad.at, [x, y]);
});

test("clause 4 — `midpoint` on a via point: the solver puts it halfway along a segment", async () => {
  const gcs = await realSolver();
  const sketch = sketchOf(
    { a: { at: [0, 0], fixed: true }, b: { at: [10, 4], fixed: true }, v: { at: [9, 1] } },
    { seg: ["a", "b"] },
    [{ id: "c", kind: "midpoint", entities: ["v", "seg"] }],
  );
  const { doc, status } = solved(docWithVia(sketch, ["v"]), gcs);
  assert.notEqual(status, "inconsistent");

  const [x, y] = at(doc, "v");
  assert.ok(near(x, 5) && near(y, 2), `midpoint of (0,0)-(10,4) is (5,2); got (${x}, ${y})`);
  const plan = viaPlan(doc, doc.features.v as GenerateViaFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan) return;
  // The barrel is at the CLOSED FORM, not merely at whatever the solve produced. Written as
  // `[5, 2].map((n, i) => [x, y][i]!)` this discarded the literal entirely and asserted the barrel
  // equalled the value just read out of the document — a tautology dressed as an anchor, in a file
  // whose header promises every expected number is a closed form.
  const [bx, by] = plan.barrels[0]!.at;
  assert.ok(near(bx, 5) && near(by, 2), `the barrel is at the midpoint (5, 2); got (${bx}, ${by})`);
  // …AND at the solved point, which is the separate claim: there is no second copy to go stale.
  assert.deepEqual(plan.barrels[0]!.at, [x, y]);
});

test("clause 4 — `symmetric` on two via points: the solver mirrors them about a centreline", async () => {
  const gcs = await realSolver();
  // The centreline is the y axis; v1 is fixed at (−2, 1); v2 must land at (+2, 1).
  const sketch = sketchOf(
    {
      o: { at: [0, 0], fixed: true },
      n: { at: [0, 10], fixed: true },
      v1: { at: [-2, 1], fixed: true },
      v2: { at: [5, 7] },
    },
    { axis: ["o", "n"] },
    [{ id: "c", kind: "symmetric", entities: ["v1", "v2", "axis"] }],
  );
  const { doc, status } = solved(docWithVia(sketch, ["v1", "v2"]), gcs);
  assert.notEqual(status, "inconsistent");

  const [x1, y1] = at(doc, "v1");
  const [x2, y2] = at(doc, "v2");
  assert.ok(
    near(x2, -x1, 1e-5) && near(y2, y1, 1e-5),
    `mirror of (${x1},${y1}) is (${-x1},${y1}); got (${x2},${y2})`,
  );

  // Both via placements moved into the barrel plan — a via with several points is still one feature.
  const plan = viaPlan(doc, doc.features.v as GenerateViaFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan) return;
  assert.equal(plan.barrels.length, 2);
  assert.deepEqual(
    plan.barrels.map((b) => b.at),
    [
      [x1, y1],
      [x2, y2],
    ],
  );
  // And four pads: two placements × two layers.
  assert.equal((terminalPadsOf(doc, doc.features.v!) ?? []).length, 4);
});

test("clause 4 — the via's points are FREE variables, not fixtures the solver may not touch", async () => {
  const gcs = await realSolver();
  const sketch = sketchOf({ pad: { at: [0, 0], fixed: true }, v: { at: [3, 0] } }, {}, [
    { id: "c", kind: "distance", entities: ["pad", "v"], value: 0.5 },
  ]);
  const before = docWithVia(sketch, ["v"]);
  const { doc } = solved(before, gcs);
  assert.notDeepEqual(
    at(doc, "v"),
    at(before, "v"),
    "if the via's point were pinned or fixed, the solve would be a no-op and the clause would be vacuous",
  );
});
