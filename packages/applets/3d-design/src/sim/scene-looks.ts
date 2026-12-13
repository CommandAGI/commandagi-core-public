// A 3D document as another view draws its compiled scene (the simulation editor's scene view, appkit/workbench/scene.js):
// each scene body's own triangles and its look, by the rules the 3D app's viewport draws it by. A solid takes its
// `<body material>`; a placed model's mesh takes its placement's `<body material>`, else the placed file's own materials
// (their colours and images, on the file's own coordinates), else its body's; a material's photographed maps repeat over
// the body's rest surface as `@commandagi/world/surface-maps.js` says, which the viewport's ./surfaceMaps follows too.
// Pure but for reading three.js's materials and textures (the placed files' own, decoded by the rebuild).
import * as THREE from "three";
import { DEFAULT_MATERIAL, resolveMaterial, type BodyMaterial } from "@commandagi/3d-core/materials";
import { surfaceUv, underMaps } from "@commandagi/world/surface-maps.js";
import { effectiveBodyMeta } from "../ui/model/body-meta";
import { renderMeshes } from "../ui/model/render-meshes";
import type { RebuildResult } from "../ui/model/rebuild";
import { drawnMaterials } from "../ui/ui/drawnMaterials";
import { sourceMaterialToThree } from "../ui/model/sourceMaterialRuntime";
import { boundingSphere, type BodyGeom, type CompiledScene } from "./compile";

/** An image of a look: a ref the view reads (a photographed map) or an image the page has (a placed file's texture). */
export type LookImage = string | TexImageSource | { data: Uint8Array; width: number; height: number };

/** A material's images, as the scene view takes them (scene.js renderMaterial `surface`). */
export interface LookSurface {
  color?: LookImage;
  normal?: LookImage;
  roughness?: LookImage;
  metalness?: LookImage;
  ao?: LookImage;
  /** A cut-out: what is under this alpha of the colour image is not drawn (a leaf on its card). */
  alphaCut?: number;
}

/** One piece of a scene body's look: its triangles in the body's frame (metres, about its rest centre) and its material. */
export interface LookPiece {
  /** The scene body it moves with. */
  body: string;
  local: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; uv?: Float32Array };
  /** sRGB, 0..1. */
  color: [number, number, number];
  material: { roughness: number; metallic: number; opacity: number; surface: LookSurface | null };
}

/** The document's bodies as the one compiler takes them (./compile.ts BodyGeom), from the rebuild's render meshes. */
export function geomsOfResult(result: RebuildResult): BodyGeom[] {
  const meshIds = new Set(result.meshBodies.map((b) => b.id));
  return renderMeshes(result).map((body) => {
    const { center, radius } = boundingSphere(body.mesh.positions);
    const physics = "physics" in body.mesh ? (body.mesh as { physics?: BodyGeom["physics"] }).physics : undefined;
    return {
      featureId: body.featureIds[0]!,
      featureLineage: body.featureIds,
      bodyId: body.id,
      center,
      radius: Math.max(radius, 1),
      vertices: new Float32Array(body.mesh.positions),
      indices: new Uint32Array(body.mesh.indices),
      isMesh: meshIds.has(body.id),
      ...(physics ? { physics } : {}),
    } as BodyGeom;
  });
}

const srgb = (c: THREE.Color): [number, number, number] => {
  const o = { r: 0, g: 0, b: 0 };
  c.getRGB(o, THREE.SRGBColorSpace);
  return [o.r, o.g, o.b];
};
const hexRgb = (hex: string): [number, number, number] => srgb(new THREE.Color(hex));
/** What a view without refraction draws a see-through body as: glass lets most of the light through, so most of what is behind it shows. */
const opacityOf = (opacity: number | undefined, transmission: number | undefined) => Math.min(opacity ?? 1, 1 - 0.85 * (transmission ?? 0));

/** A `<body material>` as a look: its scalars (under maps: 1, world/surface-maps.js) and its photographed maps by ref. */
function bodyLook(given: BodyMaterial): Omit<LookPiece, "body" | "local"> {
  const under = underMaps(given), m = resolveMaterial({ ...given, ...under } as BodyMaterial);
  const maps = given.maps;
  const surface: LookSurface | null = maps ? Object.fromEntries((["color", "normal", "roughness", "metalness", "ao"] as const).filter((k) => typeof maps[k] === "string").map((k) => [k, maps[k] as string])) : null;
  return { color: hexRgb(m.color), material: { roughness: m.roughness, metallic: m.metalness, opacity: opacityOf(m.opacity, m.transmission), surface: surface && Object.keys(surface).length ? surface : null } };
}

