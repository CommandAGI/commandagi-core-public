// The `faces` op on the real kernel (docs/formats.md § studies: a face pick): what a study's fixtures and loads find,
// which the study mode draws and the fea kernel meshes. A pick by `createdBy` or `signature` follows its face through
// an edit that moves it; a geometric pick reads the faces as they stand; a placed body is read where it is placed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { TransferableMesh } from "@commandagi/3d-core/mesh-transfer";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { facesOf } from "../src/kernel-ops.js";
import { studyProblems } from "@commandagi/world/studies.js";
import { rebuildDocument } from "../src/rebuilds.js";
import { bodyFaces, partDiagonal, pickOf, type PartBody, type PartFace } from "@commandagi/app-3d-design/study/model.js";

/** A 100 × 40 × 10 plate with a Ø8 hole at `x`. */
function plate(x: number, moved?: ThreeDDocument["bodyMeta"], radius = 4): string {
  let doc = newDocument("Plate");
  doc = addFeature(doc, { id: "plate", name: "Plate", type: "box", center: [0, 0, 5], size: [100, 40, 10], operation: "new" } as never);
  doc = addFeature(doc, { id: "hole", name: "Hole", type: "cylinder", center: [x, 0, -1], axis: [0, 0, 1], radius, height: 12, operation: "cut" } as never);
  return serializeDocument(moved ? { ...doc, bodyMeta: moved } : doc);
}
const face = (select: Record<string, unknown>, signature?: unknown) => ({ kind: "face", select, ...(signature ? { signature } : {}) });
const only = (a: { faces?: unknown[]; refused?: string }) => {
  assert.ok(a.faces, `refused: ${a.refused}`);
  return a.faces as { body: string; index: number; type: string; center: number[]; area: number; normal: number[] }[];
};

