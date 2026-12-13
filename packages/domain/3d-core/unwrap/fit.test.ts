// PHASE 2 — the numerical flattening, held to what a theorem says it can and cannot achieve.
//
// The two anchors here are not this code and not each other:
//
//  • On a DEVELOPABLE patch an isometry exists in closed form, so LSCM has a right answer to be
//    checked against. If the solver disagrees with `(R·u, v)` it is wrong, and no amount of
//    convergence excuses it.
//  • On a DOUBLY-CURVED patch Theorema Egregium says you may preserve angles or areas and never both.
//    A conformal map must therefore come out with dilatation ≈ 1 AND a wide area range, and the
//    equirectangular map it replaces with dilatation 2 AND area 1..2. Neither is "better"; they are
//    two different prices for the same impossibility, and the test asserts the trade rather than a
//    quality score.

import { strict as assert } from "node:assert";
import test from "node:test";
import { bernstein, bernsteinDerivative, chartLocal, localToParam } from "./chart";
import { distortionField } from "./distortion";
import { buildUnwrapDomain } from "./domain";
import { conformalDomeAtlas, domeSpec, fittedCylinderChart } from "./fixtures";
import { buildScaffold, fitConformalMap, solveLscm } from "./fit";
import { liftPath, liftedNet, measurePath } from "./map";

test("the Bernstein basis is a partition of unity and its derivative sums to zero", () => {
  for (const n of [1, 3, 4, 7])
    for (const t of [0, 0.13, 0.5, 0.87, 1]) {
      const b = bernstein(n, t);
      assert.equal(b.length, n + 1);
      assert.ok(Math.abs(b.reduce((s, x) => s + x, 0) - 1) < 1e-12);
      assert.ok(Math.abs(bernsteinDerivative(n, t).reduce((s, x) => s + x, 0)) < 1e-12);
      // B_i^n(t) = C(n,i) t^i (1-t)^(n-i) — the definition, evaluated independently.
      for (let i = 0; i <= n; i++) {
        let c = 1;
        for (let k = 0; k < i; k++) c = (c * (n - k)) / (k + 1);
        const direct = c * t ** i * (1 - t) ** (n - i);
        assert.ok(Math.abs(b[i]! - direct) < 1e-12, `B_${i}^${n}(${t})`);
      }
    }
});

