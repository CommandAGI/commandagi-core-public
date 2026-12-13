// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE THORAX DETAIL CHANNEL, JUDGED FROM `rebuild()` — the entry the viewport calls.
//
// `model/makehuman/ribs.test.ts` proves the channel: the anatomy, the attenuation law, the mirror fold,
// the spine binding. What it cannot see is whether any of it reaches a document. Until this file existed
// it did not: `rebuild.ts` called `makeHumanRenderMesh(generated)` with no rib model and its `refine`
// closure went straight to `refineMakeHumanSurface`, so a document declaring `subdivision: 2` got a
// refined chest with nothing in it — the exact shape of the defect one layer up that
// `makeHumanSubdivisionRender.test.ts` was written for.
//
// Three claims, in the order they can fail:
//
//   1. A REST body rebuilt from a document carries the channel, and is byte-identical to the engine's
//      answer WITH the ribs and not to the engine's answer without them. The second half is the must-fail
//      control: on the pre-wiring code the rebuilt body IS the no-ribs surface, so that assertion fails.
//   2. A POSED body's relief travels with the torso. The failure being hunted is not "the ribs did not
//      follow" — it is relief that stays where the rest skeleton was while the skin walks off it, which
//      reads as ribs SLIDING UNDER SKIN and is worse than having none. A rigid pose makes that exactly
//      falsifiable: translate or rotate the whole body and the rendered buffer, relief included, must be
//      the rest buffer under the same rigid map, to a float32 ulp.
//   3. The heavy control still renders identically with the channel on. Nothing in the channel reads a
//      macro parameter; a heavy body's skin is 51.8 mm from the same fixed rib cage and `exp(−51.8/5.11)`
//      does the rest. That is the emergent property worth protecting, so it is asserted here too.

import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "@commandagi/3d-core/document";
import { setMakeHumanCorpus } from "@commandagi/3d-core/makehuman/corpus";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanBodyMesh,
  makeHumanRenderPositions,
  makeHumanRig,
  makeHumanSkinWeights,
  makeHumanThoraxSpine,
} from "@commandagi/3d-core/makehuman/feature";
import { bindThoraxSpine, displaceThorax, fitThoraxRibs } from "@commandagi/3d-core/makehuman/ribs";
import { refineMakeHumanSurface } from "@commandagi/3d-core/makehuman/subdivision";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "@commandagi/3d-core/makehuman/test-support";
import { normalizeSkinWeights } from "@commandagi/3d-core/makehuman/weights";
import {
  deform,
  mat4TransformPoint,
  posedSkinPositions,
  skinMatrices,
} from "@commandagi/3d-core/rig";
import { rebuild } from "./rebuild";

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

/** A kernel with no methods at all: reaching for OCC while building a body is a TypeError, not a pass. */
const KERNEL_FREE = { occ: {}, gcs: {} };

/** The lean runner §35 measured the channel on: 6.8 mm of chest wall, 0.72 mm of peak displacement. */
const LEAN = { gender: 0, muscle: 1, weight: 0 };
/** The must-fail control's body: 51.8 mm of chest wall over the SAME fixed rib cage. */
const HEAVY = { gender: 0, muscle: 0, weight: 1 };

function rebuiltBody(options) {
  const feature = createMakeHumanFeature({ id: "human-thorax", ...options });
  const base = newDocument("Human body");
  const result = rebuild(
    { ...base, features: { [feature.id]: feature }, order: [feature.id] },
    KERNEL_FREE,
  );
  assert.deepEqual(result.errors, {});
  assert.equal(result.meshBodies.length, 1);
  return { feature, body: result.meshBodies[0] };
}

/**
 * The set of vertex positions in a rendered buffer, as exact Float32 triples.
 *
 * Exact, because the atlas unwrap between the refined surface and the GPU buffer is a GATHER: it permutes
 * and duplicates vertices and copies their bits, so every rendered position appears bit-for-bit in the
 * surface it was gathered from. That makes "is this buffer a gather of that surface" a decidable question
 * without ever reconstructing the split map — and it is the question that separates "the rebuild ran the
 * channel" from "the rebuild ran something that looks like it".
 */
