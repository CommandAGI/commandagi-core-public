// Screen-Space Fluid Rendering (SSFR) for the live PBF fluid particles.
//
// The fluid solver (packages/domain/sim-core/fluid.ts) emits a flat particle cloud. Rendered
// naively that's a bag of dots; a coarse marching-cubes metaball is only marginally better. This module
// gives the particles a REAL refractive water surface WITHOUT any change to the physics tier, using the
// standard screen-space technique (van der Laan et al., "Screen Space Fluid Rendering with Curvature
// Flow", I3D 2009 — here with a cheaper separable narrow-range blur):
//
//   1. SCENE pass      → render everything EXCEPT the fluid to an offscreen color+depth target (the world
//                        that will refract THROUGH the water).
//   2. DEPTH pass      → splat each particle as a view-space SPHERE (point sprite), writing eye-space depth
//                        (viewZ) of the nearest sphere surface. This is the raw fluid front surface.
//   3. SMOOTH pass     → separable bilateral ("narrow-range") blur of that depth so the surface reads as a
//                        coherent sheet, not lumpy spheres, while preserving silhouette edges.
//   4. THICKNESS pass  → additively accumulate a soft per-particle kernel → optical path length through the
//                        water, which drives Beer–Lambert absorption (thick water = deeper blue/green).
//   5. COMPOSITE pass  → reconstruct the surface normal from the smoothed depth, then shade one full-screen
//                        pass: refract the scene behind (UV offset by normal, tinted by Beer–Lambert),
//                        Fresnel-blend toward an environment reflection (real water IOR 1.333 → F0≈0.02),
//                        and add a specular highlight. Occluded where opaque geometry is nearer.
//
// Pure three.js + GLSL, no new deps, no MRT (separate passes for max device compatibility). Runs only when
// a fluid cloud exists; otherwise the caller does its normal single-pass render. Units are millimetres to
// match the engine/editor.

import * as THREE from "three";

/** Water appearance + optics. Tunable; defaults chosen for garden-hose-scale (~1cm) droplets/sheets. */
export interface FluidSSFROptions {
  /** Visual splat radius (mm). Slightly larger than the physical particle radius so a pour merges into a
   *  continuous sheet instead of reading as separate beads. */
  particleRadius: number;
  /** Index of refraction of the liquid (water = 1.333). Drives both the refraction bend and the Fresnel F0. */
  ior: number;
  /** Beer–Lambert absorption tint (per-mm). Higher components absorb faster → deep water trends to the
   *  complementary color. Water absorbs red first, so keep r > g > b. */
  absorb: THREE.Color;
  /** Screen-space refraction strength (how far the background is displaced by the surface normal). */
  refractStrength: number;
  /** Specular shininess (Blinn-Phong exponent) and strength. */
  shininess: number;
  specStrength: number;
  /** World-space direction toward the key light (for the specular highlight). */
  lightDir: THREE.Vector3;
}

const DEFAULTS: FluidSSFROptions = {
  particleRadius: 14,
  ior: 1.333,
  absorb: new THREE.Color(0.35, 0.16, 0.09),
  refractStrength: 0.045,
  shininess: 120,
  specStrength: 0.7,
  lightDir: new THREE.Vector3(0.4, 1.0, 0.6).normalize(),
};

