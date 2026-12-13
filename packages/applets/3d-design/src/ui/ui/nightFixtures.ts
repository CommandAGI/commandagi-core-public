/**
 * THE NIGHT'S FIXTURES ON SURFACES (docs/worlds-and-runs.md § the Matrix at night: pools of light, floodlights). At
 * night a surface has only the light that reaches it: the moon's and the sky's (the scene's lights), and what these
 * fixtures send it. Nothing glows by a rule of its own.
 *
 * - **The lamps' field** (`LampField`). Every lamp near the place looked at (a street lamp, a bridge's roadway lamp)
 *   lays its pool into one picture seen from straight above: the illuminance it gives the plane it stands over, a
 *   downward Lambertian emitter of its flux, E(r) = Φ h² / (π (h² + r²)²). The picture also holds that plane's height,
 *   weighted by the light. A lit material reads the picture at its own place: at the plane it takes the pool; more
 *   than a lamp's height over the plane it takes none (a roof, a tower's top, a cable); under the plane the pool is
 *   wider and thinner (the water under a bridge), and only on what faces up: a pier's face under a roadway takes
 *   none. At the plane a wall or a leaf takes a share of it. No shadow is cast, but one:
 *   a bridge's steel under its own roadway takes none (`underDeck`).
 * - **Floodlights** (`floods`). A bridge's floodlights (geo-core suspension-bridge.ts `towerFloods`) are the nearest
 *   `MAX_FLOODS` fixtures, each a peak intensity along an axis with a Gaussian beam. A material that takes them
 *   (`nightLit(…, { floods: true })`: the bridges' steel, and the walls, where a bridge's mapped towers are) sums
 *   I·exp(−(θ/θ₀)²)·(n·l)/d² over them. A surface in no beam gets nothing: a pylon is as dark as its night.
 *
 * `lampPool` is the picture's rule as arithmetic: the stats say the brightest pool drawn, and the test holds it to the flux.
 */
import * as THREE from "three";

/** The side of the lamps' field (m) and of its picture (texels): pools of 20 to 60 m across over 3 m texels. */
export const LAMP_FIELD_M = 6144;
export const LAMP_FIELD_PX = 2048;
/** The field is drawn again when the place looked at has moved this share of its side. */
const LAMP_FIELD_MOVE = 0.2;
/** A pool is drawn out to this many lamp heights (there the light is under a thousandth of the middle's). */
const POOL_REACH_HEIGHTS = 6;
/** Over the lit plane, a surface takes the whole pool to this height and none from that one (m): under and over a lamp's head. */
export const LAMP_OVER_FULL_M = 4;
export const LAMP_OVER_NONE_M = 9;
/** Under the plane the pool thins as from a lamp this far over the plane (m). */
export const LAMP_UNDER_M = 9;
/** The share of a level surface's pool a wall or a leaf takes (the lamp is over it and to one side; synthetic). */
export const LAMP_WALL_SHARE = 0.45;
/** A wall's share is gone this far under the lit plane (m): there only a surface that faces up takes the pool. */
export const LAMP_WALL_UNDER_M = 1.5;
/** The floodlights a material sums, and how far one reaches (m). */
export const MAX_FLOODS = 24;
export const FLOOD_REACH_M = 500;

/** A lamp's illuminance (lx) on the plane `heightM` under it, `r` metres from its foot: a downward Lambertian emitter of `fluxLm`. */
export function lampPool(fluxLm: number, heightM: number, r: number): number {
  const h2 = heightM * heightM;
  return (fluxLm * h2) / (Math.PI * (h2 + r * r) ** 2);
}

export interface FieldLamp {
  /** Its head in the scene's frame (m). */
  at: readonly [number, number, number];
  /** How far over the lit plane its head is (m), and the flux it sends down (lm). */
  heightM: number;
  fluxLm: number;
  /** Its colour (luminance 1, linear sRGB). */
  tint: readonly number[];
}

export interface FieldFlood {
  /** Where it stands and the point it is aimed at, in the scene's frame (m). */
  at: readonly number[];
  toward: readonly number[];
  cd: number;
  beamRad: number;
  tint: readonly number[];
}

