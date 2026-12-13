// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// The `makeHuman` feature, end to end from parameters to the arrays `rebuild.ts` hands the viewport.
//
// The committed fixtures are exactly the eight targets a NEUTRAL body needs plus one sparse breast
// target, so the parameter sets exercised here are the ones that stack resolves inside that set: neutral,
// fully male, fully female. That is not a limitation of the assertions — 14,517, the joint frame and the
// mirror symmetry are properties of every body — it is a limitation of what is worth committing, and
// `data/NOTICE.md` says which targets are here and why.

import { test } from "node:test";
import assert from "node:assert/strict";

import { setMakeHumanCorpus, makeHumanCorpus, hasMakeHumanCorpus } from "./corpus";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanBodyMesh,
  normalizeMakeHumanParameters,
} from "./feature";
import { jointFrames } from "./joints";
import { NEUTRAL_MACRO_PARAMETERS } from "./macro";
import { sliceBody } from "./morph";
import {
  baseMesh,
  mirrorPairs,
  packedSkinWeights,
  packedTargetBytes,
  skeletonBoneNames,
  skeletonDeclaration,
  thoraxRibs,
} from "./test-support";
import { bindSkinWeights, normalizeSkinWeights } from "./weights";

const SPLIT_VERTICES = 14517;

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

test("the corpus registry throws rather than drawing something else", () => {
  setMakeHumanCorpus(null);
  assert.equal(hasMakeHumanCorpus(), false);
  assert.throws(() => makeHumanCorpus(), /no MakeHuman corpus is installed/);
  assert.throws(
    () => makeHumanBodyMesh(createMakeHumanFeature()),
    /no MakeHuman corpus is installed/,
  );
  installFixtureCorpus();
  assert.equal(hasMakeHumanCorpus(), true);
});

test("a feature carries the eleven macro numbers, defaulted to MakeHuman's neutral", () => {
  const feature = createMakeHumanFeature();
  assert.equal(feature.type, "makeHuman");
  for (const [key, value] of Object.entries(NEUTRAL_MACRO_PARAMETERS))
    assert.equal(feature[key], value, key);

  // Same eight sliders + three ethnicity components `packages/applets/human-body`'s `generate` tool takes,
  // so the agent-facing contract keeps its shape when the VM job goes away.
  const explicit = createMakeHumanFeature({
    params: {
      gender: 1,
      age: 0.5,
      muscle: 0.5,
      weight: 0.5,
      height: 0.5,
      african: 0,
      asian: 0,
      caucasian: 1,
    },
  });
  assert.equal(explicit.gender, 1);
  assert.equal(explicit.caucasian, 1);

  // Out of range clamps; nonsense throws.
  assert.equal(normalizeMakeHumanParameters({ gender: 4 }).gender, 1);
  assert.equal(normalizeMakeHumanParameters({ gender: -2 }).gender, 0);
  assert.throws(() => normalizeMakeHumanParameters({ gender: Number.NaN }), /parameter is NaN/);
  assert.throws(
    () => normalizeMakeHumanParameters({ african: 0, asian: 0, caucasian: 0 }),
    /all zero/,
  );
});

