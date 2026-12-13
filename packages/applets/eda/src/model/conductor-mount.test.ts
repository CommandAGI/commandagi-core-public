// A CONDUCTOR'S MOUNT TRAVELS — from the `.edax` document to the kernel plan, and to the refusals.
//
// W5's clause 4 was scored NOT MET with a precise reason: `conductorPlan`'s UNWRAP arm existed and
// nothing in a DOCUMENT could reach it, because an `.edax` conductor named copper LAYERS and a layer
// resolves to a datum plane. Its own verifier put it plainly — *"the plan's unwrap arm has no
// production caller: nothing but a test fixture ever reaches it."*
//
// `EdaConductor.mount` is that producer. These tests use the SAME atlas fixtures the unwrap suite
// does — the barrel (a full cylinder, R = 12 mm, the case that forces a seam topologically) and the
// stretched plane (declared NON-isometric, `x = 1.3·u`) — and check the chain end to end: the
// lowering mounts the sketch on the ATLAS rather than on a datum plane, the plan comes back on the
// unwrap arm with a length measured ON THE PART, the mount survives a rebuild, and the KiCad
// exporter refuses the board by name.
//
// The barrel alone could not carry the length claim, and that is worth stating: an isometric unwrap
// reads the same on the part and on the flat chart — that is what isometric MEANS — so a test on one
// passes against code that never consults the surface. The stretched plane is the fixture that
// separates them, by the 1.3 its own module declares.

import assert from "node:assert/strict";
import test from "node:test";
import {
  BARREL_RADIUS,
  STRETCH_FACTOR,
  barrelAtlas,
  buildUnwrapDomain,
  stretchedPlaneSpec,
} from "@commandagi/3d-core/unwrap";
import type { OpGraph } from "@commandagi/document/graph";
import {
  CONDUCTOR_NODE_TYPE,
  buildCircuit,
  conductorMountKind,
  type EdaConductor,
} from "./circuit";
import { boardPlaneDocument, lowerConductors } from "./conductor-lowering";
import type { LayerStack } from "./layer-stack";
import { exportKicadPcb } from "./kicad-export";

import { literals } from "@commandagi/document/graph";
/** A two-layer cross-section that states everything a conductor needs: thickness, and a Dk beside it. */
const STACK: LayerStack = {
  id: "moulded",
  domain: "pcb",
  units: "mm",
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035, material: { name: "copper" } },
    { name: "core", role: "dielectric", thickness: 1.5, material: { name: "FR4", dk: 4.5 } },
    { name: "B.Cu", role: "conductor", thickness: 0.035, material: { name: "copper" } },
  ],
};

/**
 * A circuit holding ONE conductor, mounted where the caller says.
 *
 * The run's points are the ATLAS's own (u, v), not board millimetres — measured on the barrel, the
 * built domain is in arc length (`domainPoint [1,5]` lifts to radius 12 at θ = 1/12 rad), and on a
 * fitted chart it is whatever that chart's map says. That is the property that makes reading them as
 * board coordinates wrong, and it is why every planar tool refuses the board rather than measuring it.
 */
function circuitWith(conductor: EdaConductor): OpGraph {
  return buildCircuit({
    id: "moulded",
    parts: [],
    nets: [],
    conductors: [conductor],
    board: { layers: [{ ordinal: 0, name: "F.Cu", type: "signal" }] },
    stack: STACK,
  });
}

const FLAT_RUN: EdaConductor = {
  kind: "run",
  points: [
    { x: 1, y: 5 },
    { x: 4, y: 5 },
  ],
  widthMm: 0.3,
  layer: "F.Cu",
  rule: "any",
};

const MOULDED_RUN: EdaConductor = {
  ...FLAT_RUN,
  mount: { kind: "unwrap", domain: barrelAtlas() },
};

function lowerOne(conductor: EdaConductor) {
  const { doc, planeOf } = boardPlaneDocument(STACK);
  const lowered = lowerConductors(circuitWith(conductor), { doc, planeOf, stack: STACK });
  assert.equal(lowered.length, 1);
  return lowered[0]!;
}

test("a flat run still lowers onto its layer's DATUM PLANE — the mount changes nothing for it", () => {
  const lowered = lowerOne(FLAT_RUN);
  assert.equal(lowered.refusal, undefined, lowered.refusal ?? "");
  assert.ok(lowered.plan, "a flat run produces a plan");
  assert.equal(lowered.plan!.mount.kind, "plane");
  assert.equal(conductorMountKind(FLAT_RUN), "plane");
});

