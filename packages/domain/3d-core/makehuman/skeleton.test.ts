// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE RIG, checked against things that are not this code.
//
// The anchors, in order of how much they catch:
//
//   • MIRROR SYMMETRY. hm08 and its macro targets are EXACTLY mirror-symmetric — 19,158 vertices pair
//     with residual 0 in double precision — so a rig derived from those vertices must be too. Index
//     bugs, a swapped plane basis and a sign error in the roll all break this and NOTHING ELSE
//     NOTICES: a rig that is wrong in the same way on both sides still has the right bone count, the
//     right hierarchy and bones inside the body. It caught a real weight-normalisation defect that
//     passed 10 of 11 tests, and it is used here for the same reason.
//
//   • REST POSE IS IDENTITY, which is STRUCTURAL rather than empirical: M_i = P_i·(world·B_i)^-1
//     telescopes to I when every delta is identity, for any armature over any mesh. So it is a valid
//     invariant to assert and a real one to break.
//
//   • `rig-bone-names.json`, staged from `default.mhskel` by a DIRECTORY-LEVEL read rather than from
//     the rig declaration, so "163 bones, 24 of which deform nothing" is checked against an
//     independent list rather than against the file under test.
//
//   • π, for the girth measurement. A cylinder's circumference is 2πr whatever this file does.

import { test } from "node:test";
import assert from "node:assert/strict";

import { deform, posedBoneMatrices, skinMatrices } from "../rig";

import { setMakeHumanCorpus } from "./corpus";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanRig,
  makeHumanSkinWeights,
} from "./feature";
import {
  bodyGirths,
  girthAt,
  landmarkMap,
  landmarks,
  segmentSkin,
  GIRTH_SITES,
  LANDMARK_SITES,
} from "./landmarks";
import {
  HOUSE_BONE_NAMES,
  boneId,
  buildMakeHumanRig,
  decodeSkeleton,
  houseBone,
  houseBoneName,
} from "./skeleton";
import {
  baseMesh,
  mirrorBoneName,
  mirrorPairs,
  packedSkinWeights,
  packedTargetBytes,
  skeletonBoneNames,
  skeletonDeclaration,
  thoraxRibs,
} from "./test-support";
import { deformingBoneNames, normalizeSkinWeights } from "./weights";

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

/** A neutral body plus its rig, the pair almost every assertion below needs. */
function neutralRig(params = {}) {
  installFixtureCorpus();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params }));
  return { body, rig: makeHumanRig(body) };
}

test("the declaration is default.mhskel's, checked against the independently staged bone list", () => {
  const skeleton = skeletonDeclaration();
  const names = skeletonBoneNames();
  // Same bones, same ORDER. `rig-bone-names.json` is produced by reading the upstream file's `bones`
  // keys directly; if the rig declaration were derived from it the check would be vacuous, and it is
  // not — the stager reads the same file twice, on purpose, so these two can disagree.
  assert.deepEqual(
    skeleton.bones.map((b) => b.name),
    names,
  );
  assert.equal(skeleton.bones.length, 163);
  assert.equal(skeleton.joints.size, 326);
  assert.equal(skeleton.planes.size, 163);

  // Exactly one root, and every other parent resolves — the hierarchy is a tree, not a forest.
  assert.equal(skeleton.bones.filter((b) => b.parent === null).length, 1);
  assert.equal(skeleton.bones.find((b) => b.parent === null).name, "root");
});

test("a malformed declaration is refused, in each way it can be malformed", () => {
  const good = JSON.parse(
    JSON.stringify({
      name: "t",
      bones: [
        { name: "a", parent: null, head: "a____head", tail: "a____tail", plane: "a____plane" },
      ],
      joints: { a____head: [0], a____tail: [1], a____p: [2] },
      planes: { a____plane: ["a____head", "a____tail", "a____p"] },
    }),
  );
  assert.ok(decodeSkeleton(good));

  const broken = (mutate) => {
    const copy = JSON.parse(JSON.stringify(good));
    mutate(copy);
    return copy;
  };
  assert.throws(() => decodeSkeleton(broken((d) => (d.bones[0].head = "nope"))), /unknown head/);
  assert.throws(() => decodeSkeleton(broken((d) => (d.bones[0].plane = "nope"))), /unknown plane/);
  assert.throws(() => decodeSkeleton(broken((d) => (d.bones[0].parent = "ghost"))), /unknown parent/);
  assert.throws(() => decodeSkeleton(broken((d) => (d.joints.a____head = []))), /names no vertices/);
  assert.throws(
    () => decodeSkeleton(broken((d) => (d.planes.a____plane = ["a____head", "a____tail"]))),
    /names 2 joints/,
  );
  assert.throws(
    () =>
      decodeSkeleton(
        broken((d) =>
          d.bones.push({
            name: "b",
            parent: null,
            head: "a____head",
            tail: "a____tail",
            plane: "a____plane",
          }),
        ),
      ),
    /2 root bones/,
  );
});