test("a makeHuman feature rebuilds into meshBody arrays with 14,517 unique (v, vt)", () => {
  installFixtureCorpus();
  const mesh = makeHumanBodyMesh(createMakeHumanFeature());

  // The number that ties this to what the platform already ships: splitting the body's 13,378 quads at
  // their UV seams yields 14,517 GPU vertices, which is exactly the position count recorded for the GLBs
  // the Blender pipeline produces (`scratch/HUMAN_BODY_GENERATOR_SAMPLES.md:20`). Same mesh, two ways.
  assert.equal(mesh.positions.length / 3, SPLIT_VERTICES);
  assert.equal(mesh.normals.length, mesh.positions.length);
  assert.equal(mesh.sourceUv.length / 2, SPLIT_VERTICES);
  assert.equal(mesh.sourceVertex.length, SPLIT_VERTICES);
  assert.equal(mesh.indices.length, 13378 * 6);

  assert.ok(mesh.positions instanceof Float32Array);
  assert.ok(mesh.indices instanceof Uint32Array);
  for (const i of mesh.indices) assert.ok(i < SPLIT_VERTICES);

  // Millimetres, and standing on the floor: a plausible adult, not a decimetre-scaled one.
  let low = Infinity;
  let high = -Infinity;
  for (let i = 1; i < mesh.positions.length; i += 3) {
    low = Math.min(low, mesh.positions[i]);
    high = Math.max(high, mesh.positions[i]);
  }
  assert.ok(Math.abs(low) < 1e-3, `feet at y=${low}`);
  assert.ok(high > 1400 && high < 2100, `stature ${high} mm`);
  assert.ok(Math.abs(mesh.statureMm - (high - low)) < 1e-3);

  for (let i = 0; i < mesh.normals.length; i += 3) {
    const n = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
    assert.ok(Math.abs(n - 1) < 1e-5, `normal ${i / 3} has length ${n}`);
  }
});

test("the joint frame is taken from the MORPHED FULL mesh, before the body slice", () => {
  installFixtureCorpus();
  const base = baseMesh();

  const neutral = buildMakeHumanFeature(createMakeHumanFeature());
  const male = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 1 } }));
  const female = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));

  assert.equal(neutral.joints.length, 125);
  // The joint cubes live at vertex indices 13,606–19,157, entirely outside the body's 0–13,379, and
  // `run.sh` deletes them before export — which is why every human GLB the platform has ever produced is
  // unriggable. Taking the centroids first is the whole fix, and it is an ORDERING constraint.
  assert.ok(base.bodyVertexCount === 13380);
  for (const group of base.groups)
    if (group.name.startsWith("joint-"))
      for (const v of group.vertices) assert.ok(v >= base.bodyVertexCount);

  // Slicing first does not lose SOME joints, it loses the ability to compute them at all — so the guard
  // throws rather than returning fewer.
  const sliced = sliceBody(base, Float64Array.from(base.positions));
  assert.throws(() => jointFrames(base, sliced), /MUST be taken before slicing/);

  // The joints FOLLOW the body: a male and a female body of the same age put their shoulders and hips in
  // different places, which they cannot do if the frame were a table of constants.
  const byName = (body) => new Map(body.joints.map((j) => [j.name, j.position]));
  const m = byName(male);
  const f = byName(female);
  let moved = 0;
  for (const [name, position] of m) {
    const other = f.get(name);
    assert.notEqual(other, undefined, name);
    if (Math.hypot(position[0] - other[0], position[1] - other[1], position[2] - other[2]) > 1)
      moved++;
  }
  assert.ok(moved > 50, `only ${moved} of 125 joints differ between a male and a female body`);

  // And they live inside the body they came from, in the same millimetre frame.
  let lowest = Infinity;
  let highest = -Infinity;
  for (let i = 1; i < neutral.surface.positions.length; i += 3) {
    lowest = Math.min(lowest, neutral.surface.positions[i]);
    highest = Math.max(highest, neutral.surface.positions[i]);
  }
  for (const joint of neutral.joints) {
    if (joint.name === "ground") continue;
    assert.ok(joint.position[1] >= lowest - 30 && joint.position[1] <= highest + 30, joint.name);
  }
});

