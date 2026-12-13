import * as THREE from "three";
import {
  isBoardCodeFormat,
  requireLinkedModelFormat,
  type LinkedModelFormat,
} from "@commandagi/3d-core/linked-assets";
import type { ThreeDDocument, ExternalPartRef } from "@commandagi/3d-core/types";
import type { MaterialDef } from "@commandagi/3d-core/materials";
import type { OpGraph } from "@commandagi/document/graph";
import { gatherImports, gatherPythonFiles } from "@commandagi/document/code/imports";
import { openDeclared } from "./data-files";
import type { LoadedPart, MeshMaterialGroup } from "./rebuild";
import { parseTriangleAsset, triangleAssetUnitScaleMm, type CompanionReader } from "./meshAsset";
import { linkedPhysicsOf, type LinkedPhysics } from "../../sim/assetPhysics";

/** Result of the shared linked-model decoder. EDA and other scene adapters consume this same path. */
export interface ResolvedLinkedModel {
  format: LinkedModelFormat;
  geometry: LoadedPart;
  warnings: string[];
}

/** Domain adapters return native geometry without coupling the CAD package to their editor. */
export type LinkedDocumentDecoder = (
  bytes: ArrayBuffer,
  ref: Pick<ExternalPartRef, "id" | "fileId" | "fileName" | "importer">,
  readCompanion?: CompanionReader,
) => Promise<{ document: ThreeDDocument; warnings: string[] } | null>;

export interface FlatLinkedMesh {
  positions: number[];
  normals: number[];
  indices: number[];
  sourceUv?: number[];
  /** Each vertex's index in its file: the file's meshes' vertices numbered in order (what a cloth binding's pins name). */
  sourceVertex: number[];
  sourceMaterials: THREE.Material[];
  materialGroups: MeshMaterialGroup[];
}

function usdFeaturesScene(
  features: Array<{
    name: string;
    positions: number[];
    normals?: number[];
    indices: number[];
    uv?: number[];
  }>,
): THREE.Group {
  const scene = new THREE.Group();
  for (const feature of features) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(feature.positions, 3));
    if (feature.normals?.length === feature.positions.length) {
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(feature.normals, 3));
    }
    if (feature.uv?.length === (feature.positions.length / 3) * 2) {
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(feature.uv, 2));
    }
    geometry.setIndex(feature.indices);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ color: 0x9fa6ad, roughness: 0.55 }),
    );
    mesh.name = feature.name;
    scene.add(mesh);
  }
  return scene;
}

/** Convert a Three USDComposer scene (Y-up metres) into the 3D document's Z-up millimetre coordinates. */
export function usdSceneToZUpMm(scene: THREE.Object3D): THREE.Group {
  const converted = new THREE.Group();
  converted.matrixAutoUpdate = false;
  converted.matrix.set(1000, 0, 0, 0, 0, 0, -1000, 0, 0, 1000, 0, 0, 0, 0, 0, 1);
  converted.add(scene);
  return converted;
}

function materialDefinition(material: THREE.Material | undefined): MaterialDef | undefined {
  if (!material) return undefined;
  const pbr = material as THREE.MeshStandardMaterial;
  const color = pbr.color?.isColor ? `#${pbr.color.getHexString()}` : "#9fa6ad";
  return {
    preset: "custom",
    color,
    metalness: Number.isFinite(pbr.metalness) ? pbr.metalness : 0,
    roughness: Number.isFinite(pbr.roughness) ? pbr.roughness : 0.55,
    envIntensity: Number.isFinite(pbr.envMapIntensity) ? pbr.envMapIntensity : 0.8,
    ...(pbr.transparent || pbr.opacity < 1 ? { opacity: pbr.opacity } : {}),
  };
}

/**
 * Flatten node transforms while retaining each authored primitive/material range. Vertices are split at
 * source material boundaries deliberately: the paint-atlas unwrap may reorder connected charts, and
 * disconnected ranges ensure those ranges stay contiguous after that operation.
 */
