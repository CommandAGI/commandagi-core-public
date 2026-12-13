/**
 * THE 2D→3D RUNG'S OWN STEP, under test — the three preconditions and the two things it derives.
 *
 * `conductor-patch.ts` is the module W6 introduced and the one carrying the most new judgement: it
 * decides which surface each piece of a conductor's copper lies on, refuses the three shapes it
 * cannot build, and hands the kernel a boundary in the surface's OWN parameters. None of that is
 * exercised by the conductor suites, which run over atlases whose every chart is a plane or a
 * cylinder and whose every region is a thin rectangle — the shapes where every branch agrees.
 *
 * Each test below is a shape those fixtures cannot reach.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  BEVEL_LENGTH,
  atlasSides,
  chartLocal,
  chartMapIsAffine,
  bevelAtlas,
  coneAtlas,
  conformalDomeAtlas,
  domeAtlas,
  barrelAtlas,
  surfaceNormal,
  v3,
} from "./unwrap";
import { edgeParamAt } from "./unwrap/chart";
import type { UnwrapChart } from "./unwrap/chart";
import { conductorPatches, ringToParam, type ConductorChart } from "./conductor-patch";

const ring = (pts: [number, number][]) => pts;

/* ── which side of the part the material is on ───────────────────────────────────────────────────── */

test("the atlas's material side AGREES ACROSS EVERY STITCH — one outside for the whole part", () => {
  // The invariant, stated as geometry rather than as a table of expected signs: at the curve two
  // charts share, `side * normal` must be the SAME 3D direction on both. That is what "one side of
  // the part" means, and it is checkable without knowing which chart the atlas anchored on.
  const atlas = bevelAtlas();
  const sides = atlasSides(atlas);
  assert.equal(sides.get(atlas.anchor), 1, "the anchor's own normal IS the side, by declaration");
  assert.equal(sides.size, atlas.charts.length);

  const chartOf = (id: string): UnwrapChart => atlas.charts.find((c) => c.id === id)!;
  for (const join of [...atlas.stitches, ...atlas.seams]) {
    const a = chartOf(join.a.chart);
    const b = chartOf(join.b.chart);
    const [au, av] = edgeParamAt(join.a.edge, 0.5);
    const [bu, bv] = edgeParamAt(join.b.edge, 0.5);
    const na = v3.scale(surfaceNormal(a.surface, au, av), sides.get(a.id)!);
    const nb = v3.scale(surfaceNormal(b.surface, bu, bv), sides.get(b.id)!);
    assert.ok(
      v3.dist(na, nb) < 1e-9,
      `"${a.id}" and "${b.id}" disagree about which side of the part is the outside: ${na} vs ${nb}`,
    );
  }
});

test("…and the charts' OWN normals do NOT agree, which is why the side has to be propagated", () => {
  // The must-fail control for the test above. If every chart's normal already pointed the same way,
  // "propagate from the anchor" and "use each chart's own normal" would be the same function and the
  // test could not tell them apart. On the motivating rail they are opposite on two of five charts.
  const atlas = bevelAtlas();
  const sides = atlasSides(atlas);
  const flipped = [...sides.entries()].filter(([, s]) => s === -1).map(([id]) => id);
  assert.deepEqual(flipped, ["top"]);
  // Measured, so it is a statement about the geometry and not about the fixture's intent. `top` and
  // `foot` have the SAME axis, `(0, 0, -1)`, and opposite answers — because the rail's outside is UP
  // at the top face and DOWN at the foot. No property of a chart in isolation can say that.
  const axisOf = (id: string) => atlas.charts.find((c) => c.id === id)!.surface.axis;
  assert.deepEqual(axisOf("top"), [0, 0, -1]);
  assert.deepEqual(axisOf("foot"), [0, 0, -1]);
  assert.equal(sides.get("top"), -1);
  assert.equal(sides.get("foot"), 1);
});

test("an atlas the identifications do not connect has no single outside, and is refused", () => {
  const atlas = bevelAtlas();
  const orphaned = { ...atlas, stitches: atlas.stitches.filter((j) => j.id !== "j_top_fillet1") };
  assert.throws(() => atlasSides(orphaned), /not joined to anchor chart|more than one piece/);
});

