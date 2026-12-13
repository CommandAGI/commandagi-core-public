/**
 * Browser-side binary OpenUSD importer.
 *
 * Three's USDLoader supplies the actual USDC crate reader and USD composition engine. This adapter
 * validates USDZ before decompression, converts the composed Three scene into the 3D document's Z-up/mm mesh
 * convention, and retains scene hierarchy plus PBR/texture metadata for richer import callers.
 * It uses ArrayBuffer, TextDecoder, Blob/Image (inside USDLoader), and fflate only — no Node APIs.
 */

import { unzipSync } from "fflate";
import {
  BufferGeometry,
  Material,
  Matrix3,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  Object3D,
  Texture,
  Vector3,
} from "three";
// @ts-ignore Three r184 ships these browser modules without public declaration files. The narrow
// adapter declarations in usdThreeInternals.d.ts type this package; consumers compiling our source
// still need the suppression at the upstream module boundary.
import { USDAParser } from "three/examples/jsm/loaders/usd/USDAParser.js";
// @ts-ignore See the upstream declaration note above.
import { USDComposer } from "three/examples/jsm/loaders/usd/USDComposer.js";
import { newId } from "@commandagi/3d-core/ids";
import { CrateParser } from "./usdCrate";
import type { Feature, MeshBodyFeature } from "@commandagi/3d-core/types";

const USDC_MAGIC = new Uint8Array([0x50, 0x58, 0x52, 0x2d, 0x55, 0x53, 0x44, 0x43]);
const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const MAX_USDZ_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

export interface UsdStageMetadata {
  format: "usdc" | "usdz";
  /** Authored stage axis as reported by the composed root. */
  upAxis: "Y" | "Z";
  /** Authored source metres represented by one source unit. */
  metersPerUnit: number;
  /** Root layer path inside a USDZ package. */
  rootLayer?: string;
}

export interface UsdTextureMetadata {
  role:
    | "baseColor"
    | "normal"
    | "roughness"
    | "metalness"
    | "occlusion"
    | "emissive"
    | "specularColor";
  name?: string;
  source?: string;
  embedded: boolean;
  colorSpace?: string;
  channel?: number;
  wrapS?: number;
  wrapT?: number;
}

export interface UsdMaterialMetadata {
  id: string;
  name?: string;
  baseColor?: string;
  emissive?: string;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  alphaTest?: number;
  ior?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  textures: UsdTextureMetadata[];
}

export interface UsdHierarchyNode {
  path: string;
  parentPath: string | null;
  name: string;
  objectType: string;
  /** Three/USD-composed local transform, column-major. */
  localMatrix: number[];
  /** Composed world transform converted into Z-up millimetres, column-major. */
  worldMatrixMmZUp: number[];
  featureId?: string;
  materialIds?: string[];
}

export interface UsdBinaryImport {
  /** Fully composed rich scene for the 3D document's Three-native landing path (groups/materials/textures intact). */
  scene: Object3D;
  features: MeshBodyFeature[];
  hierarchy: UsdHierarchyNode[];
  materials: UsdMaterialMetadata[];
  stage: UsdStageMetadata;
}

interface ZipEntry {
  name: string;
  flags: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
}

interface ParsedUsdData {
  specsByPath: Record<string, { fields?: Record<string, unknown> }>;
}

