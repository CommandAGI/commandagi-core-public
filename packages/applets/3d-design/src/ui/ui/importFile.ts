// Browser-side file import for the 3D editor: reads a user-picked File, transparently gunzips a `.gz`
// wrapper (DecompressionStream), and routes it to the right decoder:
//   • scientific / captured formats (.ply/.splat/.swc/.nrrd/.nhdr/.nii) → app-3d-design's pure parsers,
//     producing a gaussianSplat / pointCloud / skeleton / volume feature.
//   • triangle meshes (.glb/.gltf/.obj/.stl/.ply/.3mf/.fbx/.dae) → flat arrays for a meshBody feature.
//   • OpenUSD (.usda/.usd/.usdc/.usdz) → composed mesh geometry (→ a meshBody feature).
//   • solids (.step/.stp/.iges/.igs) → raw text for the OCC import feature.
//   • FreeCAD documents (.fcstd) → one OCC import feature per visible solid, its saved BRep (../model/fcstd.ts).
// Decoding happens ONCE here (client-side), so the decoded geometry embeds into the document and rebuild
// stays synchronous — the same contract decodeGlb established for generated meshes.
import { importScientificFile } from "@commandagi/app-3d-design/io/scientific";
import { importMolecularFile } from "@commandagi/app-3d-design/io/molecular";
import { importMolecularSimFile } from "@commandagi/app-3d-design/io/molecularSim";
import { importGraphFile } from "@commandagi/app-3d-design/io/graph";
import { importGdsFile } from "@commandagi/app-3d-design/io/gdsii";
import {
  importUsdFile,
  importUsdLayer,
  isUsda,
  isUsdCrate,
  parseUsdBinary,
} from "@commandagi/app-3d-design/io/usd";
import { parseKsplat, parseSpzRaw } from "@commandagi/app-3d-design/io/splatCompressed";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { deserializeDocument } from "@commandagi/3d-core/io";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { Feature } from "@commandagi/3d-core/types";
import { newId } from "@commandagi/3d-core/ids";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { fcstdShapes } from "../model/fcstd";
import {
  parseTriangleAsset,
  triangleAssetUnitScaleMm,
  type CompanionReader,
  type TriangleAssetFormat,
} from "../model/meshAsset";
import { sceneToMesh } from "./decodeGlb";
import {
  sceneToSerializableImportedMesh,
  type SerializableImportedMesh,
} from "../model/importedMeshAppearance";
import { usdSceneToZUpMm } from "../model/linkedAsset";

const SCI_EXT = ["swc", "splat", "nrrd", "nhdr", "nii"];
const MOL_EXT = ["pdb", "ent", "xyz", "mol", "sdf", "mol2", "cif", "mmcif"];
const MOLSIM_EXT = ["gro", "data", "lmp", "lammps"]; // MD structure (GROMACS / LAMMPS)
const GRAPH_EXT = ["graphml", "gml", "edges", "edgelist", "adj"]; // connectome / network
const GDS_EXT = ["gds", "gdsii", "gds2"]; // GDSII IC / mask layout (lithography)
const USD_EXT = ["usda", "usd", "usdc", "usdz"];
const MESH_EXT = ["glb", "gltf", "obj", "stl", "wrl", "vrml", "ply", "3mf", "fbx", "dae"];
const SOLID_EXT = ["step", "stp", "iges", "igs"];
const FCSTD_EXT = ["fcstd"];

/**
 * Captured, volumetric, molecular and network files: each is decoded straight into one feature (a volume, a splat, a
 * skeleton, a molecule, a graph, a layout), with no preview sheet. The tool row's Import takes them beside meshes.
 */
export const CAPTURE_EXTS = [...SCI_EXT, "ksplat", "spz", ...MOL_EXT, ...MOLSIM_EXT, ...GRAPH_EXT, ...GDS_EXT];

export type ImportedFile =
  | { kind: "document"; document: ThreeDDocument; warnings: string[] }
  | { kind: "feature"; feature: Feature; warnings?: string[] }
  | { kind: "solid"; data: string; format: "step" | "iges"; name: string }
  | { kind: "unsupported"; message: string };

async function readMaybeGzip(
  file: File,
): Promise<{ buffer: ArrayBuffer; text: string; baseName: string }> {
  let name = file.name;
  let buffer = await file.arrayBuffer();
  // .nii.gz / .swc.gz / etc. — inflate then continue as the inner format.
  if (name.toLowerCase().endsWith(".gz") && typeof DecompressionStream !== "undefined") {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
    buffer = await new Response(stream).arrayBuffer();
    name = name.slice(0, -3);
  }
  // Text is only meaningful for ascii formats (SWC / OBJ / STEP); harmless to decode otherwise.
  const text = new TextDecoder().decode(new Uint8Array(buffer));
  return { buffer, text, baseName: name };
}

