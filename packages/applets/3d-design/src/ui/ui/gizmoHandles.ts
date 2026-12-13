import * as THREE from "three";
import type { TransformControls } from "three/examples/jsm/controls/TransformControls.js";

/**
 * three's translate gizmo draws each axis's line from the origin to +0.5 and puts an arrowhead at both +0.5 and -0.5,
 * so the negative arrowheads float, joined to nothing (owner, 2026-11-21). A move goes either way along an axis from
 * the one positive handle, so the negative arrowheads and their pickers are removed.
 */
export function keepPositiveTranslateHandles(controls: TransformControls): void {
  const root = (controls as unknown as { _gizmo?: { gizmo?: Record<string, THREE.Object3D>; picker?: Record<string, THREE.Object3D> } })._gizmo;
  for (const group of [root?.gizmo?.translate, root?.picker?.translate]) {
    if (!group) continue;
    for (const handle of [...group.children]) {
      const axis = ({ X: "x", Y: "y", Z: "z" } as const)[handle.name as "X" | "Y" | "Z"];
      if (axis && axisCenter(handle, axis) < 0) group.remove(handle);
    }
  }
}

/** Where a handle sits along its axis: three bakes each handle's offset into its geometry, so its position is 0. */
export function axisCenter(handle: THREE.Object3D, axis: "x" | "y" | "z"): number {
  const geometry = (handle as THREE.Mesh).geometry;
  if (!geometry) return 0;
  geometry.computeBoundingBox();
  return geometry.boundingBox!.getCenter(new THREE.Vector3())[axis];
}
