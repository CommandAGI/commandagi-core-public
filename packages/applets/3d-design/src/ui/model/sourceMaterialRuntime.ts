import * as THREE from "three";
import type {
  SourceCompressedTexture,
  SourceDataTexture,
  SourceImageTexture,
  SourceMaterial,
  SourceTexture,
  SourceTextureBase,
  SourceTextureSlot,
} from "@commandagi/3d-core/source-materials";

const TEXTURE_SLOTS: readonly SourceTextureSlot[] = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "alphaMap",
  "bumpMap",
  "displacementMap",
  "specularMap",
  "specularColorMap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
];

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function exactBytes(view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
}

function textureBase(texture: THREE.Texture): Omit<SourceTextureBase, never> {
  return {
    ...(texture.name ? { name: texture.name } : {}),
    ...(texture.colorSpace ? { colorSpace: texture.colorSpace } : {}),
    channel: texture.channel,
    wrapS: texture.wrapS,
    wrapT: texture.wrapT,
    magFilter: texture.magFilter,
    minFilter: texture.minFilter,
    anisotropy: texture.anisotropy,
    flipY: texture.flipY,
    transform: {
      offset: [texture.offset.x, texture.offset.y],
      repeat: [texture.repeat.x, texture.repeat.y],
      center: [texture.center.x, texture.center.y],
      rotation: texture.rotation,
      matrixAutoUpdate: texture.matrixAutoUpdate,
    },
  };
}

async function blobDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return `data:${blob.type || "application/octet-stream"};base64,${bytesToBase64(bytes)}`;
}

