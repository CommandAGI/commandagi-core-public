/**
 * W6 CLAUSE 2 — A TRACE CROSSING A SEAM IS ONE CONDUCTOR.
 *
 * A SEAM IS A CUT IN 2D THAT IS NOT A CUT IN 3D. In the flat view a run crossing one is TWO CURVES
 * with endpoints on opposite edges of the domain; on the part it is one continuous piece of copper.
 * If it lifts back as two, the design silently gains an open circuit nobody drew — the worst failure
 * this feature has, because it renders as two neat traces and simulates as a break.
 *
 * ── THE HALF THAT WAS MISSING, AND WHY IT WAS NOT THE LIFT'S ────────────────────────────────────
 *
 * `liftPath` has taken a LIST of curves since W16 wrote it, and rejoins two whose facing ends land on
 * the same point of the part. What could not be expressed was the DOCUMENT: `ConductorPathRef` held
 * one ordered run of points and nothing that said "the drawn curve ends here". So a seam-crossing
 * conductor could be lifted and never authored, and `mountOn` refused every attempt as a split run.
 * `breakAfter` closes that, and `ConductorPlan.centrelines`/`.regions` are the plural the lift always
 * assumed.
 *
 * IT CANNOT BE INFERRED, and the third test below is that argument as an assertion rather than a
 * comment: the same four points WITHOUT the break are a legal run that goes the long way round, and
 * the two readings differ by most of a lap. `map.ts` paid for this once already — a flex circuit
 * wrapped exactly once round its barrel measured 0 mm, because the code guessed.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { addFeature, newDocument } from "./document";
import { emptySketch, type Sketch } from "./sketch/types";
import { BARREL_RADIUS, barrelAtlas, liftPath, liftedNet } from "./unwrap";
import { traceConductorPlan } from "./conductor";
import { buildTraceSolid } from "./conductor-build";
import type { ConductorElectrical } from "./materials";
import type { PcbTraceFeature, SketchFeature, ThreeDDocument } from "./types";
import type { Id } from "./ids";

const COPPER: ConductorElectrical = {
  conductivitySPerM: 5.8e7,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};

const CIRCUMFERENCE = 2 * Math.PI * BARREL_RADIUS;
const Y = 15;
/** How far each side of the seam the run reaches, in flat millimetres. */
const REACH = 20;

function sketchWith(points: Record<Id, [number, number]>): Sketch {
  const s = emptySketch();
  for (const [id, [x, y]] of Object.entries(points)) {
    s.points[id] = { id, x, y } as (typeof s.points)[string];
    s.pointOrder.push(id);
  }
  return s;
}

/**
 * A run that crosses the barrel's seam: it reaches the cut at `x = 2πR`, and resumes at `x = 0`.
 *
 * `breakAfter: ["p1"]` is the whole of the authoring change — the author saying the drawn curve ENDS
 * at the cut. Without it the four points are one curve that steps backwards across the domain.
 */
function seamRun(breakAfter: Id[] | undefined): ThreeDDocument {
  let doc = newDocument("seam");
  doc = addFeature(doc, {
    id: "s_seam",
    name: "s_seam",
    type: "sketch",
    plane: { type: "unwrap", domain: barrelAtlas() },
    sketch: sketchWith({
      p0: [CIRCUMFERENCE - REACH, Y],
      p1: [CIRCUMFERENCE, Y],
      p2: [0, Y],
      p3: [REACH, Y],
    }),
  } as SketchFeature);
  return addFeature(doc, {
    id: "t_seam",
    name: "seam run",
    type: "pcbTrace",
    path: { sketch: "s_seam", points: ["p0", "p1", "p2", "p3"], ...(breakAfter ? { breakAfter } : {}) },
    layer: { name: "Surface.Cu" },
    rule: "any",
    width: 0.3,
    conductor: COPPER,
    operation: "new",
  } as PcbTraceFeature);
}

