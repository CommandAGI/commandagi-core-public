/**
 * THE LIT INTERIOR: how the 3D view draws a building lit by its own luminaires and the daylight through its openings
 * (docs/formats.md § a lit interior; docs/factories.md § building). The view's studio (a key light over a design)
 * stands down, and the room is lit as a photographer's camera would see it:
 *
 * 1. **The light, baked on the GPU.** Each luminaire's distance map (a 150° perspective from its luminous centre) is
 *    drawn once; its candela distribution (an IES file's shape, `@commandagi/3d-core/interior-lighting`) lights the
 *    floor's map (a few centimetres a texel) and a volume of the room (a 6-axis irradiance cube per voxel), each lookup
 *    filtered by the luminaire's size (soft shadows, PCSS). The sun's beam through clear openings is one orthographic
 *    map over the room; the sky comes in through each opening as a Lambertian emitter. Baked again only when the
 *    bodies or the light change, a group of lights per frame, so the view stays live while it bakes.
 * 2. **The room's reflections and its bounce.** Probes along the room are captured once the light is baked (a cube of
 *    the room as drawn): prefiltered (PMREM) for reflections, projected on the room's box (parallax-corrected), and,
 *    captured with the lenses dark, read back as the irradiance the surfaces send back (one bounce).
 * 3. **The floor's mirror.** A polished slab reflects what stands on it: the view drawn again mirrored in the floor's
 *    plane at half size each frame, blurred by the slab's roughness and streaked along the line of sight.
 * 4. **The camera.** Exposure from the camera's EV100 or an incident meter on the floor's mean illuminance (ISO 2720),
 *    white balance to the luminaires' colour temperature, ambient occlusion (GTAO) from the depth, the air's haze,
 *    bloom of the lenses and the sky, AgX tone map, and the lens: depth of field, vignette and grain for a cinematic view.
 *
 * Every body keeps its own material: the interior patches its shader (`onBeforeCompile`) with the baked light and
 * restores it when the interior stands down.
 */
import * as THREE from "three";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import {
  cctToLinearRgb,
  DISTRIBUTION_SAMPLES,
  interiorExposure,
  lensLuminance,
  openingLight,
  sampleDistribution,
  sunDirection,
  type InteriorLighting,
  type ResolvedLuminaire,
  type ResolvedOpening,
  type SampledDistribution,
} from "@commandagi/3d-core/interior-lighting";
import { mapTexture, type ReadRef } from "../surfaceMaps";
import {
  BAKE_FLOOR_FRAGMENT,
  BAKE_GROUP,
  BAKE_SUN_FLOOR_FRAGMENT,
  BAKE_SUN_VOLUME_FRAGMENT,
  BAKE_UNIT,
  BAKE_VOLUME_FRAGMENT,
  COMPOSITE_FRAGMENT,
  DISTANCE_FRAGMENT,
  DISTANCE_VERTEX,
  DOF_FRAGMENT,
  EXTERIOR_FRAGMENT,
  EXTERIOR_VERTEX,
  FULLSCREEN_VERTEX,
  GRADE_FRAGMENT,
  PATCH_LIGHT,
  PATCH_PARS,
  PATCH_RADIANCE,
  PATCH_WEAR,
} from "./interiorShaders";

export interface InteriorInputs {
  luminaires: ResolvedLuminaire[];
  openings: ResolvedOpening[];
  lighting: InteriorLighting;
}

/** What the device can afford (../gpuBudget): the floor map's long side, the volume's voxel, the probes' cube. */
export interface InteriorBudget {
  floorTexels: number;
  voxelMm: number;
  shadowSize: number;
  probeSize: number;
  samples: number;
  mirrorScale: number;
}

/** How long the light and the bodies stay unchanged before the bake starts (ms): a factory's units arrive in bursts. */
const BAKE_QUIET_MS = 1000;

export const INTERIOR_BUDGET_HIGH: InteriorBudget = { floorTexels: 4096, voxelMm: 500, shadowSize: 512, probeSize: 256, samples: 4, mirrorScale: 0.5 };
export const INTERIOR_BUDGET_LOW: InteriorBudget = { floorTexels: 2048, voxelMm: 1000, shadowSize: 256, probeSize: 128, samples: 0, mirrorScale: 0.35 };

/** A light of the bake: a luminaire, or a piece of an opening shining in. */
interface BakeLight {
  id: string;
  at: THREE.Vector3;
  aim: THREE.Vector3;
  /** lumens × its colour at luminance 1: what it sends down. */
  color: THREE.Vector3;
  /** The same for what it sends up (a window's: the ground's light outside). */
  colorUp: THREE.Vector3;
  /** Half its luminous size, m. */
  half: number;
  row: number;
  /** Beyond this (m) it adds less than 0.5 lx at its peak: no lookup. */
  range: number;
  shadows: boolean;
}

/** The look a camera mode gives the frame. */
export interface InteriorLook {
  /** Depth of field: the focus distance (m) and the circle of confusion's scale (px); 0: none. */
  focusM: number;
  aperture: number;
  vignette: number;
  grain: number;
  bloom: number;
  /** Stops added to the metered exposure. */
  ev: number;
}

export const LOOK_PLAIN: InteriorLook = { focusM: 10, aperture: 0, vignette: 0.25, grain: 0.012, bloom: 0.08, ev: 0 };
export const LOOK_CINEMATIC: InteriorLook = { focusM: 14, aperture: 2.2, vignette: 0.5, grain: 0.02, bloom: 0.12, ev: -0.15 };

type Patched = { onBeforeCompile: THREE.Material["onBeforeCompile"]; key: THREE.Material["customProgramCacheKey"] };

