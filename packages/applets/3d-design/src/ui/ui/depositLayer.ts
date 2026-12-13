/**
 * What a printer lays down, drawn (docs/devices.md § what a printer lays down): the beads of one unit's G-code
 * (world/deposition.js: one bead per extruding move, in the order laid) as instances of one bead solid, in the frame of
 * the link the work lies on, so a bed-slinger's part rides its bed. The replay's clock says how many beads are there
 * (`setTime`): a batch draws its first n instances, the bead being laid is drawn as far as it has come, and scrubbing
 * back draws fewer. Nothing is rebuilt as the clock moves.
 *
 * Whole layers are drawn together in batches (one draw each; a print of 350,000 beads is about 45 draws), each with the
 * sphere it is culled by. A batch that is finished and lies more than FAR_MM under the nozzle is drawn with the far
 * solid: the bead's top and upper sides alone (10 triangles for 28), since its ends and underside are buried.
 */
import * as THREE from "three";
import { beadBatches, beadGeometry, beadMatrices, beadMatrix, laidAt, type DepositFrame, type Deposition } from "@commandagi/world/deposition.js";

/** How far under the nozzle a finished batch's top is before it is drawn with the far solid (mm). */
const FAR_MM = 3;

function geometryOf(lod: "full" | "far"): THREE.BufferGeometry {
  const g = beadGeometry(lod), out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(g.positions, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(g.normals, 3));
  out.setIndex(new THREE.BufferAttribute(g.indices, 1));
  return out;
}

export interface DepositUniforms {
  uBedZ: { value: number };
  uPartCenter: { value: THREE.Vector2 };
  uPartHalf: { value: THREE.Vector2 };
  uTopZ: { value: number };
  uNozzlePos: { value: THREE.Vector3 };
  uHasNozzle: { value: number };
  uWarpAmp: { value: number };
  uWarpH: { value: number };
  uWarpR: { value: number };
  uWarpHero: { value: THREE.Vector2 };
  uWarpSecond: { value: THREE.Vector2 };
  uSeamXY: { value: THREE.Vector2 };
}

function makeDepositUniforms(): DepositUniforms {
  return {
    uBedZ: { value: 0 },
    uPartCenter: { value: new THREE.Vector2(0, 0) },
    uPartHalf: { value: new THREE.Vector2(30, 30) },
    uTopZ: { value: 0 },
    uNozzlePos: { value: new THREE.Vector3(0, 0, -1000) },
    uHasNozzle: { value: 0 },
    uWarpAmp: { value: 0.85 },
    uWarpH: { value: 3.2 },
    uWarpR: { value: 16.0 },
    uWarpHero: { value: new THREE.Vector2(-1, -1) },
    uWarpSecond: { value: new THREE.Vector2(1, -1) },
    uSeamXY: { value: new THREE.Vector2(30, -20) },
  };
}

const DEPOSIT_NOISE_GLSL = /* glsl */ `
float depHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float depHash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
float depVNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(depHash12(i), depHash12(i + vec2(1.0, 0.0)), u.x),
    mix(depHash12(i + vec2(0.0, 1.0)), depHash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float depFbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) {
    s += a * depVNoise(p);
    p = p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return s;
}
`;

const DEPOSIT_VERT_UNIFORMS = /* glsl */ `
uniform float uBedZ;
uniform vec2 uPartCenter;
uniform vec2 uPartHalf;
uniform float uTopZ;
uniform vec3 uNozzlePos;
uniform float uHasNozzle;
uniform float uWarpAmp;
uniform float uWarpH;
uniform float uWarpR;
uniform vec2 uWarpHero;
uniform vec2 uWarpSecond;
${DEPOSIT_NOISE_GLSL}
`;

const DEPOSIT_VERT_PARS = /* glsl */ `
${DEPOSIT_VERT_UNIFORMS}
varying vec3 vDepBedPos;
varying vec3 vDepLocal;
varying vec3 vDepDir;
varying float vDepRoadS;
varying float vDepLayer;
varying float vDepFresh;
varying float vDepWarp;
varying float vDepNormZ;
varying vec3 vDepBasisX;
varying vec3 vDepBasisY;
varying vec3 vDepBasisZ;
`;