function positionKeys(positions, count = positions.length / 3) {
  const keys = new Set();
  for (let v = 0; v < count; v++)
    keys.add(`${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`);
  return keys;
}

function countIn(positions, keys) {
  let found = 0;
  for (let v = 0; v < positions.length / 3; v++)
    if (keys.has(`${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`)) found++;
  return found;
}

/** How far apart two surfaces of the same vertex order are, in millimetres. */
function maxDeviation(a, b) {
  assert.equal(a.length, b.length);
  let worst = 0;
  for (let v = 0; v < a.length / 3; v++) {
    const d = Math.hypot(
      a[v * 3] - b[v * 3],
      a[v * 3 + 1] - b[v * 3 + 1],
      a[v * 3 + 2] - b[v * 3 + 2],
    );
    if (d > worst) worst = d;
  }
  return worst;
}

/** The largest mirror residual, by NEAREST NEIGHBOUR — the same measure the render-path suite uses. */
function mirrorResidual(positions, count) {
  const cells = new Map();
  for (let v = 0; v < count; v++) {
    const key = `${Math.round(positions[v * 3 + 1])},${Math.round(positions[v * 3 + 2])}`;
    let bucket = cells.get(key);
    if (!bucket) cells.set(key, (bucket = []));
    bucket.push(v);
  }
  let worst = 0;
  for (let v = 0; v < count; v++) {
    let best = Infinity;
    const cy = Math.round(positions[v * 3 + 1]);
    const cz = Math.round(positions[v * 3 + 2]);
    for (let dy = -1; dy <= 1; dy++)
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = cells.get(`${cy + dy},${cz + dz}`);
        if (!bucket) continue;
        for (const u of bucket) {
          const d = Math.max(
            Math.abs(positions[v * 3] + positions[u * 3]),
            Math.abs(positions[v * 3 + 1] - positions[u * 3 + 1]),
            Math.abs(positions[v * 3 + 2] - positions[u * 3 + 2]),
          );
          if (d < best) best = d;
        }
      }
    if (best > worst) worst = best;
  }
  return worst;
}

test("A DOCUMENT WITH `subdivision: 2` GETS RIBS — and the no-ribs surface is what the old code shipped", () => {
  installFixtureCorpus();
  const { feature, body } = rebuiltBody({ params: LEAN, subdivision: 2 });
  const mesh = makeHumanBodyMesh(feature);

  // The two candidate surfaces, both from the engine, both at rest, in the engine's own vertex order.
  const withRibs = makeHumanRenderPositions(mesh, mesh.positions, thoraxRibs());
  const withoutRibs = makeHumanRenderPositions(mesh, mesh.positions);

  // They must be distinguishable at all, or nothing below means anything. §35 measures 0.722 mm of peak
  // displacement on this body; the bar here is an order of magnitude under it so a re-bake that moves the
  // amplitude does not fail this file, while an amplitude of zero does.
  const applied = displaceThorax(
    fitThoraxRibs(thoraxRibs(), new Map(mesh.joints.map((j) => [j.name, j.position]))),
    refineMakeHumanSurface(mesh.subdivision, mesh.positions, mesh.sourceVertex),
  );
  assert.ok(applied.applied > 5000, `the channel touched only ${applied.applied} vertices`);
  assert.ok(applied.maxMm > 0.05, `the channel's peak displacement is ${applied.maxMm} mm`);
  assert.ok(maxDeviation(withRibs, withoutRibs) > 0.05);

  // THE CLAIM: the rebuilt buffer is a gather of the surface WITH ribs.
  const ribbed = positionKeys(withRibs);
  const plain = positionKeys(withoutRibs);
  const rendered = body.positions.length / 3;
  assert.equal(
    countIn(body.positions, ribbed),
    rendered,
    "the rebuilt body holds vertices that are not in the engine's ribbed surface",
  );

  // THE MUST-FAIL CONTROL. Before the wire-up `rebuild.ts` called `makeHumanRenderMesh(generated)` with no
  // rib model, so its output WAS `withoutRibs` and this assertion would have found every vertex. The
  // displaced vertices are a few percent of the body, so the count is high either way — the assertion is
  // that it is not ALL of them, which is exactly the difference between the two versions of the file.
  const inPlain = countIn(body.positions, plain);
  assert.ok(
    inPlain < rendered,
    `every one of the ${rendered} rendered vertices is in the UNDISPLACED surface — the rebuild is ` +
      `still shipping the pre-wiring geometry`,
  );
  // And not by a rounding accident: the shortfall has to be the size of the displaced region.
  assert.ok(
    rendered - inPlain > 5000,
    `only ${rendered - inPlain} rendered vertices differ from the undisplaced surface`,
  );
});

