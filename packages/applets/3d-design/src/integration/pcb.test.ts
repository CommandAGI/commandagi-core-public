/**
 * THE PCB CONDUCTOR ACCEPTANCE GATE — terminal producers, the 2D→3D rung, and L3.
 *
 * The board below is a two-layer stack with two copper-layer planes 1.6 mm apart, one placed
 * component with two pads, one through via, one plated hole and one mechanical hole. It is small
 * enough to read and large enough that every clause has something to be wrong about.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type {
  CopperLayerRef,
  DatumPlane,
  ExternalPartRef,
  GenerateViaFeature,
  HoleFeature,
  PcbTraceFeature,
  PlatedHoleFeature,
  SketchFeature,
  ThreeDDocument,
  Vec3,
} from "@commandagi/3d-core/types";
import type { Id } from "@commandagi/3d-core/ids";
import type { ConductorElectrical } from "@commandagi/3d-core/materials";
import { emptySketch, type Sketch, type SketchPoint } from "@commandagi/3d-core/sketch/types";
import {
  COPPER_CONDUCTIVITY_S_PER_M,
  conductorBodyMeta,
  regionRings,
  resolveBodyMeta,
  resolveDocumentBodyMeta,
  traceConductorPlan,
  unstatedConductorProperty,
  viaPlan,
} from "@commandagi/3d-core/conductor";
import {
  TerminalError,
  conductorOwnedPads,
  documentPads,
  padId,
  terminalPadsOf,
} from "@commandagi/3d-core/terminals";
import {
  bindTraceEndpoint,
  conductorsThrough,
  danglingBindings,
  netOfPad,
  padsAreConnected,
  realisedNets,
  strandedBindings,
  unbindTracePoint,
  unboundEndpoints,
} from "@commandagi/3d-core/binding";
import { addSketchConstraint, constraintReachesBackwards } from "@commandagi/3d-core/solve-chain";
// The PRODUCTION writer of `sketch.constraints`, asserted here rather than only the model door — the
// model door had no caller in the product at all.
import { insertConstraint } from "../ui/model/sketch/edit";
import {
  featureAncestors,
  featureDependencies,
  featureDescendants,
  evaluationOrder,
} from "@commandagi/3d-core/feature-graph";
// The alphabet is READ from the canonical op rather than restated here. That is what makes the
// expectations below total over it: a fourth routing rule landing in `packages/domain/2d-core` fails this
// test loudly instead of being silently untested — and it is why `check-graphics-substrate` rule 5a
// exempts a file that imports the geometry ladder.
import { ROUTING_RULES, type RoutingRule } from "@commandagi/2d-core/geometry/route";

/* ── the fixture ─────────────────────────────────────────────────────────────────────────────────── */

/** 1 oz copper on FR-4: 0.035 mm foil, Dk 4.4. Stated per conductor, never defaulted anywhere. */
const COPPER: ConductorElectrical = {
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};

const F_CU: CopperLayerRef = { name: "F.Cu", plane: "plane_fcu" };
const B_CU: CopperLayerRef = { name: "B.Cu", plane: "plane_bcu" };

function layerPlanes(): Record<Id, DatumPlane> {
  return {
    // Two copper planes, normal +Z, 1.6 mm apart — the finished board thickness.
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
  };
}

function sketchWith(pts: Record<Id, [number, number]>): Sketch {
  const sketch = emptySketch();
  for (const [id, [x, y]] of Object.entries(pts)) {
    sketch.points[id] = { id, x, y } as SketchPoint;
    sketch.pointOrder.push(id);
  }
  return sketch;
}

function sketchFeature(id: Id, plane: Id, pts: Record<Id, [number, number]>): SketchFeature {
  return { id, name: id, type: "sketch", plane: { type: "datum", plane }, sketch: sketchWith(pts) };
}

/**
 * A two-layer board: R1 with two F.Cu pads, a through via, a plated hole, a mechanical hole, and a
 * trace sketch on F.Cu whose two points are the run's ends.
 */
