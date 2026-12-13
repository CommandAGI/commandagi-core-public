/**
 * THE W7/W8 ACCEPTANCE GATE — PCB mode: bands, the angle rule on the op, ghosts, and the drag that
 * writes back to the mate.
 *
 * The fixture is the two-layer board `pcb.test.ts` uses, with two changes that are the whole point:
 * R1 is HELD by a planar assembly constraint on the F.Cu layer plane, and the trace's first endpoint
 * is PINNED to R1's pad 1. So the solve chain
 *
 *     mate parameters → placement → pad (u,v) → pinned sketch point → route → region
 *
 * is closed, kernel-free, and every clause below walks some of it.
 *
 * Every expected number is a closed form off the DECLARED footprint, never a reading of this code's
 * output — and the rotated case is anchored on the figure W3b MEASURED independently when it fixed
 * `componentPads` to honour the placement's quaternion: an 0805 at (10,0) rotated 90° about the
 * board normal has its pads at [10, −1] and [10, +1].
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument, removeFeature } from "@commandagi/3d-core/document";
import { setComponentPlacement } from "@commandagi/3d-core/assembly";
import {
  documentPlane,
  resolveDatumPlanes,
  withResolvedDatumPlanes,
} from "@commandagi/3d-core/datum-planes";
import type {
  CopperLayerRef,
  DatumPlane,
  ExternalPartRef,
  GenerateViaFeature,
  HoleFeature,
  PcbTraceFeature,
  SketchFeature,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import type { Id } from "@commandagi/3d-core/ids";
import type { ConductorElectrical } from "@commandagi/3d-core/materials";
import { DEFAULT_MATERIAL } from "@commandagi/3d-core/materials";
import { emptySketch, type Sketch, type SketchPoint } from "@commandagi/3d-core/sketch/types";
import {
  COPPER_CONDUCTIVITY_S_PER_M,
  conductorBodyMeta,
  traceConductorPlan,
} from "@commandagi/3d-core/conductor";
import { setTraceRule } from "@commandagi/3d-core/trace-rule";
import { documentPads, padId, planeBasis } from "@commandagi/3d-core/terminals";
import { planePoint } from "@commandagi/3d-core/field-overlay";
import { evaluationOrder, presentationOrder } from "@commandagi/3d-core/feature-graph";
import { projectPadPins, padPinPoint } from "@commandagi/3d-core/pad-projection";
import {
  PCB_BAND_IDS,
  pcbBandOf,
  pcbBands,
  routedSketches,
  withPcbBands,
} from "@commandagi/3d-core/pcb-bands";
import { DEFAULT_GHOST_OPACITY, GhostError, ghostedBodyMeta } from "@commandagi/3d-core/ghost";
import {
  PlanarMateError,
  addPlanarMate,
  bodyTransformDelta,
  applyPlanarMates,
  assertComponentsHeld,
  planarDragBy,
  planarDragTo,
  planarMateOf,
  planarPlacement,
  projectPoseOntoPlane,
  removePlanarMate,
  setPlanarMateParams,
  unheldComponents,
} from "@commandagi/3d-core/planar-mate";
import { ROUTING_RULES } from "@commandagi/2d-core/geometry/route";

/* ── the fixture ─────────────────────────────────────────────────────────────────────────────────── */

const COPPER: ConductorElectrical = {
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};

const F_CU: CopperLayerRef = { name: "F.Cu", plane: "plane_fcu" };
const B_CU: CopperLayerRef = { name: "B.Cu", plane: "plane_bcu" };

/** R1's pad 1 — the derived id, so a change to `padId`'s shape fails here rather than drifting. */
const R1_PAD1 = padId("r1", "F.Cu", "1");
const R1_PAD2 = padId("r1", "F.Cu", "2");

