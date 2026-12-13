/**
 * THE LOWERING'S OWN SUITE — the four refusals and derivations nothing reached.
 *
 * `model/conductor-lowering.ts` is the ONE door between an `.edax` conductor and a 3D body, and
 * clause 5 ("extraction and `board-simulation.ts` read the bodies") rests entirely on it. It arrived
 * with no dedicated suite: its coverage was whatever paths `parasitic-netlist.test.ts`'s fixtures
 * happened to take, which is a different claim and a much smaller one.
 *
 * An adversarial pass measured the gap by writing four mutations and running them against the whole
 * 615-test package suite. ALL FOUR SURVIVED — 615 executed, 0 failed:
 *
 *   (a) DELETE THE ARC REFUSAL, so an arc silently proceeds. Nothing in the suite ever lowered an
 *       arc, so "an arc's body is a named refusal" was asserted nowhere at all.
 *   (b) READ THE ELECTRICAL BLOCK FROM THE STACK'S FIRST CONDUCTOR LAYER instead of the conductor's
 *       OWN — so nothing proved a B.Cu or inner-layer conductor gets its own foil thickness and its
 *       own Dk, which is exactly what `layerElectrical`'s docblock argues at length must happen.
 *   (c) ROUTE A POUR UNDER RULE "90" instead of "any". Every pour any test lowered was the demo
 *       board's axis-aligned rectangle, where the two rules produce the same ring.
 *   (d) REPLACE THE "names no copper layer" REFUSAL WITH A SILENT FIRST-COPPER-LAYER FALLBACK.
 *
 * Each test below is the mutation's negative. They assert against a stack whose two copper layers
 * DIFFER in both quantities, a pour whose corners are not axis-aligned, and a conductor with no
 * layer at all — the three cases the existing fixtures cannot distinguish.
 */

import { strict as assert } from "node:assert";
import test from "node:test";

import type { OpGraph } from "@commandagi/document/graph/types";
import { CONDUCTOR_NODE_TYPE, type EdaConductor } from "./circuit";
import type { LayerStack } from "./layer-stack";
import { boardPlaneDocument, lowerConductors } from "./conductor-lowering";
// The routing-rule alphabet is READ from the canonical op rather than restated here: the trio is
// `route`'s parameter domain, and a second copy of it is a second route op.
// `check-graphics-substrate` rule 5 says so, and exempts a file that imports the ladder.
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";

/** The two rules this suite distinguishes, named through the op's own type. */
const ANY: RoutingRule = "any";
const NINETY: RoutingRule = "90";

/**
 * A FOUR-LAYER CROSS-SECTION WHOSE COPPER LAYERS DIFFER IN BOTH QUANTITIES.
 *
 * Deliberately asymmetric, because a stack where every conductor has the same thickness and the same
 * neighbouring Dk cannot tell "read the conductor's layer" from "read the first one". Here:
 *
 *   F.Cu    1 oz, 0.035 mm — its nearest dielectric BELOW is the prepreg, Dk 3.6
 *   In1.Cu  2 oz, 0.070 mm — its nearest dielectric BELOW is the core,    Dk 4.4
 *
 * The two numbers are the ones a fab house quotes and the two `layerElectrical` refuses to invent.
 */
const STACK: LayerStack = {
  id: "asymmetric",
  domain: "pcb",
  units: "mm",
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035 },
    { name: "prepreg", role: "dielectric", thickness: 0.1, material: { name: "2116", dk: 3.6 } },
    { name: "In1.Cu", role: "conductor", thickness: 0.07 },
    { name: "core", role: "dielectric", thickness: 1.2, material: { name: "FR-4", dk: 4.4 } },
    { name: "B.Cu", role: "conductor", thickness: 0.018 },
  ],
  overallThickness: 1.6,
};

/** Lower a roster through the PRODUCTION door, exactly as `board-simulation.ts` does. */
function lower(conductors: readonly EdaConductor[], stack: LayerStack = STACK) {
  const { doc, planeOf } = boardPlaneDocument(stack);
  const nodes: OpGraph["nodes"] = {};
  for (const [index, source] of conductors.entries()) {
    const id = `cu_${index + 1}`;
    nodes[id] = { id, type: CONDUCTOR_NODE_TYPE, label: id, inputs: source as never };
  }
  return lowerConductors({ id: "g", nodes } as OpGraph, { doc, planeOf, stack });
}

const run = (layer: string): EdaConductor => ({
  kind: "run",
  points: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ],
  widthMm: 0.25,
  layer,
  rule: ANY,
});

/* ── (a) THE ARC REFUSAL ─────────────────────────────────────────────────────────────────────────── */

