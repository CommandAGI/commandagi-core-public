// PROJECT IN, LIFT BACK OUT — and the two failures that would make the feature worse than useless:
// a length that is wrong with no error, and a conductor that gains a break nobody drew.
//
// Anchors that are not this code: arc length `s = R·Δθ`, the Pythagorean length of a helix in an
// isometric development, `sec v` for the equirectangular sphere, and `R/(R + r cos v)` for the torus.

import { strict as assert } from "node:assert";
import test from "node:test";
import { sampleChart } from "./chart";
import { distortionAt, distortionField } from "./distortion";
import { buildUnwrapDomain } from "./domain";
import {
  BARREL_HEIGHT,
  BARREL_RADIUS,
  BEVEL_LENGTH,
  CHANNEL_LENGTH,
  CHANNEL_RADIUS,
  DOME_RADIUS,
  STRETCH_FACTOR,
  barrelAtlas,
  bevelAtlas,
  bevelSpec,
  channelAtlas,
  conformalDomeAtlas,
  domeAtlas,
  stretchedPlaneSpec,
  tubeAtlas,
} from "./fixtures";
import { planarRunFacts } from "./facts";
import { IDENTITY_PLACEMENT, chartLocal, paramToDomain } from "./chart";
import { liftPath, liftPoint, liftedNet, measurePath, projectPoint } from "./map";
import { v3 } from "./surface";

const TAU_R = 2 * Math.PI * BARREL_RADIUS;

test("CLAUSE 1 — a cylinder unwraps ISOMETRICALLY: 10 mm in the domain is 10 mm on the part", () => {
  const atlas = barrelAtlas();

  // Straight across the barrel. THE ANCHOR is the arc length of a circle, s = R·Δθ: the two lifted
  // endpoints subtend 10/R radians, so the arc between them is exactly 10 mm.
  const a: [number, number] = [30, 10];
  const b: [number, number] = [40, 10];
  const ua = liftPoint(atlas, a).uv[0];
  const ub = liftPoint(atlas, b).uv[0];
  assert.ok(Math.abs((ub - ua) * BARREL_RADIUS - 10) < 1e-12, "Δθ·R must be the domain distance");
  const across = measurePath(atlas, [[a, b]], 20000);
  assert.ok(Math.abs(across.domainLength - 10) < 1e-12);
  assert.ok(Math.abs(across.surfaceLength - 10) < 1e-8, `${across.surfaceLength}`);
  assert.deepEqual(across.scaleRange.map((s) => Math.round(s * 1e12) / 1e12), [1, 1]);

  // A DIAGONAL, which is the case a "scale u by R" shortcut gets wrong. The lifted curve is a helix,
  // and an isometry preserves the length of EVERY curve, not only the axis-aligned ones: with
  // Δx = 6 and Δy = 8 the part length is the Pythagorean 10 mm.
  const diagonal = measurePath(
    atlas,
    [[[0, 5] as [number, number], [6, 13] as [number, number]]],
    20000,
  );
  assert.ok(Math.abs(diagonal.domainLength - 10) < 1e-12);
  assert.ok(Math.abs(diagonal.surfaceLength - 10) < 1e-8, `${diagonal.surfaceLength}`);

  const field = distortionField(atlas.charts[0]!, 12);
  assert.equal(field.isometric, true);
  assert.ok(Math.abs(field.scaleMin - 1) < 1e-12 && Math.abs(field.scaleMax - 1) < 1e-12);
});