function board(): ThreeDDocument {
  let doc = newDocument("board");
  doc = { ...doc, planes: { ...doc.planes, ...layerPlanes() } };

  const r1: ExternalPartRef = {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [10, 0, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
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

  const viaSketch = sketchFeature("s_via", "plane_fcu", { p_via: [30, 0] });
  const via: GenerateViaFeature = {
    id: "via1",
    name: "Via1",
    type: "generateVia",
    at: { sketch: "s_via", points: ["p_via"] },
    layers: [F_CU, B_CU],
    drillMm: 0.3,
    padDiameterMm: 0.6,
    conductor: COPPER,
    operation: "new",
  };

  const phSketch = sketchFeature("s_ph", "plane_fcu", { p_ph: [50, 0] });
  const plated: PlatedHoleFeature = {
    id: "ph1",
    name: "PlatedHole1",
    type: "platedHole",
    at: { sketch: "s_ph", points: ["p_ph"] },
    layers: [F_CU, B_CU],
    drillMm: 0.9,
    padDiameterMm: 1.6,
    conductor: COPPER,
    operation: "new",
  };

  // A MECHANICAL hole. Band ①, subtractive, no pad — and this fixture exists to prove it stays there.
  const mount: HoleFeature = {
    id: "mount1",
    name: "MountingHole",
    type: "hole",
    face: { feature: "board", kind: "face", signature: { point: [0, 0, 1.6], area: 1 } } as never,
    diameter: 3.2,
    depth: 2,
    through: true,
    style: "simple",
  };

  const traceSketch = sketchFeature("s_t1", "plane_fcu", { a: [9, 0], b: [30, 0] });
  const trace: PcbTraceFeature = {
    id: "t1",
    name: "Trace1",
    type: "pcbTrace",
    path: { sketch: "s_t1", points: ["a", "b"] },
    layer: F_CU,
    rule: "45",
    width: 0.25,
    conductor: COPPER,
    operation: "new",
  };

  for (const f of [r1, viaSketch, via, phSketch, plated, mount, traceSketch, trace]) {
    doc = addFeature(doc, f as never);
  }
  return doc;
}

const padOf = (producer: Id, layer: string, local: string): string => padId(producer, layer, local);

/* ── CLAUSE 1 — a 2D region extrudes to a body carrying copper AND electrical properties ─────────── */

test("clause 1 — the copper conductivity constant is anchored on IEC 60028, not on this code", () => {
  // 100 % IACS is defined as a RESISTIVITY of exactly 1/58 Ω·mm²/m at 20 °C. One Ω·mm²/m is 1e-6 Ω·m,
  // so the published resistivity is (1/58)e-6 Ω·m. This asserts the reciprocal of THAT, so a typo in
  // the constant fails rather than becoming the new truth.
  const publishedResistivityOhmM = (1 / 58) * 1e-6;
  assert.ok(
    Math.abs(1 / publishedResistivityOhmM - COPPER_CONDUCTIVITY_S_PER_M) <
      COPPER_CONDUCTIVITY_S_PER_M * 1e-12,
    `IEC 60028 gives σ = ${1 / publishedResistivityOhmM} S/m; the constant says ${COPPER_CONDUCTIVITY_S_PER_M}`,
  );
});

test("clause 1 — a trace routes, offsets and states an extrusion through its finished thickness", () => {
  const doc = board();
  const plan = traceConductorPlan(doc, doc.features.t1 as PcbTraceFeature);
  assert.ok(!("kind" in plan), `the plan must not be a refusal: ${JSON.stringify(plan)}`);
  if ("kind" in plan) return;

  // The two points are collinear in +u, so a 45° route emits ONE segment: the rule adds geometry only
  // where the pair is not already legal.
  assert.equal(plan.centrelines[0]!.segments.length, 1);
  assert.ok(Math.abs(plan.lengthMm - 21) < 1e-9, `centreline is 21 mm, got ${plan.lengthMm}`);

  // The extrusion travels the conductor's own finished thickness — 1 oz copper, 0.035 mm.
  assert.equal(plan.distanceMm, 0.035);
  assert.equal(plan.mount.kind, "plane");
  if (plan.mount.kind !== "plane") return;
  assert.equal(plan.mount.plane, "plane_fcu");
  // …and the plane travels as the SURFACE it is, which is what makes a flat conductor an atlas of
  // ONE chart rather than a case the kernel rung tests for.
  assert.equal(plan.mount.surface.kind, "plane");
  assert.deepEqual(plan.mount.surface.axis, [0, 0, 1]);
  assert.equal(plan.layer, "F.Cu");

  // AND IT TRACKS THE DECLARATION. Asserting the fixture's own number alone cannot tell "reads the
  // conductor" from "returns 0.035" — measured: a mutation replacing the read with the literal
  // SURVIVED the assertion above. Two ounces of copper is 0.070 mm and the extrusion must follow.
  const heavy = {
    ...(doc.features.t1 as PcbTraceFeature),
    conductor: { ...COPPER, finishedThicknessMm: 0.07 },
  };
  const heavyPlan = traceConductorPlan({ ...doc, features: { ...doc.features, t1: heavy } }, heavy);
  assert.ok(!("kind" in heavyPlan));
  if ("kind" in heavyPlan) return;
  assert.equal(heavyPlan.distanceMm, 0.07);

  // The region is a 21 × 0.25 mm rectangle with butt caps: area is the closed form, not this code's.
  const { outer, holes } = regionRings(plan.regions[0]!);
  assert.equal(holes.length, 0);
  let area2 = 0;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i]!;
    const q = outer[(i + 1) % outer.length]!;
    area2 += p[0] * q[1] - q[0] * p[1];
  }
  assert.ok(
    Math.abs(Math.abs(area2) / 2 - 21 * 0.25) < 1e-6,
    `outline area should be 21 × 0.25 = 5.25 mm², got ${Math.abs(area2) / 2}`,
  );
});

test("clause 1 — the produced body's BodyMeta carries copper AND σ, thickness and ε_r", () => {
  const doc = board();
  const meta = conductorBodyMeta(doc.features.t1 as PcbTraceFeature);
  assert.equal(meta.material?.preset, "copper");
  assert.deepEqual(meta.electrical, COPPER);

  // And it is what ANYTHING READING BodyMeta gets for a body this feature produced — the resolution
  // every mass readout and materials panel goes through, keyed on the body's feature LINEAGE because
  // `body_N` is minted by the rebuild.
  const resolved = resolveBodyMeta(doc, "body_3", ["s_t1", "t1"]);
  assert.equal(resolved?.material?.preset, "copper");
  assert.equal(resolved?.electrical?.conductivitySPerM, COPPER_CONDUCTIVITY_S_PER_M);
  assert.equal(resolved?.electrical?.finishedThicknessMm, 0.035);
  assert.equal(resolved?.electrical?.dielectricEpsR, 4.4);

  // A body with no conductor in its lineage is untouched — this is not a global default.
  assert.equal(resolveBodyMeta(doc, "body_9", ["mount1"]), undefined);

  // An explicit per-body entry still wins field by field.
  const renamed = { ...doc, bodyMeta: { body_3: { name: "GND pour" } } };
  const merged = resolveBodyMeta(renamed, "body_3", ["t1"]);
  assert.equal(merged?.name, "GND pour");
  assert.equal(merged?.electrical?.conductivitySPerM, COPPER_CONDUCTIVITY_S_PER_M);
});

test("clause 1 — an unstated electrical property is REFUSED, naming it, never defaulted", () => {
  assert.equal(unstatedConductorProperty(COPPER), null);
  assert.match(
    unstatedConductorProperty({ ...COPPER, conductivitySPerM: undefined as never }) ?? "",
    /conductivitySPerM/,
  );
  assert.match(
    unstatedConductorProperty({ ...COPPER, finishedThicknessMm: 0 }) ?? "",
    /finishedThicknessMm/,
  );
  assert.match(
    unstatedConductorProperty({ ...COPPER, dielectricEpsR: 0.5 }) ?? "",
    /dielectricEpsR/,
  );
  assert.match(unstatedConductorProperty(undefined) ?? "", /no electrical block/);

  const doc = board();
  const bad = {
    ...doc,
    features: {
      ...doc.features,
      t1: {
        ...(doc.features.t1 as PcbTraceFeature),
        conductor: { ...COPPER, finishedThicknessMm: 0 },
      },
    },
  };
  const plan = traceConductorPlan(bad, bad.features.t1 as PcbTraceFeature);
  assert.equal("kind" in plan && plan.kind, "refuse");
  assert.equal("code" in plan && plan.code, "conductor-property-unstated");
});