function readU16(view: DataView, offset: number): number {
  if (offset < 0 || offset + 2 > view.byteLength) throw new Error("truncated ZIP structure");
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number {
  if (offset < 0 || offset + 4 > view.byteLength) throw new Error("truncated ZIP structure");
  return view.getUint32(offset, true);
}

function findEocd(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const floor = Math.max(0, bytes.byteLength - 65_557);
  for (let offset = bytes.byteLength - 22; offset >= floor; offset--) {
    if (readU32(view, offset) === ZIP_EOCD) return offset;
  }
  throw new Error("missing end-of-central-directory record");
}

/** Inspect the central directory before fflate allocates output, rejecting encryption and zip bombs. */
function inspectUsdz(bytes: Uint8Array): ZipEntry[] {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocd = findEocd(bytes);
    const count = readU16(view, eocd + 10);
    const centralSize = readU32(view, eocd + 12);
    const centralOffset = readU32(view, eocd + 16);
    if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      throw new Error("ZIP64 packages are not supported");
    }
    if (centralOffset + centralSize > bytes.byteLength)
      throw new Error("central directory is out of bounds");

    const decoder = new TextDecoder();
    const entries: ZipEntry[] = [];
    let cursor = centralOffset;
    let total = 0;
    for (let index = 0; index < count; index++) {
      if (readU32(view, cursor) !== ZIP_CENTRAL)
        throw new Error(`invalid central-directory entry ${index}`);
      const flags = readU16(view, cursor + 8);
      const crc32 = readU32(view, cursor + 16);
      const compressedSize = readU32(view, cursor + 20);
      const uncompressedSize = readU32(view, cursor + 24);
      const nameLength = readU16(view, cursor + 28);
      const extraLength = readU16(view, cursor + 30);
      const commentLength = readU16(view, cursor + 32);
      const end = cursor + 46 + nameLength + extraLength + commentLength;
      if (end > bytes.byteLength) throw new Error(`truncated central-directory entry ${index}`);
      const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
      if ((flags & 0x0001) !== 0) throw new Error(`encrypted entry "${name}" is not supported`);
      total += uncompressedSize;
      if (total > MAX_USDZ_UNCOMPRESSED_BYTES) {
        throw new Error(
          `expanded package exceeds ${MAX_USDZ_UNCOMPRESSED_BYTES / (1024 * 1024)} MiB safety limit`,
        );
      }
      if (entries.some((entry) => entry.name === name))
        throw new Error(`duplicate entry "${name}"`);
      entries.push({ name, flags, crc32, compressedSize, uncompressedSize });
      cursor = end;
    }
    if (entries.length === 0) throw new Error("archive is empty");
    const root = entries[0]!.name.toLowerCase();
    if (!root.endsWith(".usd") && !root.endsWith(".usda") && !root.endsWith(".usdc")) {
      throw new Error(`first entry "${entries[0]!.name}" is not a USD root layer`);
    }
    return entries;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("USDZ:")) throw error;
    throw new Error(
      `USDZ: invalid or unsupported archive (${error instanceof Error ? error.message : "unknown ZIP error"}).`,
    );
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateExpandedEntries(entries: ZipEntry[], zip: Record<string, Uint8Array>): void {
  for (const entry of entries) {
    const bytes = zip[entry.name];
    if (!bytes)
      throw new Error(
        `USDZ: corrupt archive (entry "${entry.name}" is missing after decompression).`,
      );
    if (bytes.byteLength !== entry.uncompressedSize) {
      throw new Error(`USDZ: corrupt archive (size mismatch for entry "${entry.name}").`);
    }
    if (crc32(bytes) !== entry.crc32) {
      throw new Error(`USDZ: corrupt archive (CRC mismatch for entry "${entry.name}").`);
    }
  }
}

function hasMagic(bytes: Uint8Array, magic: Uint8Array): boolean {
  return (
    bytes.byteLength >= magic.byteLength && magic.every((byte, index) => bytes[index] === byte)
  );
}

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  return dot > slash ? name.slice(dot + 1).toLowerCase() : "";
}

/**
 * Three r184's crate parser handles inlined float vectors but omitted the equivalent double-vector
 * cases. OpenUSD encodes small integral Vec*d values with the same signed-byte payload. Repair those
 * typed attribute defaults before composition (notably the ubiquitous double3 xformOp:translate).
 */
function repairInlinedDoubleVectors(data: ParsedUsdData): ParsedUsdData {
  for (const spec of Object.values(data.specsByPath)) {
    const fields = spec.fields;
    const typeName = fields?.typeName;
    const value = fields?.default;
    if (typeof typeName !== "string" || typeof value !== "number") continue;
    const match = /^(?:double|point|vector|normal|color|texCoord)([234])d?$/.exec(typeName);
    if (!match) continue;
    const count = Number(match[1]);
    const view = new DataView(new ArrayBuffer(4));
    view.setUint32(0, value >>> 0, true);
    fields!.default = Array.from({ length: count }, (_, index) => view.getInt8(index));
  }
  return data;
}