test("CLAUSE 3 — a trace crossing a SEAM lifts back as ONE conductor, and the net gains no open", () => {
  const atlas = barrelAtlas();
  const y = 15;
  // A run drawn in the flat view as TWO curves: it reaches the cut at x = 2πR and resumes at x = 0.
  // That is what a seam crossing looks like in a flattened domain, and it is why a run is a list of
  // curves — see map.ts's header for the ambiguity the one-polyline form could not resolve.
  const before: [number, number][] = [];
  for (let i = 0; i <= 20; i++) before.push([70 + ((TAU_R - 70) * i) / 20, y]);
  const after: [number, number][] = [];
  for (let i = 0; i <= 20; i++) after.push([(5 * i) / 20, y]);

  const lifted = liftPath(atlas, [before, after]);

  // THE NET FIRST, because it is the acceptance criterion and the body count is not: the brief says
  // in as many words that "if the test only counts bodies and does not check the NET, it is not
  // testing the thing that matters". A lift that split at the seam puts two terminals of two
  // DIFFERENT conductors at the SAME point of the part — an open between two coincident points,
  // which is a break nobody drew — and this assertion is the one that sees it. Asserting the body
  // count first would throw before ever reaching here, which is exactly how the net check came to be
  // unexercised in the first place.
  const net = liftedNet(lifted);
  assert.deepEqual(net.phantomOpens, [], "the lift must not open the net at the cut");
  assert.equal(net.conductors, 1);
  assert.equal(net.terminals.length, 2);

  assert.equal(lifted.conductors.length, 1, "a seam is a cut in 2D that is NOT a cut in 3D");
  assert.equal(lifted.crossings.length, 1);
  assert.equal(lifted.crossings[0]!.kind, "seam");
  assert.equal(lifted.openEnds.length, 2);

  // One record per authored vertex, and the three things a consumer needs about each in ONE object.
  // They were three parallel arrays and they went RAGGED here — 41 positions against 42 charts —
  // so a conductor sweep zipping them laid copper on the wrong face from the seam onward.
  const vertices = lifted.conductors[0]!.vertices;
  assert.equal(vertices.length, before.length + after.length);
  for (const v of vertices)
    assert.ok(v3.dist(v.position, liftPoint(atlas, v.domainPoint).position) < 1e-12);

  // And it really is continuous on the part: no consecutive pair jumps further than a drawn step.
  let worst = 0;
  for (let i = 1; i < vertices.length; i++)
    worst = Math.max(worst, v3.dist(vertices[i - 1]!.position, vertices[i]!.position));
  assert.ok(worst < 0.6, `largest step on the part ${worst} mm`);

  // The two authored ends are on opposite sides of the seam and the run between them is the short way
  // round: 5.398 mm up to the cut plus 5 mm after it. The cut itself is BETWEEN the curves, so
  // nothing was drawn there and nothing is measured there.
  const measured = measurePath(atlas, [before, after], 20000);
  assert.ok(Math.abs(measured.domainLength - (TAU_R - 70 + 5)) < 1e-9);
  assert.ok(Math.abs(measured.surfaceLength - measured.domainLength) < 1e-6);
});

test("CLAUSE 3 — a lift that FAILED to join at the seam is caught BY THE NET, not by the body count", () => {
  // The positive half of the same mechanism, and the half nothing had ever exercised: every
  // `phantomOpens` assertion in this package expected the EMPTY array, so hardcoding the detector to
  // `[]` left the whole suite green. Here is a lift that really did split at the cut — the two curves
  // handed over separately, which is what a lift that stopped joining produces — and the net says so.
  const atlas = barrelAtlas();
  const y = 15;
  const split = liftPath(atlas, [
    [
      [70, y],
      [TAU_R, y],
    ],
  ]);
  const rest = liftPath(atlas, [
    [
      [0, y],
      [5, y],
    ],
  ]);
  const asTwo = {
    conductors: [...split.conductors, ...rest.conductors],
    crossings: [],
    openEnds: [...split.openEnds, ...rest.openEnds],
  };
  const net = liftedNet(asTwo);
  assert.equal(net.conductors, 2, "the body count says two, and two traces would also say two");
  assert.equal(net.phantomOpens.length, 1, "the NET says the two are the same point of the part");
  assert.deepEqual(net.phantomOpens[0]!.conductors, [0, 1]);
  // The open is AT the cut: 12 mm out along +x, 15 mm up the barrel.
  assert.ok(v3.dist(net.phantomOpens[0]!.position, [BARREL_RADIUS, 0, y]) < 1e-9);
});

