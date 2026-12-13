/**
 * A material's small relief (`texture`: grain, bead blast, brushed, layer lines, aperiodic metal, laminated FR4 PCB,
 * Kapton FFC flex; @commandagi/3d-core/materials) drawn on three.js's physical material: a height field of the body's
 * own coordinates (mm), so the relief stays on the part as it moves, bent into the normal (Mikkelsen's surface
 * gradient, as three.js's bump map) where a pixel is finer than the relief's period. Where the relief is finer than a
 * pixel (a 0.05 mm bead blast seen from a metre away) it cannot be drawn as bumps, and drawing it would shimmer: it is
 * drawn as what it does to the light there, a rougher surface (its slopes, depth over period, widen the highlight;
 * Kirchhoff's rough surface, as a microfacet roughness).
 *
 * Every procedural noise in this module is mathematically aperiodic in 3D object-space mm (irrational octave scales
 * paired with a non-axis-aligned orthogonal rotation matrix and domain warping), so machined metals, PCB laminates,
 * and flex cables never exhibit repeating 2D texture tiles at any zoom level.
 *
 * In a photograph of the real world (a georeferenced design over the Matrix's photoreal ground) a surface also has what
 * a material's numbers leave out (`SurfaceLook`): a cast or poured surface's tone and roughness wander over metres; a
 * metal sheet out of doors carries streaks down its height; glass reflects more at a grazing angle (Fresnel), so a
 * see-through pane reads as glass and not as a tinted hole. Without them the TalOS warehouse's hall read as flat grey
 * CAD on a photograph (2026-11-07).
 */
import type * as THREE from "three";
import type { SurfaceTexture } from "@commandagi/3d-core/materials";

export type ExtendedReliefKind = SurfaceTexture["kind"] | "aperiodic-metal" | "fr4-pcb" | "ffc-kapton";

export interface ProceduralReliefTexture {
  kind: ExtendedReliefKind;
  /** Feature period in mm (grain cell, brush stroke width, weave pitch, or conductor pitch). */
  scale: number;
  /** Relief peak-to-valley depth in mm. */
  depth: number;
  /** Primary axis in object space: brush direction, PCB board normal, or FFC trace travel axis. */
  direction?: [number, number, number];
  /** Optional secondary axis in object space (e.g. FFC ribbon width axis). */
  tangent?: [number, number, number];
  /** Optional oil/handling smudge roughness amplitude (defaults by kind). */
  smudge?: number;
  /** Optional sparse micro-scratch intensity (defaults by kind). */
  scratches?: number;
  /** Optional thickness (mm) for laminated FR4 stackup strata (default 1.6 mm). */
  thickness?: number;
}

const KINDS: Record<ExtendedReliefKind, number> = {
  grain: 0,
  "bead-blast": 1,
  brushed: 2,
  "layer-lines": 3,
  "aperiodic-metal": 4,
  "fr4-pcb": 5,
  "ffc-kapton": 6,
};

/** What a surface is, for its look in a photograph: glass, a metal, a mineral (concrete, asphalt, stone), or neither. */
export type SurfaceKind = "glass" | "metal" | "mineral" | "plain";
export interface SurfaceLook {
  kind: SurfaceKind;
  /** A glass's index of refraction: its reflectance head-on is ((n − 1)/(n + 1))². */
  ior: number;
}

/** The look of a material in a photograph, from its own numbers; null when it has none (an emitter, a smooth plastic). */
export function surfaceLook(m: {
  metalness: number;
  roughness: number;
  transmission?: number;
  opacity?: number;
  ior?: number;
  emissiveIntensity?: number;
}): SurfaceLook | null {
  const ior = m.ior ?? 1.5;
  if ((m.emissiveIntensity ?? 0) > 0) return null;
  if ((m.transmission ?? 0) >= 0.3 || ((m.opacity ?? 1) < 0.95 && m.metalness < 0.2 && m.roughness < 0.4)) return { kind: "glass", ior };
  if (m.metalness >= 0.2) return { kind: "metal", ior };
  if (m.roughness >= 0.5) return { kind: "mineral", ior };
  return null;
}

