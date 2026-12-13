import { test } from "node:test";
import assert from "node:assert/strict";
import { drawnShapes, isFloor, SceneShapes } from "./sceneShapes";

// so101-cube's declared scene (cloud://home/user-commandagi/global/simulations/so101-cube): the 3D app drew none of it.
const bodies = [
  { id: "ground", shape: { type: "box", hx: 3, hy: 3, hz: 0.1 }, at: [0, 0, -0.1], type: "fixed", color: [0.05, 0.11, 0.2] },
  { id: "bench", shape: { type: "box", hx: 0.3, hy: 0.22, hz: 0.02 }, at: [0, 0, 0.74], type: "fixed", color: [0.16, 0.2, 0.26] },
  { id: "pad-a", shape: { type: "box", hx: 0.03, hy: 0.03, hz: 0.001 }, at: [-0.09, -0.07, 0.761], type: "fixed" },
  { id: "cube", shape: { type: "box", hx: 0.0125, hy: 0.0125, hz: 0.0125 }, at: [-0.09, -0.07, 0.7745] },
  { id: "infeed-bench", shape: { type: "hulls" }, at: [0, 0, 0] },
  { id: "arm-unit", shape: { type: "box", hx: 0.1, hy: 0.1, hz: 0.1 }, at: [0, 0, 0] },
];

test("sceneShapes: a scene's bench, pads and cube are drawn; its floor, a unit's body and an unknown shape are not", () => {
  assert.equal(isFloor(bodies[0]!), true);
  assert.equal(isFloor(bodies[1]!), false);
  assert.deepEqual(drawnShapes(bodies, new Set(["arm-unit"])).map((b) => b.id), ["bench", "pad-a", "cube"]);
});

test("sceneShapes: drawn where declared in millimetres, moved by the world's frame, and back at rest without one", () => {
  const layer = new SceneShapes();
  layer.sync(drawnShapes(bodies, new Set()));
  const cube = layer.group.children.find((m) => m.userData.sceneBody === "cube")!;
  assert.deepEqual(cube.position.toArray().map((v) => Math.round(v * 10) / 10), [-90, -70, 774.5]);
  layer.pose((id) => (id === "cube" ? { p: [0.1, -0.06, 0.8], q: [0, 0, 0, 1] } : null));
  assert.deepEqual(cube.position.toArray().map((v) => Math.round(v)), [100, -60, 800]);
  layer.pose(null);
  assert.equal(Math.round(cube.position.x), -90);
  layer.dispose();
  assert.equal(layer.group.children.length, 0);
});
