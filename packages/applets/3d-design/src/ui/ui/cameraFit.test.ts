// Run: cd packages/applets/3d-design && node --import tsx --test src/ui/ui/cameraFit.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PerspectiveCamera, Vector3 } from "three";
import { runCodeSource } from "@commandagi/document/code/runner";
import { boundsOf, framePose, shouldAutoFrame, unionBounds, wrapLabel, type Bounds, type Vec3 } from "./cameraFit";

// The file the bug was found on (desktop app, `tests/workbench/fixtures/drives/user-mock-linus`): four standoffs linked from spacer.stl
// (a 10 mm cube from the origin), a bracket the 3D service builds, and GD&T annotations around them.
const seed = fileURLToPath(new URL("../../../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware/", import.meta.url));
const graph = runCodeSource({ path: "Sensor mount.3d.tsx", source: readFileSync(seed + "Sensor mount.3d.tsx", "utf8"), inputs: {} }).graph as {
  nodes: Record<string, { type: string; inputs: Record<string, any> }>;
};
const nodes = Object.values(graph.nodes);
const standoffs: Bounds[] = nodes
  .filter((n) => n.type === "externalPart" && n.inputs.fileName === "spacer.stl")
  .map((n) => {
    const [x, y, z] = n.inputs.placement.position as [number, number, number];
    return { min: [x, y, z], max: [x + 10, y + 10, z + 10] };
  });
const annotations = nodes.find((n) => n.type === "3d.annotations")!.inputs.value as Array<Record<string, any>>;
/** Every point an annotation draws at: its anchors and where its label/leader goes. */
const annotationPoints: Vec3[] = annotations.flatMap((a) =>
  [a.anchor, a.a, a.b, a.center, a.vertex, a.rim]
    .filter((x) => x?.type === "point")
    .map((x) => x.at as Vec3)
    .concat([a.textAt, a.leaderTo].filter(Boolean) as Vec3[]),
);

/** Whether every point projects inside the perspective camera's view at this pose. */
function allInView(pose: { target: number[]; radius: number }, points: Vec3[], aspect: number, theta: number, phi: number) {
  const cam = new PerspectiveCamera(45, aspect, 0.1, 100000);
  cam.up.set(0, 0, 1);
  const t = new Vector3(...(pose.target as [number, number, number]));
  cam.position.set(
    t.x + pose.radius * Math.sin(phi) * Math.cos(theta),
    t.y + pose.radius * Math.sin(phi) * Math.sin(theta),
    t.z + pose.radius * Math.cos(phi),
  );
  cam.lookAt(t);
  cam.updateMatrixWorld(true);
  return points.every((p) => {
    const v = new Vector3(...p).project(cam);
    return Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && v.z < 1 && v.z > -1;
  });
}
const VIEWS: Array<[string, number, number]> = [
  ["iso", Math.PI * 0.25, Math.PI * 0.3],
  ["front", -Math.PI * 0.5, Math.PI * 0.5],
  ["right", 0, Math.PI * 0.5],
  ["top-ish", Math.PI * 0.5, 0.05],
];

test("Sensor mount: the first view and Fit frame the linked standoffs AND the annotations, in a wide or a narrow pane", () => {
  const bodies = unionBounds(...standoffs);
  assert.ok(bodies);
  assert.equal(standoffs.length, 4);
  const all = unionBounds(bodies, boundsOf(annotationPoints));
  const corners = (b: Bounds): Vec3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [
    i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
  for (const aspect of [828 / 807, 1.9, 0.45]) {
    const pose = framePose(all, { fovDeg: 45, aspect });
    for (const [name, theta, phi] of VIEWS) {
      assert.ok(allInView(pose, [...corners(bodies!), ...annotationPoints], aspect, theta, phi), `${name} at aspect ${aspect.toFixed(2)}`);
    }
  }
  // What it did before: bodies only, 1.4 × their diagonal whatever the pane — the annotations were off screen.
  const size = new Vector3(bodies!.max[0] - bodies!.min[0], bodies!.max[1] - bodies!.min[1], bodies!.max[2] - bodies!.min[2]);
  const before = { target: bodies!.min.map((v, i) => (v + bodies!.max[i]!) / 2), radius: Math.max(size.length() * 1.4, 10) };
  assert.equal(allInView(before, annotationPoints, 828 / 807, Math.PI * 0.25, Math.PI * 0.3), false, "the old rule cut the annotations off");
});

test("framing: nothing → the empty-scene default, a point → a minimum distance, never inside", () => {
  assert.deepEqual(framePose(null, { fovDeg: 45, aspect: 1 }), { target: [0, 0, 0], radius: 200 });
  const point = framePose(boundsOf([[5, 5, 5]]), { fovDeg: 45, aspect: 1 });
  assert.deepEqual(point.target, [5, 5, 5]);
  assert.equal(point.radius, 10);
  // A box's far corner is always farther from the camera's target than half its diagonal: the camera stands outside it.
  const box: Bounds = { min: [-500, -20, 0], max: [500, 20, 40] };
  const pose = framePose(box, { fovDeg: 45, aspect: 0.5 });
  assert.ok(pose.radius > Math.hypot(1000, 40, 40) / 2);
  assert.equal(boundsOf([[Number.NaN, 0, 0]]), null, "non-finite points are not content");
});

test("new geometry re-frames only a camera the person has not moved", () => {
  assert.equal(shouldAutoFrame({ contentChanged: true, hasContent: true, movedByPerson: false }), true, "linked parts arriving after open");
  assert.equal(shouldAutoFrame({ contentChanged: true, hasContent: true, movedByPerson: true }), false, "an orbit, pan or zoom makes the camera theirs");
  assert.equal(shouldAutoFrame({ contentChanged: false, hasContent: true, movedByPerson: false }), false, "a re-render of the same bodies");
  assert.equal(shouldAutoFrame({ contentChanged: true, hasContent: false, movedByPerson: false }), false);
});

test("a paragraph note's label wraps instead of spanning several part-widths", () => {
  const note = annotations.find((a) => a.type === "note")!.text as string;
  const lines = wrapLabel(note);
  assert.ok(lines.length > 3);
  assert.ok(lines.every((l) => l.length <= 36), JSON.stringify(lines));
  assert.equal(lines.join(" "), note.split(/\s+/).join(" "), "no word is lost");
  assert.deepEqual(wrapLabel("[ A ]"), ["[ A ]"]);
  assert.deepEqual(wrapLabel("x".repeat(40), 36), ["x".repeat(36), "xxxx"]);
});
