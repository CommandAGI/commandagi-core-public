// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import * as THREE from "three";
import { OBJExporter } from "three/examples/jsm/exporters/OBJExporter.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import type { MeshData } from "../kernel/occ/api";
import type { RebuildResult } from "./rebuild";

// The pure JSON (de)serialization now lives in @commandagi/app-3d-design (so the agent editor tools can
// (de)serialize a document's graph server-side). Re-exported here verbatim so existing importers
// (ui/App.tsx, ThreeDEditor.tsx, ui/TopMenu.tsx) keep importing them from this module unchanged.
export { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";

function meshGroup(meshes: { mesh: MeshData }[], scale = 1): THREE.Group {
  const group = new THREE.Group();
  for (const { mesh } of meshes) {
    if (mesh.positions.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(mesh.positions.slice(), 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(mesh.normals.slice(), 3));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices.slice(), 1));
    if (scale !== 1) geo.scale(scale, scale, scale);
    group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x9aa6b4 })));
  }
  return group;
}

export function meshesToObj(meshes: { mesh: MeshData }[]): string {
  return new OBJExporter().parse(meshGroup(meshes));
}

/**
 * Export glTF (text) or GLB (binary). glTF's unit is the metre (glTF 2.0 § 3.4) and a document's is the millimetre, so
 * the positions are written in metres: a 40 mm part is 0.04 in the file, and the importer (`triangleAssetUnitScaleMm`,
 * glTF = 1000 mm a unit) reads it back at 40 mm.
 */
export function meshesToGltf(
  meshes: { mesh: MeshData }[],
  binary: boolean,
): Promise<ArrayBuffer | string> {
  const group = meshGroup(meshes, 0.001);
  return new Promise((resolve, reject) => {
    new GLTFExporter().parse(
      group,
      (result) => resolve(result as ArrayBuffer | string),
      (err) => reject(err),
      { binary },
    );
  });
}

/** Concatenate all body meshes into a single binary STL. */
export function meshesToStl(meshes: { mesh: MeshData }[]): Uint8Array {
  let triCount = 0;
  for (const { mesh } of meshes) triCount += mesh.indices.length / 3;

  const buf = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buf);
  // 80-byte header left as zeros, then triangle count.
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (const { mesh } of meshes) {
    const { positions, normals, indices } = mesh;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3;
      const b = indices[i + 1] * 3;
      const c = indices[i + 2] * 3;
      // facet normal: average of the three vertex normals (good enough for STL).
      const nx = (normals[a] + normals[b] + normals[c]) / 3;
      const ny = (normals[a + 1] + normals[b + 1] + normals[c + 1]) / 3;
      const nz = (normals[a + 2] + normals[b + 2] + normals[c + 2]) / 3;
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);
      offset += 12;
      for (const v of [a, b, c]) {
        view.setFloat32(offset, positions[v], true);
        view.setFloat32(offset + 4, positions[v + 1], true);
        view.setFloat32(offset + 8, positions[v + 2], true);
        offset += 12;
      }
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }
  return new Uint8Array(buf);
}

export function exportStep(result: RebuildResult): string | null {
  const shapes = result.bodies.map((b) => b.shape);
  if (shapes.length === 0) return null;
  return result.occ.exportSTEP(shapes, true);
}

/** STEP of one body (by id) or the whole model (id omitted) — subtractive CAM needs exact B-rep solids,
 *  not a mesh, so the Fabrication panel exports this for mill/drill/laser ops (part-level like the STL). */
export function exportStepBodies(result: RebuildResult, bodyId?: string | null): string | null {
  const shapes = (bodyId ? result.bodies.filter((b) => b.id === bodyId) : result.bodies).map(
    (b) => b.shape,
  );
  if (shapes.length === 0) return null;
  return result.occ.exportSTEP(shapes, true);
}