export function sceneToLinkedMesh(scene: THREE.Object3D): FlatLinkedMesh | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const sourceUv: number[] = [];
  const sourceVertex: number[] = [];
  // The file's vertices before this mesh's: a vertex's index in the file is this plus its index in its mesh.
  let fileVertices = 0;
  const sourceMaterials: THREE.Material[] = [];
  const materialGroups: MeshMaterialGroup[] = [];
  const materialIndices = new Map<string, number>();
  const normalMatrix = new THREE.Matrix3();
  const point = new THREE.Vector3();
  let hasSourceUv = false;

  const retainMaterial = (material: THREE.Material): number => {
    const key = material.uuid;
    const existing = materialIndices.get(key);
    if (existing != null) return existing;
    const index = sourceMaterials.length;
    sourceMaterials.push(material);
    materialIndices.set(key, index);
    return index;
  };

  scene.updateMatrixWorld(true);
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geometry = mesh.geometry as THREE.BufferGeometry;
    const position = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!position) return;
    if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
    const normal = geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
    const uv = geometry.getAttribute("uv") as THREE.BufferAttribute | undefined;
    const index = geometry.getIndex();
    const elementCount = index?.count ?? position.count;
    const authoredMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (authoredMaterials.length === 0) {
      authoredMaterials.push(new THREE.MeshStandardMaterial());
    }
    const groups =
      geometry.groups.length > 0
        ? geometry.groups
        : [{ start: 0, count: elementCount, materialIndex: 0 }];
    normalMatrix.getNormalMatrix(mesh.matrixWorld);

    for (const group of groups) {
      const sourceMaterial =
        authoredMaterials[group.materialIndex ?? 0] ??
        authoredMaterials[0] ??
        new THREE.MeshStandardMaterial();
      const materialIndex = retainMaterial(sourceMaterial);
      const start = Math.max(0, group.start);
      const end = Math.min(elementCount, start + group.count);
      const outputStart = indices.length;
      for (let cursor = start; cursor + 2 < end; cursor += 3) {
        for (let corner = 0; corner < 3; corner++) {
          const sourceIndex = index ? index.getX(cursor + corner) : cursor + corner;
          sourceVertex.push(fileVertices + sourceIndex);
          point
            .set(position.getX(sourceIndex), position.getY(sourceIndex), position.getZ(sourceIndex))
            .applyMatrix4(mesh.matrixWorld);
          positions.push(point.x, point.y, point.z);
          if (normal) {
            point
              .set(normal.getX(sourceIndex), normal.getY(sourceIndex), normal.getZ(sourceIndex))
              .applyMatrix3(normalMatrix)
              .normalize();
            normals.push(point.x, point.y, point.z);
          } else {
            normals.push(0, 0, 0);
          }
          if (uv) {
            sourceUv.push(uv.getX(sourceIndex), uv.getY(sourceIndex));
            hasSourceUv = true;
          } else {
            sourceUv.push(0, 0);
          }
          indices.push(indices.length);
        }
      }
      const count = indices.length - outputStart;
      if (count > 0) {
        const previous = materialGroups.at(-1);
        if (
          previous &&
          previous.materialIndex === materialIndex &&
          previous.start + previous.count === outputStart
        ) {
          previous.count += count;
        } else {
          materialGroups.push({ start: outputStart, count, materialIndex });
        }
      }
    }
    fileVertices += position.count;
  });

  if (positions.length < 9 || indices.length < 3) return null;
  return {
    positions,
    normals,
    indices,
    ...(hasSourceUv ? { sourceUv } : {}),
    sourceVertex,
    sourceMaterials,
    materialGroups,
  };
}

function scaleMesh(mesh: FlatLinkedMesh, factor: number): LoadedPart {
  const positions = new Float32Array(mesh.positions);
  if (Math.abs(factor - 1) > 1e-12) {
    for (let i = 0; i < positions.length; i++) positions[i] = positions[i]! * factor;
  }
  return {
    kind: "mesh",
    positions,
    normals: new Float32Array(mesh.normals),
    indices: new Uint32Array(mesh.indices),
    sourceMaterial: materialDefinition(mesh.sourceMaterials[0]),
    ...(mesh.sourceUv ? { sourceUv: new Float32Array(mesh.sourceUv) } : {}),
    ...(mesh.sourceVertex ? { sourceVertex: new Uint32Array(mesh.sourceVertex) } : {}),
    sourceMaterials: mesh.sourceMaterials,
    materialGroups: mesh.materialGroups,
  };
}

