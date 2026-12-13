// The sky's direction per pixel (./skyDome.ts), as its vertex shader computes it: the screen's centre looks where the
// camera looks, its top edge up by half the field of view, and a corner right and up. A wrong rotation or projection
// drew the sky upside down or turned with no error a frame could show.
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { screenTriangle, skyFromClip } from "./skyDome";

const dirAt = (m: THREE.Matrix4, x: number, y: number) => {
  const v = new THREE.Vector4(x, y, 1, 1).applyMatrix4(m);
  return new THREE.Vector3(v.x / v.w, v.y / v.w, v.z / v.w).normalize();
};

test("the sky's pixels look where the drawing camera looks, from any place it stands", () => {
  // ENU in mm, z up: a camera 2 km east and 600 m up, looking north and level, as a ride's chase does.
  const camera = new THREE.PerspectiveCamera(60, 748 / 806, 1000, 7.5e7);
  camera.up.set(0, 0, 1);
  camera.position.set(2e6, 0, 6e5);
  camera.lookAt(2e6, 1e7, 6e5);
  camera.updateMatrixWorld();
  const m = new THREE.Matrix4();
  skyFromClip(camera, m);
  const centre = dirAt(m, 0, 0), top = dirAt(m, 0, 1), right = dirAt(m, 1, 1);
  assert.ok(centre.distanceTo(new THREE.Vector3(0, 1, 0)) < 1e-6, `centre ${centre.toArray()}`);
  assert.ok(Math.abs(THREE.MathUtils.radToDeg(Math.asin(top.z)) - 30) < 1e-4, `top ${top.toArray()}`);
  assert.ok(right.x > 0 && right.z > 0 && right.y > 0, `corner ${right.toArray()}`);
  // The triangle covers clip space: its corners reach past (1, 1) on both axes.
  const p = screenTriangle().getAttribute("position");
  assert.deepEqual([p.getX(1), p.getY(2)], [3, 3]);
});
