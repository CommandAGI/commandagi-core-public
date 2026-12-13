// THE ATLAS: what it accepts, what it refuses, and why each refusal is a theorem reporting itself.
//
// Anchors that are not this code: the sheet-metal BEND ALLOWANCE (`flat width = flange + r·θ + …`,
// which is how a press brake is programmed), the developed radius of a cone (`r/sinα`), and the fact
// that a tube is not a disc.

import { strict as assert } from "node:assert";
import test from "node:test";
import { featureDependencies } from "../feature-graph";
import type { Feature } from "../types";
import { emptySketch } from "../sketch/types";
import { assertParametricOnly, buildUnwrapDomain } from "./domain";
import type { UnwrapChart } from "./chart";
import { IDENTITY_PLACEMENT, domainToParam, paramToDomain } from "./chart";
import {
  BARREL_RADIUS,
  BEVEL_FOOT,
  BEVEL_LENGTH,
  BEVEL_RADIUS,
  BEVEL_TOP,
  BEVEL_WEB,
  CONE_HALF_ANGLE,
  CONE_HEIGHT,
  CONE_RADIUS,
  CONE_SPAN,
  barrelSpec,
  bevelAtlas,
  bevelSpec,
  coneAtlas,
  domeSpec,
  tubeSpec,
} from "./fixtures";
import { fitConformalMap } from "./fit";
import { liftPath, measurePath } from "./map";

test("CLAUSE 7 — plane → bevel → plane → bevel → plane flattens EXACTLY, in closed form, with no mesh and no solve", () => {
  const atlas = bevelAtlas();
  assert.equal(atlas.charts.length, 5);
  assert.equal(atlas.stitches.length, 4);
  assert.equal(atlas.seams.length, 0, "a corrugated rail is a disc — it needs no cut");

  for (const summary of atlas.distortion) {
    assert.equal(summary.isometric, true, `${summary.chart} must be isometric`);
    assert.ok(Math.abs(summary.scaleMin - 1) < 1e-12, `${summary.chart} scaleMin ${summary.scaleMin}`);
    assert.ok(Math.abs(summary.scaleMax - 1) < 1e-12, `${summary.chart} scaleMax ${summary.scaleMax}`);
  }

  // THE ANCHOR: the flat width is the press-brake bend allowance, flange + r·θ + flange + r·θ +
  // flange. Nothing in the implementation contains this expression.
  const expectedWidth =
    BEVEL_TOP +
    BEVEL_RADIUS * (Math.PI / 2) +
    BEVEL_WEB +
    BEVEL_RADIUS * (Math.PI / 2) +
    BEVEL_FOOT;
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const chart of atlas.charts)
    for (const [u, v] of [
      [chart.rect.uMin, chart.rect.vMin],
      [chart.rect.uMax, chart.rect.vMax],
    ] as const) {
      const [x] = paramToDomain(chart, u, v);
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
    }
  assert.ok(
    Math.abs(xMax - xMin - expectedWidth) < 1e-9,
    `flat width ${xMax - xMin} != bend allowance ${expectedWidth}`,
  );

  // A run drawn straight across the whole rail: ONE conductor, and the ruler in the flat view is a
  // ruler on the part, which is what "exactly" means here.
  const y = BEVEL_LENGTH / 2;
  const points: [number, number][] = [];
  const from = xMin + 0.5;
  const to = xMax - 0.5;
  for (let i = 0; i <= 400; i++) points.push([from + ((to - from) * i) / 400, y]);
  const lifted = liftPath(atlas, [points]);
  assert.equal(lifted.conductors.length, 1);
  assert.equal(lifted.openEnds.length, 2);
  // FOUR crossings, every one of them a STITCH: this rail is a disc and nothing on it is cut, so a
  // crossing reported as a "seam" here would be a report of a cut on a part that has none.
  assert.equal(lifted.crossings.length, 4);
  for (const c of lifted.crossings) assert.equal(c.kind, "stitch", `${c.from} -> ${c.to}`);
  // `measurePath` sums CHORDS along the lifted curve, so what is left over is discretisation and not
  // distortion — and the way to show that is to halve the step and watch the error fall by four. A
  // residual that is really a distortion would not care about the step at all.
  const coarse = measurePath(atlas, [points], 4000);
  const fine = measurePath(atlas, [points], 8000);
  assert.ok(Math.abs(coarse.domainLength - (to - from)) < 1e-9);
  const errCoarse = Math.abs(coarse.surfaceLength - coarse.domainLength);
  const errFine = Math.abs(fine.surfaceLength - fine.domainLength);
  assert.ok(errFine < errCoarse / 3, `O(h²) expected: ${errCoarse} -> ${errFine}`);
  // The MAP is exact; this residual is the chord sum's, and at 20 sub-steps per authored segment it
  // is 2.7e-8 of the run. That is the stated tolerance for "measures 10 mm on the part".
  assert.ok(
    errFine / fine.domainLength < 1e-7,
    `relative ${errFine / fine.domainLength}: ${fine.surfaceLength} vs ${fine.domainLength}`,
  );
  assert.deepEqual(fine.scaleRange.map((s) => Math.round(s * 1e9) / 1e9), [1, 1]);
  const measured = fine;

  // And the run really does touch all five faces — otherwise the isometry above is a statement about
  // one plane rather than about a path over two bevels.
  const charts = new Set(lifted.conductors[0]!.vertices.map((v) => v.chart));
  assert.equal(charts.size, 5);
});