/** The relief's slope (depth over period), and how much it adds to a roughness where it is finer than a pixel. */
export function reliefRoughness(roughness: number, t: Pick<ProceduralReliefTexture, "scale" | "depth">): number {
  const slope = Math.min(1, t.depth / t.scale);
  return Math.min(1, Math.sqrt(roughness * roughness + slope * slope));
}

const NOISE = /* glsl */ `
varying vec3 vReliefPos;
varying vec3 vReliefNormal;
uniform float reliefScale;
uniform float reliefDepth;
uniform vec3 reliefDir;
uniform vec3 reliefTan;
uniform int reliefKind;
uniform float reliefSmudge;
uniform float reliefScratches;
uniform float reliefThickness;

// Non-axis-aligned orthogonal rotation matrix (det = +1) breaking Cartesian lattice alignment across octaves.
const mat3 RELIEF_ROT = mat3(
   0.80, -0.48,  0.36,
   0.36,  0.80,  0.48,
  -0.48, -0.36,  0.80
);

float reliefHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973) + vec3(0.17, 0.31, 0.43));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float reliefNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(mix(reliefHash(i), reliefHash(i + vec3(1.0, 0.0, 0.0)), u.x),
        mix(reliefHash(i + vec3(0.0, 1.0, 0.0)), reliefHash(i + vec3(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(reliefHash(i + vec3(0.0, 0.0, 1.0)), reliefHash(i + vec3(1.0, 0.0, 1.0)), u.x),
        mix(reliefHash(i + vec3(0.0, 1.0, 1.0)), reliefHash(i + vec3(1.0, 1.0, 1.0)), u.x), u.y),
    u.z
  );
}

// 4-octave rotated aperiodic fBm in [0, 1] with irrational frequency ratios (never tiles or repeats).
float reliefFbm(vec3 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * reliefNoise(p);
    p = RELIEF_ROT * (p * 2.0731) + vec3(13.7, 7.3, 19.1);
    a *= 0.5;
  }
  return v;
}

// Domain-warped aperiodic organic field for oil/fingerprint smudges and subtle alloy inhomogeneity.
float reliefSmudgeField(vec3 p) {
  vec3 q = p * 0.065;
  vec3 w = vec3(
    reliefFbm(q + vec3(1.7, 9.2, 3.4)),
    reliefFbm(q + vec3(8.3, 2.8, 5.1)),
    reliefFbm(q + vec3(4.1, 6.5, 11.2))
  );
  float base = reliefFbm(q * 1.45 + (w - 0.5) * 2.35);
  // Subtle fingerprint-like oil ridge modulation inside localized blotches.
  float ridge = sin(dot(p, vec3(0.62, 0.51, -0.59)) * 7.5 + w.x * 11.0) * 0.5 + 0.5;
  float patchMask = smoothstep(0.46, 0.74, base);
  return (base - 0.5) * 1.4 + patchMask * (ridge - 0.5) * 0.42;
}

// Sparse straight directional CNC/handling micro-scratches in object-space mm: never closed contour rings, never periodic.
float reliefMicroScratches(vec3 p) {
  float px = length(fwidth(p));
  float fade = 1.0 - smoothstep(0.16, 0.75, px);
  // Two non-orthogonal rotated frames where anisotropic stretched noise yields true straight fine hairlines.
  vec3 p1 = RELIEF_ROT * p;
  float streak1 = reliefNoise(vec3(p1.x * 7.5, p1.y * 0.22, p1.z * 7.5) + vec3(4.3, 1.7, 9.1));
  float mask1 = smoothstep(0.62, 0.86, reliefNoise(p1 * 0.14 + vec3(1.1, 5.2, 3.8)));
  float s1 = smoothstep(0.76, 0.94, streak1) * mask1;

  vec3 p2 = RELIEF_ROT * p1;
  float streak2 = reliefNoise(vec3(p2.x * 0.19, p2.y * 8.2, p2.z * 8.2) + vec3(17.9, 6.4, 2.7));
  float mask2 = smoothstep(0.65, 0.88, reliefNoise(p2 * 0.18 + vec3(9.4, 2.1, 7.6)));
  float s2 = smoothstep(0.78, 0.95, streak2) * mask2 * 0.8;
  return clamp((s1 + s2) * fade, 0.0, 1.0);
}

// Orthonormal basis perpendicular to axis d.
void reliefOrtho(vec3 d, out vec3 u, out vec3 v) {
  vec3 ref = abs(d.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  u = normalize(cross(ref, d));
  v = cross(d, u);
}

// Aperiodic 3D relief height (mm) at a point of the body (kept C2-smooth so dFdx/dFdy normals stay silky and artifact-free).
float reliefHeight(vec3 p) {
  vec3 q = p / reliefScale;
  if (reliefKind == 3) return 0.5 * reliefDepth * sin(6.2831853 * dot(p, reliefDir) / reliefScale);
  if (reliefKind == 2 || reliefKind == 4) {
    // Domain-warped directional CNC/brushed micro-strokes + fine isotropic alloy grain (zero sharp discontinuities).
    float along = dot(q, reliefDir);
    vec3 across = q - along * reliefDir;
    vec3 warp = vec3(reliefNoise(p * 0.14 + 2.3), reliefNoise(p * 0.14 + 11.7), reliefNoise(p * 0.14 + 23.1)) - 0.5;
    float stroke = reliefNoise(across * 0.85 + warp * 0.30 + vec3(along * 0.028)) * 0.60
                 + reliefNoise(RELIEF_ROT * across * 1.95 + vec3(along * 0.065) + 5.9) * 0.40;
    float micro = reliefFbm(q * 0.48 + warp * 0.45) - 0.5;
    return reliefDepth * ((stroke - 0.5) * 0.62 + micro * 0.32);
  }
  if (reliefKind == 5) {
    // FR4 laminate: woven fiberglass cloth on faces, fibrous strata cross-cut on cut edges.
    vec3 nObj = normalize(vReliefNormal);
    float faceUp = abs(dot(nObj, reliefDir));
    float edgeMask = 1.0 - smoothstep(0.32, 0.62, faceUp);
    vec3 uAx, vAx;
    reliefOrtho(reliefDir, uAx, vAx);
    float uC = dot(p, uAx) / max(reliefScale, 0.05);
    float vC = dot(p, vAx) / max(reliefScale, 0.05);
    float warpYarn = sin(6.2831853 * uC + (reliefNoise(p * 0.9) - 0.5) * 0.45);
    float weftYarn = sin(6.2831853 * vC + (reliefNoise(p * 0.9 + 7.1) - 0.5) * 0.45);
    float weave = (warpYarn * warpYarn * 0.5 + weftYarn * weftYarn * 0.5) + 0.35 * warpYarn * weftYarn;
    float orangePeel = reliefFbm(p * 3.8 + 4.2) - 0.5;
    float hAxis = dot(p, reliefDir);
    float strata = sin(6.2831853 * hAxis / max(reliefThickness * 0.16, 0.08) + (reliefNoise(p * 2.5) - 0.5) * 0.7);
    float cutGrain = reliefFbm(vec3(uC * 1.9, vC * 1.9, hAxis * 16.0)) - 0.5;
    float faceH = (weave - 0.5) * 0.45 + orangePeel * 0.55;
    float edgeH = strata * 0.55 + cutGrain * 0.85;
    return reliefDepth * mix(faceH, edgeH * 2.1, edgeMask);
  }
  if (reliefKind == 6) {
    // FFC Kapton flex: parallel raised copper conductor ridges + diagonal bend micro-creases.
    vec3 acrossAx = length(reliefTan) > 0.5 ? normalize(reliefTan) : cross(reliefDir, abs(reliefDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));
    float acrossCoord = dot(p, acrossAx) / max(reliefScale, 0.05);
    float alongCoord = dot(p, reliefDir);
    float phase = fract(acrossCoord) - 0.5;
    // Smooth rounded-trapezoid copper conductor ridge (width ~56% of pitch).
    float ridge = 1.0 - smoothstep(0.18, 0.34, abs(phase));
    float crease = sin((alongCoord * 0.55 + acrossCoord * 0.35) + reliefFbm(p * 0.25) * 2.4) * 0.14;
    float filmMicro = (reliefNoise(p * 5.5) - 0.5) * 0.08;
    return reliefDepth * (ridge + crease + filmMicro);
  }
  // Aperiodic rotated multi-octave grain / bead-blast.
  float h = reliefFbm(q) * 0.72 + reliefNoise(RELIEF_ROT * q * 3.17 + 7.1) * 0.28;
  return reliefDepth * (h - 0.5);
}
`;