test("a trace that wraps the barrel ONCE keeps its length and its body — the FFC case", () => {
  // THE ANCHOR is the circumference, 2πR = 75.398 mm. This returned 0 mm, one point and
  // `isometric: true` for as long as a step whose two ends coincide on the part was treated as a
  // seam jump: a flat flex circuit wrapped exactly once round its barrel — the case `fixtures.ts`
  // names the barrel FOR — vanished with no refusal and no report.
  const atlas = barrelAtlas();
  const wrap: [number, number][] = [
    [0, 15],
    [TAU_R, 15],
  ];
  const measured = measurePath(atlas, [wrap], 20000);
  assert.ok(Math.abs(measured.domainLength - TAU_R) < 1e-9, `${measured.domainLength}`);
  assert.ok(Math.abs(measured.surfaceLength - TAU_R) < 1e-6, `${measured.surfaceLength}`);
  const lifted = liftPath(atlas, [wrap]);
  assert.equal(lifted.conductors.length, 1);
  assert.equal(lifted.conductors[0]!.vertices.length, 2);
  assert.equal(lifted.openEnds.length, 2);
});

test("a seam crossing authored OFF the seam is REPORTED as a break, never bridged to the nearest fit", () => {
  // 0.4 mm short of the cut on a 75.4 mm domain. The two curve ends are 0.4 mm apart ON THE PART, so
  // they are not the same point of the conductor and the lift refuses to pretend they are: two
  // conductors, four open ends, and a phantom open is NOT reported because the ends genuinely differ.
  // A nearest-fit bridge here is the "fallback" this repo forbids; the loud version is the report.
  const atlas = barrelAtlas();
  const lifted = liftPath(atlas, [
    [
      [70, 15],
      [75.0, 15],
    ],
    [
      [0.4, 15],
      [5, 15],
    ],
  ]);
  assert.equal(lifted.conductors.length, 2, "a miss is two runs, not one long one");
  assert.equal(lifted.openEnds.length, 4);
  assert.equal(lifted.crossings.length, 0);
  assert.deepEqual(liftedNet(lifted).phantomOpens, []);
  // And the same points as ONE curve are exactly what they say: a run the long way round the barrel.
  const long = measurePath(
    atlas,
    [
      [
        [70, 15],
        [75.0, 15],
        [0.4, 15],
        [5, 15],
      ],
    ],
    20000,
  );
  assert.ok(Math.abs(long.domainLength - (5 + 74.6 + 4.6)) < 1e-9, `${long.domainLength}`);
});

