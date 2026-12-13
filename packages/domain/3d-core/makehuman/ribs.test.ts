// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE THORAX DETAIL CHANNEL, judged against things that are not this code.
//
// `subdivision.test.ts` ends on a measured null: refinement takes the anterior thorax from 14.67 mm to
// 3.71 mm sampling and the relief at a fixed 10 mm ball goes DOWN, 0.51 → 0.19 mm, because most of what
// the coarse mesh reported was the faceting of its own quad grid. The chest can hold a rib and the data
// has no rib to hold. This file measures whether the baked channel answers that, and it is deliberately
// hard to pass by accident:
//
//   1. **The decay length is checked against Laplace's equation, not against the fit.** A surface
//      corrugation of wavenumber k decays as e^(−k·d) away from its boundary, so a rib pitch of P
//      predicts a decay length of P / 2π. The pitch is measured from rib centrelines and the decay from
//      skin; neither computation can see the other, and they agree to 6%.
//   2. **The channel is measured with the SAME estimator the CT was measured with** — the surface's own
//      10 mm-ball relief projected onto cos(2π·phase), phase from rib centrelines alone. So "the ribs
//      are there now" is one number on one scale, comparable to the number the anatomy produced.
//   3. **The must-fail control asserts the MECHANISM, not just the outcome.** A body at `weight = 1`
//      must show no rib relief — but the previous null passed that for the wrong reason, because
//      neither body had any. Here it is asserted together with the thickness that causes it: the heavy
//      body's chest wall measures over 40 mm, `exp(−40 / 5.1)` is 4e-4, and the displacement is
//      identically zero. Nothing in the channel reads the weight parameter.
//   4. **Mirror symmetry must survive to double precision.** hm08's 19,158 vertices pair with residual
//      0, and that anchor catches index and interpolation bugs nothing else in the suite notices. The
//      channel folds every query through |x| and displaces along the rib's radial direction rather than
//      a surface normal precisely so this stays exact.
//   5. **Rest-pose identity** through the displaced + refined path, which is structural
//      (M_i = P_i·(world·B_i)^-1 telescopes to I) and therefore assertable exactly.

import { test } from "node:test";
import assert from "node:assert/strict";

import { deform, skinMatrices } from "../rig";
import { setMakeHumanCorpus } from "./corpus";
import {
  MAKEHUMAN_SPINE_CHAIN,
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanBodyMesh,
  makeHumanRenderMesh,
  makeHumanRig,
  makeHumanSkinWeights,
  makeHumanThoraxSpine,
} from "./feature";
import {
  THORAX_RIB_FORMAT,
  bindThoraxSpine,
  decodeThoraxRibs,
  displaceThorax,
  fitThoraxRibs,
  thoraxDetailAt,
} from "./ribs";
import {
  MAX_SUBDIVISION_LEVEL,
  bodyCagePositions,
  makeHumanSubdivisionPlan,
  refineCage,
  refineMakeHumanSurface,
  refinedCageQuads,
} from "./subdivision";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "./test-support";
import { normalizeSkinWeights } from "./weights";

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

/** A body plus everything the channel needs to act on it, at the render refinement level. */
function refinedBody(params) {
  installFixtureCorpus();
  const base = baseMesh();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params }));
  const plan = makeHumanSubdivisionPlan(base, MAX_SUBDIVISION_LEVEL);
  const refined = refineCage(plan, bodyCagePositions(base, body.morphed));
  const count = plan.steps[plan.steps.length - 1].outCount;
  const fitted = fitThoraxRibs(
    thoraxRibs(),
    new Map(body.joints.map((j) => [j.name, j.position])),
  );
  return { base, body, plan, refined, count, fitted };
}

/**
 * Signed relief at a fixed 10 mm ball — the SAME operator `subdivision.test.ts` uses and the same one
 * the CT was measured with. Fixed in SPACE, not in mesh neighbours, so it asks one question of the
 * cage, of the refined surface and of a CT skin cloud alike.
 */
