// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// Every number asserted here comes from MakeHuman's published files, not from this port's output: the
// row-for-row check runs against `default_weights.mhw` in its ORIGINAL upstream JSON, and the
// "24 bones deform nothing" check runs against `default.mhskel`'s own bone list. A test written from
// what this code currently does would lock in whatever it currently gets wrong.

import { test } from "node:test";
import assert from "node:assert/strict";

import { SKIN_WEIGHT_STEP, decodeSkinWeights, encodeSkinWeights } from "./format";
import { buildBodySurface } from "./surface";
import {
  baseMesh,
  mirrorBoneName,
  mirrorPairs,
  packedSkinWeights,
  skeletonBoneNames,
  sourceSkinWeights,
} from "./test-support";
import {
  bindSkinWeights,
  deformingBoneNames,
  influenceCount,
  normalizeSkinWeights,
} from "./weights";

const BODY_VERTICES = 13380;
const SPLIT_VERTICES = 14517;

/** Every vertex's `{group → normalised weight}`, which is what a mirror comparison actually compares. */
function influenceMap(weights, vertex) {
  const out = new Map();
  for (let k = 0; k < weights.influences; k++) {
    const g = weights.groupIndex[vertex * weights.influences + k];
    if (g < 0) continue;
    out.set(weights.groups[g], weights.weight[vertex * weights.influences + k]);
  }
  return out;
}

test("the repack is lossless: 139 groups and 57,107 pairs, row for row against the upstream JSON", () => {
  const packed = packedSkinWeights();
  const source = sourceSkinWeights();

  assert.equal(packed.vertexCount, 19158);
  assert.equal(packed.groups.length, 139);
  assert.equal(source.length, 139);

  let pairs = 0;
  for (let g = 0; g < source.length; g++) {
    assert.equal(packed.groups[g].name, source[g].name);
    assert.equal(packed.groups[g].indices.length, source[g].rows.length);
    for (let i = 0; i < source[g].rows.length; i++) {
      const row = source[g].rows[i];
      assert.equal(packed.groups[g].indices[i], row.index);
      // The quantised integer is the exact claim — `weight / 1e-3` is a whole number for every one of
      // the 1,000 distinct weights in the file, so this is equality, not rounding.
      assert.equal(packed.groups[g].weights[i], Math.round(row.weight / SKIN_WEIGHT_STEP));
      assert.ok(Math.abs(packed.groups[g].weights[i] * SKIN_WEIGHT_STEP - row.weight) < 1e-12);
      pairs++;
    }
  }
  assert.equal(pairs, 57107);
});

test("the shipped weights cover every body vertex — none is left unweighted", () => {
  const weights = normalizeSkinWeights(packedSkinWeights());

  let unweightedBody = 0;
  for (let v = 0; v < BODY_VERTICES; v++) if (influenceCount(weights, v) === 0) unweightedBody++;
  assert.equal(unweightedBody, 0);

  // And the whole mesh, helpers and joint cubes included — the file weights all 19,158.
  let unweighted = 0;
  for (let v = 0; v < weights.vertexCount; v++) if (influenceCount(weights, v) === 0) unweighted++;
  assert.equal(unweighted, 0);
});

