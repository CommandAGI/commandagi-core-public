import { Matrix4, type Object3D } from "three";
import type { BodyTransform } from "@commandagi/3d-core/materials";
import { bodyPlacementMatrix } from "@commandagi/3d-core/body-placement";

/** Ephemeral placement over evaluated geometry. Never edits vertex buffers or authored transforms. */
export class AnimationPlacement {
  private originals = new Map<Object3D, { matrix: Matrix4; auto: boolean }>();
  apply(
    entries: Array<{ object: Object3D; source?: BodyTransform; target?: BodyTransform }>,
  ): void {
    // Validate the whole sample before moving any object, so invalid imported placement is atomic.
    const placements = entries.map((entry) => ({
      ...entry,
      delta: bodyPlacementMatrix(entry.target).multiply(bodyPlacementMatrix(entry.source).invert()),
    }));
    const present = new Set(entries.map((entry) => entry.object));
    for (const object of this.originals.keys()) if (!present.has(object)) this.restore(object);
    for (const { object, delta } of placements) {
      let original = this.originals.get(object);
      if (!original) {
        if (object.matrixAutoUpdate) object.updateMatrix();
        original = { matrix: object.matrix.clone(), auto: object.matrixAutoUpdate };
        this.originals.set(object, original);
      }
      // Solid vertices already contain source placement; native mesh vertices do not. Compose in
      // the object's existing parent frame, preserving both the parent and its original local pose.
      object.matrixAutoUpdate = false;
      object.matrix.copy(delta).multiply(original.matrix);
      object.matrixWorldNeedsUpdate = true;
    }
  }
  private restore(object: Object3D): void {
    const original = this.originals.get(object);
    if (!original) return;
    object.matrix.copy(original.matrix);
    object.matrixAutoUpdate = original.auto;
    object.matrixWorldNeedsUpdate = true;
    this.originals.delete(object);
  }
  clear(): void {
    for (const object of this.originals.keys()) this.restore(object);
  }
}