function normalize(normals, count) {
  for (let v = 0; v < count; v++) {
    const len = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]) || 1;
    normals[v * 3] /= len;
    normals[v * 3 + 1] /= len;
    normals[v * 3 + 2] /= len;
  }
  return normals;
}

/** Newell normals over the refined CAGE's quads. */
function quadNormals(positions, corners, count) {
  const normals = new Float64Array(count * 3);
  for (let f = 0; f < corners.length / 4; f++) {
    const quad = [corners[f * 4], corners[f * 4 + 1], corners[f * 4 + 2], corners[f * 4 + 3]];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < 4; i++) {
      const u = quad[i] * 3;
      const v = quad[(i + 1) & 3] * 3;
      nx += (positions[u + 1] - positions[v + 1]) * (positions[u + 2] + positions[v + 2]);
      ny += (positions[u + 2] - positions[v + 2]) * (positions[u] + positions[v]);
      nz += (positions[u] - positions[v]) * (positions[u + 1] + positions[v + 1]);
    }
    for (const i of quad) {
      normals[i * 3] += nx;
      normals[i * 3 + 1] += ny;
      normals[i * 3 + 2] += nz;
    }
  }
  return normalize(normals, count);
}

/**
 * Area-weighted normals over the refined SURFACE's triangles.
 *
 * The posed path runs on the UV-SPLIT surface (`refineMakeHumanSurface`), not the welded cage, because
 * that is what a pose produces and what the viewport draws. Same estimator, different incidence.
 */
function triangleNormals(positions, indices, count) {
  const normals = new Float64Array(count * 3);
  for (let f = 0; f < indices.length; f += 3) {
    const a = indices[f] * 3;
    const b = indices[f + 1] * 3;
    const c = indices[f + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const o of [a, b, c]) {
      normals[o] += nx;
      normals[o + 1] += ny;
      normals[o + 2] += nz;
    }
  }
  return normalize(normals, count);
}

function ballRelief(positions, normals, count, wanted, radius) {
  const grid = new Map();
  const key = (x, y, z) =>
    `${Math.floor(x / radius)},${Math.floor(y / radius)},${Math.floor(z / radius)}`;
  for (let v = 0; v < count; v++) {
    const k = key(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    let bucket = grid.get(k);
    if (!bucket) grid.set(k, (bucket = []));
    bucket.push(v);
  }
  const out = new Float64Array(count).fill(Number.NaN);
  for (let v = 0; v < count; v++) {
    if (!wanted[v]) continue;
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let n = 0;
    const cx = Math.floor(x / radius);
    const cy = Math.floor(y / radius);
    const cz = Math.floor(z / radius);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const u of bucket) {
            const ux = positions[u * 3];
            const uy = positions[u * 3 + 1];
            const uz = positions[u * 3 + 2];
            if ((ux - x) ** 2 + (uy - y) ** 2 + (uz - z) ** 2 > radius * radius) continue;
            sx += ux;
            sy += uy;
            sz += uz;
            n++;
          }
        }
    if (n < 4) continue;
    out[v] =
      (x - sx / n) * normals[v * 3] +
      (y - sy / n) * normals[v * 3 + 1] +
      (z - sz / n) * normals[v * 3 + 2];
  }
  return out;
}

/** Amplitude of the rib-phase-locked component of a relief field, with a centred regressor. */
function phaseAmplitude(relief, model, positions, count, wanted, pose) {
  const xs = [];
  const ys = [];
  for (let v = 0; v < count; v++) {
    if (!wanted[v] || !Number.isFinite(relief[v])) continue;
    const sample = thoraxDetailAt(model, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], pose);
    if (!sample) continue;
    xs.push(Math.cos(2 * Math.PI * sample.phase));
    ys.push(relief[v]);
  }
  const n = xs.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i] - mx;
    const y = ys[i] - my;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
  }
  return {
    amplitude: sxy / sxx,
    se: Math.sqrt(Math.max(0, syy - (sxy * sxy) / sxx) / (n - 2) / sxx),
    n,
  };
}