const DEPOSIT_VERT_DISPLACE = /* glsl */ `
vec4 depP0 = vec4(transformed, 1.0);
vec3 depDir = vec3(1.0, 0.0, 0.0);
float depSegLen = 1.0;
#ifdef USE_INSTANCING
  depP0 = instanceMatrix * depP0;
  depSegLen = length(instanceMatrix[0].xyz);
  if (depSegLen > 1e-5) depDir = instanceMatrix[0].xyz / depSegLen;
#endif
float depRoadS = dot(depP0.xy, depDir.xy);
float depZb = max(0.0, depP0.z - uBedZ);
float depLayer = floor(depZb / 0.24 + 0.08);
// Extruder-gear micro-pulsation (±3.8% fast + ±1.6% slow) + first-layer squish (+7% elephant foot)
float depWidthMod = 1.0
  + 0.038 * sin(6.283185 * depRoadS / 0.85 + 6.283185 * depHash11(depLayer * 1.37))
  + 0.016 * sin(6.283185 * depRoadS / 3.1 + depLayer * 0.73);
if (depLayer < 0.5) depWidthMod *= 1.07;
// Pressure-advance corner over-extrusion bulge at ends of long straight roads (>= 2 mm)
float depEndMm = min(position.x, 1.0 - position.x) * depSegLen;
float depBulge = (1.0 - smoothstep(0.0, 0.95, depEndMm)) * step(2.0, depSegLen);
depWidthMod *= 1.0 + 0.11 * depBulge;
vec3 depTransformed = transformed;
depTransformed.y *= depWidthMod;
depTransformed.z += 0.014 * depBulge;
vec4 depPI = vec4(depTransformed, 1.0);
#ifdef USE_INSTANCING
  depPI = instanceMatrix * depPI;
#endif
// Organic per-layer XY wander (±0.025 mm) + 8 mm Tr8x2 leadscrew Z-wobble + subtle belt ringing
vec2 depJitter = (vec2(depHash11(depLayer * 7.13 + 0.5), depHash11(depLayer * 13.71 + 19.3)) - 0.5) * 0.05;
vec2 depWobble = vec2(0.065 * sin(6.283185 * depZb / 8.0 + 0.7), 0.045 * cos(6.283185 * depZb / 8.0 + 2.1));
vec2 depRing = 0.022 * vec2(sin(depPI.y * 3.3 + depLayer * 1.1), sin(depPI.x * 3.3 + depLayer * 2.3));
depPI.xy += depJitter + depWobble + depRing;
// Concentrated realistic thermal corner curl (~0.50 mm hero front-left corner, ~0.24 mm secondary front-right corner)
vec2 depRel = depPI.xy - uPartCenter;
vec2 depCornerQ = abs(depRel) - max(uPartHalf - vec2(uWarpR), vec2(2.0));
float depCornerD = clamp(length(max(depCornerQ, vec2(0.0))) / (uWarpR * 1.15), 0.0, 1.0);
float depCurl = pow(depCornerD, 2.0);
vec2 depSgn = sign(depRel);
float depCornerSel = 1.0 * step(1.5, dot(depSgn, uWarpHero)) + 0.45 * step(1.5, dot(depSgn, uWarpSecond));
float depSettled = smoothstep(0.45, 1.8, uTopZ - depPI.z);
float depLower = pow(1.0 - smoothstep(0.0, uWarpH, depZb), 1.5);
float depWarp = uWarpAmp * depCurl * depCornerSel * depLower * depSettled;
depPI.z += depWarp;
// Freshly-laid molten plastic trail behind the active 0.4 mm nozzle on the active top layer
float depNozDistXY = length(depPI.xy - uNozzlePos.xy);
float depNozLayer = 1.0 - smoothstep(0.18, 0.50, abs(depPI.z - uNozzlePos.z));
float depFresh = uHasNozzle * depNozLayer * exp(-depNozDistXY / 9.0);
depPI.z += 0.035 * depFresh;
`;

function patchDepositDepthMaterial(uniforms: DepositUniforms): THREE.MeshDepthMaterial {
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.customProgramCacheKey = () => "fdm-deposit-depth-v2";
  depthMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${DEPOSIT_VERT_UNIFORMS}`)
      .replace(
        "#include <project_vertex>",
        `${DEPOSIT_VERT_DISPLACE}
        vec4 mvPosition = modelViewMatrix * depPI;
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  return depthMat;
}

