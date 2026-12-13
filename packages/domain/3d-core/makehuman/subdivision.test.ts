// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// SUBDIVISION OF THE BODY, judged against things that are not this code.
//
// Four of the assertions here are EXTERNAL MATHEMATICS rather than recorded output, which is the only
// kind that can fail for a reason worth knowing:
//
//   1. A closed orientable surface of genus 0 has Euler characteristic 2, and Catmull-Clark preserves it
//      exactly — V' = V+F+E, E' = 2E+4F, F' = 4F, so V'−E'+F' = V−E+F. Index bugs in the refined face
//      assembly change it; nothing else in this file would notice.
//   2. Every Catmull-Clark rule is a NON-NEGATIVE AFFINE COMBINATION of the cage, so each stencil row
//      sums to 1 with no negative weight. That gives affine invariance and the convex-hull property, and
//      both are checked geometrically as well as on the weights.
//   3. hm08 is EXACTLY mirror-symmetric — 19,158 vertices pairing with residual 0 in double precision,
//      a property of MakeHuman's published data, not of this port. A correct refinement of an exactly
//      symmetric cage is exactly symmetric. The must-fail control is real and lives in the tree:
//      `model/subdiv.ts`'s `catmullClarkStep` computes the SAME operator by a different route and, because
//      it accumulates in mesh-traversal order, leaves a nonzero residual on this very cage.
//   4. Rest-pose-is-identity: M_i = P_i·(world·B_i)^-1 telescopes to I when every bone delta is identity,
//      for any armature over any mesh. It caught a transposed affine inverse with a 313 mm residual this
//      session — a bug that renders perfectly at rest and only explodes when posed — so the subdivided
//      path asserts it too.
//
// And one measurement that is the actual point of the exercise: refinement is a LOW-PASS FILTER, so it
// cannot create relief. The last test measures that at a fixed spatial scale, with the FACE as a positive
// control — the region of the same mesh where relief demonstrably exists.

import { test } from "node:test";
import assert from "node:assert/strict";

import { deform, skinMatrices } from "../rig";
import { catmullClarkStep } from "../subdiv";
import { setMakeHumanCorpus } from "./corpus";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanBodyMesh,
  makeHumanRenderMesh,
  makeHumanRig,
  makeHumanSkinWeights,
  makeHumanSubdivisionLevel,
} from "./feature";
import {
  MAX_SUBDIVISION_LEVEL,
  bodyCagePositions,
  bodyCageQuads,
  makeHumanSubdivisionPlan,
  refineCage,
  refineMakeHumanSurface,
  refinedCageQuads,
} from "./subdivision";
import { buildBodySurface } from "./surface";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "./test-support";
import { normalizeSkinWeights } from "./weights";

const CAGE_VERTICES = 13380;
const CAGE_QUADS = 13378;
const SPLIT_VERTICES = 14517;

/**
 * The sampling bar, in millimetres.
 *
 * Adult intercostal space width measures 19.7 ± 3.7, 18.3 ± 3.4 and 17.4 ± 4.0 mm at three thoracic
 * locations over 466 patients (AJR, sonographic vs CT). A groove of that width needs two interior samples
 * to have a floor rather than a single aliased dip — three intervals across ~19 mm, so about 6 mm. That
 * number is published anatomy divided by Nyquist, not anything measured on this mesh.
 */
const INTERCOSTAL_SAMPLING_MM = 6;

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

