/**
 * THE KERNEL ARMS, UNDER TEST — the code that actually builds a conductor's solid.
 *
 * Clauses 1 and 4 were met at the PLAN level and nowhere else: the three arms lived in
 * `src/ui/model/rebuild.ts`, which carries `// @ts-nocheck`, so `tsc --noEmit` exited 0 having
 * examined none of them, and no test reached them either. MEASURED: a mutation replacing
 * `occ.extrude(face, n, plan.distanceMm)` with the literal `0.035` SURVIVED the whole acceptance
 * suite — 32 executed, 0 failed — because the guard for "the extrusion travels the conductor's
 * finished thickness" was one call upstream, on a data structure.
 *
 * `ShapeHandle` is a number, so the kernel can be faked in a dozen lines and every call it receives
 * recorded. What is asserted below is the CALL, not the plan that fed it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { ConductorElectrical } from "./materials";
import type { GenerateViaFeature, PcbTraceFeature, ThreeDDocument } from "./types";
import { addFeature, newDocument } from "./document";
import { emptySketch, type Sketch, type SketchPoint } from "./sketch/types";
import { COPPER_CONDUCTIVITY_S_PER_M, regionRings, traceConductorPlan, viaPlan } from "./conductor";
import { conductorPatches } from "./conductor-patch";
import type { UnwrapSurface } from "./unwrap";
import {
  DRILL_OVERSHOOT_MM,
  buildBarrelSolids,
  buildTraceSolid,
  fuseConductorSolids,
  type ConductorFrame,
  type ConductorKernel,
} from "./conductor-build";

/* ── a kernel that builds nothing and remembers everything ───────────────────────────────────────── */

type Call =
  | {
      op: "patch";
      surface: UnwrapSurface;
      outer: readonly (readonly number[])[];
      holes: readonly (readonly (readonly number[])[])[];
      side: number;
    }
  | { op: "thicken"; shape: number; t1: number; t2: number }
  | { op: "cylinder"; center: readonly number[]; axis: readonly number[]; radius: number; height: number }
  | { op: "cut"; a: number; b: number }
  | { op: "fuse"; a: number; b: number };

function recorder(): { occ: ConductorKernel<number>; calls: Call[] } {
  const calls: Call[] = [];
  let next = 1;
  const push = (c: Call): number => (calls.push(c), next++);
  return {
    calls,
    occ: {
      makeSurfacePatch: (surface, outer, holes, side) =>
        push({ op: "patch", surface, outer, holes, side }),
      thicken: (shape, t1, t2) => push({ op: "thicken", shape, t1, t2 }),
      makeCylinder: (center, axis, radius, height) =>
        push({ op: "cylinder", center, axis, radius, height }),
      cut: (a, b) => push({ op: "cut", a, b }),
      fuse: (a, b) => push({ op: "fuse", a, b }),
    },
  };
}

/** F.Cu's frame: origin at z = 1.6, u = +X, v = n × u = +Y. Matches `pcb.test.ts`'s fixture. */
const F_CU_FRAME: ConductorFrame = {
  origin: [0, 0, 1.6],
  u: [1, 0, 0],
  v: [0, 1, 0],
  n: [0, 0, 1],
};
const B_CU_FRAME: ConductorFrame = { ...F_CU_FRAME, origin: [0, 0, 0] };

const copper = (finishedThicknessMm: number): ConductorElectrical => ({
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm,
  dielectricEpsR: 4.4,
});

function sketchWith(pts: Record<string, [number, number]>): Sketch {
  const sketch = emptySketch();
  for (const [id, [x, y]] of Object.entries(pts)) {
    sketch.points[id] = { id, x, y } as SketchPoint;
    sketch.pointOrder.push(id);
  }
  return sketch;
}