test("LSCM on a DEVELOPABLE patch reproduces the isometry that exists in closed form", () => {
  const chart = fittedCylinderChart();
  const analytic = { ...chart, map: undefined };
  let worst = 0;
  for (let i = 0; i <= 12; i++)
    for (let j = 0; j <= 12; j++) {
      const u = (1.2 * i) / 12;
      const v = (10 * j) / 12;
      const a = chartLocal(analytic, u, v);
      const b = chartLocal(chart, u, v);
      worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
  // 14.4 mm x 10 mm of barrel: the numerical flattening lands within 5 microns of the exact one. It
  // is checked against `(R·u, v)`, not against a captured output of itself.
  assert.ok(worst < 0.005, `worst deviation from the closed-form isometry ${worst} mm`);
  const field = distortionField(chart, 8);
  assert.ok(field.scaleMin > 0.999 && field.scaleMax < 1.001, `${field.scaleMin}..${field.scaleMax}`);
});

test("a FITTED map on a developable patch is not an EXACT isometry, and claiming so is refused", () => {
  // This is the case phase 1 cannot produce: its closed forms are isometries by construction, so
  // "the patch is developable but this map is not the isometry" needs a numerical map to exist at
  // all. Without it the second half of the isometry proof is a guard nobody can break.
  const chart = fittedCylinderChart();
  const field = distortionField(chart, 8);
  assert.equal(field.isometric, false, "1e-4 is a real deviation, not round-off");
  assert.throws(
    () => buildUnwrapDomain({ id: "u", charts: [chart], isometric: true, fitTolerance: 0.01 }),
    (e: Error) => {
      assert.match(e.message, /declares itself ISOMETRIC/);
      assert.match(e.message, /map scales lengths by/);
      assert.match(e.message, /The patch is developable, so an isometric map EXISTS/);
      return true;
    },
  );
  // ...and the same chart with its closed form back is admitted, so the refusal is about the MAP.
  assert.equal(
    buildUnwrapDomain({ id: "u", charts: [{ ...chart, map: undefined }], isometric: true }).isometric,
    true,
  );
});

test("THEOREMA EGREGIUM, measured: a conformal map preserves angles and pays in area", () => {
  const equirect = domeSpec(false).charts[0]!;
  const conformal = conformalDomeAtlas().charts[0]!;
  const before = distortionField(equirect, 10);
  const after = distortionField(conformal, 10);

  // The equirectangular map's dilatation is sec(v) — exactly 2 at the patch's 60° edge — and its area
  // scale runs 1..2 over the same range.
  assert.ok(Math.abs(before.maxDilatation - 2) < 1e-9);
  assert.ok(Math.abs(before.areaScaleMin - 1) < 1e-9 && Math.abs(before.areaScaleMax - 2) < 1e-9);

  // The conformal map trades that away: angles are preserved to ~1%, and the area error it takes on
  // instead is 20-47%. Neither map is "correct" — a doubly-curved patch admits no map that is both,
  // which is the theorem and not a limitation of the solver.
  assert.ok(after.maxDilatation < 1.05, `conformal dilatation ${after.maxDilatation}`);
  assert.ok(after.maxDilatation < before.maxDilatation / 1.5);
  assert.ok(
    after.areaScaleMax - after.areaScaleMin > 0.2,
    `area range ${after.areaScaleMin}..${after.areaScaleMax}`,
  );
  assert.equal(after.isometric, false);
  assert.equal(before.isometric, false);
});

test("the fitted map inverts, so the reverse map still works on a numerically flattened chart", () => {
  const chart = conformalDomeAtlas().charts[0]!;
  const r = chart.rect;
  let worst = 0;
  for (let i = 1; i < 10; i++)
    for (let j = 1; j < 10; j++) {
      const u = r.uMin + ((r.uMax - r.uMin) * i) / 10;
      const v = r.vMin + ((r.vMax - r.vMin) * j) / 10;
      const [iu, iv] = localToParam(chart, chartLocal(chart, u, v));
      worst = Math.max(worst, Math.hypot(iu - u, iv - v));
    }
  assert.ok(worst < 1e-9, `worst inversion error ${worst}`);
});

test("the SCAFFOLD is an authored number the map records — refitting is an edit, not a render setting", () => {
  const base = domeSpec(false).charts[0]!;
  const coarse = fitConformalMap(base, { scaffold: 6 });
  const fine = fitConformalMap(base, { scaffold: 16 });
  assert.equal(coarse.scaffold, 6);
  assert.equal(fine.scaffold, 16);
  assert.notDeepEqual(coarse.x, fine.x, "a different scaffold really is a different fit");
  // Refitting at the SAME density is deterministic, so a document round-trip cannot drift.
  assert.deepEqual(fitConformalMap(base, { scaffold: 6 }), coarse);
  // What is STORED is coefficients over the b-rep's own parameters — no vertices, no indices, no
  // tolerance. The scaffold that produced them was discarded inside the call.
  const json = JSON.stringify(coarse);
  for (const banned of ["positions", "indices", "vertices", "uv", "tolerance"])
    assert.ok(!json.includes(`"${banned}"`));
  assert.ok(coarse.residual >= 0 && coarse.residual < 0.05, `residual ${coarse.residual}`);
});

test("the scaffold is a grid of triangles over the chart's own parameters, and LSCM needs exactly two pins", () => {
  const base = domeSpec(false).charts[0]!;
  const scaffold = buildScaffold(base, 4);
  assert.equal(scaffold.vertices.length, 25);
  assert.equal(scaffold.triangles.length, 4 * 4 * 2 * 3);
  assert.throws(() => solveLscm(scaffold, []), /exactly two pinned vertices/);
  assert.throws(
    () => solveLscm(scaffold, [{ index: 0, at: [0, 0] }]),
    /determined only up to a SIMILARITY/,
  );
});

test("a run on a conformally flattened boss lifts as ONE conductor, and its flat length is NOT its part length", () => {
  const atlas = conformalDomeAtlas();
  const chart = atlas.charts[0]!;
  const r = chart.rect;
  const points: [number, number][] = [];
  for (let i = 0; i <= 60; i++) {
    const u = r.uMin + ((r.uMax - r.uMin) * (0.1 + 0.8 * (i / 60)));
    const v = r.vMin + ((r.vMax - r.vMin) * (0.15 + 0.7 * (i / 60)));
    points.push(chartLocal(chart, u, v) as [number, number]);
  }
  const lifted = liftPath(atlas, [points]);
  assert.equal(lifted.conductors.length, 1);
  assert.deepEqual(liftedNet(lifted).phantomOpens, []);

  const measured = measurePath(atlas, [points], 6000);
  assert.equal(measured.isometric, false);
  assert.ok(
    Math.abs(measured.domainLength - measured.surfaceLength) > 0.5,
    `the flat ruler and the part disagree by ${Math.abs(measured.domainLength - measured.surfaceLength)} mm`,
  );
  // THE INVARIANT THAT MAKES THE FIELD USEFUL: the ratio of the two lengths must lie inside the
  // distortion bracket the field reported. A single averaged number could not support this claim,
  // and a bracket that did not contain the answer would be worse than no bracket.
  const ratio = measured.domainLength / measured.surfaceLength;
  assert.ok(
    ratio >= measured.scaleRange[0] - 1e-9 && ratio <= measured.scaleRange[1] + 1e-9,
    `${ratio} outside [${measured.scaleRange[0]}, ${measured.scaleRange[1]}]`,
  );
});
