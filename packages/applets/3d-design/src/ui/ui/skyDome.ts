/**
 * The photoreal sky's geometry (./photorealGround): one triangle over the whole screen, each pixel's direction from the
 * camera that draws it. Its vertex shader takes `skyFromClip * (clip x, clip y, 1, 1)` and divides by w.
 */
import * as THREE from "three";

/** One triangle that covers the screen (clip x and y from -1 to 3). */
export function screenTriangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return g;
}
/** A camera's clip space to world directions: its rotation (no translation) times its inverse projection. */
export function skyFromClip(camera: THREE.Camera, out: THREE.Matrix4): void {
  out.extractRotation(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
}