// The look's variation is in the scene's frame (mm): a value per point of the surface, faded to its mean where a pixel
// covers more than its period (it would shimmer). Its tone multiplies the base colour; its streaks run down the height.
const LOOK_VERTEX = /* glsl */ `
#ifdef USE_BATCHING
  vLookPos = (modelMatrix * batchingMatrix * vec4(transformed, 1.0)).xyz;
#else
  vLookPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
  vLookUp = abs(normalize(mat3(modelMatrix) * objectNormal).z);
`;
const LOOK_FADE = /* glsl */ `
varying vec3 vLookPos;
varying float vLookUp;
uniform float lookIor;
float lookSeen(float period) { return 1.0 - smoothstep(0.5, 2.0, length(fwidth(vLookPos)) / period); }
`;
type Tinted = "mineral" | "metal";
const LOOK_COLOUR: Record<Tinted, string> = {
  // Concrete and asphalt: blotches of a few metres, and finer mottling, in tone and in roughness.
  mineral: /* glsl */ `
  float lookBig = reliefNoise(vLookPos / 2400.0) * 0.6 + reliefNoise(vLookPos / 900.0 + 3.7) * 0.4;
  float lookFine = reliefNoise(vLookPos / 260.0 + 11.3);
  float lookTone = (lookBig - 0.5) * 0.24 + (lookFine - 0.5) * 0.12 * lookSeen(260.0);
  diffuseColor.rgb *= 1.0 + lookTone;`,
  // A metal sheet out of doors: a slow change of tone, and streaks down its vertical faces.
  metal: /* glsl */ `
  float lookBig = reliefNoise(vLookPos / 3000.0);
  float lookStreak = reliefNoise(vec3(vLookPos.x / 160.0, vLookPos.y / 160.0, vLookPos.z / 5000.0));
  float lookTone = (lookBig - 0.5) * 0.1 + (lookStreak - 0.5) * 0.14 * (1.0 - vLookUp) * lookSeen(160.0);
  diffuseColor.rgb *= 1.0 + lookTone;`,
};
const LOOK_ROUGHNESS: Record<Tinted, string> = {
  mineral: /* glsl */ `roughnessFactor = clamp(roughnessFactor - lookTone * 0.3, 0.04, 1.0);`,
  metal: /* glsl */ `roughnessFactor = clamp(roughnessFactor + lookTone * 0.8, 0.04, 1.0);`,
};
// Schlick's Fresnel: a pane's reflectance from head-on (F0) to 1 at grazing. A pane drawn part see-through (`opacity`)
// is drawn that much more opaque where it reflects, so its reflection of the sky is not faded with its body.
const LOOK_GLASS = /* glsl */ `
  float lookCos = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
  float lookF0 = pow((lookIor - 1.0) / (lookIor + 1.0), 2.0);
  diffuseColor.a = mix(diffuseColor.a, 1.0, lookF0 + (1.0 - lookF0) * pow(1.0 - lookCos, 5.0));
`;