async function imageDataUrl(texture: THREE.Texture): Promise<string | null> {
  const image = texture.image as
    | (CanvasImageSource & {
        currentSrc?: string;
        src?: string;
        width?: number;
        height?: number;
        naturalWidth?: number;
        naturalHeight?: number;
        toDataURL?: (type?: string) => string;
      })
    | undefined;
  const source = image?.currentSrc || image?.src;
  if (source?.startsWith("data:")) return source;
  if (source) {
    try {
      const response = await fetch(source);
      if (response.ok) return blobDataUrl(await response.blob());
    } catch {
      // A loader may already have revoked its temporary blob URL; the decoded image is still drawable.
    }
  }
  if (typeof image?.toDataURL === "function") {
    try {
      return image.toDataURL("image/png");
    } catch {
      // Fall through to a fresh canvas (some canvas-like sources expose a stricter implementation).
    }
  }
  if (typeof document === "undefined" || !image) return null;
  const width = image.naturalWidth || image.width || 0;
  const height = image.naturalHeight || image.height || 0;
  if (width <= 0 || height <= 0) return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

export async function serializeSourceTexture(
  texture: THREE.Texture,
): Promise<SourceTexture | null> {
  const base = textureBase(texture);
  if (
    (texture as THREE.CompressedTexture & { isCompressedTexture?: boolean }).isCompressedTexture
  ) {
    const compressed = texture as THREE.CompressedTexture;
    const mipmaps = compressed.mipmaps.flatMap((mipmap) => {
      const data = mipmap.data;
      return ArrayBuffer.isView(data)
        ? [
            {
              width: mipmap.width,
              height: mipmap.height,
              data: bytesToBase64(exactBytes(data)),
            },
          ]
        : [];
    });
    if (mipmaps.length === 0) return null;
    const image = compressed.image as { width?: number; height?: number };
    const out: SourceCompressedTexture = {
      ...base,
      kind: "compressed",
      width: image.width ?? mipmaps[0]!.width,
      height: image.height ?? mipmaps[0]!.height,
      format: compressed.format,
      type: compressed.type,
      mipmaps,
    };
    return out;
  }
  if ((texture as THREE.DataTexture & { isDataTexture?: boolean }).isDataTexture) {
    const dataTexture = texture as THREE.DataTexture;
    const image = dataTexture.image as {
      data?: ArrayBufferView;
      width?: number;
      height?: number;
    };
    if (!image.data || !image.width || !image.height) return null;
    const out: SourceDataTexture = {
      ...base,
      kind: "data",
      width: image.width,
      height: image.height,
      data: bytesToBase64(exactBytes(image.data)),
      format: dataTexture.format,
      type: dataTexture.type,
    };
    return out;
  }
  const data = await imageDataUrl(texture);
  if (!data) return null;
  const out: SourceImageTexture = { ...base, kind: "image", data };
  return out;
}

function materialKind(material: THREE.Material): SourceMaterial["kind"] {
  if ((material as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) return "physical";
  if ((material as THREE.MeshStandardMaterial).isMeshStandardMaterial) return "standard";
  if ((material as THREE.MeshPhongMaterial).isMeshPhongMaterial) return "phong";
  return "basic";
}

export async function serializeSourceMaterial(material: THREE.Material): Promise<SourceMaterial> {
  const surface = material as THREE.MeshPhysicalMaterial & THREE.MeshPhongMaterial;
  const textures: NonNullable<SourceMaterial["textures"]> = {};
  await Promise.all(
    TEXTURE_SLOTS.map(async (slot) => {
      const texture = (surface as unknown as Record<SourceTextureSlot, unknown>)[slot];
      if (!(texture instanceof THREE.Texture)) return;
      const encoded = await serializeSourceTexture(texture);
      if (encoded) textures[slot] = encoded;
    }),
  );
  return {
    kind: materialKind(material),
    ...(material.name ? { name: material.name } : {}),
    ...(surface.color?.isColor ? { color: `#${surface.color.getHexString()}` } : {}),
    ...(surface.emissive?.isColor ? { emissive: `#${surface.emissive.getHexString()}` } : {}),
    ...(Number.isFinite(surface.metalness) ? { metalness: surface.metalness } : {}),
    ...(Number.isFinite(surface.roughness) ? { roughness: surface.roughness } : {}),
    opacity: material.opacity,
    transparent: material.transparent,
    alphaTest: material.alphaTest,
    side: material.side,
    depthWrite: material.depthWrite,
    vertexColors: material.vertexColors,
    ...("flatShading" in surface ? { flatShading: surface.flatShading } : {}),
    ...(Number.isFinite(surface.ior) ? { ior: surface.ior } : {}),
    ...(Number.isFinite(surface.clearcoat) ? { clearcoat: surface.clearcoat } : {}),
    ...(Number.isFinite(surface.clearcoatRoughness)
      ? { clearcoatRoughness: surface.clearcoatRoughness }
      : {}),
    ...(Number.isFinite(surface.specularIntensity)
      ? { specularIntensity: surface.specularIntensity }
      : {}),
    ...(Number.isFinite(surface.shininess) ? { shininess: surface.shininess } : {}),
    ...(Number.isFinite(surface.bumpScale) ? { bumpScale: surface.bumpScale } : {}),
    ...(Number.isFinite(surface.displacementScale)
      ? { displacementScale: surface.displacementScale }
      : {}),
    ...(surface.normalScale?.isVector2
      ? { normalScale: [surface.normalScale.x, surface.normalScale.y] as [number, number] }
      : {}),
    ...(Object.keys(textures).length > 0 ? { textures } : {}),
  };
}

export function applySourceTextureSettings(
  texture: THREE.Texture,
  source: SourceTexture,
  uvChannel = 1,
): THREE.Texture {
  if (source.name) texture.name = source.name;
  if (source.colorSpace) texture.colorSpace = source.colorSpace as THREE.ColorSpace;
  texture.channel = uvChannel;
  if (source.wrapS != null) texture.wrapS = source.wrapS as THREE.Wrapping;
  if (source.wrapT != null) texture.wrapT = source.wrapT as THREE.Wrapping;
  if (source.magFilter != null) {
    texture.magFilter = source.magFilter as THREE.MagnificationTextureFilter;
  }
  if (source.minFilter != null) {
    texture.minFilter = source.minFilter as THREE.MinificationTextureFilter;
  }
  if (source.anisotropy != null) texture.anisotropy = source.anisotropy;
  if (source.flipY != null) texture.flipY = source.flipY;
  if (source.transform) {
    texture.offset.fromArray(source.transform.offset);
    texture.repeat.fromArray(source.transform.repeat);
    texture.center.fromArray(source.transform.center);
    texture.rotation = source.transform.rotation;
    texture.matrixAutoUpdate = source.transform.matrixAutoUpdate;
  }
  texture.needsUpdate = true;
  return texture;
}

export function sourceTextureToThree(source: SourceTexture, uvChannel = 1): THREE.Texture {
  let texture: THREE.Texture;
  if (source.kind === "image") {
    texture = new THREE.TextureLoader().load(source.data);
  } else if (source.kind === "data") {
    texture = new THREE.DataTexture(
      base64ToBytes(source.data),
      source.width,
      source.height,
      source.format as THREE.PixelFormat,
      source.type as THREE.TextureDataType,
    );
    texture.generateMipmaps = false;
  } else {
    texture = new THREE.CompressedTexture(
      source.mipmaps.map((mipmap: SourceCompressedTexture["mipmaps"][number]) => ({
        data: base64ToBytes(mipmap.data),
        width: mipmap.width,
        height: mipmap.height,
      })),
      source.width,
      source.height,
      source.format as THREE.CompressedPixelFormat,
      source.type as THREE.TextureDataType,
    );
    texture.generateMipmaps = false;
  }
  return applySourceTextureSettings(texture, source, uvChannel);
}

export function sourceMaterialToThree(source: SourceMaterial, uvChannel = 1): THREE.Material {
  const parameters: THREE.MeshStandardMaterialParameters = {
    ...(source.color ? { color: source.color } : {}),
    ...(source.emissive ? { emissive: source.emissive } : {}),
    ...(source.opacity != null ? { opacity: source.opacity } : {}),
    ...(source.transparent != null ? { transparent: source.transparent } : {}),
    ...(source.alphaTest != null ? { alphaTest: source.alphaTest } : {}),
    ...(source.side != null ? { side: source.side as THREE.Side } : {}),
    ...(source.depthWrite != null ? { depthWrite: source.depthWrite } : {}),
    ...(source.vertexColors != null ? { vertexColors: source.vertexColors } : {}),
    ...(source.flatShading != null ? { flatShading: source.flatShading } : {}),
  };
  let material: THREE.Material;
  if (source.kind === "physical") {
    material = new THREE.MeshPhysicalMaterial({
      ...parameters,
      metalness: source.metalness ?? 0,
      roughness: source.roughness ?? 1,
      ior: source.ior ?? 1.5,
      clearcoat: source.clearcoat ?? 0,
      clearcoatRoughness: source.clearcoatRoughness ?? 0,
    });
  } else if (source.kind === "standard") {
    material = new THREE.MeshStandardMaterial({
      ...parameters,
      metalness: source.metalness ?? 0,
      roughness: source.roughness ?? 1,
    });
  } else if (source.kind === "phong") {
    material = new THREE.MeshPhongMaterial({
      ...parameters,
      shininess: source.shininess ?? 30,
    });
  } else {
    material = new THREE.MeshBasicMaterial(parameters);
  }
  if (source.name) material.name = source.name;
  const surface = material as THREE.MeshPhysicalMaterial & THREE.MeshPhongMaterial;
  if (source.specularIntensity != null && "specularIntensity" in surface) {
    surface.specularIntensity = source.specularIntensity;
  }
  if (source.bumpScale != null && "bumpScale" in surface) surface.bumpScale = source.bumpScale;
  if (source.displacementScale != null && "displacementScale" in surface) {
    surface.displacementScale = source.displacementScale;
  }
  if (source.normalScale && "normalScale" in surface)
    surface.normalScale.fromArray(source.normalScale);
  for (const [slot, encoded] of Object.entries(source.textures ?? {}) as Array<
    [SourceTextureSlot, SourceTexture]
  >) {
    (surface as unknown as Record<SourceTextureSlot, THREE.Texture | null>)[slot] =
      sourceTextureToThree(encoded, uvChannel);
  }
  material.needsUpdate = true;
  return material;
}