test("clause 1 — the ANGLE RULE is a property of the op: changing it re-routes with nothing redrawn", () => {
  const doc = board();
  // A diagonal run: the same two authored points under three rules.
  const diagonal = {
    ...doc,
    features: {
      ...doc.features,
      s_t1: sketchFeature("s_t1", "plane_fcu", { a: [0, 0], b: [10, 4] }),
      t1: { ...(doc.features.t1 as PcbTraceFeature), rule: "any" as const },
    },
  };
  const seg = (rule: RoutingRule): number => {
    const f = { ...(diagonal.features.t1 as PcbTraceFeature), rule };
    const plan = traceConductorPlan({ ...diagonal, features: { ...diagonal.features, t1: f } }, f);
    assert.ok(!("kind" in plan), `rule ${rule} refused`);
    return "kind" in plan ? -1 : plan.centrelines[0]!.segments.length;
  };
  // A (0,0)→(10,4) run: unconstrained it is one line; orthogonal it is a leg plus a leg; at 45° it is
  // an axis leg that consumes |dx|−|dy| plus the diagonal. Each count is the rule's own definition.
  const expected: Record<RoutingRule, number> = { any: 1, "90": 2, "45": 2 };
  assert.deepEqual(
    Object.keys(expected).sort(),
    [...ROUTING_RULES].sort(),
    "the expectations must be TOTAL over the canonical alphabet, not a subset of it",
  );
  for (const rule of ROUTING_RULES) {
    assert.equal(seg(rule), expected[rule], `rule ${rule}`);
  }
});

test("clause 1 — a trace sketched somewhere other than its layer plane is REFUSED", () => {
  const doc = board();
  const wrong: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_t1: sketchFeature("s_t1", "plane_bcu", { a: [9, 0], b: [30, 0] }),
    },
  };
  const plan = traceConductorPlan(wrong, wrong.features.t1 as PcbTraceFeature);
  assert.equal("kind" in plan && plan.code, "sketch-not-on-its-layer-plane");
});

test("clause 1 — a region's OUTER ring is the LARGEST by area, never whichever came first", () => {
  // An annulus with the hole listed FIRST. A closed centreline offsets to exactly this, and which ring
  // `strokeToPath` emits first is its business — `Region.rings` distinguishes them by WINDING, not by
  // position, so "ring zero is the outer one" is an assumption about the producer. Measured: a
  // mutation replacing the area scan with `0` SURVIVED a suite that only ever offset an OPEN chain.
  const square = (r: number) => [
    { x: -r, y: -r },
    { x: r, y: -r },
    { x: r, y: r },
    { x: -r, y: r },
  ];
  const { outer, holes } = regionRings({ rings: [square(1), square(10)] });
  assert.equal(holes.length, 1);
  assert.deepEqual(
    outer.map(([x]) => Math.abs(x)),
    [10, 10, 10, 10],
    "the 20 × 20 boundary is the outer ring even though the 2 × 2 hole was listed first",
  );
  assert.deepEqual(
    holes[0]!.map(([x]) => Math.abs(x)),
    [1, 1, 1, 1],
  );

  // A degenerate region is a REFUSAL, not an empty face that silently produces no body.
  assert.throws(() => regionRings({ rings: [] }), /no ring with three or more points/);
  assert.throws(
    () =>
      regionRings({
        rings: [
          [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
          ],
        ],
      }),
    /no ring/,
  );
});

/* ── CLAUSE 2 — a snapped endpoint BINDS, and the net is the binding graph's component ───────────── */

test("clause 2 — snapping a trace endpoint to a pad BINDS it, and the net follows", () => {
  const doc = board();
  const padA = padOf("r1", "F.Cu", "2");
  const padB = padOf("via1", "F.Cu", "p_via");

  // Before: two pads, two separate nets. The trace exists and joins nothing.
  assert.equal(padsAreConnected(doc, padA, padB), false);

  const first = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padA },
  });
  assert.equal(first.kind, "bound", JSON.stringify(first));
  if (first.kind !== "bound") return;
  const second = bindTraceEndpoint(first.doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: padB },
  });
  assert.equal(second.kind, "bound", JSON.stringify(second));
  if (second.kind !== "bound") return;
  const bound = second.doc;

  // THE NET. Two pads that should be one net, are.
  assert.equal(padsAreConnected(bound, padA, padB), true);
  const net = netOfPad(bound, padA);
  assert.deepEqual(
    net?.pads.sort(),
    [
      padA,
      padB,
      padOf("via1", "B.Cu", "p_via"),
      padOf("t1", "F.Cu", "a"),
      padOf("t1", "F.Cu", "b"),
    ].sort(),
  );
  assert.deepEqual(net?.conductors, ["t1", "via1"]);

  // The via's OTHER pad came along because a barrel is one piece of copper — not because anything
  // measured a distance. R1's other pad did not: a component is not a conductor.
  assert.equal(padsAreConnected(bound, padA, padOf("r1", "F.Cu", "1")), false);
  assert.equal(padsAreConnected(bound, padA, padOf("via1", "B.Cu", "p_via")), true);

  // Stated directly as well as observed, because the observation above is reachable another way: the
  // net loop only asks CONDUCTORS what they own, so a mutation making a component own its pads was
  // inert there and SURVIVED. A resistor's two pads are emphatically not shorted.
  assert.deepEqual(conductorOwnedPads(doc, doc.features.r1!), []);
  assert.equal(conductorOwnedPads(doc, doc.features.via1!).length, 2);
  assert.deepEqual(
    conductorOwnedPads(doc, doc.features.t1!).map((p) => p.id),
    [padOf("t1", "F.Cu", "a"), padOf("t1", "F.Cu", "b")],
    "a trace owns precisely its authored path terminals",
  );
  assert.deepEqual(conductorOwnedPads(doc, doc.features.mount1!), []);

  // The BINDING is what did it. Both halves were written: the electrical edge…
  assert.deepEqual((bound.features.t1 as PcbTraceFeature).bindings, [
    { point: "a", pad: padA },
    { point: "b", pad: padB },
  ]);
  // …and the geometric one, so the endpoint follows the pad through the solve chain.
  const pinned = (bound.features.s_t1 as SketchFeature).sketch.points.a!.pin;
  assert.equal(pinned?.target.kind, "pad");
  assert.equal(pinned?.anchor, "center");
});

test("clause 2 — a binding is a DEPENDENCY EDGE, so band ② precedes band ③ by construction", () => {
  const doc = board();
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;

  // The trace sketch now DEPENDS on the component that made the pad — nobody wrote an ordering rule.
  assert.ok(featureDependencies(bound.doc.features.s_t1!).includes("r1"));
  assert.ok(featureAncestors(bound.doc, "t1").has("r1"));
  const order = evaluationOrder(bound.doc);
  assert.ok(
    order.indexOf("r1") < order.indexOf("s_t1"),
    "the producer must evaluate before the sketch that binds to it",
  );
});