const EXTRA_COLOUR_GLSL: Partial<Record<ExtendedReliefKind, string>> = {
  "aperiodic-metal": /* glsl */ `
  float relSmudge = reliefSmudgeField(vReliefPos);
  float relScratch = reliefMicroScratches(vReliefPos) * reliefScratches;
  float relAlloy = (reliefFbm(vReliefPos * 0.22 + 3.1) - 0.5) * 0.055;
  diffuseColor.rgb *= clamp(1.0 + relAlloy - relSmudge * 0.025 + relScratch * 0.11, 0.82, 1.18);`,
  "fr4-pcb": /* glsl */ `
  vec3 pcbN = normalize(vReliefNormal);
  float pcbEdge = 1.0 - smoothstep(0.32, 0.62, abs(dot(pcbN, reliefDir)));
  vec3 pcbU, pcbV;
  reliefOrtho(reliefDir, pcbU, pcbV);
  float pcbUC = dot(vReliefPos, pcbU) / max(reliefScale, 0.05);
  float pcbVC = dot(vReliefPos, pcbV) / max(reliefScale, 0.05);
  float pcbWeave = 0.5 + 0.5 * (sin(6.2831853 * pcbUC) * sin(6.2831853 * pcbVC));
  float pcbWeaveSeen = 1.0 - smoothstep(0.3, 1.4, length(fwidth(vReliefPos)) / max(reliefScale, 0.05));
  float pcbSmudge = reliefSmudgeField(vReliefPos * 1.4);
  // Top/bottom soldermask: subtle woven 7628 glass cloth visible under translucent green epoxy + organic flux smudges.
  vec3 pcbFaceCol = diffuseColor.rgb * (0.955 + 0.085 * mix(0.5, pcbWeave, pcbWeaveSeen)) * (1.0 - pcbSmudge * 0.05);
  // Cut FR4 edge: authentic stacked prepreg/core laminate strata + fine speckled cross-cut glass bundles + inner copper planes.
  float pcbH = dot(vReliefPos, reliefDir);
  float pcbT = max(reliefThickness, 0.4);
  float pcbZ = fract(pcbH / pcbT + 0.5);
  float pcbPly = 0.5 + 0.5 * sin(6.2831853 * pcbH / (pcbT * 0.115) + (reliefNoise(vReliefPos * 4.5) - 0.5) * 0.95);
  float pcbBundle = reliefFbm(vec3(pcbUC * 2.4, pcbVC * 2.4, pcbH * 18.0));
  float pcbSpeck = smoothstep(0.55, 0.85, reliefNoise(vReliefPos * 24.0 + vec3(2.1, 7.7, 4.3)));
  vec3 fr4Resin = vec3(0.42, 0.41, 0.24);
  vec3 fr4Glass = vec3(0.66, 0.64, 0.44);
  vec3 fr4EdgeCol = mix(fr4Resin, fr4Glass, clamp(pcbPly * 0.46 + pcbBundle * 0.54, 0.0, 1.0));
  fr4EdgeCol = mix(fr4EdgeCol, vec3(0.80, 0.78, 0.60), pcbSpeck * 0.30);
  // Two embedded 1 oz inner copper planes (at ~28% and ~72% of board stackup thickness) catching faint warm glints.
  float pcbCuBand = exp(-pow((pcbZ - 0.28) / 0.022, 2.0)) + exp(-pow((pcbZ - 0.72) / 0.022, 2.0));
  float pcbCuGlint = clamp(pcbCuBand * (0.55 + 0.45 * reliefNoise(vReliefPos * 7.0)), 0.0, 1.0);
  fr4EdgeCol = mix(fr4EdgeCol, vec3(0.82, 0.49, 0.24), pcbCuGlint * 0.76);
  diffuseColor.rgb = mix(pcbFaceCol, fr4EdgeCol, pcbEdge);`,
  "ffc-kapton": /* glsl */ `
  vec3 ffcAcrossAx = length(reliefTan) > 0.5 ? normalize(reliefTan) : cross(reliefDir, abs(reliefDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));
  float ffcPhase = fract(dot(vReliefPos, ffcAcrossAx) / max(reliefScale, 0.05)) - 0.5;
  float ffcTrace = 1.0 - smoothstep(0.18, 0.34, abs(ffcPhase));
  float ffcCrease = reliefFbm(vReliefPos * 0.45 + 2.7) - 0.5;
  vec3 kaptonGap = diffuseColor.rgb * vec3(0.58, 0.42, 0.26);
  vec3 kaptonCopper = mix(diffuseColor.rgb * vec3(1.24, 1.06, 0.78), vec3(0.92, 0.56, 0.20), 0.38);
  diffuseColor.rgb = mix(kaptonGap, kaptonCopper, ffcTrace) * (1.0 + ffcCrease * 0.08);`,
};