/** V, E, F, Euler characteristic, boundary and non-manifold edge counts of a quad corner list. */
function topology(corners, vertexCount) {
  const seen = new Map();
  for (let f = 0; f < corners.length / 4; f++)
    for (let k = 0; k < 4; k++) {
      const a = corners[f * 4 + k];
      const b = corners[f * 4 + ((k + 1) & 3)];
      const key = Math.min(a, b) * 0x40000000 + Math.max(a, b);
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  let boundary = 0;
  let nonManifold = 0;
  for (const count of seen.values()) {
    if (count === 1) boundary++;
    else if (count > 2) nonManifold++;
  }
  return {
    V: vertexCount,
    E: seen.size,
    F: corners.length / 4,
    chi: vertexCount - seen.size + corners.length / 4,
    boundary,
    nonManifold,
  };
}

/** Quantiles of the quad edge lengths over the vertices a predicate accepts. */
function edgeLengths(positions, corners, accept) {
  const lengths = [];
  for (let f = 0; f < corners.length / 4; f++)
    for (let k = 0; k < 4; k++) {
      const a = corners[f * 4 + k];
      const b = corners[f * 4 + ((k + 1) & 3)];
      if (accept && !(accept(positions, a) && accept(positions, b))) continue;
      lengths.push(
        Math.hypot(
          positions[a * 3] - positions[b * 3],
          positions[a * 3 + 1] - positions[b * 3 + 1],
          positions[a * 3 + 2] - positions[b * 3 + 2],
        ),
      );
    }
  lengths.sort((x, y) => x - y);
  const at = (q) => lengths[Math.min(lengths.length - 1, Math.floor(q * lengths.length))];
  return { count: lengths.length, median: at(0.5), p90: at(0.9) };
}

/**
 * The largest mirror residual, found by nearest neighbour rather than by an index map.
 *
 * By nearest neighbour ON PURPOSE: a residual of 0 under a pairing derived from exact position hashing
 * would be circular — the hash only pairs points that already agree bit for bit, and every point it fails
 * to pair silently drops out. Searching for each point's best partner reports what is actually there,
 * including the case where a vertex has drifted so far that it has no partner at all.
 */
function mirrorResidual(positions, count) {
  const cells = new Map();
  const cellKey = (y, z) => `${Math.round(y)},${Math.round(z)}`;
  for (let v = 0; v < count; v++) {
    const key = cellKey(positions[v * 3 + 1], positions[v * 3 + 2]);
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

test("the body cage is a closed all-quad sphere — the premise every rule here rests on", () => {
  const base = baseMesh();
  const cage = topology(bodyCageQuads(base), base.bodyVertexCount);
  assert.equal(cage.V, CAGE_VERTICES);
  assert.equal(cage.F, CAGE_QUADS);
  assert.equal(cage.boundary, 0);
  assert.equal(cage.nonManifold, 0);
  // Genus 0, closed, orientable ⇒ χ = 2. External topology, not a recorded number.
  assert.equal(cage.chi, 2);
  // E = 2F for a closed quad mesh (4F half-edges, each edge shared by two faces).
  assert.equal(cage.E, 2 * cage.F);
});

test("Catmull-Clark preserves the Euler characteristic and quadruples the faces", () => {
  const base = baseMesh();
  const plan = makeHumanSubdivisionPlan(base, MAX_SUBDIVISION_LEVEL);
  let previous = topology(bodyCageQuads(base), base.bodyVertexCount);
  for (let level = 1; level <= MAX_SUBDIVISION_LEVEL; level++) {
    const refined = topology(refinedCageQuads(base, level), plan.steps[level - 1].outCount);
    // V' = V + F + E, E' = 2E + 4F, F' = 4F — the counting identities of one refinement step.
    assert.equal(refined.V, previous.V + previous.F + previous.E, `level ${level} vertices`);
    assert.equal(refined.E, 2 * previous.E + 4 * previous.F, `level ${level} edges`);
    assert.equal(refined.F, 4 * previous.F, `level ${level} faces`);
    assert.equal(refined.chi, 2, `level ${level} Euler characteristic`);
    assert.equal(refined.boundary, 0);
    assert.equal(refined.nonManifold, 0);
    previous = refined;
  }
  // The concrete counts that follow: 13,378 → 53,512 → 214,048 quads.
  assert.equal(previous.F, 214048);
  assert.equal(previous.V, 214050);
});

test("every stencil row is a non-negative partition of unity, so the refined body stays in the cage's hull", () => {
  const base = baseMesh();
  const plan = makeHumanSubdivisionPlan(base, MAX_SUBDIVISION_LEVEL);
  for (let s = 0; s < plan.steps.length; s++) {
    const step = plan.steps[s];
    let worstSum = 0;
    let minWeight = Infinity;
    for (let i = 0; i < step.outCount; i++) {
      let sum = 0;
      for (let p = step.offsets[i]; p < step.offsets[i + 1]; p++) {
        sum += step.weight[p];
        if (step.weight[p] < minWeight) minWeight = step.weight[p];
      }
      worstSum = Math.max(worstSum, Math.abs(sum - 1));
    }
    // Affine invariance needs Σw = 1; the convex-hull property needs every w ≥ 0. Both are properties of
    // the Catmull-Clark rules, so they are assertions about whether the rules were transcribed correctly.
    assert.ok(worstSum <= 4 * Number.EPSILON, `step ${s} worst |Σw − 1| = ${worstSum}`);
    assert.ok(minWeight > 0, `step ${s} has a negative or zero weight (${minWeight})`);
  }

  installFixtureCorpus();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  const refined = refineCage(plan, cage);
  const bounds = (values, count) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < count; v++)
      for (let c = 0; c < 3; c++) {
        const x = values[v * 3 + c];
        if (x < lo[c]) lo[c] = x;
        if (x > hi[c]) hi[c] = x;
      }
    return { lo, hi };
  };
  const cageBounds = bounds(cage, base.bodyVertexCount);
  const refinedBounds = bounds(refined, plan.steps[plan.steps.length - 1].outCount);
  for (let c = 0; c < 3; c++) {
    assert.ok(refinedBounds.lo[c] >= cageBounds.lo[c], `refined min ${c} escaped the cage`);
    assert.ok(refinedBounds.hi[c] <= cageBounds.hi[c], `refined max ${c} escaped the cage`);
  }
  // It must SHRINK, not merely stay inside: an identity map would also pass the containment check.
  assert.ok(refinedBounds.hi[1] < cageBounds.hi[1], "refinement did not smooth the crown of the head");
});

test("refinement is affine-invariant — rotate and translate the cage, or the refined body, same answer", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const plan = makeHumanSubdivisionPlan(base, 1);
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);

  // A rotation with irrational-looking entries: an axis-aligned 90° turn would be exact in floating point
  // and would let a transposed matrix through.
  const a = 0.7;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const map = (x, y, z) => [cos * x - sin * z + 11.5, y - 3.25, sin * x + cos * z + 7.125];

  const moved = new Float64Array(cage.length);
  for (let v = 0; v < cage.length / 3; v++) {
    const [x, y, z] = map(cage[v * 3], cage[v * 3 + 1], cage[v * 3 + 2]);
    moved[v * 3] = x;
    moved[v * 3 + 1] = y;
    moved[v * 3 + 2] = z;
  }
  const refinedThenMoved = refineCage(plan, cage);
  const movedThenRefined = refineCage(plan, moved);
  let worst = 0;
  for (let v = 0; v < plan.steps[0].outCount; v++) {
    const [x, y, z] = map(
      refinedThenMoved[v * 3],
      refinedThenMoved[v * 3 + 1],
      refinedThenMoved[v * 3 + 2],
    );
    worst = Math.max(
      worst,
      Math.abs(x - movedThenRefined[v * 3]),
      Math.abs(y - movedThenRefined[v * 3 + 1]),
      Math.abs(z - movedThenRefined[v * 3 + 2]),
    );
  }
  // Not exact: the two sides round differently. Nanometres on a body a metre and a half tall is the
  // arithmetic agreeing; a transcription error in the rules lands at millimetres.
  assert.ok(worst < 1e-8, `affine invariance residual ${worst} mm`);
});

