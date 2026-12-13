// Decode a generated/imported GLB (ArrayBuffer) into flat triangle arrays for a `meshBody` feature.
// Runs in the browser at generation time (once), so the decoded geometry can be embedded in the document
// (keeping rebuild synchronous). Merges every mesh in the glTF scene into one buffer, baking node world
// transforms, and rescales the whole model to a sensible 3D size (max dimension → ~120mm) since
// generative models come in arbitrary unit scale. GLTFLoader is dynamically imported to keep it out of
// the server bundle (the 10 MiB Worker limit — same treatment as ThreeDModelViewer).
//
// `sceneToMesh` is the reusable extractor (also used by ./importMesh for OBJ/STL/PLY/3MF/glTF import).
import * as THREE from "three";
import {
  parseTriangleAsset,
  triangleAssetUnitScaleMm,
  type CompanionReader,
} from "../model/meshAsset";

const TARGET_MAX_MM = 120;

export interface DecodedMesh {
  positions: number[];
  indices: number[];
  normals: number[];
}

/** Merge every mesh in an Object3D → flat, world-baked triangle arrays. `rescale`:
 *  - "always" → fit to TARGET_MAX_MM (generated models, arbitrary units),
 *  - "auto"   → fit only if the model is absurdly small/large (imports: preserve real mm, fix meter-scale),
 *  - "none"   → preserve verbatim.
 *  Missing normals are computed. Null on no geometry. */
export function sceneToMesh(
  scene: THREE.Object3D,
  rescale: "always" | "auto" | "none" = "always",
): DecodedMesh | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertOffset = 0;
  const normalMat = new THREE.Matrix3();
  const tmp = new THREE.Vector3();

  scene.updateMatrixWorld(true);
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!(mesh as THREE.Mesh).isMesh || !mesh.geometry) return;
    const geo = mesh.geometry as THREE.BufferGeometry;
    const posAttr = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!posAttr) return;
    if (!geo.getAttribute("normal")) geo.computeVertexNormals();
    const world = mesh.matrixWorld;
    normalMat.getNormalMatrix(world);
    const nrmAttr = geo.getAttribute("normal") as THREE.BufferAttribute | undefined;

    for (let i = 0; i < posAttr.count; i++) {
      tmp.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(world);
      positions.push(tmp.x, tmp.y, tmp.z);
      if (nrmAttr) {
        tmp
          .set(nrmAttr.getX(i), nrmAttr.getY(i), nrmAttr.getZ(i))
          .applyMatrix3(normalMat)
          .normalize();
        normals.push(tmp.x, tmp.y, tmp.z);
      } else {
        normals.push(0, 0, 0);
      }
    }
    const index = geo.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) indices.push(index.getX(i) + vertOffset);
    } else {
      for (let i = 0; i < posAttr.count; i++) indices.push(i + vertOffset);
    }
    vertOffset += posAttr.count;
  });

  if (positions.length < 9 || indices.length < 3) return null;

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!,
      y = positions[i + 1]!,
      z = positions[i + 2]!;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const maxDim = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const doScale = rescale === "always" || (rescale === "auto" && (maxDim < 2 || maxDim > 50000));
  if (doScale) {
    // Fit to 3D size (max dim → TARGET_MAX_MM) and recenter on the origin.
    const cx = (minX + maxX) / 2,
      cy = (minY + maxY) / 2,
      cz = (minZ + maxZ) / 2;
    const s = TARGET_MAX_MM / maxDim;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = (positions[i]! - cx) * s;
      positions[i + 1] = (positions[i + 1]! - cy) * s;
      positions[i + 2] = (positions[i + 2]! - cz) * s;
    }
  }

  return { positions, indices, normals };
}

/** Parse GLB bytes with the same Draco/Meshopt-capable runtime used by every 3D import surface. */
export async function decodeGlb(
  buf: ArrayBuffer,
  readCompanion?: CompanionReader,
): Promise<DecodedMesh | null> {
  try {
    const parsed = await parseTriangleAsset(
      buf,
      new TextDecoder().decode(new Uint8Array(buf)),
      "glb",
      { readCompanion },
    );
    parsed.scene.scale.multiplyScalar(triangleAssetUnitScaleMm("glb"));
    return sceneToMesh(parsed.scene, "none");
  } catch {
    return null;
  }
}
