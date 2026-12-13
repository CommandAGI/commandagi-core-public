import { test } from "node:test";
import assert from "node:assert/strict";
import { depthAlong, nextStackId, stackFromRim, stackOf, suggestLength, threadsOf, type FastenerDraft } from "./fastener-draft";

// A 6 mm lid on a 6 mm base; the hole's rim is picked on the lid's top face (z = 12), its normal either way.
const lid = { min: [-30, -20, 6], max: [30, 20, 12] };
const draft = (patch: Partial<FastenerDraft> = {}): FastenerDraft => ({ id: "f1", standard: "iso-4762", thread: "M4", clamped: ["Lid"], washer: false, fit: "normal", ...patch });

test("a rim of the hole puts the stack on the face the person sees, its shank into the part, whichever rim and normal", () => {
  for (const normal of [[0, 0, 1], [0, 0, -1]])
    for (const z of [12, 6]) {
      // Looking down: the head is on the top face.
      assert.deepEqual(stackFromRim({ center: [10, 0, z], normal }, lid, [0, 0, -1]), { at: [10, 0, 12], axis: [0, 0, -1] });
      // Looking up from below: the head is on the bottom face.
      assert.deepEqual(stackFromRim({ center: [10, 0, z], normal }, lid, [0, 0, 1]), { at: [10, 0, 6], axis: [0, 0, 1] });
    }
  // With no view, the top rim leads into the part.
  assert.deepEqual(stackFromRim({ center: [10, 0, 12], normal: [0, 0, 1] }, lid), { at: [10, 0, 12], axis: [0, 0, -1] });
  assert.equal(depthAlong([10, 0, 12], [0, 0, -1], [lid]), 6, "the lid is 6 mm thick along the screw");
});

test("the suggested length is the shortest preferred one that engages 1.5 d in a tapped receiver, or passes through the nut", () => {
  const at: [number, number, number] = [10, 0, 12], axis: [number, number, number] = [0, 0, -1];
  // 6 mm of lid and 6 mm (1.5 × 4) of thread: 12 mm.
  assert.equal(suggestLength(draft({ at, axis, receiver: "Base" }), 6), 12);
  // A washer (0.8 mm for M4) lifts the head: 16 mm.
  assert.equal(suggestLength(draft({ at, axis, receiver: "Base", washer: true }), 6), 16);
  // Through 12 mm of plates into an M4 nut (3.2 mm) and two pitches beyond (1.4 mm): 16.6 mm → 20 mm.
  assert.equal(suggestLength(draft({ at, axis, nut: "iso-4032", grip: 12, clamped: ["Lid", "Base"] }), 12), 20);
});

test("a draft is an element once it has a hole, a receiver or a nut, and a length; until then it says what it needs", () => {
  assert.deepEqual(stackOf(draft({ clamped: [] })), { needs: "hole" });
  assert.deepEqual(stackOf(draft({ at: [0, 0, 12], axis: [0, 0, -1] })), { needs: "receiver" });
  assert.deepEqual(stackOf(draft({ at: [0, 0, 12], axis: [0, 0, -1], receiver: "Base" })), { needs: "length" });
  // The default axis and fit are left out of the code, as the SDK leaves defaults out.
  assert.deepEqual(stackOf(draft({ at: [0, 0, 12], axis: [0, 0, -1], receiver: "Base", length: 12, washer: true })), {
    stack: { id: "f1", part: "iso-4762-m4", length: 12, at: [0, 0, 12], clamped: ["Lid"], receiver: "Base", washer: "iso-7089-m4" },
  });
  assert.deepEqual(stackOf(draft({ thread: "M2.5", at: [0, 0, 12], axis: [1, 0, 0], nut: "iso-4035", grip: 9, length: 16, fit: "close" })), {
    stack: { id: "f1", part: "iso-4762-m2-5", length: 16, at: [0, 0, 12], axis: [1, 0, 0], clamped: ["Lid"], nut: "iso-4035-m2-5", grip: 9, fit: "close" },
  });
});

test("the library's threads and the next free id", () => {
  assert.ok(threadsOf("iso-4762").includes("M4") && !threadsOf("iso-10642").includes("M2"));
  assert.equal(nextStackId(["f1", "f3"]), "f2");
});
