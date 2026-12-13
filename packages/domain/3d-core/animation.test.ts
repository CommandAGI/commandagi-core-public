// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// Animation sampling + the sameTarget/bone-track dedup fix.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newAnimation,
  ensureTrack,
  addKey,
  sampleChannel,
  sampleArmaturePose,
  sameTarget,
} from "./animation";
import type { Channel } from "./animation";

test("bone targets dedup — ensureTrack reuses an existing bone track (regression: sameTarget bone case)", () => {
  let anim = newAnimation();
  const target = { kind: "bone", armatureId: "arm1", boneId: "boneA" } as const;
  const r1 = ensureTrack(anim, target, "boneA");
  anim = r1.anim;
  const r2 = ensureTrack(anim, target, "boneA"); // same bone again
  anim = r2.anim;
  assert.equal(r1.trackId, r2.trackId, "ensureTrack spawned a duplicate track for the same bone");
  assert.equal(anim.tracks.length, 1, "duplicate bone track created");
  // And a different bone gets its own track.
  anim = ensureTrack(anim, { kind: "bone", armatureId: "arm1", boneId: "boneB" }, "boneB").anim;
  assert.equal(anim.tracks.length, 2);
});

test("sameTarget distinguishes armature/bone", () => {
  assert.ok(
    sameTarget(
      { kind: "bone", armatureId: "a", boneId: "b" },
      { kind: "bone", armatureId: "a", boneId: "b" },
    ),
  );
  assert.ok(
    !sameTarget(
      { kind: "bone", armatureId: "a", boneId: "b" },
      { kind: "bone", armatureId: "a", boneId: "c" },
    ),
  );
  assert.ok(
    !sameTarget(
      { kind: "bone", armatureId: "a", boneId: "b" },
      { kind: "bone", armatureId: "z", boneId: "b" },
    ),
  );
});

test("sampleChannel: clamps outside the key range, smoothstep between keys, step holds", () => {
  const linearCh: Channel = {
    id: "value",
    keys: [
      { id: "k0", time: 0, value: 0, ease: "linear" },
      { id: "k1", time: 2, value: 10, ease: "linear" },
    ],
  };
  assert.equal(sampleChannel(linearCh, -1), 0); // clamp low
  assert.equal(sampleChannel(linearCh, 3), 10); // clamp high
  assert.equal(sampleChannel(linearCh, 1), 5); // linear midpoint
  const smoothCh: Channel = {
    id: "value",
    keys: [
      { id: "a", time: 0, value: 0, ease: "smooth" },
      { id: "b", time: 1, value: 1, ease: "smooth" },
    ],
  };
  assert.equal(sampleChannel(smoothCh, 0.5), 0.5); // smoothstep(0.5) = 0.5
  assert.ok(sampleChannel(smoothCh, 0.25)! < 0.25); // eased-in
  const stepCh: Channel = {
    id: "value",
    keys: [
      { id: "a", time: 0, value: 3, ease: "linear" },
      { id: "b", time: 1, value: 9, ease: "step" },
    ],
  };
  assert.equal(sampleChannel(stepCh, 0.99), 3); // step holds the previous value
  assert.equal(sampleChannel({ id: "value", keys: [] }, 0.5), null); // no keys → null
});

test("sampleArmaturePose gathers only keyed bone tracks for the armature", () => {
  let anim = newAnimation();
  const t = ensureTrack(anim, { kind: "bone", armatureId: "arm1", boneId: "bJoint" }, "bJoint");
  anim = t.anim;
  anim = addKey(anim, t.trackId, "rz", 0, 0);
  anim = addKey(anim, t.trackId, "rz", 1, 90);
  const pose = sampleArmaturePose(anim, "arm1", 0.5);
  assert.ok(pose["bJoint"], "bone pose missing");
  assert.ok(
    Math.abs(pose["bJoint"].rot![2] - 45) < 1e-6,
    `rz should ease to 45°, got ${pose["bJoint"].rot![2]}`,
  );
  // No leakage into a different armature.
  assert.deepEqual(sampleArmaturePose(anim, "other", 0.5), {});
});