function parseLayer(bytes: Uint8Array): ParsedUsdData {
  if (hasMagic(bytes, USDC_MAGIC)) {
    return repairInlinedDoubleVectors(
      new CrateParser().parseData(exactArrayBuffer(bytes)) as ParsedUsdData,
    );
  }
  const text = new TextDecoder().decode(bytes).replace(/^﻿/, "").trimStart();
  if (!text.startsWith("#usda")) throw new Error("layer is neither a USDC crate nor a USDA stage");
  return new USDAParser().parseData(text) as ParsedUsdData;
}

function stageFields(data: ParsedUsdData): { upAxis: "Y" | "Z"; metersPerUnit: number } {
  const root = data.specsByPath["/"] ?? { fields: {} };
  root.fields ??= {};
  const upAxis = root.fields.upAxis === "Z" ? "Z" : "Y";
  const authoredMpu = Number(root.fields.metersPerUnit);
  const metersPerUnit = Number.isFinite(authoredMpu) && authoredMpu > 0 ? authoredMpu : 0.01;
  // USD's schema fallbacks are real stage semantics. Author them for the composer so absent metadata
  // does not accidentally become metres-per-unit=1 in the converted mesh.
  root.fields.upAxis = upAxis;
  root.fields.metersPerUnit = metersPerUnit;
  data.specsByPath["/"] = root;
  return { upAxis, metersPerUnit };
}

function composeStandalone(bytes: Uint8Array): {
  root: Object3D;
  stage: { upAxis: "Y" | "Z"; metersPerUnit: number };
} {
  const data = parseLayer(bytes);
  const stage = stageFields(data);
  return { root: new USDComposer().compose(data, {}), stage };
}

function composeArchive(
  zip: Record<string, Uint8Array>,
  rootLayer: string,
): { root: Object3D; stage: { upAxis: "Y" | "Z"; metersPerUnit: number } } {
  const assets: Record<string, Uint8Array | ParsedUsdData> = {};
  for (const [path, bytes] of Object.entries(zip)) {
    const ext = extension(path);
    if (ext === "usd" || ext === "usda" || ext === "usdc") assets[path] = parseLayer(bytes);
    else if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "avif")
      assets[path] = bytes;
  }
  const rootData = assets[rootLayer];
  if (!rootData || rootData instanceof Uint8Array)
    throw new Error(`root layer "${rootLayer}" could not be parsed`);
  const stage = stageFields(rootData);
  const slash = rootLayer.lastIndexOf("/");
  const basePath = slash >= 0 ? rootLayer.slice(0, slash) : "";
  return { root: new USDComposer().compose(rootData, assets, {}, basePath), stage };
}

function matrixArray(matrix: Matrix4): number[] {
  return [...matrix.elements];
}

// Three's composed USD scene is Y-up/metres. the document's mesh bodies are Z-up/mm.
const THREE_TO_DOCUMENT = new Matrix4().set(1000, 0, 0, 0, 0, 0, -1000, 0, 0, 1000, 0, 0, 0, 0, 0, 1);

function objectPath(object: Object3D, parentPath: string, siblingIndex: number): string {
  const raw = object.name.trim() || `${object.type}_${siblingIndex}`;
  const segment = raw.replaceAll("/", "_");
  return parentPath === "/" ? `/${segment}` : `${parentPath}/${segment}`;
}

function textureMetadata(
  role: UsdTextureMetadata["role"],
  texture: Texture | null,
): UsdTextureMetadata | null {
  if (!texture) return null;
  const image = texture.image as { currentSrc?: string; src?: string } | undefined;
  const source = image?.currentSrc || image?.src;
  return {
    role,
    ...(texture.name ? { name: texture.name } : {}),
    ...(source && !source.startsWith("blob:") ? { source } : {}),
    embedded: !source || source.startsWith("blob:") || source.startsWith("data:"),
    ...(texture.colorSpace ? { colorSpace: texture.colorSpace } : {}),
    channel: texture.channel,
    wrapS: texture.wrapS,
    wrapT: texture.wrapT,
  };
}