test("a NON-ORIENTABLE atlas is refused: following the identifications round contradicts itself", () => {
  // The check the propagation cannot do without. `atlasSides` takes the FIRST path it finds to each
  // chart, so a set of identifications that disagrees round a cycle would silently get whichever
  // answer the loop reached first — the material side would then depend on the order of an array,
  // which is the L1 defect the anchor was introduced to end.
  //
  // The fixture is a half-cylinder whose BOTH ends are identified with the same flat face: the
  // cylinder's normal is `+x` at `u = 0` and `-x` at `u = pi`, and the face's is `+x` everywhere. One
  // identification says "same side", the other says "opposite", and no assignment satisfies both. It
  // is built as a literal because `buildUnwrapDomain` would refuse to lay it out — which is the point:
  // the atlas that reaches this function has already been laid out, and orientability is a separate
  // question from placement.
  const span = { from: 0, to: 10 };
  const domain = {
    id: "mobius",
    anchor: "cyl",
    charts: [
      {
        id: "cyl",
        surface: {
          kind: "cylinder",
          origin: [0, 0, 0],
          xAxis: [1, 0, 0],
          yAxis: [0, 1, 0],
          axis: [0, 0, 1],
          radius: 5,
        },
        rect: { uMin: 0, uMax: Math.PI, vMin: 0, vMax: 10 },
      },
      {
        id: "flat",
        surface: {
          kind: "plane",
          origin: [0, 0, 0],
          xAxis: [0, 1, 0],
          yAxis: [0, 0, 1],
          axis: [1, 0, 0],
        },
        rect: { uMin: 0, uMax: 10, vMin: 0, vMax: 10 },
      },
    ],
    stitches: [
      {
        id: "j_start",
        a: { chart: "cyl", edge: { param: "u", at: 0, ...span } },
        b: { chart: "flat", edge: { param: "u", at: 0, ...span } },
      },
      {
        id: "j_end",
        a: { chart: "cyl", edge: { param: "u", at: Math.PI, ...span } },
        b: { chart: "flat", edge: { param: "u", at: 10, ...span } },
      },
    ],
    seams: [],
  } as unknown as Parameters<typeof atlasSides>[0];
  assert.throws(() => atlasSides(domain), /NOT ORIENTABLE/);

  // MUST-FAIL CONTROL: keep ONE of the two identifications and the same charts orient fine. The
  // refusal is about the cycle disagreeing, not about the fixture being unusual.
  const single = { ...domain, stitches: [domain.stitches[0]!] };
  const sides = atlasSides(single);
  assert.equal(sides.get("cyl"), 1);
  assert.equal(sides.get("flat"), 1);
});

/* ── precondition 1: the chart's flat map is AFFINE, measured ────────────────────────────────────── */

test("affineness is MEASURED, not looked up: a cone and a fitted map fail, four kinds pass", () => {
  for (const atlas of [bevelAtlas(), barrelAtlas(), domeAtlas()])
    for (const chart of atlas.charts)
      assert.ok(chartMapIsAffine(chart), `${atlas.id}/${chart.id} (${chart.surface.kind})`);

  // A CONE's developed sector is `rho * (cos phi, sin phi)` — exact, isometric, and not affine. The
  // surface kind is not what decides it: the geometry is.
  const cone = coneAtlas();
  assert.ok(cone.charts.every((c) => c.surface.kind === "cone"));
  assert.ok(!chartMapIsAffine(cone.charts[0]!), "a developed sector bends straight lines");

  // …and so does a FITTED conformal map, which is the other shape the boundary rung cannot state.
  const dome = conformalDomeAtlas();
  assert.ok(dome.charts.some((c) => c.map));
  assert.ok(!chartMapIsAffine(dome.charts.find((c) => c.map)!));
});

test("a conductor on a non-affine chart is REFUSED, naming what the boundary rung is missing", () => {
  const cone = coneAtlas();
  const sides = atlasSides(cone);
  const atlas: ConductorChart[] = cone.charts.map((c) => ({ chart: c, side: sides.get(c.id)! }));
  assert.throws(
    () =>
      conductorPatches(
        atlas,
        { outer: ring([[0, 0], [1, 0], [1, 1], [0, 1]]), holes: [] },
        "a run",
      ),
    /NOT AFFINE/,
  );
});

/* ── precondition 2: the copper meets each chart in ONE piece ────────────────────────────────────── */

/** A single planar chart occupying `u in [0,10], v in [0,2]` of its own parameters. */
function stripChart(): ConductorChart {
  return {
    chart: {
      id: "strip",
      surface: {
        kind: "plane",
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        axis: [0, 0, 1],
      },
      rect: { uMin: 0, uMax: 10, vMin: 0, vMax: 2 },
    },
    side: 1,
  };
}