test("the stencil computes the SAME operator as model/subdiv.ts, derived a different way", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const plan = makeHumanSubdivisionPlan(base, 1);
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  const corners = bodyCageQuads(base);

  // `subdiv.ts` walks the mesh and averages neighbours directly; this module precomputes weights and
  // applies them as a sparse matrix. Agreeing to within an ulp is what says the weights are right —
  // a rule transcribed wrongly would disagree by millimetres, not by 1e-13.
  const reference = catmullClarkStep({
    points: Array.from({ length: base.bodyVertexCount }, (_, v) => [
      cage[v * 3],
      cage[v * 3 + 1],
      cage[v * 3 + 2],
    ]),
    faces: Array.from({ length: corners.length / 4 }, (_, f) => [
      corners[f * 4],
      corners[f * 4 + 1],
      corners[f * 4 + 2],
      corners[f * 4 + 3],
    ]),
  });
  const refined = refineCage(plan, cage);
  assert.equal(reference.points.length, plan.steps[0].outCount);
  let worst = 0;
  for (let v = 0; v < reference.points.length; v++)
    for (let c = 0; c < 3; c++)
      worst = Math.max(worst, Math.abs(reference.points[v][c] - refined[v * 3 + c]));
  assert.ok(worst < 1e-9, `the two implementations differ by ${worst} mm`);
});

