import type * as THREE from "three";
import type { SurfaceTexture } from "@commandagi/3d-core/materials";
import { applyAperiodicMetal, applyFfcRelief, applyPcbLaminate } from "./surfaceRelief";
import { addRenderBevelAttributes, applyRenderBevel, bevelScaleForMaterial } from "./renderBevel";

export { applyAperiodicMetal, applyFfcRelief, applyPcbLaminate, addRenderBevelAttributes, applyRenderBevel, bevelScaleForMaterial };

/**
 * The materials a mesh body draws: the entries of its source list that its triangle ranges name, in order, and its
 * ranges renumbered to them. A placed document's bodies each carry the list of all its bodies' materials (one mesh
 * observed for the whole file, then split by body), so a body that made a material for every entry made bodies² of
 * them: bunker's care unit made hundreds of thousands while it built (2026-11-06).
 */
export interface MaterialRange {
  start: number;
  count: number;
  materialIndex: number;
}

export function drawnMaterials(
  sources: number,
  ranges: readonly MaterialRange[] | undefined,
): { used: number[]; ranges: MaterialRange[] } {
  const drawn = (ranges ?? []).filter((g) => g.count > 0 && g.materialIndex >= 0 && g.materialIndex < sources);
  // A source with no usable range draws with its first material.
  const used = drawn.length ? [...new Set(drawn.map((g) => g.materialIndex))].sort((a, b) => a - b) : [0];
  const slot = new Map(used.map((index, k) => [index, k]));
  return { used, ranges: drawn.map((g) => ({ start: g.start, count: g.count, materialIndex: slot.get(g.materialIndex)! })) };
}

/** What `passesLight` reads of a material: three.js's own fields. */
export interface LightPassing {
  transparent: boolean;
  opacity: number;
  transmission?: number;
}

/**
 * Whether a body's material lets the light through, so it casts no shadow: glass or a clear plastic (`transmission`
 * of 0.5 or more), or a body drawn more than half see-through (`opacity` under 0.5). A shadow map has no partial
 * shadow, and three.js draws a transmissive body's shadow as solid, which put a rooflit hall in the dark.
 */
export function passesLight(material: LightPassing | readonly LightPassing[]): boolean {
  const mats = Array.isArray(material) ? material : [material as LightPassing];
  return mats.length > 0 && mats.every((m) => (m.transmission ?? 0) >= 0.5 || (m.transparent && m.opacity < 0.5));
}

/** Material finish family for procedural micro-relief and mesoscale roughness variation; null skips enhancement. */
export type SurfaceClass = "brushed" | "blasted" | "machined" | "satin" | "matte" | null;

/** The fields `surfaceClass` inspects on a resolved body material. */
export interface SurfaceProfile {
  metalness: number;
  roughness: number;
  transmission?: number;
  opacity?: number;
  clearcoat?: number;
  anisotropy?: number;
  emissiveIntensity?: number;
  maps?: unknown;
}

/**
 * Classify a resolved PBR material for default object-space micro-relief and mesoscale roughness variation.
 * Photographed maps, emitters, glass/see-through bodies, mirror-polish metals and clear-coated lacquers (such as PCB
 * solder mask) return `null` so their authored optical look is preserved untouched.
 */
export function surfaceClass(m: SurfaceProfile, hasMaps = Boolean(m.maps)): SurfaceClass {
  if (hasMaps || (m.emissiveIntensity ?? 0) > 0) return null;
  if ((m.transmission ?? 0) >= 0.3 || (m.opacity ?? 1) < 0.95) return null;
  if (m.roughness < 0.08) return null;
  if ((m.clearcoat ?? 0) >= 0.5) return null;
  if (m.metalness >= 0.5) {
    if ((m.anisotropy ?? 0) > 0) return "brushed";
    return m.roughness >= 0.33 ? "blasted" : "machined";
  }
  return m.roughness >= 0.7 ? "matte" : "satin";
}

/** Default object-space micro-relief (mm) implied by each surface class when a preset names none. */
export const CLASS_RELIEF: Record<Exclude<SurfaceClass, null>, SurfaceTexture> = {
  brushed: { kind: "brushed", scale: 0.02, depth: 0.002 },
  blasted: { kind: "bead-blast", scale: 0.06, depth: 0.003 },
  machined: { kind: "grain", scale: 0.08, depth: 0.0015 },
  satin: { kind: "grain", scale: 0.2, depth: 0.006 },
  matte: { kind: "grain", scale: 0.4, depth: 0.03 },
};