test("the house vocabulary is injective, mirror-consistent, and fixes the metacarpal off-by-one", () => {
  const names = new Set(skeletonBoneNames());
  const seen = new Set();
  for (const [from, to] of HOUSE_BONE_NAMES) {
    assert.ok(names.has(from), `house vocabulary renames ${from}, which is not a bone`);
    assert.equal(seen.has(to), false, `two bones map onto ${to}`);
    seen.add(to);
  }
  // A sided bone's mirror must map to the mirror of its house name, or a pose applied to one side
  // would silently land on a different bone on the other.
  for (const [from, to] of HOUSE_BONE_NAMES) {
    const other = mirrorBoneName(from);
    if (other === from) continue;
    assert.equal(HOUSE_BONE_NAMES.get(other), mirrorBoneName(to), `${from} / ${other}`);
  }

  // THE OFF-BY-ONE, checked against the hierarchy rather than asserted: `finger1` is the thumb because
  // it is the ONLY finger whose parent is the wrist, so `metacarpalN` carries digit N+1.
  const skeleton = skeletonDeclaration();
  const parentOf = new Map(skeleton.bones.map((b) => [b.name, b.parent]));
  assert.equal(parentOf.get("finger1-1.L"), "wrist.L");
  for (let d = 2; d <= 5; d++) assert.equal(parentOf.get(`finger${d}-1.L`), `metacarpal${d - 1}.L`);
  assert.equal(houseBoneName("finger1-1.L"), "thumb.1.L");
  assert.equal(houseBoneName("metacarpal1.L"), "index_metacarpal.L");
  assert.equal(houseBoneName("metacarpal4.L"), "pinky_metacarpal.L");

  // The spine is renumbered proximal-first, which is the other real correction.
  assert.equal(houseBoneName("spine05"), "spine");
  assert.equal(houseBoneName("spine01"), "spine.5");
  assert.equal(parentOf.get("spine05"), "root");
  assert.equal(parentOf.get("neck01"), "spine01");

  // A bone with no house equivalent keeps its own name rather than getting an invented one.
  assert.equal(houseBoneName("levator02.L"), "levator02.L");
  assert.equal(HOUSE_BONE_NAMES.has("special01"), false);
});

test("the rig is built on the FULL morphed mesh — a sliced one is refused, not silently shortened", () => {
  const { body, rig } = neutralRig();
  assert.equal(rig.armature.bones.length, 163);
  assert.equal(rig.sourceNames.length, 163);

  // The skeleton reaches vertex 14,597, past the body's 13,380. A body-sliced array has the right
  // shape and the wrong vertices, so it has to stop the build rather than move the head bone.
  assert.throws(
    () =>
      buildMakeHumanRig(
        baseMesh(),
        body.morphed.slice(0, baseMesh().bodyVertexCount * 3),
        skeletonDeclaration(),
      ),
    /needs all 19158 vertices/,
  );

  // Bone ids are derived from the house name, so a pose survives a rebuild. A minted id would make
  // every parameter change silently discard the pose.
  for (const bone of rig.armature.bones) assert.equal(bone.id, boneId(bone.name));
  const rebuilt = makeHumanRig(buildMakeHumanFeature(createMakeHumanFeature()));
  assert.deepEqual(
    rebuilt.armature.bones.map((b) => b.id),
    rig.armature.bones.map((b) => b.id),
  );

  // Every parent resolves to a bone in the same armature, and the tree is acyclic by construction
  // (parents precede children in file order for this skeleton, but the check does not assume it).
  const byId = new Map(rig.armature.bones.map((b) => [b.id, b]));
  for (const bone of rig.armature.bones) {
    if (!bone.parent) continue;
    assert.ok(byId.has(bone.parent), `${bone.name} has an unresolvable parent`);
    let cursor = byId.get(bone.parent);
    let depth = 0;
    while (cursor?.parent && depth++ < 200) cursor = byId.get(cursor.parent);
    assert.ok(depth < 200, `${bone.name} sits on a cycle`);
  }

  // Every bone has length, and every bone is inside the body it came from.
  let lowest = Infinity;
  let highest = -Infinity;
  for (let i = 1; i < body.surface.positions.length; i += 3) {
    lowest = Math.min(lowest, body.surface.positions[i]);
    highest = Math.max(highest, body.surface.positions[i]);
  }
  for (const bone of rig.armature.bones) {
    const length = Math.hypot(
      bone.tail[0] - bone.head[0],
      bone.tail[1] - bone.head[1],
      bone.tail[2] - bone.head[2],
    );
    assert.ok(length > 0, `${bone.name} is zero-length`);
    for (const end of [bone.head, bone.tail])
      assert.ok(end[1] >= lowest - 30 && end[1] <= highest + 30, `${bone.name} at y=${end[1]}`);
  }
});