function materialMetadata(material: Material): UsdMaterialMetadata {
  const out: UsdMaterialMetadata = { id: material.uuid, textures: [] };
  if (material.name) out.name = material.name;
  if (material instanceof MeshPhysicalMaterial) {
    out.baseColor = `#${material.color.getHexString()}`;
    out.emissive = `#${material.emissive.getHexString()}`;
    out.metalness = material.metalness;
    out.roughness = material.roughness;
    out.opacity = material.opacity;
    out.alphaTest = material.alphaTest;
    out.ior = material.ior;
    out.clearcoat = material.clearcoat;
    out.clearcoatRoughness = material.clearcoatRoughness;
    const textures: Array<[UsdTextureMetadata["role"], Texture | null]> = [
      ["baseColor", material.map],
      ["normal", material.normalMap],
      ["roughness", material.roughnessMap],
      ["metalness", material.metalnessMap],
      ["occlusion", material.aoMap],
      ["emissive", material.emissiveMap],
      ["specularColor", material.specularColorMap],
    ];
    out.textures = textures.flatMap(([role, texture]) => {
      const meta = textureMetadata(role, texture);
      return meta ? [meta] : [];
    });
  }
  return out;
}

function meshFeature(mesh: Mesh, fileName: string): MeshBodyFeature | null {
  const geometry = mesh.geometry;
  if (!(geometry instanceof BufferGeometry)) return null;
  const position = geometry.getAttribute("position");
  if (!position || position.itemSize < 3 || position.count === 0) return null;

  const composed = new Matrix4().multiplyMatrices(THREE_TO_DOCUMENT, mesh.matrixWorld);
  const normalMatrix = new Matrix3().getNormalMatrix(composed);
  const point = new Vector3();
  const positions = new Array<number>(position.count * 3);
  for (let index = 0; index < position.count; index++) {
    point.fromBufferAttribute(position, index).applyMatrix4(composed);
    positions[index * 3] = point.x;
    positions[index * 3 + 1] = point.y;
    positions[index * 3 + 2] = point.z;
  }

  const sourceIndex = geometry.getIndex();
  const indices = sourceIndex
    ? Array.from({ length: sourceIndex.count }, (_, index) => sourceIndex.getX(index))
    : Array.from({ length: position.count }, (_, index) => index);
  if (indices.length < 3) return null;

  const feature: MeshBodyFeature = {
    id: newId("feat"),
    name: mesh.name || "Mesh",
    type: "meshBody",
    positions,
    indices: indices.slice(0, indices.length - (indices.length % 3)),
    source: { fileName },
  };

  const normal = geometry.getAttribute("normal");
  if (normal && normal.itemSize >= 3 && normal.count === position.count) {
    const normals = new Array<number>(normal.count * 3);
    for (let index = 0; index < normal.count; index++) {
      point.fromBufferAttribute(normal, index).applyMatrix3(normalMatrix).normalize();
      normals[index * 3] = point.x;
      normals[index * 3 + 1] = point.y;
      normals[index * 3 + 2] = point.z;
    }
    feature.normals = normals;
  }

  const uv = geometry.getAttribute("uv");
  if (uv && uv.itemSize >= 2 && uv.count === position.count) {
    feature.uv = Array.from({ length: uv.count * 2 }, (_, index) =>
      index % 2 === 0 ? uv.getX(index / 2) : uv.getY((index - 1) / 2),
    );
  }
  return feature;
}

/**
 * Parse and compose a standalone binary crate or USDZ archive. The returned features have transforms,
 * stage axis, and units baked into Z-up millimetre coordinates; hierarchy and render metadata remain
 * available alongside them for a future native scene-tree/material landing path.
 */