function fixture(thicknessMm: number): ThreeDDocument {
  let doc = newDocument("board");
  doc = {
    ...doc,
    planes: {
      ...doc.planes,
      plane_fcu: { id: "plane_fcu", name: "F.Cu", origin: [0, 0, 1.6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      plane_bcu: { id: "plane_bcu", name: "B.Cu", origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
  };
  doc = addFeature(doc, {
    id: "s_t1",
    name: "s_t1",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch: sketchWith({ a: [0, 0], b: [21, 0] }),
  } as never);
  doc = addFeature(doc, {
    id: "t1",
    name: "Trace1",
    type: "pcbTrace",
    path: { sketch: "s_t1", points: ["a", "b"] },
    layer: { name: "F.Cu", plane: "plane_fcu" },
    rule: "45",
    width: 0.25,
    conductor: copper(thicknessMm),
    operation: "new",
  } as never);
  doc = addFeature(doc, {
    id: "s_via",
    name: "s_via",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch: sketchWith({ p_via: [30, 0] }),
  } as never);
  doc = addFeature(doc, {
    id: "via1",
    name: "Via1",
    type: "generateVia",
    at: { sketch: "s_via", points: ["p_via"] },
    layers: [
      { name: "F.Cu", plane: "plane_fcu" },
      { name: "B.Cu", plane: "plane_bcu" },
    ],
    drillMm: 0.3,
    padDiameterMm: 0.6,
    conductor: copper(thicknessMm),
    operation: "new",
  } as never);
  return doc;
}

const planFor = (doc: ThreeDDocument) => {
  const plan = traceConductorPlan(doc, doc.features.t1 as PcbTraceFeature);
  assert.ok(!("kind" in plan), JSON.stringify(plan));
  if ("kind" in plan) throw new Error("refused");
  return plan;
};

/* ── clause 1: ONE FACE, ONE EXTRUDE, THROUGH THE DECLARED THICKNESS ─────────────────────────────── */

test("clause 1 — the trace arm builds ONE patch and ONE thicken, and nothing copper-specific", () => {
  const { occ, calls } = recorder();
  buildTraceSolid(occ, planFor(fixture(0.035)));
  const kinds = calls.map((c) => c.op);
  assert.equal(kinds.filter((k) => k === "patch").length, 1, "a flat run is an atlas of ONE chart");
  assert.equal(kinds.filter((k) => k === "thicken").length, 1);
  assert.equal(kinds.filter((k) => k === "cylinder" || k === "cut" || k === "fuse").length, 0);
  const patch = calls.find((c) => c.op === "patch");
  assert.ok(patch && patch.op === "patch");
  assert.equal(patch.holes.length, 0, "a butt-capped run has no hole");
  // The layer plane, as a surface: F.Cu sits at z = 1.6 with its normal up the +Z axis, and the
  // patch's boundary is stated in that surface's own (u,v) — which for a plane IS the sketch's.
  assert.equal(patch.surface.kind, "plane");
  assert.deepEqual(patch.surface.origin, F_CU_FRAME.origin);
  assert.deepEqual(patch.surface.axis, F_CU_FRAME.n);
  assert.equal(patch.side, 1, "copper grows along the layer plane's DECLARED normal");
});

test("clause 1 — THE THICKEN ITSELF travels the conductor's declared finished thickness", () => {
  // Asserted at the `occ.thicken` call, which is where a mutation replacing the read with a literal
  // actually lands. Two conductors, one ounce and two: it must track the declaration and not the
  // fixture's first number.
  for (const t of [0.035, 0.07]) {
    const { occ, calls } = recorder();
    buildTraceSolid(occ, planFor(fixture(t)));
    const thicken = calls.find((c) => c.op === "thicken");
    assert.ok(thicken && thicken.op === "thicken");
    assert.equal(thicken.t1, t, `a conductor declaring ${t} mm must thicken ${t} mm`);
    assert.equal(thicken.t2, 0, "…on one side only; copper does not grow into the substrate");
  }
});

test("clause 1 — a region with a HOLE builds a patch WITH holes, never a bare outer loop", () => {
  const plan = planFor(fixture(0.035));
  const annulusRegion = {
    ...plan.regions[0]!,
    rings: [
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
          { x: 0, y: 10 },
        ],
      [
        { x: 4, y: 4 },
        { x: 6, y: 4 },
        { x: 6, y: 6 },
        { x: 4, y: 6 },
      ],
    ],
  };
  // F.Cu's plane as a chart, stated rather than derived, so this test says which surface it expects
  // the hole to be cut from. The rectangle is generous: the clip is not what is under test here.
  const patches = conductorPatches(
    [
      {
        chart: {
          id: "plane_fcu",
          surface: {
            kind: "plane",
            origin: F_CU_FRAME.origin,
            xAxis: F_CU_FRAME.u,
            yAxis: F_CU_FRAME.v,
            axis: F_CU_FRAME.n,
          },
          rect: { uMin: -50, uMax: 50, vMin: -50, vMax: 50 },
        },
        side: 1,
      },
    ],
    regionRings(annulusRegion),
    "annulus",
  );
  const annulus = { ...plan, regions: [annulusRegion], patches };
  const { occ, calls } = recorder();
  buildTraceSolid(occ, annulus);
  const patch = calls.find((c) => c.op === "patch");
  assert.ok(patch && patch.op === "patch", "the smaller ring is a HOLE, not a second boundary");
  assert.equal(patch.holes.length, 1);
});

/* ── clause 4: the barrel, and the ONE drill it shares with the board ────────────────────────────── */

test("clause 4 — the barrel arm builds the tube at the solved point, over the derived span", () => {
  const doc = fixture(0.035);
  const plan = viaPlan(doc, doc.features.via1 as GenerateViaFeature);
  assert.ok(!("kind" in plan), JSON.stringify(plan));
  if ("kind" in plan) return;

  const { occ, calls } = recorder();
  const built = buildBarrelSolids(occ, F_CU_FRAME, plan);
  assert.equal(built.length, 1);
  assert.equal(built[0]!.point, "p_via");

  const cylinders = calls.filter((c) => c.op === "cylinder");
  assert.equal(cylinders.length, 2, "the plated tube and the drill that bores it");
  const [outer, drill] = cylinders as [Extract<Call, { op: "cylinder" }>, Extract<Call, { op: "cylinder" }>];

  // The via sits at (30, 0) in F.Cu, whose plane is at z = 1.6; the barrel's bottom face is B.Cu's
  // bottom face at z = 0, so it starts 1.6 mm below the placement plane. Every number here is the
  // layer stack's, lifted by the frame — none of it is stored on the feature.
  assert.deepEqual(outer.center, [30, 0, 0]);
  assert.deepEqual(outer.axis, F_CU_FRAME.n);
  assert.equal(outer.radius, 0.3);
  assert.ok(Math.abs(outer.height - 1.635) < 1e-12, `got ${outer.height}`);

  // The drill overshoots both ends so the boolean is a clean through-cut, and the overshoot is a
  // NUMERICAL nicety of the cut: it never reaches a finished face.
  assert.deepEqual(drill.center, [30, 0, -DRILL_OVERSHOOT_MM]);
  assert.equal(drill.radius, 0.15);
  assert.ok(Math.abs(drill.height - (1.635 + 2 * DRILL_OVERSHOOT_MM)) < 1e-12);

  // And the barrel IS the outer minus the bore — one cut, not two cylinders left side by side.
  const cut = calls.find((c) => c.op === "cut");
  assert.ok(cut && cut.op === "cut");
});

test("clause 4 — the SAME barrel placed from the other side lands in the same copper", () => {
  // The axis offset is measured from the PLACEMENT plane, so a via drawn on B.Cu and a via drawn on
  // F.Cu must produce a barrel occupying the same z span. Getting this wrong is invisible in a
  // one-sided fixture and produces a barrel hanging off the board in a two-sided one.
  const doc = fixture(0.035);
  const fromBack: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_via: {
        ...(doc.features.s_via as never as { plane: unknown }),
        id: "s_via",
        name: "s_via",
        type: "sketch",
        plane: { type: "datum", plane: "plane_bcu" },
        sketch: sketchWith({ p_via: [30, 0] }),
      } as never,
    },
  };
  const plan = viaPlan(fromBack, fromBack.features.via1 as GenerateViaFeature);
  assert.ok(!("kind" in plan), JSON.stringify(plan));
  if ("kind" in plan) return;
  assert.equal(plan.plane, "plane_bcu");
  const { occ, calls } = recorder();
  buildBarrelSolids(occ, B_CU_FRAME, plan);
  const outer = calls.find((c) => c.op === "cylinder");
  assert.ok(outer && outer.op === "cylinder");
  assert.deepEqual(outer.center, [30, 0, 0], "the same copper, approached from the other side");
  assert.ok(Math.abs(outer.height - 1.635) < 1e-12);
});

test("a conductor that produced no solid is an ERROR, not an empty fuse", () => {
  const { occ } = recorder();
  assert.throws(() => fuseConductorSolids(occ, []), /empty tool is not a body/);
});