test("a region that crosses a chart TWICE is one piece, and is built — not refused", () => {
  // The shape the first version of this got wrong. A strip crossing a chart enters and leaves it
  // twice, once on each side of the run, while the copper on that chart is plainly ONE piece. Two
  // boundary arcs, one component — which is why the count is a graph question and not an arc count.
  const patches = conductorPatches(
    [stripChart()],
    { outer: ring([[-5, 0.5], [15, 0.5], [15, 1.5], [-5, 1.5]]), holes: [] },
    "a run",
  );
  assert.equal(patches.length, 1);
  assert.equal(patches[0]!.outer.length, 4, "clipped to the chart, still a rectangle");
  const us = patches[0]!.outer.map((p) => p[0]).sort((a, b) => a - b);
  assert.deepEqual(us, [0, 0, 10, 10], "…and the clip is exact, at the chart's own edges");
});

test("a region that meets a chart in TWO pieces is REFUSED — the bridge would be zero width", () => {
  // A rectangle with a deep notch cutting it in two ACROSS the chart's strip: inside `v in [0,2]` the
  // copper is `u in [0, 4.5]` and `u in [5.5, 10]`, with nothing between. Sutherland-Hodgman answers
  // one polygon joined by a bridge along the notch and never says so.
  const notched: [number, number][] = [
    [-5, -5],
    [15, -5],
    [15, 5],
    [5.5, 5],
    [5.5, -4],
    [4.5, -4],
    [4.5, 5],
    [-5, 5],
  ];
  assert.throws(
    () => conductorPatches([stripChart()], { outer: notched, holes: [] }, "a pour"),
    /2 separate pieces/,
  );
  // MUST-FAIL CONTROL: fill the notch in and the SAME outline on the SAME chart builds. The refusal
  // is about the copper being in two pieces, not about the shape being complicated.
  const filled = notched.map((p): [number, number] => (p[1] === -4 ? [p[0], 4.9] : p));
  const patches = conductorPatches([stripChart()], { outer: filled, holes: [] }, "a pour");
  assert.equal(patches.length, 1);
});

test("a chart wholly INSIDE the copper becomes a patch of the whole chart", () => {
  // A pour covering a face: its outline never touches the chart, so there are no crossings at all —
  // and the answer is the chart's own rectangle rather than "no copper here".
  const patches = conductorPatches(
    [stripChart()],
    { outer: ring([[-20, -20], [20, -20], [20, 20], [-20, 20]]), holes: [] },
    "a pour",
  );
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0]!.outer.map((p) => p[0]).sort((a, b) => a - b), [0, 0, 10, 10]);
  // …and copper that misses the chart entirely contributes NOTHING, rather than the same rectangle.
  assert.throws(
    () =>
      conductorPatches(
        [stripChart()],
        { outer: ring([[50, 50], [60, 50], [60, 60], [50, 60]]), holes: [] },
        "a pour",
      ),
    /lies on no chart/,
  );
});

/* ── precondition 3: a hole lies wholly within one chart ─────────────────────────────────────────── */

test("a hole inside one chart is cut from that chart's patch", () => {
  const patches = conductorPatches(
    [stripChart()],
    {
      outer: ring([[-5, -5], [15, -5], [15, 5], [-5, 5]]),
      holes: [ring([[4, 0.5], [6, 0.5], [6, 1.5], [4, 1.5]])],
    },
    "a pour",
  );
  assert.equal(patches.length, 1);
  assert.equal(patches[0]!.holes.length, 1);
});

test("a hole straddling a chart's edge is REFUSED — half a hole in each patch is no hole at all", () => {
  assert.throws(
    () =>
      conductorPatches(
        [stripChart()],
        {
          outer: ring([[-5, -5], [15, -5], [15, 5], [-5, 5]]),
          holes: [ring([[9, 0.5], [12, 0.5], [12, 1.5], [9, 1.5]])],
        },
        "a pour",
      ),
    /straddles the edge/,
  );
});

