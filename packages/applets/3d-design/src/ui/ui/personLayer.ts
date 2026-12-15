/**
 * The people of a design's live world (docs/formats.md § a person in the scene): each robot of bodies the compile
 * placed from the declared scene (`CompiledScene.people`) drawn as its definition's skinned model, its look's shape
 * and colours, wearing its look's hair, outfit and footwear (world/sim-mesh.js skinnedLook), its skin moved each frame
 * by its bodies as the engine has them and a loose garment by its cloth (poseSkinned). Its bodies themselves are not drawn: they are no feature of the document. A person whose model does
 * not read is not drawn, and the layer says why (`problems`).
 */
import * as THREE from "three";
import { skinnedLook, poseSkinned, framePoser, type SkinnedLook, type SkinnedPart, type SkinnedPbr, type SkinnedPbrSet } from "@commandagi/world/sim-mesh.js";
import { buildDigitalHumanMaterial, updateDigitalHumanWrinkles } from "@commandagi/world/digital-human-materials.js";
import type { CompiledPerson } from "../../sim/compile";

/** A person's definition and its model's meshes, every scene of its GLB (the host's `model(device, { scenes: "all" })`). */
export interface PersonModel {
  definition: unknown;
  meshes: readonly unknown[];
}

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Cache of decoded embedded glTF PBR textures across all people in a scene (decoded once per unique image buffer). */
const embeddedTextureCache = new Map<string, Promise<THREE.Texture | null>>();

