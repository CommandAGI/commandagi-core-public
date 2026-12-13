import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { captureSceneMeshTarget } from "@commandagi/3d-core/scene-constraints";
import { buildSceneConstraintOverlay, pickSceneConstraintOverlay } from "./sceneConstraintOverlay";
test("actual ray picks authored vertex and persisted relation; unresolved topology has no fake glyph", () => {
  const doc = addFeature(newDocument("pick"), {
    id: "m",
    name: "Mesh",
    type: "meshBody",
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    indices: [0, 1, 2],
  });
  doc.sceneConstraints = {
    version: 1,
    variables: [],
    constraints: [
      {
        id: "d",
        kind: "distance",
        a: captureSceneMeshTarget(doc, "m", [0]),
        b: captureSceneMeshTarget(doc, "m", [1]),
        value: 4,
        tolerance: 0.001,
      },
    ],
  };
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 20), new THREE.Vector3(0, 0, -1));
  ray.params.Points.threshold = 0.2;
  const group = buildSceneConstraintOverlay(doc, "m", null, null);
  group.updateMatrixWorld(true);
  assert.deepEqual(pickSceneConstraintOverlay(group, ray), { sourceId: "m", key: "vertex:0" });
  ray.ray.origin.x = 5;
  assert.deepEqual(pickSceneConstraintOverlay(group, ray), { constraintId: "d" });
  const changed = structuredClone(doc);
  (changed.features.m as any).indices = [0, 2, 1];
  const missing = buildSceneConstraintOverlay(changed, null, null, null);
  assert.equal(missing.children.length, 0);
});
