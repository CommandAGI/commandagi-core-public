/** The move gizmo shows one arrowhead per axis, on the positive end of its line (owner, 2026-11-21). */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { axisCenter, keepPositiveTranslateHandles } from "./gizmoHandles";

test("the translate gizmo keeps only each axis's positive arrowhead and its picker", () => {
  const controls = new TransformControls(new THREE.PerspectiveCamera());
  const root = (controls as unknown as { _gizmo: { gizmo: { translate: THREE.Object3D }; picker: { translate: THREE.Object3D } } })._gizmo;
  const negatives = (group: THREE.Object3D) =>
    group.children.filter((h) => ["X", "Y", "Z"].includes(h.name) && axisCenter(h, h.name.toLowerCase() as "x") < 0).length;
  assert.equal(negatives(root.gizmo.translate), 3, "three draws a negative arrowhead per axis");
  keepPositiveTranslateHandles(controls);
  assert.equal(negatives(root.gizmo.translate), 0);
  assert.equal(negatives(root.picker.translate), 0);
  for (const axis of ["X", "Y", "Z"]) {
    assert.equal(root.gizmo.translate.children.filter((h) => h.name === axis).length, 2, `${axis}: one arrowhead and its line`);
    assert.equal(root.picker.translate.children.filter((h) => h.name === axis).length, 1);
  }
  assert.ok(root.gizmo.translate.children.some((h) => h.name === "XY"), "the plane handles stay");
});