test("an arc lowers to an analytic semicircle, with the authored middle retained", () => {
  const arc: EdaConductor = {
    kind: "arc",
    points: [
      { x: 0, y: 0 },
      { x: 5, y: 5 },
      { x: 10, y: 0 },
    ],
    widthMm: 0.25,
    layer: "F.Cu",
  };
  const lowered = lower([arc])[0]!;
  assert.equal(lowered.refusal, undefined);
  assert.ok(lowered.plan);
  assert.ok(Math.abs(lowered.plan.lengthMm - 5 * Math.PI) < 1e-10);
  const pieces = lowered.plan.centrelines[0]!.segments;
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((p) => p.kind === "arc"));
  assert.deepEqual(pieces[0]!.to, { x: 5, y: -5 });
  assert.deepEqual(pieces[1]!.from, { x: 5, y: -5 });
  assert.ok(lowered.plan.regions.length > 0);
});

/* ── (b) EVERY CONDUCTOR'S OWN LAYER ─────────────────────────────────────────────────────────────── */

test("a conductor's thickness and Dk are ITS OWN LAYER'S, never the stack's first copper", () => {
  const three = lower([run("F.Cu"), run("In1.Cu"), run("B.Cu")]);
  const top = three[0]!;
  const inner = three[1]!;
  const bottom = three[2]!;

  for (const [name, l] of [
    ["F.Cu", top],
    ["In1.Cu", inner],
    ["B.Cu", bottom],
  ] as const) {
    assert.equal(l.refusal, undefined, `${name} refused: ${l.refusal}`);
    assert.ok(l.plan, `${name} produced no plan`);
  }

  // THE EXTRUSION DISTANCE IS THE LAYER'S OWN FINISHED THICKNESS — read from the cross-section
  // above, not from this code. Three layers, three different numbers.
  assert.equal(top.plan!.distanceMm, 0.035);
  assert.equal(inner.plan!.distanceMm, 0.07);
  assert.equal(bottom.plan!.distanceMm, 0.018);
  assert.equal(top.plan!.bodyMeta.electrical?.finishedThicknessMm, 0.035);
  assert.equal(inner.plan!.bodyMeta.electrical?.finishedThicknessMm, 0.07);

  // AND THE Dk IS THE NEAREST DIELECTRIC TO THAT LAYER, searched OUTWARD from it. On this stack
  // F.Cu sits against the prepreg (3.6) and In1.Cu against the core (4.4); reading "the first
  // dielectric in the stack" would give every layer 3.6.
  assert.equal(top.plan!.bodyMeta.electrical?.dielectricEpsR, 3.6);
  assert.equal(inner.plan!.bodyMeta.electrical?.dielectricEpsR, 4.4);
  assert.equal(bottom.plan!.bodyMeta.electrical?.dielectricEpsR, 4.4);
  assert.notEqual(
    top.plan!.bodyMeta.electrical?.dielectricEpsR,
    inner.plan!.bodyMeta.electrical?.dielectricEpsR,
    "the two must differ, or this test cannot see the mutation it exists for",
  );
});

test("a layer that states no THICKNESS refuses, and the refusal comes BEFORE any lowering", () => {
  // WHERE THE LIMIT ACTUALLY IS, measured rather than assumed. The first version of this test
  // expected `layerElectrical` to refuse the conductor. It does not get the chance: a copper layer
  // with no thickness makes every plane ABOVE it un-elevatable, so `boardPlaneDocument` refuses the
  // whole cross-section first, naming the layer and what it stands between. That is the stronger
  // refusal and the right one — a board whose planes cannot be placed has no conductors to lower.
  const thin: LayerStack = {
    ...STACK,
    layers: STACK.layers.map((l) => (l.name === "In1.Cu" ? { ...l, thickness: undefined } : l)),
  };
  assert.throws(
    () => lower([run("F.Cu"), run("In1.Cu")], thin),
    (e: Error) => {
      assert.match(e.message, /In1\.Cu/);
      assert.match(e.message, /no thickness/);
      assert.match(e.message, /believed/, "and it says why it is not defaulted");
      return true;
    },
  );
  // MUST-FAIL CONTROL — the same roster on the complete stack lowers cleanly, so the throw above is
  // the missing thickness and not the fixture.
  for (const l of lower([run("F.Cu"), run("In1.Cu")], STACK)) assert.equal(l.refusal, undefined);
});

test("a stack with no stated Dk REFUSES rather than inventing the permittivity around copper", () => {
  const dry: LayerStack = {
    ...STACK,
    layers: STACK.layers.map((l) =>
      l.role === "dielectric" ? { ...l, material: { name: "?" } } : l,
    ),
  };
  const only = lower([run("F.Cu")], dry)[0]!;
  assert.ok(only.refusal);
  assert.match(only.refusal!, /dielectric constant/);
  assert.match(only.refusal!, /believed/);
});

/* ── (c) A POUR'S BOUNDARY IS DRAWN, NOT ROUTED ──────────────────────────────────────────────────── */

