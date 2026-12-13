import * as THREE from "three";
import { resolveMaterial, type BodyMaterial } from "@commandagi/3d-core/materials";
import { DEFAULT_MAP_SIZE, MAP_SLOTS, surfaceUv, underMaps } from "@commandagi/world/surface-maps.js";
import { applySurfaceMottle, surfaceClass } from "./drawnMaterials";
import { applyRenderBevel, bevelScaleForMaterial } from "./renderBevel";

/**
 * A body's photographed maps (`<body material={{ maps }}>`, docs/formats.md § a body's material) on three.js's physical
 * material. Each image is read once by its ref through the host (`readRef`: a path from the document's folder or an
 * address) and kept for the page; a look that names it takes the texture when it arrives. The body's geometry carries
 * the coordinates the images repeat over: each vertex takes the two axes across the one its normal is most nearly
 * along, in millimetres over the maps' `size` ({@link projectSurfaceUv}), so a box, a wall or a floor needs no unwrap.
 * The rule (coordinates, slots, scalars) is `@commandagi/world/surface-maps.js`, which the simulation editor's scene view
 * draws by too: one material path for both views.
 */

export type ReadRef = (ref: string) => Promise<Uint8Array | null>;

export { DEFAULT_MAP_SIZE };

const textures = new Map<string, Promise<THREE.Texture | null>>();
/**
 * The same, by what the image is (its bytes' SHA-256): two refs to one image (a kit's material read from two machines'
 * folders, a copy of a decal) are decoded and uploaded once.
 */
const byContent = new Map<string, Promise<THREE.Texture | null>>();

async function contentKey(bytes: Uint8Array, colour: boolean): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return `${colour ? "srgb" : "linear"} ${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * An image's bytes as a bitmap. A raster image decodes as it is; an SVG (a label drawn as vectors: a machine's decals)
 * is drawn by an image element, whose decoder reads SVG where createImageBitmap's does not, at 2048 px on its long side.
 */
async function decodeImage(bytes: Uint8Array, ref: string): Promise<ImageBitmap> {
  if (!/\.svg$/i.test(ref)) return createImageBitmap(new Blob([bytes as BlobPart]));
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = 2048 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
    return await createImageBitmap(img, { resizeWidth: Math.max(1, Math.round((img.naturalWidth || 1) * k)), resizeHeight: Math.max(1, Math.round((img.naturalHeight || 1) * k)), resizeQuality: "high" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** One image by its ref, as a repeating texture (sRGB for a colour map, linear for data). Null when it cannot be read. */
export function mapTexture(ref: string, read: ReadRef, colour: boolean): Promise<THREE.Texture | null> {
  const key = `${colour ? "srgb" : "linear"} ${ref}`;
  let kept = textures.get(key);
  if (!kept) {
    kept = (async () => {
      const bytes = await read(ref).catch(() => null);
      if (!bytes) {
        console.warn(`[3d] a material's map is not there: ${ref}`);
        return null;
      }
      const same = await contentKey(bytes, colour);
      let made = byContent.get(same);
      if (!made) {
        made = decodedTexture(bytes, ref, colour);
        byContent.set(same, made);
        void made.then((t) => {
          if (!t) byContent.delete(same);
        });
      }
      return made;
    })();
    // A failed read is asked again when a look names it next (the host may have linked, or the file been written).
    void kept.then((t) => {
      if (!t) textures.delete(key);
    });
    textures.set(key, kept);
  }
  return kept;
}

