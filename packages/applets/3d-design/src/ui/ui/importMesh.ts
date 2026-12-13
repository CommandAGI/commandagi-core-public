// Multi-format import for the 3D editor. Routes a picked file to the right decoder:
//   • STEP / IGES → exact B-rep (handed to the kernel via importGeometry),
//   • OBJ / STL / PLY / 3MF / glTF / GLB / FBX / DAE / 3DS → triangle meshes (→ a meshBody feature),
//   • USDA / USD / USDC / USDZ → composed OpenUSD mesh geometry,
//   • a faceless PLY/point set → offered as a point cloud,
//   • proprietary (.blend / .f3d / …) → flagged unsupported with guidance.
// Mesh loaders are dynamically imported so their code stays out of the server bundle (Worker size limit).
// The result is PARSED (not committed) so the ImportModal can preview it and let the user configure.

import * as THREE from "three";
import { importCadFile } from "./importFile";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { isUsda, parseUsda, parseUsdBinary } from "@commandagi/app-3d-design/io/usd";
import type { MeshBodyFeature } from "@commandagi/3d-core/types";
import { sceneToMesh, type DecodedMesh } from "./decodeGlb";
import {
  parseTriangleAsset,
  triangleAssetUnitScaleMm,
  type TriangleAssetFormat,
  type CompanionReader,
} from "../model/meshAsset";
import {
  sceneToSerializableImportedMesh,
  type SerializableImportedMesh,
} from "../model/importedMeshAppearance";
import { usdSceneToZUpMm } from "../model/linkedAsset";

export const IMPORT_ACCEPT =
  ".blend,.step,.stp,.iges,.igs,.wrl,.vrml,.obj,.stl,.ply,.3mf,.gltf,.glb,.usda,.usd,.usdc,.usdz,.fbx,.dae";

/** Human list for the picker tooltip / empty-state. */
export const IMPORT_FORMATS_LABEL =
  "Blender, STEP, IGES, WRL/VRML, OBJ, STL, PLY, 3MF, glTF, GLB, OpenUSD, FBX, DAE";

export interface MeshStats {
  verts: number;
  tris: number;
  /** Bounding-box size (mm) after import fit. */
  size: [number, number, number];
}

export type ImportParsed =
  | { kind: "document"; name: string; document: ThreeDDocument; warnings: string[] }
  | { kind: "brep"; format: "step" | "iges"; text: string; name: string }
  | {
      kind: "mesh";
      mesh: SerializableImportedMesh;
      name: string;
      stats: MeshStats;
      pointsCandidate: boolean;
      warnings: string[];
    }
  | { kind: "unsupported"; ext: string; name: string; message?: string };

function extOf(name: string): string {
  return name.toLowerCase().split(".").pop() ?? "";
}

/** Load a mesh file into a three Object3D + whether the source carried faces (else it's a point set). */
async function loadMeshObject(
  file: File,
  ext: string,
  readCompanion?: CompanionReader,
): Promise<{ mesh: SerializableImportedMesh; hadFaces: boolean; warnings: string[] } | null> {
  const format = (ext === "vrml" ? "wrl" : ext) as TriangleAssetFormat;
  if (!["glb", "gltf", "obj", "wrl", "stl", "ply", "3mf", "fbx", "dae"].includes(format)) {
    return null;
  }
  const bytes = await file.arrayBuffer();
  const text = new TextDecoder().decode(new Uint8Array(bytes));
  const parsed = await parseTriangleAsset(bytes, text, format, { readCompanion });
  const scale = triangleAssetUnitScaleMm(format, undefined, parsed.sourceUnitScaleMm);
  if (parsed.hasFaces === false) {
    parsed.scene.scale.multiplyScalar(scale);
    const points = sceneToMesh(parsed.scene, "none");
    return points ? { mesh: points, hadFaces: false, warnings: parsed.warnings } : null;
  }
  const mesh = await sceneToSerializableImportedMesh(parsed.scene, scale);
  if (!mesh) return null;
  return {
    mesh,
    hadFaces: true,
    warnings: parsed.warnings,
  };
}

/** Merge parsed USD mesh bodies (already mm + Z-up) into one DecodedMesh preview. Normals are taken
 *  verbatim when every part authored per-vertex normals, else recomputed from faces via three. */