// ── shared GLSL: pack/unpack eye-space depth (viewZ, always ≤ 0) in a float target ─────────────────────
// We render to HalfFloat targets so viewZ is stored directly; the .a channel is the fluid coverage mask.

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// ── DEPTH pass: point sprite → view-space sphere → nearest-surface eye depth ────────────────────────────
const DEPTH_VERT = /* glsl */ `
  uniform float uPointScale; // 0.5 * drawingBufferHeight * projMatrix[1][1]
  uniform float uRadius;     // mm
  uniform float uOrtho;      // >0.5 → orthographic camera
  varying vec3 vEyePos;      // sphere-center position in eye space
  void main() {
    vec4 eye = modelViewMatrix * vec4(position, 1.0);
    vEyePos = eye.xyz;
    gl_Position = projectionMatrix * eye;
    // uPointScale = 0.5 * drawingBufferHeight * projMatrix[1][1] works for BOTH camera types:
    //   perspective: proj[1][1] = 1/tan(fov/2), so uPointScale is the pixels-per-(world-unit/eye-depth)
    //                projection scale → a sphere of radius R at eye depth -z spans uPointScale*R/(-z) px.
    //   ortho:       proj[1][1] = 2/(top-bottom), so uPointScale = drawingBufferHeight/(top-bottom) is
    //                exactly the pixels-per-world-unit ⇒ point size is CONSTANT (no 1/z foreshortening).
    gl_PointSize = uOrtho > 0.5 ? uPointScale * uRadius : uPointScale * uRadius / max(-eye.z, 1e-3);
  }
`;

const DEPTH_FRAG = /* glsl */ `
  precision highp float;
  uniform float uRadius;
  uniform mat4 uProj;
  varying vec3 vEyePos;
  void main() {
    // Reconstruct the sphere: gl_PointCoord ∈ [0,1]², center the sphere, discard outside the disc.
    vec2 pc = gl_PointCoord * 2.0 - 1.0;
    pc.y = -pc.y;
    float r2 = dot(pc, pc);
    if (r2 > 1.0) discard;
    float z = sqrt(1.0 - r2);
    // Front-facing point of the sphere in eye space (toward camera is +z in eye space → -z more negative).
    vec3 eyePos = vEyePos + vec3(pc.x, pc.y, z) * uRadius;
    // Write true perspective depth so the nearest particle wins the depth test between splats.
    vec4 clip = uProj * vec4(eyePos, 1.0);
    gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;
    // Output eye-space viewZ (≤0) in .r, coverage mask in .a.
    gl_FragColor = vec4(eyePos.z, 0.0, 0.0, 1.0);
  }
`;

// ── SMOOTH pass: separable narrow-range (bilateral) blur of viewZ ───────────────────────────────────────
const SMOOTH_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uDepth;
  uniform vec2 uTexel;
  uniform vec2 uDir;       // (1,0) horizontal or (0,1) vertical, in texels
  uniform float uRadiusPx; // blur kernel half-width in pixels
  uniform float uDepthThreshold; // mm; contributions farther than this from the center are rejected (edge-preserving)
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(uDepth, vUv);
    if (c.a < 0.5) { gl_FragColor = c; return; } // empty → passthrough
    float centerZ = c.r;
    float sum = centerZ;
    float wsum = 1.0;
    float sigma = max(uRadiusPx * 0.5, 1.0);
    for (float i = 1.0; i <= 32.0; i += 1.0) {
      if (i > uRadiusPx) break;
      float w = exp(-(i * i) / (2.0 * sigma * sigma));
      vec2 off = uDir * uTexel * i;
      vec4 a = texture2D(uDepth, vUv + off);
      vec4 b = texture2D(uDepth, vUv - off);
      if (a.a > 0.5 && abs(a.r - centerZ) < uDepthThreshold) { sum += a.r * w; wsum += w; }
      if (b.a > 0.5 && abs(b.r - centerZ) < uDepthThreshold) { sum += b.r * w; wsum += w; }
    }
    gl_FragColor = vec4(sum / wsum, 0.0, 0.0, 1.0);
  }
`;

// ── THICKNESS pass: additive soft kernel → optical path length ──────────────────────────────────────────
const THICK_VERT = /* glsl */ `
  uniform float uPointScale;
  uniform float uRadius;
  uniform float uOrtho; // >0.5 → orthographic camera (constant screen-space point size, no 1/z)
  void main() {
    vec4 eye = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * eye;
    gl_PointSize = uOrtho > 0.5 ? uPointScale * uRadius : uPointScale * uRadius / max(-eye.z, 1e-3);
  }
