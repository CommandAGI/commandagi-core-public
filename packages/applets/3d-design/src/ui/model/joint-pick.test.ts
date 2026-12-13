// A picked face becomes a joint's refs, anchor and axis, and the <joint> element of the .3d.tsx carries them.
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/joint-pick.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { DynamicsJoint } from "@commandagi/3d-core/types";
import { documentOfGraph, writeBackThreeD } from "./code-source";
import { faceReference, jointWithFace } from "./joint-pick";
import { solveAssembly } from "@commandagi/3d-core/assembly";

const PLATE = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx", import.meta.url), "utf8");
const joint: DynamicsJoint = { id: "joint-1", kind: "revolute", a: "extrude1", b: "other", anchor: [0, 0, 0], axis: [0, 0, 1] };

test("a face picked for the moving body sets its ref, anchor and axis", () => {
  const next = jointWithFace(joint, "a", { body: "extrude1", point: [10.00004, 5, 8], normal: [0, 0, 2], label: "Top face" });
  assert.deepEqual(next.refA, { kind: "face", point: [10, 5, 8], direction: [0, 0, 1], label: "Top face" });
  assert.deepEqual(next.anchor, [10, 5, 8]);
  assert.deepEqual(next.axis, [0, 0, 1]);
  assert.equal(next.refB, undefined);
});

test("the second face sets its body and ref and leaves the anchor and axis of the first", () => {
  const first = jointWithFace(joint, "a", { body: "extrude1", point: [10, 5, 8], normal: [1, 0, 0] });
  const next = jointWithFace(first, "b", { body: "third", point: [-4, 0, 8], normal: [0, 1, 0] });
  assert.equal(next.b, "third");
  assert.deepEqual(next.refB, faceReference({ body: "third", point: [-4, 0, 8], normal: [0, 1, 0] }));
  assert.deepEqual(next.anchor, [10, 5, 8]);
  assert.deepEqual(next.axis, [1, 0, 0]);
});

test("with no face on the moving body, the other side's face gives the anchor and axis", () => {
  const next = jointWithFace(joint, "b", { body: "third", point: [3, 4, 5], normal: [0, 1, 0] });
  assert.deepEqual([next.anchor, next.axis], [[3, 4, 5], [0, 1, 0]]);
});

test("a face of the body the other side names turns the two sides round", () => {
  const first = jointWithFace(joint, "b", { body: "other", point: [1, 1, 1], normal: [0, 0, 1] });
  const next = jointWithFace(first, "a", { body: "other", point: [2, 2, 2], normal: [1, 0, 0] });
  assert.deepEqual([next.a, next.b], ["other", "extrude1"]);
  assert.deepEqual(next.refA?.point, [2, 2, 2]);
  assert.equal(next.refB, undefined);
  assert.deepEqual(next.anchor, [2, 2, 2]);
});

test("the picks are written into the <joint> element of the file, and the file runs back to them", () => {
  const graph = runCodeSource({ path: "Mounting plate.3d.tsx", source: PLATE, inputs: {} }).graph;
  const doc = documentOfGraph(graph);
  const picked = jointWithFace(
    jointWithFace({ id: "joint-1", kind: "revolute", a: "extrude1", anchor: [0, 0, 0], axis: [0, 0, 1] }, "a", { body: "extrude1", point: [30, 0, 3], normal: [1, 0, 0], label: "End face" }),
    "b", { body: "ground-block", point: [0, 0, 3], normal: [0, 0, 1] },
  );
  const after = structuredClone(doc);
  after.dynamics = { joints: [picked] };
  const r = writeBackThreeD(PLATE, graph, doc, after, "Mounting plate");
  if (r.kind !== "ok") assert.fail(r.reason);
  const element = /<joint\b[^>]*\/>/s.exec(r.text)?.[0] ?? "";
  assert.match(element, /refA=\{\{/, element);
  assert.match(element, /refB=\{\{/, element);
  const back = documentOfGraph(runCodeSource({ path: "Mounting plate.3d.tsx", source: r.text, inputs: {} }).graph).dynamics?.joints?.[0];
  assert.deepEqual(back?.refA, picked.refA);
  assert.deepEqual(back?.refB, picked.refB);
  assert.deepEqual(back?.anchor, [30, 0, 3]);
  assert.deepEqual(back?.axis, [1, 0, 0]);
});

test("the body a joint places and the joint's home are written into the file, and the file runs back to them", () => {
  const graph = runCodeSource({ path: "Mounting plate.3d.tsx", source: PLATE, inputs: {} }).graph;
  const doc = documentOfGraph(graph);
  const jointed = structuredClone(doc);
  // The plate turns a quarter turn about a hinge on its +X edge, from the world.
  jointed.dynamics = { joints: [{ id: "hinge", kind: "revolute", a: "extrude1", anchor: [30, 0, 0], axis: [0, 1, 0], home: Math.PI / 2 }] };
  const solved = solveAssembly(jointed, { bodies: [{ id: "extrude1", featureIds: ["extrude1", "fillet1", "extrude2"], centre: [0, 0, 3] }] });
  assert.equal(solved.refused, undefined);
  const r = writeBackThreeD(PLATE, graph, doc, solved.doc, "Mounting plate");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<joint\b[^>]*home=\{1\.57/s, r.text);
  assert.match(r.text, /<body\b[^>]*id="extrude1"[^>]*transform=\{\{/s, r.text);
  const back = documentOfGraph(runCodeSource({ path: "Mounting plate.3d.tsx", source: r.text, inputs: {} }).graph);
  assert.deepEqual(back.bodyMeta?.extrude1?.transform, solved.doc.bodyMeta?.extrude1?.transform);
  assert.equal(back.dynamics?.joints?.[0]?.home, Math.PI / 2);
  // The plate's centre (0, 0, 3), 30 mm from the hinge, swung a quarter turn about +Y round (30, 0, 0): (33, 0, 30).
  const t = back.bodyMeta!.extrude1!.transform!;
  assert.ok(Math.abs(t.position[0] - 33) < 1e-6 && Math.abs(t.position[2] - 30) < 1e-6, `placed at ${t.position}`);
});