test("THE ANCHOR: the armature is mirror-symmetric, positions AND roll", () => {
  const { rig } = neutralRig();
  const byName = new Map(rig.armature.bones.map((b) => [b.name, b]));
  let mirrored = 0;
  for (const bone of rig.armature.bones) {
    const partner = byName.get(mirrorBoneName(bone.name));
    assert.ok(partner, `${bone.name} has no mirror partner`);
    for (const end of ["head", "tail"]) {
      // 1e-9 mm, not exact equality: the centroid of a mirrored vertex SET sums the same values in a
      // different order, and float addition is not associative. The tolerance is nine orders of
      // magnitude below the smallest bone here, so a real asymmetry cannot hide under it.
      assert.ok(Math.abs(bone[end][0] + partner[end][0]) < 1e-9, `${bone.name} ${end} x`);
      assert.ok(Math.abs(bone[end][1] - partner[end][1]) < 1e-9, `${bone.name} ${end} y`);
      assert.ok(Math.abs(bone[end][2] - partner[end][2]) < 1e-9, `${bone.name} ${end} z`);
    }
    mirrored++;
  }
  assert.equal(mirrored, 163);

  // Roll is derived from a mirrored plane declaration, so a mirrored bone's frame must be the mirror
  // image of its partner's. This is the assertion a sign error in `rollFromPlane` fails and nothing
  // else does — every bone would still have an orthonormal frame and the mesh would still deform.
  const frames = posedBoneMatrices(rig.armature);
  const index = new Map(rig.armature.bones.map((b, i) => [b.name, i]));
  for (const bone of rig.armature.bones) {
    const other = mirrorBoneName(bone.name);
    if (other === bone.name) continue;
    const a = frames[index.get(bone.name)];
    const b = frames[index.get(other)];
    // Mirroring across x negates the x component of every basis vector AND flips the handedness, so
    // the mirrored basis is (x → -mirror(x), y → mirror(y), z → mirror(z)) up to that reflection.
    for (const column of [4, 8]) {
      assert.ok(Math.abs(a[column] + b[column]) < 1e-9, `${bone.name} basis col ${column} x`);
      assert.ok(Math.abs(a[column + 1] - b[column + 1]) < 1e-9, `${bone.name} col ${column} y`);
      assert.ok(Math.abs(a[column + 2] - b[column + 2]) < 1e-9, `${bone.name} col ${column} z`);
    }
  }
});