test("clause 2 — the net is structural: it survives points MOVING and appears with no coincidence", () => {
  const doc = board();
  const padA = padOf("r1", "F.Cu", "2");
  const padB = padOf("via1", "F.Cu", "p_via");
  const step = bindTraceEndpoint(doc, { trace: "t1", point: "a", hit: { kind: "pad", pad: padA } });
  assert.equal(step.kind, "bound");
  if (step.kind !== "bound") return;
  const step2 = bindTraceEndpoint(step.doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: padB },
  });
  assert.equal(step2.kind, "bound");
  if (step2.kind !== "bound") return;

  // Drag every point of the run a kilometre away. Under a coincidence derivation the net evaporates;
  // under a binding graph it is untouched, because nothing here ever measured a distance.
  const moved: ThreeDDocument = {
    ...step2.doc,
    features: {
      ...step2.doc.features,
      s_t1: sketchFeature("s_t1", "plane_fcu", { a: [1e6, 1e6], b: [2e6, 2e6] }),
    },
  };
  assert.equal(padsAreConnected(moved, padA, padB), true);

  // ── AND TWO PADS AT EXACTLY THE SAME COORDINATES, UNBOUND, ARE STILL TWO NETS ─────────────────
  //
  // This is clause 2's must-fail control and it has to be EXACT. It used to put the via at (9, 0)
  // with the comment "right on top of R1 pad 2" — but R1 is placed at x = 10 and pad "2" carries a
  // footprint offset of +1, so padA is at (11, 0) and the two were TWO MILLIMETRES APART. The
  // assertion passed for a reason unrelated to the claim, and a genuine coincidence union added to
  // `realisedNets` SURVIVED the whole suite (32 executed, 0 failed). The coordinates are now read
  // back from the pads themselves and asserted equal before the connectivity question is asked, so
  // the control cannot drift out of coincidence again without failing loudly.
  const viaPadId = padOf("via1", "F.Cu", "p_via");
  const at = (d: ThreeDDocument, id: string): [number, number] =>
    documentPads(d).find((p) => p.id === id)!.at;
  const target = at(doc, padA);
  const coincident: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_via: sketchFeature("s_via", "plane_fcu", { p_via: target }),
    },
  };
  assert.deepEqual(
    at(coincident, viaPadId),
    target,
    "the control is only a control if the two pads are at the SAME point",
  );
  assert.equal(
    padsAreConnected(coincident, padA, viaPadId),
    false,
    "two pads at one coordinate, bound to nothing, are two nets — geometry decides no electricity here",
  );
  // The sharper half: they must not become one net when a CONDUCTOR is bound to one of them either.
  // A coincidence union welds through whatever is already there, so the pad that is in a net is where
  // it would show.
  const oneBound = bindTraceEndpoint(coincident, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padA },
  });
  assert.equal(oneBound.kind, "bound");
  if (oneBound.kind !== "bound") return;
  assert.equal(padsAreConnected(oneBound.doc, padA, viaPadId), false);
});

/* ── CLAUSE 3 — a snap to a non-bindable target is REFUSED, and there is no third state ──────────── */

test("clause 3 — every non-bindable snap is refused with a named reason", () => {
  const doc = board();
  const cases: [string, Parameters<typeof bindTraceEndpoint>[1], string][] = [
    [
      "a mechanical hole",
      { trace: "t1", point: "a", hit: { kind: "feature", feature: "mount1" } },
      "snap-target-produces-no-pads",
    ],
    [
      "a bare sketch point",
      { trace: "t1", point: "a", hit: { kind: "point", sketch: "s_t1", point: "b" } },
      "snap-target-is-not-a-terminal",
    ],
    [
      "a pad id that names nothing",
      { trace: "t1", point: "a", hit: { kind: "pad", pad: "nope#1@F.Cu" } },
      "snap-target-pad-unknown",
    ],
    [
      "a pad on another layer",
      { trace: "t1", point: "a", hit: { kind: "pad", pad: padOf("via1", "B.Cu", "p_via") } },
      "snap-target-on-another-layer",
    ],
    [
      "a whole multi-pad component",
      { trace: "t1", point: "a", hit: { kind: "feature", feature: "r1" } },
      "snap-target-pad-not-named",
    ],
    [
      "a point the run does not pass through",
      { trace: "t1", point: "p_via", hit: { kind: "pad", pad: padOf("via1", "F.Cu", "p_via") } },
      "trace-point-not-on-this-run",
    ],
  ];
  for (const [what, req, code] of cases) {
    const out = bindTraceEndpoint(doc, req);
    assert.equal(out.kind, "refused", `${what} must be refused`);
    if (out.kind !== "refused") continue;
    assert.equal(out.code, code, what);
    assert.ok(
      out.detail.length > 40,
      `${what}: a refusal must say what failed, not just name a code`,
    );
  }
});

test("clause 3 — a refused snap changes NOTHING: there is no half-bound state to inspect", () => {
  const doc = board();
  const out = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "feature", feature: "mount1" },
  });
  assert.equal(out.kind, "refused");
  assert.equal((doc.features.t1 as PcbTraceFeature).bindings, undefined);
  assert.equal((doc.features.s_t1 as SketchFeature).sketch.points.a!.pin, undefined);
  assert.deepEqual(unboundEndpoints(doc), [
    { trace: "t1", point: "a" },
    { trace: "t1", point: "b" },
  ]);
});

test("clause 3 — a binding whose pad is DELETED is surfaced, not silently dropped", () => {
  const doc = board();
  const padB = padOf("via1", "F.Cu", "p_via");
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: padB },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;

  const withoutVia = { ...bound.doc, features: { ...bound.doc.features } };
  delete withoutVia.features.via1;
  assert.deepEqual(danglingBindings(withoutVia), [{ trace: "t1", point: "b", pad: padB }]);
  // And it joins nothing — a dangling reference is not quietly treated as a connection.
  assert.equal(netOfPad(withoutVia, padB), null);
});