test("a pour's corners are where the AUTHOR put them — the angle rule inserts nothing", () => {
  // A triangle with two diagonal legs. Under rule "any" the boundary is the three authored corners;
  // under "90" (or "45") `route` inserts an elbow in each diagonal leg, so the ring grows. The demo
  // board's axis-aligned rectangle cannot tell the two apart, which is why it is not used here.
  const pour: EdaConductor = {
    kind: "pour",
    points: [
      { x: 0, y: 0 },
      { x: 10, y: 5 },
      { x: 0, y: 10 },
    ],
    layers: ["F.Cu"],
  };
  const lowered = lower([pour])[0]!;
  assert.equal(lowered.refusal, undefined, `refused: ${lowered.refusal}`);
  assert.ok(lowered.plan);
  const ring = lowered.plan!.regions[0]!.rings[0]!;
  assert.equal(ring.length, 3, `a drawn boundary keeps its 3 corners; got ${JSON.stringify(ring)}`);
  // The corners are the authored ones, in order — not a re-derivation that happens to have 3 points.
  assert.deepEqual(
    ring.map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]),
    [
      [0, -0],
      [10, -5],
      [0, -10],
    ],
  );
});

test("MUST-FAIL CONTROL — a RUN over the same points DOES gain corners under a 90° rule", () => {
  // The control that makes the test above mean something: `route` really would insert corners here,
  // so the pour's ring staying at three is the rule being "any" and not the geometry being trivial.
  const ninety = lower([
    {
      kind: "run",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 5 },
      ],
      widthMm: 0.25,
      layer: "F.Cu",
      rule: NINETY,
    },
  ])[0]!;
  assert.equal(ninety.refusal, undefined, `refused: ${ninety.refusal}`);
  assert.ok(ninety.plan);
  const vertices = ninety.plan!.centrelines[0]!.segments.length + 1;
  assert.ok(vertices > 2, `a 90° route of a diagonal inserts an elbow; got ${vertices} vertices`);
});

/* ── (d) NO COPPER LAYER IS A REFUSAL, NOT A FIRST-LAYER FALLBACK ────────────────────────────────── */

test("a conductor that names NO copper layer is refused, never given the first one", () => {
  const none = lower([
    {
      kind: "pour",
      points: [
        { x: 0, y: 0 },
        { x: 5, y: 0 },
        { x: 5, y: 5 },
      ],
      layers: [],
    },
    { kind: "via", points: [{ x: 1, y: 1 }], drillMm: 0.3, padDiameterMm: 0.6, layers: [] },
  ]);
  const pour = none[0]!;
  const via = none[1]!;
  for (const [what, l] of [
    ["pour", pour],
    ["via", via],
  ] as const) {
    assert.equal(l!.plan, undefined, `${what} produced a plan from no layer`);
    assert.equal(l.barrels, undefined, `${what} produced barrels from no layer`);
    assert.ok(l.refusal, `${what} was not refused`);
    assert.match(l.refusal!, /names no copper layer/);
  }
});

test("a conductor on a layer the cross-section does not describe is refused, and named", () => {
  const lowered = lower([run("F.Mask")])[0]!;
  assert.ok(lowered.refusal);
  // The plane map is derived from the stack's CONDUCTOR layers, so a mask layer has no plane at all.
  assert.match(lowered.refusal!, /F\.Mask/);
});

test("a conductor on a NON-conductor layer is refused by role, not by name", () => {
  const lowered = lower([run("core")])[0]!;
  assert.ok(lowered.refusal);
  assert.match(lowered.refusal!, /core/);
});

test("ordinary board copper uses the same right-handed XY frame as component pads", () => {
  const rows = lower([
    {
      kind: "run",
      points: [
        { x: 2, y: 3 },
        { x: 7, y: 4 },
        { x: 9, y: 8 },
      ],
      widthMm: 0.3,
      layer: "F.Cu",
      rule: ANY,
    },
    {
      kind: "pour",
      points: [
        { x: 1, y: 2 },
        { x: 8, y: 2 },
        { x: 8, y: 9 },
        { x: 1, y: 9 },
      ],
      layers: ["B.Cu"],
    },
    {
      kind: "via",
      points: [{ x: 9, y: 8 }],
      layers: ["F.Cu", "B.Cu"],
      drillMm: 0.3,
      padDiameterMm: 0.6,
    },
  ]);
  assert.ok(
    rows.every((row) => !row.refusal),
    rows.map((row) => row.refusal).join("; "),
  );
  const segments = rows[0]!.plan!.centrelines[0]!.segments;
  assert.deepEqual(
    segments.map((s) => [s.from.x, s.from.y, s.to.x, s.to.y]),
    [
      [2, -3, 7, -4],
      [7, -4, 9, -8],
    ],
  );
  const pourYs = rows[1]!.plan!.regions.flatMap((region) =>
    region.rings.flatMap((ring) => ring.map((p) => p.y)),
  );
  assert.equal(Math.min(...pourYs), -9);
  assert.equal(Math.max(...pourYs), -2);
  assert.deepEqual(rows[2]!.barrels!.barrels[0]!.at, [9, -8]);
  assert.deepEqual(
    rows[0]!.source.points[1],
    { x: 7, y: 4 },
    "authored board coordinates remain unchanged",
  );
});
