import type * as THREE from "three";
import type { SourceMaterial, SourceMaterialGroup } from "@commandagi/3d-core/source-materials";
import { sceneToLinkedMesh } from "./linkedAsset";
import { serializeSourceMaterial } from "./sourceMaterialRuntime";

export interface SerializableImportedMesh {
  positions: number[];
  normals: number[];
  indices: number[];
  sourceUv?: number[];
  sourceMaterials?: SourceMaterial[];
  materialGroups?: SourceMaterialGroup[];
}

/**
 * Flatten a decoded scene for a direct `meshBody` import while retaining the same authored appearance
 * the linked runtime uses. Unlike a linked part, every material/texture must become document data now:
 * temporary blob URLs and Three objects cannot survive being written and reopened.
 */
export async function sceneToSerializableImportedMesh(
  scene: THREE.Object3D,
  unitScaleMm: number,
): Promise<SerializableImportedMesh | null> {
  const flat = sceneToLinkedMesh(scene);
  if (!flat) return null;
  if (Math.abs(unitScaleMm - 1) > 1e-12) {
    for (let index = 0; index < flat.positions.length; index++) {
      flat.positions[index] = flat.positions[index]! * unitScaleMm;
    }
  }
  const sourceMaterials = await Promise.all(flat.sourceMaterials.map(serializeSourceMaterial));
  return {
    positions: flat.positions,
    normals: flat.normals,
    indices: flat.indices,
    ...(flat.sourceUv ? { sourceUv: flat.sourceUv } : {}),
    ...(sourceMaterials.length > 0 ? { sourceMaterials } : {}),
    ...(flat.materialGroups.length > 0
      ? { materialGroups: flat.materialGroups.map((group) => ({ ...group })) }
      : {}),
  };
}