export class InteriorStudio {
  /** The uniforms every patched material shares. */
  readonly uniforms = {
    intFloorMap: { value: null as THREE.Texture | null },
    intFloorRect: { value: new THREE.Vector4(0, 0, 0, 0) },
    intFloorZ: { value: 0 },
    intCeilMap: { value: null as THREE.Texture | null },
    intCeilZ: { value: 0 },
    intCeilOn: { value: 0 },
    intVolume: { value: null as THREE.Texture | null },
    intVolMin: { value: new THREE.Vector3() },
    intVolSize: { value: new THREE.Vector3() },
    intVolStep: { value: new THREE.Vector3(1, 1, 1) },
    intProbe: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0)) },
    intProbeCube: { value: Array.from({ length: 24 }, () => new THREE.Vector3()) },
    intProbeMap1: { value: null as THREE.Texture | null },
    intProbeMap2: { value: null as THREE.Texture | null },
    intProbeMap3: { value: null as THREE.Texture | null },
    intBoxMin: { value: new THREE.Vector3() },
    intBoxMax: { value: new THREE.Vector3() },
    intMirror: { value: null as THREE.Texture | null },
    intMirrorMatrix: { value: new THREE.Matrix4() },
    intMirrorOn: { value: 0 },
    intMirrorTexel: { value: new THREE.Vector2() },
    intEmissive: { value: 100 },
    intWear: { value: new THREE.Vector3() },
    intLanes: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    intLaneWidth: { value: new Array(8).fill(1) },
    intLaneCount: { value: 0 },
  };
  private readonly patched = new Map<THREE.Material, Patched>();
  private inputs: InteriorInputs | null = null;
  private bounds = new THREE.Box3();
  private floorZ = 0;
  private exposure = 1;
  private meanLux = 0;
  private white = new THREE.Vector3(1, 1, 1);
  private hazeColor = new THREE.Vector3();
  private look: InteriorLook = LOOK_PLAIN;
  private lights: BakeLight[] = [];
  private profiles: THREE.DataTexture | null = null;
  private dists: SampledDistribution[] = [];
  // The bake's targets.
  private floorRT: THREE.WebGLRenderTarget | null = null;
  /** The ceiling's underside (the room's top), at half the floor's resolution: no sun reaches it. */
  private ceilRT: THREE.WebGLRenderTarget | null = null;
  /** What the openings look out on (the daylight's `view`): a panorama on a sphere round the camera, and its ref. */
  private exterior: { ref: string; mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> | null } | null = null;
  private volumeRT: THREE.WebGL3DRenderTarget | null = null;
  private shadowRT: THREE.WebGLArrayRenderTarget | null = null;
  private sunRT: THREE.WebGLRenderTarget | null = null;
  private readonly distanceMat: THREE.ShaderMaterial;
  private readonly lightCam = new THREE.PerspectiveCamera(150, 1, 60, 60000);
  private readonly sunCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2);
  private readonly bakeQuad = new FullScreenQuad();
  private readonly floorMats: THREE.ShaderMaterial[];
  private readonly volumeMats: THREE.ShaderMaterial[];
  /** The bake in progress: the next group of lights, or null when done. */
  private bakeStep: Generator<void, void, void> | null = null;
  private bakedSig = "";
  /**
   * When the light or the bodies last changed, while the bake waits for them to stop (BAKE_QUIET_MS): a factory's units
   * arrive one by one for a minute, and each arrival restarted the whole bake (Factory C baked eleven times, 2026-11-21).
   * A change stops the bake in progress; the bake starts once nothing has changed for BAKE_QUIET_MS.
   */
  private changedAt: number | null = null;
  /** Whether the floor's map and the volume hold a whole bake: while one waits to start, the last one lights the view. */
  private lit = false;
  private probes: { at: THREE.Vector3; pmrem: THREE.WebGLRenderTarget | null }[] = [];
  /** The frame's targets. */
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private mixRT: THREE.WebGLRenderTarget | null = null;
  private hdrRT: THREE.WebGLRenderTarget | null = null;
  private dofRT: THREE.WebGLRenderTarget | null = null;
  private ldrRT: THREE.WebGLRenderTarget | null = null;
  private mirrorRT: THREE.WebGLRenderTarget | null = null;
  private readonly mirrorCam = new THREE.PerspectiveCamera();
  private gtao: GTAOPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private readonly output = new OutputPass();
  private readonly composite: FullScreenQuad;
  private readonly dof: FullScreenQuad;
  private readonly grade: FullScreenQuad;
  private readonly size = new THREE.Vector2();
  /** The bodies' lens and panel materials set to their luminance, by the body's own mesh. */
  private glowing = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private stats = { bakeMs: 0, groups: 0, probesMs: 0, frames: 0 };
  private bakeStarted = 0;
  private readonly clock = new THREE.Clock();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: InteriorBudget,
    /** The groups whose meshes cast shadows and are drawn into the probes: the bodies, not the editor's overlays. */
    private readonly casters: () => THREE.Object3D[],
    /** A body's own mesh by its id in the open document, for the lenses and the openings' panels. */
    private readonly bodyMeshes: (id: string) => THREE.Mesh[],
    /** How a ref of the document is read (the daylight's view, a panorama), or null where nothing is read. */
    private readonly readRef: () => ReadRef | null = () => null,
  ) {
    this.distanceMat = new THREE.ShaderMaterial({
      vertexShader: DISTANCE_VERTEX,
      fragmentShader: DISTANCE_FRAGMENT,
      uniforms: { uFrom: { value: new THREE.Vector3() }, uOrtho: { value: 0 }, uDir: { value: new THREE.Vector3(0, 0, -1) } },
      side: THREE.DoubleSide,
    });
    const bake = (frag: string) =>
      new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERTEX,
        fragmentShader: frag,
        uniforms: this.bakeUniforms(),
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        depthTest: false,
        depthWrite: false,
      });
    this.floorMats = [bake(BAKE_FLOOR_FRAGMENT), bake(BAKE_SUN_FLOOR_FRAGMENT)];
    this.volumeMats = [bake(BAKE_VOLUME_FRAGMENT), bake(BAKE_SUN_VOLUME_FRAGMENT)];
    this.lightCam.up.set(0, 1, 0);
    const screen = (frag: string, uniforms: Record<string, THREE.IUniform>) =>
      new FullScreenQuad(new THREE.ShaderMaterial({ vertexShader: FULLSCREEN_VERTEX, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false }));
    this.composite = screen(COMPOSITE_FRAGMENT, {
      tColor: { value: null }, tDepth: { value: null }, uExposure: { value: 1 }, uWhite: { value: new THREE.Vector3(1, 1, 1) },
      uHaze: { value: 0 }, uHazeColor: { value: new THREE.Vector3() }, uNear: { value: 1 }, uFar: { value: 1 }, uInvProj: { value: new THREE.Matrix4() },
    });
    this.dof = screen(DOF_FRAGMENT, {
      tColor: { value: null }, tDepth: { value: null }, uInvProj: { value: new THREE.Matrix4() }, uFocus: { value: 10 }, uAperture: { value: 0 }, uTexel: { value: new THREE.Vector2() },
    });
    this.grade = screen(GRADE_FRAGMENT, { tColor: { value: null }, uVignette: { value: 0.3 }, uGrain: { value: 0.01 }, uTime: { value: 0 }, uAspect: { value: new THREE.Vector2(1, 1) } });
  }

  private bakeUniforms(): Record<string, THREE.IUniform> {
    const n = BAKE_GROUP;
    return {
      uCount: { value: 0 },
      uPos: { value: Array.from({ length: n }, () => new THREE.Vector3()) },
      uAim: { value: Array.from({ length: n }, () => new THREE.Vector3()) },
      uColor: { value: Array.from({ length: n }, () => new THREE.Vector3()) },
      uColorUp: { value: Array.from({ length: n }, () => new THREE.Vector3()) },
      uFace: { value: 1 },
      uSize: { value: new Array(n).fill(0.1) },
      uRow: { value: new Array(n).fill(0) },
      uRange: { value: new Array(n).fill(0) },
      uMat: { value: Array.from({ length: n }, () => new THREE.Matrix4()) },
      uTanHalf: { value: Math.tan((75 * Math.PI) / 180) },
      uShadow: { value: null },
      uProfiles: { value: null },
      uProfileRows: { value: 1 },
      uRect: { value: new THREE.Vector4() },
      uZ: { value: 0 },
      uMin: { value: new THREE.Vector3() },
      uStep: { value: new THREE.Vector3() },
      uCells: { value: new THREE.Vector2() },
      uLayer: { value: 0 },
      uAxis: { value: new THREE.Vector3() },
      uSunDir: { value: new THREE.Vector3(0, 0, 1) },
      uSunColor: { value: new THREE.Vector3() },
      uSunMat: { value: new THREE.Matrix4() },
      uSunMap: { value: null },
      uSunFrom: { value: new THREE.Vector3() },
      uSunTexel: { value: 0.001 },
    };
  }

  // ── what is lit ────────────────────────────────────────────────────────────────────────────────

  /**
   * The light to draw, and the box of the bodies (mm). The bake starts again when the light or the bodies changed
   * (`signature`: the light's and the bodies' own).
   */
  set(inputs: InteriorInputs, bodies: THREE.Box3, signature: string): void {
    this.inputs = inputs;
    const l = inputs.lighting;
    const b = l.bounds ? new THREE.Box3(new THREE.Vector3(...(l.bounds.min as [number, number, number])), new THREE.Vector3(...(l.bounds.max as [number, number, number]))) : bodies.clone();
    if (b.isEmpty()) return;
    this.bounds = b;
    this.floorZ = l.floor?.z ?? b.min.z;
    this.uniforms.intBoxMin.value.copy(b.min);
    this.uniforms.intBoxMax.value.copy(b.max);
    this.uniforms.intFloorZ.value = this.floorZ;
    const wear = l.wear ?? {}, lanes = (wear.traffic ?? []).slice(0, 8);
    this.uniforms.intWear.value.set(wear.dust ?? 0, wear.grime ?? 0, wear.stains ?? 0);
    lanes.forEach((t, k) => {
      this.uniforms.intLanes.value[k]!.set(t[0]!, t[1]!, t[2]!, t[3]!);
      this.uniforms.intLaneWidth.value[k] = t[4]!;
    });
    this.uniforms.intLaneCount.value = lanes.length;
    if (signature !== this.bakedSig) {
      this.bakedSig = signature;
      this.bakeStep = null;
      this.changedAt = performance.now();
    } else if (this.lit) {
      // A rebuild with the same body signature replaces Three.js meshes without re-baking: re-apply lens emissives.
      this.glow(true);
    }
  }

  /** Whether the light is still being baked, or waits to be. */
  get baking(): boolean {
    return this.bakeStep !== null || this.changedAt !== null;
  }

  setLook(look: InteriorLook): void {
    this.look = look;
  }

  private prepareLights(inputs: InteriorInputs): void {
    const rows: Float32Array[] = [];
    const rowOf = new Map<string, number>();
    const row = (key: string, make: () => SampledDistribution) => {
      let r = rowOf.get(key);
      if (r === undefined) {
        const s = make();
        r = rows.length;
        rows.push(s.cdPerLm);
        this.dists.push(s);
        rowOf.set(key, r);
      }
      return r;
    };
    this.dists = [];
    const lights: BakeLight[] = [];
    const add = (id: string, at: number[], aim: number[], down: number[], up: number[], half: number, r: number, peak: number, shadows: boolean) => {
      // The peak intensity over 0.5 lx is the reach worth a lookup (inverse square), of the brighter way it sends.
      const lumens = Math.max(lum3(down), lum3(up));
      const range = Math.sqrt((lumens * peak) / 0.5);
      lights.push({ id, at: new THREE.Vector3(...(at as [number, number, number])), aim: new THREE.Vector3(...(aim as [number, number, number])).normalize(), color: new THREE.Vector3(...(down as [number, number, number])), colorUp: new THREE.Vector3(...(up as [number, number, number])), half, row: r, range, shadows });
    };
    for (const lum of inputs.luminaires) {
      const key = JSON.stringify(lum.distribution);
      const r = row(key, () => sampleDistribution(lum.distribution, DISTRIBUTION_SAMPLES));
      const [w, len] = lum.size ?? [300, 300];
      const c = cctToLinearRgb(lum.cctK).map((v) => v * lum.lumens);
      add(lum.id, lum.at, lum.aim, c, c, Math.max(w!, len!) / 2000, r, this.dists[r]!.peak, lum.shadows !== false);
    }
    // The light through each opening (openingLight: the sky's down, the ground's up), a Lambertian emitter cut into
    // pieces at most 3 m long so a long roof light is not one point.
    const day = inputs.lighting.daylight;
    const lam = row("lambertian", () => sampleDistribution({ kind: "lambertian" }, DISTRIBUTION_SAMPLES));
    for (const o of inputs.openings) {
      const inward = new THREE.Vector3(...o.inward), x = new THREE.Vector3(...o.xAxis), y = new THREE.Vector3().crossVectors(inward, x).normalize();
      const [w, len] = o.size as [number, number];
      const { down, up } = openingLight(o, day);
      const pieces = Math.max(1, Math.ceil(len / 3000));
      for (let k = 0; k < pieces; k++) {
        const off = ((k + 0.5) / pieces - 0.5) * len;
        const at = new THREE.Vector3(...o.at).addScaledVector(y, off).addScaledVector(inward, 50);
        if (lum3(down) + lum3(up) > 0) add(`${o.id}#${k}`, at.toArray(), inward.toArray(), down.map((v) => v / pieces), up.map((v) => v / pieces), Math.max(w, len / pieces) / 2000, lam, this.dists[lam]!.peak, true);
      }
    }
    this.lights = lights;
    const data = new Float32Array(DISTRIBUTION_SAMPLES * Math.max(1, rows.length));
    rows.forEach((r, k) => data.set(r, k * DISTRIBUTION_SAMPLES));
    this.profiles?.dispose();
    this.profiles = new THREE.DataTexture(data, DISTRIBUTION_SAMPLES, Math.max(1, rows.length), THREE.RedFormat, THREE.FloatType);
    this.profiles.minFilter = this.profiles.magFilter = THREE.LinearFilter;
    this.profiles.needsUpdate = true;
    // White balance: the luminaires' mean colour temperature drawn as white (a camera's auto).
    const whiteK = inputs.lighting.exposure?.whiteK ?? (inputs.luminaires.length ? inputs.luminaires.reduce((s, l) => s + l.cctK, 0) / inputs.luminaires.length : 5500);
    const w = cctToLinearRgb(whiteK);
    this.white.set(1 / w[0], 1 / w[1], 1 / w[2]);
    this.white.multiplyScalar(1 / (0.2126 * this.white.x + 0.7152 * this.white.y + 0.0722 * this.white.z));
  }

  // ── the bake ───────────────────────────────────────────────────────────────────────────────────

  private targets(): void {
    const b = this.bounds, size = b.getSize(new THREE.Vector3());
    const long = Math.max(size.x, size.y), fw = Math.max(8, Math.round((this.budget.floorTexels * size.x) / long)), fh = Math.max(8, Math.round((this.budget.floorTexels * size.y) / long));
    if (!this.floorRT || this.floorRT.width !== fw || this.floorRT.height !== fh) {
      this.floorRT?.dispose();
      this.floorRT = new THREE.WebGLRenderTarget(fw, fh, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    }
    const cw = Math.max(8, Math.round(fw / 2)), ch = Math.max(8, Math.round(fh / 2));
    if (!this.ceilRT || this.ceilRT.width !== cw || this.ceilRT.height !== ch) {
      this.ceilRT?.dispose();
      this.ceilRT = new THREE.WebGLRenderTarget(cw, ch, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    }
    const step = this.budget.voxelMm, nx = Math.max(2, Math.ceil(size.x / step)), ny = Math.max(2, Math.ceil(size.y / step)), nz = Math.max(2, Math.ceil((b.max.z - this.floorZ) / step));
    if (!this.volumeRT || this.volumeRT.width !== nx || this.volumeRT.height !== ny || this.volumeRT.depth !== nz * 6) {
      this.volumeRT?.dispose();
      this.volumeRT = new THREE.WebGL3DRenderTarget(nx, ny, nz * 6, { type: THREE.HalfFloatType, depthBuffer: false });
      this.volumeRT.texture.minFilter = this.volumeRT.texture.magFilter = THREE.LinearFilter;
    }
    const u = this.uniforms;
    u.intFloorRect.value.set(b.min.x, b.min.y, size.x, size.y);
    u.intVolMin.value.set(b.min.x, b.min.y, this.floorZ);
    u.intVolSize.value.set(nx, ny, nz);
    u.intVolStep.value.set(size.x / nx, size.y / ny, (b.max.z - this.floorZ) / nz);
    if (!this.shadowRT) {
      const s = this.budget.shadowSize;
      this.shadowRT = new THREE.WebGLArrayRenderTarget(s, s, BAKE_GROUP, { type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    }
  }

  /** Only the bodies are drawn into a distance map or a probe: hide the rest, and give back what was shown. */
  private onlyBodies(scene: THREE.Scene, excludeClear: boolean): () => void {
    const keep = new Set(this.casters());
    const hidden: THREE.Object3D[] = [];
    for (const c of scene.children) if (c.visible && !keep.has(c)) {
      c.visible = false;
      hidden.push(c);
    }
    for (const g of keep)
      g.traverse((o) => {
        if (!o.visible) return;
        const m = o as THREE.Mesh;
        const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshPhysicalMaterial | undefined;
        const lines = (o as THREE.Line).isLine || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite;
        // A clear pane passes the light; a rough one (an opal roof light) scatters it, so it stops the beam and is an
        // opening's emitter instead.
        const clear = excludeClear && !!mat && (((mat.transmission ?? 0) > 0 && (mat.roughness ?? 0) < 0.3) || (mat.transparent && mat.opacity < 0.9));
        if (lines || clear) {
          o.visible = false;
          hidden.push(o);
        }
      });
    // Nothing moves while a group of lights or a probe is drawn: the bodies' matrices are brought up to date once, not
    // once for each of the views (a group's 16 distance maps walked Factory C's 20,000 objects 16 times).
    scene.updateMatrixWorld();
    const auto = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    return () => {
      for (const o of hidden) o.visible = true;
      scene.matrixWorldAutoUpdate = auto;
    };
  }

  private *bake(): Generator<void, void, void> {
    const t0 = performance.now();
    this.lit = false;
    this.targets();
    const r = this.renderer, floorRT = this.floorRT!, ceilRT = this.ceilRT!, volumeRT = this.volumeRT!, shadowRT = this.shadowRT!;
    const scene = this.sceneOf();
    if (!scene) return;
    const prevTarget = r.getRenderTarget(), prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha(), prevAuto = r.autoClear;
    const clearTo = (t: THREE.WebGLRenderTarget | THREE.WebGL3DRenderTarget, layer?: number) => {
      r.setRenderTarget(t, layer);
      r.setClearColor(0x000000, 0);
      r.clear(true, false, false);
    };
    clearTo(floorRT);
    clearTo(ceilRT);
    for (let z = 0; z < volumeRT.depth; z++) clearTo(volumeRT, z);
    r.setRenderTarget(prevTarget);
    const nx = volumeRT.width, ny = volumeRT.height, nz = volumeRT.depth / 6;
    const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const u = this.uniforms;
    // Lights, a group at a time: their distance maps, then the floor's map and every layer of the volume.
    for (let g = 0; g < this.lights.length; g += BAKE_GROUP) {
      const group = this.lights.slice(g, g + BAKE_GROUP);
      const restore = this.onlyBodies(scene, true);
      const prevOverride = scene.overrideMaterial;
      scene.overrideMaterial = this.distanceMat;
      group.forEach((l, i) => {
        this.lightCam.position.copy(l.at);
        const up = Math.abs(l.aim.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
        this.lightCam.up.copy(up);
        this.lightCam.lookAt(l.at.clone().add(l.aim));
        this.lightCam.far = Math.max(1000, l.range * 1000);
        this.lightCam.updateProjectionMatrix();
        this.lightCam.updateMatrixWorld();
        this.distanceMat.uniforms.uFrom!.value.copy(l.at);
        this.distanceMat.uniforms.uOrtho!.value = 0;
        r.setRenderTarget(shadowRT, i);
        r.setClearColor(0x000000, 0);
        r.clear(true, true, false);
        if (l.shadows) r.render(scene, this.lightCam);
        (this.floorMats[0]!.uniforms.uMat!.value as THREE.Matrix4[])[i]!.multiplyMatrices(this.lightCam.projectionMatrix, this.lightCam.matrixWorldInverse);
      });
      scene.overrideMaterial = prevOverride;
      restore();
      for (const mat of [this.floorMats[0]!, this.volumeMats[0]!]) {
        const U = mat.uniforms;
        U.uCount!.value = group.length;
        group.forEach((l, i) => {
          (U.uPos!.value as THREE.Vector3[])[i]!.copy(l.at);
          (U.uAim!.value as THREE.Vector3[])[i]!.copy(l.aim);
          (U.uColor!.value as THREE.Vector3[])[i]!.copy(l.color);
          (U.uColorUp!.value as THREE.Vector3[])[i]!.copy(l.colorUp);
          (U.uSize!.value as number[])[i] = l.half;
          (U.uRow!.value as number[])[i] = l.row;
          (U.uRange!.value as number[])[i] = l.range;
          if (mat !== this.floorMats[0]) (U.uMat!.value as THREE.Matrix4[])[i]!.copy((this.floorMats[0]!.uniforms.uMat!.value as THREE.Matrix4[])[i]!);
        });
        U.uShadow!.value = shadowRT.texture;
        U.uProfiles!.value = this.profiles;
        U.uProfileRows!.value = this.profiles!.image.height;
        U.uRect!.value.copy(u.intFloorRect.value);
        U.uZ!.value = this.floorZ;
        U.uMin!.value.copy(u.intVolMin.value);
        U.uStep!.value.copy(u.intVolStep.value);
        U.uCells!.value.set(nx, ny);
      }
      r.autoClear = false;
      const F = this.floorMats[0]!.uniforms;
      this.bakeQuad.material = this.floorMats[0]!;
      r.setRenderTarget(floorRT);
      this.bakeQuad.render(r);
      F.uFace!.value = -1;
      F.uZ!.value = this.bounds.max.z;
      r.setRenderTarget(ceilRT);
      this.bakeQuad.render(r);
      F.uFace!.value = 1;
      F.uZ!.value = this.floorZ;
      this.bakeQuad.material = this.volumeMats[0]!;
      for (let f = 0; f < 6; f++) {
        this.volumeMats[0]!.uniforms.uAxis!.value.set(...(AXES[f] as [number, number, number]));
        for (let z = 0; z < nz; z++) {
          this.volumeMats[0]!.uniforms.uLayer!.value = z;
          r.setRenderTarget(volumeRT, f * nz + z);
          this.bakeQuad.render(r);
        }
      }
      r.autoClear = prevAuto;
      r.setRenderTarget(prevTarget);
      r.setClearColor(prevClear, prevAlpha);
      this.stats.groups++;
      yield;
    }
    // The sun's beam through the clear openings.
    const day = this.inputs?.lighting.daylight;
    if (day && (day.sunLux ?? 0) > 0 && day.sunElevationDeg > 0) this.bakeSun(scene, day, floorRT, volumeRT);
    this.uniforms.intFloorMap.value = floorRT.texture;
    this.uniforms.intCeilMap.value = ceilRT.texture;
    this.uniforms.intCeilZ.value = this.bounds.max.z;
    this.uniforms.intCeilOn.value = 1;
    this.uniforms.intVolume.value = volumeRT.texture;
    this.lit = true;
    this.meanLux = this.measureFloor();
    this.exposure = interiorExposure(this.inputs!.lighting, this.meanLux);
    this.stats.bakeMs = performance.now() - t0;
    yield;
    // The glow of the lenses and the openings' panels, then the probes (with the lenses dark for the bounce).
    this.glow(true);
    const p0 = performance.now();
    this.captureProbes(scene);
    this.stats.probesMs = performance.now() - p0;
    // The air in-scatters a little of the room's light: about a tenth of a grey wall's luminance under it.
    this.hazeColor.setScalar((this.meanLux * 0.04) / Math.PI);
  }

  private bakeSun(scene: THREE.Scene, day: NonNullable<InteriorLighting["daylight"]>, floorRT: THREE.WebGLRenderTarget, volumeRT: THREE.WebGL3DRenderTarget): void {
    const r = this.renderer, s = new THREE.Vector3(...sunDirection(day)), b = this.bounds;
    const centre = b.getCenter(new THREE.Vector3()), radius = b.getSize(new THREE.Vector3()).length() / 2;
    const cam = this.sunCam;
    cam.position.copy(centre).addScaledVector(s, radius * 2);
    cam.up.set(0, 0, 1);
    if (Math.abs(s.z) > 0.99) cam.up.set(0, 1, 0);
    cam.lookAt(centre);
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    cam.near = radius * 0.5;
    cam.far = radius * 3.5;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    const size = Math.min(2048, this.budget.floorTexels);
    if (!this.sunRT || this.sunRT.width !== size) {
      this.sunRT?.dispose();
      this.sunRT = new THREE.WebGLRenderTarget(size, size, { type: THREE.FloatType, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    }
    const from = cam.position.clone();
    const restore = this.onlyBodies(scene, true);
    const prevOverride = scene.overrideMaterial, prevTarget = r.getRenderTarget(), prevAuto = r.autoClear;
    scene.overrideMaterial = this.distanceMat;
    this.distanceMat.uniforms.uFrom!.value.copy(from);
    this.distanceMat.uniforms.uOrtho!.value = 1;
    this.distanceMat.uniforms.uDir!.value.copy(s).negate();
    r.setRenderTarget(this.sunRT);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(scene, cam);
    scene.overrideMaterial = prevOverride;
    restore();
    const rgb = cctToLinearRgb(5800), lux = (day.sunLux ?? 0) / BAKE_UNIT;
    for (const mat of [this.floorMats[1]!, this.volumeMats[1]!]) {
      const U = mat.uniforms;
      U.uSunDir!.value.copy(s);
      U.uSunColor!.value.set(rgb[0] * lux, rgb[1] * lux, rgb[2] * lux);
      U.uSunMat!.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      U.uSunMap!.value = this.sunRT.texture;
      U.uSunFrom!.value.copy(from);
      U.uSunTexel!.value = 1 / size;
      U.uRect!.value.copy(this.uniforms.intFloorRect.value);
      U.uZ!.value = this.floorZ;
      U.uMin!.value.copy(this.uniforms.intVolMin.value);
      U.uStep!.value.copy(this.uniforms.intVolStep.value);
      U.uCells!.value.set(volumeRT.width, volumeRT.height);
    }
    const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    r.autoClear = false;
    this.bakeQuad.material = this.floorMats[1]!;
    r.setRenderTarget(floorRT);
    this.bakeQuad.render(r);
    this.bakeQuad.material = this.volumeMats[1]!;
    const nz = volumeRT.depth / 6;
    for (let f = 0; f < 6; f++) {
      this.volumeMats[1]!.uniforms.uAxis!.value.set(...(AXES[f] as [number, number, number]));
      for (let z = 0; z < nz; z++) {
        this.volumeMats[1]!.uniforms.uLayer!.value = z;
        r.setRenderTarget(volumeRT, f * nz + z);
        this.bakeQuad.render(r);
      }
    }
    r.autoClear = prevAuto;
    r.setRenderTarget(prevTarget);
  }

  /** The floor's mean illuminance (lx), read back from its map at a coarse size. */
  private measureFloor(): number {
    const r = this.renderer, src = this.floorRT!;
    const small = new THREE.WebGLRenderTarget(64, 32, { type: THREE.FloatType });
    const quad = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: "uniform sampler2D t; varying vec2 vUv; void main(){ vec3 s = vec3(0.0); for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) s += texture2D(t, vUv + (vec2(float(i), float(j)) - 1.5) / vec2(256.0, 128.0)).rgb; gl_FragColor = vec4(s / 16.0, 1.0); }",
      uniforms: { t: { value: src.texture } },
    }));
    const prev = r.getRenderTarget();
    r.setRenderTarget(small);
    quad.render(r);
    const px = new Float32Array(64 * 32 * 4);
    r.readRenderTargetPixels(small, 0, 0, 64, 32, px);
    r.setRenderTarget(prev);
    quad.material.dispose();
    quad.dispose();
    small.dispose();
    let s = 0;
    for (let k = 0; k < 64 * 32; k++) s += 0.2126 * px[k * 4]! + 0.7152 * px[k * 4 + 1]! + 0.0722 * px[k * 4 + 2]!;
    return (s / (64 * 32)) * BAKE_UNIT;
  }

  /** The scene the casters are in. */
  private sceneOf(): THREE.Scene | null {
    let o: THREE.Object3D | null = this.casters()[0] ?? null;
    while (o && !(o as THREE.Scene).isScene) o = o.parent;
    return o as THREE.Scene | null;
  }

  // ── the lenses and the openings' panels ────────────────────────────────────────────────────────

  /** Draw each luminaire's lens at the luminance its flux gives it, and each opening's panels at the sky's through it. */
  private glow(on: boolean): void {
    for (const [mesh, mat] of this.glowing) mesh.material = mat;
    this.glowing.clear();
    if (!on || !this.inputs) return;
    const lum = (mesh: THREE.Mesh, nits: number, rgb: number[]) => {
      if (this.glowing.has(mesh)) return;
      const src = mesh.material;
      const set = (m: THREE.Material) => {
        const c = m.clone() as THREE.MeshStandardMaterial;
        if (!c.emissive) return m;
        c.emissive.setRGB(rgb[0]!, rgb[1]!, rgb[2]!);
        c.emissiveIntensity = nits / this.uniforms.intEmissive.value;
        c.userData.interiorGlow = true;
        return c;
      };
      this.glowing.set(mesh, src);
      mesh.material = Array.isArray(src) ? src.map(set) : set(src);
    };
    for (const l of this.inputs.luminaires) {
      const s = this.dists[this.lights.find((b) => b.id === l.id)?.row ?? 0];
      if (!s) continue;
      // A lens is brighter than a half float holds (a 24 000 lm high bay's is about 120 000 cd/m²): held under it, so
      // the mirror's mipmaps and the bloom never average an infinity. Its glare still saturates the bloom.
      const nits = Math.min(lensLuminance(l, s), 30000);
      for (const id of l.lens) for (const m of this.bodyMeshes(id)) lum(m, nits, cctToLinearRgb(l.cctK));
    }
    const day = this.inputs.lighting.daylight;
    // With a view, an opening's panes are clear: the panorama is seen through them, not a panel of the sky's luminance.
    if (day?.view) return;
    for (const o of this.inputs.openings) {
      const sky = (day?.skyLux ?? 0) * o.transmission;
      for (const id of o.bodies ?? []) for (const m of this.bodyMeshes(id)) lum(m, sky / Math.PI, cctToLinearRgb(6500));
    }
  }

  // ── the probes ─────────────────────────────────────────────────────────────────────────────────

  private probePositions(): THREE.Vector3[] {
    const l = this.inputs!.lighting, b = this.bounds;
    if (l.probes?.length) return l.probes.slice(0, 4).map((p) => new THREE.Vector3(...(p as [number, number, number])));
    const size = b.getSize(new THREE.Vector3()), long = size.x >= size.y ? 0 : 1, n = Math.min(4, Math.max(1, Math.round((long ? size.y : size.x) / 30000)));
    const z = this.floorZ + Math.min(3000, (b.max.z - this.floorZ) * 0.35);
    return Array.from({ length: n }, (_, k) => {
      const t = (k + 0.5) / n;
      return long ? new THREE.Vector3((b.min.x + b.max.x) / 2, b.min.y + t * size.y, z) : new THREE.Vector3(b.min.x + t * size.x, (b.min.y + b.max.y) / 2, z);
    });
  }

  private captureProbes(scene: THREE.Scene): void {
    const r = this.renderer, size = this.budget.probeSize;
    for (const p of this.probes) p.pmrem?.dispose();
    this.probes = [];
    const at = this.probePositions();
    const pmrem = new THREE.PMREMGenerator(r);
    const cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    const small = new THREE.WebGLCubeRenderTarget(32, { type: THREE.FloatType, generateMipmaps: false });
    const far = this.bounds.getSize(new THREE.Vector3()).length() * 1.2;
    const cam = new THREE.CubeCamera(50, far, cube), camSmall = new THREE.CubeCamera(50, far, small);
    const prevTone = r.toneMapping, prevBg = scene.background;
    r.toneMapping = THREE.NoToneMapping;
    const u = this.uniforms;
    u.intMirrorOn.value = 0;
    // The probes see the room as the view draws it: every material in the room's light. A material made since the last
    // frame drawn (a placed room's draw batches arrive while the light is baked) was captured in three.js's own light,
    // with the studio's lights down, so black: the wet lab's bounce under a bench design was none (2026-11-24).
    this.patch(scene);
    const restore = this.onlyBodies(scene, false);
    // Every capture sees the room as the first bake did: in its direct light, with no bounce or reflection of an earlier
    // capture in it. Until 2026-11-24 a bake made again (a replay moves the units, so each frame bakes) captured the last
    // bounce and reflections too, and each frame was brighter than the one before: a lab's replay went white in 5 s.
    // (A probe whose w is 0 is not read: neither its bounce nor its reflection.)
    for (let k = 0; k < 4; k++) u.intProbe.value[k]!.set(0, 0, 0, 0);
    // The bounce first (lenses dark): each probe's irradiance cube.
    this.glow(false);
    const dark = this.darkLenses();
    const show = (cubes: THREE.Vector3[][]) => at.forEach((p, k) => {
      u.intProbe.value[k]!.set(p.x, p.y, p.z, 1);
      cubes[k]!.forEach((c, f) => u.intProbeCube.value[k * 6 + f]!.copy(c));
    });
    // What faces down takes its bounce as seen from under the ceiling, not from the probe's own height: from 0.35 of a
    // room's height a probe's −z face saw mostly the floor just under it, and desks' tops only edge on, where a ceiling
    // sees every lit desk and wall face on (2026-12-01: a red carpet's bounce alone, the 1970s office's ceiling drew mauve).
    const high = Math.max(this.floorZ, this.bounds.max.z - 150);
    const cubes = bouncedCubes(at.length, (k) => {
      camSmall.position.copy(at[k]!);
      camSmall.update(r, scene);
      const cube = this.irradianceCube(small, camSmall);
      if (high > at[k]!.z) {
        camSmall.position.set(at[k]!.x, at[k]!.y, high);
        camSmall.update(r, scene);
        // A point under the ceiling inside something hung there (a beam, a duct) sees its inside: kept from the probe.
        const down = this.irradianceCube(small, camSmall)[5]!;
        if (lum3(down.toArray()) >= 0.25 * lum3(cube[5]!.toArray())) cube[5] = down;
      }
      return cube;
    }, show);
    dark();
    this.glow(true);
    // Then the reflections (lenses lit), with that bounce in.
    at.forEach((p, k) => {
      u.intProbe.value[k]!.set(p.x, p.y, p.z, 1);
      cubes[k]!.forEach((c, f) => u.intProbeCube.value[k * 6 + f]!.copy(c));
    });
    for (let k = at.length; k < 4; k++) u.intProbe.value[k]!.set(0, 0, 0, 0);
    for (const p of at) {
      cam.position.copy(p);
      cam.update(r, scene);
      this.probes.push({ at: p, pmrem: pmrem.fromCubemap(cube.texture) });
    }
    restore();
    r.toneMapping = prevTone;
    scene.background = prevBg;
    cube.dispose();
    small.dispose();
    pmrem.dispose();
    scene.environment = this.probes[0]?.pmrem?.texture ?? null;
    u.intProbeMap1.value = this.probes[1]?.pmrem?.texture ?? null;
    u.intProbeMap2.value = this.probes[2]?.pmrem?.texture ?? null;
    u.intProbeMap3.value = this.probes[3]?.pmrem?.texture ?? null;
  }

  /** The lenses drawn dark (their emissive off) while the bounce is captured; gives back what it changed. */
  private darkLenses(): () => void {
    const changed: [THREE.MeshStandardMaterial, number][] = [];
    for (const l of this.inputs?.luminaires ?? [])
      for (const id of l.lens)
        for (const m of this.bodyMeshes(id))
          for (const mat of (Array.isArray(m.material) ? m.material : [m.material]) as THREE.MeshStandardMaterial[])
            if (mat.emissive) {
              changed.push([mat, mat.emissiveIntensity]);
              mat.emissiveIntensity = 0;
            }
    // A batched lens draws with its batch's material: the emissive of every material of the casters is dimmed too.
    const batches: [THREE.MeshStandardMaterial, number][] = [];
    for (const g of this.casters())
      g.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (mat && !Array.isArray(mat) && mat.emissive && mat.emissiveIntensity > 0 && mat.userData.interiorGlow) {
          batches.push([mat, mat.emissiveIntensity]);
          mat.emissiveIntensity = 0;
        }
      });
    return () => {
      for (const [m, v] of [...changed, ...batches]) m.emissiveIntensity = v;
    };
  }

  /** The irradiance (lx) on the six axes from a small cube capture of radiance. */
  private irradianceCube(rt: THREE.WebGLCubeRenderTarget, cam: THREE.CubeCamera): THREE.Vector3[] {
    const n = rt.width;
    const faces = [0, 1, 2, 3, 4, 5].map((f) => {
      const px = new Float32Array(n * n * 4);
      this.renderer.readRenderTargetPixels(rt as unknown as THREE.WebGLRenderTarget, 0, 0, n, n, px, f);
      return px;
    });
    return cubeIrradiance(faces, n, cam.children as THREE.PerspectiveCamera[]);
  }

  // ── the materials ──────────────────────────────────────────────────────────────────────────────

  /** Patch every physically based material of `root` that is not patched yet. */
  patch(root: THREE.Object3D): void {
    root.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (!m) return;
      for (const mat of Array.isArray(m) ? m : [m]) if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial && !this.patched.has(mat)) this.patchOne(mat);
    });
  }

  private patchOne(mat: THREE.Material): void {
    const prev = { onBeforeCompile: mat.onBeforeCompile, key: mat.customProgramCacheKey };
    this.patched.set(mat, prev);
    const u = this.uniforms;
    mat.onBeforeCompile = (shader, renderer) => {
      prev.onBeforeCompile.call(mat, shader, renderer);
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vIntWorld;")
        .replace(
          "#include <project_vertex>",
          `#include <project_vertex>
          {
            vec4 intW = vec4( transformed, 1.0 );
            #ifdef USE_BATCHING
              intW = batchingMatrix * intW;
            #endif
            #ifdef USE_INSTANCING
              intW = instanceMatrix * intW;
            #endif
            vIntWorld = ( modelMatrix * intW ).xyz;
          }`,
        );
      const pars = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
        /reflectVec = inverseTransformDirection\( reflectVec, viewMatrix \);\s*vec4 envMapColor = textureCubeUV\( envMap, envMapRotation \* reflectVec, roughness \);\s*return envMapColor\.rgb \* envMapIntensity;/,
        "reflectVec = inverseTransformDirection( reflectVec, viewMatrix );\n\t\t\treturn interiorRadiance( envMapRotation * reflectVec, roughness ) * envMapIntensity;",
      );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PATCH_PARS}`)
        .replace("#include <envmap_physical_pars_fragment>", `#if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )\n${PATCH_RADIANCE}\n#endif\n${pars}`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${PATCH_WEAR}`)
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= intEmissive;")
        .replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>\n${PATCH_LIGHT}`);
    };
    mat.customProgramCacheKey = () => `${prev.key.call(mat)}|interior`;
    mat.needsUpdate = true;
  }

  /** Give every patched material its own shader back. */
  unpatch(): void {
    for (const [mat, prev] of this.patched) {
      mat.onBeforeCompile = prev.onBeforeCompile;
      mat.customProgramCacheKey = prev.key;
      mat.needsUpdate = true;
    }
    this.patched.clear();
  }

  // ── a frame ────────────────────────────────────────────────────────────────────────────────────

  private frameTargets(): void {
    const r = this.renderer;
    r.getDrawingBufferSize(this.size);
    const w = Math.max(1, this.size.x), h = Math.max(1, this.size.y);
    if (this.sceneRT && this.sceneRT.width === w && this.sceneRT.height === h) return;
    for (const t of [this.sceneRT, this.mixRT, this.hdrRT, this.dofRT, this.ldrRT, this.mirrorRT]) t?.dispose();
    const depth = new THREE.DepthTexture(w, h);
    depth.format = THREE.DepthStencilFormat;
    depth.type = THREE.UnsignedInt248Type;
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: this.budget.samples, depthTexture: depth, stencilBuffer: true });
    this.mixRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
    this.hdrRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
    this.dofRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
    this.ldrRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType });
    const mw = Math.max(1, Math.round(w * this.budget.mirrorScale)), mh = Math.max(1, Math.round(h * this.budget.mirrorScale));
    this.mirrorRT = new THREE.WebGLRenderTarget(mw, mh, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.uniforms.intMirrorTexel.value.set(1 / mw, 1 / mh);
    this.gtao?.dispose();
    this.gtao = null;
    this.bloom?.dispose();
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), this.look.bloom, 0.25, 2.5);
  }

  /** Draw the frame. False while the light is not baked yet: the caller draws its own view meanwhile. */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, pass: (camera: THREE.PerspectiveCamera, draw: () => void) => void = (_c, draw) => draw()): boolean {
    if (this.changedAt !== null && performance.now() - this.changedAt >= BAKE_QUIET_MS && this.inputs) {
      this.changedAt = null;
      this.prepareLights(this.inputs);
      this.bakeStep = this.bake();
      this.bakeStarted = performance.now();
    }
    if (this.bakeStep) {
      const t = performance.now();
      // A few groups a frame, within about 30 ms, so the page stays live while it bakes.
      while (this.bakeStep && performance.now() - t < 30) if (this.bakeStep.next().done) this.bakeStep = null;
      if (this.bakeStep) return false;
    }
    if (!this.floorRT || !this.volumeRT || !this.lit) return false;
    this.patch(scene);
    this.frameTargets();
    const r = this.renderer, u = this.uniforms;
    const prevTarget = r.getRenderTarget(), prevTone = r.toneMapping, prevExp = r.toneMappingExposure, prevBg = scene.background;
    r.toneMapping = THREE.NoToneMapping;
    // The editor's edge lines are a drawing's, not a photograph's: the room is drawn without them.
    const lines: THREE.Object3D[] = [];
    for (const g of this.casters())
      g.traverse((o) => {
        if (o.visible && ((o as THREE.Line).isLine || (o as THREE.LineSegments).isLineSegments)) {
          o.visible = false;
          lines.push(o);
        }
      });
    // The sky outside, at its luminance, behind the openings, and what the openings look out on.
    const sky = this.inputs?.lighting.daylight?.skyLux ?? 0;
    scene.background = new THREE.Color().setScalar(Math.max(0.5, sky / Math.PI));
    const outside = this.outside(camera);
    if (outside) scene.add(outside);
    // The floor's mirror.
    const mirror = this.inputs?.lighting.floor?.reflect !== false && camera.position.z > this.floorZ + 10;
    u.intMirrorOn.value = 0;
    // No material may sample the mirror while it is drawn into (a feedback loop draws nothing).
    u.intMirror.value = null;
    if (mirror) this.drawMirror(scene, camera, pass);
    u.intMirrorOn.value = mirror ? 1 : 0;
    u.intMirror.value = this.mirrorRT!.texture;
    // The scene, its occlusion, then the camera.
    r.setRenderTarget(this.sceneRT);
    r.clear();
    pass(camera, () => r.render(scene, camera));
    let colour: THREE.Texture = this.sceneRT!.texture;
    if (!this.gtao) {
      this.gtao = new GTAOPass(scene, camera, Math.ceil(this.sceneRT!.width / 2), Math.ceil(this.sceneRT!.height / 2));
      this.gtao.setGBuffer(this.sceneRT!.depthTexture!);
      this.gtao.updateGtaoMaterial({ radius: 900, distanceExponent: 2, thickness: 500, scale: 1.15, samples: 16 });
      this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 8, rings: 3, samples: 16 });
      // Strong enough that a desk, a person or a cabinet sits in its own contact shadow on the floor and against a wall.
      this.gtao.blendIntensity = 0.92;
      this.gtao.output = GTAOPass.OUTPUT.Default;
    }
    (this.gtao as unknown as { camera: THREE.Camera }).camera = camera;
    this.gtao.render(r, this.mixRT!, this.sceneRT!, 0, false);
    colour = this.mixRT!.texture;
    // Exposure, white balance and haze.
    const C = (this.composite as unknown as { material: THREE.ShaderMaterial }).material.uniforms;
    C.tColor!.value = colour;
    C.tDepth!.value = this.sceneRT!.depthTexture;
    C.uExposure!.value = this.exposure * Math.pow(2, this.look.ev);
    C.uWhite!.value.copy(this.white);
    C.uHaze!.value = this.inputs?.lighting.haze ?? 0.003;
    C.uHazeColor!.value.copy(this.hazeColor);
    C.uInvProj!.value.copy(camera.projectionMatrixInverse);
    r.setRenderTarget(this.hdrRT);
    this.composite.render(r);
    // Bloom on the exposed light.
    const lit = this.inputs?.lighting, daySky = (lit?.daylight?.skyLux ?? 0) * Math.max(0, ...(this.inputs?.openings ?? []).map((o) => o.transmission));
    this.bloom!.strength = bloomStrength(this.look.bloom, daySky / Math.max(1, lit?.exposure?.meterLux ?? this.meanLux));
    this.bloom!.render(r, this.hdrRT!, this.hdrRT!, 0, false);
    let hdr = this.hdrRT!;
    if (this.look.aperture > 0) {
      const D = (this.dof as unknown as { material: THREE.ShaderMaterial }).material.uniforms;
      D.tColor!.value = hdr.texture;
      D.tDepth!.value = this.sceneRT!.depthTexture;
      D.uInvProj!.value.copy(camera.projectionMatrixInverse);
      D.uFocus!.value = this.look.focusM;
      D.uAperture!.value = this.look.aperture;
      D.uTexel!.value.set(1 / hdr.width, 1 / hdr.height);
      r.setRenderTarget(this.dofRT);
      this.dof.render(r);
      hdr = this.dofRT!;
    }
    // The tone map (AgX) and sRGB, then the lens's fall-off and grain to the screen.
    r.toneMapping = THREE.AgXToneMapping;
    r.toneMappingExposure = 1;
    this.output.render(r, this.ldrRT!, hdr, 0, false);
    r.toneMapping = THREE.NoToneMapping;
    const G = (this.grade as unknown as { material: THREE.ShaderMaterial }).material.uniforms;
    G.tColor!.value = this.ldrRT!.texture;
    G.uVignette!.value = this.look.vignette;
    G.uGrain!.value = this.look.grain;
    G.uTime!.value = (this.clock.getElapsedTime() * 37) % 100;
    G.uAspect!.value.set(this.size.x / Math.max(this.size.x, this.size.y), this.size.y / Math.max(this.size.x, this.size.y));
    r.setRenderTarget(prevTarget);
    this.grade.render(r);
    r.toneMapping = prevTone;
    r.toneMappingExposure = prevExp;
    scene.background = prevBg;
    if (outside) scene.remove(outside);
    for (const o of lines) o.visible = true;
    this.stats.frames++;
    return true;
  }

  /**
   * What the openings look out on (`daylight.view`, an equirectangular panorama): a sphere round the camera, inside
   * its far plane (it writes the depth, so the haze and the occlusion read it as far away, not as no surface), its
   * centre's bearing `viewBearingDeg`, drawn at the sky's luminance as the brightest opening passes it: the image's
   * value (linear) over 0.8, a tone-mapped panorama's sky, times skyLux / π. Null until the image is read, with none,
   * or with the eye over the room.
   */
  private outside(camera: THREE.PerspectiveCamera): THREE.Mesh | null {
    const day = this.inputs?.lighting.daylight, ref = day?.view;
    // Only from inside: an eye over the room's top (a view from above, its roof cut away) looks down on no window.
    if (!ref || camera.position.z > this.bounds.max.z) return null;
    if (this.exterior?.ref !== ref) {
      this.exterior?.mesh?.geometry.dispose();
      this.exterior?.mesh?.material.dispose();
      const held: { ref: string; mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> | null } = { ref, mesh: null };
      this.exterior = held;
      const read = this.readRef();
      if (read)
        void mapTexture(ref, read, true).then((t) => {
          if (!t || this.exterior !== held) return;
          held.mesh = new THREE.Mesh(
            new THREE.SphereGeometry(1, 64, 32),
            new THREE.ShaderMaterial({
              vertexShader: EXTERIOR_VERTEX,
              fragmentShader: EXTERIOR_FRAGMENT,
              uniforms: { tPano: { value: t }, uGain: { value: 1 }, uBearing: { value: 0 } },
              side: THREE.BackSide,
            }),
          );
          held.mesh.frustumCulled = false;
          held.mesh.name = "interior exterior view";
        });
    }
    const m = this.exterior.mesh;
    if (!m) return null;
    const T = Math.max(0, ...(this.inputs?.openings ?? []).map((o) => o.transmission));
    m.material.uniforms.uGain!.value = (T * (day.skyLux ?? 0)) / Math.PI / 0.8;
    m.material.uniforms.uBearing!.value = ((day.viewBearingDeg ?? 0) * Math.PI) / 180;
    m.position.copy(camera.position);
    m.scale.setScalar(camera.far * 0.8);
    m.updateMatrixWorld();
    return m;
  }

  /** The view mirrored in the floor's plane, everything below the floor's top cut away, at the mirror's size. */
  private drawMirror(scene: THREE.Scene, camera: THREE.PerspectiveCamera, pass: (camera: THREE.PerspectiveCamera, draw: () => void) => void): void {
    const r = this.renderer, z = this.floorZ, m = this.mirrorCam;
    m.copy(camera);
    const flip = (v: THREE.Vector3) => v.set(v.x, v.y, 2 * z - v.z);
    const eye = flip(camera.position.clone());
    const dir = camera.getWorldDirection(new THREE.Vector3());
    const look = flip(camera.position.clone().add(dir));
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    up.z = -up.z;
    m.position.copy(eye);
    m.up.copy(up);
    m.lookAt(look);
    m.updateMatrixWorld();
    m.projectionMatrix.copy(camera.projectionMatrix);
    m.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    this.uniforms.intMirrorMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(m.projectionMatrix).multiply(m.matrixWorldInverse);
    const prevPlanes = r.clippingPlanes;
    r.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, 1), -(z + 3))];
    r.setRenderTarget(this.mirrorRT);
    r.clear();
    pass(m, () => r.render(scene, m));
    r.clippingPlanes = prevPlanes;
  }

  /** What it holds and what it cost. */
  info(): Record<string, unknown> {
    return {
      ...this.stats,
      baking: this.baking,
      lights: this.lights.length,
      meanLux: Math.round(this.meanLux),
      exposure: this.exposure,
      floorMap: this.floorRT ? [this.floorRT.width, this.floorRT.height] : null,
      volume: this.volumeRT ? [this.volumeRT.width, this.volumeRT.height, this.volumeRT.depth / 6] : null,
      probes: this.probes.map((p) => p.at.toArray().map(Math.round)),
      patched: this.patched.size,
      bakeSinceMs: Math.round(performance.now() - this.bakeStarted),
    };
  }

  dispose(): void {
    this.glow(false);
    this.unpatch();
    for (const t of [this.floorRT, this.ceilRT, this.volumeRT, this.shadowRT, this.sunRT, this.sceneRT, this.mixRT, this.hdrRT, this.dofRT, this.ldrRT, this.mirrorRT]) t?.dispose();
    for (const p of this.probes) p.pmrem?.dispose();
    this.exterior?.mesh?.geometry.dispose();
    this.exterior?.mesh?.material.dispose();
    this.profiles?.dispose();
    this.gtao?.dispose();
    this.bloom?.dispose();
    this.distanceMat.dispose();
    for (const m of [...this.floorMats, ...this.volumeMats]) m.dispose();
  }
}

/** A colour × flux's luminance (lm). */
const lum3 = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

const AXES6 = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)];

/**
 * The irradiance on the six axes (+x, −x, +y, −y, +z, −z: a surface facing each) from the six faces of a cube capture
 * of radiance (`faces[f]`: RGBA, `n` × `n`, drawn by `cams[f]`, a CubeCamera's cameras). Each texel's direction is its
 * point on the camera's view, less the camera's own place in the world: until 2026-11-24 it was less the camera's place
 * in its CubeCamera (the origin), so every direction pointed from the world's origin to the probe, nearly straight up
 * for a probe 945 mm above it; all the room's bounce landed on the up face, a floor took it twice and a ceiling got
 * none, and the wet lab's ceiling drew black.
 */
/**
 * The probes' bounce over BOUNCES passes: the first capture sees the room in its direct light only; each later one sees
 * it with the bounce of the pass before shown (`show`), so light that reached the floor and the walls reaches what faces
 * away from every luminaire. Until 2026-11-30 there was one pass: a ceiling over downlights took only the floor's first
 * bounce and drew brown under white walls (the 2020s office). Every bake starts from no bounce, so a bake made again is
 * never brighter than the one before.
 */
export const BOUNCES = 3;
export function bouncedCubes(probes: number, capture: (k: number) => THREE.Vector3[], show: (cubes: THREE.Vector3[][]) => void, passes = BOUNCES): THREE.Vector3[][] {
  let cubes: THREE.Vector3[][] = [];
  for (let pass = 0; pass < passes; pass++) {
    if (pass) show(cubes);
    cubes = Array.from({ length: probes }, (_, k) => capture(k).map((v) => bounceTint(v)));
  }
  return cubes;
}

/**
 * The bounce's colour, kept at BOUNCE_CHROMA of its own: a probe sees a coloured floor over a large solid angle, and over
 * three passes a red carpet's bounce dyed a white ceiling mauve (the 1970s office, 2026-11-30). A real room's
 * interreflections mix many surfaces and cast far less; the light's amount is kept.
 */
export const BOUNCE_CHROMA = 0.4;
export function bounceTint(v: THREE.Vector3, keep = BOUNCE_CHROMA): THREE.Vector3 {
  const y = 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
  return new THREE.Vector3(y + (v.x - y) * keep, y + (v.y - y) * keep, y + (v.z - y) * keep);
}

/**
 * The bloom's strength when the sky through the room's openings is `skyOverWhite` times the room's exposed white (the
 * sky's luminance over a white surface at the meter's illuminance). The exposed light is held under HDR_CEILING, so a
 * window is a large area at that ceiling, and at the look's own strength it spread a milky veil over the back of the
 * 1970s office (2026-11-30). A sky up to twice the white keeps the look's strength; a brighter one weakens it in
 * proportion, never below a fifth: a window still glows, a lamp's lens still blooms.
 */
export function bloomStrength(base: number, skyOverWhite: number): number {
  return skyOverWhite <= 2 ? base : base * Math.min(1, Math.max(0.2, 2 / skyOverWhite));
}

export function cubeIrradiance(faces: readonly Float32Array[], n: number, cams: readonly THREE.PerspectiveCamera[]): THREE.Vector3[] {
  const out = AXES6.map(() => new THREE.Vector3()), dir = new THREE.Vector3(), from = new THREE.Vector3();
  for (let f = 0; f < 6; f++) {
    const px = faces[f]!, c = cams[f]!;
    c.updateMatrixWorld();
    c.getWorldPosition(from);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const s = ((i + 0.5) / n) * 2 - 1, t = ((j + 0.5) / n) * 2 - 1;
        dir.set(s, t, 0.5).unproject(c).sub(from).normalize();
        // The solid angle of a texel of a cube face: (2/n)² / (1 + s² + t²)^1.5.
        const dw = (4 / (n * n)) / Math.pow(1 + s * s + t * t, 1.5);
        const k = (j * n + i) * 4;
        for (let a = 0; a < 6; a++) {
          const cos = dir.dot(AXES6[a]!);
          if (cos > 0) out[a]!.add(new THREE.Vector3(px[k]!, px[k + 1]!, px[k + 2]!).multiplyScalar(cos * dw));
        }
      }
  }
  return out;
}