test("CLAUSE 2 — a run crossing a SEAM is ONE conductor, and its length is the two reaches", () => {
  const doc = seamRun(["p1"]);
  const plan = traceConductorPlan(doc, doc.features.t_seam as PcbTraceFeature);
  assert.ok(!("kind" in plan), `refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) return;

  // TWO CURVES in the flat view — which is what a seam crossing looks like — and ONE conductor.
  assert.equal(plan.centrelines.length, 2, "the flat drawing is two curves");
  assert.equal(plan.regions.length, 2);
  assert.equal(plan.mount.kind, "unwrap");
  if (plan.mount.kind !== "unwrap") return;
  assert.equal(plan.mount.lift.conductors.length, 1, "ONE piece of copper on the part");

  // AND THE NET SAYS SO INDEPENDENTLY. `liftedNet` re-derives the ends rather than reading the lift's
  // join rule, so it still catches a lift that stopped joining.
  const net = liftedNet(plan.mount.lift);
  assert.equal(net.conductors, 1);
  assert.deepEqual(net.phantomOpens, [], "no terminal faces another at the same point of the part");
  assert.equal(net.terminals.length, 2, "two open ends: the two the author drew");

  // ANCHORED on arithmetic: a cylinder is developable, so the unwrap is an isometry and the copper is
  // exactly the two flat reaches. Not on what the code returned.
  assert.ok(
    Math.abs(plan.lengthMm - 2 * REACH) < 1e-4,
    `the run is ${2 * REACH} mm on the part, got ${plan.lengthMm}`,
  );
  // The crossing is classified as a SEAM by the atlas, not assumed.
  assert.deepEqual(
    plan.mount.lift.crossings.map((c) => c.kind),
    ["seam"],
  );
});

test("CLAUSE 2 — it is ONE body, built as two patches of the SAME chart", () => {
  const doc = seamRun(["p1"]);
  const plan = traceConductorPlan(doc, doc.features.t_seam as PcbTraceFeature);
  assert.ok(!("kind" in plan));
  if ("kind" in plan) return;

  // The barrel is ONE chart, so both pieces are patches of it — and the piece count is per CURVE,
  // not per chart, which is why cutting them together would have asked for one patch holding both.
  assert.equal(plan.patches.length, 2);
  assert.deepEqual(
    plan.patches.map((p) => `${p.chart}:${p.surface.kind}`),
    ["barrel:cylinder", "barrel:cylinder"],
  );

  const patched: string[] = [];
  let fused = 0;
  const solid = buildTraceSolid(
    {
      makeSurfacePatch: (surface) => (patched.push(surface.kind), patched.length),
      thicken: () => 100 + patched.length,
      makeCylinder: () => 0,
      cut: () => 0,
      fuse: (a, b) => (fused++, a + b),
    },
    plan,
  );
  assert.deepEqual(patched, ["cylinder", "cylinder"]);
  assert.equal(fused, 1, "the two pieces FUSE — one body, not two that happen to touch");
  assert.equal(solid, 203);
});

test("CLAUSE 2's ARGUMENT — the same four points WITHOUT the break go the long way round", () => {
  // The break is not decoration and cannot be inferred. Without it the run is one curve whose middle
  // step crosses the whole domain BACKWARDS, and `route`/`measurePath` are right to measure it: that
  // is a lap of the barrel, which is a legal thing to draw. So the two readings are 2*REACH and
  // 2*REACH + a full circumference — exactly one lap apart, and a code that guessed would be choosing
  // between two real designs rather than approximating one.
  const doc = seamRun(undefined);
  const plan = traceConductorPlan(doc, doc.features.t_seam as PcbTraceFeature);
  assert.ok(!("kind" in plan), `refused: ${JSON.stringify(plan)}`);
  if ("kind" in plan) return;
  assert.equal(plan.centrelines.length, 1);
  // WHERE THE LIMIT IS, derived rather than chosen. `measurePath` integrates the length on the part
  // by chords: 1024 samples over 3 segments is ~341 across the full lap, and a circle's chord sum is
  // short by `L * pi^2 / (6 N^2)` — 1.06e-3 mm here, which is the whole of the deviation below.
  const chordal = (CIRCUMFERENCE * Math.PI ** 2) / (6 * 341 ** 2);
  assert.ok(
    Math.abs(plan.lengthMm - (2 * REACH + CIRCUMFERENCE)) < 2 * chordal,
    `two reaches plus a lap is ${2 * REACH + CIRCUMFERENCE} mm, got ${plan.lengthMm}`,
  );
  assert.ok(
    Math.abs(plan.lengthMm - 2 * REACH - CIRCUMFERENCE) < 2 * chordal,
    "the two readings are EXACTLY one lap apart, so the guess would not have been close",
  );
});

test("MUST-FAIL CONTROL — a lift that stops joining gives the net an OPEN NOBODY DREW", () => {
  // The failure clause 2 exists to prevent, produced deliberately: the SAME two curves, lifted with
  // the join disabled. Two conductors, and — this is the part a body count cannot see — their facing
  // terminals sit at the SAME POINT of the part. `liftedNet` is an independent derivation of the ends
  // rather than a second copy of the join rule, which is why it can still catch it.
  const atlas = barrelAtlas();
  const curves: [number, number][][] = [
    [
      [CIRCUMFERENCE - REACH, Y],
      [CIRCUMFERENCE, Y],
    ],
    [
      [0, Y],
      [REACH, Y],
    ],
  ];
  const joined = liftedNet(liftPath(atlas, curves));
  assert.equal(joined.conductors, 1, "control: with the join, ONE conductor");
  assert.deepEqual(joined.phantomOpens, []);

  const broken = liftedNet(liftPath(atlas, curves, -1));
  assert.equal(broken.conductors, 2, "without it, the run comes apart at the cut");
  assert.equal(broken.phantomOpens.length, 1, "and the two facing ends are at the same point");
  assert.equal(broken.phantomOpens[0]!.conductors.length, 2);
  // The point is ON the barrel at angle 0 — the seam itself.
  const [x, , z] = broken.phantomOpens[0]!.position;
  assert.ok(Math.abs(Math.hypot(x, z) - BARREL_RADIUS) < 1e-9 || Math.abs(x - BARREL_RADIUS) < 1e-9);
});

test("a break on a DATUM PLANE is refused: a plane's domain has no cut", () => {
  // The same authoring on a flat board is two separate pieces of copper, and fusing them would give a
  // body whose halves are not connected on the part. Refused by name rather than built.
  let doc = newDocument("flat");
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
    },
  };
  doc = addFeature(doc, {
    id: "s_flat",
    name: "s_flat",
    type: "sketch",
    plane: { type: "datum", plane: "plane_fcu" },
    sketch: sketchWith({ a: [0, 0], b: [5, 0], c: [10, 0], d: [15, 0] }),
  } as SketchFeature);
  doc = addFeature(doc, {
    id: "t_flat",
    name: "t_flat",
    type: "pcbTrace",
    path: { sketch: "s_flat", points: ["a", "b", "c", "d"], breakAfter: ["b"] },
    layer: { name: "F.Cu", plane: "plane_fcu" },
    rule: "any",
    width: 0.2,
    conductor: COPPER,
    operation: "new",
  } as PcbTraceFeature);

  const plan = traceConductorPlan(doc, doc.features.t_flat as PcbTraceFeature);
  assert.ok("kind" in plan && plan.kind === "refuse");
  if (!("kind" in plan)) return;
  assert.equal(plan.code, "path-break-on-a-flat-domain");
  assert.match(plan.detail, /a plane has no cut/);
});