test("CLAUSE 4 — a distortion query on a non-isometric unwrap returns a FIELD, and one number is a lie", () => {
  const dome = domeAtlas();
  const chart = dome.charts[0]!;
  const field = distortionField(chart, 16);
  assert.ok(field.samples.length > 1, "a field, not a summary");
  assert.equal(field.isometric, false);

  // THE ANCHOR: the equirectangular map of a sphere scales lengths along u by sec(latitude). It is 1
  // at the equator and exactly 2 at 60°, whatever the radius is.
  assert.ok(Math.abs(distortionAt(chart, 0.2, 0).scaleMax - 1) < 1e-12);
  assert.ok(Math.abs(distortionAt(chart, 0.2, Math.PI / 3).scaleMax - 2) < 1e-12);
  assert.ok(Math.abs(distortionAt(chart, 0.2, Math.PI / 4).scaleMax - Math.SQRT2) < 1e-12);
  assert.equal(chart.surface.kind === "sphere" && chart.surface.radius, DOME_RADIUS);

  // A MEAN would be 1.257 (the average of sec over 0..π/3), which understates the worst case by 37%.
  const mean = field.samples.reduce((s, x) => s + x.scaleMax, 0) / field.samples.length;
  assert.ok(Math.abs(mean - 1.257) < 0.02, `mean ${mean}`);
  assert.ok(field.scaleMax / mean > 1.5, "the extreme is far outside the mean");

  // THE TORUS IS THE SHARPEST CASE: it stretches on one side and compresses on the other, so the mean
  // area scale is ~1 while NOTHING on the patch is 1. Reporting that mean would be a lie in both
  // directions at once.
  const tube = tubeAtlas();
  const tubeField = distortionField(tube.charts[0]!, 24);
  assert.ok(Math.abs(tubeField.scaleMin - 20 / 25) < 1e-9, `outside scale ${tubeField.scaleMin}`);
  const inner = 20 / (20 + 5 * Math.cos(Math.PI - 0.4));
  assert.ok(Math.abs(tubeField.scaleMax - inner) < 1e-9, `inside scale ${tubeField.scaleMax}`);
  const meanArea =
    tubeField.samples.reduce((s, x) => s + x.areaScale, 0) / tubeField.samples.length;
  assert.ok(Math.abs(meanArea - 1) < 0.05, `mean area scale ${meanArea}`);
  assert.ok(tubeField.scaleMax / tubeField.scaleMin > 1.6);
});

test("CLAUSE 5 — re-tessellating at a different density moves NOTHING: not the seam, not the trace", () => {
  const atlas = bevelAtlas();
  const before = JSON.stringify(atlas);
  const trace: [number, number][] = [
    [-14, 5],
    [-2, 9],
    [6, 12],
    [20, 16],
  ];
  const liftedBefore = liftPath(atlas, [trace]);

  // Two genuinely different tessellations of the same charts — the control is that they ARE different,
  // because "nothing moved" is worthless if nothing happened.
  const coarse = atlas.charts.map((c) => sampleChart(c, 2, 2));
  const fine = atlas.charts.map((c) => sampleChart(c, 40, 40));
  assert.equal(coarse[0]!.length, 9);
  assert.equal(fine[0]!.length, 41 * 41);
  assert.notEqual(coarse[0]!.length, fine[0]!.length);

  assert.equal(JSON.stringify(atlas), before, "tessellating must not write back into the domain");
  const liftedAfter = liftPath(atlas, [trace]);
  assert.deepEqual(liftedAfter, liftedBefore);
  // Every sample of every tessellation agrees with the analytic lift, so a consumer that draws the
  // mesh and a consumer that lifts the trace are looking at the same surface.
  for (const grid of [coarse, fine])
    for (const chartSamples of grid)
      for (const s of chartSamples)
        assert.ok(v3.dist(s.position, liftPoint(atlas, s.xy).position) < 1e-9);
});

test("CLAUSE 6 — a trace rounding a bevel is not coplanar, and one confined to a face is", () => {
  const atlas = bevelAtlas();
  const y = BEVEL_LENGTH / 2;
  // Entirely on the top face (its flat image runs x from -16.71 to -4.71).
  assert.deepEqual(planarRunFacts(atlas, [[[-15, y], [-10, y], [-6, y]]]), { coplanar: true });
  // Over the first fillet: the run leaves the plane, so `h` varies along it.
  assert.deepEqual(planarRunFacts(atlas, [[[-6, y], [-3, y], [1, y]]]), { coplanar: false });
  // Top face to foot face: two flat charts, but not the SAME plane.
  assert.deepEqual(planarRunFacts(atlas, [[[-15, y], [-6, y], [1, y], [20, y]]]), {
    coplanar: false,
  });
  // A cylinder is developable and unwraps isometrically and is STILL not flat — which is exactly the
  // distinction the microstrip precondition needs and "the unwrap is isometric" would have missed.
  assert.deepEqual(planarRunFacts(barrelAtlas(), [[[10, 10], [20, 10]]]), { coplanar: false });
});

