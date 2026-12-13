/**
 * THE MATRIX'S CLOUDS, DRAWN (docs/worlds-and-runs.md § the sky: clouds). 3d-core cloud-volume.ts says where the cloud
 * is (one density function over baked noise); this file marches it on the GPU and lights it.
 *
 * - **A picture half the view's side, a quarter of it marched each frame.** The clouds' picture is `CLOUD_SCALE`
 *   times smaller than the view. Each frame one pixel of every 2 × 2 of it is marched (into a picture half its side:
 *   a sixteenth of the view's pixels), and the other three are the last frames' picture carried to where the camera
 *   now looks (by direction: the clouds are far). A pixel the last picture did not hold (the view turned onto it, the
 *   scene changed) takes the marched picture's nearest value until its turn comes. A marched pixel is also mixed with
 *   what the picture held: each frame's ray starts at another offset, so the grain of one frame averages out.
 * - **A ray stops where the ground is** (`depth`). Where the terrain stands as high as a cloud's base, the terrain
 *   is drawn first into a small picture of its distance, and a ray marches no further than it: a peak through a
 *   layer hides the cloud behind it and wears the cloud in front of it.
 * - **Drawn after the ground, tested against its depth.** The picture holds the clouds' light, their share of the
 *   pixel and their distance (the share's mean along the ray). The view lays it over itself after everything opaque,
 *   at that distance's depth: a tree, a tower or a ridge nearer than the cloud covers it.
 * - **The light.** At each step the beam (the sun's, or the moon's) has crossed the cloud toward the light: the first
 *   `LOCAL_M` by one sample, the rest read from the layer's light map (`bakeLight`: the optical depth toward the light
 *   from four heights of the layer over the whole weather period, drawn again when the light has turned), and the
 *   other layer's column. What arrives is scattered toward the eye by a forward lobe whose higher orders are wider
 *   and less shadowed (Wrenninge, Kulla and Lundqvist 2013, "Oz: the great and volumetric"). The sky's light comes
 *   from above, less where there is cloud overhead; the ground's (and at night the city's) from below.
 * - **Steps where the cloud is.** A step where the weather map has no cloud is one lookup and twice as long; a ray
 *   ends when it lets under a hundredth through.
 * - **The air in front.** A cloud's share of the pixel falls with its distance along the haze (`cloudFadeM`).
 * - **Its shadow.** Every lit material of the ground (./cityLight `sunHaze`) reads each layer's column of optical depth
 *   (cloud-volume.ts `bakeColumn`) where the beam to the fragment crosses the layer, and cuts the beam by it.
 */
import * as THREE from "three";
import { CLOUD_GLSL, COLUMN_N, SHAPE_N, WEATHER_N, WEATHER_PERIOD_M, bakeColumn, bakeShape, bakeWeather, calibrate, coveredShare, type CloudNoise, type CloudScene, type CloudVolume } from "@commandagi/3d-core/cloud-volume";
import { screenTriangle, skyFromClip } from "./skyDome";

/** The first stretch toward the light is one sample of the cloud (m); past it the light map says what the beam crossed. */
const LOCAL_M = 140;
/** The light map: its side (texels over one weather period), its steps toward the light, and how far it follows the beam (m). */
const LIGHT_N = 512;
const LIGHT_STEPS = 20;
const LIGHT_REACH_M = 14_000;
/** The light maps are drawn again when the light has turned this far (the cosine of half a degree). */
const LIGHT_TURN_COS = Math.cos((0.5 * Math.PI) / 180);
/** A ray is marched no further through a layer than this (m): past it the cloud is haze. */
const MARCH_REACH_M = 60_000;
/** The view's side over the clouds' picture's, at the full quality step (./qualitySteps gives a slower device a smaller picture). */
export const CLOUD_SCALE = 2;
/** The order in which the four pixels of a 2 × 2 are marched. */
const SLOTS: ReadonlyArray<readonly [number, number]> = [[0, 0], [1, 1], [1, 0], [0, 1]];
/** The share of a newly marched value in a pixel that already held one. */
const FRESH_SHARE = 0.3;
/** The eye moved this far in one frame (m): the picture is not carried over. */
const JUMP_M = 400;

const VERTEX = /* glsl */ `
uniform mat4 skyFromClip;
uniform vec2 cloudSub;
varying vec3 vSkyDir;
void main() {
  vec4 d = skyFromClip * vec4(position.xy + cloudSub, 1.0, 1.0);
  vSkyDir = d.xyz / d.w;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const MARCH = /* glsl */ `
#include <common>
${CLOUD_GLSL}
uniform vec3 cloudEye;
uniform vec4 cloudA[2];
uniform vec4 cloudB[2];
uniform int cloudCount;
uniform vec4 cloudCirrus;
uniform vec3 cloudSun;
uniform vec3 cloudBeam;
uniform vec3 cloudSkyLight;
uniform vec3 cloudGroundLight;
uniform float cloudFadeM;
uniform vec2 cloudDrift;
uniform float cloudSteps;
uniform float cloudFrame;
uniform sampler2D cloudColumns;
uniform sampler2D cloudLightLow;
uniform sampler2D cloudLightMid;
uniform sampler2D cloudDepth;
uniform vec3 cloudDepthOn;
varying vec3 vSkyDir;
const float EARTH_R = 6360000.0;
const float REACH = ${MARCH_REACH_M.toFixed(1)};