test("the SHIPPED weights are unnormalised — so the normaliser is load-bearing, not decoration", () => {
  const packed = packedSkinWeights();
  const sums = new Float64Array(packed.vertexCount);
  for (const group of packed.groups)
    for (let i = 0; i < group.indices.length; i++)
      sums[group.indices[i]] += group.weights[i] * SKIN_WEIGHT_STEP;

  let low = Infinity;
  let high = -Infinity;
  let bodyLow = Infinity;
  let bodyHigh = -Infinity;
  let offByOnePercent = 0;
  for (let v = 0; v < packed.vertexCount; v++) {
    low = Math.min(low, sums[v]);
    high = Math.max(high, sums[v]);
    if (v < BODY_VERTICES) {
      bodyLow = Math.min(bodyLow, sums[v]);
      bodyHigh = Math.max(bodyHigh, sums[v]);
    }
    if (Math.abs(sums[v] - 1) > 0.01) offByOnePercent++;
  }

  // Measured on makehuman@a8bc2d54. Skip the normalisation and linear blend skinning scales each vertex
  // by its own sum, so the mesh shrinks and swells in patches — a defect that reads as a bad morph.
  assert.ok(Math.abs(low - 0.321) < 1e-9, `min sum ${low}`);
  assert.ok(Math.abs(high - 1.673) < 1e-9, `max sum ${high}`);
  assert.ok(Math.abs(bodyLow - 0.954) < 1e-9, `min body sum ${bodyLow}`);
  assert.ok(Math.abs(bodyHigh - 1.063) < 1e-9, `max body sum ${bodyHigh}`);
  assert.equal(offByOnePercent, 2781);
});

test("after normalisation every vertex sums to 1 and keeps at least one influence", () => {
  const weights = normalizeSkinWeights(packedSkinWeights());

  // 12 slots: the file's own maximum over the whole mesh. Nothing is truncated to a GPU budget of 4,
  // because `deform()` is CPU skinning and truncate-then-normalise is a second approximation.
  assert.equal(weights.influences, 12);
  assert.equal(weights.groups.length, 139);

  let worst = 0;
  let maxBodyInfluences = 0;
  for (let v = 0; v < weights.vertexCount; v++) {
    let sum = 0;
    let used = 0;
    for (let k = 0; k < weights.influences; k++) {
      const g = weights.groupIndex[v * weights.influences + k];
      if (g < 0) continue;
      assert.ok(weights.weight[v * weights.influences + k] > 0);
      sum += weights.weight[v * weights.influences + k];
      used++;
    }
    assert.ok(used >= 1, `vertex ${v} has no influence`);
    if (v < BODY_VERTICES) maxBodyInfluences = Math.max(maxBodyInfluences, used);
    worst = Math.max(worst, Math.abs(sum - 1));
  }
  assert.ok(worst < 1e-12, `worst |sum - 1| = ${worst}`);
  assert.equal(maxBodyInfluences, 9);
});

test("THE ANCHOR: the normalised weights are exactly mirror-symmetric, residual 0", () => {
  // `default_weights.mhw` calls itself "Symmetric weights for default makehuman mesh" and it means it
  // literally: vertex v's weight in `X.L` equals its mirror partner's weight in `X.R`, to the bit. A
  // planar-unpack bug, an index off-by-one or a weight scaled wrong all break this and nothing else in
  // the suite would notice — the mesh would still have 13,380 vertices weighted to 1.0.
  const weights = normalizeSkinWeights(packedSkinWeights());
  const pairs = mirrorPairs();

  let compared = 0;
  for (let v = 0; v < weights.vertexCount; v++) {
    const mine = influenceMap(weights, v);
    const theirs = influenceMap(weights, pairs[v]);
    assert.equal(
      mine.size,
      theirs.size,
      `vertex ${v} and its mirror have different influence counts`,
    );
    for (const [group, weight] of mine) {
      const mirrored = theirs.get(mirrorBoneName(group));
      assert.notEqual(
        mirrored,
        undefined,
        `no ${mirrorBoneName(group)} on the mirror of vertex ${v}`,
      );
      // Exact. Normalisation divides mirror-equal sums into mirror-equal weights, so any drift is a bug.
      assert.equal(weight, mirrored, `vertex ${v} group ${group} differs from its mirror`);
      compared++;
    }
  }
  assert.equal(compared, 57107);
});