/** An image's bytes decoded as a repeating texture (sRGB for a colour map, linear for data). Null when no browser reads it. */
async function decodedTexture(bytes: Uint8Array, ref: string, colour: boolean): Promise<THREE.Texture | null> {
  const bitmap = await decodeImage(bytes, ref).catch(() => null);
  if (!bitmap) {
    console.warn(`[3d] a material's map is no image a browser reads: ${ref}`);
    return null;
  }
  const t = new THREE.Texture(bitmap as unknown as HTMLImageElement);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.flipY = false;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * Put a material's maps on its three.js material. The scalar fields are what each map multiplies: what the document
 * leaves out of `color`, `roughness` and `metalness` is 1 under a map (the map as it is), not the preset's. `done` is
 * called when a texture arrives, so the view draws again.
 */
export function applySurfaceMaps(mat: THREE.MeshStandardMaterial, given: BodyMaterial | undefined, read: ReadRef | null, done: () => void): void {
  const maps = given?.maps;
  if (!maps || !read) return;
  const under = underMaps(given);
  if (under.color) mat.color.set(under.color);
  if (under.roughness !== undefined) mat.roughness = under.roughness;
  if (under.metalness !== undefined) mat.metalness = under.metalness;
  for (const { field, slot, colour } of MAP_SLOTS) {
    const ref = maps[field];
    if (typeof ref !== "string") continue;
    void mapTexture(ref, read, colour).then((t) => {
      if (!t) return;
      putMap(mat, slot, t);
      done();
    });
  }
}

/**
 * One map arrived on its material. The occlusion map reads the same coordinates as the others (three.js r15x:
 * `aoMap.channel` names the uv set). An alpha map cuts the surface where it is open (a wire mesh's openings): drawn where
 * the map is over half, both sides seen through the openings, and its shadow cut the same (three.js's depth pass reads
 * the material's `alphaMap` and `alphaTest`).
 */
export function putMap(mat: THREE.MeshStandardMaterial, slot: (typeof MAP_SLOTS)[number]["slot"], t: THREE.Texture): void {
  mat[slot] = t;
  if (slot === "aoMap") t.channel = 0;
  if (slot === "alphaMap") {
    mat.alphaTest = 0.5;
    // With the view's multisampling, a wire thinner than a pixel far off is drawn as its share of the pixel, not dashed.
    mat.alphaToCoverage = true;
    mat.side = THREE.DoubleSide;
  }
  mat.needsUpdate = true;
}

/**
 * The look of a placed model's mesh body (an `<externalPart>`'s, a placed file's) that is drawn by one material: the
 * placement's own `<body material>`, else the placed file's body's. Its colour, roughness, metalness and opacity as
 * stated (what it leaves out is its preset's), and its photographed maps on the coordinates they repeat over, as a
 * solid body's (`lookOf`); a look with no maps keeps the geometry's own coordinates (the file's unwrap).
 */
export function meshBodyLook(geometry: THREE.BufferGeometry, given: BodyMaterial, read: ReadRef | null, done: () => void): THREE.MeshStandardMaterial {
  const m = resolveMaterial(given);
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(m.color),
    metalness: m.metalness,
    roughness: m.roughness,
    envMapIntensity: m.envIntensity,
    transparent: (m.opacity ?? 1) < 1,
    opacity: m.opacity ?? 1,
    side: THREE.DoubleSide,
  });
  if (given.maps) {
    projectSurfaceUv(geometry, given.maps.size as [number, number] | undefined);
    applySurfaceMaps(mat, given, read, done);
  } else restoreSurfaceUv(geometry);
  // As a solid body's look (Viewport applyPhysical): a plain look varies over its surface, and its edges are rounded.
  const cls = surfaceClass(m, Boolean(given.maps));
  if (cls) applySurfaceMottle(mat, cls);
  const bevel = bevelScaleForMaterial(m);
  if (bevel > 0) applyRenderBevel(mat, bevel);
  return mat;
}

/**
 * The coordinates a body's maps repeat over: for each vertex, the two axes across the one its normal is most nearly
 * along, in millimetres over `size`. A face along z takes (x, y); along x, (y, z); along y, (x, z). Written as the
 * geometry's `uv`; the geometry's own (a placed file's unwrap) is kept beside it and put back when the body has no maps.
 */
export function projectSurfaceUv(geometry: THREE.BufferGeometry, size: readonly [number, number] | undefined): void {
  const key = size ? `${size[0]}x${size[1]}` : "default";
  if (geometry.userData.surfaceUv === key) return;
  const pos = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!pos) return;
  if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
  const nrm = geometry.getAttribute("normal") as THREE.BufferAttribute;
  if (geometry.userData.ownUv === undefined) geometry.userData.ownUv = geometry.getAttribute("uv") ?? null;
  const uv = surfaceUv(pos.array as ArrayLike<number>, nrm.array as ArrayLike<number>, size);
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.userData.surfaceUv = key;
}

/** Put back a geometry's own coordinates once its body no longer has maps. */
export function restoreSurfaceUv(geometry: THREE.BufferGeometry): void {
  if (geometry.userData.surfaceUv === undefined) return;
  const own = geometry.userData.ownUv as THREE.BufferAttribute | null | undefined;
  if (own) geometry.setAttribute("uv", own);
  else geometry.deleteAttribute("uv");
  delete geometry.userData.surfaceUv;
  delete geometry.userData.ownUv;
}