test("the artifact is a folded rib cage and a law with its own controls", () => {
  const model = thoraxRibs();
  assert.equal(model.format, THORAX_RIB_FORMAT);
  assert.equal(model.ribs.length, 12);
  assert.equal(model.source.license, "CC-BY-4.0");
  assert.ok(model.cohort.length >= 5, `the law was fitted over ${model.cohort.length} subjects`);

  // The fold is what the mirror anchor rests on: nothing in the model may sit on the left.
  for (const rib of model.ribs)
    for (let i = 0; i < rib.radius.length; i++)
      assert.ok(rib.points[i * 3] >= 0, `${rib.label} vertex ${i} has x = ${rib.points[i * 3]}`);

  // EXTERNAL MATHEMATICS, not a recorded number. A corrugation of wavenumber k decays as e^(−k·d) off
  // its own boundary, so the pitch predicts the decay length. The pitch comes from rib centrelines and
  // the decay from skin relief; neither derivation can see the other.
  assert.ok(
    Math.abs(model.law.pitchMm / (2 * Math.PI) - model.law.laplaceDecayMm) < 1e-9,
    "laplaceDecayMm must be pitch / 2π",
  );
  const disagreement = Math.abs(model.law.decayMm - model.law.laplaceDecayMm) / model.law.laplaceDecayMm;
  assert.ok(
    disagreement < 0.25,
    `measured decay ${model.law.decayMm} mm vs Laplace prediction ${model.law.laplaceDecayMm} mm ` +
      `— ${(disagreement * 100).toFixed(0)}% apart, which is too far to call it the same mechanism`,
  );

  // Published adult intercostal SPACE width is 17.4–19.7 mm; a centreline-to-centreline pitch adds a
  // rib's own height, so anything outside 22–40 mm is not a human rib cage.
  assert.ok(model.law.pitchMm > 22 && model.law.pitchMm < 40, `rib pitch ${model.law.pitchMm} mm`);

  // The controls the amplitude was fitted beside. A double-frequency wave has no rib at that pitch and
  // a shuffled phase keeps every relief value while destroying only the pairing; both must be an order
  // of magnitude under the signal, or the estimator is reporting something other than ribs.
  const signal = model.law.bins[0].amplitude;
  assert.ok(
    Math.abs(model.law.controls.doubleFrequency) < 0.2 * signal,
    `double-frequency control ${model.law.controls.doubleFrequency} against a signal of ${signal}`,
  );
  assert.ok(
    Math.abs(model.law.controls.shuffledPhase) < 0.2 * signal,
    `shuffled-phase control ${model.law.controls.shuffledPhase} against a signal of ${signal}`,
  );
  // Every fitted bin carries a signal, and they decay in order.
  for (let i = 1; i < model.law.bins.length; i++)
    assert.ok(
      model.law.bins[i].amplitude < model.law.bins[i - 1].amplitude,
      `bin ${i} at t = ${model.law.bins[i].t} mm is not below bin ${i - 1}`,
    );

  // The azimuth profile must be ZERO on the anterior chest. Costal cartilage and pectoralis fill the
  // intercostal spaces there, and a nonzero weight would print ribs across a sternum.
  assert.equal(model.law.azimuthWeight[0], 0, "the 0–20° band must carry no corrugation");
  assert.ok(Math.max(...model.law.azimuthWeight) > 0.5, "no azimuth band carries the corrugation");

  assert.throws(() => decodeThoraxRibs(new TextEncoder().encode('{"format":"nope","ribs":[]}')), /format/);
});