`;

const THICK_FRAG = /* glsl */ `
  precision highp float;
  uniform float uThicknessPerParticle; // mm contributed at a splat center
  void main() {
    vec2 pc = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(pc, pc);
    if (r2 > 1.0) discard;
    float w = 1.0 - r2; // soft falloff
    gl_FragColor = vec4(vec3(uThicknessPerParticle * w), 1.0);
  }
`;

// ── COMPOSITE pass: normal from depth → refraction + Fresnel reflection + Beer–Lambert + specular ────────
const COMPOSITE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uScene;      // opaque scene color
  uniform sampler2D uSceneDepth; // opaque scene depth (perspective, [0,1])
  uniform sampler2D uFluidDepth; // smoothed fluid viewZ (.r) + mask (.a)
  uniform sampler2D uThickness;  // accumulated thickness (mm) in .r
  uniform vec2 uTexel;
  uniform mat4 uProj;
  uniform mat4 uInvProj;
  uniform float uNear;
  uniform float uFar;
  uniform float uOrtho; // >0.5 → orthographic camera
  uniform float uIor;
  uniform vec3 uAbsorb;          // per-mm Beer–Lambert
  uniform float uRefract;
  uniform float uShininess;
  uniform float uSpecStrength;
  uniform vec3 uLightDirVS;      // light direction in VIEW space
  uniform float uExposure;       // renderer.toneMappingExposure
  varying vec2 vUv;

  // Reproduce three.js's ACESFilmicToneMapping (it is bypassed on render-target passes, so uScene holds
  // LINEAR radiance) + the sRGB OETF, so SSFR-composited pixels match the normal single-pass render exactly.
  const mat3 ACESInputMat = mat3(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777
  );
  const mat3 ACESOutputMat = mat3(
    1.60475, -0.10208, -0.00327,
    -0.53108, 1.10813, -0.07276,
    -0.07367, -0.00605, 1.07602
  );
  vec3 RRTAndODTFit(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
  }
  vec3 toneMapSRGB(vec3 color) {
    color *= uExposure / 0.6;
    color = ACESInputMat * color;
    color = RRTAndODTFit(color);
    color = ACESOutputMat * color;
    color = clamp(color, 0.0, 1.0);
    // linear → sRGB
    return mix(pow(color, vec3(0.41666)) * 1.055 - 0.055, color * 12.92, vec3(lessThanEqual(color, vec3(0.0031308))));
  }

  // Eye-space position from a uv + stored viewZ, via the inverse projection.
  vec3 eyeFromDepth(vec2 uv, float viewZ) {
    vec4 ndc = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
    vec4 dir = uInvProj * ndc;
    dir /= dir.w;
    if (uOrtho > 0.5) {
      // Ortho is affine: eye.xy from the inverse projection is INDEPENDENT of ndc.z (parallel rays), so
      // read xy directly and stamp eye.z = viewZ. The perspective ray-scale below would wrongly scale xy
      // by viewZ/ray.z under ortho (ray.z ≠ 0 at the mid-plane), so it must not be used here.
      return vec3(dir.xy, viewZ);
    }
    // Perspective: clip = proj * eye with eye.z = viewZ. Build a ray through the pixel, scale to viewZ.
    vec3 ray = dir.xyz;               // a point on the ray at some depth
    return ray * (viewZ / ray.z);     // scale so eye.z == viewZ
  }

  float linearizeSceneDepth(float d) {
    if (uOrtho > 0.5) {
      // Ortho depth is LINEAR in NDC z: [0,1] depth d maps straight across the near→far eye distance.
      return uNear + d * (uFar - uNear);
    }
    float z = d * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear)); // positive distance
  }

  void main() {
    vec4 fd = texture2D(uFluidDepth, vUv);
    vec4 sceneS = texture2D(uScene, vUv); // LINEAR radiance; alpha kept so a page-through background survives
    // No water (or water occluded by nearer opaque geometry) → tonemap+encode the linear scene, pass through.
    if (fd.a < 0.5) { gl_FragColor = vec4(toneMapSRGB(sceneS.rgb), sceneS.a); return; }

    float viewZ = fd.r;                 // ≤ 0
    float fluidDist = -viewZ;           // positive distance to the water surface
    float sceneDist = linearizeSceneDepth(texture2D(uSceneDepth, vUv).r);
    if (fluidDist > sceneDist + 0.5) {  // opaque geometry is in front of the water → no water
      gl_FragColor = vec4(toneMapSRGB(sceneS.rgb), sceneS.a);
      return;
    }

    // Reconstruct eye position + normal via finite differences of neighbouring eye positions.
    vec3 P = eyeFromDepth(vUv, viewZ);
    vec2 dxUv = vec2(uTexel.x, 0.0);
    vec2 dyUv = vec2(0.0, uTexel.y);
    vec4 zxp = texture2D(uFluidDepth, vUv + dxUv);
    vec4 zxn = texture2D(uFluidDepth, vUv - dxUv);
    vec4 zyp = texture2D(uFluidDepth, vUv + dyUv);
    vec4 zyn = texture2D(uFluidDepth, vUv - dyUv);
    // Pick the smaller one-sided difference on each axis so silhouettes don't smear the normal.
    vec3 ddx = eyeFromDepth(vUv + dxUv, zxp.r) - P;
    vec3 ddx2 = P - eyeFromDepth(vUv - dxUv, zxn.r);
    if (zxp.a < 0.5 || abs(ddx.z) > abs(ddx2.z)) ddx = ddx2;
    vec3 ddy = eyeFromDepth(vUv + dyUv, zyp.r) - P;
    vec3 ddy2 = P - eyeFromDepth(vUv - dyUv, zyn.r);
    if (zyp.a < 0.5 || abs(ddy.z) > abs(ddy2.z)) ddy = ddy2;
    vec3 N = normalize(cross(ddx, ddy));
    if (N.z < 0.0) N = -N; // face the camera (eye space: +z toward camera)

    vec3 V = normalize(-P);              // view direction (eye space)
    float thickness = texture2D(uThickness, vUv).r;

    // Refraction: displace the background sample by the surface normal, scaled by thickness so a thin film
    // barely bends and a deep body bends more. (Screen-space approximation of a refracted ray.)
    float bend = uRefract * (1.0 - 1.0 / uIor) * clamp(thickness / 20.0, 0.05, 1.0);
    vec2 refrUv = clamp(vUv + N.xy * bend, vec2(0.001), vec2(0.999));
    vec3 behind = texture2D(uScene, refrUv).rgb;

    // Beer–Lambert absorption along the optical path → water color deepens with thickness.
    vec3 transmit = behind * exp(-uAbsorb * thickness);

    // Fresnel (Schlick) with real water F0 from the IOR.
    float f0 = pow((uIor - 1.0) / (uIor + 1.0), 2.0);
    float fres = f0 + (1.0 - f0) * pow(1.0 - max(dot(N, V), 0.0), 5.0);

    // Cheap environment reflection: a sky→horizon gradient by the reflected ray's up component (LINEAR).
    vec3 R = reflect(-V, N);
    vec3 sky = mix(vec3(0.28, 0.36, 0.50), vec3(0.80, 0.88, 1.0), clamp(R.y * 0.5 + 0.5, 0.0, 1.0));

    // Specular highlight (Blinn-Phong) from the key light.
    vec3 H = normalize(uLightDirVS + V);
    float spec = pow(max(dot(N, H), 0.0), uShininess) * uSpecStrength;

    // Shade in LINEAR space, then match the renderer's ACES tonemap + sRGB encode.
    vec3 color = mix(transmit, sky, fres) + spec;
    gl_FragColor = vec4(toneMapSRGB(color), 1.0);
  }
`;

