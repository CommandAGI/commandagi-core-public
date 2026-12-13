import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { bodiesOf } from "./interiorView";

// 2026-11-24: the wet lab placed under a bench design drew its ceiling black. Its light was baked when the room's file
// was read, before its bodies were drawn; they came in draw batches, which the light's signature skipped, so the room
// was never baked again and its probes held what they saw over an empty floor. A batch that grows is a change; a unit a
// run's frame moves is not (a replay baked every frame).
test("the light's signature changes when a draw batch fills, not when a unit moves", () => {
  const box = new THREE.BoxGeometry(100, 100, 100), mat = new THREE.MeshStandardMaterial();
  const batches = new THREE.Group(), units = new THREE.Group(), arm = new THREE.Mesh(box, mat);
  units.add(arm);
  const batch = new THREE.BatchedMesh(8, 1000, 3000, mat);
  batches.add(batch);
  const before = bodiesOf([batches, units], units).sig;
  const g = batch.addGeometry(box);
  batch.addInstance(g);
  batch.addInstance(g);
  const filled = bodiesOf([batches, units], units).sig;
  assert.notEqual(filled, before, "the room's bodies arrived in a batch: bake again");
  arm.position.set(300, 0, 900);
  assert.equal(bodiesOf([batches, units], units).sig, filled, "a unit moved by a run's frame: keep the light");
});