const FIELD_VERTEX = /* glsl */ `
uniform vec3 fieldBox;
attribute vec4 lamp;
attribute vec4 light;
varying vec2 vOff;
varying vec4 vLamp;
varying vec4 vLight;
void main() {
  float reach = ${POOL_REACH_HEIGHTS.toFixed(1)} * lamp.w;
  vOff = position.xy * reach;
  vLamp = lamp;
  vLight = light;
  gl_Position = vec4((lamp.xy + vOff - fieldBox.xy) * fieldBox.z * 2.0, 0.0, 1.0);
}`;
const FIELD_FRAGMENT = /* glsl */ `
varying vec2 vOff;
varying vec4 vLamp;
varying vec4 vLight;
void main() {
  float h2 = vLamp.w * vLamp.w, r2 = dot(vOff, vOff);
  float reach = ${POOL_REACH_HEIGHTS.toFixed(1)} * vLamp.w;
  // The pool (light.a: the flux over π, in the scene's unit), let go to nothing at the quad's edge.
  float e = vLight.a * h2 / ((h2 + r2) * (h2 + r2)) * (1.0 - smoothstep(0.7 * reach, reach, sqrt(r2)));
  gl_FragColor = vec4(vLight.rgb * e, e * vLamp.z);
}`;

/** What a lit material reads (`nightLit`). */
/** The side of the picture of where lamps are known (texels over the field). */
const COVER_PX = 96;

export interface NightFixtureUniforms {
  nightLampField: { value: THREE.Texture };
  /** Where the field knows its lamps (1) and where it has not read them yet (0), over the field's box. */
  nightLampCover: { value: THREE.Texture };
  /** The field's centre (m east and north of the scene's origin), 1 / its side, and the share of the lights on (0 by day: no field). */
  nightLampBox: { value: THREE.Vector4 };
  nightFloodAt: { value: THREE.Vector4[] };
  nightFloodAxis: { value: THREE.Vector4[] };
  nightFloodTint: { value: THREE.Vector3[] };
  nightFloodCount: { value: number };
  /** A sphere that holds every summed floodlight's reach (its middle, m; its radius): a fragment outside it sums none. */
  nightFloodBound: { value: THREE.Vector4 };
}

export class LampField {
  readonly uniforms: NightFixtureUniforms;
  private readonly target: THREE.WebGLRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private mesh: THREE.Mesh | null = null;
  /** The lamps by their owner (a lamp tile, the bridges): the field is drawn from all of them. */
  private readonly sets = new Map<string, FieldLamp[]>();
  /** The ground each owner's lamps were read for (west, south, east, north; m in the scene's frame): there the pools are the ground's light. */
  private readonly read = new Map<string, readonly [number, number, number, number]>();
  private readonly cover = new THREE.DataTexture(new Uint8Array(COVER_PX * COVER_PX), COVER_PX, COVER_PX, THREE.RedFormat, THREE.UnsignedByteType);
  private floodsAll: FieldFlood[] = [];
  private dirty = true;
  private centre: [number, number] | null = null;
  private floodsAt: [number, number, number] | null = null;
  private drawnLamps = 0;
  /** The illuminance under the brightest lamp drawn (lx). */
  private brightestLux = 0;

  constructor(private readonly unit: number, px = LAMP_FIELD_PX) {
    this.target = new THREE.WebGLRenderTarget(px, px, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, colorSpace: THREE.NoColorSpace });
    this.material = new THREE.ShaderMaterial({
      uniforms: { fieldBox: { value: new THREE.Vector3(0, 0, 1 / LAMP_FIELD_M) } },
      vertexShader: FIELD_VERTEX,
      fragmentShader: FIELD_FRAGMENT,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    Object.assign(this.cover, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, colorSpace: THREE.NoColorSpace });
    this.cover.needsUpdate = true;
    this.uniforms = {
      nightLampField: { value: this.target.texture },
      nightLampCover: { value: this.cover },
      nightLampBox: { value: new THREE.Vector4(0, 0, 1 / LAMP_FIELD_M, 0) },
      nightFloodAt: { value: Array.from({ length: MAX_FLOODS }, () => new THREE.Vector4()) },
      nightFloodAxis: { value: Array.from({ length: MAX_FLOODS }, () => new THREE.Vector4(0, 0, 1, 1)) },
      nightFloodTint: { value: Array.from({ length: MAX_FLOODS }, () => new THREE.Vector3(1, 1, 1)) },
      nightFloodCount: { value: 0 },
      nightFloodBound: { value: new THREE.Vector4(0, 0, 0, -1) },
    };
  }