function imageCacheKey(img: { mimeType: string; bytes: Uint8Array }, color: boolean): string {
  const b = img.bytes;
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(b.byteLength / 64));
  for (let i = 0; i < b.byteLength; i += step) {
    h ^= b[i]!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${color ? "srgb" : "lin"}:${img.mimeType}:${b.byteLength}:${h.toString(16)}`;
}

function decodeEmbeddedTexture(img: { mimeType: string; bytes: Uint8Array } | null | undefined, color: boolean): Promise<THREE.Texture | null> {
  if (!img || typeof createImageBitmap !== "function" || typeof Blob !== "function") return Promise.resolve(null);
  const key = imageCacheKey(img, color);
  let p = embeddedTextureCache.get(key);
  if (!p) {
    p = createImageBitmap(new Blob([img.bytes as BlobPart], { type: img.mimeType }))
      .then((bitmap) => {
        const t = new THREE.Texture(bitmap as unknown as HTMLImageElement);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.flipY = false;
        t.anisotropy = 8;
        t.generateMipmaps = true;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.needsUpdate = true;
        return t;
      })
      .catch(() => null);
    embeddedTextureCache.set(key, p);
  }
  return p;
}

type PersonLookColors = { skin?: readonly number[]; hair?: readonly number[]; top?: readonly number[]; bottom?: readonly number[]; shoes?: readonly number[] };

function isHiVisColor(rgb: readonly number[] | undefined): boolean {
  return !!rgb && rgb.length >= 3 && rgb[0]! > 0.72 && rgb[1]! > 0.78 && rgb[2]! < 0.28;
}

function pbrKeyForPart(part: SkinnedPart, lookColors: PersonLookColors | undefined): string | null {
  if (part.name === "skin") return "skin";
  if (part.name === "brows" || part.name.startsWith("hair:")) return "hair";
  if (part.name.endsWith(":bottom")) return "fabric_bottom";
  if (part.name.endsWith(":top")) return isHiVisColor(lookColors?.top) ? "hivis" : "fabric_top";
  if (part.name.startsWith("footwear:")) return "leather";
  return null;
}

function hairRoughnessFactor(partName: string, personId: string): { rough: number; sheen: number; sheenRough: number } {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < personId.length; i++) h = Math.imul(h ^ personId.charCodeAt(i), 16777619) >>> 0;
  const jitter = (((h & 255) / 255) - 0.5) * 0.12;
  if (partName === "hair:curly_coiled" || partName === "hair:afro") {
    return { rough: Math.min(0.96, Math.max(0.74, 0.84 + jitter)), sheen: 0.42, sheenRough: 0.58 };
  }
  if (partName === "hair:tousled_wavy" || partName === "hair:layered_bob" || partName === "hair:ponytail" || partName === "hair:long") {
    return { rough: Math.min(0.82, Math.max(0.54, 0.66 + jitter)), sheen: 0.72, sheenRough: 0.34 };
  }
  return { rough: Math.min(0.88, Math.max(0.62, 0.74 + jitter)), sheen: 0.56, sheenRough: 0.42 };
}

function buildPartMaterial(part: SkinnedPart, look: SkinnedLook, lookColors: PersonLookColors | undefined, disposed: () => boolean, personId = ""): THREE.Material {
  const rough = part.material?.roughness ?? 0.7;
  // Universal character backends (charbaby, CC5, MetaHuman, MHR, VRM, Mixamo, Rigify, SMPL-X):
  // upgrade directly to Digital Human Shaders v2 (10-zone skin SSS, 4-layer eyes, Kajiya-Kay hair, dynamic wrinkles).
  const dhCfg = part.material?.digitalHuman as Record<string, unknown> | undefined;
  if (dhCfg) {
    const pbrMaps = (part.material?.pbrMaps ?? {}) as { baseColor?: number; normal?: number; normalScale?: number; metallicRoughness?: number; aux?: Record<string, number> };
    const images = look.pbr?.images ?? [];
    const baseOrig = {
      name: part.material?.name ?? part.name,
      vertexColors: !Number.isInteger(pbrMaps.baseColor),
      roughness: rough,
      metalness: part.material?.metallic ?? 0,
      side: THREE.DoubleSide,
    };
    const mat = buildDigitalHumanMaterial(THREE, baseOrig, dhCfg, {}) as THREE.MeshPhysicalMaterial;
    const auxEntries = Object.entries(pbrMaps.aux ?? {});
    if (Number.isInteger(pbrMaps.baseColor) || Number.isInteger(pbrMaps.normal) || Number.isInteger(pbrMaps.metallicRoughness) || auxEntries.length > 0) {
      void Promise.all([
        Number.isInteger(pbrMaps.baseColor) ? decodeEmbeddedTexture(images[pbrMaps.baseColor!], true) : Promise.resolve(null),
        Number.isInteger(pbrMaps.normal) ? decodeEmbeddedTexture(images[pbrMaps.normal!], false) : Promise.resolve(null),
        Number.isInteger(pbrMaps.metallicRoughness) ? decodeEmbeddedTexture(images[pbrMaps.metallicRoughness!], false) : Promise.resolve(null),
        Promise.all(auxEntries.map(async ([slot, imgIdx]) => [slot, await decodeEmbeddedTexture(images[imgIdx], false)] as const)),
      ]).then(([albedoTex, normalTex, roughTex, auxPairs]) => {
        if (disposed()) return;
        if (albedoTex) {
          mat.map = albedoTex;
          mat.vertexColors = false;
        }
        if (normalTex) {
          mat.normalMap = normalTex;
          const ns = pbrMaps.normalScale ?? 0.85;
          mat.normalScale = new THREE.Vector2(ns, ns);
        }
        if (roughTex) {
          mat.roughnessMap = roughTex;
        }
        const u = (mat.userData?.digitalHumanUniforms ?? mat.userData?.charbabyShaderUniforms) as Record<string, { value: unknown }> | undefined;
        if (u) {
          for (const [slot, tex] of auxPairs) {
            if (!tex) continue;
            if (slot === "sss_thickness" && u.uSssMap) { u.uSssMap.value = tex; if (u.uHasSssMap) u.uHasSssMap.value = 1.0; }
            if (slot === "micro_normal" && u.uMicroNrm) { u.uMicroNrm.value = tex; if (u.uHasMicroNrm) u.uHasMicroNrm.value = 1.0; }
            if (slot === "skin_zone_mask" && u.uZoneMask) { u.uZoneMask.value = tex; if (u.uHasZoneMask) u.uHasZoneMask.value = 1.0; }
            if (slot === "cavity_ao" && u.uCavityAo) { u.uCavityAo.value = tex; if (u.uHasCavityAo) u.uHasCavityAo.value = 1.0; }
            if (slot === "wrinkle_mask" && u.uWrinkleMask) { u.uWrinkleMask.value = tex; if (u.uHasWrinkleMask) u.uHasWrinkleMask.value = 1.0; }
          }
        }
        mat.needsUpdate = true;
      });
    }
    return mat;
  }
  if (part.name === "eyes") {
    return new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.08, metalness: 0, clearcoat: 1.0, clearcoatRoughness: 0.05, side: THREE.DoubleSide });
  }
  const pbr: SkinnedPbr | undefined = look.pbr;
  const pbrKey = part.uvs && pbr ? pbrKeyForPart(part, lookColors) : null;
  const set: SkinnedPbrSet | undefined = pbrKey ? pbr?.sets?.[pbrKey] : undefined;
  const hairTune = pbrKey === "hair" && part.name.startsWith("hair:") ? hairRoughnessFactor(part.name, personId) : null;
  if (!set || !pbr) {
    return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: hairTune?.rough ?? rough, metalness: 0, side: THREE.DoubleSide });
  }

  // Blend sheen tint naturally with the person's own skin/hair/garment color so grazing scatter looks organic on every tone
  const sc = set.sheenColor ?? [0.85, 0.85, 0.85];
  const sheenColor = new THREE.Color().setRGB(sc[0]!, sc[1]!, sc[2]!, THREE.SRGBColorSpace);
  if (pbrKey === "skin" && lookColors?.skin) {
    const sCol = new THREE.Color().setRGB(lookColors.skin[0]!, lookColors.skin[1]!, lookColors.skin[2]!, THREE.SRGBColorSpace);
    sheenColor.lerp(sCol, 0.55);
  } else if (pbrKey === "hair" && lookColors?.hair) {
    const hCol = new THREE.Color().setRGB(lookColors.hair[0]!, lookColors.hair[1]!, lookColors.hair[2]!, THREE.SRGBColorSpace);
    sheenColor.lerp(hCol, 0.5);
  } else if ((pbrKey === "fabric_top" && lookColors?.top) || (pbrKey === "fabric_bottom" && lookColors?.bottom)) {
    const c = (pbrKey === "fabric_top" ? lookColors?.top : lookColors?.bottom)!;
    const fCol = new THREE.Color().setRGB(c[0]!, c[1]!, c[2]!, THREE.SRGBColorSpace);
    sheenColor.lerp(fCol, 0.35);
  }

  const mat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: hairTune?.rough ?? rough,
    metalness: 0,
    sheen: hairTune?.sheen ?? set.sheen ?? 0,
    sheenRoughness: hairTune?.sheenRough ?? set.sheenRoughness ?? 0.65,
    sheenColor,
    side: THREE.DoubleSide,
  });

  const normalScale = part.name === "brows" ? (set.normalScale ?? 0.7) * 0.65 : (set.normalScale ?? 0.75);
  const albedoImg = set.albedo !== undefined ? pbr.images[set.albedo] : null;
  const normalImg = set.normal !== undefined ? pbr.images[set.normal] : null;
  const roughImg = set.roughness !== undefined ? pbr.images[set.roughness] : null;

  void Promise.all([
    decodeEmbeddedTexture(albedoImg, true),
    decodeEmbeddedTexture(normalImg, false),
    decodeEmbeddedTexture(roughImg, false),
  ]).then(([albedoTex, normalTex, roughTex]) => {
    if (disposed()) return;
    if (albedoTex) {
      mat.map = albedoTex;
      if (pbrKey === "skin") {
        // Skin albedo texture already carries full 1024x1024 MPFB2 shading; tint uniformly to person's look.skin
        const target = lookColors?.skin ?? look.bakeMean ?? [0.808, 0.6462, 0.5582];
        const mean = look.bakeMean ?? [0.808, 0.6462, 0.5582];
        mat.vertexColors = false;
        mat.color.setRGB(
          srgbToLinear(target[0]!) / Math.max(0.01, srgbToLinear(mean[0]!)),
          srgbToLinear(target[1]!) / Math.max(0.01, srgbToLinear(mean[1]!)),
          srgbToLinear(target[2]!) / Math.max(0.01, srgbToLinear(mean[2]!)),
        );
      } else if (pbrKey === "hivis") {
        // Hi-vis vest texture carries both neon mesh and true metallic-silver reflective tape directly
        mat.vertexColors = false;
        mat.color.setRGB(1, 1, 1);
      }
    }
    if (normalTex) {
      mat.normalMap = normalTex;
      mat.normalScale = new THREE.Vector2(normalScale, normalScale);
    }
    if (roughTex) {
      mat.roughnessMap = roughTex;
      mat.roughness = hairTune ? Math.min(1.0, hairTune.rough / 0.74) : 1.0;
      if (set.metalness && set.metalness > 0) {
        mat.metalnessMap = roughTex;
        mat.metalness = set.metalness;
      }
    }
    mat.needsUpdate = true;
  });

  return mat;
}

export class PersonLayer {
  readonly group = new THREE.Group();
  readonly problems: string[] = [];
  private disposed = false;
  private readonly drawn: { id: string; look: SkinnedLook; geometries: THREE.BufferGeometry[]; materials: THREE.Material[] }[] = [];
  /** The robots of bodies this layer draws, by id. */
  get ids(): Set<string> {
    return new Set(this.drawn.map((d) => d.id));
  }

  /** `bodies`: the compiled scene's bodies (where each person's bodies start). */
  constructor(people: readonly CompiledPerson[], bodies: readonly { id: string; at?: number[]; rot?: number[] }[], models: ReadonlyMap<string, PersonModel>) {
    this.group.name = "people";
    const byId = new Map(bodies.map((b) => [b.id, b]));
    for (const p of people) {
      const model = models.get(p.device);
      if (!model) {
        this.problems.push(`${p.id}: its model did not read`);
        continue;
      }
      const look = skinnedLook({ ...p, definition: model.definition, carried: new Map(p.carried), cloths: p.cloths, strands: p.strands }, model.meshes, bodies);
      if (!look) {
        this.problems.push(`${p.id}: its model has no skinned mesh of its body`);
        continue;
      }
      if (p.rest) {
        poseSkinned(look, (id) => {
          const b = byId.get(id);
          return b ? { p: b.at ?? [0, 0, 0], q: b.rot ?? [0, 0, 0, 1] } : null;
        });
      }
      const geometries: THREE.BufferGeometry[] = [];
      const materials: THREE.Material[] = [];
      const lookColors = p.look as PersonLookColors | undefined;
      for (const part of look.meshes) {
        const g = new THREE.BufferGeometry();
        if (!p.rest) {
          part.positions.set(part.rest);
          part.normals.set(part.restNormals);
        }
        g.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
        g.setAttribute("normal", new THREE.BufferAttribute(part.normals, 3));
        // The look's colours are sRGB; three.js blends vertex colours in linear light.
        g.setAttribute("color", new THREE.BufferAttribute(Float32Array.from(part.colors, srgbToLinear), 3));
        if (part.uvs) g.setAttribute("uv", new THREE.BufferAttribute(part.uvs, 2));
        g.computeBoundingSphere();
        const mat = buildPartMaterial(part, look, lookColors, () => this.disposed, p.id);
        const mesh = new THREE.Mesh(g, mat);
        const dhShader = (part.material?.digitalHuman as { shader?: string } | undefined)?.shader;
        if (dhShader === "iris") mesh.renderOrder = 1;
        else if (dhShader === "eye_occlusion") mesh.renderOrder = 2;
        else if (dhShader === "cornea") mesh.renderOrder = 3;
        else if (dhShader === "tearline") mesh.renderOrder = 4;
        mesh.castShadow = dhShader !== "eye_occlusion" && dhShader !== "tearline";
        mesh.receiveShadow = true;
        mesh.name = `${p.id}/${part.name}`;
        mesh.frustumCulled = false;
        this.group.add(mesh);
        geometries.push(g);
        materials.push(mat);
      }
      this.drawn.push({ id: p.id, look, geometries, materials });
    }
  }

  /** How many frames posed the people (a capture's check that a step reaches them). */
  posed = 0;

  /** A sum over a person's drawn vertices (mm), or null: it changes when the person is drawn in another pose (a capture's check that the view follows the world). */
  drawnSum(id: string): number | null {
    const d = this.drawn.find((x) => x.id === id);
    if (!d) return null;
    let sum = 0;
    for (const g of d.geometries) {
      const a = g.getAttribute("position").array as Float32Array;
      for (let i = 0; i < a.length; i += 7) sum += a[i]!;
    }
    return Math.round(sum);
  }

  /** Pose every person by a frame of the engine (world/sim.js simLayout: its bodies, and a loose garment's cloth particles). */
  setFrame(frame: ArrayLike<number> | null, layout: { bodies: { id: string; at: number }[]; particles?: { id: string; at: number; per: number; every?: number; slots?: number[] }[]; faces?: { unit: string; at: number; names: string[] }[] } | null): void {
    if (!frame || !layout) return;
    this.posed++;
    const { poseOf, clothAt, faceOf } = framePoser(layout, frame);
    for (const d of this.drawn) {
      poseSkinned(d.look, poseOf, clothAt, faceOf);
      if (d.look.wrinkleWeights) {
        for (const mat of d.materials) updateDigitalHumanWrinkles(mat, d.look.wrinkleWeights);
      }
      for (const g of d.geometries) {
        g.getAttribute("position").needsUpdate = true;
        g.getAttribute("normal").needsUpdate = true;
      }
    }
  }

  /**
   * Pose one person by its rig (../model/personRig personBodyPoser): `poseOf(body id, where the body started)` → where
   * it is now, or null to leave it where it started.
   */
  poseOne(id: string, poseOf: (body: string, start: { p: number[]; q: number[] }) => { p: number[]; q: number[] } | null): void {
    for (const d of this.drawn) {
      if (d.id !== id) continue;
      const slot = new Map(d.look.slots.map((s, j) => [s, j]));
      poseSkinned(d.look, (body: string) => {
        const j = slot.get(body);
        return j === undefined ? null : poseOf(body, d.look.start[j]!);
      });
      for (const g of d.geometries) {
        g.getAttribute("position").needsUpdate = true;
        g.getAttribute("normal").needsUpdate = true;
        g.computeBoundingSphere();
      }
    }
  }

  /** The people not drawn (the ghosts of the newest frame, docs/fpv-walker.md § decisions 5). */
  hide(ids: ReadonlySet<string>): void {
    for (const m of this.group.children) m.visible = !ids.has(m.name.slice(0, m.name.indexOf("/")));
  }

  private readonly clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private clipped: string | null = null;
  /**
   * A person seen from its own eyes (walk mode): what of it is above `zMm` (its head and hair) is not drawn; its arms and
   * legs are, when it looks down. Null: drawn whole again.
   */
  clipAbove(id: string | null, zMm: number | null): void {
    if (id !== this.clipped) {
      for (const m of this.group.children as THREE.Mesh[]) {
        const mine = id !== null && m.name.startsWith(`${id}/`);
        (m.material as THREE.Material).clippingPlanes = mine ? [this.clip] : null;
        (m.material as THREE.Material).needsUpdate = true;
      }
      this.clipped = id;
    }
    if (zMm !== null) this.clip.constant = zMm;
  }

  dispose(): void {
    this.disposed = true;
    for (const child of this.group.children) {
      const m = child as THREE.Mesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.group.clear();
  }
}