/** Mesoscale (11–180 mm) roughness wander (± fraction of roughness) and subtle dielectric tone variation. */
/** `bump`: the same variation as a relief (mm), so a large flat panel's reflection wanders as a real panel's does. */
export const CLASS_MOTTLE: Record<Exclude<SurfaceClass, null>, { rough: number; tone: number; bump: number }> = {
  brushed: { rough: 0.1, tone: 0, bump: 0.05 },
  blasted: { rough: 0.08, tone: 0, bump: 0.06 },
  machined: { rough: 0.12, tone: 0, bump: 0.04 },
  satin: { rough: 0.12, tone: 0.04, bump: 0.15 },
  matte: { rough: 0.08, tone: 0.05, bump: 0.22 },
};

const MOTTLE_GLSL = /* glsl */ `
varying vec3 vMottlePos;
const mat3 MOTTLE_ROT = mat3(
   0.80, -0.48,  0.36,
   0.36,  0.80,  0.48,
  -0.48, -0.36,  0.80
);
float mottleHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973) + vec3(0.17, 0.29, 0.41));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float mottleNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(mix(mottleHash(i), mottleHash(i + vec3(1.0, 0.0, 0.0)), u.x),
        mix(mottleHash(i + vec3(0.0, 1.0, 0.0)), mottleHash(i + vec3(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(mottleHash(i + vec3(0.0, 0.0, 1.0)), mottleHash(i + vec3(1.0, 0.0, 1.0)), u.x),
        mix(mottleHash(i + vec3(0.0, 1.0, 1.0)), mottleHash(i + vec3(1.0, 1.0, 1.0)), u.x), u.y),
    u.z
  );
}
// Signed aperiodic domain-warped mesoscale variation in [-1, 1] across 180, 45, 11 and 3.5 mm octaves (smudges + irregularities).
float mottleAt(vec3 p) {
  float px = length(fwidth(p));
  float f45 = 1.0 - smoothstep(0.5, 2.0, px / 45.0);
  float f11 = 1.0 - smoothstep(0.5, 2.0, px / 11.0);
  float f3 = 1.0 - smoothstep(0.5, 2.0, px / 3.5);
  vec3 pRot = MOTTLE_ROT * p;
  vec3 warp = vec3(
    mottleNoise(p / 37.0 + vec3(1.9, 4.3, 2.1)),
    mottleNoise(pRot / 37.0 + vec3(7.1, 2.5, 8.9)),
    mottleNoise(p / 37.0 + vec3(5.3, 9.7, 1.3))
  ) - 0.5;
  vec3 pw = p + warp * 16.0;
  float n = 0.42 * (mottleNoise(pw / 180.0) - 0.5)
          + 0.28 * (mottleNoise(MOTTLE_ROT * pw / 45.0 + vec3(3.1, 1.7, 5.3)) - 0.5) * f45
          + 0.20 * (mottleNoise(pw / 11.0 + vec3(7.7, 2.9, 11.1)) - 0.5) * f11
          + 0.10 * (mottleNoise(MOTTLE_ROT * pw / 3.5 + vec3(13.3, 6.1, 4.7)) - 0.5) * f3;
  return clamp(n * 2.0, -1.0, 1.0);
}
`;

/**
 * Chain object-space mesoscale roughness and subtle tone variation onto a shared physical material, preserving any
 * prior `onBeforeCompile` hook (such as `applyRelief`). Works in local mm without UVs and stays compatible with
 * `BatchedMesh` instancing.
 */
export function applySurfaceMottle(mat: THREE.MeshStandardMaterial, cls: SurfaceClass): boolean {
  if (!cls) return false;
  const { rough, tone, bump } = CLASS_MOTTLE[cls];
  const inner = mat.onBeforeCompile;
  const innerKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    inner.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vMottlePos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMottlePos = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${MOTTLE_GLSL}`)
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>\nfloat mottleVal = mottleAt(vMottlePos);\n${tone > 0 ? `diffuseColor.rgb *= 1.0 + ${tone.toFixed(3)} * mottleVal;` : ""}`,
      )
      // The variation as a relief: its screen derivatives tilt the normal (Mikkelsen's surface gradient).
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
{
  float mH = mottleVal * ${bump.toFixed(3)};
  vec3 mSx = dFdx( -vViewPosition ), mSy = dFdy( -vViewPosition );
  vec3 mR1 = cross( mSy, normal ), mR2 = cross( normal, mSx );
  float mDet = dot( mSx, mR1 );
  vec3 mB = abs( mDet ) * normal - ( mDet < 0.0 ? -1.0 : 1.0 ) * ( dFdx( mH ) * mR1 + dFdy( mH ) * mR2 );
  if ( dot( mB, mB ) > 1e-20 ) normal = normalize( mB );
}`,
      )
      // Applied immediately before lights_physical_fragment so it modulates the final roughness after any relief clamp.
      .replace(
        "#include <lights_physical_fragment>",
        `roughnessFactor = clamp(roughnessFactor * (1.0 + ${rough.toFixed(3)} * mottleVal), 0.06, 1.0);\n#include <lights_physical_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => `${innerKey.call(mat)}|mottle:${cls}`;
  mat.needsUpdate = true;
  return true;
}