test("REST IS IDENTITY through the wired path, WITH the channel on", () => {
  installFixtureCorpus();
  const { feature, body } = rebuiltBody({ params: LEAN, subdivision: 2 });
  const built = buildMakeHumanFeature(feature);
  const rig = makeHumanRig(built);
  const weights = makeHumanSkinWeights(built, rig);

  // M_i = P_i·(world·B_i)^-1 telescopes to I at an identity pose, for any armature over any mesh. So the
  // whole composition — skin the cage, refine, fit the rib cage, undo an identity pose on every query,
  // displace, gather through the atlas — has to land back on the array the rebuild uploaded.
  const posed = posedSkinPositions(
    body.refinement.cageRest,
    weights,
    skinMatrices(rig.armature),
    body.refinement.refine,
    rig.armature,
  );
  assert.equal(posed.length, body.positions.length);
  let worst = 0;
  for (let i = 0; i < posed.length; i++)
    worst = Math.max(
      worst,
      Math.abs(posed[i] - body.positions[i]) / Math.max(1, Math.abs(posed[i])),
    );
  assert.ok(worst < 1e-6, `rest pose drifted the rendered buffer by ${worst} relative`);
});

test("THE MIRROR SURVIVES THE CHANNEL at the render level, on the rendered buffer", () => {
  installFixtureCorpus();
  const { body } = rebuiltBody({ params: LEAN, subdivision: 2 });
  // Exactly 0, not "small". The channel folds every query through `|x|` and restores the sign at the end
  // precisely so this stays exact; `-a` is exact in IEEE, so a mirror pair's displacement vectors are
  // exact negations. A displacement taken along area-weighted vertex normals — which accumulate in
  // traversal order — would have spent this, and nothing else in the suite would have noticed.
  assert.equal(
    mirrorResidual(body.positions, body.positions.length / 3),
    0,
    "the thorax channel broke hm08's mirror on the rendered buffer",
  );
});