test("membership in the weight file IS the deform flag — 24 of the 163 bones get zero skin", () => {
  const bones = skeletonBoneNames();
  const weights = normalizeSkinWeights(packedSkinWeights());
  const deforming = deformingBoneNames(weights);

  assert.equal(bones.length, 163);
  assert.equal(deforming.size, 139);
  // Read off `default.mhskel` + `default_weights.mhw`, not off this port. `.mhskel` carries no `deform`
  // field at all — head, tail, parent, reference, rotation_plane and nothing else — so the weight file's
  // group list is the only thing in the corpus that distinguishes a deforming bone from a control one.
  const nonDeforming = bones.filter((name) => !deforming.has(name));
  assert.deepEqual(nonDeforming, [
    "levator02.L",
    "levator02.R",
    "levator03.L",
    "levator03.R",
    "levator04.L",
    "levator04.R",
    "oculi02.L",
    "oculi02.R",
    "oris02",
    "oris04.L",
    "oris04.R",
    "oris06",
    "oris06.L",
    "oris06.R",
    "risorius02.L",
    "risorius02.R",
    "special01",
    "special03",
    "special06.L",
    "special06.R",
    "temporalis01.L",
    "temporalis01.R",
    "temporalis02.L",
    "temporalis02.R",
  ]);
  // Every weight group names a real bone: the weights and the skeleton are one rig, not two.
  for (const group of weights.groups) assert.ok(bones.includes(group), `${group} is not a bone`);
});

test("binding to an armature of all 163 bones leaves the 24 controls with zero skin", () => {
  const base = baseMesh();
  const bones = skeletonBoneNames();
  const weights = normalizeSkinWeights(packedSkinWeights());
  const surface = buildBodySurface(base, Float64Array.from(base.positions));

  const skin = bindSkinWeights({ weights, sourceVertex: surface.sourceVertex, boneNames: bones });
  assert.equal(skin.influences, 12);
  assert.equal(skin.boneIndex.length, SPLIT_VERTICES * 12);

  const total = new Float64Array(bones.length);
  for (let s = 0; s < SPLIT_VERTICES; s++) {
    let sum = 0;
    let used = 0;
    for (let k = 0; k < skin.influences; k++) {
      const bone = skin.boneIndex[s * skin.influences + k];
      const w = skin.weight[s * skin.influences + k];
      if (bone < 0) {
        assert.equal(w, 0, "an unused slot carries weight");
        continue;
      }
      assert.ok(bone < bones.length);
      total[bone] += w;
      sum += w;
      used++;
    }
    assert.ok(used >= 1, `surface vertex ${s} is unweighted`);
    assert.ok(Math.abs(sum - 1) < 1e-12, `surface vertex ${s} sums to ${sum}`);
  }

  const deforming = deformingBoneNames(weights);
  let starved = 0;
  for (let b = 0; b < bones.length; b++) {
    if (deforming.has(bones[b])) continue;
    assert.equal(total[b], 0, `non-deforming bone ${bones[b]} attracted skin`);
    starved++;
  }
  assert.equal(starved, 24);
});

test("the UV-seam split duplicates a vertex's influences without touching them", () => {
  const base = baseMesh();
  const bones = skeletonBoneNames();
  const weights = normalizeSkinWeights(packedSkinWeights());
  const surface = buildBodySurface(base, Float64Array.from(base.positions));
  const skin = bindSkinWeights({ weights, sourceVertex: surface.sourceVertex, boneNames: bones });

  // 13,380 body vertices become 14,517 GPU vertices at the UV seams. A seam copy must carry exactly the
  // influences of the vertex it was split from — that is what `sourceVertex` is for.
  const first = new Map();
  let checkedSeams = 0;
  for (let s = 0; s < surface.sourceVertex.length; s++) {
    const v = surface.sourceVertex[s];
    const previous = first.get(v);
    if (previous === undefined) {
      first.set(v, s);
      continue;
    }
    for (let k = 0; k < skin.influences; k++) {
      assert.equal(
        skin.boneIndex[s * skin.influences + k],
        skin.boneIndex[previous * skin.influences + k],
      );
      assert.equal(
        skin.weight[s * skin.influences + k],
        skin.weight[previous * skin.influences + k],
      );
    }
    checkedSeams++;
  }
  assert.equal(first.size, BODY_VERTICES);
  assert.equal(checkedSeams, SPLIT_VERTICES - BODY_VERTICES);
});