test("geometric picks, a createdBy pick and a signature pick, before and after the hole moves", { timeout: 180_000 }, async () => {
  const picks = [
    face({ normal: [-1, 0, 0] }),
    face({ createdBy: "hole" }),
    face({ geometry: "cylinder", radius: { min: 3.99, max: 4.01 } }),
    face({ farthest: [0, 0, 1] }),
    face({ at: [50, 0, 5] }),
    // The wall's signature as a fillet's pick captures it: its centre of mass (on the axis) and its area.
    face({}, { point: [20, 0, 5], area: 2 * Math.PI * 4 * 10 }),
    face({ colour: "red" }),
    // The 3D document's face query, one vocabulary: an area range, and the words it does not have refused by name.
    face({ normal: [1, 0, 0], area: { min: 399, max: 401 } }),
    face({ type: "cylinder" }),
    face({ radius: 4 }),
    // Both end faces in one pick, as a fixture holds them (IC1-15).
    face({ any: [{ normal: [-1, 0, 0] }, { normal: [1, 0, 0] }] }),
  ];
  const before = (await facesOf({ docText: plate(20), picks })).picks;
  const end = only(before[0]!);
  assert.equal(end.length, 1);
  assert.deepEqual(end[0]!.center.map((c) => Math.round(c)), [-50, 0, 5]);
  assert.ok(Math.abs(end[0]!.area - 400) < 1e-6, `the end face is 40 × 10: ${end[0]!.area}`);
  const wall = only(before[1]!);
  assert.equal(wall.length, 1, "the hole made one face, its wall (the plate's top and bottom are the plate's)");
  assert.equal(wall[0]!.type, "cylinder");
  assert.ok(Math.abs(wall[0]!.center[0]! - 20) < 1e-6);
  assert.deepEqual(only(before[2]!).map((f) => f.index), [wall[0]!.index], "the radius pick finds the same wall");
  assert.equal(only(before[3]!).length, 1, "farthest along z: the top face");
  assert.equal(only(before[4]!).length, 1, "a point on the far end face");
  assert.deepEqual(only(before[5]!).map((f) => f.index), [wall[0]!.index], "the signature finds the wall");
  assert.match((before[6] as { refused: string }).refused, /select: "colour" is not a test/);
  assert.deepEqual(only(before[7]!).map((f) => f.center.map(Math.round)), [[50, 0, 5]], "the +x end, by its normal and its area");
  assert.match((before[8] as { refused: string }).refused, /select: "type" is not a test \(.*geometry/);
  assert.match((before[9] as { refused: string }).refused, /select: "radius" is a range \{ min\?, max\? \}/);
  assert.deepEqual(only(before[10]!).map((f) => Math.round(f.center[0]!)).sort((x, y) => x - y), [-50, 50], "any: the faces either select picks");

  const after = (await facesOf({ docText: plate(-20), picks })).picks;
  const moved = only(after[1]!);
  assert.equal(moved.length, 1);
  assert.ok(Math.abs(moved[0]!.center[0]! + 20) < 1e-6, `createdBy follows the wall to x = -20: ${moved[0]!.center}`);
  // A signature names the face by where it was, as a fillet's pick does: a near move is followed, a far one is not.
  assert.deepEqual(only(after[5]!), [], "40 mm away is beyond the signature's match");
  const nudged = (await facesOf({ docText: plate(22), picks: [picks[5]!, picks[1]!] })).picks;
  assert.deepEqual(only(nudged[0]!).map((f) => f.index), only(nudged[1]!).map((f) => f.index), "2 mm away the signature finds the wall");
});

test("a placed body: createdBy reads the faces where the body was built, and answers them where it is", { timeout: 180_000 }, async () => {
  const docText = plate(20);
  const body = (await facesOf({ docText, picks: [face({ createdBy: "hole" })] })).picks[0] as { faces: { body: string }[] };
  const id = body.faces[0]!.body;
  const placed = plate(20, { [id]: { transform: { position: [0, 0, 100], quaternion: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: 1, pivot: [0, 0, 5] } } } as never);
  const [wall] = (await facesOf({ docText: placed, picks: [face({ createdBy: "hole" })] })).picks;
  const f = only(wall!);
  assert.equal(f.length, 1);
  // Turned 90° about z round the pivot (0, 0, 5) and moved to z = 100: the wall's centre (20, 0, 5) is at (0, 20, 100).
  assert.deepEqual(f[0]!.center.map((c) => Math.round(c * 1000) / 1000), [0, 20, 100]);
});

/** The bodies a study's mode picks, as it builds them: the rebuild's triangles grouped by B-rep face (`bodyFaces`). */
async function pickable(docText: string): Promise<PartBody[]> {
  const { result } = await rebuildDocument(docText);
  return result.meshes.map(({ id, mesh }) => ({ id, mesh: mesh as TransferableMesh, faces: bodyFaces(id, mesh as TransferableMesh) }));
}

/** A point on a face: the middle of its first triangle, as a click on it lands. */
function onFace(body: PartBody, face: PartFace): [number, number, number] {
  const { positions: p, indices: ix } = body.mesh;
  const v = (k: number) => [p[ix[face.start + k]! * 3]!, p[ix[face.start + k]! * 3 + 1]!, p[ix[face.start + k]! * 3 + 2]!];
  const [a, b, c] = [v(0), v(1), v(2)];
  return [(a[0]! + b[0]! + c[0]!) / 3, (a[1]! + b[1]! + c[1]!) / 3, (a[2]! + b[2]! + c[2]!) / 3];
}

test("a click in the study mode writes a signature pick, which finds its face again after an edit", { timeout: 180_000 }, async () => {
  const docText = plate(20);
  const bodies = await pickable(docText);
  const body = bodies[0]!;
  const diagonal = partDiagonal(bodies);
  const end = body.faces.find((f) => f.planar && f.normal[0]! < -0.99)!;
  const endPick = pickOf(body, end, onFace(body, end), diagonal);
  assert.deepEqual(endPick.signature?.normal, [-1, 0, 0], "a flat face's pick says which way it faces");
  assert.deepEqual(only((await facesOf({ docText, picks: [endPick] })).picks[0]!).map((f) => f.index), [end.index]);

  const wall = body.faces.find((f) => !f.planar)!;
  assert.ok(wall, "the hole's wall is the plate's one curved face");
  const pick = pickOf(body, wall, onFace(body, wall), diagonal);
  assert.ok(pick.signature && !pick.select, `a click writes a signature, not a point query: ${JSON.stringify(pick)}`);
  assert.equal(pick.signature.normal, undefined, "a curved face's triangles cancel: its pick names no direction");
  const found = only((await facesOf({ docText, picks: [pick] })).picks[0]!);
  assert.deepEqual(found.map((f) => f.index), [wall.index]);

  // Edited as a study's revise edits a part: the hole 1 mm wider. The wall is re-cut and its area is a quarter larger;
  // the point the click wrote then is inside the hole, so the `at` query the mode wrote before this change finds nothing.
  const wider = plate(20, undefined, 5);
  const after = only((await facesOf({ docText: wider, picks: [pick] })).picks[0]!);
  assert.equal(after.length, 1, "the signature follows the wall through the wider hole");
  assert.equal(after[0]!.type, "cylinder");
  assert.ok(Math.abs(after[0]!.center[0]! - 20) < 1e-6);
  const point = { kind: "face", select: { at: pick.signature.point } };
  assert.deepEqual(only((await facesOf({ docText: wider, picks: [point] })).picks[0]!), [], "the point a click used to write is inside the hole now");

  // A hole 1 mm off where it was: the same face, within a signature's 5 mm reach.
  const moved = only((await facesOf({ docText: plate(21), picks: [pick] })).picks[0]!);
  assert.equal(moved.length, 1);
  assert.ok(Math.abs(moved[0]!.center[0]! - 21) < 1e-6, `follows the hole to x = 21: ${moved[0]!.center}`);
});

test("a fixture's region is judged against the faces the kernel finds, in the part's own coordinates", { timeout: 180_000 }, async () => {
  const docText = plate(20);
  const top = face({ normal: [0, 0, 1], farthest: [0, 0, 1] });
  const right = face({ normal: [1, 0, 0] });
  const study = {
    kind: "structural",
    part: "plate.3d.tsx",
    units: "mm-N-MPa-t",
    material: { grade: "S235JR" },
    fixtures: [
      // A patch on the plate's top face, and a box 30 mm above it that holds no node of it.
      { id: "patch", type: "fixed", faces: top, region: { inBox: { min: [42, -6, 9], max: [48, 6, 11] } } },
      { id: "latch", type: "fixed", faces: top, region: { inBox: { min: [0, 0, 40], max: [10, 10, 50] } } },
    ],
    loadCases: [{ id: "pull", loads: [{ type: "pressure", id: "right", faces: right, value: -10 }] }],
    mesh: { order: 2, size: 4, refine: [1, 0.8, 0.65] },
    criteria: [{ id: "stress", quantity: "vonMises.max", limit: 40 }],
  };
  const picks: unknown[] = [top, right];
  const answers = (await facesOf({ docText, picks })).picks;
  const of = (pick: unknown) => answers[picks.findIndex((p) => JSON.stringify(p) === JSON.stringify(pick))];
  const answered = of(top) as { faces: { bbox: { min: number[]; max: number[] } }[] };
  assert.deepEqual(answered.faces[0]!.bbox.min.map(Math.round), [-50, -20, 10], "the top face's box is the plate's, at z = 10");
  const regions = (studyProblems(study, [], { faces: of }) as { id: string; status: string; detail: string }[]).filter((p) => p.id.startsWith("region:"));
  assert.deepEqual(regions.map((p) => [p.id, p.status]), [["region:latch", "fail"]]);
  assert.match(regions[0]!.detail, /holds none of the faces it picks/);
});