/** Owns the render targets + shader passes for one viewport. Call setSize on resize, render each frame a
 *  fluid cloud is present, dispose on teardown. */
export class FluidSSFR {
  private opts: FluidSSFROptions;
  private sceneRT: THREE.WebGLRenderTarget;
  private depthRT: THREE.WebGLRenderTarget;
  private depthRT2: THREE.WebGLRenderTarget;
  private thickRT: THREE.WebGLRenderTarget;

  private depthMat: THREE.ShaderMaterial;
  private thickMat: THREE.ShaderMaterial;
  private smoothMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;

  // Uniform objects held as typed fields (accessing ShaderMaterial.uniforms[x] is `| undefined` under
  // noUncheckedIndexedAccess; these keep the read/write sites concrete).
  private depthU: {
    uPointScale: { value: number };
    uRadius: { value: number };
    uOrtho: { value: number };
    uProj: { value: THREE.Matrix4 };
  };
  private thickU: {
    uPointScale: { value: number };
    uRadius: { value: number };
    uOrtho: { value: number };
    uThicknessPerParticle: { value: number };
  };
  private smoothU: {
    uDepth: { value: THREE.Texture | null };
    uTexel: { value: THREE.Vector2 };
    uDir: { value: THREE.Vector2 };
    uRadiusPx: { value: number };
    uDepthThreshold: { value: number };
  };
  private compositeU: {
    uScene: { value: THREE.Texture | null };
    uSceneDepth: { value: THREE.Texture | null };
    uFluidDepth: { value: THREE.Texture | null };
    uThickness: { value: THREE.Texture | null };
    uTexel: { value: THREE.Vector2 };
    uProj: { value: THREE.Matrix4 };
    uInvProj: { value: THREE.Matrix4 };
    uNear: { value: number };
    uFar: { value: number };
    uOrtho: { value: number };
    uIor: { value: number };
    uAbsorb: { value: THREE.Vector3 };
    uRefract: { value: number };
    uShininess: { value: number };
    uSpecStrength: { value: number };
    uLightDirVS: { value: THREE.Vector3 };
    uExposure: { value: number };
  };