test("clause 3 — a dangling binding does NOT bridge two live nets through the pad that is gone", () => {
  // The sharp version of the previous test. `netOfPad(gonePad)` returning null is satisfied even by a
  // union-find that HAPPILY joins a ghost key (the ghost is simply not in any bucket) — measured: a
  // mutation dropping the existence check SURVIVED that assertion. What it cannot survive is two
  // conductors bound to the SAME deleted pad, which a ghost node silently welds into one net.
  let doc = board();
  doc = addFeature(doc, sketchFeature("s_t2", "plane_fcu", { c: [40, 0], d: [55, 0] }) as never);
  doc = addFeature(doc, {
    id: "t2",
    name: "Trace2",
    type: "pcbTrace",
    path: { sketch: "s_t2", points: ["c", "d"] },
    layer: F_CU,
    rule: "45",
    width: 0.25,
    conductor: COPPER,
    operation: "new",
  } as never);

  const viaPad = padOf("via1", "F.Cu", "p_via");
  const one = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: viaPad },
  });
  assert.equal(one.kind, "bound");
  if (one.kind !== "bound") return;
  const two = bindTraceEndpoint(one.doc, {
    trace: "t2",
    point: "c",
    hit: { kind: "pad", pad: viaPad },
  });
  assert.equal(two.kind, "bound");
  if (two.kind !== "bound") return;
  // Now bind each trace's far end to a REAL pad, so both have something live to be joined THROUGH.
  const three = bindTraceEndpoint(two.doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(three.kind, "bound");
  if (three.kind !== "bound") return;
  const four = bindTraceEndpoint(three.doc, {
    trace: "t2",
    point: "d",
    hit: { kind: "pad", pad: padOf("ph1", "F.Cu", "p_ph") },
  });
  assert.equal(four.kind, "bound");
  if (four.kind !== "bound") return;

  // With the via present they really are one net — that is what a via is for.
  assert.equal(
    padsAreConnected(four.doc, padOf("r1", "F.Cu", "2"), padOf("ph1", "F.Cu", "p_ph")),
    true,
  );

  // Delete it. Two dangling bindings remain, and they must join NOTHING to nothing.
  const gone = { ...four.doc, features: { ...four.doc.features } };
  delete gone.features.via1;
  assert.equal(danglingBindings(gone).length, 2);
  assert.equal(
    padsAreConnected(gone, padOf("r1", "F.Cu", "2"), padOf("ph1", "F.Cu", "p_ph")),
    false,
    "a deleted pad is a dangling reference, not a wire — bridging through it is an open nobody drew",
  );
});

/* ── CLAUSE 4/5 — the via: pads on every layer, and an ancestor of several sketches ──────────────── */

test("clause 4 — a via produces a barrel body and a pad on EVERY layer it touches", () => {
  const doc = board();
  const via = doc.features.via1 as GenerateViaFeature;
  const pads = terminalPadsOf(doc, via);
  assert.equal(pads?.length, 2);
  assert.deepEqual(pads?.map((p) => p.layer).sort(), ["B.Cu", "F.Cu"]);
  assert.deepEqual(
    pads?.map((p) => p.at),
    [
      [30, 0],
      [30, 0],
    ],
  );

  const plan = viaPlan(doc, via);
  assert.ok(!("kind" in plan), JSON.stringify(plan));
  if ("kind" in plan) return;
  assert.equal(plan.barrels.length, 1);
  const barrel = plan.barrels[0]!;
  assert.equal(barrel.drillMm, 0.3);
  assert.equal(barrel.padDiameterMm, 0.6);

  // ── THE BARREL'S SPAN, DERIVED FROM W4's CONVENTION RATHER THAN FROM THIS CODE ────────────────
  //
  // The anchor is `packages/applets/eda/src/model/layer-stack.ts`'s `DatumElevation.offsetMm`: "from the
  // datum conductor's bottom face to THIS layer's bottom face, positive upward", which is what
  // `layer-planes.ts` generates every layer plane from. So a LAYER PLANE IS THAT LAYER'S BOTTOM FACE,
  // and a trace's copper extrudes along +n from it — each layer's copper occupies [E, E + t]. That
  // is a second derivation, and it is the one the numbers below are computed from, not read off the
  // implementation's comment.
  const t = COPPER.finishedThicknessMm;
  const planes = layerPlanes();
  const slabs = [planes.plane_bcu!, planes.plane_fcu!].map((pl) => {
    const e = pl.origin[2]!; // both planes have normal +Z, so elevation IS z
    return [e, e + t] as const;
  });
  const bottom = Math.min(...slabs.map((sl) => sl[0]));
  const top = Math.max(...slabs.map((sl) => sl[1]));
  assert.ok(
    Math.abs(barrel.fromElevationMm - bottom) < 1e-12,
    `the barrel's bottom face is the bottom copper's bottom face (${bottom}), got ${barrel.fromElevationMm}`,
  );
  assert.ok(
    Math.abs(barrel.toElevationMm - top) < 1e-12,
    `the barrel's top face is the top copper's top face (${top}), got ${barrel.toElevationMm}`,
  );
  assert.ok(Math.abs(barrel.lengthMm - (top - bottom)) < 1e-12, `got ${barrel.lengthMm}`);
  // 1.6 + 0.035 = 1.635, and NOT 1.6 + 2×0.035: the second thickness would put 35 µm of copper
  // sticking out of the back of the board, which is what the first implementation of this did.
  assert.ok(Math.abs(barrel.lengthMm - 1.635) < 1e-12, `got ${barrel.lengthMm}`);
  // Placed in F.Cu (z = 1.6), the barrel starts 1.6 mm below the placement plane — flush with B.Cu.
  assert.ok(Math.abs(barrel.axisOffsetMm - -1.6) < 1e-12, `got ${barrel.axisOffsetMm}`);
});

test("clause 4 — the barrel's centre is READ from the sketch point, so a solve moves the via", () => {
  const doc = board();
  const before = viaPlan(doc, doc.features.via1 as GenerateViaFeature);
  assert.ok(!("kind" in before));
  if ("kind" in before) return;
  assert.deepEqual(before.barrels[0]!.at, [30, 0]);

  // Exactly what PlaneGCS does: write a solved coordinate onto the point.
  const solved: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_via: sketchFeature("s_via", "plane_fcu", { p_via: [31.5, -2] }),
    },
  };
  const after = viaPlan(solved, solved.features.via1 as GenerateViaFeature);
  assert.ok(!("kind" in after));
  if ("kind" in after) return;
  assert.deepEqual(
    after.barrels[0]!.at,
    [31.5, -2],
    "a second copy of the position would go stale here",
  );
  // And its pads moved with it, for the same reason.
  assert.deepEqual(terminalPadsOf(solved, solved.features.via1!)?.[0]?.at, [31.5, -2]);
});