test("CLAUSE 6 (L4) — the run is proved from the GEOMETRY, not from how finely it was subdivided", () => {
  // A milled channel: two flat faces IN THE SAME PLANE with a half-cylinder groove between them. A
  // two-vertex run from one face to the other has both ENDS on z = 0 and dives 3 mm into the groove
  // in between. Vertex-only, it came back coplanar and went straight into Hammerstad–Jensen.
  const atlas = channelAtlas();
  const y = CHANNEL_LENGTH / 2;
  // The flat domain: the left face occupies x = 0..8, the developed groove x = -3π..0, the right face
  // x = -8-3π..-3π. The run goes from one face to the other, symmetric about the bottom of the groove.
  const groove = Math.PI * CHANNEL_RADIUS; // the developed width of a half-cylinder, πr = 9.42 mm
  const bottom = -groove / 2;
  const left: [number, number] = [4, y];
  const right: [number, number] = [2 * bottom - 4, y];
  const mid: [number, number] = [(left[0] + right[0]) / 2, y];
  assert.ok(
    v3.dist(liftPoint(atlas, mid).position, [0, y, -CHANNEL_RADIUS]) < 1e-9,
    "the midpoint of the run is the BOTTOM of the channel, 3 mm below both faces",
  );
  // Both ENDS are on z = 0 with normal +z. Vertex-only, that was `coplanar: true`.
  assert.deepEqual(planarRunFacts(atlas, [[left, right]]), { coplanar: false });
  // The SAME run with a midpoint added must give the SAME answer — the point of the fix is that how
  // finely the author subdivided the sketch cannot change what the part is.
  assert.deepEqual(planarRunFacts(atlas, [[left, mid, right]]), { coplanar: false });
  // The control: a run confined to ONE of those faces really is coplanar, so this is not "always
  // refuse" — and a run confined to the OTHER one is too, which is what makes them the same plane.
  assert.deepEqual(planarRunFacts(atlas, [[[1, y], [7, y]]]), { coplanar: true });
  assert.deepEqual(planarRunFacts(atlas, [[[-11, y], [-16, y]]]), { coplanar: true });
});

test("CLAUSE 6 — a FLAT patch whose map STRETCHES is refused: the domain a width is read off must measure", () => {
  // The middle conjunct of "flat", and the only construction that can reach it: a planar patch (K ≡ 0,
  // one constant normal) carrying a FITTED map that scales x by 1.3. A closed form cannot be this —
  // a plane's is the identity — so without this fixture the unit-scale test is a guard nobody can
  // break. Admitting it would hand the microstrip closed form a width 30% off the real copper.
  const atlas = buildUnwrapDomain(stretchedPlaneSpec());
  const chart = atlas.charts[0]!;
  assert.ok(Math.abs(distortionAt(chart, 5, 3).scaleMax - STRETCH_FACTOR) < 1e-9);
  assert.ok(Math.abs(distortionAt(chart, 5, 3).scaleMin - 1) < 1e-9);
  assert.deepEqual(planarRunFacts(atlas, [[chartLocal(chart, 2, 2), chartLocal(chart, 8, 4)]]), {
    coplanar: false,
  });
  // The SAME patch with its closed form back IS coplanar, so the refusal is about the MAP.
  const exact = buildUnwrapDomain({
    id: "u",
    charts: [{ ...chart, map: undefined, placement: IDENTITY_PLACEMENT }],
    isometric: true,
  });
  assert.deepEqual(planarRunFacts(exact, [[[2, 2], [8, 4]]]), { coplanar: true });
});