test("roll puts each bone's local X on its declared plane's normal — the stated convention, checked", () => {
  // THE MIRROR ANCHOR IS BLIND TO THIS. Negating every roll keeps the armature perfectly
  // mirror-symmetric — both sides flip together — so that test passed a deliberately sign-flipped
  // `rollFromPlane` and this one exists because of it. The arithmetic below is done here, from the
  // declaration, rather than by calling anything in `skeleton.ts`.
  const { body, rig } = neutralRig();
  const skeleton = skeletonDeclaration();
  const frames = posedBoneMatrices(rig.armature);
  const DM_TO_MM = 100;

  const centroid = (key) => {
    const vertices = skeleton.joints.get(key);
    let x = 0;
    let y = 0;
    let z = 0;
    for (const v of vertices) {
      x += body.morphed[v * 3];
      y += body.morphed[v * 3 + 1];
      z += body.morphed[v * 3 + 2];
    }
    const n = vertices.length;
    return [(x / n) * DM_TO_MM, (y / n) * DM_TO_MM, (z / n) * DM_TO_MM];
  };

  let checked = 0;
  for (const decl of skeleton.bones) {
    const index = rig.boneIndex.get(houseBoneName(decl.name));
    const m = frames[index];
    const [p0, p1, p2] = skeleton.planes.get(decl.plane).map(centroid);
    const a = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const b = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const n = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const nLen = Math.hypot(...n);
    if (!(nLen > 0)) continue; // a degenerate plane on this body determines no direction
    const y = [m[4], m[5], m[6]];
    const along = (n[0] * y[0] + n[1] * y[1] + n[2] * y[2]) / nLen;
    const perp = [
      n[0] / nLen - y[0] * along,
      n[1] / nLen - y[1] * along,
      n[2] / nLen - y[2] * along,
    ];
    const perpLen = Math.hypot(...perp);
    // Skip the handful whose plane normal is nearly along the bone: there is no X direction to point.
    if (perpLen < 1e-3) continue;
    const x = [m[0], m[1], m[2]];
    const alignment =
      (x[0] * perp[0] + x[1] * perp[1] + x[2] * perp[2]) / perpLen;
    // +1, not -1. A sign flip lands on -1 and nothing else in this suite would see it.
    assert.ok(Math.abs(alignment - 1) < 1e-6, `${decl.name} local X aligns ${alignment} with its plane normal`);
    checked++;
  }
  assert.ok(checked > 150, `only ${checked} of 163 bones had a plane that determines a roll`);
});

test("REST IS IDENTITY, and posing one bone moves its own skin and nothing else", () => {
  const { body, rig } = neutralRig();
  const skin = makeHumanSkinWeights(body, rig);
  const rest = Float64Array.from(body.surface.positions);

  // Structural: M_i = P_i·(world·B_i)^-1 telescopes to I when every delta is identity. True for any
  // armature over any mesh, which is what makes it worth asserting rather than measuring.
  for (const m of skinMatrices(rig.armature)) {
    for (let i = 0; i < 16; i++)
      assert.ok(Math.abs(m[i] - (i % 5 === 0 ? 1 : 0)) < 1e-9, `rest matrix entry ${i} = ${m[i]}`);
  }
  const undeformed = deform(rest, skin, skinMatrices(rig.armature));
  for (let i = 0; i < rest.length; i++)
    // RELATIVE, because `deform` returns a Float32Array and a body vertex reaches ~900 mm, where one
    // float32 ulp is already 6e-5. An absolute 1e-6 here would be asserting f64 of an f32 result.
    assert.ok(
      Math.abs(undeformed[i] - rest[i]) <= 1e-6 * Math.max(1, Math.abs(rest[i])),
      `rest vertex component ${i}: ${undeformed[i]} vs ${rest[i]}`,
    );

  // Pose ONE bone. Everything weighted to it OR TO ANY DESCENDANT moves — rotating the forearm carries
  // the hand and the fingers with it, because that is what a hierarchy is — and everything weighted to
  // none of them is untouched. The first draft of this test asserted "only vertices weighted to the
  // bone move" and a hand vertex 334 mm away failed it: the assertion was wrong, not the rig.
  const forearm = rig.boneIndex.get("forearm.L");
  const subtree = new Set([forearm]);
  for (let pass = 0; pass < rig.armature.bones.length; pass++)
    for (let i = 0; i < rig.armature.bones.length; i++) {
      const parent = rig.armature.bones[i].parent;
      if (parent === undefined) continue;
      const parentIndex = rig.armature.bones.findIndex((b) => b.id === parent);
      if (subtree.has(parentIndex)) subtree.add(i);
    }
  // The forearm and its subtree: itself, forearm.2, hand, four metacarpals and fifteen phalanges
  // (five digits x three) — 22 bones. Counted off the hierarchy, so a broken parent link shows here.
  assert.equal(subtree.size, 22);

  const posed = deform(
    rest,
    skin,
    skinMatrices(rig.armature, { [rig.armature.bones[forearm].id]: { rot: [0, 0, 55] } }),
  );
  let moved = 0;
  let untouched = 0;
  for (let v = 0; v < rest.length / 3; v++) {
    let subtreeWeight = 0;
    for (let k = 0; k < skin.influences; k++)
      if (subtree.has(skin.boneIndex[v * skin.influences + k]))
        subtreeWeight += skin.weight[v * skin.influences + k];
    const moveDistance = Math.hypot(
      posed[v * 3] - rest[v * 3],
      posed[v * 3 + 1] - rest[v * 3 + 1],
      posed[v * 3 + 2] - rest[v * 3 + 2],
    );
    if (subtreeWeight > 0.5) {
      assert.ok(moveDistance > 1, `vertex ${v} is ${subtreeWeight} on the arm but moved ${moveDistance}`);
      moved++;
    } else if (subtreeWeight === 0) {
      // Every bone outside the subtree is at bind, so these vertices see identity matrices only.
      // A MICRON, not bit-equality: `skinMatrices` inverts each bind matrix by cofactors, so a rest
      // matrix is identity to ~1e-9 rather than exactly, and `deform` narrows to float32 on the way
      // out. Still a thousand times below the 1 mm the moved population must clear.
      assert.ok(moveDistance < 1e-3, `vertex ${v} carries no arm weight but moved ${moveDistance}`);
      untouched++;
    }
  }
  assert.ok(moved > 100, `only ${moved} vertices followed the forearm`);
  assert.ok(untouched > 10_000, `only ${untouched} vertices were left alone`);
});