test("clause 4 — a via that joins one layer, or has no annulus, is REFUSED", () => {
  const doc = board();
  const via = doc.features.via1 as GenerateViaFeature;
  const one = viaPlan(
    { ...doc, features: { ...doc.features, via1: { ...via, layers: [F_CU] } } },
    {
      ...via,
      layers: [F_CU],
    },
  );
  assert.equal("kind" in one && one.code, "barrel-spans-one-layer");

  const flat = viaPlan(
    { ...doc, features: { ...doc.features, via1: { ...via, padDiameterMm: 0.3 } } },
    { ...via, padDiameterMm: 0.3 },
  );
  assert.equal("kind" in flat && flat.code, "via-annulus-not-positive");
});

test("clause 5 — one via is an ancestor of SEVERAL sketches at once, in one DAG", () => {
  let doc = board();
  // A second trace, on the BACK copper, bound to the same via's B.Cu pad.
  doc = addFeature(doc, sketchFeature("s_t2", "plane_bcu", { c: [30, 0], d: [45, 0] }) as never);
  doc = addFeature(doc, {
    id: "t2",
    name: "Trace2",
    type: "pcbTrace",
    path: { sketch: "s_t2", points: ["c", "d"] },
    layer: B_CU,
    rule: "45",
    width: 0.25,
    conductor: COPPER,
    operation: "new",
  } as never);

  const front = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: padOf("via1", "F.Cu", "p_via") },
  });
  assert.equal(front.kind, "bound");
  if (front.kind !== "bound") return;
  const both = bindTraceEndpoint(front.doc, {
    trace: "t2",
    point: "c",
    hit: { kind: "pad", pad: padOf("via1", "B.Cu", "p_via") },
  });
  assert.equal(both.kind, "bound", JSON.stringify(both));
  if (both.kind !== "bound") return;

  // ONE via, TWO descendant sketches. A timeline would have had to pick an order between them.
  const descendants = featureDescendants(both.doc, "via1");
  assert.ok(descendants.has("s_t1"), "F.Cu sketch descends from the via");
  assert.ok(descendants.has("s_t2"), "B.Cu sketch descends from the via");
  assert.equal(
    featureAncestors(both.doc, "s_t1").has("s_t2"),
    false,
    "the two sketches are unordered",
  );
  assert.equal(
    featureAncestors(both.doc, "s_t2").has("s_t1"),
    false,
    "the two sketches are unordered",
  );

  // The through connection is one net across both layers.
  assert.equal(
    padsAreConnected(both.doc, padOf("via1", "F.Cu", "p_via"), padOf("via1", "B.Cu", "p_via")),
    true,
  );
  const net = netOfPad(both.doc, padOf("via1", "F.Cu", "p_via"));
  assert.deepEqual(net?.conductors.sort(), ["t1", "t2", "via1"]);
});

/* ── CLAUSE 6 — a 2D constraint that would move a 3D component is REFUSED, naming the cycle ─────── */

test("clause 6 — a constraint over only pin-driven points is REFUSED, naming the cycle", () => {
  const doc = board();
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  // Pin the OTHER end too, to the via, so both ends of the run are model-driven.
  const twice = bindTraceEndpoint(bound.doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: padOf("via1", "F.Cu", "p_via") },
  });
  assert.equal(twice.kind, "bound");
  if (twice.kind !== "bound") return;

  // "Make this run exactly 15 mm long" — between two points the MODEL places. The only way to satisfy
  // it is to move R1 or the via, which is the reverse of the solve chain.
  const backwards = constraintReachesBackwards(twice.doc, "s_t1", {
    id: "c1",
    kind: "distance",
    entities: ["a", "b"],
    value: 15,
  });
  assert.ok(backwards, "a constraint over two pin-driven points must be refused");
  assert.match(backwards!.message, /assembly mate/i);
  assert.match(backwards!.message, /R1|via1|Via1/);
  assert.ok(backwards!.path.includes("s_t1"));
  assert.ok(backwards!.path.includes("r1") || backwards!.path.includes("via1"));
  assert.throws(
    () =>
      addSketchConstraint(twice.doc, "s_t1", {
        id: "c1",
        kind: "distance",
        entities: ["a", "b"],
        value: 15,
      }),
    /assembly mate/i,
  );
});

test("clause 6 — ONE pinned point and one free point is ordinary and is NOT refused", () => {
  const doc = board();
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  // "Keep the far end 0.5 mm from the pad" — the free end moves, and that is the forward chain.
  const ok = constraintReachesBackwards(bound.doc, "s_t1", {
    id: "c2",
    kind: "distance",
    entities: ["a", "b"],
    value: 0.5,
  });
  assert.equal(ok, null);
  const next = addSketchConstraint(bound.doc, "s_t1", {
    id: "c2",
    kind: "distance",
    entities: ["a", "b"],
    value: 0.5,
  });
  assert.ok((next.features.s_t1 as SketchFeature).sketch.constraints.c2);
});

test("clause 6 — a `fixed` point is a 2D statement and does not make a constraint a reverse edge", () => {
  const doc = board();
  const frozen: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_t1: {
        ...(doc.features.s_t1 as SketchFeature),
        sketch: {
          ...(doc.features.s_t1 as SketchFeature).sketch,
          points: {
            a: { id: "a", x: 9, y: 0, fixed: true },
            b: { id: "b", x: 30, y: 0, fixed: true },
          },
        },
      },
    },
  };
  assert.equal(
    constraintReachesBackwards(frozen, "s_t1", {
      id: "c3",
      kind: "distance",
      entities: ["a", "b"],
      value: 15,
    }),
    null,
  );
});

/* ── CLAUSE 7 — a plated hole is a terminal producer; a mechanical hole is not ───────────────────── */

test("clause 7 — a plated hole produces pads on every copper layer it passes through", () => {
  const doc = board();
  const pads = terminalPadsOf(doc, doc.features.ph1!);
  assert.equal(pads?.length, 2);
  assert.deepEqual(
    pads?.map((p) => p.kind),
    ["platedHole", "platedHole"],
  );
  // Its barrel joins them, so a plated hole is a through connection like a via.
  assert.equal(
    padsAreConnected(doc, padOf("ph1", "F.Cu", "p_ph"), padOf("ph1", "B.Cu", "p_ph")),
    true,
  );
});