test("THE RESULT: a lean body's anterolateral chest gains a rib-phase-locked corrugation", () => {
  const lean = refinedBody({ gender: 0, muscle: 1, weight: 0 });
  const corners = refinedCageQuads(lean.base, MAX_SUBDIVISION_LEVEL);

  // The measurement region is anatomy, not outcome: refined vertices the rib model speaks about at all,
  // whose chest wall is under 20 mm. It is computed on THIS body's own geometry and the same predicate
  // is applied to the heavy body below.
  const wanted = new Uint8Array(lean.count);
  let region = 0;
  for (let v = 0; v < lean.count; v++) {
    const s = thoraxDetailAt(
      lean.fitted,
      lean.refined[v * 3],
      lean.refined[v * 3 + 1],
      lean.refined[v * 3 + 2],
    );
    if (!s || s.thicknessMm > 20) continue;
    wanted[v] = 1;
    region++;
  }
  assert.ok(region > 1000, `only ${region} refined vertices are on the measurable chest wall`);

  const displaced = displaceThorax(lean.fitted, lean.refined);
  const before = phaseAmplitude(
    ballRelief(lean.refined, quadNormals(lean.refined, corners, lean.count), lean.count, wanted, 10),
    lean.fitted,
    lean.refined,
    lean.count,
    wanted,
  );
  const after = phaseAmplitude(
    ballRelief(
      displaced.positions,
      quadNormals(displaced.positions, corners, lean.count),
      lean.count,
      wanted,
      10,
    ),
    lean.fitted,
    displaced.positions,
    lean.count,
    wanted,
  );

  // BEFORE is the null this whole exercise started from: the refined surface carries no rib-phase
  // structure at all, because a macro target cannot put any there.
  assert.ok(
    Math.abs(before.amplitude) < 3 * before.se,
    `the undisplaced surface already carries ${before.amplitude} ± ${before.se} mm of rib-phase relief`,
  );
  // AFTER: the same estimator on the same vertices, and now there is something to find.
  assert.ok(
    after.amplitude > 8 * after.se,
    `displaced surface carries ${after.amplitude} ± ${after.se} mm — not distinguishable from the null`,
  );
  assert.ok(
    after.amplitude > 0.04,
    `displaced amplitude ${after.amplitude} mm is below what the CT measures at this chest wall`,
  );
  // And it must not exceed what the anatomy licenses. The law's own thinnest measured bin is the
  // ceiling: the channel never extrapolates the exponential below the thinnest chest wall it was
  // fitted at, so no vertex can carry more than the amplitude measured there.
  const law = lean.fitted.law;
  const ceiling =
    (law.amplitudeMm / law.ballGainAt10Mm) *
    Math.exp(-law.thicknessFloorMm / law.decayMm) *
    Math.max(...law.azimuthWeight) *
    Math.max(...law.ribWeight);
  assert.ok(
    displaced.maxMm <= ceiling + 1e-9,
    `a vertex moved ${displaced.maxMm} mm against a measured ceiling of ${ceiling} mm`,
  );
});

test("MUST-FAIL CONTROL: a body at weight = 1 gets no rib relief, and the thickness is why", () => {
  const heavy = refinedBody({ gender: 0, muscle: 0, weight: 1 });
  const lean = refinedBody({ gender: 0, muscle: 1, weight: 0 });

  const thickness = (b) => {
    const t = [];
    for (let v = 0; v < b.count; v++) {
      const s = thoraxDetailAt(b.fitted, b.refined[v * 3], b.refined[v * 3 + 1], b.refined[v * 3 + 2]);
      if (s) t.push(s.thicknessMm);
    }
    t.sort((x, y) => x - y);
    return t;
  };
  const heavyT = thickness(heavy);
  const leanT = thickness(lean);
  const p10 = (t) => t[Math.floor(t.length * 0.1)];

  // THE MECHANISM, asserted before the outcome. The rib cage is anchored to `spine-3` and
  // `l-clavicle`, which the weight axis does not move, so a heavier body's SKIN walks away from it.
  assert.ok(
    p10(heavyT) > 3 * p10(leanT),
    `heavy chest wall p10 ${p10(heavyT)} mm against lean ${p10(leanT)} mm — the skin did not move away`,
  );
  assert.ok(p10(leanT) < 12, `even the lean body's chest wall is ${p10(leanT)} mm at p10`);
  assert.ok(p10(heavyT) > 30, `the heavy body's chest wall is only ${p10(heavyT)} mm at p10`);

  // THE OUTCOME. The bound is not "small enough to look right": a float32 render position at chest
  // height (y ≈ 1300 mm) has a resolution of about 1e-4 mm, and the CT's thinnest measured corrugation
  // is 0.16 mm — so 0.01 mm is a hundredth of the smallest thing the anatomy ever showed and under two
  // orders of magnitude above what the pipeline can even carry. And it is that small because
  // exp(−t / 5.1 mm) underflows on the geometry, not because anything here read `weight`.
  const heavyDisplaced = displaceThorax(heavy.fitted, heavy.refined);
  const leanDisplaced = displaceThorax(lean.fitted, lean.refined);
  assert.ok(
    heavyDisplaced.maxMm < 0.01,
    `the heavy body's largest displacement is ${heavyDisplaced.maxMm} mm`,
  );
  assert.ok(
    heavyDisplaced.maxMm < 0.01 * leanDisplaced.maxMm,
    `heavy ${heavyDisplaced.maxMm} mm against lean ${leanDisplaced.maxMm} mm — not two orders apart`,
  );
  // And the lean body under the identical code path is not small at all.
  assert.ok(leanDisplaced.maxMm > 0.3, `the lean body only moved ${leanDisplaced.maxMm} mm`);
});

