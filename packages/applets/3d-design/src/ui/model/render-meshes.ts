import { Matrix3, Vector3 } from "three";
import { bodyPlacementMatrix } from "@commandagi/3d-core/body-placement";
import { effectiveBodyMeta } from "./body-meta";
import type { RebuildResult } from "./rebuild";

/** Display/export triangles, including native meshes. Native meshes do not become OCC handles. */
export function renderMeshes(result: RebuildResult) {
  const meta = effectiveBodyMeta(result.doc, result);
  const meshes = [
    ...result.meshes,
    ...result.meshBodies.map((body) => {
      const placement = meta[body.id]?.transform;
      if (!placement) return { id: body.id, featureIds: [body.featureId], mesh: body };
      const matrix = bodyPlacementMatrix(placement),
        normalMatrix = new Matrix3().getNormalMatrix(matrix);
      const positions = new Float32Array(body.positions),
        normals = new Float32Array(body.normals),
        point = new Vector3();
      for (let i = 0; i < positions.length; i += 3)
        point.fromArray(body.positions, i).applyMatrix4(matrix).toArray(positions, i);
      for (let i = 0; i < normals.length; i += 3)
        point.fromArray(body.normals, i).applyMatrix3(normalMatrix).normalize().toArray(normals, i);
      return { id: body.id, featureIds: [body.featureId], mesh: { ...body, positions, normals } };
    }),
  ];
  for (const { mesh } of meshes) {
    if (!mesh.positions.every(Number.isFinite) || !mesh.normals.every(Number.isFinite))
      throw new Error("mesh export: positions or normals exceed finite range");
  }
  return meshes;
}