export function parseUsdBinary(name: string, input: ArrayBuffer | Uint8Array): UsdBinaryImport {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const lower = name.toLowerCase();
  const isArchive =
    lower.endsWith(".usdz") ||
    (!hasMagic(bytes, USDC_MAGIC) && bytes[0] === 0x50 && bytes[1] === 0x4b);
  let rootLayer: string | undefined;
  let zip: Record<string, Uint8Array> | undefined;

  if (isArchive) {
    const entries = inspectUsdz(bytes);
    rootLayer = entries[0]!.name;
    // Force full CRC/decompression validation here so loader errors never masquerade as crate failures.
    try {
      zip = unzipSync(bytes);
      validateExpandedEntries(entries, zip);
    } catch (error) {
      throw new Error(
        `USDZ: corrupt archive (${error instanceof Error ? error.message : "decompression failed"}).`,
      );
    }
  } else if (!hasMagic(bytes, USDC_MAGIC)) {
    throw new Error("USDC: invalid binary crate (missing PXR-USDC magic).");
  }

  let root: Object3D;
  let stageValues: { upAxis: "Y" | "Z"; metersPerUnit: number };
  try {
    const composed = isArchive ? composeArchive(zip!, rootLayer!) : composeStandalone(bytes);
    root = composed.root;
    stageValues = composed.stage;
  } catch (error) {
    const kind = isArchive ? "USDZ" : "USDC";
    throw new Error(
      `${kind}: corrupt or unsupported OpenUSD data (${error instanceof Error ? error.message : "parse failed"}).`,
    );
  }
  root.updateMatrixWorld(true);

  const features: MeshBodyFeature[] = [];
  const hierarchy: UsdHierarchyNode[] = [];
  const materials = new Map<string, UsdMaterialMetadata>();

  const walk = (object: Object3D, parentPath: string | null, siblingIndex: number) => {
    const path = object === root ? "/" : objectPath(object, parentPath ?? "/", siblingIndex);
    let feature: MeshBodyFeature | null = null;
    let materialIds: string[] | undefined;
    if (object instanceof Mesh) {
      feature = meshFeature(object, name);
      if (feature) features.push(feature);
      const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
      materialIds = meshMaterials.map((material) => {
        if (!materials.has(material.uuid)) materials.set(material.uuid, materialMetadata(material));
        return material.uuid;
      });
    }
    hierarchy.push({
      path,
      parentPath,
      name: object.name,
      objectType: object.type,
      localMatrix: matrixArray(object.matrix),
      worldMatrixMmZUp: matrixArray(
        new Matrix4().multiplyMatrices(THREE_TO_DOCUMENT, object.matrixWorld),
      ),
      ...(feature ? { featureId: feature.id } : {}),
      ...(materialIds?.length ? { materialIds } : {}),
    });
    object.children.forEach((child, index) => walk(child, path, index));
  };
  walk(root, null, 0);

  if (features.length === 0)
    throw new Error(`${isArchive ? "USDZ" : "USDC"}: stage contains no renderable mesh geometry.`);
  return {
    scene: root,
    features,
    hierarchy,
    materials: [...materials.values()],
    stage: {
      format: isArchive ? "usdz" : "usdc",
      ...stageValues,
      ...(rootLayer ? { rootLayer } : {}),
    },
  };
}

function mergeFeatures(parts: MeshBodyFeature[], fileName: string): MeshBodyFeature {
  if (parts.length === 1) return parts[0]!;
  const positions: number[] = [];
  const indices: number[] = [];
  const normals: number[] = [];
  const uv: number[] = [];
  const allNormals = parts.every((part) => part.normals?.length === part.positions.length);
  const allUv = parts.every((part) => part.uv?.length === (part.positions.length / 3) * 2);
  let offset = 0;
  for (const part of parts) {
    positions.push(...part.positions);
    indices.push(...part.indices.map((index) => index + offset));
    if (allNormals) normals.push(...part.normals!);
    if (allUv) uv.push(...part.uv!);
    offset += part.positions.length / 3;
  }
  return {
    id: newId("feat"),
    name: parts[0]?.name || "USD Scene",
    type: "meshBody",
    positions,
    indices,
    ...(allNormals ? { normals } : {}),
    ...(allUv ? { uv } : {}),
    source: { fileName },
  };
}

/** Single-feature compatibility adapter for the 3D document's current importer pipeline. */
export function importUsdBinaryFile(name: string, input: ArrayBuffer | Uint8Array): Feature | null {
  const lower = name.toLowerCase();
  if (!lower.endsWith(".usdc") && !lower.endsWith(".usdz") && !lower.endsWith(".usd")) return null;
  const result = parseUsdBinary(name, input);
  return mergeFeatures(result.features, name);
}