/**
 * Decode one linked source into the synchronous geometry representation consumed by the rebuild.
 * All heavy format loaders are dynamic imports, keeping Three/loader code out of server bundles.
 * A 3D document is code: `runCode` runs it (default: the page's code worker) and its data files are read
 * through `readCompanion`.
 */
export async function resolveLinkedModel(
  bytes: ArrayBuffer,
  ref: Pick<ExternalPartRef, "id" | "fileId" | "fileName" | "path" | "importer" | "unitScaleMm" | "node">,
  options: {
    readCompanion?: CompanionReader;
    /** The largest texture a USD source's import carries at full size, in bytes (the `3d.textureCapMiB` setting). */
    maxTextureBytes?: number;
    decodeDocument?: LinkedDocumentDecoder;
    /** Runs a `.3d.tsx` (or `.3d.py`) by its name, given the files it imports (by paths in its name's frame). */
    runCode?: (source: string, fileName: string, files?: Record<string, string>) => Promise<OpGraph>;
  } = {},
): Promise<ResolvedLinkedModel> {
  // Throws when nothing can name the format — better an error on this component than handing its
  // bytes to whichever parser happened to be the default.
  const format = requireLinkedModelFormat(ref);
  if (format === "step" || format === "iges") {
    // The bytes go to the kernel as they are: a STEP file may be tens of megabytes, and a string of it is a second copy.
    const data = new Uint8Array(bytes);
    if (data.every((b) => b === 0x20 || (b >= 0x09 && b <= 0x0d))) throw new Error(`${format.toUpperCase()} linked model is empty.`);
    return { format, geometry: { kind: "solid", format, data }, warnings: [] };
  }
  if (format === "3dxml") {
    // One representation of the archive, the one the placement names (docs/formats.md § 3DXML): its XML triangles, in
    // millimetres. A binary one is refused by the reader, naming the node.
    const { threeDXmlMesh } = await import("@commandagi/world/threedxml.js");
    const source = ref.fileName ?? ref.path?.split("/").pop() ?? "file.3dxml";
    const mesh = await threeDXmlMesh(new Uint8Array(bytes), ref.node, { source });
    const material = mesh.color
      ? new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(mesh.color[0], mesh.color[1], mesh.color[2], THREE.SRGBColorSpace), opacity: mesh.color[3], transparent: mesh.color[3] < 1, roughness: 0.55 })
      : undefined;
    return {
      format,
      geometry: {
        kind: "mesh",
        positions: mesh.positions,
        normals: mesh.normals,
        indices: mesh.indices,
        ...(material ? { sourceMaterial: materialDefinition(material) } : {}),
      },
      warnings: [],
    };
  }
  if (format === "jt") {
    // One shape of the JT file, the one the placement names by its scene-graph object id (docs/formats.md § JT): its
    // finest LOD's triangles, in millimetres. A shape the reader does not decode is refused, naming the node.
    const { jtMesh } = await import("@commandagi/world/jt.js");
    const source = ref.fileName ?? ref.path?.split("/").pop() ?? "file.jt";
    const mesh = await jtMesh(new Uint8Array(bytes), ref.node, { source });
    const material = mesh.color
      ? new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(mesh.color[0], mesh.color[1], mesh.color[2], THREE.SRGBColorSpace), opacity: mesh.color[3], transparent: mesh.color[3] < 1, roughness: 0.55 })
      : undefined;
    return {
      format,
      geometry: {
        kind: "mesh",
        positions: mesh.positions,
        normals: mesh.normals,
        indices: mesh.indices,
        ...(material ? { sourceMaterial: materialDefinition(material) } : {}),
      },
      warnings: [],
    };
  }
  const text = new TextDecoder().decode(new Uint8Array(bytes));
  if (format === "3d") {
    // Run under its own name, with the files it imports read beside it (`readCompanion`): a placed part's
    // `./catalog.ts` is the one in the part's folder, and the sandbox reads no file itself.
    // Its own name is the file's name alone: a placement's `fileName` is a path from the placing document's folder
    // (`../library/building/frame.3d.tsx`), and imports framed by that path were read again from the part's folder.
    const name = (ref.fileName ?? ref.path ?? "part.3d.tsx").split("/").pop()!;
    const readText = async (uri: string) => {
      const raw = options.readCompanion ? await options.readCompanion(uri) : null;
      return raw ? new TextDecoder().decode(new Uint8Array(raw)) : null;
    };
    const run =
      options.runCode ??
      (async (source: string, path: string, files?: Record<string, string>) => {
        const { runInWorker } = await import("@commandagi/document/code");
        return (await runInWorker({ path, source, inputs: {}, ...(files ? { files } : {}) })).graph;
      });
    let graph: OpGraph = { id: "", nodes: {} } as OpGraph;
    if (text.trim()) {
      const files = await (/\.py$/i.test(name) ? gatherPythonFiles : gatherImports)(name, text, readText);
      graph = await run(text, name, Object.keys(files).length ? files : undefined);
    }
    return {
      format,
      geometry: {
        kind: "document",
        doc: await openDeclared(graph, async (path) => {
          const raw = options.readCompanion ? await options.readCompanion(path) : null;
          return raw ? new Uint8Array(raw) : null;
        }),
      },
      warnings: [],
    };
  }
  if (format === "kicad_pcb" || isBoardCodeFormat(format)) {
    const decoded = await options.decodeDocument?.(bytes, ref, options.readCompanion);
    if (!decoded)
      throw new Error(
        `${format} board links require a circuit-to-3D adapter before model resolution`,
      );
    return { format, geometry: { kind: "document", doc: decoded.document }, warnings: decoded.warnings };
  }
  if (format === "usd") {
    const { isUsda, isUsdCrate, parseUsda, parseUsdBinary, importUsdLayer } = await import(
      "@commandagi/app-3d-design/io/usd"
    );
    let scene: THREE.Object3D;
    let warnings: string[] = [];
    let physics: LinkedPhysics | undefined;
    const crate = isUsdCrate(new Uint8Array(bytes));
    if ((isUsda(text) || crate) && options.readCompanion) {
      // A SimReady asset's root layer (text or a binary crate) names its payloads and textures by relative
      // paths: they are read beside it.
      const readCompanion = options.readCompanion;
      // The warnings name the root layer as a person knows it: its file name, else its address's last part.
      const rootName = ref.fileName ?? ref.path?.split("/").pop() ?? "linked.usd";
      const composed = await importUsdLayer(rootName, crate ? new Uint8Array(bytes) : text, {
        fileName: ref.fileName,
        readAsset: (uri) => readCompanion(uri),
        ...(options.maxTextureBytes ? { maxTextureBytes: options.maxTextureBytes } : {}),
      });
      if (composed.feature?.type !== "meshBody") throw new Error(`${ref.fileName ?? "USD"} produced no triangle geometry`);
      scene = usdFeaturesScene([composed.feature]);
      warnings = composed.warnings;
      // Flattening keeps the triangles in their order, so the bodies' triangle ranges hold in the linked mesh.
      physics = linkedPhysicsOf(composed.physics, warnings);
    } else if (isUsda(text)) {
      const parsed = parseUsda(text, { fileName: ref.fileName });
      scene = usdFeaturesScene(Array.isArray(parsed) ? parsed : [parsed]);
      // The house USDA parser already emits Z-up millimetres.
    } else {
      const rich = parseUsdBinary(ref.fileName ?? "linked.usd", bytes);
      // USDComposer returns a Y-up/metres Three scene. Preserve its hierarchy/materials/textures and
      // convert at the scene root before flattening: (x,y,z) → (1000x,-1000z,1000y).
      scene = usdSceneToZUpMm(rich.scene);
    }
    const mesh = sceneToLinkedMesh(scene);
    if (!mesh) throw new Error(`${ref.fileName ?? "USD"} produced no triangle geometry`);
    return { format, geometry: { ...scaleMesh(mesh, 1), ...(physics ? { physics } : {}) }, warnings };
  }
  const parsed = await parseTriangleAsset(bytes, text, format, options);
  if (format === "ply" && parsed.hasFaces === false) {
    throw new Error(
      `${ref.fileName ?? "PLY"} contains vertices but no faces. Import it as a point cloud instead of linking it as a surface model.`,
    );
  }
  const mesh = sceneToLinkedMesh(parsed.scene);
  if (!mesh) throw new Error(`${ref.fileName ?? format} produced no triangle geometry`);
  return {
    format,
    geometry: scaleMesh(
      mesh,
      triangleAssetUnitScaleMm(format, ref.unitScaleMm, parsed.sourceUnitScaleMm),
    ),
    warnings: parsed.warnings,
  };
}