test("THE ANCHOR: a refined body is mirror-symmetric to the last bit, at every level", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  assert.equal(mirrorResidual(cage, base.bodyVertexCount), 0, "the cage itself");

  for (let level = 1; level <= MAX_SUBDIVISION_LEVEL; level++) {
    const plan = makeHumanSubdivisionPlan(base, level);
    const refined = refineCage(plan, cage);
    assert.equal(
      mirrorResidual(refined, plan.steps[level - 1].outCount),
      0,
      `level ${level} broke the mirror`,
    );
  }
});

test("MUST-FAIL CONTROL: traversal-order accumulation breaks the anchor on this same cage", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  const corners = bodyCageQuads(base);

  // `model/subdiv.ts`'s `catmullClarkStep` is the same operator (asserted above) summed in the order the
  // mesh happens to be walked. A vertex and its mirror meet their neighbours in different orders, and
  // floating-point addition is not associative, so the result is symmetric only to within an ulp. If this
  // test ever passes with a residual of 0, the ordering in `refineWeldedPositions` has stopped being the
  // thing that buys the anchor and the anchor has quietly become decoration.
  const reference = catmullClarkStep({
    points: Array.from({ length: base.bodyVertexCount }, (_, v) => [
      cage[v * 3],
      cage[v * 3 + 1],
      cage[v * 3 + 2],
    ]),
    faces: Array.from({ length: corners.length / 4 }, (_, f) => [
      corners[f * 4],
      corners[f * 4 + 1],
      corners[f * 4 + 2],
      corners[f * 4 + 3],
    ]),
  });
  const flat = new Float64Array(reference.points.length * 3);
  for (let v = 0; v < reference.points.length; v++)
    for (let c = 0; c < 3; c++) flat[v * 3 + c] = reference.points[v][c];
  const residual = mirrorResidual(flat, reference.points.length);
  assert.ok(residual > 0, "the unordered sum came out exactly symmetric — the control is vacuous");
  // And it is small, which is the point: this is an accumulation artefact and not a real defect. A real
  // index or unpacking bug lands at millimetres, which is why the anchor is worth keeping at exactly 0.
  assert.ok(residual < 1e-9, `residual ${residual} mm is too large to be an accumulation artefact`);
});

test("THE NUMBER THIS WAS BUILT FOR: level 2 reaches the intercostal sampling bar and level 1 does not", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  const joints = new Map(body.joints.map((j) => [j.name, j.position]));

  // The anterior thorax, bounded below by spine-3 and above by the left clavicle — the body's OWN joint
  // centroids, so the band follows the body instead of being a constant that only fits one stature.
  const low = joints.get("spine-3")[1];
  const high = joints.get("l-clavicle")[1];
  assert.ok(high > low, "the thoracic band is inverted");
  const inThorax = (p, v) =>
    p[v * 3 + 1] > low &&
    p[v * 3 + 1] < high &&
    p[v * 3 + 2] > 40 &&
    Math.abs(p[v * 3]) < 180;

  const l0 = edgeLengths(cage, bodyCageQuads(base), inThorax);
  const l1 = edgeLengths(refineCage(makeHumanSubdivisionPlan(base, 1), cage), refinedCageQuads(base, 1), inThorax);
  const l2 = edgeLengths(refineCage(makeHumanSubdivisionPlan(base, 2), cage), refinedCageQuads(base, 2), inThorax);

  // The starting point: the coarsest region of the mesh, and the one the request is about.
  assert.ok(l0.median > 2 * INTERCOSTAL_SAMPLING_MM, `cage thorax median ${l0.median} mm`);

  // THE CORRECTION. The decision note says one refinement takes the chest to "~7.3 mm, crossing the
  // intercostal threshold". It does reach ~7.4 mm and that does NOT cross 6 mm — halving a 2.5×
  // under-sampling was never going to. Asserted rather than written down, so the claim cannot drift back.
  assert.ok(
    l1.median > INTERCOSTAL_SAMPLING_MM,
    `level 1 thorax median ${l1.median} mm is already under the bar — re-check the note's correction`,
  );

  // Level 2 clears it on the MEDIAN and on the p90, so the whole region is resolved and not just half.
  assert.ok(l2.median < INTERCOSTAL_SAMPLING_MM, `level 2 thorax median ${l2.median} mm`);
  assert.ok(l2.p90 < INTERCOSTAL_SAMPLING_MM, `level 2 thorax p90 ${l2.p90} mm`);

  // Each level halves the edge, to within the sampling of the region.
  assert.ok(Math.abs(l0.median / l1.median - 2) < 0.05, `${l0.median} → ${l1.median}`);
  assert.ok(Math.abs(l1.median / l2.median - 2) < 0.05, `${l1.median} → ${l2.median}`);
});