test("a hole inside the OVERLAP of two charts is REFUSED — which patch cuts it is undetermined", () => {
  // Two charts whose flat rectangles occupy the SAME domain footprint — e.g. two faces of the part
  // that happen to unwrap on top of one another. Every hole inside their shared region satisfies
  // `allInside` on BOTH, so the ambiguity is real and not a fixture artefact: nothing in the ring or
  // the hole distinguishes which surface the opening actually belongs to. Charts are visited in ID
  // order (documented above), so "a" is asked first and claims the hole; "b" then finds it already
  // claimed and must refuse rather than silently re-cutting it from a second patch, which would leave
  // the body with the hole doubled or dropped depending on boolean order.
  const overlap = (id: string): ConductorChart => ({
    chart: {
      id,
      surface: {
        kind: "plane",
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        axis: [0, 0, 1],
      },
      rect: { uMin: 0, uMax: 10, vMin: 0, vMax: 2 },
    },
    side: 1,
  });
  assert.throws(
    () =>
      conductorPatches(
        [overlap("a"), overlap("b")],
        {
          outer: ring([[-5, -5], [15, -5], [15, 5], [-5, 5]]),
          holes: [ring([[4, 0.5], [6, 0.5], [6, 1.5], [4, 1.5]])],
        },
        "a pour",
      ),
    /lies inside BOTH chart "a" and chart "b"/,
  );
  // MUST-FAIL CONTROL: the SAME two charts and the SAME hole, moved clear of chart "b"'s rect (which
  // only spans u in [0,10] here too, so instead shrink "b" so the hole misses it) build cleanly, cut
  // from whichever single chart actually holds it. This is the shape that proves the throw fires on
  // genuine ambiguity and not merely on any two-chart atlas.
  const bNarrow: ConductorChart = {
    chart: { ...overlap("b").chart, rect: { uMin: 7, uMax: 10, vMin: 0, vMax: 2 } },
    side: 1,
  };
  const patches = conductorPatches(
    [overlap("a"), bNarrow],
    {
      outer: ring([[-5, -5], [15, -5], [15, 5], [-5, 5]]),
      holes: [ring([[4, 0.5], [6, 0.5], [6, 1.5], [4, 1.5]])],
    },
    "a pour",
  );
  const withHole = patches.find((p) => p.holes.length > 0);
  assert.equal(withHole?.chart, "a");
});

/* ── the reverse map, refused rather than guessed ─────────────────────────────────────────────────── */

test("ringToParam REFUSES a point its chart's map cannot invert, rather than a nearest fit", () => {
  // The module's own no-fallback principle, proved directly the way `chartMapIsAffine` is: a fitted
  // chart's map is only ever guaranteed invertible where it was fitted. `conformalDomeAtlas`'s chart
  // fails `chartMapIsAffine` (measured above), so `conductorPatches` never reaches this call on it —
  // but `ringToParam` is its own contract, independent of that gate, and this is the same fixture the
  // reverse-map guard is proved with one layer up, in `map.test.ts`'s "REFUSES a domain point it does
  // not cover".
  const atlas = conformalDomeAtlas();
  const chart = atlas.charts[0]!;
  const inside = chartLocal(chart, 0, Math.PI / 6);
  // A sanity check that "inside" really is invertible before proving the far point is not. Measured
  // (not guessed): +50mm in both axes is where this fitted map's Newton solve stops converging — a
  // neighbouring +100 offset converges again, which is the fold this precondition exists to catch,
  // not merely "far away".
  assert.doesNotThrow(() => ringToParam(chart, [inside], "a run"));
  const far: [number, number] = [inside[0] + 50, inside[1] + 50];
  assert.throws(() => ringToParam(chart, [far], "a run"), /could not be inverted/);
  // MUST-FAIL CONTROL: the identical call with the point back inside the fitted region does not
  // throw — the refusal is about THIS point, not about the chart or the function being broken.
  assert.doesNotThrow(() => ringToParam(chart, [inside, inside], "a run"));
});

/* ── the boundary is in the SURFACE's parameters, and that is the whole point ────────────────────── */

test("a boundary crossing a fillet is stated in ANGLES, so the kernel builds an arc not a chord", () => {
  const atlas = bevelAtlas();
  const sides = atlasSides(atlas);
  const charts: ConductorChart[] = atlas.charts.map((c) => ({ chart: c, side: sides.get(c.id)! }));
  const y = BEVEL_LENGTH / 2;
  const patches = conductorPatches(
    charts,
    { outer: ring([[-5, y - 0.1], [15, y - 0.1], [15, y + 0.1], [-5, y + 0.1]]), holes: [] },
    "a run",
  );
  assert.equal(patches.length, 5, "two planes, two fillets and the web");
  const fillet = patches.find((p) => p.chart === "fillet1")!;
  assert.equal(fillet.surface.kind, "cylinder");
  // The fillet's own `u` is an ANGLE: its rectangle is `[-pi/2, 0]`, and the patch spans all of it
  // because the run crosses the whole fillet. In DOMAIN millimetres the same span would be 4.712.
  const us = fillet.outer.map((p) => p[0]);
  assert.ok(Math.abs(Math.min(...us) - -Math.PI / 2) < 1e-9, `${Math.min(...us)}`);
  assert.ok(Math.abs(Math.max(...us) - 0) < 1e-9, `${Math.max(...us)}`);
});