const EXTRA_ROUGHNESS_GLSL: Partial<Record<ExtendedReliefKind, string>> = {
  "aperiodic-metal": /* glsl */ `
  roughnessFactor = clamp(roughnessFactor + relSmudge * reliefSmudge - relScratch * 0.14, 0.04, 0.96);`,
  "fr4-pcb": /* glsl */ `
  float pcbFaceRough = clamp(roughnessFactor + pcbSmudge * reliefSmudge + (0.5 - pcbWeave) * 0.04, 0.10, 0.78);
  float pcbEdgeRough = clamp(0.66 + (pcbBundle - 0.5) * 0.18 - pcbCuGlint * 0.42, 0.18, 0.92);
  roughnessFactor = mix(pcbFaceRough, pcbEdgeRough, pcbEdge);`,
  "ffc-kapton": /* glsl */ `
  float ffcSmudge = reliefSmudgeField(vReliefPos * 1.1);
  roughnessFactor = clamp(mix(roughnessFactor + 0.06, roughnessFactor - 0.07, ffcTrace) + ffcSmudge * reliefSmudge, 0.06, 0.65);`,
};

const EXTRA_METALNESS_GLSL: Partial<Record<ExtendedReliefKind, string>> = {
  "fr4-pcb": /* glsl */ `
  metalnessFactor = mix(metalnessFactor, clamp(0.06 + pcbCuGlint * 0.82, 0.0, 0.92), pcbEdge);`,
  "ffc-kapton": /* glsl */ `
  metalnessFactor = clamp(mix(0.08, max(metalnessFactor, 0.68), ffcTrace), 0.0, 0.95);`,
};