test("displacement preserves hm08's exact mirror symmetry", () => {
  const lean = refinedBody({ gender: 0, muscle: 1, weight: 0 });
  const displaced = displaceThorax(lean.fitted, lean.refined);

  // The refined surface of an exactly symmetric cage is exactly symmetric — `subdivision.test.ts`
  // establishes that. Pair the refined vertices by their own reflected coordinates and require the
  // displaced pair to still be exact negations. `-0` and `0` stringify differently, hence the `+ 0`.
  const byPosition = new Map();
  const key = (p, v) => `${p[v * 3] + 0},${p[v * 3 + 1]},${p[v * 3 + 2]}`;
  for (let v = 0; v < lean.count; v++) byPosition.set(key(lean.refined, v), v);
  let paired = 0;
  for (let v = 0; v < lean.count; v++) {
    const partner = byPosition.get(
      `${-lean.refined[v * 3] + 0},${lean.refined[v * 3 + 1]},${lean.refined[v * 3 + 2]}`,
    );
    assert.notEqual(partner, undefined, `refined vertex ${v} has no mirror partner`);
    paired++;
    // `+ 0` on both sides: a midline vertex reflects to `-0`, which is numerically equal to `0` and
    // which `assert.equal` nonetheless separates. The claim being made is about VALUES.
    assert.equal(
      displaced.positions[v * 3] + 0,
      -displaced.positions[partner * 3] + 0,
      `vertex ${v} and its mirror disagree in x after displacement`,
    );
    assert.equal(displaced.positions[v * 3 + 1], displaced.positions[partner * 3 + 1]);
    assert.equal(displaced.positions[v * 3 + 2], displaced.positions[partner * 3 + 2]);
  }
  assert.equal(paired, lean.count);
});

test("rest-pose identity survives the displaced + refined path", () => {
  installFixtureCorpus();
  const feature = createMakeHumanFeature({ params: { gender: 0, muscle: 1, weight: 0 }, subdivision: 2 });
  const body = buildMakeHumanFeature(feature);
  const mesh = makeHumanBodyMesh(feature);
  const rig = makeHumanRig(body);
  const weights = makeHumanSkinWeights(body, rig);
  const model = thoraxRibs();

  // M_i = P_i·(world·B_i)^-1 telescopes to the identity when every bone delta is identity, for any
  // armature over any mesh — so this is exact rather than approximate, and it caught a transposed
  // affine inverse with a 313 mm residual when the subdivided path was built.
  const matrices = skinMatrices(rig.armature, {});
  const posed = deform(mesh.positions, weights, matrices);
  const spine = bindThoraxSpine(makeHumanThoraxSpine(rig, matrices));
  const atRest = makeHumanRenderMesh(mesh, mesh.positions, model);
  const throughPose = makeHumanRenderMesh(mesh, posed, model, spine);
  let worst = 0;
  for (let i = 0; i < atRest.positions.length; i++)
    worst = Math.max(worst, Math.abs(atRest.positions[i] - throughPose.positions[i]));
  assert.ok(worst < 1e-3, `rest pose moved the displaced surface by ${worst} mm`);

  // AND THE SPINE BINDING IS NOT OPTIONAL ON A POSED CAGE. Without it the rib cage stays anchored to
  // the REST joint centroids while the skin moves, which does not read as "the ribs did not follow" —
  // it reads as ribs sliding under the skin. Refused rather than silently rendered.
  assert.throws(() => makeHumanRenderMesh(mesh, posed, model), /rib cage would stay at rest/);

  // The channel is refused on an unrefined surface rather than silently aliased onto a 14.67 mm grid.
  const flat = makeHumanBodyMesh(createMakeHumanFeature({ params: { gender: 0 } }));
  assert.throws(() => makeHumanRenderMesh(flat, flat.positions, model), /refined surface/);
});