/**
 * A filament as plastic laid down: its colour (a definition's `process.print.filament_colour`; natural, unpigmented
 * plastic when it says none) on a printed thermoplastic's finish: dielectric extruded PLA with procedural flow-rib
 * micro-relief, sharp inter-layer crevice occlusion, realistic thermal corner curl & pressure-advance corner bulges,
 * 8 mm leadscrew Z-wobble, Z-seam roughness scar, luminous translucent edge wrap, and glossy freshly-laid molten sheen.
 */
export function filamentMaterial(colour: string | null): THREE.MeshPhysicalMaterial {
  const baseColor = new THREE.Color(colour ?? "#e8e4d8");
  const sheenColor = baseColor.clone().lerp(new THREE.Color("#ffa45c"), 0.5);
  const uniforms = makeDepositUniforms();
  const mat = new THREE.MeshPhysicalMaterial({
    color: baseColor,
    metalness: 0,
    roughness: 0.30,
    ior: 1.46,
    clearcoat: 0.34,
    clearcoatRoughness: 0.16,
    sheen: 0.18,
    sheenColor,
    sheenRoughness: 0.55,
  });
  mat.userData.depositUniforms = uniforms;
  mat.customProgramCacheKey = () => "fdm-deposit-v2";
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${DEPOSIT_VERT_PARS}`)
      .replace(
        "#include <project_vertex>",
        `${DEPOSIT_VERT_DISPLACE}
        vDepBedPos = depPI.xyz;
        vDepLocal = position;
        vDepDir = depDir;
        vDepRoadS = depRoadS;
        vDepLayer = depLayer;
        vDepFresh = depFresh;
        vDepWarp = depWarp;
        vec3 depLocalN = objectNormal;
        #ifdef USE_INSTANCING
          depLocalN = normalize(mat3(instanceMatrix) * objectNormal);
        #endif
        vDepNormZ = depLocalN.z;
        mat3 depMv3 = mat3(modelViewMatrix);
        vDepBasisX = normalize(depMv3[0]);
        vDepBasisY = normalize(depMv3[1]);
        vDepBasisZ = normalize(depMv3[2]);
        vec4 mvPosition = modelViewMatrix * depPI;
        gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uBedZ;
        uniform vec2 uSeamXY;
        varying vec3 vDepBedPos;
        varying vec3 vDepLocal;
        varying vec3 vDepDir;
        varying float vDepRoadS;
        varying float vDepLayer;
        varying float vDepFresh;
        varying float vDepWarp;
        varying float vDepNormZ;
        varying vec3 vDepBasisX;
        varying vec3 vDepBasisY;
        varying vec3 vDepBasisZ;
        ${DEPOSIT_NOISE_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float depT = clamp(vDepLocal.z + 1.0, 0.0, 1.0);
        float depNormZ = vDepNormZ;
        float depSide = 1.0 - smoothstep(0.45, 0.85, abs(depNormZ));
        // Sharp inter-layer crevice AO strictly inside the pinch groove so bead crests stay vivid orange!
        float depCrevice = smoothstep(0.0, 0.11, depT) * smoothstep(1.0, 0.89, depT);
        float depAO = mix(1.0, mix(0.72, 1.0, depCrevice), depSide);
        // Subtle per-layer pigment/cooling warmth variation (±4%)
        float depLayerRnd = depHash11(vDepLayer * 3.71 + 1.9);
        float depTone = 0.96 + 0.08 * depLayerRnd + 0.03 * (depFbm(vDepBedPos.xy * 0.28 + vec2(vDepLayer * 0.7)) - 0.5);
        // Subtle Z-seam scar along one corner of the perimeter
        float depSeam = (1.0 - smoothstep(0.25, 0.85, length(vDepBedPos.xy - uSeamXY))) * depSide;
        // Dark undercut contact shadow directly under thermally warped lifted corner gap
        float depUnder = smoothstep(0.06, 0.45, vDepWarp) * max(step(depNormZ, -0.35), depSide * (1.0 - smoothstep(0.0, 0.70, vDepBedPos.z - uBedZ)));
        // Freshly-laid molten plastic is slightly brighter/clearer while hot (zero fake emission!)
        diffuseColor.rgb *= depAO * depTone * (1.0 - 0.07 * depSeam) * (1.0 + 0.08 * vDepFresh) * mix(1.0, 0.40, depUnder);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        float depLayerBand = 0.10 * (depHash11(vDepLayer * 5.17 + 0.3) - 0.5)
                           + 0.04 * sin(6.283185 * max(0.0, vDepBedPos.z - uBedZ) / 1.4);
        float depMicroR = 0.05 * (depFbm(vDepBedPos.xy * 1.4 + vec2(vDepLayer * 2.1)) - 0.5);
        float depTopRough = mix(0.30, 0.24, smoothstep(0.55, 0.88, abs(depNormZ)));
        float depR = clamp(depTopRough + depLayerBand + depMicroR + 0.22 * (1.0 - depAO) + 0.24 * depSeam, 0.14, 0.72);
        // Wet molten specular sheen right behind the active 0.4 mm nozzle
        roughnessFactor = mix(depR, 0.04, vDepFresh);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        // Procedural extrusion flow-ribs along road + fine nozzle chatter + top-face drag streaks
        float depPhase = 6.283185 * vDepRoadS / 0.36 + 2.4 * depFbm(vDepBedPos.xy * 1.9 + vec2(vDepLayer * 1.3));
        float depFinePhase = 6.283185 * vDepRoadS / 0.14 + 3.1 * depVNoise(vDepBedPos.xy * 4.5);
        float depRibAmp = mix(0.045, 0.11, depSide) * (1.0 - 0.80 * vDepFresh);
        float depRib = depRibAmp * (0.7 * cos(depPhase) + 0.3 * cos(depFinePhase));
        // Subtle Z-seam ridge bulge
        float depSeamRidge = depSeam * (0.16 + 0.18 * depHash11(vDepLayer * 9.3));
        // Fine nozzle drag striations across top surface
        vec3 depAcross = vec3(-vDepDir.y, vDepDir.x, 0.0);
        float depDrag = (1.0 - depSide) * 0.055 * (depVNoise(vec2(dot(vDepBedPos.xy, depAcross.xy) * 14.0, vDepRoadS * 0.8)) - 0.5);
        // Anti-alias micro-normal perturbation at distance so macro glints never shimmer
        float depPx = length(fwidth(vDepBedPos));
        float depAa = 1.0 - smoothstep(0.18, 0.85, depPx);
        vec3 depDNLocal = (vDepDir * depRib + depAcross * (depDrag + depSeamRidge)) * depAa;
        vec3 depDNView = depDNLocal.x * vDepBasisX + depDNLocal.y * vDepBasisY + depDNLocal.z * vDepBasisZ;
        normal = normalize(normal + depDNView);`,
      )
      .replace(
        "#include <clearcoat_normal_fragment_maps>",
        `#include <clearcoat_normal_fragment_maps>
        #ifdef USE_CLEARCOAT
          clearcoatNormal = normalize(clearcoatNormal + depDNView * 0.65);
        #endif`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = mix(mix(0.30, 0.42, 1.0 - depSide), 0.98, vDepFresh);
          material.clearcoatRoughness = mix(0.16, 0.02, vDepFresh);
        #endif`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        // Crevice specular occlusion in grooves + lifted-corner undercut shadow + translucent orange PLA internal scatter
        reflectedLight.indirectSpecular *= mix(0.70, 1.0, depAO) * mix(1.0, 0.38, depUnder);
        float depGrazing = pow(1.0 - clamp(abs(dot(geometryNormal, geometryViewDir)), 0.0, 1.0), 2.2);
        vec3 depSssTint = diffuseColor.rgb * vec3(1.15, 0.48, 0.14);
        reflectedLight.directDiffuse += depSssTint * (0.26 * depGrazing + 0.12 * vDepFresh) * (0.55 + 0.45 * depAO);
        reflectedLight.indirectDiffuse += depSssTint * 0.22 * (1.0 - 0.55 * depUnder);`,
      );
  };
  return mat;
}

interface Batch {
  first: number;
  count: number;
  top: number;
  mesh: THREE.InstancedMesh;
  far: boolean;
}

export class Deposit {
  /** The beads, in the work link's frame: the unit layer gives it that link's matrix. */
  readonly group = new THREE.Group();
  private readonly full = geometryOf("full");
  private readonly farGeometry = geometryOf("far");
  private readonly batches: Batch[];
  private readonly uniforms: DepositUniforms | null;
  private readonly depthMaterial: THREE.MeshDepthMaterial | null;
  /** The bead drawn part of its length now, or −1. */
  private partial = -1;
  private shown = -1;
  private fraction = -1;

  constructor(
    readonly dep: Deposition,
    private readonly frame: DepositFrame,
    private readonly material: THREE.Material,
  ) {
    this.group.name = "deposit";
    this.group.matrixAutoUpdate = false;
    this.uniforms = (material.userData?.depositUniforms as DepositUniforms | undefined) ?? null;
    this.depthMaterial = this.uniforms ? patchDepositDepthMaterial(this.uniforms) : null;
    const matrices = beadMatrices(dep, frame), sphere = new THREE.Sphere(), box = new THREE.Box3(), p = new THREE.Vector3();
    if (this.uniforms && dep.count > 0) {
      this.uniforms.uBedZ.value = frame.origin[2]!;
      // Compute part XY footprint in bed-local coords from upper layers (ignoring distant front-left prime line on layer 0)
      const firstZ = dep.layers[0]?.z ?? 0;
      const partBox = new THREE.Box2();
      const allBox = new THREE.Box2();
      for (let i = 0; i < dep.count; i++) {
        const m = i * 16;
        const x0 = matrices[m + 12]!, y0 = matrices[m + 13]!;
        const x1 = x0 + matrices[m]!, y1 = y0 + matrices[m + 1]!;
        allBox.expandByPoint(new THREE.Vector2(x0, y0));
        allBox.expandByPoint(new THREE.Vector2(x1, y1));
        const gz = dep.segments[i * 8 + 2]!;
        if (dep.layers.length > 1 && gz > firstZ + 0.05) {
          partBox.expandByPoint(new THREE.Vector2(x0, y0));
          partBox.expandByPoint(new THREE.Vector2(x1, y1));
        }
      }
      const useBox = partBox.isEmpty() ? allBox : partBox;
      const c = new THREE.Vector2(), sz = new THREE.Vector2();
      useBox.getCenter(c);
      useBox.getSize(sz);
      this.uniforms.uPartCenter.value.copy(c);
      this.uniforms.uPartHalf.value.set(Math.max(4, sz.x * 0.5), Math.max(4, sz.y * 0.5));
      // Place subtle Z-seam near rear-right corner of the printed part
      this.uniforms.uSeamXY.value.set(c.x + sz.x * 0.48, c.y + sz.y * 0.42);
    }
    this.batches = beadBatches(dep).map((b) => {
      const mesh = new THREE.InstancedMesh(this.full, material, b.count);
      // The batch's own slice of the matrices: an instance is rewritten in place while it is being laid.
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(matrices.subarray(b.first * 16, (b.first + b.count) * 16), 16);
      if (this.depthMaterial) mesh.customDepthMaterial = this.depthMaterial;
      box.makeEmpty();
      for (let i = 0; i < b.count; i++) {
        const m = (b.first + i) * 16, w = Math.hypot(matrices[m + 4]!, matrices[m + 5]!, matrices[m + 6]!), h = Math.hypot(matrices[m + 8]!, matrices[m + 9]!, matrices[m + 10]!);
        box.expandByPoint(p.set(matrices[m + 12]!, matrices[m + 13]!, matrices[m + 14]!));
        box.expandByPoint(p.set(matrices[m + 12]! + matrices[m]!, matrices[m + 13]! + matrices[m + 1]!, matrices[m + 14]! + matrices[m + 2]!));
        sphere.radius = Math.max(sphere.radius, w + h);
      }
      const reach = sphere.radius;
      box.getBoundingSphere(sphere);
      mesh.boundingSphere = new THREE.Sphere(sphere.center.clone(), sphere.radius + reach);
      sphere.radius = 0;
      mesh.count = 0;
      mesh.visible = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      // Not picked: a ray against every bead of a print is a pointer move that takes seconds, and a bead is no body.
      mesh.raycast = () => {};
      mesh.name = `beads ${b.first}`;
      this.group.add(mesh);
      return { ...b, mesh, far: false };
    });
  }

  /** One instance's matrix written again, `fraction` of its length, and that part of its batch's buffer sent again. */
  private write(i: number, fraction: number): void {
    const b = this.batches.find((b) => i >= b.first && i < b.first + b.count);
    if (!b) return;
    const attr = b.mesh.instanceMatrix, at = (i - b.first) * 16;
    beadMatrix(this.dep, this.frame, i, fraction, attr.array as Float32Array, at);
    attr.addUpdateRange(at, 16);
    attr.needsUpdate = true;
  }

  /** The beads laid at `t` (ms, the clock of the deposition's times). → whether what is drawn changed. */
  setTime(t: number): boolean {
    const { whole, partial } = laidAt(this.dep, t), shown = whole + (partial > 0 ? 1 : 0);
    if (shown === this.shown && partial === this.fraction) return false;
    if (this.partial >= 0 && (this.partial !== whole || partial === 0)) this.write(this.partial, 1);
    this.partial = partial > 0 ? whole : -1;
    if (partial > 0) this.write(whole, partial);
    this.shown = shown;
    this.fraction = partial;
    const s = this.dep.segments, nozzle = shown ? Math.max(s[(shown - 1) * 8 + 2]!, s[(shown - 1) * 8 + 5]!) : 0;
    if (this.uniforms) {
      if (shown > 0) {
        const idx = shown - 1, k = idx * 8, frac = partial > 0 ? partial : 1;
        const gx = s[k]! + (s[k + 3]! - s[k]!) * frac;
        const gy = s[k + 1]! + (s[k + 4]! - s[k + 1]!) * frac;
        const gz = s[k + 2]! + (s[k + 5]! - s[k + 2]!) * frac;
        const { origin: o, x: X, y: Y, z: Z } = this.frame;
        this.uniforms.uNozzlePos.value.set(
          o[0]! + X[0]! * gx + Y[0]! * gy + Z[0]! * gz,
          o[1]! + X[1]! * gx + Y[1]! * gy + Z[1]! * gz,
          o[2]! + X[2]! * gx + Y[2]! * gy + Z[2]! * gz,
        );
        this.uniforms.uTopZ.value = o[2]! + Z[2]! * nozzle;
        this.uniforms.uHasNozzle.value = partial > 0 || shown < this.dep.count ? 1 : 0.25;
      } else {
        this.uniforms.uHasNozzle.value = 0;
        this.uniforms.uTopZ.value = this.frame.origin[2]!;
      }
    }
    for (const b of this.batches) {
      const n = Math.max(0, Math.min(b.count, shown - b.first));
      b.mesh.count = n;
      b.mesh.visible = n > 0;
      b.far = n === b.count && b.top < nozzle - FAR_MM;
      b.mesh.geometry = b.far ? this.farGeometry : this.full;
    }
    return true;
  }

  /** Total filament extruded (mm of raw filament) up to the current time `setTime` set. */
  fedMm(): number {
    if (this.shown <= 0 || this.dep.count <= 0) return 0;
    const frac = Math.min(1, Math.max(0, (this.shown - (this.fraction > 0 ? 1 - this.fraction : 0)) / this.dep.count));
    return this.dep.fed_mm * frac;
  }

  /** What is drawn now: the beads there are, those laid, the draws, how many of them far, and the triangles. */
  stats(): { beads: number; laid: number; batches: number; far: number; triangles: number } {
    let far = 0, triangles = 0, batches = 0;
    for (const b of this.batches) {
      if (!b.mesh.visible) continue;
      batches++;
      if (b.far) far++;
      triangles += b.mesh.count * (b.far ? this.farGeometry : this.full).index!.count / 3;
    }
    return { beads: this.dep.count, laid: Math.max(0, this.shown), batches, far, triangles };
  }

  dispose(): void {
    for (const b of this.batches) b.mesh.dispose();
    this.full.dispose();
    this.farGeometry.dispose();
    this.depthMaterial?.dispose();
    this.material.dispose();
    this.group.clear();
  }
}