test("the plan's UV-seam split is the same split surface.ts produces, and refined UVs stay in the atlas", () => {
  const base = baseMesh();
  const surface = buildBodySurface(base, base.positions);
  const plan = makeHumanSubdivisionPlan(base, 1);

  assert.equal(surface.sourceVertex.length, SPLIT_VERTICES);
  assert.equal(plan.surfaceVertexCount, SPLIT_VERTICES);
  // Two independent derivations of "which (vertex, uv) pairs exist and in what order" agreeing.
  assert.deepEqual(Array.from(plan.cageWeld), Array.from(surface.sourceVertex));

  // Linear UV refinement is a convex combination of the cage's own texture coordinates, so it cannot
  // leave their range. Catmull-Clark UVs would overshoot at an island border and pull texels off the map.
  let cageLo = Infinity;
  let cageHi = -Infinity;
  for (const u of base.uvs) {
    if (u < cageLo) cageLo = u;
    if (u > cageHi) cageHi = u;
  }
  for (const u of plan.uvs) {
    assert.ok(u >= cageLo && u <= cageHi, `refined uv ${u} left [${cageLo}, ${cageHi}]`);
  }
  assert.equal(plan.uvs.length / 2, plan.vertexCount);
  assert.equal(plan.indices.length, plan.quadCount * 6);
});

test("REST IS IDENTITY through the subdivided path — skin the cage, then refine", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const feature = createMakeHumanFeature({ params: { gender: 0 }, subdivision: 1 });
  const body = buildMakeHumanFeature(feature);
  const rig = makeHumanRig(body);
  const skin = makeHumanSkinWeights(body, rig);
  const mesh = makeHumanBodyMesh(feature);
  assert.ok(mesh.subdivision, "the feature declared a level but the mesh carries no plan");

  // Structural: with every bone delta at identity, M_i = P_i·(world·B_i)^-1 telescopes to I. So the
  // deformed cage IS the cage, and the surface refined from it is the surface refined from the rest.
  const matrices = skinMatrices(rig.armature);
  for (const m of matrices)
    for (let i = 0; i < 16; i++)
      assert.ok(Math.abs(m[i] - (i % 5 === 0 ? 1 : 0)) < 1e-9, `rest matrix entry ${i} = ${m[i]}`);

  const rest = Float64Array.from(body.surface.positions);
  const posedCage = deform(rest, skin, matrices);
  const fromRest = refineMakeHumanSurface(mesh.subdivision, rest, mesh.sourceVertex);
  const fromPosed = refineMakeHumanSurface(mesh.subdivision, posedCage, mesh.sourceVertex);
  assert.equal(fromRest.length, mesh.subdivision.vertexCount * 3);
  let worst = 0;
  for (let i = 0; i < fromRest.length; i++)
    worst = Math.max(worst, Math.abs(fromRest[i] - fromPosed[i]) / Math.max(1, Math.abs(fromRest[i])));
  // RELATIVE, because `deform` returns float32 and a body vertex reaches ~1,590 mm where one float32 ulp
  // is already 1e-4. This is the same allowance `skeleton.test.ts` makes for the unrefined path.
  assert.ok(worst < 1e-6, `rest-pose refinement drifted by ${worst} relative`);

  // And posing a bone must actually move the refined surface — otherwise the assertion above is vacuous.
  const forearm = rig.armature.bones[rig.boneIndex.get("forearm.L")].id;
  const bent = deform(rest, skin, skinMatrices(rig.armature, { [forearm]: { rot: [0, 0, 55] } }));
  const refinedBent = refineMakeHumanSurface(mesh.subdivision, bent, mesh.sourceVertex);
  let moved = 0;
  for (let v = 0; v < mesh.subdivision.vertexCount; v++) {
    const d = Math.hypot(
      refinedBent[v * 3] - fromRest[v * 3],
      refinedBent[v * 3 + 1] - fromRest[v * 3 + 1],
      refinedBent[v * 3 + 2] - fromRest[v * 3 + 2],
    );
    if (d > 1) moved++;
  }
  assert.ok(moved > 400, `only ${moved} refined vertices followed the forearm`);
});

