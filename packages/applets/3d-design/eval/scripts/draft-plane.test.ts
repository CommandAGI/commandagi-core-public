// A draft about a neutral plane anywhere, on several faces at once (impl.ts draft): the kernel drafts one face per call
// about the plane z = 0, so the shape is moved there and back and each face is found again after the one before it.
// The answer must be the one the plane at z = 0 gives for the same body moved by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getKernel } from "../src/kernel.js";

test("two faces drafted about a raised, tilted neutral plane equal the same draft done at the origin and moved", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const angle = (5 * Math.PI) / 180;
    // At the origin: a 40 × 40 × 20 box standing on z = 0, its ±X faces drafted about z = 0, pulled along +Z.
    const atOrigin = occ.makeBox([0, 0, 10], [40, 40, 20]);
    const facing = (s: number, axis: 0 | 1 | 2) => occ.getFaces(s).filter((f) => Math.abs(Math.abs(occ.faceNormal(f)[axis]) - 1) < 1e-9);
    const reference = occ.draft(atOrigin, facing(atOrigin, 0), [0, 0, 1], [0, 0, 0], angle, [0, 0, 1]);
    // The same box turned a quarter about Y, (x, y, z) → (z, y, −x), and moved: its ±X faces face ∓Z, and the neutral
    // plane and the pull turn and move with it.
    const turn = (s: number) => occ.translate(occ.rotate(s, [0, 0, 0], [0, 1, 0], Math.PI / 2), [5, -7, 11]);
    const moved = turn(atOrigin);
    const drafted = occ.draft(moved, facing(moved, 2), [1, 0, 0], [5, -7, 11], angle, [1, 0, 0]);
    const expected = turn(reference);
    assert.ok(Math.abs(occ.getVolume(drafted) - occ.getVolume(expected)) < 1e-6, `volume ${occ.getVolume(drafted)} against ${occ.getVolume(expected)}`);
    const a = occ.getBoundingBox(drafted), b = occ.getBoundingBox(expected);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(a.min[k]! - b.min[k]!) < 1e-6 && Math.abs(a.max[k]! - b.max[k]!) < 1e-6, `bounds ${JSON.stringify(a)} against ${JSON.stringify(b)}`);
    }
    assert.ok(Math.abs(occ.getVolume(reference) - 40 * 40 * 20) > 1, "the draft changed the body");
  });
});