test("THE POSED BODY: a rigid pose carries the relief with it, exactly", () => {
  installFixtureCorpus();
  const { feature, body } = rebuiltBody({ params: LEAN, subdivision: 2 });
  const mesh = makeHumanBodyMesh(feature);
  const built = buildMakeHumanFeature(feature);
  const rig = makeHumanRig(built);
  const weights = makeHumanSkinWeights(built, rig);
  // The armature's root, found rather than assumed: hm08's rig lists `breast.L` first and `root` at 95.
  const rootBone = rig.armature.bones.find((b) => b.parent == null);
  assert.ok(rootBone, "the rig has no root bone");
  const root = rootBone.id;

  // A pose applied at the ROOT gives every bone the same skinning matrix — every other bone descends from
  // it and inherits the delta unchanged — so the body moves rigidly and the expected answer is known in
  // closed form: the rest buffer under that one matrix. That is what makes this decisive rather than
  // suggestive. A rib cage that stayed at rest would be queried a whole body-length away from the skin,
  // and at a 5.11 mm decay length `exp(−300/5.11)` is nothing at all, so the relief would not lag — it
  // would VANISH, and the rendered buffer would come back as the undisplaced surface under a rigid map.
  //
  // The map is read off the ROOT's own skinning matrix rather than written out by hand, because a `BonePose` delta acts in
  // the BONE's local frame: `{pos:[0,0,300]}` is 300 mm along the root's own axis, not the document's z,
  // and hand-writing the world map instead measures that misunderstanding rather than the rib cage.
  for (const [name, pose] of [
    ["a 300 mm translation", { pos: [0, 0, 300] }],
    ["a 25° rotation about x", { rot: [25, 0, 0] }],
  ]) {
    const matrices = skinMatrices(rig.armature, { [root]: pose });
    const reference = matrices[rig.armature.bones.indexOf(rootBone)];
    for (const m of matrices)
      for (let i = 0; i < 16; i++)
        assert.ok(
          Math.abs(m[i] - reference[i]) < 1e-9,
          `${name} did not reach every bone — entry ${i} differs from the root's`,
        );
    const map = (x, y, z) => mat4TransformPoint(reference, [x, y, z]);
    const posed = posedSkinPositions(
      body.refinement.cageRest,
      weights,
      matrices,
      body.refinement.refine,
      rig.armature,
    );
    let worst = 0;
    let travel = 0;
    for (let v = 0; v < posed.length / 3; v++) {
      const [x, y, z] = map(
        body.positions[v * 3],
        body.positions[v * 3 + 1],
        body.positions[v * 3 + 2],
      );
      worst = Math.max(
        worst,
        Math.hypot(posed[v * 3] - x, posed[v * 3 + 1] - y, posed[v * 3 + 2] - z),
      );
      travel = Math.max(
        travel,
        Math.hypot(
          posed[v * 3] - body.positions[v * 3],
          posed[v * 3 + 1] - body.positions[v * 3 + 1],
          posed[v * 3 + 2] - body.positions[v * 3 + 2],
        ),
      );
    }
    // Without this the test is vacuous: a pose that moves nothing cannot tell a rib cage that follows
    // from one that does not.
    assert.ok(travel > 100, `${name} only moved the body by ${travel} mm`);

    // THE SLIDING CONTROL, computed rather than asserted in prose: the rib cage left at rest while the
    // skin moves. `displaceThorax` with no pose IS that code — it is what the channel was before the
    // spine binding existed. Its answer must be FAR off the rigid map, or "worst < 1e-3" below would pass
    // for a body whose ribs never moved at all.
    const slid = Float32Array.from(
      displaceThorax(
        fitThoraxRibs(thoraxRibs(), new Map(mesh.joints.map((j) => [j.name, j.position]))),
        refineMakeHumanSurface(
          mesh.subdivision,
          deform(body.refinement.cageRest, weights, matrices),
          mesh.sourceVertex,
        ),
      ).positions,
    );
    const rigidEngineRest = makeHumanRenderPositions(mesh, mesh.positions, thoraxRibs());
    let slidWorst = 0;
    for (let v = 0; v < slid.length / 3; v++) {
      const [x, y, z] = map(
        rigidEngineRest[v * 3],
        rigidEngineRest[v * 3 + 1],
        rigidEngineRest[v * 3 + 2],
      );
      slidWorst = Math.max(
        slidWorst,
        Math.hypot(slid[v * 3] - x, slid[v * 3 + 1] - y, slid[v * 3 + 2] - z),
      );
    }
    assert.ok(
      slidWorst > 0.05,
      `${name}: a rest-anchored rib cage lands only ${slidWorst} mm off the rigid answer, so this test ` +
        `could not tell the two apart`,
    );
    // 1e-3 mm over a body that reaches 1,590 mm from the origin — about eight float32 ulps, which is the
    // budget a rigid map through Float32 buffers costs and nothing more.
    assert.ok(worst < 1e-3, `${name} left the rendered buffer ${worst} mm off the rigid answer`);
  }
});