async function decodeMesh(
  ext: string,
  buffer: ArrayBuffer,
  text: string,
  readCompanion?: CompanionReader,
): Promise<{ mesh: SerializableImportedMesh; warnings: string[]; hasFaces: boolean } | null> {
  const format = (ext === "vrml" ? "wrl" : ext) as TriangleAssetFormat;
  const parsed = await parseTriangleAsset(buffer, text, format, { readCompanion });
  const scale = triangleAssetUnitScaleMm(format, undefined, parsed.sourceUnitScaleMm);
  if (parsed.hasFaces === false) {
    parsed.scene.scale.multiplyScalar(scale);
    const points = sceneToMesh(parsed.scene, "none");
    return points ? { mesh: points, warnings: parsed.warnings, hasFaces: false } : null;
  }
  const mesh = await sceneToSerializableImportedMesh(parsed.scene, scale);
  return mesh ? { mesh, warnings: parsed.warnings, hasFaces: true } : null;
}

/** Route an already-read (and de-gzipped) buffer by its filename extension. Shared by file + URL import. */
async function routeBuffer(
  baseName: string,
  buffer: ArrayBuffer,
  text: string,
  options: {
    readCompanion?: CompanionReader;
    /** The largest texture a USD import carries at full size, in bytes (the `3d.textureCapMiB` setting). */
    maxTextureBytes?: number;
    importThreeD?: EditorSurfaceProps["importThreeD"];
    signal?: AbortSignal;
  } = {},
): Promise<ImportedFile> {
  try {
    const ext = baseName.toLowerCase().split(".").pop() ?? "";
    const stem = baseName.replace(/\.[^.]+$/, "") || baseName;
    // Wrap a parser's Feature|null result into an ImportedFile (naming it from the file stem).
    const feat = (f: Feature | null): ImportedFile => {
      if (!f) return { kind: "unsupported", message: `Couldn't parse ${baseName}` };
      f.name = stem;
      return { kind: "feature", feature: f };
    };

    if (ext === "blend") {
      if (!options.importThreeD)
        return {
          kind: "unsupported",
          message: "Blender import requires a host with authorized import compute",
        };
      options.signal?.throwIfAborted();
      const result = await options.importThreeD(new Uint8Array(buffer), baseName, options.signal);
      options.signal?.throwIfAborted();
      return {
        kind: "document",
        // The 3D service answers with the document's graph (the wire form, never a file).
        document: deserializeDocument(result.docText),
        warnings: result.warnings,
      };
    }
    if (SCI_EXT.includes(ext)) return feat(importScientificFile(baseName, buffer, text));
    if (ext === "ksplat") return feat(parseKsplat(buffer, baseName));
    if (ext === "spz") {
      // .spz is INTERNALLY gzip-compressed — inflate then parse the raw payload.
      let raw = buffer;
      const b0 = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
      if (b0[0] === 0x1f && b0[1] === 0x8b && typeof DecompressionStream !== "undefined") {
        raw = await new Response(
          new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip")),
        ).arrayBuffer();
      }
      return feat(parseSpzRaw(raw, baseName));
    }
    if (MOL_EXT.includes(ext)) return feat(importMolecularFile(baseName, text));
    if (MOLSIM_EXT.includes(ext)) return feat(importMolecularSimFile(baseName, text)); // GROMACS / LAMMPS
    if (GRAPH_EXT.includes(ext)) return feat(importGraphFile(baseName, text)); // connectome / network
    if (GDS_EXT.includes(ext)) return feat(importGdsFile(baseName, buffer)); // GDSII IC/mask layout
    if (USD_EXT.includes(ext)) {
      // `.usd` is deliberately ambiguous: inspect the content instead of trusting the suffix. USDA keeps
      // the dependency-free parser; crate/ZIP payloads keep their original bytes for the binary composer.
      const crate = isUsdCrate(new Uint8Array(buffer));
      if (ext === "usda" || isUsda(text) || (crate && options.readCompanion)) {
        // A SimReady-style asset is a SET of layers beside the file that was dragged in, text or binary
        // crates; compose them when the host can read the file's siblings, then carry the materials' PNG
        // textures.
        if (options.readCompanion) {
          const readCompanion = options.readCompanion;
          const imported = await importUsdLayer(baseName, crate ? new Uint8Array(buffer) : text, {
            fileName: baseName,
            readAsset: (uri) => readCompanion(uri),
            ...(options.maxTextureBytes ? { maxTextureBytes: options.maxTextureBytes } : {}),
          });
          if (!imported.feature)
            return { kind: "unsupported", message: `Couldn't parse ${baseName}` };
          imported.feature.name = stem;
          return { kind: "feature", feature: imported.feature, warnings: imported.warnings };
        }
        return feat(importUsdFile(baseName, text));
      }
      const rich = parseUsdBinary(baseName, buffer);
      const mesh = await sceneToSerializableImportedMesh(usdSceneToZUpMm(rich.scene), 1);
      if (!mesh) return { kind: "unsupported", message: `Couldn't decode ${baseName}` };
      return {
        kind: "feature",
        feature: {
          id: newId("feat"),
          name: stem,
          type: "meshBody",
          ...mesh,
          source: { fileName: baseName },
        } as Feature,
      };
    }
    // Ambiguous text extensions: try the more-specific interpretation first.
    if (ext === "json")
      return feat(importMolecularSimFile(baseName, text) ?? importGraphFile(baseName, text)); // cadnano DNA, else node-link graph
    if (ext === "csv" || ext === "tsv") return feat(importGraphFile(baseName, text)); // adjacency / edge list
    if (MESH_EXT.includes(ext)) {
      const decoded = await decodeMesh(ext, buffer, text, options.readCompanion);
      if (!decoded || decoded.mesh.positions.length < 9)
        return { kind: "unsupported", message: `Couldn't decode ${baseName}` };
      if (ext === "ply" && !decoded.hasFaces) {
        return feat(importScientificFile(baseName, buffer, text));
      }
      const feature = {
        id: newId("feat"),
        name: stem,
        type: "meshBody",
        positions: decoded.mesh.positions,
        indices: decoded.mesh.indices,
        normals: decoded.mesh.normals,
        sourceUv: decoded.mesh.sourceUv,
        sourceMaterials: decoded.mesh.sourceMaterials,
        materialGroups: decoded.mesh.materialGroups,
        source: { fileName: baseName },
      } as Feature;
      return { kind: "feature", feature, warnings: decoded.warnings };
    }
    if (FCSTD_EXT.includes(ext)) {
      const { shapes, warnings } = fcstdShapes(buffer);
      if (!shapes.length) return { kind: "unsupported", message: `${baseName} has no visible solid` };
      let document = newDocument(stem);
      for (const s of shapes)
        document = addFeature(document, { id: newId("feat"), name: s.label, type: "import", format: "brep", data: s.brep, operation: "new" } as Feature);
      return { kind: "document", document, warnings };
    }
    if (SOLID_EXT.includes(ext)) {
      if (!text.trim()) return { kind: "unsupported", message: `${baseName} is empty.` };
      const format: "step" | "iges" = ext === "iges" || ext === "igs" ? "iges" : "step";
      return { kind: "solid", data: text, format, name: stem };
    }
    return { kind: "unsupported", message: `Unsupported file type: .${ext}` };
  } catch (e) {
    return { kind: "unsupported", message: e instanceof Error ? e.message : "Import failed" };
  }
}