test("a weight group that names no bone is an error, never a silent skip", () => {
  const base = baseMesh();
  const weights = normalizeSkinWeights(packedSkinWeights());
  const surface = buildBodySurface(base, Float64Array.from(base.positions));
  const bones = skeletonBoneNames().filter((name) => name !== "spine01");

  assert.throws(
    () => bindSkinWeights({ weights, sourceVertex: surface.sourceVertex, boneNames: bones }),
    /spine01.*names no bone/s,
  );
});

test("codec failures are loud: bad magic, truncation, unsorted rows, an unrepresentable weight", () => {
  const good = encodeSkinWeights(8, [{ name: "a", rows: [{ index: 1, weight: 0.5 }] }]);
  assert.equal(decodeSkinWeights(good).groups[0].weights[0], 500);

  const badMagic = Uint8Array.from(good);
  badMagic[0] = 0x58;
  assert.throws(() => decodeSkinWeights(badMagic), /magic/);
  assert.throws(() => decodeSkinWeights(good.subarray(0, good.length - 2)), /trailing|truncated/);

  assert.throws(
    () =>
      encodeSkinWeights(8, [
        { name: "a", rows: [{ index: 3, weight: 0.5 }, { index: 2, weight: 0.5 }] },
      ]),
    /ascend/,
  );
  assert.throws(
    () => encodeSkinWeights(8, [{ name: "a", rows: [{ index: 1, weight: 0.00025 }] }]),
    /lossless/,
  );
  assert.throws(
    () => encodeSkinWeights(8, [{ name: "a", rows: [{ index: 99, weight: 0.5 }] }]),
    /references vertex 99/,
  );
});

test("MUST FAIL CONTROL: skipping normalisation, or one step of weight corruption, is detectable", () => {
  const packed = packedSkinWeights();

  // (a) The raw file does NOT satisfy the "sums to 1" assertion. If it did, normalising would be a
  //     no-op and this whole module would be untested ceremony.
  const rawSums = new Float64Array(packed.vertexCount);
  for (const group of packed.groups)
    for (let i = 0; i < group.indices.length; i++)
      rawSums[group.indices[i]] += group.weights[i] * SKIN_WEIGHT_STEP;
  let rawWorst = 0;
  for (let v = 0; v < packed.vertexCount; v++)
    rawWorst = Math.max(rawWorst, Math.abs(rawSums[v] - 1));
  assert.ok(
    rawWorst > 0.5,
    `the shipped weights already sum to 1 (worst ${rawWorst}) — check the fixture`,
  );

  // (b) One quantisation step — 0.001, the smallest weight the format represents — on ONE off-midline
  //     vertex breaks the mirror anchor. Anything coarser would let a real scaling bug through.
  const pairs = mirrorPairs();
  const groups = packed.groups.map((g) => ({
    name: g.name,
    rows: Array.from(g.indices, (index, i) => ({ index, weight: g.weights[i] * SKIN_WEIGHT_STEP })),
  }));
  const victimGroup = groups.findIndex((g) => g.name.endsWith(".L"));
  const victimRow = groups[victimGroup].rows.findIndex((row) => pairs[row.index] !== row.index);
  assert.ok(victimRow >= 0);
  const victimVertex = groups[victimGroup].rows[victimRow].index;
  groups[victimGroup].rows[victimRow] = {
    index: victimVertex,
    weight: groups[victimGroup].rows[victimRow].weight + SKIN_WEIGHT_STEP,
  };

  const corrupted = normalizeSkinWeights(
    decodeSkinWeights(encodeSkinWeights(packed.vertexCount, groups)),
  );
  const mine = influenceMap(corrupted, victimVertex);
  const theirs = influenceMap(corrupted, pairs[victimVertex]);
  let differs = false;
  for (const [group, weight] of mine)
    if (theirs.get(mirrorBoneName(group)) !== weight) differs = true;
  assert.ok(differs, "a one-step weight corruption slipped past the mirror anchor");
});
