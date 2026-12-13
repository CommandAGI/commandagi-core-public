// THE CONSUMER TEST FOR W16 CLAUSE 6 — "make sure the simulation identifies when the 2d flat board
// assumptions break down", end to end and across the package boundary.
//
// Nothing here is a new mechanism. `PLANAR_CROSS_SECTION`'s `coplanar` clause already existed and
// already refused; what W16 adds is a SOURCE for the fact it reads, derived from the geometry the
// designer is working in rather than asserted by whoever happened to call the extraction. This file
// is where the two halves meet, and it lives in `app-eda` because that is the package that depends on
// both — `@commandagi/app-3d-design` is a dependency here and never the reverse.
//
// The concrete failure it prevents, which is the one this whole arc keeps finding: a trace rounding a
// bevel, extracted with the Hammerstad–Jensen microstrip formula, returning an impedance that is
// plausible and wrong. On a bevel the conductor's height above its return plane VARIES along the run,
// so there is no constant cross-section for a 2D closed form to be a closed form of — the number is
// not coarser, it is an answer to a different problem.

import { strict as assert } from "node:assert";
import test from "node:test";
import { checkPrecondition, refusePrecondition } from "@commandagi/3d-core/precondition";
import type { PreconditionFacts } from "@commandagi/3d-core/precondition";
import {
  CHANNEL_LENGTH,
  CHANNEL_RADIUS,
  bevelAtlas,
  bevelSpec,
  buildUnwrapDomain,
  channelAtlas,
  chartLocal,
  planarRunFacts,
  stretchedPlaneSpec,
} from "@commandagi/3d-core/unwrap";
import { MICROSTRIP_EXTRACTION, PLANAR_CROSS_SECTION } from "./parasitics";

/** Everything about the situation that is NOT the unwrap's to say: an ordinary flat-stack microstrip. */
const STACK_FACTS = {
  referencePlaneContinuous: true,
  copperOnFarSide: false,
  distinctDielectricConstants: 1,
  electricalLength: 0.02,
  widthOverHeight: 2.4,
  epsR: 4.4,
};

// The five-chart rail: top face, fillet, web, fillet, foot. Its flat domain runs x from -16.71 to
// 23.71 mm, with the top face occupying the leftmost 12 mm and the first fillet the 4.71 mm after it.
const Y = 10;

test("a run confined to one face is admitted by the planar closed form's precondition", () => {
  const atlas = bevelAtlas();
  const facts: PreconditionFacts = {
    ...STACK_FACTS,
    ...planarRunFacts(atlas, [[[-15, Y], [-10, Y], [-6, Y]]]),
  };
  assert.equal(facts.coplanar, true);
  assert.deepEqual(checkPrecondition(MICROSTRIP_EXTRACTION, facts), { admissible: true });
});

test("CLAUSE 6 — a trace rounding a bevel is REFUSED by the planar extraction, naming the clause", () => {
  const atlas = bevelAtlas();
  const facts: PreconditionFacts = {
    ...STACK_FACTS,
    ...planarRunFacts(atlas, [[[-6, Y], [-3, Y], [1, Y]]]),
  };
  assert.equal(facts.coplanar, false, "the run leaves the plane at the fillet");

  const verdict = checkPrecondition(MICROSTRIP_EXTRACTION, facts);
  assert.equal(verdict.admissible, false);
  assert.ok(!verdict.admissible && verdict.clause === "coplanar", "the refusal names the clause");
  assert.ok(!verdict.admissible && verdict.failed.length === 1, "and ONLY that clause");
  assert.throws(
    () => refusePrecondition("Hammerstad–Jensen microstrip", verdict),
    (e: Error) => {
      assert.match(e.message, /Hammerstad–Jensen microstrip/);
      assert.match(e.message, /"coplanar"/);
      assert.match(e.message, /a confident answer to a different problem/);
      return true;
    },
  );
});

test("the same run on the SAME clause list is the only thing that changed — no second mechanism", () => {
  // `coplanar` is one fact in a list W2 already shipped and already enforces. If W16 had introduced a
  // clause of its own, this list would have grown; it has not, and the clause that refuses a bevel is
  // the same one that refuses any non-planar conductor.
  const ids = PLANAR_CROSS_SECTION.map((c) => c.id);
  assert.deepEqual(ids, ["reference-plane", "coplanar", "electrically-short"]);
  assert.deepEqual(
    PLANAR_CROSS_SECTION.find((c) => c.id === "coplanar")!.reads,
    ["coplanar"],
    "the unwrap supplies exactly the fact the clause declares it reads",
  );
});

test("a run spanning two faces that are NOT the same plane is refused too", () => {
  // Top face to foot face: both are flat, and the run is still not coplanar because they are
  // different planes. What matters is the geometry, not how many faces the b-rep split it into.
  const atlas = bevelAtlas();
  const facts: PreconditionFacts = {
    ...STACK_FACTS,
    ...planarRunFacts(atlas, [[[-15, Y], [-6, Y], [1, Y], [20, Y]]]),
  };
  assert.equal(facts.coplanar, false);
  const verdict = checkPrecondition(MICROSTRIP_EXTRACTION, facts);
  assert.ok(!verdict.admissible && verdict.clause === "coplanar");
});