test("L1 — a PERMUTATION of the chart array changes nothing: not a placement, not a fact", () => {
  // Two builds of the SAME atlas whose chart arrays are permutations of each other. Before the anchor
  // was declared, the second one placed the top face at x = 0 instead of x = -4.712 — every domain
  // coordinate a designer had drawn now named a different place on the part — and a point on the
  // top/fillet edge answered `coplanar: true` under one order and `false` under the other, because
  // the point→chart resolver returned whichever chart came first in the array.
  const spec = bevelSpec();
  const order = (ids: string[]) =>
    buildUnwrapDomain({ ...spec, charts: ids.map((id) => spec.charts.find((c) => c.id === id)!) });
  const a = order(["fillet1", "top", "web", "fillet2", "foot"]);
  const b = order(["top", "fillet1", "web", "fillet2", "foot"]);
  const c = order(["foot", "fillet2", "web", "fillet1", "top"]);
  for (const other of [b, c])
    for (const chart of a.charts) {
      const mate = other.charts.find((x) => x.id === chart.id)!;
      assert.deepEqual(mate.placement, chart.placement, `chart "${chart.id}" moved`);
    }
  for (const other of [b, c]) {
    assert.deepEqual(
      other.stitches.map((j) => j.id).sort(),
      a.stitches.map((j) => j.id).sort(),
    );
    assert.deepEqual(other.seams.length, a.seams.length);
  }
  // The shared top/fillet1 edge — the point that flipped. It lifts to the same place under every
  // order, and states the same fact: a run that merely GRAZES the fillet's edge is on the face.
  const edge = paramToDomain(a.charts.find((x) => x.id === "top")!, 0, 10);
  for (const atlas of [a, b, c]) {
    assert.ok(v3.dist(liftPoint(atlas, edge).position, liftPoint(a, edge).position) < 1e-12);
    assert.deepEqual(planarRunFacts(atlas, [[edge]]), { coplanar: true });
    // WHICH FACE the point is reported to be on is also a fact about the charts, not about the array.
    // Both charts contain it — that is what sharing a curve means — so the resolver has to break the
    // tie on something intrinsic, and `LiftedVertex.chart` is what W5/W6's conductor sweep reads to
    // decide which face it is laying copper on.
    assert.equal(liftPoint(atlas, edge).chart, liftPoint(a, edge).chart);
  }
  // ...and the same for a whole run, whose vertices deliberately INCLUDE the shared edge.
  const run: [number, number][] = [
    [-14, 10],
    [-8, 10],
    edge as [number, number],
    [-2, 10],
    [6, 10],
  ];
  const facesOf = (atlas: typeof a): string[] =>
    liftPath(atlas, [run]).conductors[0]!.vertices.map((v) => v.chart);
  for (const other of [b, c]) assert.deepEqual(facesOf(other), facesOf(a));
});

test("the reverse map: a point of the part lands back where it was drawn, and a point off it is refused", () => {
  const atlas = bevelAtlas();
  for (const xy of [
    [-15, 4],
    [-4, 11],
    [3, 17],
    [11, 2],
    [20, 9],
  ] as [number, number][]) {
    const lifted = liftPoint(atlas, xy);
    const back = projectPoint(atlas, lifted.position);
    assert.ok(Math.hypot(back.xy[0] - xy[0], back.xy[1] - xy[1]) < 1e-9, `${xy} -> ${back.xy}`);
    assert.ok(back.distance < 1e-9);
  }
  assert.throws(() => projectPoint(atlas, [0, 5, 40]), /does not lie on any chart/);
  assert.throws(() => liftPoint(atlas, [-100, 5]), /not covered by any chart/);
});

test("a run that leaves the atlas is TWO conductors, so a real break is still reported as one", () => {
  // Two islands: the barrel's charts placed apart by hand. A path from one to the other crosses
  // nothing, so treating it as continuous would invent a conductor where there is no metal.
  const spec = bevelSpec();
  const kept = spec.charts.filter((c) => c.id === "top" || c.id === "foot");
  kept[0]!.placement = { origin: [0, 0], angle: 0 };
  kept[1]!.placement = { origin: [100, 0], angle: 0 };
  const islands = buildUnwrapDomain({ ...spec, charts: kept, identifications: [], isometric: true });
  const lifted = liftPath(islands, [
    [
      [2, 5],
      [6, 5],
      [104, 5],
      [108, 5],
    ],
  ]);
  assert.equal(lifted.conductors.length, 2);
  assert.equal(liftedNet(lifted).phantomOpens.length, 0, "the two ends are genuinely far apart");
  assert.equal(lifted.openEnds.length, 4);
});

