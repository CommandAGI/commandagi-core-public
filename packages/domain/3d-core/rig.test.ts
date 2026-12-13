// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// Skeletal-rig invariants: skinning matrices at the bind pose are identity, a rest deform reproduces the
// rest mesh, and a hand-computed 90° bone rotation moves a bound vertex to the expected place.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newArmature,
  addBone,
  skinMatrices,
  computeAutoWeights,
  deform,
  type Armature,
} from "./rig";
import type { ArmaturePose } from "./rig";

function mat4IsIdentity(m: number[], eps = 1e-9): boolean {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return m.every((v, i) => Math.abs(v - I[i]) < eps);
}

/** A two-bone chain: bone0 [0,0,0]→[0,10,0], bone1 [0,10,0]→[0,20,0] (both along +Y). */
function chain(): Armature {
  let arm = newArmature("test");
  arm = addBone(arm, { head: [0, 0, 0], tail: [0, 10, 0] }).arm;
  arm = addBone(arm, { head: [0, 10, 0], tail: [0, 20, 0] }).arm;
  return arm;
}

test("skinMatrices at the bind pose are all identity", () => {
  const arm = chain();
  const M = skinMatrices(arm, {});
  assert.equal(M.length, 2);
  for (const m of M)
    assert.ok(mat4IsIdentity(m, 1e-6), `bind-pose skinning matrix not identity: ${m}`);
});

test("deform at rest reproduces the rest mesh", () => {
  const arm = chain();
  const verts = new Float32Array([0, 5, 0, 1, 12, 0, -2, 18, 3]);
  const w = computeAutoWeights(verts, arm);
  const out = deform(verts, w, skinMatrices(arm, {}));
  for (let i = 0; i < verts.length; i++)
    assert.ok(
      Math.abs(out[i] - verts[i]) < 1e-4,
      `rest deform moved vertex ${i}: ${out[i]} vs ${verts[i]}`,
    );
});

test("a 90° bone rotation moves a bound vertex to the hand-computed place", () => {
  // A single root bone [0,0,0]→[0,1,0] (local +Y along the bone). Its bind frame has X-column = [0,0,1],
  // Z-column = [-1,0,0]. A vertex at the tail [0,1,0] is 1 unit along local +Y. Rotating the bone +90° about
  // its LOCAL Z takes local (0,1,0) → (-1,0,0), and the bind frame maps local −X → −[0,0,1] = [0,0,-1].
  let arm = newArmature("one");
  arm = addBone(arm, { head: [0, 0, 0], tail: [0, 1, 0] }).arm;
  const boneId = arm.bones[0].id;
  const verts = new Float32Array([0, 1, 0]); // exactly at the tail
  const weights = { influences: 1, boneIndex: [0], weight: [1] };
  const pose: ArmaturePose = { [boneId]: { rot: [0, 0, 90] } }; // 90° about local Z, in DEGREES
  const out = deform(verts, weights, skinMatrices(arm, pose));
  assert.ok(Math.abs(out[0] - 0) < 1e-5, `x: ${out[0]}`);
  assert.ok(Math.abs(out[1] - 0) < 1e-5, `y: ${out[1]}`);
  assert.ok(Math.abs(out[2] - -1) < 1e-5, `z: ${out[2]} expected -1`);
  // The rotation is rigid: the vertex stays 1 unit from the (unmoved) bone head.
  assert.ok(Math.abs(Math.hypot(out[0], out[1], out[2]) - 1) < 1e-5, "rotation was not rigid");
});