test("the 24 non-deforming control bones receive exactly 0.0 skin", () => {
  const { body, rig } = neutralRig();
  const skin = makeHumanSkinWeights(body, rig);
  const deforming = deformingBoneNames(normalizeSkinWeights(packedSkinWeights()));

  // Independent list: `rig-bone-names.json` comes from `default.mhskel`, the deforming set from
  // `default_weights.mhw`. Neither is derived from the other, and neither is derived from this port.
  const controls = skeletonBoneNames().filter((n) => !deforming.has(n));
  assert.equal(controls.length, 24);

  const totals = new Float64Array(rig.armature.bones.length);
  for (let s = 0; s < skin.boneIndex.length; s++) {
    const bone = skin.boneIndex[s];
    if (bone >= 0) totals[bone] += skin.weight[s];
  }
  for (const name of controls) {
    const index = rig.boneIndex.get(houseBoneName(name));
    assert.notEqual(index, undefined, name);
    // EXACTLY zero. Membership in the weight file IS the deform flag, so these bones appear in no slot
    // at all — a near-zero total would mean something was assigning them a small share.
    assert.equal(totals[index], 0, `${name} carries skin`);
  }
  // And the control: the deforming bones between them carry all of it.
  let all = 0;
  for (const t of totals) all += t;
  assert.ok(Math.abs(all - skin.boneIndex.length / skin.influences) < 1e-6, `total weight ${all}`);
});

test("the rig FOLLOWS the mesh — a male and a female body do not share a skeleton", () => {
  const male = neutralRig({ gender: 1 });
  const female = neutralRig({ gender: 0 });

  let movedBones = 0;
  for (let i = 0; i < male.rig.armature.bones.length; i++) {
    const a = male.rig.armature.bones[i];
    const b = female.rig.armature.bones[i];
    assert.equal(a.name, b.name);
    if (Math.hypot(a.head[0] - b.head[0], a.head[1] - b.head[1], a.head[2] - b.head[2]) > 1)
      movedBones++;
  }
  assert.ok(movedBones > 80, `only ${movedBones} of 163 bone heads differ between the two bodies`);

  // NOT LINEARITY. MakeHuman's macros redistribute proportions rather than scaling uniformly, so
  // "bone length is proportional to stature" is FALSE here and asserting it would lock in a claim the
  // data does not support. What IS true is that the bones and the surface move together: the ratio of
  // any bone's length to the body's stature is a number that CHANGES, and the direction is consistent.
  const lengthOf = (rig, name) => {
    const bone = rig.armature.bones[rig.boneIndex.get(name)];
    return Math.hypot(
      bone.tail[0] - bone.head[0],
      bone.tail[1] - bone.head[1],
      bone.tail[2] - bone.head[2],
    );
  };
  const statureRatio = male.body.statureMm / female.body.statureMm;
  let ratiosDifferingFromStature = 0;
  for (const name of ["thigh.L", "shin.L", "upper_arm.L", "forearm.L", "spine.3", "neck"]) {
    const ratio = lengthOf(male.rig, name) / lengthOf(female.rig, name);
    if (Math.abs(ratio - statureRatio) > 0.01) ratiosDifferingFromStature++;
  }
  assert.ok(
    ratiosDifferingFromStature >= 4,
    `${ratiosDifferingFromStature} of 6 bones scale differently from stature — if this is 0 the macro ` +
      `system has become a uniform scale, which is exactly the thing that is not true of it`,
  );
});