function layerPlanes(): Record<Id, DatumPlane> {
  return {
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

/** Pin a sketch point to a pad. The one edge that makes the solve chain a chain. */
function pinToPad(
  doc: ThreeDDocument,
  sketch: Id,
  point: Id,
  pad: string,
  producer: Id,
): ThreeDDocument {
  const feature = doc.features[sketch];
  if (!feature || feature.type !== "sketch") throw new Error(`no sketch ${sketch}`);
  const existing = feature.sketch.points[point];
  if (!existing) throw new Error(`no point ${point}`);
  return {
    ...doc,
    features: {
      ...doc.features,
      [sketch]: {
        ...feature,
        sketch: {
          ...feature.sketch,
          points: {
            ...feature.sketch.points,
            [point]: {
              ...existing,
              pin: { target: { kind: "pad", pad, producer }, anchor: "center" },
            },
          },
        },
      },
    },
  };
}

/**
 * A two-layer board with R1 held on F.Cu by a planar mate, a via, a mounting hole, and one trace
 * whose first endpoint is pinned to R1 pad 1.
 *
 * Features are added in a DELIBERATELY SCRAMBLED sequence — the conductor before its own sketch,
 * before the component it terminates on and before the via — because clause 1 is a claim about the
 * GRAPH, and a fixture authored band by band would prove nothing about whether the bands are
 * derived.
 *
 * The one thing NOT scrambled is the mounting hole, and its position is load-bearing rather than
 * tidy: `hole` is in `BODY_CONSUMING_TYPES`, so `addFeature` captures a body-state edge to every
 * body-producing feature that exists at that moment. Drilled first it consumes nothing; drilled
 * after the copper it genuinely depends on the copper, and the base-objects band is then shown
 * SPLIT. That is not a defect in the banding — it is the dependency being the truth — and it has a
 * test of its own below.
 */
function board(): ThreeDDocument {
  let doc = newDocument("board");
  doc = { ...doc, planes: { ...doc.planes, ...layerPlanes() } };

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

  for (const f of [mount, trace, r1, viaSketch, traceSketch, via]) {
    doc = addFeature(doc, f as never);
  }
  doc = addPlanarMate(doc, { id: "pm_r1", component: "r1", plane: "plane_fcu", u: 10, v: 0 });
  return pinToPad(doc, "s_t1", "a", R1_PAD1, "r1");
}

const padAt = (doc: ThreeDDocument, id: string): [number, number] => {
  const pad = documentPads(doc).find((p) => p.id === id);
  assert.ok(pad, `no pad ${id}`);
  return pad.at;
};

const traceLength = (doc: ThreeDDocument): number => {
  const plan = traceConductorPlan(doc, doc.features.t1 as PcbTraceFeature);
  assert.ok(!("kind" in plan), `plan refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) throw new Error("unreachable");
  return plan.lengthMm;
};

/* ── CLAUSE 1 — the four bands render as BANDS ───────────────────────────────────────────────────── */

test("clause 1 — every feature lands in exactly one of the four bands, and a via is a PRODUCER", () => {
  const doc = board();
  const bands = pcbBands(doc);
  const byId = new Map(bands.map((b) => [b.id, b.members]));

  // Band membership is a partition: every feature once, no feature twice.
  const all = bands.flatMap((b) => b.members);
  assert.deepEqual([...all].sort(), Object.keys(doc.features).sort());
  assert.equal(new Set(all).size, all.length);

  assert.deepEqual(byId.get("pcb_terminals"), ["r1", "via1"]);
  assert.deepEqual(byId.get("pcb_trace_sketches"), ["s_t1"]);
  assert.deepEqual(byId.get("pcb_conductors"), ["t1"]);
  // The via's PLACEMENT sketch is a base object: the via reads it, so it is upstream of band ②.
  assert.deepEqual(byId.get("pcb_base"), ["mount1", "s_via"]);

  // A via is a conductor AND a terminal producer. The overlap is resolved toward the producers, by
  // the dependency direction — a trace endpoint pins to its pad, so it must precede band ③.
  assert.equal(pcbBandOf(doc, doc.features.via1!), "pcb_terminals");
  assert.equal(routedSketches(doc).has("s_via"), false);
  assert.equal(routedSketches(doc).has("s_t1"), true);
});

test("clause 1 — the bands are RENDERED as bands, from a scrambled authoring sequence", () => {
  const doc = withPcbBands(board());
  const order = presentationOrder(doc);
  const bandOf = new Map<Id, number>();
  pcbBands(doc).forEach((band, i) => {
    for (const m of band.members) bandOf.set(m, i);
  });
  // Every feature's band index is non-decreasing down the list. That is what "renders as bands" IS.
  let previous = -1;
  for (const id of order) {
    const band = bandOf.get(id)!;
    assert.ok(
      band >= previous,
      `"${id}" (band ${band}) appears after band ${previous}: ${order.join(" → ")}`,
    );
    previous = band;
  }
  // And the authored sequence really was scrambled — the conductor was added before its own sketch
  // and before the component it terminates on, and the list still reads bottom-up.
  assert.deepEqual(Object.keys(doc.features).slice(0, 3), ["mount1", "t1", "r1"]);
  assert.ok(order.indexOf("t1") > order.indexOf("s_t1"));
  assert.ok(order.indexOf("s_t1") > order.indexOf("r1"));
});

test("clause 1 — L1: banding is a PREFERENCE and evaluation cannot see it", () => {
  const plain = board();
  const banded = withPcbBands(plain);
  assert.deepEqual(evaluationOrder(banded), evaluationOrder(plain));
  assert.deepEqual(banded.features, plain.features);

  // A BAND WHOSE MEMBERS ARE SEPARATED BY A REAL DEPENDENCY IS SHOWN SPLIT — the dependency is the
  // truth, and a preference can never make the linearisation inadmissible. Drill the mounting hole
  // AFTER the copper: `hole` consumes the body set, so mount1 now genuinely descends from the trace
  // it is band-mates with nothing else in.
  let late = newDocument("late");
  late = { ...late, planes: { ...late.planes, ...layerPlanes() } };
  for (const id of ["s_t1", "t1"]) late = addFeature(late, plain.features[id]! as never);
  late = addFeature(late, {
    ...(plain.features.mount1 as HoleFeature),
    consumes: undefined,
  } as never);
  assert.deepEqual((late.features.mount1 as HoleFeature).consumes, ["t1"]);
  late = withPcbBands(late);
  assert.equal(pcbBandOf(late, late.features.mount1!), "pcb_base");
  const split = presentationOrder(late);
  // mount1 is band ① and t1 is band ④, and mount1 STILL comes last, because it descends from t1.
  assert.deepEqual(split, ["s_t1", "t1", "mount1"]);
});

test("clause 1 — an empty band is dropped, and the band ids are the declared four", () => {
  const doc = newDocument("bare");
  assert.deepEqual(pcbBands(doc), []);
  assert.deepEqual(
    [...PCB_BAND_IDS],
    ["pcb_base", "pcb_terminals", "pcb_trace_sketches", "pcb_conductors"],
  );
  const banded = withPcbBands(board());
  assert.deepEqual(
    banded.presentation?.groups?.map((g) => g.id),
    ["pcb_base", "pcb_terminals", "pcb_trace_sketches", "pcb_conductors"],
  );
});

/* ── THE ANGLE RULE IS A PROPERTY OF THE OP ──────────────────────────────────────────────────────── */

test("W7 — changing the routing rule RE-ROUTES and redraws nothing", () => {
  const doc = board();
  // Move the far endpoint off-axis so the rule has something to decide.
  const withDogleg: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      s_t1: {
        ...(doc.features.s_t1 as SketchFeature),
        sketch: {
          ...(doc.features.s_t1 as SketchFeature).sketch,
          points: {
            ...(doc.features.s_t1 as SketchFeature).sketch.points,
            b: { id: "b", x: 30, y: 12 } as SketchPoint,
          },
        },
      },
    },
  };

  const at = (d: ThreeDDocument) => traceConductorPlan(d, d.features.t1 as PcbTraceFeature);
  const asPlan = (d: ThreeDDocument) => {
    const p = at(d);
    assert.ok(!("kind" in p));
    if ("kind" in p) throw new Error("unreachable");
    return p;
  };

  const any = setTraceRule(withDogleg, "t1", "any");
  const ninety = setTraceRule(withDogleg, "t1", "90");
  const fortyfive = setTraceRule(withDogleg, "t1", "45");

  // NOTHING WAS REDRAWN: the authored path is referentially the same object on all three.
  assert.equal(
    (any.features.t1 as PcbTraceFeature).path,
    (withDogleg.features.t1 as PcbTraceFeature).path,
  );
  assert.equal(any.features.s_t1, withDogleg.features.s_t1);
  assert.equal(ninety.features.s_t1, withDogleg.features.s_t1);

  // And the geometry genuinely differs. `any` is the straight chord: √(21² + 12²).
  const straight = Math.hypot(30 - 9, 12);
  assert.ok(Math.abs(asPlan(any).lengthMm - straight) < 1e-9);
  assert.equal(asPlan(any).centrelines[0]!.segments.length, 1);
  // `90` is the Manhattan path: 21 + 12, in two segments.
  assert.equal(asPlan(ninety).centrelines[0]!.segments.length, 2);
  assert.ok(Math.abs(asPlan(ninety).lengthMm - (21 + 12)) < 1e-9);
  // `45` is a diagonal of 12 plus a 9 mm axial run: 12√2 + 9, also two segments.
  assert.equal(asPlan(fortyfive).centrelines[0]!.segments.length, 2);
  assert.ok(
    Math.abs(asPlan(fortyfive).lengthMm - (12 * Math.SQRT2 + 9)) < 1e-9,
    `45° route should be 12√2 + 9 = ${12 * Math.SQRT2 + 9}, got ${asPlan(fortyfive).lengthMm}`,
  );
});

test("W7 — a rule outside the op's own alphabet is refused, and the alphabet is READ from the op", () => {
  const doc = board();
  for (const rule of ROUTING_RULES) assert.doesNotThrow(() => setTraceRule(doc, "t1", rule));
  assert.throws(() => setTraceRule(doc, "t1", "30" as never), /is not a routing rule/);
  assert.throws(() => setTraceRule(doc, "s_t1", "45"), /is not a pcbTrace feature/);
  // `bias` is part of the same op parameter set and clears when omitted.
  const biased = setTraceRule(doc, "t1", "90", "y-first");
  assert.equal((biased.features.t1 as PcbTraceFeature).bias, "y-first");
  assert.equal((setTraceRule(biased, "t1", "90").features.t1 as PcbTraceFeature).bias, undefined);
});

/* ── CLAUSE 3 — a drag moves the MATE PARAMETER and the whole chain follows ──────────────────────── */

test("clause 3 — the mate's three parameters place the component, in closed form", () => {
  const doc = board();
  const mate = planarMateOf(doc, "r1");
  assert.ok(mate);
  assert.deepEqual([mate.u, mate.v, mate.rotationDeg, mate.side], [10, 0, 0, 1]);

  // The pose is DERIVED. The plane is at z = 1.6, so the part sits on it.
  const r1 = doc.features.r1 as ExternalPartRef;
  assert.deepEqual(r1.placement.position, [10, 0, 1.6]);
  // Pad 1 is the footprint's own −1 mm offset carried through: 10 − 1 = 9.
  assert.deepEqual(padAt(doc, R1_PAD1), [9, 0]);
  assert.deepEqual(padAt(doc, R1_PAD2), [11, 0]);
});

test("clause 3 — rotation is anchored on W3b's independently measured 0805 figure", () => {
  const doc = setPlanarMateParams(board(), "r1", { rotationDeg: 90 });
  // W3b MEASURED this when it fixed componentPads to honour the quaternion: an 0805 at (10,0)
  // rotated 90° about the board normal has its pads at [10, −1] and [10, +1].
  const p1 = padAt(doc, R1_PAD1);
  const p2 = padAt(doc, R1_PAD2);
  assert.ok(Math.abs(p1[0] - 10) < 1e-9 && Math.abs(p1[1] + 1) < 1e-9, `pad 1 at ${p1}`);
  assert.ok(Math.abs(p2[0] - 10) < 1e-9 && Math.abs(p2[1] - 1) < 1e-9, `pad 2 at ${p2}`);
});

test("clause 3 — a drag moves the mate parameter, the pads follow, and the trace RE-ROUTES", () => {
  const before = board();
  assert.equal(traceLength(before), 21); // 9 → 30

  // The gesture: drag R1 to world x = 14. Only the mate is written.
  const dragged = planarDragTo(before, "r1", { position: [14, 0, 1.6] });
  assert.equal(dragged.mate.u, 14);
  assert.equal(dragged.mate.v, 0);
  assert.ok(Math.abs(dragged.projection.offPlaneMm) < 1e-9);

  // Placement, then pad, then pinned point, then route — each step is a closed form off the last.
  assert.deepEqual((dragged.doc.features.r1 as ExternalPartRef).placement.position, [14, 0, 1.6]);
  assert.deepEqual(padAt(dragged.doc, R1_PAD1), [13, 0]);

  const projected = projectPadPins(dragged.doc);
  assert.equal(projected.moved.length, 1);
  assert.deepEqual(projected.moved[0]!.from, [9, 0]);
  assert.deepEqual(projected.moved[0]!.to, [13, 0]);
  assert.equal(projected.lost.length, 0);

  // 30 − 13 = 17. The route is re-evaluated from points nobody redrew.
  assert.equal(traceLength(projected.doc), 17);

  // The rest of the document is untouched: the via, the mounting hole and the far endpoint.
  assert.equal(projected.doc.features.via1, before.features.via1);
  assert.equal(projected.doc.features.mount1, before.features.mount1);
  assert.deepEqual(
    (projected.doc.features.s_t1 as SketchFeature).sketch.points.b,
    (before.features.s_t1 as SketchFeature).sketch.points.b,
  );
});

test("clause 3 — the projection is idempotent and reports a lost pad rather than dropping it", () => {
  const doc = projectPadPins(board()).doc;
  const again = projectPadPins(doc);
  assert.equal(again.moved.length, 0);
  assert.equal(again.doc, doc, "an unchanged projection must return the same document object");

  // Delete the producer. DELETED is not MOVED.
  const orphaned: ThreeDDocument = { ...doc, features: { ...doc.features } };
  delete orphaned.features.r1;
  const result = projectPadPins(orphaned);
  assert.equal(result.moved.length, 0);
  assert.equal(result.lost.length, 1);
  assert.match(result.lost[0]!.detail, /no longer exists/);
  // The point keeps its last coordinates, which is why the report is the only thing that can warn.
  assert.equal((result.doc.features.s_t1 as SketchFeature).sketch.points.a!.x, 9);
});

test("clause 3 — a pad pin has exactly one anchor, and the refusal says which", () => {
  const doc = board();
  const pin = (doc.features.s_t1 as SketchFeature).sketch.points.a!.pin!;
  const ok = padPinPoint(pin, new Map(documentPads(doc).map((p) => [p.id, p])));
  assert.equal(ok.kind, "at");
  const wrong = padPinPoint(
    { ...pin, anchor: "minU_minV" },
    new Map(documentPads(doc).map((p) => [p.id, p])),
  );
  assert.equal(wrong.kind, "lost");
  assert.match(wrong.kind === "lost" ? wrong.detail : "", /only anchor it answers is "center"/);
  assert.equal(padPinPoint(pin, undefined).kind, "lost");
});

test("clause 3 — a pad pin's OFFSET is carried, so an endpoint held off a pad stays off it", () => {
  // A pin's `offset` is what lets a trace endpoint sit a stated gap from a pad centre — a fanout
  // stub, or a run that leaves a land at its edge rather than its middle. Dropping it snaps the
  // endpoint onto the pad, which looks correct and quietly shortens every such run.
  const doc = board();
  const sketch = doc.features.s_t1 as SketchFeature;
  const withOffset: ThreeDDocument = {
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
              pin: { ...sketch.sketch.points.a!.pin!, offset: [-0.4, 0.3] },
            },
          },
        },
      },
    },
  };
  const projected = projectPadPins(withOffset);
  // Pad 1 is at (9, 0); the endpoint is held 0.4 mm back along u and 0.3 mm across v.
  assert.deepEqual(projected.moved[0]!.to, [8.6, 0.3]);
  // …and the run is correspondingly longer: 30 − 8.6 in u with a 0.3 mm cross term, routed `45`,
  // which the rule turns into a 0.3 mm diagonal plus the remaining axial length.
  const plan = traceConductorPlan(projected.doc, projected.doc.features.t1 as PcbTraceFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan) return;
  assert.ok(
    Math.abs(plan.lengthMm - (0.3 * Math.SQRT2 + (30 - 8.6 - 0.3))) < 1e-9,
    `expected ${0.3 * Math.SQRT2 + (30 - 8.6 - 0.3)}, got ${plan.lengthMm}`,
  );
  // The direct resolution agrees, so the walker and the resolver cannot drift apart.
  const pads = new Map(documentPads(withOffset).map((p) => [p.id, p]));
  const resolved = padPinPoint(
    (withOffset.features.s_t1 as SketchFeature).sketch.points.a!.pin!,
    pads,
  );
  assert.deepEqual(resolved.kind === "at" ? resolved.uv : null, [8.6, 0.3]);
});

test("clause 3 — an out-of-plane drag is HELD, and the residual is reported rather than swallowed", () => {
  const doc = board();
  // Ask for a pose 4 mm off the board and tipped 30° — the constraint keeps neither.
  const tip = Math.PI / 6;
  const dragged = planarDragTo(doc, "r1", {
    position: [12, 3, 1.6 + 4],
    quaternion: [Math.sin(tip / 2), 0, 0, Math.cos(tip / 2)],
  });
  assert.equal(dragged.mate.u, 12);
  assert.equal(dragged.mate.v, 3);
  assert.ok(Math.abs(dragged.projection.offPlaneMm - 4) < 1e-9);
  assert.ok(Math.abs(dragged.projection.offNormalDeg - 30) < 1e-9);
  // And the component really is back on the plane.
  assert.ok(
    Math.abs((dragged.doc.features.r1 as ExternalPartRef).placement.position[2] - 1.6) < 1e-9,
  );
});

test("clause 3 — planarDragBy is the gizmo's delta door, and composes to the same pose", () => {
  const doc = board();
  const byDelta = planarDragBy(doc, "r1", { translation: [4, 2, 9] });
  const toAbsolute = planarDragTo(doc, "r1", { position: [14, 2, 1.6] });
  assert.equal(byDelta.mate.u, toAbsolute.mate.u);
  assert.equal(byDelta.mate.v, toAbsolute.mate.v);
  assert.deepEqual(
    (byDelta.doc.features.r1 as ExternalPartRef).placement.position,
    (toAbsolute.doc.features.r1 as ExternalPartRef).placement.position,
  );
  // A delta ROTATION composes onto the current pose: 30° then 60° is 90°.
  const q = (deg: number): [number, number, number, number] => [
    0,
    0,
    Math.sin((deg * Math.PI) / 360),
    Math.cos((deg * Math.PI) / 360),
  ];
  const spun = planarDragBy(
    planarDragBy(doc, "r1", { translation: [0, 0, 0], rotation: q(30) }).doc,
    "r1",
    {
      translation: [0, 0, 0],
      rotation: q(60),
    },
  );
  assert.ok(
    Math.abs(spun.mate.rotationDeg - 90) < 1e-6,
    `expected 90°, got ${spun.mate.rotationDeg}`,
  );
});

/* ── CLAUSE 5 — THE MUST-FAIL CONTROL ────────────────────────────────────────────────────────────── */

test("clause 5 — a drag that writes the PLACEMENT snaps back on the next rebuild, and is named", () => {
  const doc = board();
  // Exactly what the editor store's `movePartLive` does: write `feature.placement` directly.
  const behindTheMatesBack: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: { position: [25, 7, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
      },
    },
  };
  // The pads DO follow the illegitimate write while it stands — which is exactly why it looks like
  // it worked.
  assert.deepEqual(padAt(behindTheMatesBack, R1_PAD1), [24, 7]);

  const unheld = unheldComponents(behindTheMatesBack);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.kind, "placement-disagrees");
  assert.equal(unheld[0]!.component, "r1");
  assert.ok(Math.abs(unheld[0]!.driftMm - Math.hypot(15, 7)) < 1e-9);
  assert.throws(() => assertComponentsHeld(behindTheMatesBack), PlanarMateError);

  // THE SNAP BACK. The next rebuild re-derives the pose from the mate and the drag is gone.
  const rebuilt = applyPlanarMates(behindTheMatesBack);
  assert.deepEqual((rebuilt.features.r1 as ExternalPartRef).placement.position, [10, 0, 1.6]);
  assert.deepEqual(padAt(rebuilt, R1_PAD1), [9, 0]);
  assert.deepEqual(unheldComponents(rebuilt), []);

  // And going through the door instead SURVIVES the same rebuild.
  const proper = planarDragTo(doc, "r1", { position: [25, 7, 1.6] }).doc;
  assert.deepEqual(unheldComponents(proper), []);
  assert.deepEqual(applyPlanarMates(proper).features.r1, proper.features.r1);
  assert.deepEqual(padAt(applyPlanarMates(proper), R1_PAD1), [24, 7]);
});

test("clause 5 — a gizmo BODY transform is the OTHER failure, and the sentence says what happens next", () => {
  const doc = board();
  // What the store's `setBodyTransform` does. `rebuild.ts` applies this to the body as a final step.
  const gizmoed: ThreeDDocument = {
    ...doc,
    bodyMeta: {
      r1: {
        name: "R1",
        transform: {
          position: [40, 0, 1.6],
          quaternion: [0, 0, 0, 1],
          scale: 1,
          pivot: [10, 0, 1.6],
        },
      },
    },
  };
  const unheld = unheldComponents(gizmoed);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.kind, "body-transform");
  // THE SENTENCE MUST DESCRIBE WHAT THE CODE DOES. This asserted /does NOT snap back/ — the
  // PRE-REPAIR claim — for as long as `applyPlanarMates` had been deleting the transform two
  // assertions below, so the guard's own message told a user their part would stay where they put it
  // while the next rebuild moved it back. A test written from a docstring locks the docstring in.
  assert.match(unheld[0]!.detail, /the body jumps back to its pads/);
  assert.doesNotMatch(unheld[0]!.detail, /does NOT snap back/);

  // The body moved 30 mm and the pads did not move at all: copper and model now disagree, and NOTHING
  // about the picture says so — which is why this kind is reported separately from a stray placement.
  assert.deepEqual(padAt(gizmoed, R1_PAD1), [9, 0]);
  assert.deepEqual(padAt(applyPlanarMates(gizmoed), R1_PAD1), [9, 0]);
  // …and `applyPlanarMates` is the REPAIR: it deletes the body transform, so the disagreement is gone
  // after a rebuild rather than reported forever. (This assertion said `1` — the pre-repair
  // behaviour — from the commit that added the deletion, `1aac842`, until it was corrected here.)
  assert.equal(unheldComponents(applyPlanarMates(gizmoed)).length, 0);
  assert.equal(applyPlanarMates(gizmoed).bodyMeta?.r1?.transform, undefined);
  // Only the second POSE is discarded. Everything else on the body meta — the name, the material, a
  // colour override — is a presentation fact the mate has no opinion about, and deleting the whole
  // entry would have been a nearest fit that happened to make this assertion pass.
  assert.equal(applyPlanarMates(gizmoed).bodyMeta?.r1?.name, "R1");
});

test("clause 5 — the gizmo's transform is a DELTA about its pivot, and routes to the mate", () => {
  const doc = board();
  // What `updateGizmo` builds and `flushGizmo` hands to `setBodyTransform`: the proxy is anchored AT
  // the pivot, so dragging R1 4 mm in +u leaves position = pivot + [4,0,0].
  const pivot: [number, number, number] = [10, 0, 1.6];
  const delta = bodyTransformDelta({
    position: [14, 0, 1.6],
    quaternion: [0, 0, 0, 1],
    pivot,
  });
  assert.deepEqual(delta.translation, [4, 0, 0]);
  // Reading `position` as an ABSOLUTE pose instead would put the part at u = 14 by coincidence here
  // and at the centroid's own coordinates on any part whose pivot is not its origin — so measure it
  // on one where the two differ.
  const offCentre = bodyTransformDelta({
    position: [3, 5, 1.6],
    quaternion: [0, 0, 0, 1],
    pivot: [1, 1, 1.6],
  });
  assert.deepEqual(offCentre.translation, [2, 4, 0]);

  // And the delta is what the door consumes: the store's `setBodyTransform` routes here rather than
  // writing `bodyMeta.transform`, which is the failure the test above measures.
  const moved = planarDragBy(doc, "r1", delta);
  assert.equal(moved.mate.u, 14);
  assert.equal(doc.bodyMeta?.r1, undefined);
  assert.deepEqual(unheldComponents(moved.doc), []);
});

test("clause 5 — a released component keeps its pose, and is no longer policed", () => {
  const doc = planarDragTo(board(), "r1", { position: [20, 5, 1.6] }).doc;
  const released = removePlanarMate(doc, "pm_r1");
  assert.deepEqual(
    (released.features.r1 as ExternalPartRef).placement.position,
    (doc.features.r1 as ExternalPartRef).placement.position,
  );
  assert.deepEqual(unheldComponents(released), []);
  assert.throws(
    () => planarDragTo(released, "r1", { position: [0, 0, 0] }),
    /not held by a planar/,
  );
  assert.throws(() => setPlanarMateParams(released, "r1", { u: 1 }), /not held by a planar/);
});

/* ── the constraint's own refusals ───────────────────────────────────────────────────────────────── */

test("planar mates refuse what they cannot hold, by name", () => {
  const doc = board();
  assert.throws(
    () => addPlanarMate(doc, { id: "pm2", component: "r1", plane: "plane_bcu" }),
    /already held on plane "plane_fcu"/,
  );
  assert.throws(
    () => addPlanarMate(doc, { id: "pm3", component: "t1", plane: "plane_fcu" }),
    /is a "pcbTrace", not a placed component/,
  );
  assert.throws(
    () => addPlanarMate(doc, { id: "pm4", component: "nope", plane: "plane_fcu" }),
    /is not a feature in this document/,
  );
  const noPlane = { ...doc, features: { ...doc.features } };
  assert.throws(
    () =>
      addPlanarMate({ ...noPlane, planes: {} } as ThreeDDocument, {
        id: "pm5",
        component: "r1",
        plane: "plane_fcu",
      }),
    /already held/,
  );
  // A fresh part on a plane that is not there names the DANGLING reference.
  let bare = newDocument("bare");
  bare = addFeature(bare, {
    id: "p1",
    name: "P1",
    type: "externalPart",
    fileName: "x.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    operation: "new",
  } as never);
  assert.throws(
    () => addPlanarMate(bare, { id: "pm6", component: "p1", plane: "ghost_plane" }),
    /not in this document/,
  );
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => setPlanarMateParams(doc, "r1", { u: bad }),
      /non-finite parameter is refused/,
    );
  }
});

test("side = −1 puts a part on the far face with a PROPER rotation, and the pads still land", () => {
  const doc = board();
  const flipped = setPlanarMateParams(doc, "r1", { side: -1 });
  const plane = flipped.planes!.plane_fcu!;
  const { n } = planeBasis(plane);
  const mate = planarMateOf(flipped, "r1")!;
  const placement = planarPlacement(plane, mate);
  // Local Z points the other way…
  const q = placement.quaternion;
  const zx = 2 * (q[0] * q[2] + q[3] * q[1]);
  const zy = 2 * (q[1] * q[2] - q[3] * q[0]);
  const zz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
  assert.ok(Math.abs(zx + n[0]) < 1e-9 && Math.abs(zy + n[1]) < 1e-9 && Math.abs(zz + n[2]) < 1e-9);
  // …and the quaternion is still a unit rotation, i.e. no mirror crept in.
  assert.ok(Math.abs(Math.hypot(q[0], q[1], q[2], q[3]) - 1) < 1e-9);
  // A footprint on the far side is a real board and its pads are unrefused. Pad 1 at (−1, 0) with
  // Y mirrored is (10 − 1, 0) = (9, 0); pad 2 mirrors to (11, 0).
  assert.deepEqual(padAt(flipped, R1_PAD1), [9, 0]);
  // The round trip through the projection recovers the side.
  assert.equal(projectPoseOntoPlane(plane, placement).side, -1);
});

test("the projection inverts the placement exactly, over a sweep of parameters", () => {
  const plane: DatumPlane = {
    id: "tilted",
    name: "tilted",
    // A plane whose axes are NOT the world axes, so a projection that quietly assumed XY fails here.
    origin: [3, -2, 5],
    normal: [0, 1 / Math.SQRT2, 1 / Math.SQRT2],
    xAxis: [1, 0, 0],
  };
  for (const u of [-12.5, 0, 7.25]) {
    for (const v of [-3, 0, 18.75]) {
      for (const rot of [0, 45, 90, 137.5, 270]) {
        for (const side of [1, -1] as const) {
          const mate = { id: "m", component: "c", plane: "tilted", u, v, rotationDeg: rot, side };
          const back = projectPoseOntoPlane(plane, planarPlacement(plane, mate));
          assert.ok(Math.abs(back.u - u) < 1e-9, `u ${u} → ${back.u}`);
          assert.ok(Math.abs(back.v - v) < 1e-9, `v ${v} → ${back.v}`);
          assert.ok(Math.abs(back.rotationDeg - rot) < 1e-6, `rot ${rot} → ${back.rotationDeg}`);
          assert.equal(back.side, side);
          assert.ok(Math.abs(back.offPlaneMm) < 1e-9);
          assert.ok(Math.abs(back.offNormalDeg) < 1e-6);
        }
      }
    }
  }
});

test("applyPlanarMates preserves the component's scale — scale is not a planar freedom", () => {
  const doc = board();
  const scaled: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: {
          ...(doc.features.r1 as ExternalPartRef).placement,
          scale: 2.5,
          scaleXYZ: [1, 1, 3],
        },
      },
    },
  };
  const moved = setPlanarMateParams(scaled, "r1", { u: 20 });
  const placement = (moved.features.r1 as ExternalPartRef).placement;
  assert.equal(placement.scale, 2.5);
  assert.deepEqual(placement.scaleXYZ, [1, 1, 3]);
  assert.equal(placement.position[0], 20);
});

/* ── W8 — GHOSTING IS A RENDER MODE ──────────────────────────────────────────────────────────────── */

test("W8 — ghosting draws the SAME body translucent and never touches visibility", () => {
  const doc = board();
  const copper = conductorBodyMeta(doc.features.t1 as PcbTraceFeature);
  const bodyMeta = { body_1: copper, body_2: { name: "R1", visible: false } };
  const ghosted = ghostedBodyMeta(bodyMeta, { bodies: ["body_1", "body_2", "body_9"] });

  // Copper stays copper. A ghost is the part, drawn through — not a neutral stand-in.
  assert.equal(ghosted.body_1!.material?.preset, "copper");
  assert.equal(ghosted.body_1!.material?.color, copper.material?.color);
  assert.equal(ghosted.body_1!.material?.opacity, DEFAULT_GHOST_OPACITY);
  // The electrical half survives, because ghosting is not a material edit.
  assert.deepEqual(ghosted.body_1!.electrical, copper.electrical);

  // `visible` is written NOWHERE. An authored hide stays hidden; a ghost is not a hide.
  assert.equal(ghosted.body_2!.visible, false);
  assert.equal("visible" in ghosted.body_9!, false);
  assert.equal(ghosted.body_9!.material?.opacity, DEFAULT_GHOST_OPACITY);
  assert.equal(ghosted.body_9!.material?.preset, DEFAULT_MATERIAL.preset);

  // The input is not mutated — a render mode that edits its source is not a render mode.
  assert.equal(bodyMeta.body_1.material?.opacity, undefined);
  assert.equal(Object.keys(bodyMeta).length, 2);
});

test("W8 — the ghost opacity window is closed at BOTH ends, and each end says why", () => {
  const meta = { body_1: {} };
  assert.throws(
    () => ghostedBodyMeta(meta, { bodies: ["body_1"], opacity: 0 }),
    (e: unknown) => {
      assert.ok(e instanceof GhostError);
      assert.equal(e.code, "ghost-opacity-out-of-range");
      assert.match(e.message, /Zero is a HIDE/);
      return true;
    },
  );
  assert.throws(
    () => ghostedBodyMeta(meta, { bodies: ["body_1"], opacity: 1 }),
    /One is not a ghost/,
  );
  assert.throws(
    () => ghostedBodyMeta(meta, { bodies: ["body_1"], opacity: -0.5 }),
    /Zero is a HIDE/,
  );
  assert.throws(() => ghostedBodyMeta(meta, { bodies: ["body_1"], opacity: NaN }), /non-finite/);
  assert.doesNotThrow(() => ghostedBodyMeta(meta, { bodies: ["body_1"], opacity: 0.999 }));
});

/* ── the repair pass: the guard's blind spots, the frozen plane, and the other three writers ──────── */

test("REPAIR — a DANGLING mate is named by the guard, and the guard agrees with the rebuild", () => {
  // Verified by direct probe before this test existed: after `addPlanarMate` and then removing the
  // plane, `unheldComponents` returned `[]`, `assertComponentsHeld` PASSED ("everything is held"),
  // and `applyPlanarMates` threw `planar-mate-plane-missing` on the same document. The guard and the
  // deriver disagreed, silently, and the guard was the optimistic one — so a caller that checked
  // before rebuilding was surprised by a throw the check had just ruled out.
  const doc = board();
  const orphaned: ThreeDDocument = { ...doc, planes: {} };

  const unheld = unheldComponents(orphaned);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.kind, "dangling");
  assert.equal(unheld[0]!.component, "r1");
  assert.match(unheld[0]!.detail, /datum plane "plane_fcu" is not in this document/);
  assert.throws(() => assertComponentsHeld(orphaned), /planar-mate-unheld|cannot hold anything/);
  // …and the deriver refuses the SAME document, which is the agreement that was missing.
  assert.throws(
    () => applyPlanarMates(orphaned),
    (e: unknown) => {
      assert.ok(e instanceof PlanarMateError);
      assert.equal(e.code, "planar-mate-plane-missing");
      return true;
    },
  );

  // The other two shapes of dangling: the component is gone, and the component is not a part.
  const componentGone: ThreeDDocument = {
    ...doc,
    features: Object.fromEntries(Object.entries(doc.features).filter(([id]) => id !== "r1")),
  };
  assert.equal(unheldComponents(componentGone)[0]!.kind, "dangling");
  assert.match(unheldComponents(componentGone)[0]!.detail, /is not a feature in this document/);
  const notAPart: ThreeDDocument = {
    ...doc,
    features: { ...doc.features, r1: doc.features["s_t1"]! },
  };
  assert.match(unheldComponents(notAPart)[0]!.detail, /is a "sketch", not a placed component/);
});

test("REPAIR — L2: deleting the plane or the component deletes the mate, so it cannot dangle", () => {
  // `PlanarMate.plane` is documented in types.ts as "a reference, therefore a dependency edge (L2)"
  // and was an edge NOWHERE: `removeFeature` never descended into `doc.assembly.planar`, so an
  // ordinary delete left a mate pointing at nothing and the next rebuild refused the whole document.
  const doc = board();
  const planeFeature = addFeature(doc, {
    id: "dp1",
    name: "F.Cu (feature)",
    type: "datumPlane",
    base: "plane_xy",
    offset: 1.6,
  } as never);
  const held = setPlanarMateParams(planeFeature, "r1", { plane: "dp1" });
  assert.equal(planarMateOf(held, "r1")!.plane, "dp1");

  const withoutPlane = removeFeature(held, "dp1");
  assert.equal(planarMateOf(withoutPlane, "r1"), null, "the mate goes with the plane it named");
  assert.deepEqual(unheldComponents(withoutPlane), []);

  const withoutPart = removeFeature(held, "r1");
  assert.equal(planarMateOf(withoutPart, "r1"), null, "…and with the component it held");
  assert.deepEqual(unheldComponents(withoutPart), []);
});

test("REPAIR — a mate holds a datum-plane FEATURE that was never materialised into doc.planes", () => {
  // W4's generator authors datum-plane FEATURES; `doc.planes` is a materialisation of them. Reading
  // only `doc.planes` here made every mate on a generated-but-not-materialised board read as dangling
  // — the exact seam `model/datum-planes.ts` exists to close, reopened one module over.
  let doc = newDocument("features-only");
  doc = addFeature(doc, {
    id: "dp_fcu",
    name: "F.Cu",
    type: "datumPlane",
    base: "plane_xy",
    offset: 1.6,
  } as never);
  doc = addFeature(doc, {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    operation: "new",
  } as never);
  assert.equal(
    doc.planes?.["dp_fcu"],
    undefined,
    "the plane is a FEATURE and nothing has resolved it",
  );

  const held = addPlanarMate(doc, { id: "pm", component: "r1", plane: "dp_fcu", u: 4, v: 3 });
  assert.deepEqual(unheldComponents(held), []);
  const placed = held.features["r1"]!;
  assert.equal(placed.type, "externalPart");
  assert.deepEqual((placed as ExternalPartRef).placement.position, [4, 3, 1.6]);
});

test("REPAIR — a materialised plane is RE-DERIVED when its feature moves, not frozen", () => {
  // MEASURED: `resolveDatumPlanes` consulted `doc.planes` BEFORE the datum-plane feature, and
  // `withResolvedDatumPlanes` writes its own answers into `doc.planes`. So the first materialisation
  // FROZE the plane: a stack edit moved the FEATURE and every later resolution returned the stale
  // entry. `rebuild.ts:602` and `ops/build.ts` resolve computed-first, so after a stack edit the
  // kernel built copper at the new elevation while `documentPads`, `planarPlacement` and the
  // autoplacer worked at the old one — two answers to one question, reported by nothing.
  let doc = newDocument("stack-edit");
  doc = addFeature(doc, {
    id: "dp_fcu",
    name: "F.Cu",
    type: "datumPlane",
    base: "plane_xy",
    offset: 1.5512,
  } as never);

  const materialised = withResolvedDatumPlanes(doc);
  assert.deepEqual(materialised.planes!["dp_fcu"]!.origin, [0, 0, 1.5512]);
  // Idempotent: the same document back, by reference.
  assert.equal(withResolvedDatumPlanes(materialised), materialised);

  // Now the cross-section changes — the core goes 1.065 → 0.5 mm, so F.Cu drops by 0.565 mm.
  const edited: ThreeDDocument = {
    ...materialised,
    features: {
      ...materialised.features,
      dp_fcu: { ...(materialised.features["dp_fcu"] as never as object), offset: 0.9862 } as never,
    },
  };
  assert.deepEqual(resolveDatumPlanes(edited).get("dp_fcu")!.origin, [0, 0, 0.9862]);
  assert.deepEqual(documentPlane(edited, "dp_fcu")!.origin, [0, 0, 0.9862]);
  assert.deepEqual(withResolvedDatumPlanes(edited).planes!["dp_fcu"]!.origin, [0, 0, 0.9862]);
  // …and a component held on it follows the copper rather than staying at the old elevation.
  const withPart = addFeature(edited, {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    operation: "new",
  } as never);
  const held = addPlanarMate(withPart, { id: "pm", component: "r1", plane: "dp_fcu", u: 2, v: 0 });
  assert.deepEqual((held.features["r1"] as ExternalPartRef).placement.position, [2, 0, 0.9862]);
  // The base case is untouched: `plane_xy` is a builtin, not a feature, and still resolves.
  assert.deepEqual(documentPlane(edited, "plane_xy")!.origin, [0, 0, 0]);
});

test("REPAIR — ONE PRECEDENCE MINTS THE PAD AND DRAWS IT: the FEATURE wins in both halves", () => {
  // MEASURED, and it is the same defect as the test above arriving through the other door.
  // `documentPads` resolved its plane with `requirePlane`, which read `doc.planes[id] ?? datums.get(id)`
  // — the MATERIALISATION first — while `documentPlane` (which `app-eda`'s `padPoint` calls to DRAW
  // the crosshair) reads the FEATURE first. On a board that has been materialised once and then had
  // its cross-section edited, ONE id names two different planes, and the pad was minted against one
  // and drawn against the other. Neither half was wrong on its own; nothing said they disagreed.
  //
  // The stale entry here differs from the feature in x as well as z, so the disagreement is a
  // horizontal 5 mm — a crosshair beside the pad rather than merely at the wrong elevation.
  let doc = newDocument("both-entries");
  doc = addFeature(doc, {
    id: "dp_fcu",
    name: "F.Cu",
    type: "datumPlane",
    base: "plane_xy",
    offset: 0.9862,
  } as never);
  doc = {
    ...doc,
    planes: {
      ...doc.planes,
      dp_fcu: {
        id: "dp_fcu",
        name: "F.Cu (materialised before the stack edit)",
        origin: [5, 0, 1.5512],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
    },
  };
  doc = addFeature(doc, {
    id: "r9",
    name: "R9",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [10, 0, 0.9862], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      libId: "Resistor_SMD:R_0805_2012Metric",
      layers: [{ name: "F.Cu", plane: "dp_fcu" }],
      pads: [{ terminal: "1", layer: "F.Cu", at: [-1, 0] }],
    },
    operation: "new",
  } as never);

  // POSITIVE CONTROL: the document really does hold BOTH entries under one id, and they disagree.
  assert.deepEqual(doc.planes!["dp_fcu"]!.origin, [5, 0, 1.5512]);
  assert.deepEqual(resolveDatumPlanes(doc).get("dp_fcu")!.origin, [0, 0, 0.9862]);

  const pad = documentPads(doc).find((p) => p.terminal === "1");
  assert.ok(pad, "the placed footprint mints its pad");
  // The part is at world x = 10 and the pad is 1 mm behind it, so the pad is at world x = 9. Measured
  // in the FEATURE's frame (origin x = 0) that is u = 9; in the stale entry's (origin x = 5) it is 4.
  assert.deepEqual(pad.at, [9, 0], "the pad is minted in the feature's frame, not the stale one");

  // THE ROUND TRIP IS THE CLAIM: drawing the pad back through THE ONE LOOKUP — which is exactly what
  // `app-eda`'s `padPoint` does — must return the world point the placement put it at. Under the two
  // precedences it returned [4, 0, 0.9862]: a crosshair 5 mm from its own pad, silently.
  const drawn = planePoint(documentPlane(doc, pad.plane)!, pad.at[0], pad.at[1]);
  assert.deepEqual(drawn, [9, 0, 0.9862]);
});

test("REPAIR — the numeric fields and the MATE SOLVER cannot move a held component off its plane", () => {
  // `ConstraintsPanel` edits a placed component's position/orientation through `setComponentPlacement`
  // with no planar check, and its Solve button runs `solveAssembly`, which writes `feature.placement`
  // back for every `externalPart` and knows nothing about planar mates. Both go through this one
  // function, so both are closed here.
  const doc = board();
  const asked = setComponentPlacement(doc, "r1", {
    position: [24, 7, 40],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  const mate = planarMateOf(asked, "r1")!;
  assert.equal(mate.u, 24);
  assert.equal(mate.v, 7);
  // The out-of-plane 38.4 mm is DISCARDED by the constraint, not written: the plane is at z = 1.6.
  assert.deepEqual((asked.features["r1"] as ExternalPartRef).placement.position, [24, 7, 1.6]);
  assert.deepEqual(unheldComponents(asked), [], "and it is held, not merely moved");
  // The pads followed the mate, which is the whole point of routing this through the door.
  assert.deepEqual(padAt(asked, R1_PAD1), [23, 7]);

  // A FREE component is untouched by any of this — the door only exists for held ones.
  const free = removePlanarMate(doc, "pm_r1");
  const moved = setComponentPlacement(free, "r1", {
    position: [24, 7, 40],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  assert.deepEqual((moved.features["r1"] as ExternalPartRef).placement.position, [24, 7, 40]);
});

test("REPAIR — the numeric fields hold a component mated to an UNMATERIALISED datum plane", () => {
  // The blind spot in the repair above: `setComponentPlacement` resolved the mate's plane through
  // `doc.planes[…]` alone. A mate may be held on a datum-plane FEATURE that was never materialised —
  // that is exactly the state W4's generator leaves a board in, it is the plane list
  // `holdComponentOnPlane` offers a user, and `addPlanarMate` accepts it because `requirePlane`
  // resolves features too. On such a mate this door fell through to a RAW placement write: the one
  // function whose entire purpose is never to write a pose wrote one, and the next
  // `applyPlanarMates` discarded it. The three resolvers must all answer the same question.
  let doc = newDocument("unmaterialised");
  doc = addFeature(doc, {
    id: "dp_fcu",
    name: "F.Cu",
    type: "datumPlane",
    base: "plane_xy",
    offset: 1.6,
  } as never);
  doc = addFeature(doc, {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    operation: "new",
  } as never);
  // The plane is a FEATURE and nothing else: `doc.planes` never heard of it.
  assert.equal(doc.planes?.["dp_fcu"], undefined);
  const held = addPlanarMate(doc, { id: "pm", component: "r1", plane: "dp_fcu", u: 0, v: 0 });

  const asked = setComponentPlacement(held, "r1", {
    position: [24, 7, 40],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  const mate = planarMateOf(asked, "r1")!;
  assert.equal(mate.u, 24, "the door wrote the mate parameter, not the placement");
  assert.equal(mate.v, 7);
  // The out-of-plane 38.4 mm is discarded by the constraint. Before the fix the placement was
  // written through verbatim at z = 40 and the mate stayed at (0, 0).
  assert.deepEqual((asked.features["r1"] as ExternalPartRef).placement.position, [24, 7, 1.6]);
  assert.deepEqual(unheldComponents(asked), []);
});

test("REPAIR — setPlanarMateParams re-plants the mate when the PLANE changes", () => {
  // A footprint's copper layer is editable. Re-projecting a pose against a NEW plane and writing it
  // through a mate that still names the OLD one reports a plane the mate does not hold — a nearest
  // fit dressed as a success, invisible to `unheldComponents` because the derived placement is
  // self-consistent with the stale plane.
  const doc = board();
  const flipped = setPlanarMateParams(doc, "r1", { plane: "plane_bcu", side: -1 });
  assert.equal(planarMateOf(flipped, "r1")!.plane, "plane_bcu");
  // B.Cu's plane is at z = 0, so the part is at the bottom copper and not at F.Cu's 1.6 mm.
  assert.deepEqual((flipped.features["r1"] as ExternalPartRef).placement.position, [10, 0, 0]);
  assert.deepEqual(unheldComponents(flipped), []);
  // A plane the document does not carry is refused rather than stored.
  assert.throws(
    () => setPlanarMateParams(doc, "r1", { plane: "plane_nope" }),
    (e: unknown) => {
      assert.ok(e instanceof PlanarMateError);
      assert.equal(e.code, "planar-mate-plane-missing");
      return true;
    },
  );
});

test('REPAIR — "the next rebuild" is THE REBUILD: a pose written behind the mate\'s back is discarded', async () => {
  // The clause is literally "the component snaps back ON THE NEXT REBUILD". In this codebase a
  // rebuild is `ui/model/rebuild.ts`, and it did not re-derive held placements — `applyPlanarMates`
  // was called ONLY from inside the mate's own doors and from this test file. So a placement written
  // by any other route (an undo to a state authored before the mate existed, an import, an agent tool
  // merging a `placement` patch) persisted indefinitely: the body sat where it was written, the pads
  // stayed where the mate said, and nothing threw. Run through the REAL rebuild in kernel-free mode.
  const { rebuild } = await import("../ui/model/rebuild");
  const doc = board();

  // Baseline: the trace sketch's endpoint "a" is PINNED to R1's pad 1, which the mate puts at u = 9.
  const clean = rebuild(doc, null);
  assert.equal(clean.sketches.get("s_t1")!.sketch.points["a"]!.x, 9);

  // Now write the placement directly — 15 mm off — and add a stale gizmo transform on top.
  const strayed: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      r1: {
        ...(doc.features["r1"] as ExternalPartRef),
        placement: { position: [25, 7, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
      },
    },
    bodyMeta: {
      r1: {
        transform: {
          position: [40, 0, 1.6],
          quaternion: [0, 0, 0, 1],
          scale: 1,
          pivot: [10, 0, 1.6],
        },
      },
    },
  };
  assert.equal(unheldComponents(strayed).length, 2, "both kinds are named before the rebuild");
  // Without the re-derivation the pinned endpoint follows the stray placement to u = 24.
  assert.deepEqual(padAt(strayed, R1_PAD1), [24, 7]);

  const rebuilt = rebuild(strayed, null);
  assert.equal(rebuilt.sketches.get("s_t1")!.sketch.points["a"]!.x, 9, "it snapped back");
  assert.equal(rebuilt.sketches.get("s_t1")!.sketch.points["a"]!.y, 0);
  // R1 still reports "linked part geometry not loaded yet" — there is no Drive in a unit test — which
  // is a different failure from the constraint's, and the constraint has nothing to say here.
  assert.doesNotMatch(rebuilt.errors["r1"] ?? "", /planar|mate/i);
});

test("REPAIR — a DANGLING mate is reported by the rebuild per component, and does not stop it", async () => {
  const { rebuild } = await import("../ui/model/rebuild");
  const doc = board();
  // A SECOND component held on a plane the document does not carry, so the rest of the board — its
  // sketches, its via, its mounting hole — is intact and can be checked for collateral damage.
  const withOrphan: ThreeDDocument = {
    ...addFeature(doc, {
      id: "r2",
      name: "R2",
      type: "externalPart",
      fileName: "R_0805.3d.tsx",
      placement: { position: [20, 0, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
      operation: "new",
    } as never),
    assembly: {
      ...(doc.assembly ?? { mates: [] }),
      planar: [
        ...(doc.assembly?.planar ?? []),
        { id: "pm_r2", component: "r2", plane: "plane_gone", u: 0, v: 0, rotationDeg: 0, side: 1 },
      ],
    },
  };
  const result = rebuild(withOrphan, null);
  assert.match(result.errors["r2"]!, /cannot hold anything/);
  assert.match(result.errors["r2"]!, /datum plane "plane_gone" is not in this document/);
  // …and the rest of the document still evaluated: the via's own sketch is solved. Before this the
  // refusal came out of `applyPlanarMates` as a throw at the top of `rebuild`, which would have taken
  // every other feature with it.
  assert.ok(result.sketches.get("s_via"), "one refused mate does not take the document with it");
  assert.ok(result.sketches.get("s_t1"));
});