test("THE ANCHOR: a rebuilt body is exactly mirror-symmetric, and so are its joints", () => {
  installFixtureCorpus();
  const base = baseMesh();
  const pairs = mirrorPairs();

  for (const params of [{}, { gender: 1 }, { gender: 0 }]) {
    const mesh = makeHumanBodyMesh(createMakeHumanFeature({ params }));

    // The surface is split at UV seams, so its own vertices do not pair — but `sourceVertex` names the
    // base vertex each one came from, and THOSE pair exactly. Position per base vertex is well defined
    // because every split copy of a vertex shares its position.
    const byBase = new Float64Array(base.bodyVertexCount * 3).fill(Number.NaN);
    for (let s = 0; s < mesh.sourceVertex.length; s++) {
      const v = mesh.sourceVertex[s];
      byBase[v * 3] = mesh.positions[s * 3];
      byBase[v * 3 + 1] = mesh.positions[s * 3 + 1];
      byBase[v * 3 + 2] = mesh.positions[s * 3 + 2];
    }
    for (let v = 0; v < base.bodyVertexCount; v++) {
      const m = pairs[v];
      assert.ok(m < base.bodyVertexCount, `body vertex ${v} mirrors outside the body`);
      // Float32 on the way out, but the value is the same float32 on both sides, so this is still exact.
      // Summing rather than negating sidesteps `-0 !== 0` on the 354 midline vertices.
      assert.equal(byBase[v * 3] + byBase[m * 3], 0, `x of vertex ${v}`);
      assert.equal(byBase[v * 3 + 1], byBase[m * 3 + 1], `y of vertex ${v}`);
      assert.equal(byBase[v * 3 + 2], byBase[m * 3 + 2], `z of vertex ${v}`);
    }

    // The joint frame is derived from the same morphed vertices, so it inherits the symmetry: 55 `l-`
    // joints, 55 `r-` partners and 15 on the midline. A rig built on an asymmetric frame would put one
    // elbow slightly off, which no vertex assertion above would ever see.
    const body = buildMakeHumanFeature(createMakeHumanFeature({ params }));
    const joints = new Map(body.joints.map((j) => [j.name, j.position]));
    let mirrored = 0;
    for (const [name, position] of joints) {
      const partner = name.startsWith("l-")
        ? joints.get(`r-${name.slice(2)}`)
        : name.startsWith("r-")
          ? joints.get(`l-${name.slice(2)}`)
          : position;
      assert.notEqual(partner, undefined, `joint ${name} has no mirror`);
      assert.ok(Math.abs(position[0] + partner[0]) < 1e-9, `joint ${name} x`);
      assert.ok(Math.abs(position[1] - partner[1]) < 1e-9, `joint ${name} y`);
      assert.ok(Math.abs(position[2] - partner[2]) < 1e-9, `joint ${name} z`);
      mirrored++;
    }
    assert.equal(mirrored, 125);
  }
});

test("the shipped skin weights bind to a rebuilt body's own surface", () => {
  installFixtureCorpus();
  const body = buildMakeHumanFeature(createMakeHumanFeature());
  const bones = skeletonBoneNames();
  const skin = bindSkinWeights({
    weights: makeHumanCorpus().skinWeights,
    sourceVertex: body.surface.sourceVertex,
    boneNames: bones,
  });

  assert.equal(skin.weight.length, SPLIT_VERTICES * skin.influences);
  for (let s = 0; s < SPLIT_VERTICES; s++) {
    let sum = 0;
    for (let k = 0; k < skin.influences; k++)
      if (skin.boneIndex[s * skin.influences + k] >= 0) sum += skin.weight[s * skin.influences + k];
    assert.ok(Math.abs(sum - 1) < 1e-12, `surface vertex ${s} sums to ${sum}`);
  }
});

test("a missing target blob stops the build — it never becomes a slightly wrong body", () => {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: (path) => {
      if (path.includes("universal-")) throw new Error(`mirror has no ${path}`);
      return packedTargetBytes(path);
    },
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
  // A missing macro family does not make the body a little rough — a missing height family reads as an
  // ordinary short person, and nothing downstream can tell. So it has to stop here.
  assert.throws(() => makeHumanBodyMesh(createMakeHumanFeature()), /mirror has no/);
  installFixtureCorpus();
});
