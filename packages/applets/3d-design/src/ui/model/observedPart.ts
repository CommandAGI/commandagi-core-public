// A LINKED NATIVE PART, DRAWN FROM THE 3D SERVICE'S OBSERVATION OF IT.
//
// An assembly places a 3D document as a part (`Sensor mount.3d.tsx` places `Mounting bracket.3d.tsx`). Its solids need the b-rep
// kernel, which runs in the 3D service (`/observe`), not in the page; and the service rebuilds the ASSEMBLY's text
// with no linked parts (it has no files). So the part is observed on its own — its own text, the same `/observe`
// every document uses — and its bodies' triangles come back as one mesh in the part's frame, which the assembly's
// rebuild places like any mesh-linked part (`rebuild.ts` externalPart, `kind: "mesh"`): drawn, but not a b-rep of
// the assembly (not OCC-pickable, no booleans against it). Each body keeps its range of the mesh and its id (`bodies`),
// so the placement draws it as `<placement>/<body>`: what the assembly states of that body (hidden, its material) holds
// while the assembly itself still builds.

import { decodeMesh, type BodyMeshTransfer, type TransferableMesh } from "@commandagi/3d-core/mesh-transfer";
import { MeshStandardMaterial } from "three";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { LoadedPart, MeshBodyData } from "./rebuild";
import { buildAtlasUVs } from "../ui/paintAtlas";

/** One mesh from the observed bodies' triangles (their indices offset into one vertex list), or `null` when none. */
export function meshFromObservedBodies(
  meshes: readonly BodyMeshTransfer[],
  localMeshes: readonly MeshBodyData[] = [],
  document?: ThreeDDocument,
): Extract<LoadedPart, { kind: "mesh" }> | null {
  const decoded = [...meshes.map((m) => ({ ...decodeMesh(m), id: m.id })), ...localMeshes].filter((m) => m.indices.length > 0);
  if (decoded.length === 0) return null;
  // Each body's paint atlas: an observed body's from its B-rep faces, a body drawn here its own (it was unwrapped).
  const isLocal = new Set<unknown>(localMeshes);
  const atlases = decoded.map((m) => {
    const observed = isLocal.has(m) ? null : (m as TransferableMesh);
    const atlas = !observed ? m.uv : observed.faceGroups?.length && observed.uv?.length === (m.positions.length / 3) * 2 ? buildAtlasUVs(observed) : undefined;
    return atlas?.length === (m.positions.length / 3) * 2 ? atlas : null;
  });
  const hasAtlas = atlases.every((a) => a);
  // The part as one mesh (its bodies' vertices in one list) is made only when something reads it: each body is placed
  // from its own (`bodyMeshes`, rebuild.ts `linkedMeshBodies`), and a copy made for every placed document of bunker's
  // care unit doubled its triangles in the page (docs/next/3d-viewer-memory-and-draws.md, 2026-11-08).
  let whole: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; atlasUv: Float32Array | null } | null = null;
  const merged = () => {
    if (whole) return whole;
    let vertices = 0,
      indices = 0;
    for (const m of decoded) {
      vertices += m.positions.length;
      indices += m.indices.length;
    }
    const positions = new Float32Array(vertices),
      normals = new Float32Array(vertices),
      index = new Uint32Array(indices);
    const atlasUv = hasAtlas ? new Float32Array((vertices / 3) * 2) : null;
    let v = 0,
      i = 0;
    for (const [n, m] of decoded.entries()) {
      if (atlasUv) atlasUv.set(atlases[n]!, (v / 3) * 2);
      positions.set(m.positions, v);
      if (m.normals.length === m.positions.length) normals.set(m.normals, v);
      const base = v / 3;
      for (let k = 0; k < m.indices.length; k++) index[i + k] = m.indices[k]! + base;
      v += m.positions.length;
      i += m.indices.length;
    }
    return (whole = { positions, normals, indices: index, atlasUv });
  };
  const sourceMaterials: MeshStandardMaterial[] = [];
  const materialGroups: { start: number; count: number; materialIndex: number }[] = [];
  const bodies: { id: string; start: number; count: number }[] = [];
  const bodyMeshes: NonNullable<Extract<LoadedPart, { kind: "mesh" }>["bodyMeshes"]> = [];
  let start = 0;
  for (const [n, mesh] of decoded.entries()) {
    const local = localMeshes.find((candidate) => candidate === mesh);
    const material =
      local?.sourceMaterial ??
      document?.bodyMeta[mesh.id]?.material ??
      (local ? document?.bodyMeta[local.featureId]?.material : undefined);
    sourceMaterials.push(
      new MeshStandardMaterial({
        color: material?.color ?? "#9fa6ad",
        metalness: material?.metalness ?? 0.7,
        roughness: material?.roughness ?? 0.5,
        opacity: material?.opacity ?? 1,
        transparent: (material?.opacity ?? 1) < 1,
        depthWrite: (material?.opacity ?? 1) >= 0.75,
      }),
    );
    materialGroups.push({
      start,
      count: mesh.indices.length,
      materialIndex: sourceMaterials.length - 1,
    });
    bodies.push({ id: mesh.id, start, count: mesh.indices.length });
    bodyMeshes.push({
      positions: mesh.positions,
      normals: mesh.normals.length === mesh.positions.length ? mesh.normals : new Float32Array(mesh.positions.length),
      indices: mesh.indices,
      ...(hasAtlas ? { atlasUv: atlases[n]! } : {}),
      materialGroups: [{ start: 0, count: mesh.indices.length, materialIndex: n }],
    });
    start += mesh.indices.length;
  }
  const part = { kind: "mesh", sourceMaterials, materialGroups, bodies, bodyMeshes, ...(document ? { document } : {}) } as unknown as Extract<LoadedPart, { kind: "mesh" }>;
  const read: Array<"positions" | "normals" | "indices" | "atlasUv"> = ["positions", "normals", "indices", ...(hasAtlas ? (["atlasUv"] as const) : [])];
  for (const key of read)
    Object.defineProperty(part, key, { enumerable: true, get: () => merged()[key] ?? undefined });
  return part;
}