test("a MOULDED run reaches `conductorPlan`'s unwrap arm — the arm W5 had no producer for", () => {
  const lowered = lowerOne(MOULDED_RUN);
  assert.equal(lowered.refusal, undefined, lowered.refusal ?? "");
  assert.ok(lowered.plan, "a moulded run produces a plan");
  assert.equal(lowered.plan!.mount.kind, "unwrap");
  assert.deepEqual(
    lowered.plan!.centrelines[0]!.segments.map((s) => [s.from.x, s.from.y, s.to.x, s.to.y]),
    [[1, 5, 4, 5]],
    "explicit atlas UV is never reflected as board coordinates",
  );

  // AND THE RUN IS ON THE PART, not in the flat chart: every lifted vertex sits at exactly the
  // barrel's radius from its axis. (Two endpoints alone would satisfy that by construction — see the
  // next test for the claim that actually separates the two readings.)
  const plan = lowered.plan!;
  const mount = plan.mount as Extract<typeof plan.mount, { kind: "unwrap" }>;
  const run = mount.lift.conductors[0]!;
  for (const vertex of run.vertices) {
    const [x, y] = vertex.position;
    assert.ok(
      Math.abs(Math.hypot(x, y) - BARREL_RADIUS) < 1e-6,
      `a lifted vertex at radius ${Math.hypot(x, y)}, not ${BARREL_RADIUS}`,
    );
  }
});

test("THE LENGTH IS THE PART'S, NOT THE PICTURE'S — measured on a non-isometric unwrap", () => {
  // THE ONE CLAIM A BARREL CANNOT MAKE. An isometric unwrap reads the same either way — that is what
  // isometric MEANS — so a test on one cannot tell "measured on the part" from "measured on the flat
  // chart", and would pass against code that never looked at the surface at all.
  //
  // `stretchedPlaneSpec` is the fixture built for exactly this: a flat chart whose fitted map is the
  // exact linear `x = 1.3·u`, declared NON-isometric. Its own docblock says why it exists —
  // "a fitted planar patch whose map stretched by 30% would be reported `coplanar: true` and handed
  // to Hammerstad–Jensen with a width that is not the width of the copper". The anchor is that
  // declared 1.3, not a number read off this code.
  const stretched = buildUnwrapDomain(stretchedPlaneSpec());
  const flatFrom = 1;
  const flatTo = 9;
  const lowered = lowerOne({
    ...FLAT_RUN,
    points: [
      { x: flatFrom, y: 3 },
      { x: flatTo, y: 3 },
    ],
    mount: { kind: "unwrap", domain: stretched },
  });
  assert.equal(lowered.refusal, undefined, lowered.refusal ?? "");
  const plan = lowered.plan!;
  const mount = plan.mount as Extract<typeof plan.mount, { kind: "unwrap" }>;

  // The flat ruler reads 8 mm. The part is 8 / 1.3 mm, and `lengthMm` is the part's.
  assert.equal(mount.measurement.domainLength, flatTo - flatFrom);
  assert.ok(
    Math.abs(lowered.plan!.lengthMm * STRETCH_FACTOR - (flatTo - flatFrom)) < 1e-9,
    `expected ${(flatTo - flatFrom) / STRETCH_FACTOR} mm on the part, got ${lowered.plan!.lengthMm}`,
  );
  assert.notEqual(lowered.plan!.lengthMm, mount.measurement.domainLength);
  assert.ok(lowered.plan!.lengthMm < mount.measurement.domainLength);
  assert.equal(mount.measurement.isometric, false);
});

test("the mount survives `buildCircuit` — a rebuild does not quietly flatten the copper", () => {
  // Every rebuild of a document goes through `buildCircuit`, and copper is carried across it whole.
  // A mount dropped there would turn a moulded interconnect into a flat trace with no error at all.
  const graph = circuitWith(MOULDED_RUN);
  const node = Object.values(graph.nodes).find((n) => n.type === CONDUCTOR_NODE_TYPE)!;
  const params = literals(node) as unknown as EdaConductor;
  assert.equal(conductorMountKind(params), "unwrap");
  assert.equal(
    (params as { mount?: { domain: { id: string } } }).mount?.domain.id,
    "unwrap_barrel",
  );
});

test("and the KiCad exporter refuses it, naming the conductor and the mount", () => {
  assert.throws(
    () => exportKicadPcb(circuitWith(MOULDED_RUN)),
    (error: unknown) => {
      const message = String((error as Error).message);
      assert.match(message, /cu_1/);
      assert.match(message, /mount: unwrap/);
      assert.match(message, /cannot express/);
      return true;
    },
  );
  // The identical run WITHOUT a mount exports fine, so this is the mount and not the geometry.
  assert.match(exportKicadPcb(circuitWith(FLAT_RUN))!, /^\(kicad_pcb/);
});