float hg(float c, float g) { float k = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (4.0 * PI * k * sqrt(k)); }
// The height above sea level a distance t along the ray (the Earth's curve lifts a level ray).
float altAt(float t, float dz) { return cloudEye.z + t * dz + t * t * (1.0 - dz * dz) / (2.0 * EARTH_R); }
// Where the ray is at height H: the two distances (the lower first), or (1, -1) when it never is.
vec2 shellT(float H, float dz) {
  float a = (1.0 - dz * dz) / (2.0 * EARTH_R), c = cloudEye.z - H;
  if (a < 1e-10) return abs(dz) < 1e-6 ? vec2(1.0, -1.0) : vec2(-c / dz);
  float disc = dz * dz - 4.0 * a * c;
  if (disc < 0.0) return vec2(1.0, -1.0);
  float q = -0.5 * (dz + (dz >= 0.0 ? 1.0 : -1.0) * sqrt(disc));
  float t0 = q / a, t1 = abs(q) > 1e-9 ? c / q : t0;
  return vec2(min(t0, t1), max(t0, t1));
}
// A pixel's own offset along its ray, another each frame (interleaved gradient noise: no clumps, and the frames'
// offsets fill the step between them), so the picture gathered over frames has no grain.
float grain(vec2 p) { return fract(52.9829189 * fract(dot(p + 5.588238 * cloudFrame, vec2(0.06711056, 0.00583715)))); }

// The other layers' share of the beam at a point, from their columns (the sun's line to each layer's middle).
float otherShadow(vec3 p, int self) {
  float tau = 0.0;
  vec2 k = cloudSun.xy / max(cloudSun.z, 0.06);
  for (int i = 0; i < 2; i++) {
    if (i >= cloudCount || i == self) continue;
    float mid = cloudA[i].x + 0.5 * cloudA[i].y;
    if (mid < p.z) continue;
    vec2 c = textureLod(cloudColumns, (p.xy + k * (mid - p.z)) / CLOUD_WEATHER_M, 0.0).rg;
    tau += i == 0 ? c.r : c.g;
  }
  return exp(-tau / max(cloudSun.z, 0.12));
}

// What the beam has crossed of its own layer to reach a point: the light map's four heights, the two round the point.
float lightTau(int i, vec3 p) {
  float h = (p.z - cloudA[i].x) / cloudA[i].y;
  if (h >= 1.0 || h <= 0.0) return 0.0;
  vec2 uv = p.xy / CLOUD_WEATHER_M;
  vec4 m = i == 0 ? textureLod(cloudLightLow, uv, 0.0) : textureLod(cloudLightMid, uv, 0.0);
  float f = clamp(h * 4.0 - 0.5, 0.0, 3.0);
  float lo = f < 1.0 ? m.r : f < 2.0 ? m.g : m.b, hi = f < 1.0 ? m.g : f < 2.0 ? m.b : m.a;
  return mix(lo, hi, fract(min(f, 2.9999)));
}

void marchVolume(int i, vec3 d, float t0, float t1, float jitter, inout float T, inout vec3 col, inout float alpha, inout float dist) {
  t0 = max(t0, 0.0);
  t1 = min(t1, REACH);
  if (t1 <= t0 || T < 0.01) return;
  vec4 a = cloudA[i], b = cloudB[i];
  float cosT = dot(d, cloudSun);
  // A step is a twentieth of the layer's depth near the eye and 1.2 % of the distance dist off, as a pixel's footprint grows.
  float dtMin = a.y * 0.05;
  float dt = max(dtMin, t0 * 0.012);
  float t = t0 + dt * jitter;
  float fine = 0.0;
  for (int s = 0; s < 160; s++) {
    if (fine >= cloudSteps || t >= t1 || T < 0.01) break;
    vec3 p = vec3(cloudEye.xy + cloudDrift + d.xy * t, altAt(t, d.z));
    float cp = cloudCover(p, a, b);
    if (cp <= 0.0) {
      // No cloud here by the weather map: one lookup, and a step twice as long.
      t += 2.0 * dt;
      dt = max(dtMin, t * 0.012);
      continue;
    }
    fine += 1.0;
    // The fine cells are under a step where the steps are long: there the cloud is its billows alone.
    float dens = cloudDensityAt(p, a, b, cp, dt < 4.0 * dtMin);
    if (dens > 0.0) {
      float h = clamp((p.z - a.x) / a.y, 0.0, 1.0);
      // Toward the light: the first stretch by one sample, the rest from the layer's light map.
      float tauS = cloudDensity(p + cloudSun * ${(0.5 * LOCAL_M).toFixed(1)}, a, b, false) * ${LOCAL_M.toFixed(1)} + lightTau(i, p + cloudSun * ${LOCAL_M.toFixed(1)});
      float lit = otherShadow(p, i);
      // Orders of scattering as octaves: each wider, brighter in the dark, and half as strong.
      float sun = 0.0, ea = 1.0, eb = 1.0, ec = 1.0;
      for (int k = 0; k < 4; k++) {
        sun += ea * exp(-tauS * eb) * mix(hg(cosT, 0.8 * ec), hg(cosT, -0.3 * ec), 0.25);
        ea *= 0.55; eb *= 0.45; ec *= 0.5;
      }
      float overhead = exp(-2.2 * (dens / a.w) * (1.0 - h));
      // The sky from above, less under cloud; a tenth of it from the sky's rim round the horizon, which a base sees too.
      vec3 S = cloudBeam * sun * lit + cloudSkyLight * ((0.4 + 0.6 * h) * overhead + 0.1) / PI + cloudGroundLight * (1.0 - 0.7 * h) / PI;
      float keep = exp(-dens * dt);
      float w = T * (1.0 - keep) * exp(-t / cloudFadeM);
      col += S * w;
      alpha += w;
      dist += w * t;
      T *= keep;
    }
    t += dt;
    dt = max(dtMin, t * 0.012);
  }
}