test("landmarks are bone frames, they mirror, and they follow a pose", () => {
  const { rig } = neutralRig();
  const marks = landmarkMap(landmarks(rig));
  assert.equal(marks.size, LANDMARK_SITES.length);

  // Every landmark is a real position inside the rig, and the sided ones mirror.
  for (const [id, mark] of marks) {
    const other = id.endsWith(".L")
      ? marks.get(`${id.slice(0, -2)}.R`)
      : id.endsWith(".R")
        ? marks.get(`${id.slice(0, -2)}.L`)
        : mark;
    assert.ok(other, `landmark ${id} has no mirror`);
    assert.ok(Math.abs(mark.position[0] + other.position[0]) < 1e-9, `${id} x`);
    assert.ok(Math.abs(mark.position[1] - other.position[1]) < 1e-9, `${id} y`);
  }

  // The vertical ordering is anatomy, and it is the assertion a swapped head/tail fails.
  const y = (id) => marks.get(id).position[1];
  assert.ok(y("crown") > y("head"), "the crown is above the atlanto-occipital joint");
  assert.ok(y("head") > y("neck"), "the head sits above the neck");
  assert.ok(y("neck") > y("chest"));
  assert.ok(y("chest") > y("waist"));
  assert.ok(y("waist") > y("pelvis"));
  assert.ok(y("shoulder.L") > y("elbow.L"));
  assert.ok(y("elbow.L") > y("wrist.L"));
  assert.ok(y("wrist.L") > y("index_tip.L"));
  assert.ok(y("hip.L") > y("knee.L"));
  assert.ok(y("knee.L") > y("ankle.L"));
  assert.ok(y("ankle.L") > 0, "the ankle is above the floor");

  // A frame is orthonormal, so it is usable as a fitting frame and not just a point.
  for (const mark of marks.values()) {
    const columns = [
      [mark.frame[0], mark.frame[1], mark.frame[2]],
      [mark.frame[4], mark.frame[5], mark.frame[6]],
      [mark.frame[8], mark.frame[9], mark.frame[10]],
    ];
    for (const c of columns) assert.ok(Math.abs(Math.hypot(...c) - 1) < 1e-9, mark.id);
  }

  // Under a pose the wrist follows the elbow, and the shoulder — upstream of the rotated bone — does
  // not move at all. That is the whole reason `landmarks` takes a pose rather than reading rest ends.
  const elbowBone = rig.armature.bones[rig.boneIndex.get("forearm.L")];
  const posedMarks = landmarkMap(landmarks(rig, { [elbowBone.id]: { rot: [0, 0, 60] } }));
  const shift = (id) =>
    Math.hypot(
      posedMarks.get(id).position[0] - marks.get(id).position[0],
      posedMarks.get(id).position[1] - marks.get(id).position[1],
      posedMarks.get(id).position[2] - marks.get(id).position[2],
    );
  assert.ok(shift("wrist.L") > 10, `the wrist moved ${shift("wrist.L")} mm`);
  assert.ok(shift("index_tip.L") > 10);
  assert.ok(shift("shoulder.L") < 1e-9, "the shoulder is upstream of the elbow and must not move");
  assert.ok(shift("wrist.R") < 1e-9, "the other arm must not move");
});