const EXTRA_CLEARCOAT_GLSL: Partial<Record<ExtendedReliefKind, string>> = {
  "fr4-pcb": /* glsl */ `
  material.clearcoat *= (1.0 - pcbEdge * 0.95);
  material.clearcoatRoughness = clamp(material.clearcoatRoughness + pcbSmudge * reliefSmudge * 0.75, 0.04, 0.65);`,
  "ffc-kapton": /* glsl */ `
  material.clearcoatRoughness = clamp(material.clearcoatRoughness + ffcSmudge * reliefSmudge * 0.55 + abs(ffcCrease) * 0.08, 0.04, 0.45);`,
};

const EXTRA_NORMAL_GLSL: Partial<Record<ExtendedReliefKind, string>> = {
  "ffc-kapton": /* glsl */ `
  // Analytic derivative of the raised parallel copper conductor ridge for crisp macro bevel highlights.
  if (reliefSeen > 0.0) {
    float ffcAbsP = abs(ffcPhase);
    float ffcSlope = smoothstep(0.18, 0.26, ffcAbsP) * (1.0 - smoothstep(0.26, 0.34, ffcAbsP)) * sign(ffcPhase);
    vec3 ffcAcrossView = normalize(vFfcAcrossView);
    vec3 ffcTang = ffcAcrossView - normal * dot(normal, ffcAcrossView);
    if (length(ffcTang) > 1e-4) {
      normal = normalize(normal + normalize(ffcTang) * (ffcSlope * (reliefDepth / max(reliefScale, 0.05)) * 2.4 * reliefSeen));
    }
  }`,
};

/**
 * Give a physical material the relief of `t`, and the look of a photograph when `look` is given. `roughness` is the
 * material's own; the material's roughness is set here. Returns false when there is nothing to draw.
 */
