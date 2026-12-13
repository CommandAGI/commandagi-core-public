/**
 * Serializable appearance carried by an imported triangle mesh.
 *
 * These types deliberately contain no Three.js objects: they live in the 3D document's feature graph and must
 * round-trip through JSON, the package adapter, server-side tools, and browser save/reopen. The web
 * renderer converts them back into runtime materials/textures.
 */

export type SourceTextureSlot =
  | "map"
  | "normalMap"
  | "roughnessMap"
  | "metalnessMap"
  | "aoMap"
  | "emissiveMap"
  | "alphaMap"
  | "bumpMap"
  | "displacementMap"
  | "specularMap"
  | "specularColorMap"
  | "clearcoatMap"
  | "clearcoatNormalMap"
  | "clearcoatRoughnessMap";

/** A texture's UV transform, as three.js holds it; a field left out is three.js's own default. */
export interface SourceTextureTransform {
  /** @default [0, 0] */
  offset: [number, number];
  /** @default [1, 1] */
  repeat: [number, number];
  /** @default [0, 0] */
  center: [number, number];
  /** @unit rad @default 0 */
  rotation: number;
  /** @default true */
  matrixAutoUpdate: boolean;
}

export interface SourceTextureBase {
  name?: string;
  colorSpace?: string;
  channel?: number;
  wrapS?: number;
  wrapT?: number;
  magFilter?: number;
  minFilter?: number;
  anisotropy?: number;
  flipY?: boolean;
  transform?: SourceTextureTransform;
}

/** Browser-decodable PNG/JPEG/WebP/etc bytes, kept as a data URL until bundle hoisting. */
export interface SourceImageTexture extends SourceTextureBase {
  kind: "image";
  data: string;
}

/** Universal uncompressed pixel data (for DataTexture and Basis RGBA output). */
export interface SourceDataTexture extends SourceTextureBase {
  kind: "data";
  width: number;
  height: number;
  data: string;
  format: number;
  type: number;
}

/** GPU-compressed mip payload retained from KTX2 decoding. */
export interface SourceCompressedTexture extends SourceTextureBase {
  kind: "compressed";
  width: number;
  height: number;
  format: number;
  type: number;
  mipmaps: Array<{ width: number; height: number; data: string }>;
}

export type SourceTexture = SourceImageTexture | SourceDataTexture | SourceCompressedTexture;

export interface SourceMaterial {
  kind: "basic" | "phong" | "standard" | "physical";
  name?: string;
  color?: string;
  emissive?: string;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  transparent?: boolean;
  alphaTest?: number;
  side?: number;
  flatShading?: boolean;
  depthWrite?: boolean;
  vertexColors?: boolean;
  ior?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  specularIntensity?: number;
  shininess?: number;
  bumpScale?: number;
  displacementScale?: number;
  normalScale?: [number, number];
  textures?: Partial<Record<SourceTextureSlot, SourceTexture>>;
}

export interface SourceMaterialGroup {
  start: number;
  count: number;
  materialIndex: number;
}