function usdToDecoded(parts: MeshBodyFeature[]): DecodedMesh | null {
  const positions: number[] = [];
  const indices: number[] = [];
  const normals: number[] = [];
  const allHaveNormals = parts.every((p) => p.normals && p.normals.length === p.positions.length);
  let offset = 0;
  for (const p of parts) {
    positions.push(...p.positions);
    for (const i of p.indices) indices.push(i + offset);
    if (allHaveNormals) normals.push(...(p.normals as number[]));
    offset += p.positions.length / 3;
  }
  if (positions.length < 9 || indices.length < 3) return null;
  if (!allHaveNormals) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const n = geo.getAttribute("normal") as THREE.BufferAttribute;
    for (let i = 0; i < n.count; i++) normals.push(n.getX(i), n.getY(i), n.getZ(i));
  }
  return { positions, indices, normals };
}

function statsOf(mesh: DecodedMesh): MeshStats {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]!);
    maxX = Math.max(maxX, p[i]!);
    minY = Math.min(minY, p[i + 1]!);
    maxY = Math.max(maxY, p[i + 1]!);
    minZ = Math.min(minZ, p[i + 2]!);
    maxZ = Math.max(maxZ, p[i + 2]!);
  }
  const r = (n: number) => Math.round(n * 10) / 10;
  return {
    verts: p.length / 3,
    tris: mesh.indices.length / 3,
    size: [r(maxX - minX), r(maxY - minY), r(maxZ - minZ)],
  };
}

/** Parse a picked file → a preview the ImportModal renders (nothing is committed to the doc here). */
export async function parseImportFile(
  file: File,
  options: {
    readCompanion?: CompanionReader;
    importThreeD?: EditorSurfaceProps["importThreeD"];
    signal?: AbortSignal;
  } = {},
): Promise<ImportParsed> {
  const name = file.name;
  const ext = extOf(name);
  if (ext === "blend") {
    const result = await importCadFile(file, options);
    if (result.kind === "document") return { ...result, name };
    return {
      kind: "unsupported",
      name,
      ext,
      message:
        result.kind === "unsupported"
          ? result.message
          : "Blender import returned no native document",
    };
  }
  if (ext === "step" || ext === "stp")
    return { kind: "brep", text: await file.text(), format: "step", name };
  if (ext === "iges" || ext === "igs")
    return { kind: "brep", text: await file.text(), format: "iges", name };
  if (ext === "usda" || ext === "usd" || ext === "usdc" || ext === "usdz") {
    try {
      const bytes = await file.arrayBuffer();
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      let mesh: SerializableImportedMesh | null;
      if (ext === "usda" || isUsda(text)) {
        const parts = parseUsda(text, { fileName: name });
        mesh = usdToDecoded(Array.isArray(parts) ? parts : [parts]);
      } else {
        const rich = parseUsdBinary(name, bytes);
        mesh = await sceneToSerializableImportedMesh(usdSceneToZUpMm(rich.scene), 1);
      }
      if (mesh)
        return {
          kind: "mesh",
          mesh,
          name,
          stats: statsOf(mesh),
          pointsCandidate: false,
          warnings: [],
        };
    } catch (error) {
      return {
        kind: "unsupported",
        ext,
        name,
        message:
          error instanceof Error ? error.message : `Could not parse ${name} as OpenUSD geometry.`,
      };
    }
    return {
      kind: "unsupported",
      ext,
      name,
      message: `No renderable mesh geometry was found in ${name}.`,
    };
  }
  try {
    const loaded = await loadMeshObject(file, ext, options.readCompanion);
    if (loaded) {
      return {
        kind: "mesh",
        mesh: loaded.mesh,
        name,
        stats: statsOf(loaded.mesh),
        pointsCandidate: !loaded.hadFaces,
        warnings: loaded.warnings,
      };
    }
  } catch (error) {
    return {
      kind: "unsupported",
      ext,
      name,
      message: error instanceof Error ? error.message : `Could not import ${name}.`,
    };
  }
  return {
    kind: "unsupported",
    ext,
    name,
    message: `No supported triangle or point geometry was found in ${name}.`,
  };
}