test("clause 7 — a MECHANICAL hole produces no pad and cannot reach a netlist", () => {
  const doc = board();
  // By shape, not by a check: `hole` is not a terminal producer, so it mints no pad id at all.
  assert.equal(terminalPadsOf(doc, doc.features.mount1!), null);
  assert.equal(
    documentPads(doc).some((p) => p.producer === "mount1"),
    false,
  );
  // So no net anywhere in the document can name it…
  for (const net of realisedNets(doc)) {
    for (const pad of net.pads)
      assert.ok(!pad.startsWith("mount1"), `mount1 reached net ${net.id}`);
  }
  // …and a snap to it is refused, naming the split rather than doing nothing.
  const out = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "feature", feature: "mount1" },
  });
  assert.equal(out.kind === "refused" && out.code, "snap-target-produces-no-pads");
  assert.match(out.kind === "refused" ? out.detail : "", /platedHole/);
});

test("clause 7 — the document's pad census names exactly the four producers it should", () => {
  const doc = board();
  const pads = documentPads(doc);
  assert.deepEqual(
    [...new Set(pads.map((p) => p.producer))].sort(),
    ["ph1", "r1", "t1", "via1"],
    "component + via + plated hole + named trace points, and nothing else",
  );
  assert.equal(
    pads.length,
    8,
    "2 component pads + 2 via pads + 2 plated-hole pads + 2 named trace points",
  );
  // A part with no footprint is not a producer either — the same law, stated once.
  const mech = {
    ...doc,
    features: {
      ...doc.features,
      r1: { ...(doc.features.r1 as ExternalPartRef), footprint: undefined },
    },
  };
  assert.equal(terminalPadsOf(mech, mech.features.r1!), null);
});

test("clause 7 — a component pad's position is its PLACEMENT plus its footprint offset", () => {
  const doc = board();
  const pads = terminalPadsOf(doc, doc.features.r1!) ?? [];
  // R1 sits at x = 10 in the F.Cu plane (origin [0,0,1.6], u = +X, v = n × u = +Y).
  assert.deepEqual(
    pads.map((p) => p.at),
    [
      [9, 0],
      [11, 0],
    ],
  );
  // Move the part: the pads follow, which is the first link of the one-directional solve chain.
  const moved = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: {
          position: [20, 5, 1.6] as Vec3,
          quaternion: [0, 0, 0, 1] as [number, number, number, number],
          scale: 1,
        },
      },
    },
  };
  assert.deepEqual(
    terminalPadsOf(moved, moved.features.r1!)?.map((p) => p.at),
    [
      [19, 5],
      [21, 5],
    ],
  );
});

test("clause 7 — a pad follows the placement's ROTATION, not just its translation", () => {
  const doc = board();
  // A 90° rotation about +Z (the board normal): q = [0, 0, sin45°, cos45°].
  const s2 = Math.SQRT1_2;
  const turned = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: {
          position: [10, 0, 1.6] as Vec3,
          quaternion: [0, 0, s2, s2] as [number, number, number, number],
          scale: 1,
        },
      },
    },
  };
  // Closed form: R_z(90°) sends the local offsets (−1, 0) and (+1, 0) to (0, −1) and (0, +1), which
  // the placement then translates to (10, −1) and (10, +1). Nothing here is read off the code — the
  // pre-fix implementation returned [9,0] and [11,0], i.e. the UNROTATED answer, for every rotation.
  const at = terminalPadsOf(turned, turned.features.r1!)?.map((p) => p.at) ?? [];
  assert.equal(at.length, 2);
  for (const [got, want] of [
    [at[0]!, [10, -1]],
    [at[1]!, [10, 1]],
  ] as const) {
    assert.ok(
      Math.abs(got[0] - want[0]) < 1e-9 && Math.abs(got[1] - want[1]) < 1e-9,
      `expected [${want}], got [${got}]`,
    );
  }

  // And the SCALE too: the same transform the body gets (`rebuild.ts`'s mesh transform is scale, then
  // rotate, then translate), so copper and model cannot disagree about where a part is.
  const scaled = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: {
          position: [10, 0, 1.6] as Vec3,
          quaternion: [0, 0, 0, 1] as [number, number, number, number],
          scale: 3,
        },
      },
    },
  };
  assert.deepEqual(
    terminalPadsOf(scaled, scaled.features.r1!)?.map((p) => p.at),
    [
      [7, 0],
      [13, 0],
    ],
  );
});

test("clause 7 — a footprint TIPPED OFF its layer plane is REFUSED, not flattened", () => {
  const doc = board();
  // 90° about +X: the part's local Z now lies IN the board plane, so its footprint does not.
  const s2 = Math.SQRT1_2;
  const tipped = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: {
          position: [10, 0, 1.6] as Vec3,
          quaternion: [s2, 0, 0, s2] as [number, number, number, number],
          scale: 1,
        },
      },
    },
  };
  assert.throws(
    () => terminalPadsOf(tipped, tipped.features.r1!),
    (err: unknown) =>
      err instanceof TerminalError &&
      err.code === "footprint-not-parallel-to-its-layer" &&
      /90\.00°/.test(err.message),
    "projecting a tipped footprint drops the out-of-plane component and puts the pad where the copper is not",
  );
});

/* ── L1/L2 — a binding names the POINT, so an ordinary path edit cannot rename what it means ─────── */

test("L2 — a binding survives a MID-ROUTE INSERT, because it names the point and not its index", () => {
  const doc = board();
  const padA = padOf("r1", "F.Cu", "2");
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padA },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;

  // The gesture the brief names as supported: extend the run backwards past its bound end. Under an
  // array INDEX the binding `{endpoint: 0}` silently came to mean the NEW point — the run was in the
  // netlist AND dangling in mid-air, with the pin still on `a`, and nothing reported it.
  const extended: ThreeDDocument = {
    ...bound.doc,
    features: {
      ...bound.doc.features,
      s_t1: {
        ...(bound.doc.features.s_t1 as SketchFeature),
        sketch: {
          ...(bound.doc.features.s_t1 as SketchFeature).sketch,
          points: {
            ...(bound.doc.features.s_t1 as SketchFeature).sketch.points,
            z: { id: "z", x: 0, y: 5 },
          },
        },
      },
      t1: {
        ...(bound.doc.features.t1 as PcbTraceFeature),
        path: { sketch: "s_t1", points: ["z", "a", "b"] },
      },
    },
  };

  const t1 = extended.features.t1 as PcbTraceFeature;
  assert.deepEqual(t1.bindings, [{ point: "a", pad: padA }], "the binding still names `a`");
  assert.equal(padsAreConnected(extended, padA, padA), true);
  assert.equal(netOfPad(extended, padA)?.conductors.includes("t1"), true);
  // `z` is the run's new end and is unbound; `a` is now a MIDDLE point, so it is not an end any more.
  assert.deepEqual(unboundEndpoints(extended), [
    { trace: "t1", point: "z" },
    { trace: "t1", point: "b" },
  ]);
  assert.deepEqual(strandedBindings(extended), []);
});