void cirrus(vec3 d, float tMax, bool up, inout float T, inout vec3 col, inout float alpha, inout float dist) {
  if (cloudCirrus.w < 0.5) return;
  vec2 r = shellT(cloudCirrus.x, d.z);
  float t = up ? r.y : r.x;
  if (r.x > r.y || t <= 0.0 || t > 400000.0 || t > tMax) return;
  vec2 p = cloudEye.xy + cloudDrift + d.xy * t;
  vec4 w = textureLod(cloudWeather, p * 0.5 / CLOUD_WEATHER_M, 0.0);
  float c = clamp((w.a - cloudCirrus.y) / 0.3, 0.0, 1.0);
  float tau = cloudCirrus.z * c * c * (0.4 + 0.6 * w.g);
  if (tau <= 0.0) return;
  float slope = abs(d.z + t * (1.0 - d.z * d.z) / EARTH_R);
  float a = 1.0 - exp(-tau / max(slope, 0.05));
  float cosT = dot(d, cloudSun);
  vec3 S = cloudBeam * mix(hg(cosT, 0.75), hg(cosT, 0.0), 0.5) * 2.0 + cloudSkyLight / PI * 0.5;
  float wgt = T * a * exp(-t / (2.5 * cloudFadeM));
  col += S * wgt;
  alpha += wgt;
  dist += wgt * min(t, REACH);
  T *= 1.0 - a;
}

// A layer's stretch of the ray going down through it (from its top, or the eye, to its base) and going up through it.
void layerSpans(int i, float dz, bool grounded, out vec2 down, out vec2 up) {
  down = vec2(1.0, -1.0);
  up = vec2(1.0, -1.0);
  vec2 top = shellT(cloudA[i].x + cloudA[i].y, dz);
  if (top.x > top.y) return;
  vec2 base = shellT(cloudA[i].x, dz);
  if (base.x > base.y) {
    // A ray that never reaches the base is one stretch.
    if (dz < 0.0) down = top; else up = top;
    return;
  }
  down = vec2(top.x, min(top.y, base.x));
  if (!grounded) up = vec2(max(base.y, top.x), top.y);
}

#ifdef CLOUD_PICTURE
layout(location = 1) out highp vec4 cloudFar;
#endif