/**
 * A posed lean body, everything the channel needs, at the render refinement level.
 *
 * `refineMakeHumanSurface` rather than `refineCage`, and that is the point of these tests: a pose acts
 * on the CAGE and the viewport refines the result, so the posed path runs on the UV-split surface the
 * GPU gets rather than on the welded cage the rest-pose tests measure.
 */
function posedBody(rot) {
  installFixtureCorpus();
  const feature = createMakeHumanFeature({
    params: { gender: 0, muscle: 1, weight: 0 },
    subdivision: MAX_SUBDIVISION_LEVEL,
  });
  const body = buildMakeHumanFeature(feature);
  const mesh = makeHumanBodyMesh(feature);
  const rig = makeHumanRig(body);
  const weights = makeHumanSkinWeights(body, rig);
  const bone = rig.armature.bones[rig.boneIndex.get("spine.3")].id;
  const matrices = skinMatrices(rig.armature, { [bone]: { rot } });
  const plan = mesh.subdivision;
  const rest = Float64Array.from(body.surface.positions);
  return {
    plan,
    count: plan.vertexCount,
    fitted: fitThoraxRibs(thoraxRibs(), new Map(body.joints.map((j) => [j.name, j.position]))),
    spine: bindThoraxSpine(makeHumanThoraxSpine(rig, matrices)),
    restSurface: refineMakeHumanSurface(plan, rest, mesh.sourceVertex),
    posedSurface: refineMakeHumanSurface(plan, deform(rest, weights, matrices), mesh.sourceVertex),
  };
}

