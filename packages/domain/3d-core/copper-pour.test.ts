/**
 * W5 — THE TWO SPECIAL CASES THAT DISAPPEAR, and the one code path that proves it.
 *
 * `EdaCopper` modelled a net's copper as `tracks: {start, end, width, layer}[]`, `arcs`, `vias` and
 * `zones` riding as verbatim KiCad `SList` s-expressions. Three claims are made by deleting it, and
 * each has a test here that would fail if the claim were false rather than merely untidy:
 *
 *   1. a POUR is an ordinary conductor — the same plan type, the same `BodyMeta`, the same kernel
 *      calls, no arm of its own anywhere;
 *   2. a VIA is a body joining two planes, which `pcb.test.ts` already pins, and which is asserted
 *      here only where the pour and the barrel have to agree about what copper IS;
 *   3. a conductor on a CURVED surface goes through the same ladder as a flat one — same function,
 *      no curvature branch — producing ONE region and ONE lifted conductor.
 *
 * THE ANCHORS ARE OUTSIDE THIS CODE. The pour's area is checked against the shoelace area of the
 * rectangle a human can compute; the barrel's unwrapped length against `2πR`; the cylinder's
 * isometry against the fact that a developable surface flattens exactly (Theorema Egregium), which
 * `unwrap/` already establishes and this file consumes rather than re-derives.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument } from "./document";
import type {
  CopperLayerRef,
  CopperPourFeature,
  DatumPlane,
  PcbTraceFeature,
  SketchFeature,
  ThreeDDocument,
} from "./types";
import type { Id } from "./ids";
import type { ConductorElectrical } from "./materials";
import { emptySketch, type Sketch, type SketchPoint } from "./sketch/types";
import {
  COPPER_CONDUCTIVITY_S_PER_M,
  conductorPlan,
  regionRings,
  resolveBodyMeta,
  traceConductorPlan,
} from "./conductor";
import { buildTraceSolid, type ConductorFrame, type ConductorKernel } from "./conductor-build";
import { CONDUCTOR_TYPES, TERMINAL_PRODUCER_TYPES } from "./terminals";
import { conductorsThrough, realisedNets } from "./binding";
import { BARREL_RADIUS, barrelAtlas, bevelAtlas } from "./unwrap";
import { producesBody } from "./feature-graph";
// The alphabet is READ from the canonical op rather than restated here: the routing-rule trio is
// `route`'s parameter domain, and a second copy of it is a second route op.
// `check-graphics-substrate` rule 5 says so, and exempts a file that imports the ladder.
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";

const COPPER: ConductorElectrical = {
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};

const F_CU: CopperLayerRef = { name: "F.Cu", plane: "plane_fcu" };

function sketchWith(pts: Record<Id, [number, number]>): Sketch {
  const sketch = emptySketch();
  for (const [id, [x, y]] of Object.entries(pts)) {
    sketch.points[id] = { id, x, y } as SketchPoint;
    sketch.pointOrder.push(id);
  }
  return sketch;
}

/** A 20 × 10 mm rectangle on F.Cu, drawn as four corners in order. */
function boardWithPour(rule: RoutingRule = "any"): ThreeDDocument {
  let doc = newDocument("board");
  const plane: DatumPlane = {
    id: "plane_fcu",
    name: "F.Cu",
    origin: [0, 0, 1.6],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  };
  doc = { ...doc, planes: { ...doc.planes, plane_fcu: plane } };
  const sketch: SketchFeature = {
    id: "s_pour",
    name: "s_pour",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch: sketchWith({ a: [0, 0], b: [20, 0], c: [20, 10], d: [0, 10] }),
  };
  doc = addFeature(doc, sketch);
  const pour: CopperPourFeature = {
    id: "pour1",
    name: "GND pour",
    type: "copperPour",
    path: { sketch: "s_pour", points: ["a", "b", "c", "d"] },
    layer: F_CU,
    rule,
    conductor: COPPER,
    operation: "new",
  };
  return addFeature(doc, pour);
}