  private fsScene = new THREE.Scene();
  private fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private fsQuad: THREE.Mesh;

  private width = 1;
  private height = 1;

  constructor(opts: Partial<FluidSSFROptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts };

    const mk = (float: boolean, depth: boolean) =>
      new THREE.WebGLRenderTarget(1, 1, {
        type: float ? THREE.HalfFloatType : THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: depth,
        depthTexture: depth ? new THREE.DepthTexture(1, 1) : undefined,
      });

    this.sceneRT = mk(true, true); // LINEAR HDR color (tonemap is bypassed on RT passes) + depth texture
    this.depthRT = mk(true, true); // fluid viewZ + own depth buffer (nearest-sphere test)
    this.depthRT2 = mk(true, false); // blur ping-pong
    this.thickRT = mk(true, false); // accumulated thickness

    this.depthU = {
      uPointScale: { value: 1 },
      uRadius: { value: this.opts.particleRadius },
      uOrtho: { value: 0 },
      uProj: { value: new THREE.Matrix4() },
    };
    this.depthMat = new THREE.ShaderMaterial({
      uniforms: this.depthU,
      vertexShader: DEPTH_VERT,
      fragmentShader: DEPTH_FRAG,
      depthTest: true,
      depthWrite: true,
    });

    this.thickU = {
      uPointScale: { value: 1 },
      uRadius: { value: this.opts.particleRadius * 1.3 },
      uOrtho: { value: 0 },
      uThicknessPerParticle: { value: 3.0 },
    };
    this.thickMat = new THREE.ShaderMaterial({
      uniforms: this.thickU,
      vertexShader: THICK_VERT,
      fragmentShader: THICK_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.smoothU = {
      uDepth: { value: null },
      uTexel: { value: new THREE.Vector2() },
      uDir: { value: new THREE.Vector2(1, 0) },
      uRadiusPx: { value: 12 },
      uDepthThreshold: { value: this.opts.particleRadius * 2.5 },
    };
    this.smoothMat = new THREE.ShaderMaterial({
      uniforms: this.smoothU,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SMOOTH_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.compositeU = {
      uScene: { value: null },
      uSceneDepth: { value: null },
      uFluidDepth: { value: null },
      uThickness: { value: null },
      uTexel: { value: new THREE.Vector2() },
      uProj: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() },
      uNear: { value: 0.1 },
      uFar: { value: 1000 },
      uOrtho: { value: 0 },
      uIor: { value: this.opts.ior },
      uAbsorb: {
        value: new THREE.Vector3(
          this.opts.absorb.r,
          this.opts.absorb.g,
          this.opts.absorb.b,
        ).multiplyScalar(0.02),
      },
      uRefract: { value: this.opts.refractStrength },
      uShininess: { value: this.opts.shininess },
      uSpecStrength: { value: this.opts.specStrength },
      uLightDirVS: { value: new THREE.Vector3() },
      uExposure: { value: 1.0 },
    };
    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: this.compositeU,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.fsQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.smoothMat);
    this.fsQuad.frustumCulled = false;
    this.fsScene.add(this.fsQuad);
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.sceneRT.setSize(w, h);
    this.depthRT.setSize(w, h);
    this.depthRT2.setSize(w, h);
    this.thickRT.setSize(w, h);
  }

  /** Absorption tint per-mm (rebuilt if the caller mutates options). */
  setOptions(opts: Partial<FluidSSFROptions>): void {
    this.opts = { ...this.opts, ...opts };
    this.depthU.uRadius.value = this.opts.particleRadius;
    this.thickU.uRadius.value = this.opts.particleRadius * 1.3;
    this.compositeU.uIor.value = this.opts.ior;
    this.compositeU.uAbsorb.value
      .set(this.opts.absorb.r, this.opts.absorb.g, this.opts.absorb.b)
      .multiplyScalar(0.02);
    this.compositeU.uRefract.value = this.opts.refractStrength;
    this.compositeU.uShininess.value = this.opts.shininess;
    this.compositeU.uSpecStrength.value = this.opts.specStrength;
  }

  /** Render the frame with refractive water. `fluidCloud` is the THREE.Points holding the live particles;
   *  it is hidden during the opaque scene pass and re-rendered through the SSFR pipeline. Returns to the
   *  default framebuffer with the composited image drawn. */
  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    fluidCloud: THREE.Points,
  ): void {
    // Works under BOTH a PerspectiveCamera and an OrthographicCamera. All fields we touch —
    // updateMatrixWorld / projectionMatrix / matrixWorldInverse / near / far — exist on both.
    const isOrtho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    const cam = camera as THREE.PerspectiveCamera | THREE.OrthographicCamera; // for near/far

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.setSize(size.x, size.y);
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearColor = renderer.getClearColor(new THREE.Color());
    const prevClearAlpha = renderer.getClearAlpha();

    camera.updateMatrixWorld();
    const proj = camera.projectionMatrix;
    const invProj = new THREE.Matrix4().copy(proj).invert();
    // proj.elements[5] = 1/tan(fov/2) (perspective) or 2/(top-bottom) (ortho). Either way
    // 0.5*height*proj[5] is the correct point-size scale: the projection scale under perspective, and
    // exactly the pixels-per-world-unit under ortho (see DEPTH_VERT). The shaders drop the /-z under ortho.
    const pointScale = 0.5 * this.height * (proj.elements[5] ?? 1);
    const orthoFlag = isOrtho ? 1 : 0;

    // ── Pass 1: opaque scene (fluid hidden) → sceneRT color + depth ──
    const wasVisible = fluidCloud.visible;
    fluidCloud.visible = false;
    renderer.setRenderTarget(this.sceneRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    fluidCloud.visible = wasVisible;

    // ── Pass 2: fluid front-surface eye depth → depthRT ──
    // Swap the cloud's material to our depth splat material for this pass only. The cloud stays parented in
    // the scene, so its matrixWorld (refreshed by pass 1) is current; render it standalone.
    const origMat = fluidCloud.material;
    this.depthU.uPointScale.value = pointScale;
    this.depthU.uOrtho.value = orthoFlag;
    this.depthU.uProj.value = proj;
    fluidCloud.material = this.depthMat;
    renderer.setRenderTarget(this.depthRT);
    renderer.setClearColor(0x000000, 0); // mask .a = 0 → empty
    renderer.clear(true, true, false);
    renderer.autoClear = false;
    renderer.render(fluidCloud, camera);
    renderer.autoClear = prevAutoClear;

    // ── Pass 3: separable narrow-range blur (H then V), ping-ponging depthRT ↔ depthRT2 ──
    this.fsQuad.material = this.smoothMat;
    this.smoothU.uTexel.value.set(1 / this.width, 1 / this.height);
    this.smoothU.uDepthThreshold.value = this.opts.particleRadius * 2.5;
    // Horizontal → depthRT2
    this.smoothU.uDepth.value = this.depthRT.texture;
    this.smoothU.uDir.value.set(1, 0);
    renderer.setRenderTarget(this.depthRT2);
    renderer.render(this.fsScene, this.fsCam);
    // Vertical → depthRT (reuse as the smoothed result target; its depth buffer is unused here)
    this.smoothU.uDepth.value = this.depthRT2.texture;
    this.smoothU.uDir.value.set(0, 1);
    renderer.setRenderTarget(this.depthRT);
    renderer.render(this.fsScene, this.fsCam);

    // ── Pass 4: thickness accumulation → thickRT ──
    this.thickU.uPointScale.value = pointScale;
    this.thickU.uOrtho.value = orthoFlag;
    fluidCloud.material = this.thickMat;
    renderer.setRenderTarget(this.thickRT);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, false, false);
    renderer.autoClear = false;
    renderer.render(fluidCloud, camera);
    renderer.autoClear = prevAutoClear;
    fluidCloud.material = origMat;

    // ── Pass 5: composite to the default framebuffer ──
    const lightVS = this.opts.lightDir.clone().transformDirection(camera.matrixWorldInverse);
    this.fsQuad.material = this.compositeMat;
    const u = this.compositeU;
    u.uScene.value = this.sceneRT.texture;
    u.uSceneDepth.value = this.sceneRT.depthTexture;
    u.uFluidDepth.value = this.depthRT.texture;
    u.uThickness.value = this.thickRT.texture;
    u.uTexel.value.set(1 / this.width, 1 / this.height);
    u.uProj.value = proj;
    u.uInvProj.value = invProj;
    u.uNear.value = cam.near;
    u.uFar.value = cam.far;
    u.uOrtho.value = orthoFlag;
    u.uExposure.value = renderer.toneMappingExposure; // matches the renderer's ACES exposure
    u.uLightDirVS.value.copy(lightVS);
    renderer.setRenderTarget(prevTarget ?? null);
    renderer.render(this.fsScene, this.fsCam);

    renderer.setClearColor(prevClearColor, prevClearAlpha); // restore for the next plain render pass
  }

  dispose(): void {
    this.sceneRT.dispose();
    this.depthRT.dispose();
    this.depthRT2.dispose();
    this.thickRT.dispose();
    this.depthMat.dispose();
    this.thickMat.dispose();
    this.smoothMat.dispose();
    this.compositeMat.dispose();
    (this.fsQuad.geometry as THREE.BufferGeometry).dispose();
  }
}