test("THE POSED BODY: a spine extension binds the cage to the SPINE, not to where the spine used to be", () => {
  installFixtureCorpus();
  const { feature, body } = rebuiltBody({ params: LEAN, subdivision: 2 });
  const mesh = makeHumanBodyMesh(feature);
  const built = buildMakeHumanFeature(feature);
  const rig = makeHumanRig(built);
  const weights = makeHumanSkinWeights(built, rig);

  // 25° at `spine.3` — §37's own pose, and a non-rigid one: LBS blends across the chain, so there is no
  // closed form and the answer has to be compared against the two competing hypotheses instead.
  const bone = rig.armature.bones[rig.boneIndex.get("spine.3")].id;
  const matrices = skinMatrices(rig.armature, { [bone]: { rot: [25, 0, 0] } });
  const posedCage = deform(body.refinement.cageRest, weights, matrices);

  // Hypothesis A — the rib cage rides the spine. Hypothesis B — it stays at rest while the skin moves,
  // which is `displaceThorax` with no pose: byte-for-byte the pre-§37 code, and the sliding failure.
  const bound = makeHumanRenderPositions(
    mesh,
    posedCage,
    thoraxRibs(),
    bindThoraxSpine(makeHumanThoraxSpine(rig, matrices)),
  );
  const surface = refineMakeHumanSurface(mesh.subdivision, posedCage, mesh.sourceVertex);
  const unbound = Float32Array.from(
    displaceThorax(
      fitThoraxRibs(thoraxRibs(), new Map(mesh.joints.map((j) => [j.name, j.position]))),
      surface,
    ).positions,
  );

  // The two hypotheses must be far apart on this pose, or the test cannot tell them apart. 273 mm of chest
  // travel against a 5.11 mm decay length means the unbound field is essentially extinguished.
  assert.ok(
    maxDeviation(bound, unbound) > 0.05,
    `the bound and unbound answers differ by only ${maxDeviation(bound, unbound)} mm`,
  );

  const wired = posedSkinPositions(
    body.refinement.cageRest,
    weights,
    matrices,
    body.refinement.refine,
    rig.armature,
  );
  const boundKeys = positionKeys(bound);
  const unboundKeys = positionKeys(unbound);
  const rendered = wired.length / 3;
  assert.equal(
    countIn(wired, boundKeys),
    rendered,
    "the wired posed buffer holds vertices the SPINE-BOUND answer does not",
  );
  assert.ok(
    countIn(wired, unboundKeys) < rendered,
    "the wired posed buffer is entirely inside the UNBOUND answer — the rib cage stayed at rest",
  );
});

test("THE HEAVY CONTROL renders identically with the channel on — and nothing reads a macro parameter", () => {
  installFixtureCorpus();
  const heavy = makeHumanBodyMesh(createMakeHumanFeature({ params: HEAVY, subdivision: 2 }));
  const lean = makeHumanBodyMesh(createMakeHumanFeature({ params: LEAN, subdivision: 2 }));

  // The SAME call, the same rib model, the same refinement level — the only difference is the body, and
  // the only thing about the body the channel can see is how far its skin is from a rib cage anchored to
  // joints the weight axis leaves in place. There is no amplitude parameter to have set differently.
  const heavyOn = makeHumanRenderPositions(heavy, heavy.positions, thoraxRibs());
  const heavyOff = makeHumanRenderPositions(heavy, heavy.positions);
  const leanOn = makeHumanRenderPositions(lean, lean.positions, thoraxRibs());
  const leanOff = makeHumanRenderPositions(lean, lean.positions);

  const heavyMoved = maxDeviation(heavyOn, heavyOff);
  const leanMoved = maxDeviation(leanOn, leanOff);
  assert.ok(heavyMoved < 1e-3, `the heavy body moved ${heavyMoved} mm with the channel on`);
  // The lean body at the identical call is the reason the line above is a result and not a tautology.
  assert.ok(leanMoved > 100 * heavyMoved, `lean ${leanMoved} mm vs heavy ${heavyMoved} mm`);

  // And through `rebuild()`, where the corpus supplies the model and nothing else can: a heavy document
  // is a gather of the surface the channel never touched.
  installFixtureCorpus();
  const { body } = rebuiltBody({ params: HEAVY, subdivision: 2 });
  assert.equal(
    countIn(body.positions, positionKeys(heavyOn)),
    body.positions.length / 3,
    "the rebuilt heavy body is not the engine's answer",
  );
});