test("GIRTH GROUND TRUTH: a cylinder of radius r measures 2πr, and a hull bridges a concavity", () => {
  // π comes from geometry, not from this file — the point of an external anchor. A tape measure is a
  // taut loop, so the second half checks the CONVEX HULL semantics: a deeply fluted cylinder still
  // measures its outer circumference, not its longer surface outline.
  const cylinder = (radius, segments, flute = 0) => {
    const positions = [];
    const indices = [];
    for (let ring = 0; ring < 2; ring++)
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const r = radius * (1 - flute * (i % 2));
        positions.push(Math.cos(a) * r, ring * 100 - 50, Math.sin(a) * r);
      }
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      indices.push(i, j, segments + i, j, segments + j, segments + i);
    }
    return {
      positions: Float64Array.from(positions),
      uvs: new Float64Array(0),
      indices: Uint32Array.from(indices),
      // Identity: this fixture has no UV seams, so each surface vertex IS its own base vertex. The
      // loop adjacency is keyed off this, so zeroing it would collapse every edge onto one key.
      sourceVertex: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    };
  };

  for (const segments of [64, 256, 1024]) {
    const measured = girthAt(cylinder(100, segments), [0, 0, 0], [0, 1, 0]).circumferenceMm;
    // An n-gon inscribed in a circle has perimeter 2·n·r·sin(π/n) — the exact value the section IS,
    // so the tolerance shrinks with the tessellation instead of being a constant slack.
    const exact = 2 * segments * 100 * Math.sin(Math.PI / segments);
    assert.ok(Math.abs(measured - exact) < 1e-6, `${segments}-gon: ${measured} vs ${exact}`);
    assert.ok(measured < 2 * Math.PI * 100, "an inscribed polygon is shorter than its circle");
    assert.ok(measured > 2 * Math.PI * 100 * 0.999, `${segments}-gon is ${measured}`);
  }

  // Flute every other vertex inward by 30%. The raw outline gets much longer; the hull is unchanged
  // to within the tessellation, because a taut tape rides the outer vertices.
  const fluted = girthAt(cylinder(100, 256, 0.3), [0, 0, 0], [0, 1, 0]).circumferenceMm;
  const round = girthAt(cylinder(100, 256), [0, 0, 0], [0, 1, 0]).circumferenceMm;
  assert.ok(Math.abs(fluted - round) / round < 0.02, `fluted ${fluted} vs round ${round}`);

  // A plane that misses the surface is 0 samples, which is a real answer and not a swallowed failure.
  const miss = girthAt(cylinder(100, 64), [0, 10_000, 0], [0, 1, 0]);
  assert.equal(miss.samples, 0);
  assert.equal(miss.circumferenceMm, 0);
});

test("every girth site closes round its bone, mirrors, and orders like a body", () => {
  const { body, rig } = neutralRig();
  const skin = makeHumanSkinWeights(body, rig);
  const girths = new Map(bodyGirths(rig, body.surface, skin).map((g) => [g.id, g]));
  assert.equal(girths.size, GIRTH_SITES.length);

  for (const [id, girth] of girths) {
    // A site that does not ENCIRCLE its bone has no circumference — `bodyGirths` throws on one, so
    // reaching here at all is the assertion, and this states it rather than leaving it implicit.
    assert.equal(girth.encircles, true, id);
    assert.ok(girth.samples > 10, `${id} sectioned only ${girth.samples} edges`);
    assert.ok(girth.circumferenceMm > 0, id);
  }

  // Left and right are the same body, so the same measurement — the mirror anchor applied to a
  // derived quantity rather than to a coordinate.
  for (const [id, girth] of girths) {
    if (!id.endsWith(".L")) continue;
    const other = girths.get(`${id.slice(0, -2)}.R`);
    // RELATIVE, and not bitwise: the in-plane basis a section is hulled in is derived from the bone
    // axis, so a mirrored site's basis is a rotation of its partner's rather than its reflection. A
    // hull perimeter is rotation-invariant in exact arithmetic and agrees to float precision in this
    // one — 1e-6 relative is sub-micron on a 580 mm thigh, far below any real asymmetry.
    assert.ok(
      Math.abs(girth.circumferenceMm - other.circumferenceMm) <= 1e-6 * girth.circumferenceMm,
      `${id}: ${girth.circumferenceMm} vs ${other.circumferenceMm}`,
    );
  }

  // Anatomical ORDERING — checked rather than exact values, because a number read off this code's own
  // output would lock in whatever it currently produces, bugs included.
  const mm = (id) => girths.get(id).circumferenceMm;
  assert.ok(mm("chest") > mm("waist"), `chest ${mm("chest")} vs waist ${mm("waist")}`);
  assert.ok(mm("hip") > mm("waist"));
  assert.ok(mm("waist") > mm("neck"));
  assert.ok(mm("thigh.L") > mm("calf.L"));
  assert.ok(mm("calf.L") > mm("forearm.L"));
  assert.ok(mm("upper_arm.L") > mm("forearm.L"));
  assert.ok(mm("forearm.L") > mm("wrist.L"));

  // Adult human scale, against published anthropometry rather than against ourselves: adult chest
  // girth runs roughly 800-1100 mm and head circumference 520-580 mm. Wide, because this is one
  // parameter point on one mesh and a tight band would be a percentile claim we have not earned.
  assert.ok(mm("chest") > 700 && mm("chest") < 1200, `chest ${mm("chest")} mm`);
  assert.ok(mm("head") > 450 && mm("head") < 650, `head ${mm("head")} mm`);
  assert.ok(mm("waist") > 550 && mm("waist") < 1100, `waist ${mm("waist")} mm`);
});

