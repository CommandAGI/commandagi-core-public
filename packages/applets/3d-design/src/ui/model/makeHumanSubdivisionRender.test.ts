// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE RENDER PATH FOR A SUBDIVIDED BODY, judged end to end rather than in the engine.
//
// `model/makehuman/subdivision.test.ts` already proves the refinement itself. What it CANNOT see is the
// half that was missing until this file existed: `rebuild.ts` uploaded `mesh.positions` — the CAGE — so a
// document declaring `subdivision: 2` built the plan, cached it and threw it away, and rendered 13,378
// quads while claiming 214,048. Every assertion here therefore starts at `rebuild()`, the same entry the
// viewport calls, and ends at the arrays that reach the GPU buffer.
//
// The two anchors are the ones that have already earned their keep on this mesh, re-asserted through the
// WHOLE path rather than the engine slice:
//
//   • EXACT MIRROR SYMMETRY. hm08 pairs all 19,158 vertices with residual 0 in double precision — a
//     property of MakeHuman's published data, not of this port. Between the refinement and the buffer sit
//     a UV-seam weld, two stencil applications, a Float32 narrowing, an atlas unwrap that splits vertices
//     again, and a gather through that split. An index bug in ANY of them breaks the mirror and nothing
//     else in this suite notices, because a permuted body still renders as a body.
//   • REST-POSE IDENTITY. M_i = P_i·(world·B_i)^-1 telescopes to I when every bone delta is identity, so
//     skinning the rest cage and refining it must reproduce the buffer the rebuild uploaded, to a float32
//     ulp. It caught a transposed affine inverse with a 313 mm residual that rendered perfectly at rest.
//     Asserted here against `posedSkinPositions` — the function the viewport's pose loop actually calls —
//     so it covers the composition and not a sequence retyped in a test.

import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "@commandagi/3d-core/document";
import { setMakeHumanCorpus } from "@commandagi/3d-core/makehuman/corpus";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanRig,
  makeHumanSkinWeights,
} from "@commandagi/3d-core/makehuman/feature";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "@commandagi/3d-core/makehuman/test-support";
import { normalizeSkinWeights } from "@commandagi/3d-core/makehuman/weights";
import { posedSkinPositions, skinMatrices } from "@commandagi/3d-core/rig";
import { rebuild } from "./rebuild";

/** The cage, and the two refinements of it. External arithmetic: F' = 4F at every step. */
const CAGE_QUADS = 13378;
const CAGE_SPLIT_VERTICES = 14517;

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