/** Decode a user-picked file into something the store can insert. Never throws. */
export async function importCadFile(
  file: File,
  options: { importThreeD?: EditorSurfaceProps["importThreeD"]; signal?: AbortSignal } = {},
): Promise<ImportedFile> {
  const { buffer, text, baseName } = await readMaybeGzip(file);
  return routeBuffer(baseName, buffer, text, options);
}

/** Decode an in-memory buffer (e.g. bytes read from a VFS file by id). `name` supplies the extension +
 *  default feature name; a `.gz` name is inflated transparently. */
export async function importCadBuffer(
  input: ArrayBuffer,
  name: string,
  options: {
    readCompanion?: CompanionReader;
    /** The largest texture a USD import carries at full size, in bytes (the `3d.textureCapMiB` setting). */
    maxTextureBytes?: number;
    importThreeD?: EditorSurfaceProps["importThreeD"];
    signal?: AbortSignal;
  } = {},
): Promise<ImportedFile> {
  try {
    let buffer = input;
    let baseName = name;
    if (baseName.toLowerCase().endsWith(".gz") && typeof DecompressionStream !== "undefined") {
      const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
      buffer = await new Response(stream).arrayBuffer();
      baseName = baseName.slice(0, -3);
    }
    const text = new TextDecoder().decode(new Uint8Array(buffer));
    return routeBuffer(baseName, buffer, text, options);
  } catch (e) {
    return { kind: "unsupported", message: e instanceof Error ? e.message : "Import failed" };
  }
}