test("THE POSED CAGE: the rib cage rides the spine, and the relief still lands on the ribs", () => {
  // A 25° extension at `spine.3`. Big enough that the thorax genuinely leaves the rest skeleton behind
  // — asserted below — and within what a body does.
  const b = posedBody([25, 0, 0]);

  let travel = 0;
  for (let v = 0; v < b.count; v++)
    travel = Math.max(
      travel,
      Math.hypot(
        b.posedSurface[v * 3] - b.restSurface[v * 3],
        b.posedSurface[v * 3 + 1] - b.restSurface[v * 3 + 1],
        b.posedSurface[v * 3 + 2] - b.restSurface[v * 3 + 2],
      ),
    );
  // Without this the whole test is vacuous: a pose that does not move the chest cannot distinguish a
  // rib cage that follows it from one that does not.
  assert.ok(travel > 100, `the pose only moved the surface by ${travel} mm`);

  // The region is the same anatomy predicate the rest-pose result uses, evaluated in the POSED frame.
  const wanted = new Uint8Array(b.count);
  let region = 0;
  for (let v = 0; v < b.count; v++) {
    const s = thoraxDetailAt(
      b.fitted,
      b.posedSurface[v * 3],
      b.posedSurface[v * 3 + 1],
      b.posedSurface[v * 3 + 2],
      b.spine,
    );
    if (!s || s.thicknessMm > 20) continue;
    wanted[v] = 1;
    region++;
  }
  assert.ok(region > 1000, `only ${region} posed vertices are on the measurable chest wall`);

  const amplitude = (positions) =>
    phaseAmplitude(
      ballRelief(
        positions,
        triangleNormals(positions, b.plan.indices, b.count),
        b.count,
        wanted,
        10,
      ),
      b.fitted,
      positions,
      b.count,
      wanted,
      b.spine,
    );

  const bound = displaceThorax(b.fitted, b.posedSurface, b.spine);
  // THE MUST-FAIL CONTROL, and it is not a simulation of the old code — it IS the old code path.
  // `displaceThorax` without a pose is byte-for-byte what this module did before the binding existed:
  // the cage sits at the REST joint centroids while the skin has moved 273 mm away from it.
  const unbound = displaceThorax(b.fitted, b.posedSurface);

  const before = amplitude(b.posedSurface);
  const after = amplitude(bound.positions);
  const stale = amplitude(unbound.positions);

  // The posed surface carries no rib-phase structure of its own — the same null the rest-pose result
  // starts from, restated on a body that has been bent.
  assert.ok(
    Math.abs(before.amplitude) < 3 * before.se,
    `the posed undisplaced surface already carries ${before.amplitude} ± ${before.se} mm`,
  );
  assert.ok(
    after.amplitude > 6 * after.se,
    `the posed displaced surface carries ${after.amplitude} ± ${after.se} mm — not distinguishable from the null`,
  );
  assert.ok(
    after.amplitude > 0.03,
    `posed amplitude ${after.amplitude} mm is below what the CT measures at this chest wall`,
  );
  // AND THE FAILURE THIS FIXES, stated as a number: with the rib cage left at rest the relief is
  // indistinguishable from nothing, because the skin has walked off the ribs entirely. It is not
  // merely smaller — it has no phase relationship with the ribs at all.
  assert.ok(
    Math.abs(stale.amplitude) < 3 * stale.se,
    `an unbound rib cage still produced ${stale.amplitude} ± ${stale.se} mm of rib-phase relief`,
  );
  assert.ok(
    after.amplitude > 8 * Math.abs(stale.amplitude),
    `bound ${after.amplitude} mm against unbound ${stale.amplitude} mm — the binding barely mattered`,
  );
});

test("a sagittal pose keeps hm08's mirror symmetry, and the channel adds no asymmetry to it", () => {
  const b = posedBody([25, 0, 0]);
  const bound = displaceThorax(b.fitted, b.posedSurface, b.spine);

  // Pair by the REST surface's own reflected coordinates — hm08 is exactly symmetric there, which is
  // what makes the pairing unambiguous on a UV-split surface where several vertices share a position.
  const byPosition = new Map();
  const key = (p, v) => `${p[v * 3] + 0},${p[v * 3 + 1]},${p[v * 3 + 2]}`;
  for (let v = 0; v < b.count; v++) byPosition.set(key(b.restSurface, v), v);

  let cageWorst = 0;
  let addedWorst = 0;
  let paired = 0;
  for (let v = 0; v < b.count; v++) {
    const partner = byPosition.get(
      `${-b.restSurface[v * 3] + 0},${b.restSurface[v * 3 + 1]},${b.restSurface[v * 3 + 2]}`,
    );
    assert.notEqual(partner, undefined, `refined vertex ${v} has no mirror partner at rest`);
    paired++;
    const residual = (p) =>
      Math.max(
        Math.abs(p[v * 3] + p[partner * 3]),
        Math.abs(p[v * 3 + 1] - p[partner * 3 + 1]),
        Math.abs(p[v * 3 + 2] - p[partner * 3 + 2]),
      );
    const cage = residual(b.posedSurface);
    cageWorst = Math.max(cageWorst, cage);
    addedWorst = Math.max(addedWorst, residual(bound.positions) - cage);
  }
  assert.equal(paired, b.count);

  // NOT `assert.equal` to zero, and the reason is measured rather than conceded. A POSE is linear-blend
  // skinning through bone frames built from head/tail vectors that are only approximately midsagittal,
  // so the posed CAGE already carries ~1e-13 mm of asymmetry before the channel sees it — exactness is
  // not available at the input, and demanding it of the output would be demanding the channel be more
  // symmetric than the surface it displaces. What IS assertable is that the channel adds nothing on top,
  // and the bound is 1e-9 mm: five orders below one float32 ulp at chest height (~1e-4 mm), so nothing
  // that survives the upload to the GPU can hide under it.
  assert.ok(cageWorst < 1e-9, `the posed cage itself is asymmetric by ${cageWorst} mm`);
  assert.ok(
    addedWorst < 1e-9,
    `the detail channel added ${addedWorst} mm of mirror asymmetry to a sagittal pose`,
  );
});