function rebuiltBody(options) {
  const feature = createMakeHumanFeature({ id: "human-render", ...options });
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
 * The largest mirror residual, found by NEAREST NEIGHBOUR rather than by an index map.
 *
 * Same measure `subdivision.test.ts` uses, and by nearest neighbour for the same reason: a residual of 0
 * under a pairing derived from exact position hashing would be circular, since the hash only pairs points
 * that already agree bit for bit and silently drops every point it fails to pair. Here that matters even
 * more than it does in the engine, because the atlas unwrap DUPLICATES boundary vertices — an index map
 * built on the refined surface would not even span the array being checked.
 */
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

test("a document declaring `subdivision` RENDERS the refinement — the plan is no longer built and dropped", () => {
  installFixtureCorpus();

  const cage = rebuiltBody({ params: { gender: 0 } }).body;
  assert.equal(cage.indices.length, CAGE_QUADS * 6);
  assert.equal(cage.positions.length / 3, cage.normals.length / 3);
  // An unrefined body renders the very array its weights index, so there is nothing in between to carry.
  assert.equal(cage.refinement, undefined);

  let previousTriangles = cage.indices.length / 3;
  for (const level of [1, 2]) {
    const refined = rebuiltBody({ params: { gender: 0 }, subdivision: level }).body;
    // F' = 4F — the counting identity of one Catmull-Clark step, asserted on what reached the buffer.
    // THIS IS THE DEFECT'S OWN ASSERTION: before the wire-up both levels reported 26,756, because the
    // cage was uploaded whatever the document declared.
    assert.equal(
      refined.indices.length / 3,
      previousTriangles * 4,
      `level ${level} triangle count`,
    );
    previousTriangles = refined.indices.length / 3;

    // The atlas unwrap splits vertices at chart boundaries, so the render count is a FLOOR over the
    // refined surface's own vertex count rather than equal to it — the same shape `makeHumanRebuild.test`
    // asserts for the cage. It must still be far above the cage.
    assert.ok(
      refined.positions.length / 3 > CAGE_SPLIT_VERTICES * 3,
      `level ${level} rendered only ${refined.positions.length / 3} vertices`,
    );
    assert.equal(refined.positions.length, refined.normals.length);
    assert.equal(refined.uv.length, (refined.positions.length / 3) * 2);
    assert.equal(refined.sourceUv.length, (refined.positions.length / 3) * 2);

    // And the cage came with it, at cage resolution, because that is what a pose deforms.
    assert.ok(refined.refinement, `level ${level} carries no refinement`);
    assert.equal(refined.refinement.cageRest.length / 3, CAGE_SPLIT_VERTICES);
  }
});

test("THE MIRROR SURVIVES THE WHOLE RENDER PATH — weld, refine, narrow, unwrap, gather", () => {
  installFixtureCorpus();
  for (const level of [0, 1]) {
    const { body } = rebuiltBody({ params: { gender: 0 }, subdivision: level });
    assert.equal(
      mirrorResidual(body.positions, body.positions.length / 3),
      0,
      `level ${level} broke the mirror on the rendered buffer`,
    );
  }
});

test("MUST-FAIL CONTROL: one displaced vertex is visible to the mirror measure on the rendered buffer", () => {
  installFixtureCorpus();
  const { body } = rebuiltBody({ params: { gender: 0 }, subdivision: 1 });
  // Without this the "residual is 0" above could mean the measure never looked — an empty array, a
  // short-circuit, a count of zero all read as a pass. A tenth of a millimetre on ONE of 63,288 rendered
  // vertices is the smallest defect the anchor claims to catch, and it is far below the ~1 mm an index
  // bug lands at.
  const damaged = new Float32Array(body.positions);
  damaged[7 * 3] += 0.1;
  const residual = mirrorResidual(damaged, damaged.length / 3);
  assert.ok(residual >= 0.05, `a displaced vertex moved the residual only to ${residual} mm`);
});

test("REST IS IDENTITY through the WIRED path — skin the cage, refine, and land on the uploaded buffer", () => {
  installFixtureCorpus();
  const { feature, body } = rebuiltBody({ params: { gender: 0 }, subdivision: 1 });
  assert.ok(
    body.refinement,
    "the feature declared a level but the rebuilt body carries no refinement",
  );

  // The rig and the shipped weights, rebuilt independently of `rebuild()` from the same parameters.
  const built = buildMakeHumanFeature(feature);
  const rig = makeHumanRig(built);
  const weights = makeHumanSkinWeights(built, rig);
  assert.equal(weights.boneIndex.length / weights.influences, CAGE_SPLIT_VERTICES);

  // Structural: with every bone delta at identity, M_i = P_i·(world·B_i)^-1 telescopes to I.
  const matrices = skinMatrices(rig.armature);
  for (const m of matrices)
    for (let i = 0; i < 16; i++)
      assert.ok(Math.abs(m[i] - (i % 5 === 0 ? 1 : 0)) < 1e-9, `rest matrix entry ${i} = ${m[i]}`);

  // EXACTLY what `Viewport`'s pose loop runs, on exactly the objects the rebuild handed it — including
  // the ARMATURE, which is how the thorax detail channel is told what the skeleton did. Passing it at an
  // identity pose is the sharper test: the channel binds, undoes a pose that is the identity, and must
  // land back on the array the rest rebuild produced.
  const posed = posedSkinPositions(
    body.refinement.cageRest,
    weights,
    matrices,
    body.refinement.refine,
    rig.armature,
  );
  // The pose must land in the RENDER buffer, not the cage — a refinement that was skipped would produce
  // 14,517 vertices here and `set()` would silently fill only the head of the attribute.
  assert.equal(posed.length, body.positions.length);
  assert.notEqual(posed.length, body.refinement.cageRest.length);

  let worst = 0;
  for (let i = 0; i < posed.length; i++)
    worst = Math.max(
      worst,
      Math.abs(posed[i] - body.positions[i]) / Math.max(1, Math.abs(posed[i])),
    );
  // RELATIVE, because `deform` returns float32 and a body vertex reaches ~1,590 mm where one float32 ulp
  // is already 1e-4 — the same allowance the engine suite makes for the unrefined path.
  assert.ok(worst < 1e-6, `rest pose drifted the rendered buffer by ${worst} relative`);
});

test("and a bent bone MOVES the rendered buffer, so the identity above is not vacuous", () => {
  installFixtureCorpus();
  const { feature, body } = rebuiltBody({ params: { gender: 0 }, subdivision: 1 });
  const built = buildMakeHumanFeature(feature);
  const rig = makeHumanRig(built);
  const weights = makeHumanSkinWeights(built, rig);

  const forearm = rig.armature.bones[rig.boneIndex.get("forearm.L")].id;
  const bent = posedSkinPositions(
    body.refinement.cageRest,
    weights,
    skinMatrices(rig.armature, { [forearm]: { rot: [0, 0, 55] } }),
    body.refinement.refine,
    rig.armature,
  );
  let moved = 0;
  for (let v = 0; v < bent.length / 3; v++) {
    const d = Math.hypot(
      bent[v * 3] - body.positions[v * 3],
      bent[v * 3 + 1] - body.positions[v * 3 + 1],
      bent[v * 3 + 2] - body.positions[v * 3 + 2],
    );
    if (d > 1) moved++;
  }
  assert.ok(moved > 1500, `only ${moved} rendered vertices followed the forearm`);
});

test("the unwrap cache holds the ATLAS, not the geometry — a morphed body actually changes shape", () => {
  installFixtureCorpus();
  // A LIVE DEFECT, not a hypothetical. `meshBodyDataFrom` keys its cache on
  // `feature:vertexCount:indexCount`, none of which a macro slider changes, and it used to return the
  // CACHED `uw.positions` — so the second rebuild of the same feature handed back the first body's
  // geometry and the viewport stopped moving. Both bodies are built here through the same feature id, in
  // that order, which is the only way to reach it.
  const female = rebuiltBody({ params: { gender: 0 } }).body;
  const femalePositions = new Float32Array(female.positions);
  const male = rebuiltBody({ params: { gender: 1 } }).body;

  assert.equal(male.positions.length, femalePositions.length, "the two bodies share a topology");
  let worst = 0;
  for (let i = 0; i < male.positions.length; i++)
    worst = Math.max(worst, Math.abs(male.positions[i] - femalePositions[i]));
  // The gender axis is the widest macro separation there is — MakeHuman ships the two ends as separate
  // `.target` files and they differ by whole centimetres of stature and shoulder width. Ten millimetres
  // is a floor far under that and far over any float32 noise; a stale cache would report exactly 0.
  assert.ok(worst > 10, `the whole gender axis moved the rendered body by ${worst} mm`);

  // The atlas itself must NOT move with it: a paint atlas that re-packed on every slider drag would
  // slide the painting across the body. Same charts, same UVs, same split.
  assert.deepEqual(Array.from(male.uv), Array.from(female.uv));
});