/** Shoelace area of a ring, in the ring's own units. */
function ringArea(ring: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/* ── 1. A POUR IS AN ORDINARY CONDUCTOR ─────────────────────────────────────────────────────────── */

test("a pour is a REGION SWEPT ON A PLANE — 200 mm², closed, at the conductor's own thickness", () => {
  const doc = boardWithPour();
  const plan = conductorPlan(doc, doc.features.pour1 as CopperPourFeature);
  assert.ok(!("kind" in plan), `pour refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) return;

  // The boundary CLOSES — a pour states an area, and an open boundary encloses none.
  assert.equal(plan.centrelines[0]!.closed, true);
  assert.equal(plan.regions[0]!.rings.length, 1);
  const rings = regionRings(plan.regions[0]!);
  assert.equal(rings.holes.length, 0);
  // ANCHORED on arithmetic anyone can do: 20 × 10 = 200 mm². Not on what the code returned.
  assert.equal(ringArea(rings.outer), 200);
  assert.equal(rings.outer.length, 4, "four authored corners, and the closing repeat is not one");
  // The extrude travels the conductor's own finished thickness — the SAME field a run reads.
  assert.equal(plan.distanceMm, COPPER.finishedThicknessMm);
  assert.equal(plan.layer, "F.Cu");
  assert.equal(plan.mount.kind, "plane");
  if (plan.mount.kind !== "plane") return;
  assert.equal(plan.mount.plane, "plane_fcu");
  // …and the plane travels as the SURFACE it is, which is what makes a flat conductor an atlas of
  // ONE chart rather than a case the kernel rung tests for.
  assert.equal(plan.mount.surface.kind, "plane");
  assert.deepEqual(plan.mount.surface.axis, [0, 0, 1]);
  // The perimeter is the boundary's own length: 2 × (20 + 10).
  assert.ok(Math.abs(plan.lengthMm - 60) < 1e-9, `perimeter 60 mm, got ${plan.lengthMm}`);
});

test("THE ANGLE RULE REACHES THE POUR'S EDGE — a 45° pour is not the 90° one", () => {
  // The rectangle's own edges are axis-aligned, so no rule inserts a corner into it. A pour whose
  // boundary has a dogleg does distinguish them, and that is what makes `rule` load-bearing here
  // rather than a field that is stored and never read.
  const doc = boardWithPour();
  const sketch = doc.features.s_pour as SketchFeature;
  const dogleg: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_pour: {
        ...sketch,
        sketch: sketchWith({ a: [0, 0], b: [20, 0], c: [14, 10], d: [0, 10] }),
      },
      pour1: { ...(doc.features.pour1 as CopperPourFeature), rule: "90" },
    },
  };
  const ninety = conductorPlan(dogleg, dogleg.features.pour1 as CopperPourFeature);
  const any = conductorPlan(
    { ...dogleg, features: { ...dogleg.features, pour1: { ...(dogleg.features.pour1 as CopperPourFeature), rule: "any" } } },
    { ...(dogleg.features.pour1 as CopperPourFeature), rule: "any" },
  );
  assert.ok(!("kind" in ninety) && !("kind" in any));
  if ("kind" in ninety || "kind" in any) return;
  assert.ok(
    ninety.regions[0]!.rings[0]!.length > any.regions[0]!.rings[0]!.length,
    "a 90° rule inserts a corner the free rule does not",
  );
  // …and the two enclose different areas, so the rule is not cosmetic.
  assert.notEqual(ringArea(regionRings(ninety.regions[0]!).outer), ringArea(regionRings(any.regions[0]!).outer));
});

test("a pour reaches the SAME kernel calls as a run — one patch, one thicken, no arm of its own", () => {
  const calls: string[] = [];
  let corners = 0;
  const occ: ConductorKernel<number> = {
    makeSurfacePatch: (surface, outer) => (
      (corners = outer.length), calls.push(`patch:${surface.kind}`), 3
    ),
    thicken: (_s, t1) => (calls.push(`thicken:${t1}`), 6),
    makeCylinder: () => (calls.push("cylinder"), 5),
    cut: () => 7,
    fuse: () => 8,
  };
  const doc = boardWithPour();
  const plan = conductorPlan(doc, doc.features.pour1 as CopperPourFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan) return;

  const solid = buildTraceSolid(occ, plan);
  assert.equal(solid, 6);
  assert.deepEqual(calls.filter((c) => c === "patch:plane"), ["patch:plane"], "exactly one patch");
  assert.ok(calls.includes(`thicken:${COPPER.finishedThicknessMm}`), calls.join(","));
  // FOUR corners, not five: the closing repeat is not a corner.
  assert.equal(corners, 4);
});

test("a pour's BodyMeta is copper, resolved through the same door a run's is", () => {
  const doc = boardWithPour();
  const meta = resolveBodyMeta(doc, "body_0", ["pour1"]);
  assert.equal(meta?.material?.preset, "copper");
  assert.deepEqual(meta?.electrical, COPPER);
});

test("the pour is a CONDUCTOR and not a terminal producer, and it produces a body", () => {
  assert.ok(CONDUCTOR_TYPES.has("copperPour"), "a pour is copper");
  assert.ok(!TERMINAL_PRODUCER_TYPES.has("copperPour"), "nothing terminates ON a plane at a named point");
  assert.ok(producesBody({ type: "copperPour" } as never));
});

test("A POUR BINDS, so it can be in a net — the reference-plane question has an answer", () => {
  const doc = boardWithPour();
  assert.deepEqual(
    conductorsThrough(doc, "s_pour", "a").map((c) => c.id),
    ["pour1"],
    "the store's pin gesture reaches a pour through the same query it reaches a run through",
  );
  // With no binding it is its own component and joins nothing — an honest state, not a silent one.
  const nets = realisedNets(doc);
  assert.deepEqual(nets, [], "no pads on this board, so no net has anything to be");
});

test("a pour that states no electrical properties is REFUSED, naming which one", () => {
  const doc = boardWithPour();
  const bare = { ...(doc.features.pour1 as CopperPourFeature), conductor: { ...COPPER, conductivitySPerM: 0 } };
  const plan = conductorPlan({ ...doc, features: { ...doc.features, pour1: bare } }, bare);
  assert.ok("kind" in plan && plan.kind === "refuse");
  if (!("kind" in plan)) return;
  assert.equal(plan.code, "conductor-property-unstated");
  assert.match(plan.detail, /conductivitySPerM/);
});

test("a boundary of two points encloses nothing and is REFUSED rather than swept", () => {
  const doc = boardWithPour();
  const short: CopperPourFeature = {
    ...(doc.features.pour1 as CopperPourFeature),
    path: { sketch: "s_pour", points: ["a", "b"] },
  };
  const plan = conductorPlan({ ...doc, features: { ...doc.features, pour1: short } }, short);
  assert.ok("kind" in plan && plan.kind === "refuse");
  if (!("kind" in plan)) return;
  assert.equal(plan.code, "conductor-path-too-short");
});

test("`conductorPlan` is ONE DOOR — a caller never switches on the conductor's type", () => {
  const doc = boardWithPour();
  const viaPour = conductorPlan(doc, doc.features.pour1 as CopperPourFeature);
  assert.ok(!("kind" in viaPour));
  if ("kind" in viaPour) return;
  assert.equal(viaPour.feature, "pour1");
});

/* ── 3. THE CURVED CASE: ONE LADDER, ONE REGION, ONE LIFTED CONDUCTOR ───────────────────────────── */

/** A run drawn in the barrel's unwrapped domain: a full wrap at height 15 mm. */
function barrelBoard(points: Record<Id, [number, number]>, ids: Id[]): ThreeDDocument {
  let doc = newDocument("mid");
  const sketch: SketchFeature = {
    id: "s_mid",
    name: "s_mid",
    type: "sketch",
    plane: { type: "unwrap", domain: barrelAtlas() },
    sketch: sketchWith(points),
  };
  doc = addFeature(doc, sketch);
  const trace: PcbTraceFeature = {
    id: "t_mid",
    name: "conformal run",
    type: "pcbTrace",
    path: { sketch: "s_mid", points: ids },
    // NO datum plane: the layer is the curved surface itself.
    layer: { name: "Surface.Cu" },
    rule: "any",
    width: 0.3,
    conductor: COPPER,
    operation: "new",
  };
  return addFeature(doc, trace);
}

test("CLAUSE 4 — a run on a CURVED surface goes through `traceConductorPlan`, unchanged", () => {
  const circumference = 2 * Math.PI * BARREL_RADIUS;
  const doc = barrelBoard({ p0: [0, 15], p1: [circumference / 2, 15] }, ["p0", "p1"]);
  const plan = traceConductorPlan(doc, doc.features.t_mid as PcbTraceFeature);
  assert.ok(!("kind" in plan), `refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) return;

  // ONE region, from the SAME `route` → `offset` rungs a flat run uses.
  assert.equal(plan.regions[0]!.rings.length, 1);
  assert.equal(plan.mount.kind, "unwrap");
  if (plan.mount.kind !== "unwrap") return;
  // ONE conductor. A lift that split here would be an open circuit nobody drew.
  assert.equal(plan.mount.lift.conductors.length, 1);
  assert.equal(plan.mount.lift.openEnds.length, 2);
  // ANCHORED: a cylinder is developable, so the unwrap is an ISOMETRY and half a wrap on the part is
  // exactly half the circumference. `2πR / 2` — computed from R, not read back from the code.
  //
  // The reading is SHORT of it, and that direction is a property of the mechanism rather than a
  // tolerance to be widened: `measurePath` sums CHORDS between sampled points, and a chord is shorter
  // than the arc it subtends by `r·θ³/24` per chord — never longer. So the test asserts the sign as
  // well as the size, which is what distinguishes "sampled" from "wrong": a reading that came out
  // LONG would not be a sampler at all. The relative deficit here is 4e-7 — three orders below the
  // fractions of a percent length matching is specified in.
  const halfWrap = circumference / 2;
  const deficit = halfWrap - plan.lengthMm;
  assert.ok(deficit > 0, `a chord sum is short of its arc; got a surplus of ${-deficit} mm`);
  assert.ok(deficit / halfWrap < 1e-6, `relative deficit ${deficit / halfWrap}`);
  assert.equal(plan.mount.measurement.isometric, true);
});

test("THE LIFT IS A VERTEX LIFT — and `lengthMm` is measured, not read off it", () => {
  // WHAT THIS REPLACES, AND WHY IT MATTERS.
  //
  // The clause-4 test above used to end with "the run's vertices really are on the barrel: every one
  // at radius R", offered as evidence that the lifted run is conformal. It is not evidence of
  // anything: `liftPath` maps the AUTHORED vertices and this run has exactly two of them, so both
  // are on the barrel by construction of the map, and the assertion passes identically for a path
  // that follows the surface and for the straight chord through the middle of the part.
  //
  // It is the chord. Asserted here in the direction that DISCRIMINATES: the midpoint of the lifted
  // polyline is on the AXIS (radius 0), and its 3D length is the diameter, not the arc. And the
  // plan's `lengthMm` is neither of those — it is `measurePath`'s sampled surface length, which is
  // why the two are separate values and why nothing downstream may substitute one for the other.
  const circumference = 2 * Math.PI * BARREL_RADIUS;
  const doc = barrelBoard({ p0: [0, 15], p1: [circumference / 2, 15] }, ["p0", "p1"]);
  const plan = traceConductorPlan(doc, doc.features.t_mid as PcbTraceFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan || plan.mount.kind !== "unwrap") return;

  const vertices = plan.mount.lift.conductors[0]!.vertices;
  assert.equal(vertices.length, 2, "a half-wrap lifts to the TWO authored vertices, not a resampling");
  const a = vertices[0]!.position;
  const b = vertices[1]!.position;
  // Both ends are on the barrel — the property the old assertion checked, kept because it is true.
  for (const p of [a, b]) {
    assert.ok(Math.abs(Math.hypot(p[0]!, p[1]!) - BARREL_RADIUS) < 1e-6);
  }
  // …and the MIDPOINT of the segment between them is on the axis, which a conformal path's never is.
  const mid = [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2];
  assert.ok(
    Math.hypot(mid[0]!, mid[1]!) < 1e-6,
    `the lifted segment is a SECANT; its midpoint is at radius ${Math.hypot(mid[0]!, mid[1]!)}`,
  );
  // ANCHORED: a chord across a half-wrap is the diameter, 2R — computed from R, not from the code.
  const chord = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  assert.ok(Math.abs(chord - 2 * BARREL_RADIUS) < 1e-6, `chord ${chord}, expected ${2 * BARREL_RADIUS}`);
  // And the plan reports the SURFACE length, which is π/2 times longer than that chord.
  assert.ok(Math.abs(plan.lengthMm / chord - Math.PI / 2) < 1e-6);
  assert.equal(plan.lengthMm, plan.mount.measurement.surfaceLength);
});

test("the FLAT reading is not the length on the part, and the plan reports the part's", () => {
  // The bevel's charts are laid out isometrically too, so pick the case where flat and surface
  // lengths differ by construction: a run whose domain path crosses charts. The measurement carries
  // BOTH readings, and `lengthMm` is the surface one — never the ruler's.
  const atlas = bevelAtlas();
  let doc = newDocument("bevel");
  doc = addFeature(doc, {
    id: "s_b",
    name: "s_b",
    type: "sketch",
    plane: { type: "unwrap", domain: atlas },
    sketch: sketchWith({ a: [-15, 10], b: [-10, 10] }),
  } as SketchFeature);
  doc = addFeature(doc, {
    id: "t_b",
    name: "t_b",
    type: "pcbTrace",
    path: { sketch: "s_b", points: ["a", "b"] },
    layer: { name: "Surface.Cu" },
    rule: "any",
    width: 0.2,
    conductor: COPPER,
    operation: "new",
  } as PcbTraceFeature);
  const plan = traceConductorPlan(doc, doc.features.t_b as PcbTraceFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan || plan.mount.kind !== "unwrap") return;
  assert.equal(plan.lengthMm, plan.mount.measurement.surfaceLength);
  assert.ok(plan.mount.measurement.domainLength > 0);
});

test("the two accounts of the mount must AGREE — a plane named on a curved layer is REFUSED", () => {
  const circumference = 2 * Math.PI * BARREL_RADIUS;
  const doc = barrelBoard({ p0: [0, 15], p1: [circumference / 2, 15] }, ["p0", "p1"]);
  const wrong: PcbTraceFeature = {
    ...(doc.features.t_mid as PcbTraceFeature),
    layer: { name: "Surface.Cu", plane: "plane_fcu" },
  };
  const plan = traceConductorPlan({ ...doc, features: { ...doc.features, t_mid: wrong } }, wrong);
  assert.ok("kind" in plan && plan.kind === "refuse");
  if (!("kind" in plan)) return;
  assert.equal(plan.code, "layer-plane-on-an-unwrapped-surface");
  assert.match(plan.detail, /plane_fcu/);
});

test("a FLAT sketch whose layer names no plane is REFUSED — absence means curved, and it is not", () => {
  const doc = boardWithPour();
  const pour = doc.features.pour1 as CopperPourFeature;
  const bad: CopperPourFeature = { ...pour, layer: { name: "F.Cu" } };
  const plan = conductorPlan({ ...doc, features: { ...doc.features, pour1: bad } }, bad);
  assert.ok("kind" in plan && plan.kind === "refuse");
  if (!("kind" in plan)) return;
  assert.equal(plan.code, "layer-plane-unstated");
});

test("W6 — the KERNEL rung no longer differs: a half-wrap builds ONE body, on the CYLINDER itself", () => {
  // This test used to assert the opposite. W5 shipped `buildTraceSolid` throwing on any non-plane
  // mount, because a prism swept along ONE constant normal is not the solid a patch thickened along a
  // VARYING one is, and it declined to fake the clause with an arm. W6 is the general rung: the face
  // is bounded by a ring of the SURFACE'S OWN parameters, so a run on a barrel is built on a
  // cylindrical patch and a run on a datum plane on a planar one, by the same two calls.
  const circumference = 2 * Math.PI * BARREL_RADIUS;
  const doc = barrelBoard({ p0: [0, 15], p1: [circumference / 2, 15] }, ["p0", "p1"]);
  const plan = traceConductorPlan(doc, doc.features.t_mid as PcbTraceFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan) return;
  const patches: { kind: string; outer: number; side: number }[] = [];
  let thickened: number | null = null;
  const occ: ConductorKernel<number> = {
    makeSurfacePatch: (surface, outer, _holes, side) => (
      patches.push({ kind: surface.kind, outer: outer.length, side }), 3
    ),
    thicken: (_s, t1) => ((thickened = t1), 6),
    makeCylinder: () => 5,
    cut: () => 7,
    fuse: () => 8,
  };
  const solid = buildTraceSolid(occ, plan);
  assert.equal(solid, 6, "ONE body");
  assert.equal(patches.length, 1, "the barrel is one chart, so the copper is one patch");
  assert.equal(patches[0]!.kind, "cylinder", "…built on the CYLINDER, not on a plane near it");
  assert.equal(thickened, COPPER.finishedThicknessMm);
  // The boundary is in the surface's own (u,v): u is an ANGLE, so the half-wrap's extreme corners are
  // pi radians apart rather than `circumference / 2` millimetres apart. A patch stated in domain
  // millimetres would be a chord across the barrel — the 24 mm secant `map.ts` warns about.
  const us = plan.patches[0]!.outer.map((p) => p[0]);
  assert.ok(Math.max(...us) - Math.min(...us) - Math.PI < 1e-9, `${Math.max(...us) - Math.min(...us)}`);
});

test("CLAUSE 4 — the ANGLE RULE reaches a curved run too: the ladder is the same ladder", () => {
  // The previous case is a straight run under `any`, where `route`'s output IS the authored polyline
  // — so a branch that skipped the 0D→1D rung for curved sketches would be invisible in it. This one
  // is a 90° run whose route inserts a corner the author never placed. It is the same function, the
  // same operator and the same parameters as a flat run; only the MAP out differs, and that is data.
  const doc = barrelBoard({ p0: [4, 6], p1: [16, 14] }, ["p0", "p1"]);
  const bent = { ...(doc.features.t_mid as PcbTraceFeature), rule: "90" as const };
  const plan = traceConductorPlan({ ...doc, features: { ...doc.features, t_mid: bent } }, bent);
  assert.ok(!("kind" in plan), `refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) return;

  // TWO legs, from ONE authored pair: `route` emitted more geometry than it consumed.
  assert.equal(plan.centrelines[0]!.segments.length, 2);
  // ANCHORED: the elbow is 12 + 8 = 20 mm on a cylinder, which is developable, so the flat length
  // and the length on the part are the same number — and the CHORD would be √(12² + 8²) ≈ 14.4.
  const routed = 12 + 8;
  const deficit = routed - plan.lengthMm;
  assert.ok(deficit >= 0 && deficit / routed < 1e-6, `routed 20 mm, got ${plan.lengthMm}`);
  assert.ok(
    Math.abs(plan.lengthMm - Math.hypot(12, 8)) > 5,
    "the chord is 5.6 mm shorter — the two answers are far apart",
  );
});

test("A LIFT THAT SPLITS THE RUN IS REFUSED — an open circuit nobody drew", () => {
  // A seam is a cut in 2D that is NOT a cut in 3D, and the inverse hazard is a domain with a HOLE in
  // it: a run whose two ends are on charts and whose middle is on nothing. `liftPath` reports that
  // honestly as two separate conductors, and admitting them would give the design a break in the
  // middle of a trace, in a net that still looks routed.
  //
  // The fixture is the bevel atlas WITH ITS MIDDLE CHART REMOVED — an atlas that lost a face, which
  // is a real state (a deleted face, a chart that failed to fit) and the only shipped way to get a
  // non-convex domain. The five bevel charts and the barrel tile rectangles, so no run across them
  // can leave the atlas, and a test built on one could never have reached this branch.
  const full = bevelAtlas();
  const gapped = { ...full, charts: full.charts.filter((c) => c.id !== "web") };
  assert.equal(gapped.charts.length, full.charts.length - 1, "the fixture edit must actually apply");

  let doc = newDocument("gap");
  doc = addFeature(doc, {
    id: "s_gap",
    name: "s_gap",
    type: "sketch",
    plane: { type: "unwrap", domain: gapped },
    sketch: sketchWith({ a: [-5, 10], b: [15, 10] }),
  } as SketchFeature);
  const trace: PcbTraceFeature = {
    id: "t_gap",
    name: "t_gap",
    type: "pcbTrace",
    path: { sketch: "s_gap", points: ["a", "b"] },
    layer: { name: "Surface.Cu" },
    rule: "any",
    width: 0.2,
    conductor: COPPER,
    operation: "new",
  };
  doc = addFeature(doc, trace);

  const plan = traceConductorPlan(doc, doc.features.t_gap as PcbTraceFeature);
  assert.ok("kind" in plan && plan.kind === "refuse", "a split lift must not become a conductor");
  if (!("kind" in plan)) return;
  assert.equal(plan.code, "lift-split-the-conductor");
  assert.match(plan.detail, /2 separate conductor/);
  assert.match(plan.detail, /open nobody drew/);

  // MUST-FAIL CONTROL: the SAME run on the intact atlas is one conductor and plans fine, so the
  // refusal is about the hole rather than about the run.
  let ok = newDocument("full");
  ok = addFeature(ok, {
    id: "s_gap",
    name: "s_gap",
    type: "sketch",
    plane: { type: "unwrap", domain: full },
    sketch: sketchWith({ a: [-5, 10], b: [15, 10] }),
  } as SketchFeature);
  ok = addFeature(ok, trace);
  const fine = traceConductorPlan(ok, ok.features.t_gap as PcbTraceFeature);
  assert.ok(!("kind" in fine), "the intact atlas plans the same run");
  if ("kind" in fine || fine.mount.kind !== "unwrap") return;
  assert.equal(fine.mount.lift.conductors.length, 1);
});