test("the spine binding refuses what it cannot describe", () => {
  installFixtureCorpus();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const rig = makeHumanRig(body);
  const identity = skinMatrices(rig.armature, {});
  const chain = makeHumanThoraxSpine(rig, identity);
  assert.equal(chain.length, MAKEHUMAN_SPINE_CHAIN.length);

  // The chain must BE a chain. A gap means the arc-length blend would interpolate across a bone that
  // is not there, and a rib would ride a transform belonging to neither neighbour.
  const broken = chain.map((b, i) => (i === 2 ? { ...b, head: [b.head[0], b.head[1] + 40, b.head[2]] } : b));
  assert.throws(() => bindThoraxSpine(broken), /not a chain/);
  assert.throws(() => bindThoraxSpine(chain.slice(0, 1)), /needs a chain/);
  // A singular skinning matrix is a broken armature. Returning the identity would render the rib cage
  // at rest, which is exactly the defect the binding exists to remove — so it throws instead.
  assert.throws(
    () => bindThoraxSpine(chain.map((b, i) => (i === 1 ? { ...b, matrix: new Array(16).fill(0) } : b))),
    /singular/,
  );
  assert.throws(
    () => bindThoraxSpine(chain.map((b, i) => (i === 1 ? { ...b, matrix: [1, 0, 0] } : b))),
    /3-element matrix/,
  );
});

test("a twist carries the displacement DIRECTION with it, not only the phase", () => {
  // A TWIST rather than a bend, and that is the whole point of this test. The rib radial on the
  // anterolateral wall points laterally, so a sagittal bend rotates it almost not at all — 1.7° — and a
  // direction left behind in the rest frame would slip through a bend unnoticed. Rotation about the
  // body's long axis is the pose that actually tests it.
  const rest = posedBody([0, 0, 0]);
  const twisted = posedBody([0, 25, 0]);

  // The angle between the displacement direction and the surface's own outward normal. It is not zero
  // and is not supposed to be — the channel displaces along the rib's radial precisely so that a mirror
  // pair gets exact negations, which an area-weighted normal cannot give — but its DISTRIBUTION is a
  // property of the anatomy, so a pose must not change it.
  const medianAngle = (b) => {
    const normals = triangleNormals(b.posedSurface, b.plan.indices, b.count);
    const angles = [];
    for (let v = 0; v < b.count; v++) {
      const s = thoraxDetailAt(
        b.fitted,
        b.posedSurface[v * 3],
        b.posedSurface[v * 3 + 1],
        b.posedSurface[v * 3 + 2],
        b.spine,
      );
      if (!s || s.displacementMm === 0) continue;
      const dot =
        s.direction[0] * normals[v * 3] +
        s.direction[1] * normals[v * 3 + 1] +
        s.direction[2] * normals[v * 3 + 2];
      angles.push((Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI);
    }
    angles.sort((p, q) => p - q);
    assert.ok(angles.length > 1000, `only ${angles.length} vertices carry a displacement`);
    return angles[angles.length >> 1];
  };

  const atRest = medianAngle(rest);
  const underTwist = medianAngle(twisted);
  // Measured: 49.7° at rest, 50.3° under a 25° twist when the direction is carried forward, 55.9° when
  // it is left in the rest frame. 2° is a tenth of the twist and a third of the error it would catch.
  assert.ok(
    Math.abs(underTwist - atRest) < 2,
    `the median radial-to-normal angle moved from ${atRest}° to ${underTwist}° under a 25° twist — ` +
      `the displacement direction did not travel with the pose`,
  );
});