test("girths follow the body — and a wrong skin set is REFUSED, not measured", () => {
  const male = neutralRig({ gender: 1 });
  const female = neutralRig({ gender: 0 });
  const of = (r) =>
    new Map(
      bodyGirths(r.rig, r.body.surface, makeHumanSkinWeights(r.body, r.rig)).map((g) => [
        g.id,
        g.circumferenceMm,
      ]),
    );
  const m = of(male);
  const f = of(female);
  // The measurement responds to the macros, which is what makes it a measurement rather than a
  // constant: a male body is bigger everywhere the gender macro touches.
  for (const id of ["chest", "waist", "neck", "head", "upper_arm.L", "thigh.L", "calf.L"])
    assert.ok(m.get(id) > f.get(id), `${id}: male ${m.get(id)} vs female ${f.get(id)}`);
  // …and NOT everywhere. The hip is the one site where the female body is larger, which is the check
  // that "male is bigger" is a property of the mesh and not of the measurement being monotone in size.
  assert.ok(f.get("hip") > m.get("hip"), `hip: female ${f.get("hip")} vs male ${m.get("hip")}`);

  // MUST-FAIL CONTROL for the encirclement guard. Restricting the thigh to the femur bones alone
  // leaves the section OPEN at the inner thigh — 13 crossings whose hull perimeter is ~260 mm, a
  // number that reads perfectly well as a thigh and is less than half the real 581. It throws.
  const bone = houseBone(male.rig, "thigh.L");
  const axis = [
    bone.tail[0] - bone.head[0],
    bone.tail[1] - bone.head[1],
    bone.tail[2] - bone.head[2],
  ];
  const length = Math.hypot(...axis);
  const origin = [
    bone.head[0] + axis[0] * 0.25,
    bone.head[1] + axis[1] * 0.25,
    bone.head[2] + axis[2] * 0.25,
  ];
  const normal = [axis[0] / length, axis[1] / length, axis[2] / length];
  const skin = makeHumanSkinWeights(male.body, male.rig);
  const open = girthAt(
    male.body.surface,
    origin,
    normal,
    segmentSkin(male.rig, skin, ["thigh.L", "thigh.2.L"]),
  );
  assert.equal(open.encircles, false, "the femur-only thigh section unexpectedly closed");
  assert.ok(open.samples > 0, "the control must section SOMETHING, or it proves nothing");
  assert.equal(open.circumferenceMm, 0, "an open arc must report no circumference, not a short one");

  // And the same plane WITH the pelvis included closes, so the refusal is about the skin set and not
  // about the plane being wrong.
  const closed = girthAt(
    male.body.surface,
    origin,
    normal,
    segmentSkin(male.rig, skin, ["thigh.L", "thigh.2.L", "pelvis.L"]),
  );
  assert.equal(closed.encircles, true);
  assert.ok(closed.circumferenceMm > 500, `${closed.circumferenceMm} mm`);
});