/** A placed file's own material (three.js's, as the rebuild decoded it) as a look: its colour, scalars and textures. */
function sourceLook(mat: THREE.Material): { look: Omit<LookPiece, "body" | "local">; transform: THREE.Matrix3 | null } {
  const m = mat as THREE.MeshStandardMaterial & { color?: THREE.Color; transmission?: number };
  const image = (t: THREE.Texture | null | undefined) => (t?.image && (t.image as { width?: number }).width ? (t.image as LookImage) : undefined);
  const surface: LookSurface = {};
  const set = (k: keyof LookSurface, t: THREE.Texture | null | undefined) => {
    const i = image(t);
    if (i !== undefined) (surface as Record<string, unknown>)[k] = i;
  };
  set("color", m.map);
  set("normal", m.normalMap);
  set("roughness", m.roughnessMap);
  set("metalness", m.metalnessMap);
  set("ao", m.aoMap);
  if (m.alphaTest > 0 && surface.color) surface.alphaCut = m.alphaTest;
  else if (m.transparent && surface.color && m.opacity >= 1) surface.alphaCut = 0.5;
  // The images' placement on the file's coordinates (a glTF's KHR_texture_transform): the colour image's, as three.js
  // reads every map of a material by the one transform of its uv set.
  const t = m.map ?? m.normalMap ?? m.roughnessMap ?? null;
  let transform: THREE.Matrix3 | null = null;
  if (t) {
    t.updateMatrix();
    if (!t.matrix.equals(new THREE.Matrix3())) transform = t.matrix.clone();
  }
  return {
    look: {
      color: m.color ? srgb(m.color) : [1, 1, 1],
      material: { roughness: m.roughness ?? 1, metallic: m.metalness ?? 0, opacity: opacityOf(m.transparent ? m.opacity : 1, m.transmission), surface: Object.keys(surface).length ? surface : null },
    },
    transform,
  };
}

/** The triangles `indices[start, start + count)` of a mesh as a mesh of their own (its vertices only), about `center`, in metres. */
function piece(positions: ArrayLike<number>, normals: ArrayLike<number>, uv: ArrayLike<number> | null, indices: ArrayLike<number>, start: number, count: number, center: readonly number[], transform: THREE.Matrix3 | null): LookPiece["local"] {
  const remap = new Map<number, number>(), out: number[] = [];
  for (let k = start; k < start + count; k++) {
    const v = indices[k]!;
    let i = remap.get(v);
    if (i === undefined) remap.set(v, (i = remap.size));
    out.push(i);
  }
  const n = remap.size, p = new Float32Array(n * 3), nn = new Float32Array(n * 3), u = uv ? new Float32Array(n * 2) : undefined, w = new THREE.Vector3();
  for (const [v, i] of remap) {
    for (let a = 0; a < 3; a++) {
      p[3 * i + a] = (positions[3 * v + a]! - center[a]!) / 1000;
      nn[3 * i + a] = normals[3 * v + a] ?? 0;
    }
    if (u && uv) {
      w.set(uv[2 * v]!, uv[2 * v + 1]!, 1);
      if (transform) w.applyMatrix3(transform);
      u[2 * i] = w.x;
      u[2 * i + 1] = w.y;
    }
  }
  return { positions: p, normals: nn, indices: Uint32Array.from(out), ...(u ? { uv: u } : {}) };
}

/**
 * Each rigid scene body's look (a cloth, a soft body or particles is drawn from its particles): the body's rest
 * triangles about the scene body's rest centre, a piece a material. Bodies the scene has no rigid body for (a body
 * left out of the phase) have none.
 */
export function sceneLooks(result: RebuildResult, compiled: CompiledScene): LookPiece[] {
  const meta = effectiveBodyMeta(result.doc, result);
  const sceneOf = new Map(compiled.bodies.filter((b) => b.kind === "rigid").map((b) => [b.bodyId, b] as const));
  const out: LookPiece[] = [];
  const meshBody = new Map(result.meshBodies.map((b) => [b.id, b] as const));
  for (const body of renderMeshes(result)) {
    const s = sceneOf.get(body.id);
    if (!s) continue;
    const center = s.pivot ?? s.center, mesh = body.mesh;
    const indices = mesh.indices ?? Uint32Array.from({ length: mesh.positions.length / 3 }, (_, i) => i);
    const mb = meshBody.get(body.id);
    // A placed mesh wears its placement's `<body>` (as the viewport's buildMeshBodyView); a solid, its own.
    const explicit = mb ? (meta[mb.id]?.material ?? meta[mb.featureId]?.material) : (meta[body.id]?.material ?? DEFAULT_MATERIAL);
    const sources = mb && !explicit ? (mb.sourceMaterials?.length ? mb.sourceMaterials : mb.sourceMaterialDefs?.length ? mb.sourceMaterialDefs.map((d) => sourceMaterialToThree(d, 1)) : null) : null;
    if (sources) {
      const { used, ranges } = drawnMaterials(sources.length, mb!.materialGroups);
      const groups = ranges.length ? ranges : [{ start: 0, count: indices.length, materialIndex: 0 }];
      const own = mb!.sourceUv && mb!.sourceUv.length === (mesh.positions.length / 3) * 2 ? mb!.sourceUv : null;
      for (const g of groups) {
        const { look, transform } = sourceLook(sources[used[g.materialIndex]!]!);
        out.push({ body: s.sceneId, local: piece(mesh.positions, mesh.normals, look.material.surface ? own : null, indices, g.start, g.count, center, transform), ...look });
      }
      continue;
    }
    const given = (explicit ?? (mb?.sourceMaterial as BodyMaterial | undefined) ?? DEFAULT_MATERIAL) as BodyMaterial;
    const look = bodyLook(given);
    // A body's photographed maps repeat over its rest surface (the document's frame), as the viewport projects them.
    const uv = look.material.surface ? surfaceUv(mesh.positions, mesh.normals, given.maps?.size ?? null) : null;
    out.push({ body: s.sceneId, local: piece(mesh.positions, mesh.normals, uv, indices, 0, indices.length, center, null), ...look });
  }
  return out;
}