test("CLAUSE 2 — a doubly-curved surface REFUSES the isometric path, naming the check that failed", () => {
  assert.throws(
    () => buildUnwrapDomain(domeSpec(true)),
    (e: Error) =>
      /declares itself ISOMETRIC/.test(e.message) &&
      /developability check/.test(e.message) &&
      /Theorema Egregium/.test(e.message),
  );
  assert.throws(
    () => buildUnwrapDomain({ ...tubeSpec(), isometric: true }),
    /Theorema Egregium/,
  );
});

test("CLAUSE 2 control — the developable atlases DO pass the isometric claim, so the check is not just 'always refuse'", () => {
  assert.equal(buildUnwrapDomain(bevelSpec()).isometric, true);
  assert.equal(buildUnwrapDomain(barrelSpec()).isometric, true);
  assert.equal(buildUnwrapDomain(domeSpec(false)).isometric, false);
});

test("a chart CLOSED in a periodic parameter with no declared cut is refused — the topological seam trigger", () => {
  assert.throws(() => buildUnwrapDomain(barrelSpec(false)), (e: Error) => {
    assert.match(e.message, /CLOSED in u/);
    assert.match(e.message, /tube and not a disc/);
    assert.match(e.message, /topologically required/);
    return true;
  });
  // ...and a patch that covers more than the whole surface names two places with one domain point.
  const spec = barrelSpec();
  spec.charts[0]!.rect.uMax = 2 * Math.PI + 0.3;
  assert.throws(() => buildUnwrapDomain(spec), /past the surface's period/);
});

test("the declared seam of a full barrel is a SEAM, not a stitch — nothing was placed with it", () => {
  const atlas = buildUnwrapDomain(barrelSpec());
  assert.equal(atlas.seams.length, 1);
  assert.equal(atlas.seams[0]!.id, "seam_barrel");
  assert.equal(atlas.stitches.length, 0);
});

test("L3 — an identification whose two edges are NOT the same curve on the part is refused, and named", () => {
  const spec = barrelSpec();
  // Slide the far side of the seam 1 mm along the barrel's axis. Both edges are still the chart's own
  // u = 0 and u = 2π isolines, so the CLOSURE check (which runs first, and looks only at which
  // parameter is held and at what value) is satisfied — and the two curves are still not the same
  // curve. A cut placed here would open the conductor 1 mm from where the designer put it.
  spec.identifications![0]!.b.edge.from = 1;
  spec.identifications![0]!.b.edge.to = 1 + 30;
  assert.throws(() => buildUnwrapDomain(spec), (e: Error) => {
    assert.match(e.message, /identification "seam_barrel"/);
    assert.match(e.message, /same curve on the part/);
    assert.match(e.message, /A snap must BIND or be refused/);
    return true;
  });
});

test("a cone and a cylinder sharing a CIRCLE cannot co-develop, and the refusal states the mathematics", () => {
  // Both surfaces contain the circle x² + y² = R², z = 0, so the identification is honest in 3D. It
  // still cannot be laid flat: the circle is a straight segment on the developed cylinder and an arc
  // of radius R/sinα on the developed cone.
  const R = 10;
  const frame = { origin: [0, 0, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number], yAxis: [0, 1, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number] };
  const cyl: UnwrapChart = {
    id: "barrel",
    surface: { kind: "cylinder", ...frame, radius: R },
    rect: { uMin: 0, uMax: 1, vMin: 0, vMax: 6 },
    placement: IDENTITY_PLACEMENT,
  };
  const cone: UnwrapChart = {
    id: "cone",
    surface: { kind: "cone", ...frame, radius: R, halfAngle: Math.PI / 6 },
    rect: { uMin: 0, uMax: 1, vMin: -6, vMax: 0 },
  };
  assert.throws(
    () =>
      buildUnwrapDomain({
        id: "u",
        charts: [cyl, cone],
        identifications: [
          {
            id: "j_rim",
            a: { chart: "barrel", edge: { param: "v", at: 0, from: 0, to: 1 } },
            b: { chart: "cone", edge: { param: "v", at: 0, from: 0, to: 1 } },
          },
        ],
        isometric: true,
      }),
    (e: Error) => {
      assert.match(e.message, /CO-DEVELOP/);
      assert.match(e.message, /sin\(halfAngle\)/);
      return true;
    },
  );
});

test("two charts may not claim the same piece of the flat domain", () => {
  const spec = bevelSpec();
  const top = spec.charts.find((c) => c.id === "top")!;
  spec.charts.push({ ...top, id: "top_again" });
  spec.identifications!.push({
    id: "j_top_again",
    a: { chart: "fillet1", edge: { param: "u", at: -Math.PI / 2, from: 0, to: BEVEL_LENGTH } },
    b: { chart: "top_again", edge: { param: "u", at: 0, from: 0, to: BEVEL_LENGTH } },
  });
  assert.throws(() => buildUnwrapDomain(spec), /overlap in the flat domain/);
});

test("CLAUSE 5 (structural) — a chart carrying SAMPLED geometry is refused, naming the field", () => {
  const base = bevelSpec().charts[0]!;
  for (const key of ["uv", "indices", "positions", "tolerance", "mesh", "vertexUv"]) {
    assert.throws(
      () => assertParametricOnly({ ...base, [key]: new Float32Array(4) } as UnwrapChart),
      (e: Error) => {
        assert.match(e.message, new RegExp(`carries "${key}"`));
        assert.match(e.message, /depend on a\s+render setting|render setting/);
        return true;
      },
      `a chart carrying "${key}" must be refused`,
    );
  }
  // ...and the built domain's CHARTS carry none of them either, so a round-trip cannot reintroduce
  // one. (The distortion summary's own `tolerance` is the isometry tolerance and belongs there; it is
  // a property of the declaration, not a sampling density, which is why the ban is on the chart.)
  const json = JSON.stringify(bevelAtlas().charts);
  for (const key of ["uv", "indices", "positions", "tolerance", "vertexUv", "deflection"])
    assert.ok(!json.includes(`"${key}"`), `the stored domain must not carry "${key}"`);
});

test("CLAUSE 5 (structural) — the refusal is wired into the BUILD, not merely available beside it", () => {
  // The half that was untested: `buildUnwrapDomain` calls `assertParametricOnly` on every chart, and
  // deleting that call left every test green because the structural test only ever called the guard
  // DIRECTLY, while the built-domain half asserted that a fixture's JSON lacks the banned keys — which
  // it does whether or not anything checked. The enforcement point is what has to be under test: a
  // chart carrying per-vertex UVs must not be able to become a domain.
  const spec = bevelSpec();
  const withMesh = spec.charts.map((c) =>
    c.id === "web" ? ({ ...c, uv: new Float32Array(8) } as unknown as UnwrapChart) : c,
  );
  assert.throws(() => buildUnwrapDomain({ ...spec, charts: withMesh }), (e: Error) => {
    assert.match(e.message, /chart "web" carries "uv"/);
    assert.match(e.message, /render setting/);
    return true;
  });
  // ...and the same atlas without it builds, so this is the mesh and not the chart being refused.
  assert.equal(buildUnwrapDomain(spec).charts.length, 5);
});

test("L1 — an atlas with no declared ANCHOR is refused, because position 0 would decide millimetres", () => {
  // Every chart is placed relative to the one the layout starts from, so that chart fixes the
  // absolute coordinates of the flat domain. Taking it from `spec.charts[0]` meant a permutation of
  // the chart array moved the top face's shared edge from x = -4.712 to x = 0 — every domain
  // coordinate a sketch had ever been drawn in now naming a different place on the part.
  const spec = bevelSpec();
  const floating = spec.charts.map((c) => ({ ...c, placement: undefined }));
  assert.throws(() => buildUnwrapDomain({ ...spec, charts: floating }), (e: Error) => {
    assert.match(e.message, /declares no ANCHOR/);
    assert.match(e.message, /move every coordinate a sketch was drawn in/);
    return true;
  });
});

test("a FITTED map is judged against a tolerance the AUTHOR stated, and an unstated one is refused", () => {
  // `fitConformalMap` measures how far its Bernstein map is from the LSCM flattening it was fitted to
  // and stores it as `residual`. Nothing read it: a fit arbitrarily far from its own solved
  // flattening was accepted and shipped into a document as the map that lifts traces onto copper.
  const base = domeSpec(false).charts[0]!;
  const good = { ...base, map: fitConformalMap(base, { scaffold: 12 }) };
  assert.throws(
    () => buildUnwrapDomain({ id: "u", charts: [good], isometric: false }),
    (e: Error) => {
      assert.match(e.message, /carries FITTED chart map/);
      assert.match(e.message, /declares no `fitTolerance`/);
      return true;
    },
  );
  // A DELIBERATELY under-fit map: degree 1 cannot represent a conformal flattening of a 60° spherical
  // cap, and it says so — 0.9 mm out on a 25 mm boss.
  const crude = { ...base, map: fitConformalMap(base, { scaffold: 12, degreeU: 1, degreeV: 1 }) };
  assert.ok(crude.map.residual > 0.1, `a degree-1 fit of a cap should be visibly wrong: ${crude.map.residual}`);
  assert.throws(
    () => buildUnwrapDomain({ id: "u", charts: [crude], isometric: false, fitTolerance: 0.01 }),
    (e: Error) => {
      assert.match(e.message, /deviates from the flattening it was fitted to/);
      assert.match(e.message, /is this polynomial, not the solve behind it/);
      return true;
    },
  );
  // ...and the degree-4 fit of the same patch passes the same bound and is REPORTED by the domain.
  const built = buildUnwrapDomain({ id: "u", charts: [good], isometric: false, fitTolerance: 0.01 });
  assert.equal(built.fits.length, 1);
  assert.equal(built.fits[0]!.chart, "dome");
  assert.ok(built.fits[0]!.residual < 0.01, `${built.fits[0]!.residual}`);
  // A closed-form atlas reports no fits at all, so the field is not a place a number always sits.
  assert.deepEqual(bevelAtlas().fits, []);
});

test("THE CONICAL BEVEL — the other half of the motivating MID case — develops EXACTLY", () => {
  // W16's brief: "a constant-radius fillet or bevel between two planar faces is a portion of a
  // CYLINDER or a CONE, and both are DEVELOPABLE." Every clause was demonstrated on cylindrical
  // fillets; the cone's developed sector, its inverse and its isometry were shipped unasserted.
  //
  // THE ANCHOR is the classical development of a cone, which appears nowhere in the implementation: a
  // frustum unrolls to a plane ANNULAR SECTOR of inner radius R/sinα and opening angle Δu·sinα, so
  // the developed arc at height v is (R + v·sinα)·Δu — the arc length of the real circle there.
  const atlas = coneAtlas();
  assert.equal(atlas.isometric, true, "a cone has K = 0 and flattens exactly");
  assert.equal(atlas.distortion[0]!.isometric, true);
  assert.ok(Math.abs(atlas.distortion[0]!.scaleMin - 1) < 1e-12);
  assert.ok(Math.abs(atlas.distortion[0]!.scaleMax - 1) < 1e-12);

  const chart = atlas.charts[0]!;
  const sa = Math.sin(CONE_HALF_ANGLE);
  // The sector's two radii, measured in the flat domain from the apex image at the origin.
  assert.ok(Math.abs(Math.hypot(...paramToDomain(chart, 0, 0)) - CONE_RADIUS / sa) < 1e-9);
  assert.ok(
    Math.abs(
      Math.hypot(...paramToDomain(chart, 0, CONE_HEIGHT)) - (CONE_RADIUS + CONE_HEIGHT * sa) / sa,
    ) < 1e-9,
  );

  // A RULING, which is a straight line in both the flat sector and on the part: |∂S/∂v| = 1 on this
  // parameterization, so its length is exactly the v span, with no discretisation anywhere.
  const ruling = measurePath(
    atlas,
    [
      [
        paramToDomain(chart, 0.4, 0) as [number, number],
        paramToDomain(chart, 0.4, CONE_HEIGHT) as [number, number],
      ],
    ],
    2000,
  );
  assert.ok(Math.abs(ruling.surfaceLength - CONE_HEIGHT) < 1e-9, `${ruling.surfaceLength}`);
  assert.ok(Math.abs(ruling.domainLength - CONE_HEIGHT) < 1e-9, `${ruling.domainLength}`);

  // A run round the cone at constant v. Drawn as a polyline it is a CHORD approximation of the
  // developed arc, so what it must equal is (R + v·sinα)·Δu up to O(h²) — and the way to show the
  // residual is the chords' and not the map's is to double the polyline and watch it fall by four.
  for (const v of [0.5, 5, 9.5]) {
    const expected = (CONE_RADIUS + v * sa) * CONE_SPAN;
    const ringOf = (n: number): [number, number][] => {
      const out: [number, number][] = [];
      for (let i = 0; i <= n; i++)
        out.push(paramToDomain(chart, (CONE_SPAN * i) / n, v) as [number, number]);
      return out;
    };
    const coarse = measurePath(atlas, [ringOf(50)], 20000);
    const fine = measurePath(atlas, [ringOf(100)], 20000);
    // The flat ruler IS the part ruler here — that is what "develops exactly" means. What is left is
    // the chord sum's own residual (7e-10 over 11 mm), not distortion: the two rulers are measuring
    // the SAME polyline, so a real distortion would not shrink when the sub-step does.
    assert.ok(Math.abs(fine.surfaceLength - fine.domainLength) < 1e-8, `v=${v} isometry`);
    const errCoarse = Math.abs(coarse.surfaceLength - expected);
    const errFine = Math.abs(fine.surfaceLength - expected);
    assert.ok(errFine < errCoarse / 3.5, `O(h²) expected at v=${v}: ${errCoarse} -> ${errFine}`);
    assert.ok(errFine / expected < 1e-6, `v=${v}: ${fine.surfaceLength} vs ${expected}`);
  }

  // And the inverse closes: ρ = R/sinα + v, NOT ρ·sinα − R. The two agree at v = 0 and nowhere else,
  // which is why a round trip that only ever tested the rim would have missed it.
  let worst = 0;
  for (let i = 0; i <= 20; i++)
    for (let j = 0; j <= 20; j++) {
      const u = (CONE_SPAN * i) / 20;
      const v = (CONE_HEIGHT * j) / 20;
      const [iu, iv] = domainToParam(chart, paramToDomain(chart, u, v));
      worst = Math.max(worst, Math.hypot(iu - u, iv - v));
    }
  assert.ok(worst < 1e-12, `worst cone inversion error ${worst}`);
});

test("an UNWRAP sketch plane is a DEPENDENCY EDGE on every chart's source face (L2)", () => {
  const spec = bevelSpec();
  spec.charts[0]!.source = {
    feature: "fillet_feature",
    kind: "face",
    signature: { point: [0, 0, 0], normal: [0, 0, 1] },
  };
  spec.charts[1]!.source = {
    feature: "top_feature",
    kind: "face",
    signature: { point: [0, 0, 0], normal: [0, 0, 1] },
  };
  const sketch: Feature = {
    id: "sk",
    type: "sketch",
    name: "trace",
    plane: { type: "unwrap", domain: buildUnwrapDomain(spec) },
    sketch: emptySketch(),
  } as Feature;
  const deps = featureDependencies(sketch).sort();
  assert.deepEqual(deps, ["fillet_feature", "top_feature"]);
});