test("a UV seam posed as two separate points is refused, not averaged", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const plan = makeHumanSubdivisionPlan(base, 1);
  const surface = buildBodySurface(base, base.positions);
  const positions = Float64Array.from(surface.positions);

  // The honest case first: the split copies of one welded vertex carry identical coordinates, so this
  // refines without complaint.
  assert.ok(refineMakeHumanSurface(plan, positions, surface.sourceVertex).length > 0);

  // MUST-FAIL CONTROL. Find a vertex with two split copies and move one of them by a tenth of a
  // millimetre. A refinement that silently picked the first copy would tear the surface along every seam
  // and still render plausibly from the front.
  const seen = new Map();
  let victim = -1;
  for (let s = 0; s < surface.sourceVertex.length; s++) {
    const v = surface.sourceVertex[s];
    if (seen.has(v)) {
      victim = s;
      break;
    }
    seen.set(v, s);
  }
  assert.ok(victim >= 0, "no UV seam in a mesh that has 1,137 split vertices");
  positions[victim * 3] += 0.1;
  assert.throws(
    () => refineMakeHumanSurface(plan, positions, surface.sourceVertex),
    /split copies of cage vertex .* disagree/,
  );
});

test("subdivision is OFF by default and a level that is not a level throws", () => {
  installFixtureCorpus();
  const plain = createMakeHumanFeature();
  assert.equal(plain.subdivision, undefined);
  assert.equal(makeHumanSubdivisionLevel(plain), 0);
  const mesh = makeHumanBodyMesh(plain);
  assert.equal(mesh.subdivision, undefined);
  assert.equal(mesh.positions.length / 3, SPLIT_VERTICES);
  // The render mesh of an unrefined body is the body — no branch at the call site.
  assert.equal(makeHumanRenderMesh(mesh).positions, mesh.positions);

  assert.equal(createMakeHumanFeature({ subdivision: 2 }).subdivision, 2);
  for (const bad of [1.5, -1, MAX_SUBDIVISION_LEVEL + 1, Number.NaN])
    assert.throws(() => createMakeHumanFeature({ subdivision: bad }), /subdivision must be an integer/);
  assert.throws(() => makeHumanSubdivisionPlan(baseMesh(), 0), /level 0 means no plan/);
});

test("the render mesh is the refined surface, and it is the shape of a body", () => {
  installFixtureCorpus();
  const mesh = makeHumanBodyMesh(createMakeHumanFeature({ params: { gender: 0 }, subdivision: 1 }));
  const render = makeHumanRenderMesh(mesh);
  assert.equal(render.positions.length / 3, mesh.subdivision.vertexCount);
  assert.equal(render.sourceUv.length / 2, mesh.subdivision.vertexCount);
  assert.equal(render.indices.length, mesh.subdivision.quadCount * 6);
  assert.equal(render.normals.length, render.positions.length);
  for (let i = 0; i < render.normals.length; i += 3) {
    const n = Math.hypot(render.normals[i], render.normals[i + 1], render.normals[i + 2]);
    assert.ok(Math.abs(n - 1) < 1e-5, `normal ${i / 3} has length ${n}`);
  }
});

/**
 * Fixed-SCALE relief: |(p − mean of every surface point within r of p) · n|, in millimetres.
 *
 * The scale is fixed in SPACE, not in mesh neighbours, and that is the whole reason this measurement can
 * compare two resolutions at all. A one-ring residual shrinks whenever you refine, because the ring
 * shrinks — it would report "subdivision destroyed the detail" for a surface that did not change shape.
 * A ball of radius r asks the same question of every mesh: how far does the surface depart from its own
 * local average over ten millimetres, which is half an intercostal pitch.
 */