  /** The picture's side (px): a slower device's quality step holds a smaller one (./qualitySteps). */
  setSize(px: number): void {
    if (this.target.width === px) return;
    this.target.setSize(px, px);
    this.dirty = true;
  }

  /**
   * An owner's lamps (null: the owner's are let go), and the ground they were read for (a lamp tile's box; a tile read
   * with no lamp in it is still read: its ground is dark).
   */
  setLamps(owner: string, lamps: FieldLamp[] | null, box?: readonly [number, number, number, number]): void {
    if (lamps?.length) this.sets.set(owner, lamps);
    else this.sets.delete(owner);
    if (lamps && box) this.read.set(owner, box);
    else this.read.delete(owner);
    this.dirty = true;
  }

  setFloods(floods: FieldFlood[]): void {
    this.floodsAll = floods;
    this.floodsAt = null;
  }

  /** Whether a place of the scene (m) is inside the drawn field: there a lamp's pool is on the ground, not in its point. */
  get box(): THREE.Vector4 {
    return this.uniforms.nightLampBox.value;
  }

  /**
   * Once a frame: the share of the lights on, the place looked at (m east and north of the scene's origin, and up).
   * The field is drawn again when its lamps changed or the place has left its middle; the floodlights are the nearest
   * to the place.
   */
  update(renderer: THREE.WebGLRenderer, on: number, look: readonly [number, number, number]): void {
    const box = this.uniforms.nightLampBox.value;
    box.w = on;
    if (on <= 0) return;
    if (!this.floodsAt || Math.hypot(look[0] - this.floodsAt[0], look[1] - this.floodsAt[1], look[2] - this.floodsAt[2]) > 100) {
      this.floodsAt = [look[0], look[1], look[2]];
      const near = this.floodsAll
        .map((f) => ({ f, d: Math.hypot(f.at[0]! - look[0], f.at[1]! - look[1], f.at[2]! - look[2]) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_FLOODS);
      near.forEach(({ f }, i) => {
        const ax = new THREE.Vector3(f.toward[0]! - f.at[0]!, f.toward[1]! - f.at[1]!, f.toward[2]! - f.at[2]!).normalize();
        this.uniforms.nightFloodAt.value[i]!.set(f.at[0]!, f.at[1]!, f.at[2]!, f.cd * this.unit);
        this.uniforms.nightFloodAxis.value[i]!.set(ax.x, ax.y, ax.z, 1 / (f.beamRad * f.beamRad));
        this.uniforms.nightFloodTint.value[i]!.set(f.tint[0]!, f.tint[1]!, f.tint[2]!);
      });
      this.uniforms.nightFloodCount.value = near.length;
      // The sphere round the summed fixtures and their reach: a city's walls far from a bridge do not walk the list.
      const mid = new THREE.Vector3();
      for (const { f } of near) mid.add(new THREE.Vector3(f.at[0]!, f.at[1]!, f.at[2]!));
      if (near.length) mid.divideScalar(near.length);
      const radius = near.reduce((r, { f }) => Math.max(r, mid.distanceTo(new THREE.Vector3(f.at[0]!, f.at[1]!, f.at[2]!))), 0) + FLOOD_REACH_M;
      this.uniforms.nightFloodBound.value.set(mid.x, mid.y, mid.z, near.length ? radius : -1);
    }
    const moved = !this.centre || Math.max(Math.abs(look[0] - this.centre[0]), Math.abs(look[1] - this.centre[1])) > LAMP_FIELD_MOVE * LAMP_FIELD_M;
    if (!this.dirty && !moved) return;
    if (moved) this.centre = [look[0], look[1]];
    this.dirty = false;
    this.draw(renderer);
  }

  private draw(renderer: THREE.WebGLRenderer): void {
    const [cx, cy] = this.centre!;
    const half = LAMP_FIELD_M / 2, all: FieldLamp[] = [];
    for (const lamps of this.sets.values())
      for (const l of lamps) if (Math.abs(l.at[0] - cx) < half + 100 && Math.abs(l.at[1] - cy) < half + 100 && l.heightM > 0.5) all.push(l);
    const lamp = new Float32Array(all.length * 4), light = new Float32Array(all.length * 4);
    all.forEach((l, i) => {
      lamp.set([l.at[0], l.at[1], l.at[2] - l.heightM, l.heightM], i * 4);
      light.set([l.tint[0]!, l.tint[1]!, l.tint[2]!, (l.fluxLm / Math.PI) * this.unit], i * 4);
    });
    if (this.mesh) (this.scene.remove(this.mesh), this.mesh.geometry.dispose());
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setAttribute("lamp", new THREE.InstancedBufferAttribute(lamp, 4));
    g.setAttribute("light", new THREE.InstancedBufferAttribute(light, 4));
    g.instanceCount = all.length;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    (this.material.uniforms.fieldBox!.value as THREE.Vector3).set(cx, cy, 1 / LAMP_FIELD_M);
    const before = { target: renderer.getRenderTarget(), shadows: renderer.shadowMap.autoUpdate, due: renderer.shadowMap.needsUpdate, clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
    try {
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      if (all.length) renderer.render(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(before.target);
      renderer.setClearColor(before.clear, before.alpha);
      renderer.shadowMap.autoUpdate = before.shadows;
      renderer.shadowMap.needsUpdate = before.due;
    }
    // Where the lamps are known: each texel of the cover whose middle is in a read box.
    const px = this.cover.image.data as Uint8Array;
    px.fill(0);
    for (const [w, s, e, n] of this.read.values()) {
      const i0 = Math.max(0, Math.ceil(((w - cx) / LAMP_FIELD_M + 0.5) * COVER_PX - 0.5)), i1 = Math.min(COVER_PX - 1, Math.floor(((e - cx) / LAMP_FIELD_M + 0.5) * COVER_PX - 0.5));
      const j0 = Math.max(0, Math.ceil(((s - cy) / LAMP_FIELD_M + 0.5) * COVER_PX - 0.5)), j1 = Math.min(COVER_PX - 1, Math.floor(((n - cy) / LAMP_FIELD_M + 0.5) * COVER_PX - 0.5));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) px[j * COVER_PX + i] = 255;
    }
    this.cover.needsUpdate = true;
    this.uniforms.nightLampBox.value.set(cx, cy, 1 / LAMP_FIELD_M, this.uniforms.nightLampBox.value.w);
    this.drawnLamps = all.length;
    this.brightestLux = all.reduce((m, l) => Math.max(m, lampPool(l.fluxLm, l.heightM, 0)), 0);
  }

  stats(): Record<string, unknown> {
    return {
      pools: `each lamp's pool on the plane under it (a downward Lambertian emitter of its flux), in one picture of ${LAMP_FIELD_M} m at ${Math.round((LAMP_FIELD_M / this.target.width) * 10) / 10} m a texel round the place looked at; no shadow (synthetic: the distribution)`,
      lampsInField: this.drawnLamps,
      brightestPoolLux: Math.round(this.brightestLux * 10) / 10,
      floodlights: { held: this.floodsAll.length, summed: this.uniforms.nightFloodCount.value, rule: "geo-core suspension-bridge.ts towerFloods (synthetic: each fixture's place, aim and beam)" },
    };
  }

  dispose(): void {
    this.target.dispose();
    this.cover.dispose();
    this.material.dispose();
    this.mesh?.geometry.dispose();
  }
}

const FLOOD_GLSL = /* glsl */ `
uniform vec4 nightFloodAt[${MAX_FLOODS}];
uniform vec4 nightFloodAxis[${MAX_FLOODS}];
uniform vec3 nightFloodTint[${MAX_FLOODS}];
uniform int nightFloodCount;
uniform vec4 nightFloodBound;
vec3 nightFloodLight(vec3 p, vec3 n) {
  vec3 sum = vec3(0.0);
  vec3 off = p - nightFloodBound.xyz;
  if (dot(off, off) > nightFloodBound.w * nightFloodBound.w || nightFloodBound.w < 0.0) return sum;
  for (int i = 0; i < ${MAX_FLOODS}; i++) {
    if (i >= nightFloodCount) break;
    vec3 to = p - nightFloodAt[i].xyz;
    float d2 = dot(to, to);
    if (d2 > ${(FLOOD_REACH_M * FLOOD_REACH_M).toFixed(1)} || d2 < 0.25) continue;
    vec3 l = to * inversesqrt(d2);
    float c = dot(l, nightFloodAxis[i].xyz);
    if (c <= 0.0) continue;
    float off = acos(min(c, 1.0));
    sum += nightFloodTint[i] * (nightFloodAt[i].w * exp(-off * off * nightFloodAxis[i].w) / d2 * max(0.0, dot(n, -l)));
  }
  return sum;
}`;

const LAMP_GLSL = /* glsl */ `
uniform sampler2D nightLampField;
uniform vec4 nightLampBox;
varying vec3 vNightWorld;
vec3 nightLampLight(vec3 p, vec3 n, bool underDeck) {
  if (nightLampBox.w <= 0.0) return vec3(0.0);
  vec2 uv = (p.xy - nightLampBox.xy) * nightLampBox.z + 0.5;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return vec3(0.0);
  vec4 f = texture2D(nightLampField, uv);
  float e = dot(f.rgb, vec3(0.2126, 0.7152, 0.0722));
  if (e <= 1e-9) return vec3(0.0);
  float over = p.z - f.a / e;
  // A bridge's steel under its roadway is in the roadway's own shadow.
  if (underDeck && over < -0.5) return vec3(0.0);
  float k = over > 0.0 ? 1.0 - smoothstep(${LAMP_OVER_FULL_M.toFixed(1)}, ${LAMP_OVER_NONE_M.toFixed(1)}, over) : 1.0 / ((1.0 - over / ${LAMP_UNDER_M.toFixed(1)}) * (1.0 - over / ${LAMP_UNDER_M.toFixed(1)}));
  // A wall or a leaf at the plane takes a share; under the plane only what faces up does (a pier's face under a
  // roadway is in the roadway's shadow, the water beside it is not).
  float wall = ${LAMP_WALL_SHARE.toFixed(2)} * (1.0 - smoothstep(0.0, ${LAMP_WALL_UNDER_M.toFixed(1)}, -over));
  return f.rgb * (k * mix(wall, 1.0, clamp(n.z, 0.0, 1.0)) * nightLampBox.w);
}`;

/**
 * A lit material (three's standard one) that takes the night's fixtures: the lamps' field, and with `floods` the
 * floodlights. Their light is added to the material's direct diffuse light after the scene's own lights. Chained after
 * what the material already does.
 */
export function nightLit<M extends THREE.Material>(m: M, u: NightFixtureUniforms, opts: { floods?: boolean; underDeck?: boolean } = {}): M {
  if (m.userData.nightLit) return m;
  m.userData.nightLit = true;
  const before = m.onBeforeCompile.bind(m);
  const cacheKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${cacheKey()}|night-fixtures${opts.floods ? "|floods" : ""}${opts.underDeck ? "|under-deck" : ""}`;
  m.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    if (!shader.vertexShader.includes("#include <project_vertex>") || !shader.fragmentShader.includes("#include <lights_fragment_end>")) return;
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `varying vec3 vNightWorld;\n${shader.vertexShader}`.replace(
      "#include <project_vertex>",
      "#include <project_vertex>\n{ vec4 nightAt = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nnightAt = instanceMatrix * nightAt;\n#endif\nvNightWorld = (modelMatrix * nightAt).xyz * 0.001; }",
    );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${LAMP_GLSL}\n${opts.floods ? FLOOD_GLSL : ""}`)
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
{
  vec3 nightN = inverseTransformDirection(normal, viewMatrix);
  vec3 nightE = nightLampLight(vNightWorld, nightN${opts.underDeck ? ", true" : ", false"});
  ${opts.floods ? "if (nightLampBox.w > 0.0) nightE += nightFloodLight(vNightWorld, nightN) * nightLampBox.w;" : ""}
  reflectedLight.directDiffuse += nightE * BRDF_Lambert(material.diffuseColor);
}`,
      );
  };
  return m;
}
