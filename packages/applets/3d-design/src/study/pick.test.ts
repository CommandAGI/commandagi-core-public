// THE PICK A CLICK WRITES — the study mode's `pickOf` names a face by its SIGNATURE, not by a place in space.
//
// The mistake it catches: a click writing `select: { normal, at }`. That is a query about geometry that stood where the
// face stood when the click happened, so the part's edit — the face moved, the plate got thicker — leaves the pick
// pointing at nothing, and a fixture or a load silently holds no face (or another one). The signature is the reference
// a fillet's picked face is found again by: the point, the normal and the area travel in the code, and the face is
// found again on the part as it is now (packages/applets/3d-design/src/ui/model/face-picks.ts).
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/study/pick.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { pickOf, faceDistance, type PartBody, type PartFace, type Vec3 } from "./model";
import { facePickProblem } from "../ui/model/face-picks";

/** A 10 × 10 plate: its top face at `topZ` and its bottom face at z = 0, two triangles each, at `x + dx`. */
function plate({ dx = 0, topZ = 2 }: { dx?: number; topZ?: number } = {}): { body: PartBody; top: PartFace; bottom: PartFace } {
  const xs = [0, 10], ys = [0, 10], zs = [topZ, 0];
  // The top face's four corners, then the bottom's; two triangles each (six indices a face).
  const positions = new Float32Array([
    ...xs.flatMap((x) => ys.map((y) => [x + dx, y, zs[0]!])).flat(),
    ...xs.flatMap((x) => ys.map((y) => [x + dx, y, zs[1]!])).flat(),
  ]);
  // Corner order in the positions: (0,0) (0,10) (10,0) (10,10) for each face.
  const indices = new Uint32Array([
    0, 1, 2, 2, 1, 3, // top
    4, 5, 6, 6, 5, 7, // bottom
  ]);
  const mesh = { positions, normals: new Float32Array(positions.length), indices };
  const area = 100; // 10 × 10 mm, not the code's output: the plate is that size
  const top: PartFace = { body: "body_0", index: 0, start: 0, count: 6, planar: true, normal: [0, 0, 1], centroid: [5 + dx, 5, topZ], area };
  const bottom: PartFace = { body: "body_0", index: 1, start: 6, count: 6, planar: true, normal: [0, 0, -1], centroid: [5 + dx, 5, 0], area };
  return { body: { id: "body_0", mesh, faces: [top, bottom] }, top, bottom };
}

const diagonal = Math.hypot(10, 10, 2);

test("a click on a face writes that face's signature: a point on it, its normal and its area, never a place in space", () => {
  const { body, top } = plate();
  const pick = pickOf(body, top, [3, 4, 2], diagonal);
  assert.deepEqual(pick, { kind: "face", signature: { point: [5, 5, 2], normal: [0, 0, 1], area: 100 } }, "the face's centroid, normal and area");
  assert.equal("select" in pick, false, "no geometric query: that is what an edit leaves behind");
  assert.equal(facePickProblem(pick), null, "the one reading of a pick accepts it (the kernel's faces op, `study check` and the run ask it)");
  // The point is ON the face it names (the signature finds the one face nearest it).
  assert.ok(faceDistance(body, top, pick.signature!.point) < 1e-6, "the signature's point lies on its face");
  // A click where the centroid is off the face (a non-convex face) writes the point clicked, which is on the face too.
  const off: PartFace = { ...top, centroid: [5, 5, 0], normal: [0, 0, 1] };
  const clicked: Vec3 = [7, 2, 2];
  assert.deepEqual(pickOf({ ...body, faces: [off] }, off, clicked, diagonal).signature!.point, [7, 2, 2], "the point clicked when the centroid is off the face");
});

test("the pick finds its face through an edit, where a place in space finds nothing", () => {
  const { body, top } = plate();
  const pick = pickOf(body, top, [5, 5, 2], diagonal);
  // The part is edited: the plate got 0.5 mm thicker (the same face, 0.5 mm higher). The pick's point travels in the
  // code and the nearest face is still the one it named — the rule face-picks.ts resolves a signature by.
  const thicker = plate({ topZ: 2.5 });
  const at: Vec3 = pick.signature!.point;
  assert.equal(at[2], 2);
  assert.ok(faceDistance(thicker.body, thicker.top, at) < 0.51, "the face it named is the nearest one after the edit");
  assert.ok(faceDistance(thicker.body, thicker.bottom, at) > faceDistance(thicker.body, thicker.top, at), "and it is nearer than the opposite face");
  // What the click used to write — a place in space — is on no face of the part after the edit: it names nothing.
  const old: Vec3 = [5, 5, 2];
  assert.ok(faceDistance(thicker.body, thicker.top, old) > 0.49, `the place in space is off the face it named: ${faceDistance(thicker.body, thicker.top, old)}`);
});