export function applyRelief(
  mat: THREE.MeshPhysicalMaterial,
  roughness: number,
  t: SurfaceTexture | ProceduralReliefTexture | undefined,
  look: SurfaceLook | null = null,
): boolean {
  const relief = !!t && t.scale > 0 && t.depth > 0;
  const kind = look?.kind ?? "plain";
  if (!relief && kind === "plain") {
    mat.onBeforeCompile = () => {};
    mat.customProgramCacheKey = () => "";
    delete mat.userData.relief;
    mat.roughness = roughness;
    return false;
  }
  const ext = t as ProceduralReliefTexture | undefined;
  const reliefKindName: ExtendedReliefKind | "none" = relief ? ext!.kind : "none";
  const d = ext?.direction ?? (reliefKindName === "fr4-pcb" ? [0, 1, 0] : [0, 0, 1]);
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  const tan = ext?.tangent ?? [0, 0, 0];
  const tl = Math.hypot(tan[0], tan[1], tan[2]);
  const uniforms = {
    reliefScale: { value: relief ? ext!.scale : 1 },
    reliefDepth: { value: relief ? ext!.depth : 0 },
    reliefDir: { value: { x: d[0] / l, y: d[1] / l, z: d[2] / l } },
    reliefTan: { value: tl > 0 ? { x: tan[0] / tl, y: tan[1] / tl, z: tan[2] / tl } : { x: 0, y: 0, z: 0 } },
    reliefKind: { value: relief ? (KINDS[ext!.kind] ?? 0) : 0 },
    reliefRough: { value: relief ? reliefRoughness(roughness, ext!) : roughness },
    reliefSmudge: { value: ext?.smudge ?? (reliefKindName === "aperiodic-metal" ? 0.14 : reliefKindName === "fr4-pcb" ? 0.11 : 0.08) },
    reliefScratches: { value: ext?.scratches ?? (reliefKindName === "aperiodic-metal" ? 0.75 : 0.25) },
    reliefThickness: { value: ext?.thickness ?? 1.6 },
    lookIor: { value: look?.ior ?? 1.5 },
  };
  const tinted = kind === "mineral" || kind === "metal" ? kind : null;
  const extraColour = relief ? (EXTRA_COLOUR_GLSL[ext!.kind] ?? "") : "";
  const extraRough = relief ? (EXTRA_ROUGHNESS_GLSL[ext!.kind] ?? "") : "";
  const extraMetal = relief ? (EXTRA_METALNESS_GLSL[ext!.kind] ?? "") : "";
  const extraCoat = relief ? (EXTRA_CLEARCOAT_GLSL[ext!.kind] ?? "") : "";
  const extraNormal = relief ? (EXTRA_NORMAL_GLSL[ext!.kind] ?? "") : "";
  mat.roughness = roughness;
  mat.userData.relief = uniforms;
  mat.customProgramCacheKey = () => `relief:${relief}:${reliefKindName}:${kind}`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 reliefDir;\nuniform vec3 reliefTan;\nvarying vec3 vReliefPos;\nvarying vec3 vReliefNormal;\nvarying vec3 vFfcAcrossView;\nvarying vec3 vLookPos;\nvarying float vLookUp;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvReliefPos = position;\nvReliefNormal = objectNormal;\nvec3 _ffcAx = length(reliefTan) > 0.5 ? normalize(reliefTan) : cross(reliefDir, abs(reliefDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));\nvFfcAcrossView = normalize((modelViewMatrix * vec4(_ffcAx, 0.0)).xyz);",
      )
      .replace("#include <project_vertex>", `#include <project_vertex>\n${LOOK_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${NOISE}\nvarying vec3 vFfcAcrossView;\nuniform float reliefRough;\n${LOOK_FADE}`)
      .replace("#include <map_fragment>", `#include <map_fragment>\n${tinted ? LOOK_COLOUR[tinted] : ""}\n${extraColour}`)
      // Seen at a pixel finer than its period, the relief is bumps; coarser, it is roughness (the two blend between).
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        float reliefPx = length(fwidth(vReliefPos));
        float reliefSeen = ${relief ? "1.0 - smoothstep(0.25, 1.0, reliefPx / reliefScale)" : "0.0"};
        roughnessFactor = mix(max(roughnessFactor, reliefRough), roughnessFactor, reliefSeen);
        ${tinted ? LOOK_ROUGHNESS[tinted] : ""}
        ${extraRough}`,
      )
      .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>\n${extraMetal}`)
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>\n${extraCoat ? `#ifdef USE_CLEARCOAT\n${extraCoat}\n#endif` : ""}`,
      )
      .replace("#include <opaque_fragment>", `${kind === "glass" ? LOOK_GLASS : ""}\n#include <opaque_fragment>`)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        if (reliefSeen > 0.0) {
          float h = reliefHeight(vReliefPos) * reliefSeen;
          vec3 vSigmaX = dFdx(-vViewPosition), vSigmaY = dFdy(-vViewPosition);
          vec3 R1 = cross(vSigmaY, normal), R2 = cross(normal, vSigmaX);
          float fDet = dot(vSigmaX, R1) * faceDirection;
          if (abs(fDet) > 1e-8) {
            vec3 vGrad = sign(fDet) * (dFdx(h) * R1 + dFdy(h) * R2);
            vec3 perturbed = abs(fDet) * normal - vGrad;
            if (dot(perturbed, perturbed) > 1e-12) normal = normalize(perturbed);
          }
        }
        ${extraNormal}`,
      );
  };
  mat.needsUpdate = true;
  return true;
}

/** Configure a physical material as mathematically aperiodic 3D CNC/brushed metal with micro-scratches and oil smudges. */
export function applyAperiodicMetal(
  mat: THREE.MeshPhysicalMaterial,
  options: {
    roughness?: number;
    scale?: number;
    depth?: number;
    direction?: [number, number, number];
    smudge?: number;
    scratches?: number;
  } = {},
): boolean {
  return applyRelief(mat, options.roughness ?? mat.roughness, {
    kind: "aperiodic-metal",
    scale: options.scale ?? 0.22,
    depth: options.depth ?? 0.012,
    direction: options.direction ?? [1, 0, 0],
    smudge: options.smudge ?? 0.14,
    scratches: options.scratches ?? 0.8,
  });
}

/**
 * Configure a physical material as a real laminated FR4 PCB: woven 7628 fiberglass under translucent glossy soldermask
 * with subtle flux/handling smudges on board faces, and stacked multi-layer prepreg strata + glass-fiber cross-cut
 * grain + embedded inner copper-plane glints on vertical cut edges.
 */
export function applyPcbLaminate(
  mat: THREE.MeshPhysicalMaterial,
  options: {
    roughness?: number;
    weaveScale?: number;
    depth?: number;
    boardNormal?: [number, number, number];
    thickness?: number;
    smudge?: number;
    clearcoat?: number;
    clearcoatRoughness?: number;
  } = {},
): boolean {
  mat.clearcoat = options.clearcoat ?? Math.max(mat.clearcoat, 0.65);
  mat.clearcoatRoughness = options.clearcoatRoughness ?? (mat.clearcoatRoughness > 0 ? mat.clearcoatRoughness : 0.18);
  return applyRelief(mat, options.roughness ?? mat.roughness, {
    kind: "fr4-pcb",
    scale: options.weaveScale ?? 0.28,
    depth: options.depth ?? 0.014,
    direction: options.boardNormal ?? [0, 1, 0],
    thickness: options.thickness ?? 1.6,
    smudge: options.smudge ?? 0.11,
  });
}

/**
 * Configure a physical material as an amber Kapton / polyimide FFC flex cable with analytic raised parallel copper
 * conductor bump ridges, glossy polyimide clearcoat, and subtle bend micro-creases.
 */
export function applyFfcRelief(
  mat: THREE.MeshPhysicalMaterial,
  options: {
    roughness?: number;
    conductorPitch?: number;
    depth?: number;
    travelAxis?: [number, number, number];
    acrossAxis?: [number, number, number];
    smudge?: number;
    clearcoat?: number;
    clearcoatRoughness?: number;
  } = {},
): boolean {
  mat.clearcoat = options.clearcoat ?? Math.max(mat.clearcoat, 0.85);
  mat.clearcoatRoughness = options.clearcoatRoughness ?? (mat.clearcoatRoughness > 0 ? mat.clearcoatRoughness : 0.1);
  return applyRelief(mat, options.roughness ?? mat.roughness, {
    kind: "ffc-kapton",
    scale: options.conductorPitch ?? 0.5,
    depth: options.depth ?? 0.045,
    direction: options.travelAxis ?? [1, 0, 0],
    tangent: options.acrossAxis ?? [0, 0, 1],
    smudge: options.smudge ?? 0.09,
  });
}