function reliefAtScale(positions, corners, count, accept, radius) {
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
  for (let v = 0; v < count; v++) {
    const len = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]) || 1;
    normals[v * 3] /= len;
    normals[v * 3 + 1] /= len;
    normals[v * 3 + 2] /= len;
  }
  const grid = new Map();
  const cell = (x, y, z) => `${Math.floor(x / radius)},${Math.floor(y / radius)},${Math.floor(z / radius)}`;
  for (let v = 0; v < count; v++) {
    const key = cell(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    let bucket = grid.get(key);
    if (!bucket) grid.set(key, (bucket = []));
    bucket.push(v);
  }
  const values = [];
  for (let v = 0; v < count; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    if (!accept(x, y, z)) continue;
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
    values.push(
      Math.abs(
        (x - sx / n) * normals[v * 3] +
          (y - sy / n) * normals[v * 3 + 1] +
          (z - sz / n) * normals[v * 3 + 2],
      ),
    );
  }
  values.sort((a, b) => a - b);
  return {
    count: values.length,
    median: values[Math.floor(values.length / 2)],
    p90: values[Math.floor(values.length * 0.9)],
  };
}

test("THE RESULT: refinement gives the chest somewhere to put a rib and finds nothing there", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  const joints = new Map(body.joints.map((j) => [j.name, j.position]));
  const thorax = (x, y, z) =>
    y > joints.get("spine-3")[1] && y < joints.get("l-clavicle")[1] && z > 40 && Math.abs(x) < 180;
  const face = (x, y, z) => y > joints.get("head")[1] && z > 40 && Math.abs(x) < 90;

  const plan = makeHumanSubdivisionPlan(base, MAX_SUBDIVISION_LEVEL);
  const refined = refineCage(plan, cage);
  const refinedCount = plan.steps[plan.steps.length - 1].outCount;
  const RADIUS = 10; // mm — half an intercostal pitch, so the ball spans one groove

  const chestCage = reliefAtScale(cage, bodyCageQuads(base), base.bodyVertexCount, thorax, RADIUS);
  const chestRefined = reliefAtScale(refined, refinedCageQuads(base, MAX_SUBDIVISION_LEVEL), refinedCount, thorax, RADIUS);
  const faceCage = reliefAtScale(cage, bodyCageQuads(base), base.bodyVertexCount, face, RADIUS);
  const faceRefined = reliefAtScale(refined, refinedCageQuads(base, MAX_SUBDIVISION_LEVEL), refinedCount, face, RADIUS);

  // POSITIVE CONTROL. The face is sampled at 3.82 mm, so a 10 mm feature is already resolved there and
  // refinement has nothing to alias away: its relief must survive. A measurement that reported ~0 on a
  // nose and lips would be measuring nothing anywhere, and the chest result below would mean nothing.
  assert.ok(faceCage.median > 0.8, `the face carries only ${faceCage.median} mm of relief at ${RADIUS} mm`);
  assert.ok(
    faceRefined.median > 0.85 * faceCage.median,
    `refinement removed ${(1 - faceRefined.median / faceCage.median) * 100}% of the face's relief`,
  );

  // THE CHEST. Sampled at 14.67 mm against the same 10 mm ball, most of what the coarse mesh reports as
  // relief is the faceting of its own quad grid — and refinement, being a low-pass filter, removes it.
  // A third of it survives, and that third is the sternal notch and the areola, not a rib.
  assert.ok(chestRefined.median < 0.6 * chestCage.median, `chest relief ${chestCage.median} → ${chestRefined.median} mm`);

  // AND THE POINT: after refinement the chest carries a fraction of the relief the face does, on a mesh
  // that now samples it more finely than the face. The surface can represent a 19 mm groove and there is
  // no groove in the data to represent. Rib relief is not a sampling problem any more; it is a missing
  // detail channel. If this assertion ever fails because the chest went UP, something started supplying
  // anatomy — and that is exactly the day this test should be read again.
  assert.ok(
    chestRefined.median < 0.5 * faceRefined.median,
    `the refined chest now carries ${chestRefined.median} mm against the face's ${faceRefined.median} mm`,
  );
});