test("L2 — a binding whose POINT is deleted is stranded, and is surfaced", () => {
  const doc = board();
  const padA = padOf("r1", "F.Cu", "2");
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padA },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  const rerouted: ThreeDDocument = {
    ...bound.doc,
    features: {
      ...bound.doc.features,
      t1: {
        ...(bound.doc.features.t1 as PcbTraceFeature),
        path: { sketch: "s_t1", points: ["b"] },
      },
    },
  };
  assert.deepEqual(strandedBindings(rerouted), [{ trace: "t1", point: "a", pad: padA }]);
});

test("L3 — the door out removes BOTH halves, or it re-creates the state L3 deletes", () => {
  const doc = board();
  const padA = padOf("r1", "F.Cu", "2");
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padA },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;

  assert.deepEqual(
    conductorsThrough(bound.doc, "s_t1", "a").map((c) => c.id),
    ["t1"],
  );
  const out = unbindTracePoint(bound.doc, "t1", "a");
  assert.deepEqual((out.features.t1 as PcbTraceFeature).bindings, []);
  assert.equal((out.features.s_t1 as SketchFeature).sketch.points.a!.pin, undefined);
  assert.equal(netOfPad(out, padA)?.conductors.includes("t1"), false);
});

test("clause 3 — ONE malformed producer elsewhere is a REFUSAL, not an exception", () => {
  // `padIndex` walks every producer and throws on a malformed one. That is right for a document
  // query and wrong for the L3 door: MEASURED before this catch existed, one unrelated bad via made
  // `bindTraceEndpoint` on a HEALTHY trace throw instead of returning one of its two outcomes.
  const doc = board();
  const broken: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      via1: { ...(doc.features.via1 as GenerateViaFeature), layers: [F_CU] },
    },
  };
  const out = bindTraceEndpoint(broken, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(out.kind, "refused");
  assert.equal(out.kind === "refused" && out.code, "barrel-spans-one-layer");
  assert.ok(out.kind === "refused" && out.detail.includes("via1"));
});

test("clause 6 — a pin against a `fixed` point is refused too: the solver moves NEITHER", () => {
  // MEASURED against the real PlaneGCS before this: `distance = 15` between a pad-pinned point and a
  // `fixed` point returned null (accepted), the solve reported `ok`, and the distance stayed 21 mm —
  // verbatim the "silently becomes decoration" failure the guard exists to prevent. `solveSketch`
  // holds a point when `!!p.fixed || !!p.pin`, so IMMOVABLE is the question, not "pinned".
  const doc = board();
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  const frozenFarEnd: ThreeDDocument = {
    ...bound.doc,
    features: {
      ...bound.doc.features,
      s_t1: {
        ...(bound.doc.features.s_t1 as SketchFeature),
        sketch: {
          ...(bound.doc.features.s_t1 as SketchFeature).sketch,
          points: {
            ...(bound.doc.features.s_t1 as SketchFeature).sketch.points,
            b: { id: "b", x: 30, y: 0, fixed: true },
          },
        },
      },
    },
  };
  const refusal = constraintReachesBackwards(frozenFarEnd, "s_t1", {
    id: "c9",
    kind: "distance",
    entities: ["a", "b"],
    value: 15,
  });
  assert.ok(refusal, "nothing in this constraint can move, and one end is a 3D ancestor's");
  assert.match(refusal!.message, /fixed/);
  assert.match(refusal!.message, /assembly mate/i);
});

test("clause 6 — THE PRODUCTION DOOR refuses it: `insertConstraint` is the only writer", () => {
  // The check used to live only in `model/solve-chain.ts`'s `addSketchConstraint`, which the product
  // never called: the store's identically-named action, two Viewport gestures and the auto-constrainer
  // all wrote through `insertConstraint` instead. The guard is now AT the write.
  const doc = board();
  const bound = bindTraceEndpoint(doc, {
    trace: "t1",
    point: "a",
    hit: { kind: "pad", pad: padOf("r1", "F.Cu", "2") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  const twice = bindTraceEndpoint(bound.doc, {
    trace: "t1",
    point: "b",
    hit: { kind: "pad", pad: padOf("via1", "F.Cu", "p_via") },
  });
  assert.equal(twice.kind, "bound");
  if (twice.kind !== "bound") return;

  const sketch = structuredClone((twice.doc.features.s_t1 as SketchFeature).sketch);
  assert.throws(
    () => insertConstraint(sketch, "distance", ["a", "b"], 15),
    /assembly mate/i,
    "the writer every production path goes through must refuse the reverse edge",
  );
  assert.deepEqual(Object.keys(sketch.constraints), [], "and it must write NOTHING");

  // One pinned end and one free end still passes through the same door.
  const half = structuredClone((bound.doc.features.s_t1 as SketchFeature).sketch);
  const id = insertConstraint(half, "distance", ["a", "b"], 0.5);
  assert.ok(half.constraints[id]);
});

test("clause 1 — the RESOLVED MAP is what every reader gets, not `doc.bodyMeta` raw", () => {
  // The renderer, the optimiser's density lookup, the exporter and six panels all read a MAP keyed by
  // body id. `resolveBodyMeta` being right is not enough — a mutation that made the map pass
  // `doc.bodyMeta` straight through SURVIVED the single-body assertions, which is exactly how "a
  // copper trace renders in the default material" shipped in the first place.
  const doc = board();
  const bodies = [
    { bodyId: "body_0", featureIds: ["s_t1", "t1"] },
    { bodyId: "body_1", featureIds: ["mount1"] },
  ];
  const map = resolveDocumentBodyMeta(doc, bodies);
  assert.equal(map.body_0?.material?.preset, "copper");
  assert.equal(map.body_0?.electrical?.finishedThicknessMm, 0.035);
  assert.equal(map.body_0?.name, "Trace1");
  assert.equal(map.body_1, undefined, "a body with no conductor in its lineage gains nothing");

  // An authored entry still wins field by field, and a body nobody rebuilt survives the pass.
  const authored = {
    ...doc,
    bodyMeta: { body_0: { name: "GND pour" }, body_7: { visible: false } },
  };
  const merged = resolveDocumentBodyMeta(authored, bodies);
  assert.equal(merged.body_0?.name, "GND pour");
  assert.equal(merged.body_0?.material?.preset, "copper");
  assert.equal(merged.body_7?.visible, false);
});
