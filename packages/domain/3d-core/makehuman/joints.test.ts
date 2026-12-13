// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// THE REGRESSION TEST FOR THE BUG THAT SHIPPED.
//
// `packages/applets/human-body/run.sh` strips helper and joint-cube geometry, so every human GLB the platform
// has ever produced has no joints to rig against. The fix is an ordering constraint — morph all 19,158
// vertices, take the 125 centroids, THEN slice to the body — and an ordering constraint that nothing
// asserts is one that gets silently reintroduced by the next person who reads `sliceBody` and thinks it
// belongs earlier. So: the joint cubes are outside the body range, they MOVE when the body morphs, and
// asking for centroids after the slice fails loudly instead of returning something plausible.

import { test } from "node:test";
import assert from "node:assert/strict";

import { JOINT_GROUP_PREFIX, jointFrameMap, jointFrames, jointPosition } from "./joints";
import { morphBaseMesh, sliceBody, feetOnGround } from "./morph";
import { baseMesh, packedTarget } from "./test-support";

const CAUCASIAN_FEMALE_YOUNG = "macrodetails/caucasian-female-young.target";

test("all 125 joint cubes live OUTSIDE the body slice", () => {
  const base = baseMesh();
  const joints = base.groups.filter((g) => g.name.startsWith(JOINT_GROUP_PREFIX));
  assert.equal(joints.length, 125);

  let lowest = Number.POSITIVE_INFINITY;
  let highest = -1;
  for (const group of joints)
    for (const v of group.vertices) {
      lowest = Math.min(lowest, v);
      highest = Math.max(highest, v);
      // The whole problem in one assertion: not a single joint vertex survives a slice to [0, 13380).
      assert.ok(v >= base.bodyVertexCount, `joint vertex ${v} is inside the body range`);
    }
  // Measured on hm08: joint cubes occupy 13,606 … 19,157.
  assert.equal(lowest, 13606);
  assert.equal(highest, 19157);
  assert.equal(
    joints.reduce((n, g) => n + g.vertices.length, 0),
    1000,
  );
});

test("jointFrames REFUSES a body-sliced mesh", () => {
  const base = baseMesh();
  const sliced = sliceBody(base, Float64Array.from(base.positions));
  assert.equal(sliced.length, base.bodyVertexCount * 3);
  assert.throws(() => jointFrames(base, sliced), /before slicing/);
});

test("the joint frame computed BEFORE slicing differs from the rest pose — the cubes morph", () => {
  const base = baseMesh();
  const rest = jointFrameMap(jointFrames(base, Float64Array.from(base.positions)));

  const morphed = morphBaseMesh(base, [
    { path: CAUCASIAN_FEMALE_YOUNG, weight: 1, target: packedTarget(CAUCASIAN_FEMALE_YOUNG) },
  ]);
  const posed = jointFrameMap(jointFrames(base, morphed));

  assert.equal(rest.size, 125);
  assert.equal(posed.size, 125);

  let moved = 0;
  let worstMm = 0;
  for (const [name, before] of rest) {
    const after = posed.get(name);
    assert.ok(after, `joint ${name} vanished under the morph`);
    const d = Math.hypot(
      after.position[0] - before.position[0],
      after.position[1] - before.position[1],
      after.position[2] - before.position[2],
    );
    if (d > 0.01) moved++; // 0.01 dm = 1 mm
    worstMm = Math.max(worstMm, d * 100);
  }
  // If the joint cubes did not morph, a rig built on the rest pose would still fit any body and none of
  // this would matter. They do: nearly every joint moves, some by centimetres.
  assert.ok(moved > 100, `only ${moved} of 125 joints moved under a full macro target`);
  assert.ok(worstMm > 10, `largest joint displacement was only ${worstMm} mm`);

  // `joint-ground` is the static floor marker — vertices 19,150…19,157 carry no deltas in any macro
  // target, so it must NOT move. It is the negative control for the assertion above.
  const ground = posed.get("ground");
  if (ground) {
    const before = rest.get("ground");
    assert.ok(before);
    assert.deepEqual(Array.from(ground.position), Array.from(before.position));
  }
});

test("the ordering is what matters: slicing after the centroids changes nothing about them", () => {
  const base = baseMesh();
  const morphed = feetOnGround(
    base,
    morphBaseMesh(base, [
      { path: CAUCASIAN_FEMALE_YOUNG, weight: 1, target: packedTarget(CAUCASIAN_FEMALE_YOUNG) },
    ]),
  );
  const before = jointFrames(base, morphed);
  const sliced = sliceBody(base, morphed);
  const after = jointFrames(base, morphed);
  assert.deepEqual(after, before);
  // …and the surface the caller keeps is unaffected by having taken the centroids first. Free, in this
  // order, and impossible in the other.
  assert.equal(sliced.length, base.bodyVertexCount * 3);
  for (let i = 0; i < sliced.length; i++) assert.equal(sliced[i], morphed[i]);
});

test("every joint cube is 8 vertices and its centroid is inside its own bounding box", () => {
  const base = baseMesh();
  const positions = Float64Array.from(base.positions);
  for (const frame of jointFrames(base, positions)) {
    assert.equal(frame.vertexCount, 8, `${frame.name} is not an 8-vertex cube`);
    const group = base.groups.find((g) => g.name === `${JOINT_GROUP_PREFIX}${frame.name}`);
    assert.ok(group);
    for (let axis = 0; axis < 3; axis++) {
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const v of group.vertices) {
        lo = Math.min(lo, positions[v * 3 + axis]);
        hi = Math.max(hi, positions[v * 3 + axis]);
      }
      assert.ok(
        frame.position[axis] >= lo - 1e-12 && frame.position[axis] <= hi + 1e-12,
        `${frame.name} centroid axis ${axis} outside [${lo}, ${hi}]`,
      );
    }
  }
});

test("looking up a joint that does not exist throws rather than returning the origin", () => {
  const base = baseMesh();
  const frames = jointFrameMap(jointFrames(base, Float64Array.from(base.positions)));
  assert.throws(() => jointPosition(frames, "not-a-joint"), /no joint group/);
  // A real one from default.mhskel's vocabulary, to prove the map is keyed the way the rig import expects.
  assert.equal(jointPosition(frames, "pelvis").length, 3);
});