test("CLAUSE 6 — a run across a MILLED CHANNEL is refused, and a two-point sketch cannot hide it", () => {
  // The sharpest version of the same refusal, and the one that was getting through: a channel milled
  // across a face. Both ENDS of the run are on the same plane with the same normal, so a precondition
  // derived from the run's VERTICES admitted it — and the trace it describes dives 3 mm into the
  // groove and back out, which is exactly the varying `h` Hammerstad–Jensen assumes away.
  const atlas = channelAtlas();
  const y = CHANNEL_LENGTH / 2;
  const bottom = -(Math.PI * CHANNEL_RADIUS) / 2;
  const ends: [number, number][] = [
    [4, y],
    [2 * bottom - 4, y],
  ];
  const facts: PreconditionFacts = { ...STACK_FACTS, ...planarRunFacts(atlas, [ends]) };
  assert.equal(facts.coplanar, false, "the run crosses the groove between its two vertices");
  const verdict = checkPrecondition(MICROSTRIP_EXTRACTION, facts);
  assert.ok(!verdict.admissible && verdict.clause === "coplanar");
  assert.throws(
    () => refusePrecondition("Hammerstad–Jensen microstrip", verdict),
    /a confident answer to a different problem/,
  );
  // The same run SUBDIVIDED gives the same verdict — the number of points the author clicked is not
  // allowed to decide whether a manufacturing closed form applies.
  const subdivided: [number, number][] = [];
  for (let i = 0; i <= 8; i++)
    subdivided.push([ends[0]![0] + ((ends[1]![0] - ends[0]![0]) * i) / 8, y]);
  assert.equal(planarRunFacts(atlas, [subdivided]).coplanar, false);
  // ...and a run confined to ONE of the channel's two flat faces is still ADMITTED, so the refusal is
  // about the groove and not about the fixture.
  assert.deepEqual(
    checkPrecondition(MICROSTRIP_EXTRACTION, {
      ...STACK_FACTS,
      ...planarRunFacts(atlas, [[[1, y], [7, y]]]),
    }),
    { admissible: true },
  );
});

test("CLAUSE 6 — a FLAT face whose flattening STRETCHES is refused too: the width comes off the domain", () => {
  // The other road to "a confident answer to a different problem", and the one the bevel does not
  // cover. Hammerstad–Jensen's inputs are the conductor's WIDTH and its LENGTH, and both are read off
  // the flat domain the designer drew in. A planar patch (K = 0, one constant normal) carrying a
  // FITTED map that scales by 1.3 is geometrically coplanar and still hands the closed form a width
  // that is not the width of the copper — so `coplanar` requires the map to measure, not just the
  // surface to be flat.
  const atlas = buildUnwrapDomain(stretchedPlaneSpec());
  const chart = atlas.charts[0]!;
  const run = [chartLocal(chart, 2, 2), chartLocal(chart, 8, 4)];
  const facts: PreconditionFacts = { ...STACK_FACTS, ...planarRunFacts(atlas, [run]) };
  assert.equal(facts.coplanar, false);
  const verdict = checkPrecondition(MICROSTRIP_EXTRACTION, facts);
  assert.ok(!verdict.admissible && verdict.clause === "coplanar");
});

test("L1 — the same run gets the same VERDICT whichever order the atlas's charts were declared in", () => {
  // The verdict a fab decision rests on may not depend on an array index. It did: the layout rooted
  // at `spec.charts[0]`, so a permutation moved every domain coordinate, and the point→chart resolver
  // broke a shared-edge tie by declaration order, so the top face's own edge was coplanar under one
  // order and not under the other. Both are now facts about the charts.
  const spec = bevelSpec();
  const order = (ids: string[]) =>
    buildUnwrapDomain({ ...spec, charts: ids.map((id) => spec.charts.find((c) => c.id === id)!) });
  const runs: [number, number][][] = [
    [[-15, Y], [-10, Y], [-6, Y]],
    [[-6, Y], [-3, Y], [1, Y]],
    [[-15, Y], [-6, Y], [1, Y], [20, Y]],
  ];
  const canonical = order(["fillet1", "top", "web", "fillet2", "foot"]);
  for (const ids of [
    ["top", "fillet1", "web", "fillet2", "foot"],
    ["foot", "fillet2", "web", "fillet1", "top"],
  ]) {
    const other = order(ids);
    for (const run of runs)
      assert.deepEqual(
        checkPrecondition(MICROSTRIP_EXTRACTION, { ...STACK_FACTS, ...planarRunFacts(other, [run]) }),
        checkPrecondition(MICROSTRIP_EXTRACTION, {
          ...STACK_FACTS,
          ...planarRunFacts(canonical, [run]),
        }),
        `${ids.join(",")}: ${JSON.stringify(run)}`,
      );
  }
});