test("the barrel is the FFC case: its flat domain is the developed rectangle 2πR by the height", () => {
  const atlas = barrelAtlas();
  const chart = atlas.charts[0]!;
  const grid = sampleChart(chart, 8, 8);
  const xs = grid.map((g) => g.xy[0]);
  const ys = grid.map((g) => g.xy[1]);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - TAU_R) < 1e-9);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - BARREL_HEIGHT) < 1e-9);
});

test("the CROSSING RECORD names what the atlas says it is — a stitch is not reported as a seam", () => {
  // The bevel rail has FOUR stitches and ZERO seams: nothing on this part is cut. Every crossing of it
  // must therefore be a stitch, and the only assertion on `kind` in this package used to be `=== "seam"`
  // — so forcing every crossing to "seam" left the whole suite green while the report claimed a cut on
  // a part that has none.
  const atlas = bevelAtlas();
  assert.equal(atlas.seams.length, 0);
  assert.equal(atlas.stitches.length, 4);
  const y = BEVEL_LENGTH / 2;
  const run: [number, number][] = [];
  for (let i = 0; i <= 200; i++) run.push([-16 + (39 * i) / 200, y]);
  const lifted = liftPath(atlas, [run]);
  assert.equal(lifted.crossings.length, 4, "four faces changed, four crossings");
  for (const c of lifted.crossings) assert.equal(c.kind, "stitch", `${c.from} -> ${c.to}`);
  assert.deepEqual(
    lifted.crossings.map((c) => [c.from, c.to]),
    [
      ["top", "fillet1"],
      ["fillet1", "web"],
      ["web", "fillet2"],
      ["fillet2", "foot"],
    ],
  );
});

test("a straight run that SKIPS a chart reports the crossings it really makes, not a made-up one", () => {
  // Jacob's motivating trace, drawn as ONE segment from the top face to the web. It crosses the fillet
  // between them. Asking only about the two ENDS reported a single `top -> web` crossing of kind
  // "seam" — on an atlas with no seams, between two charts that do not touch. The segment is followed
  // instead, so the report is the two stitch crossings the copper actually makes.
  const atlas = bevelAtlas();
  const lifted = liftPath(atlas, [
    [
      [-8, 10],
      [4, 10],
    ],
  ]);
  assert.deepEqual(
    lifted.crossings.map((c) => ({ kind: c.kind, from: c.from, to: c.to })),
    [
      { kind: "stitch", from: "top", to: "fillet1" },
      { kind: "stitch", from: "fillet1", to: "web" },
    ],
  );
  assert.equal(lifted.conductors.length, 1);
});

test("a FITTED chart REFUSES a domain point it does not cover, rather than answering with a near miss", () => {
  // The one place the inversion of a fitted map is checked, and the guard that makes the reverse map
  // safe on a numerically flattened chart: `invertFitted` answers `null` unless its Newton iteration
  // actually landed on the point. Answering with the nearest seed instead would lift a trace to
  // somewhere nobody drew it — silently, because the answer is inside the parameter rectangle.
  const atlas = conformalDomeAtlas();
  const chart = atlas.charts[0]!;
  const inside = chartLocal(chart, 0, Math.PI / 6);
  assert.ok(v3.dist(liftPoint(atlas, inside).position, liftPoint(atlas, inside).position) < 1e-12);
  for (const far of [
    [inside[0] + 400, inside[1]],
    [inside[0], inside[1] + 400],
    [-500, -500],
  ] as [number, number][])
    assert.throws(() => liftPoint(atlas, far), /not covered by any chart/, `${far}`);
});