void main() {
  vec3 d = normalize(vSkyDir);
  float T = 1.0, alpha = 0.0, dist = 0.0;
  vec3 col = vec3(0.0);
  float jitter = grain(gl_FragCoord.xy);
  // The ray ends at the terrain, where its distance is drawn (0: no terrain there).
  float tMax = 1e9;
  #ifdef CLOUD_PICTURE
  if (cloudDepthOn.z > 0.5) {
    float g = textureLod(cloudDepth, gl_FragCoord.xy * cloudDepthOn.xy, 0.0).r;
    if (g > 0.0) tMax = g;
  }
  #endif
  // The ray's lowest point: under the sea's level it meets the ground first, and nothing past that is seen.
  float a = (1.0 - d.z * d.z) / (2.0 * EARTH_R);
  bool grounded = d.z < 0.0 && cloudEye.z - d.z * d.z / (4.0 * max(a, 1e-12)) < 0.0;
  vec2 dn0, up0, dn1, up1;
  layerSpans(0, d.z, grounded, dn0, up0);
  layerSpans(1, d.z, grounded, dn1, up1);
  // Along the ray: down through the sheet, the mid layer and the low one; then up through the low one, the mid one and the sheet.
  bool overSheet = cloudEye.z > cloudCirrus.x;
  if (overSheet) cirrus(d, tMax, false, T, col, alpha, dist);
  if (cloudCount > 1) marchVolume(1, d, dn1.x, min(dn1.y, tMax), jitter, T, col, alpha, dist);
  if (cloudCount > 0) marchVolume(0, d, dn0.x, min(dn0.y, tMax), jitter, T, col, alpha, dist);
  if (cloudCount > 0) marchVolume(0, d, up0.x, min(up0.y, tMax), jitter, T, col, alpha, dist);
  if (cloudCount > 1) marchVolume(1, d, up1.x, min(up1.y, tMax), jitter, T, col, alpha, dist);
  if (!overSheet && !grounded) cirrus(d, tMax, true, T, col, alpha, dist);
  #ifdef CLOUD_PICTURE
  // Into the clouds' own picture: the light and the share as they are, and the share's mean distance.
  gl_FragColor = vec4(col, alpha);
  cloudFar = vec4(alpha > 1e-5 ? dist / alpha : 0.0, 0.0, 0.0, 1.0);
  #else
  if (alpha <= 0.0005) discard;
  gl_FragColor = vec4(col / alpha, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #endif
}`;

/** A layer's light map: the optical depth toward the light from four heights of the layer, over one weather period. */
const LIGHT_BAKE = /* glsl */ `
#include <common>
${CLOUD_GLSL}
uniform vec4 bakeA;
uniform vec4 bakeB;
uniform vec3 cloudSun;
varying vec2 vUv;
void main() {
  vec4 tau = vec4(0.0);
  vec3 s = normalize(vec3(cloudSun.xy, max(cloudSun.z, 0.03)));
  for (int k = 0; k < 4; k++) {
    vec3 p = vec3(vUv * CLOUD_WEATHER_M, bakeA.x + (float(k) + 0.5) * 0.25 * bakeA.y);
    // To the layer's top along the light's line, no further than the reach.
    float len = min(${LIGHT_REACH_M.toFixed(1)}, (bakeA.x + bakeA.y - p.z) / s.z);
    float ds = len / ${LIGHT_STEPS.toFixed(1)}, sum = 0.0;
    for (int j = 0; j < ${LIGHT_STEPS}; j++) sum += cloudDensity(p + s * (ds * (float(j) + 0.5)), bakeA, bakeB, false);
    tau[k] = sum * ds;
  }
  gl_FragColor = tau;
}`;
const UV_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** The terrain's distance from the eye (m), for the rays to stop at. */
const DEPTH_VERTEX = /* glsl */ `
varying float vFar;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vFar = length(mv.xyz) * 0.001;
  gl_Position = projectionMatrix * mv;
}`;
const DEPTH_FRAGMENT = /* glsl */ `
varying float vFar;
void main() {
  gl_FragColor = vec4(vFar, 0.0, 0.0, 1.0);
}`;

/**
 * The picture's next state: of every 2 × 2 pixels the frame's one is the marched value, and the others are the last
 * picture where the camera now looks; what the last picture did not hold is the marched picture's nearest.
 */
const RESOLVE = /* glsl */ `
uniform sampler2D marchLight;
uniform sampler2D marchFar;
uniform sampler2D heldLight;
uniform sampler2D heldFar;
uniform mat4 heldClipFromSky;
uniform vec3 resolveSlot;
varying vec3 vSkyDir;
varying vec2 vUv;
layout(location = 1) out highp vec4 cloudFar;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  bool fresh = (px.x & 1) == int(resolveSlot.x) && (px.y & 1) == int(resolveSlot.y);
  vec4 light = fresh ? texelFetch(marchLight, px >> 1, 0) : textureLod(marchLight, vUv, 0.0);
  float dist = fresh ? texelFetch(marchFar, px >> 1, 0).r : textureLod(marchFar, vUv, 0.0).r;
  vec4 clip = heldClipFromSky * vec4(normalize(vSkyDir), 0.0);
  vec2 at = clip.xy / max(clip.w, 1e-6);
  if (resolveSlot.z > 0.5 && clip.w > 0.0 && abs(at.x) < 1.0 && abs(at.y) < 1.0) {
    vec2 uv = at * 0.5 + 0.5;
    vec4 held = textureLod(heldLight, uv, 0.0);
    float heldAt = textureLod(heldFar, uv, 0.0).r;
    float k = fresh ? ${FRESH_SHARE.toFixed(2)} : 0.0;
    // The distance is the nearer picture's where one of them holds no cloud.
    dist = held.a < 1e-4 ? dist : light.a < 1e-4 ? heldAt : mix(heldAt, dist, k);
    light = mix(held, light, k);
  }
  gl_FragColor = light;
  cloudFar = vec4(dist, 0.0, 0.0, 1.0);
}`;
const RESOLVE_VERTEX = /* glsl */ `
uniform mat4 skyFromClip;
varying vec3 vSkyDir;
varying vec2 vUv;
void main() {
  vec4 d = skyFromClip * vec4(position.xy, 1.0, 1.0);
  vSkyDir = d.xyz / d.w;
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** The clouds' picture laid over the view at the clouds' distance: its light over its share, developed as the view is. */
const COMPOSITE_VERTEX = /* glsl */ `
uniform mat4 skyFromClip;
varying vec2 vCloudUv;
varying vec3 vSkyDir;
void main() {
  vCloudUv = position.xy * 0.5 + 0.5;
  vec4 d = skyFromClip * vec4(position.xy, 1.0, 1.0);
  vSkyDir = d.xyz / d.w;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const COMPOSITE_FRAGMENT = /* glsl */ `
uniform sampler2D cloudMap;
uniform sampler2D cloudFarMap;
uniform vec3 cloudForward;
uniform vec2 cloudClip;
varying vec2 vCloudUv;
varying vec3 vSkyDir;
void main() {
  vec4 c = texture2D(cloudMap, vCloudUv);
  if (c.a <= 0.0005) discard;
  // The cloud's depth: its distance along the ray (m) as the camera's depth (the scene is in mm).
  float along = max(1.0, texture2D(cloudFarMap, vCloudUv).r * 1000.0 * dot(normalize(vSkyDir), cloudForward));
  gl_FragDepth = clamp(0.5 * (-cloudClip.x + cloudClip.y / along) + 0.5, 0.0, 0.9999999);
  gl_FragColor = vec4(c.rgb / c.a, c.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** What the ground's materials read to cut the beam under a cloud (./cityLight `sunHaze`). */
export interface CloudShadowUniforms {
  cloudColumns: { value: THREE.Texture };
  /** The low and the mid layers' middle heights (m), the beam's slant (1 / the light's height in the sky, held), and 1 when clouds are drawn. */
  cloudShadowA: { value: THREE.Vector4 };
  /** Toward the light (ENU). */
  cloudShadowSun: { value: THREE.Vector3 };
  /** The clouds' drift (m east, north) and the height of the scene's origin above sea level (m). */
  cloudShadowB: { value: THREE.Vector3 };
}

export interface CloudLight {
  /** Toward the light (ENU) and its beam at the clouds (irradiance, the scene's unit). */
  dir: readonly number[];
  beam: readonly number[];
  /** The sky's and the ground's light on a level plane at the clouds (irradiance, the scene's unit). */
  sky: readonly number[];
  ground: readonly number[];
  /** The distance over which a cloud fades into the air in front of it (m). */
  fadeM: number;
}

export class CloudPass {
  /** The clouds over the view: drawn after the ground, tested against its depth. */
  readonly mesh: THREE.Mesh;
  readonly shadow: CloudShadowUniforms;
  private readonly shape = new THREE.Data3DTexture(new Uint8Array(SHAPE_N ** 3 * 4), SHAPE_N, SHAPE_N, SHAPE_N);
  private readonly weather: THREE.DataTexture;
  private readonly columns = new THREE.DataTexture(new Uint16Array(COLUMN_N * COLUMN_N * 4), COLUMN_N, COLUMN_N, THREE.RGBAFormat, THREE.HalfFloatType);
  private readonly noise: CloudNoise;
  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly triangle = screenTriangle();
  private readonly flat = new THREE.Camera();
  private readonly marchMaterial: THREE.ShaderMaterial;
  private readonly probeMaterial: THREE.ShaderMaterial;
  private readonly resolveMaterial: THREE.ShaderMaterial;
  private readonly compositeMaterial: THREE.ShaderMaterial;
  private readonly bakeMaterial: THREE.ShaderMaterial;
  private readonly depthMaterial: THREE.ShaderMaterial;
  private readonly marchScene = new THREE.Scene();
  private readonly resolveScene = new THREE.Scene();
  private readonly bakeScene = new THREE.Scene();
  private readonly depthScene = new THREE.Scene();
  /** The frame's marched quarter, the picture (two, drawn in turn), each layer's light map, and the terrain's distance. */
  private readonly marched = this.pictureTarget();
  private readonly held = [this.pictureTarget(), this.pictureTarget()];
  private readonly lightMaps = [0, 1].map(() => new THREE.WebGLRenderTarget(LIGHT_N, LIGHT_N, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, colorSpace: THREE.NoColorSpace }));
  private readonly depth = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  /** The view's side over the picture's now, and whether the clouds are marched at all (the quality step's). */
  private pictureScale = CLOUD_SCALE;
  private marched_ = true;
  private turn = 0;
  private frameIndex = 0;
  /** Whether the picture holds the last frames' clouds for this scene (no: the next frame starts it from the marched quarter). */
  private carried = false;
  private readonly heldSkyFromClip = new THREE.Matrix4();
  private readonly lastEye = new THREE.Vector3(Number.NaN, 0, 0);
  /** The light the light maps were drawn for (none: they are due). */
  private bakedSun: THREE.Vector3 | null = null;
  private depthDrawn = false;
  private baked = 0;
  private scene: CloudScene = { volumes: [], cirrus: null };
  /** The scene asked for while the noise bakes, placed when it is done. */
  private columnsOf: { volumes: CloudVolume[]; columns: Float32Array[]; covered: number[] } = { volumes: [], columns: [], covered: [] };
  private pending: CloudScene | null = null;

  private pictureTarget(): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(4, 4, { count: 2, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.NoColorSpace });
  }

  constructor(steps: number) {
    this.noise = { shape: this.shape.image.data as Uint8Array, weather: bakeWeather() };
    Object.assign(this.shape, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, wrapR: THREE.RepeatWrapping, unpackAlignment: 1, colorSpace: THREE.NoColorSpace });
    this.weather = new THREE.DataTexture(this.noise.weather, WEATHER_N, WEATHER_N, THREE.RGBAFormat, THREE.UnsignedByteType);
    for (const t of [this.weather, this.columns]) Object.assign(t, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, colorSpace: THREE.NoColorSpace });
    this.weather.needsUpdate = true;
    this.columns.needsUpdate = true;
    this.shadow = {
      cloudColumns: { value: this.columns },
      cloudShadowA: { value: new THREE.Vector4(0, 0, 1, 0) },
      cloudShadowSun: { value: new THREE.Vector3(0, 0, 1) },
      cloudShadowB: { value: new THREE.Vector3() },
    };
    this.uniforms = {
      skyFromClip: { value: new THREE.Matrix4() },
      cloudSub: { value: new THREE.Vector2() },
      cloudShape: { value: this.shape },
      cloudWeather: { value: this.weather },
      cloudColumns: { value: this.columns },
      cloudLightLow: { value: this.lightMaps[0]!.texture },
      cloudLightMid: { value: this.lightMaps[1]!.texture },
      cloudDepth: { value: this.depth.texture },
      cloudDepthOn: { value: new THREE.Vector3(1, 1, 0) },
      cloudEye: { value: new THREE.Vector3() },
      cloudA: { value: [new THREE.Vector4(), new THREE.Vector4()] },
      cloudB: { value: [new THREE.Vector4(1, 1, 0, 1), new THREE.Vector4(1, 1, 0, 1)] },
      cloudCount: { value: 0 },
      cloudCirrus: { value: new THREE.Vector4() },
      cloudSun: { value: new THREE.Vector3(0, 0, 1) },
      cloudBeam: { value: new THREE.Vector3() },
      cloudSkyLight: { value: new THREE.Vector3() },
      cloudGroundLight: { value: new THREE.Vector3() },
      cloudFadeM: { value: 40_000 },
      cloudDrift: { value: new THREE.Vector2() },
      cloudSteps: { value: steps },
      cloudFrame: { value: 0 },
    };
    const off = { depthTest: false, depthWrite: false } as const;
    this.marchMaterial = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: MARCH, defines: { CLOUD_PICTURE: 1 }, blending: THREE.NoBlending, toneMapped: false, ...off });
    // The probe's march blends over the probe's sky; it carries nothing over and stops at no terrain.
    this.probeMaterial = new THREE.ShaderMaterial({
      uniforms: { ...this.uniforms, cloudSub: { value: new THREE.Vector2() }, cloudFrame: { value: 0 } },
      vertexShader: VERTEX,
      fragmentShader: MARCH,
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      toneMapped: true,
      ...off,
    });
    this.resolveMaterial = new THREE.ShaderMaterial({
      uniforms: {
        skyFromClip: this.uniforms.skyFromClip!,
        marchLight: { value: this.marched.textures[0] },
        marchFar: { value: this.marched.textures[1] },
        heldLight: { value: null },
        heldFar: { value: null },
        heldClipFromSky: { value: new THREE.Matrix4() },
        resolveSlot: { value: new THREE.Vector3() },
      },
      vertexShader: RESOLVE_VERTEX,
      fragmentShader: RESOLVE,
      blending: THREE.NoBlending,
      toneMapped: false,
      ...off,
    });
    this.bakeMaterial = new THREE.ShaderMaterial({
      uniforms: { cloudShape: this.uniforms.cloudShape!, cloudWeather: this.uniforms.cloudWeather!, cloudSun: this.uniforms.cloudSun!, bakeA: { value: new THREE.Vector4() }, bakeB: { value: new THREE.Vector4() } },
      vertexShader: UV_VERTEX,
      fragmentShader: LIGHT_BAKE,
      blending: THREE.NoBlending,
      toneMapped: false,
      ...off,
    });
    this.depthMaterial = new THREE.ShaderMaterial({ vertexShader: DEPTH_VERTEX, fragmentShader: DEPTH_FRAGMENT, side: THREE.DoubleSide, blending: THREE.NoBlending, toneMapped: false });
    this.depthScene.overrideMaterial = this.depthMaterial;
    this.depthScene.matrixWorldAutoUpdate = false;
    for (const [scene, material] of [[this.marchScene, this.marchMaterial], [this.resolveScene, this.resolveMaterial], [this.bakeScene, this.bakeMaterial]] as const) {
      const m = new THREE.Mesh(this.triangle, material);
      m.frustumCulled = false;
      scene.add(m);
    }
    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: { skyFromClip: this.uniforms.skyFromClip!, cloudMap: { value: this.held[0]!.textures[0] }, cloudFarMap: { value: this.held[0]!.textures[1] }, cloudForward: { value: new THREE.Vector3(0, 0, -1) }, cloudClip: { value: new THREE.Vector2(-1, -1) } },
      vertexShader: COMPOSITE_VERTEX,
      fragmentShader: COMPOSITE_FRAGMENT,
      // With the transparent things, after the ground: a cloud nearer than what stands there covers it, a farther one is covered.
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      depthTest: true,
      depthWrite: false,
      toneMapped: true,
    });
    this.mesh = new THREE.Mesh(this.triangle, this.compositeMaterial);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.name = "clouds";
  }

  /**
   * Once a frame, before the view is drawn: the layers' light maps where they are due, the terrain's distance where
   * a ray could meet it (`terrain`: the ground's group, given when the terrain stands as high as a cloud's base), a
   * quarter of the picture marched, and the picture's next state.
   */
  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, terrain: THREE.Object3D | null): void {
    if (!this.mesh.visible) return;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(4, 2 * Math.ceil(size.x / (2 * this.pictureScale))), h = Math.max(4, 2 * Math.ceil(size.y / (2 * this.pictureScale)));
    camera.updateMatrixWorld();
    const eye = this.uniforms.cloudEye!.value as THREE.Vector3;
    if (this.held[0]!.width !== w || this.held[0]!.height !== h) {
      for (const t of this.held) t.setSize(w, h);
      this.marched.setSize(w / 2, h / 2);
      this.depth.setSize(w / 2, h / 2);
      this.carried = false;
    }
    if (!(this.lastEye.distanceTo(eye) < JUMP_M) || !!terrain !== this.depthDrawn) this.carried = false;
    this.lastEye.copy(eye);
    const before = { target: renderer.getRenderTarget(), shadows: renderer.shadowMap.autoUpdate, due: renderer.shadowMap.needsUpdate, clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
    try {
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setClearColor(0x000000, 0);
      this.bakeLight(renderer);
      // The terrain's distance: the ground's group drawn alone by the view's camera (it stays where it is in the scene).
      this.depthDrawn = !!terrain;
      const on = this.uniforms.cloudDepthOn!.value as THREE.Vector3;
      on.set(2 / w, 2 / h, terrain ? 1 : 0);
      if (terrain) {
        this.depthScene.children = [terrain];
        renderer.setRenderTarget(this.depth);
        renderer.clear(true, true, false);
        renderer.render(this.depthScene, camera);
        this.depthScene.children = [];
      }
      // The frame's pixel of every 2 × 2: its place in the quarter is half a quarter-pixel off the quarter's centre.
      const slot = SLOTS[this.frameIndex % 4]!;
      skyFromClip(camera, this.uniforms.skyFromClip!.value as THREE.Matrix4);
      (this.uniforms.cloudSub!.value as THREE.Vector2).set(((slot[0] - 0.5) * 2) / w, ((slot[1] - 0.5) * 2) / h);
      this.uniforms.cloudFrame!.value = this.frameIndex % 64;
      this.marchMaterial.uniformsNeedUpdate = true;
      renderer.setRenderTarget(this.marched);
      renderer.clear(true, false, false);
      renderer.render(this.marchScene, this.flat);
      const from = this.held[this.turn]!, to = this.held[1 - this.turn]!;
      const ru = this.resolveMaterial.uniforms;
      ru.heldLight!.value = from.textures[0];
      ru.heldFar!.value = from.textures[1];
      // The last picture's clip space from a direction: its projection times its rotation undone.
      (ru.heldClipFromSky!.value as THREE.Matrix4).copy(this.heldSkyFromClip).invert();
      (ru.resolveSlot!.value as THREE.Vector3).set(slot[0], slot[1], this.carried ? 1 : 0);
      this.resolveMaterial.uniformsNeedUpdate = true;
      renderer.setRenderTarget(to);
      renderer.render(this.resolveScene, this.flat);
      this.turn = 1 - this.turn;
      this.heldSkyFromClip.copy(this.uniforms.skyFromClip!.value as THREE.Matrix4);
      this.carried = true;
      this.frameIndex++;
      const cu = this.compositeMaterial.uniforms;
      cu.cloudMap!.value = to.textures[0];
      cu.cloudFarMap!.value = to.textures[1];
      camera.getWorldDirection(cu.cloudForward!.value as THREE.Vector3);
      (cu.cloudClip!.value as THREE.Vector2).set(camera.projectionMatrix.elements[10]!, camera.projectionMatrix.elements[14]!);
      this.compositeMaterial.uniformsNeedUpdate = true;
    } finally {
      renderer.setRenderTarget(before.target);
      renderer.setClearColor(before.clear, before.alpha);
      renderer.shadowMap.autoUpdate = before.shadows;
      renderer.shadowMap.needsUpdate = before.due;
    }
  }

  /** Each layer's light map, drawn when the scene is new or the light has turned (`LIGHT_TURN_COS`). */
  private bakeLight(renderer: THREE.WebGLRenderer): void {
    const sun = this.uniforms.cloudSun!.value as THREE.Vector3;
    if (this.bakedSun && this.bakedSun.dot(sun) > LIGHT_TURN_COS) return;
    this.bakedSun = (this.bakedSun ?? new THREE.Vector3()).copy(sun);
    const A = this.uniforms.cloudA!.value as THREE.Vector4[], B = this.uniforms.cloudB!.value as THREE.Vector4[];
    for (let i = 0; i < 2; i++) {
      (this.bakeMaterial.uniforms.bakeA!.value as THREE.Vector4).copy(A[i]!);
      (this.bakeMaterial.uniforms.bakeB!.value as THREE.Vector4).copy(B[i]!);
      this.bakeMaterial.uniformsNeedUpdate = true;
      renderer.setRenderTarget(this.lightMaps[i]!);
      renderer.clear(true, false, false);
      if (i < (this.uniforms.cloudCount!.value as number)) renderer.render(this.bakeScene, this.flat);
    }
  }

  /** What the pass draws, for the viewer's stats. */
  stats(): Record<string, unknown> {
    return {
      marched: this.marched_,
      picture: [this.held[0]!.width, this.held[0]!.height],
      marchedAFrame: [this.marched.width, this.marched.height],
      steps: this.uniforms.cloudSteps!.value,
      terrainDistance: this.depthDrawn ? "drawn: a ray stops at the terrain" : "not drawn: the terrain stands under every cloud's base",
      lightMaps: `${LIGHT_N} × ${LIGHT_N} over ${WEATHER_PERIOD_M / 1000} km, four heights a layer`,
    };
  }

  /** The lowest cloud's base above sea level (m), or Infinity with no volume. */
  get lowestBaseM(): number {
    return Math.min(Infinity, ...this.scene.volumes.map((v) => v.baseM));
  }

  /**
   * The quality step's clouds (./qualitySteps): the view's side over the picture's, and whether they are marched. Not
   * marched, they are not drawn; their shadows on the ground stay (the columns are a texture the ground reads).
   */
  setQuality(scale: number, marched: boolean): void {
    this.pictureScale = Math.max(1, scale);
    this.marched_ = marched;
    this.mesh.visible = marched && (this.scene.volumes.length > 0 || !!this.scene.cirrus);
  }

  /** The steps of a ray through cloud (the GPU budget's). */
  set steps(n: number) {
    this.uniforms.cloudSteps!.value = Math.max(8, Math.min(96, n));
  }

  /** The clouds for another scene (the environment's probe): marched there at its own size, aimed by the camera that draws it. */
  probeMesh(): THREE.Mesh {
    const m = new THREE.Mesh(this.triangle, this.probeMaterial);
    m.frustumCulled = false;
    m.renderOrder = 1;
    m.onBeforeRender = (_r, _s, camera) => {
      skyFromClip(camera, this.uniforms.skyFromClip!.value as THREE.Matrix4);
      this.probeMaterial.uniformsNeedUpdate = true;
    };
    return m;
  }

  /** The clouds to draw (cloud-volume.ts `cloudScene`); an empty scene draws none. */
  setScene(scene: CloudScene): void {
    this.pending = scene;
  }

  /**
   * Once a frame: a few slices of the noise until it is baked, then the pending scene's columns; the eye's place (m
   * east and north of the scene's origin, and above sea level) and the clouds' drift.
   */
  frame(eyeEastM: number, eyeNorthM: number, eyeAltM: number, originHeightM: number, driftM: readonly [number, number]): void {
    if (this.pending && (this.pending.volumes.length || this.pending.cirrus) && this.baked < SHAPE_N) {
      bakeShape(this.noise.shape, this.baked, Math.min(SHAPE_N, this.baked + 8));
      this.baked = Math.min(SHAPE_N, this.baked + 8);
      if (this.baked === SHAPE_N) this.shape.needsUpdate = true;
    }
    if (this.pending && (this.baked === SHAPE_N || !(this.pending.volumes.length || this.pending.cirrus))) {
      this.place(this.pending);
      this.pending = null;
    }
    (this.uniforms.cloudEye!.value as THREE.Vector3).set(eyeEastM, eyeNorthM, eyeAltM);
    (this.uniforms.cloudDrift!.value as THREE.Vector2).set(driftM[0], driftM[1]);
    this.shadow.cloudShadowB.value.set(driftM[0], driftM[1], originHeightM);
    this.mesh.visible = this.marched_ && (this.scene.volumes.length > 0 || !!this.scene.cirrus);
  }

  private place(scene: CloudScene): void {
    const volumes = scene.volumes.map((v) => calibrate(this.noise, v));
    const columns = volumes.map((v) => bakeColumn(this.noise, v));
    this.scene = { volumes, cirrus: scene.cirrus };
    this.columnsOf = { volumes, columns, covered: columns.map(coveredShare) };
    const px = this.columns.image.data as Uint16Array;
    const low = volumes.findIndex((v) => v.name === "low"), mid = volumes.findIndex((v) => v.name === "mid");
    for (let i = 0; i < COLUMN_N * COLUMN_N; i++) {
      px[i * 4] = THREE.DataUtils.toHalfFloat(low >= 0 ? columns[low]![i]! : 0);
      px[i * 4 + 1] = THREE.DataUtils.toHalfFloat(mid >= 0 ? columns[mid]![i]! : 0);
    }
    this.columns.needsUpdate = true;
    // The shader's slots are the low layer then the mid one; a scene with only a mid layer keeps it in slot 1.
    const A = this.uniforms.cloudA!.value as THREE.Vector4[], B = this.uniforms.cloudB!.value as THREE.Vector4[];
    const slot = (v: CloudVolume | undefined, k: number) => {
      if (v) (A[k]!.set(v.baseM, v.thickM, v.threshold, v.sigmaPerM), B[k]!.set(v.shapeM, v.detailM, v.channel, v.topMin));
      else (A[k]!.set(1e9, 1, 2, 0), B[k]!.set(1, 1, 0, 1));
    };
    slot(volumes[low], 0);
    slot(volumes[mid], 1);
    this.uniforms.cloudCount!.value = mid >= 0 ? 2 : low >= 0 ? 1 : 0;
    const c = scene.cirrus;
    (this.uniforms.cloudCirrus!.value as THREE.Vector4).set(c?.heightM ?? 0, c?.threshold ?? 2, c?.opticalDepth ?? 0, c ? 1 : 0);
    const midOf = (v: CloudVolume | undefined) => (v ? v.baseM + 0.5 * v.thickM : 0);
    const sA = this.shadow.cloudShadowA.value;
    sA.set(midOf(volumes[low]), midOf(volumes[mid]), sA.z, volumes.length ? 1 : 0);
    // Another scene: its light maps are due, and the picture starts again.
    this.bakedSun = null;
    this.carried = false;
  }

  /** The light on the clouds. */
  setLight(l: CloudLight): void {
    (this.uniforms.cloudSun!.value as THREE.Vector3).set(l.dir[0]!, l.dir[1]!, l.dir[2]!).normalize();
    (this.uniforms.cloudBeam!.value as THREE.Vector3).set(l.beam[0]!, l.beam[1]!, l.beam[2]!);
    (this.uniforms.cloudSkyLight!.value as THREE.Vector3).set(l.sky[0]!, l.sky[1]!, l.sky[2]!);
    (this.uniforms.cloudGroundLight!.value as THREE.Vector3).set(l.ground[0]!, l.ground[1]!, l.ground[2]!);
    this.uniforms.cloudFadeM!.value = l.fadeM;
    this.shadow.cloudShadowSun.value.set(l.dir[0]!, l.dir[1]!, l.dir[2]!).normalize();
    // The beam's path through a column grows as the light sinks; held so a grazing light's shadow is not all of the ground.
    this.shadow.cloudShadowA.value.z = 1 / Math.max(0.12, l.dir[2]!);
  }

  /** Whether the scene asked for is the one drawn (its noise baked, its columns made). */
  get ready(): boolean {
    return !this.pending;
  }

  /** The drawn volumes with their columns: the cover they came to, and what the ground's light is counted from. */
  get drawn(): { volumes: CloudVolume[]; columns: Float32Array[]; covered: number[]; cirrus: CloudScene["cirrus"] } {
    return { ...this.columnsOf, cirrus: this.scene.cirrus };
  }

  dispose(): void {
    for (const m of [this.marchMaterial, this.probeMaterial, this.resolveMaterial, this.compositeMaterial, this.bakeMaterial, this.depthMaterial]) m.dispose();
    for (const t of [this.marched, ...this.held, ...this.lightMaps, this.depth]) t.dispose();
    this.triangle.dispose();
    this.shape.dispose();
    this.weather.dispose();
    this.columns.dispose();
  }
}
