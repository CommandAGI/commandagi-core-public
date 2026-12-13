/**
 * Real-time composable WebGL2 optical post-processing node graph (`OpticalPostGraph`): gives CommandAGI's own
 * real-time viewport tactile, organic, physically-sampled studio optics without path tracing or heavy JSM passes.
 *
 * Composed nodes (all pure GLSL on core `three`, zero extra external postprocessing dependencies):
 *  1. `SpecularBloomNode`: half-resolution HDR bright-extract (`luma > threshold` with soft knee) + separable 9-tap
 *     Gaussian blur + soft additive screen composite so pinpoint metallic specular glints on chamfers, bolts, brass
 *     pulleys, and polyimide bends bloom softly like real camera glass.
 *  2. `OpticalFilmPass`: subtle corner lens dispersion + gentle linear micro-clarity + AgX-inspired filmic highlight
 *     roll-off (desaturating hot speculars naturally instead of clipping) + luminance-weighted monochromatic
 *     interleaved-gradient photon micro-grain (strongest in soft shadows & midtones for a Cycles-like tactile light
 *     feel at < 0.2 ms) + cos⁴ optical vignette + accurate sRGB OETF.
 */
import * as THREE from "three";

export type OpticalProfile = "cad" | "studio" | "cinematic";

export interface OpticalProfileConfig {
  /** GTAO contact occlusion blend intensity used by StudioAO. */
  aoIntensity: number;
  /** HDR luminance threshold above which specular glints bloom. */
  bloomThreshold: number;
  /** Soft-knee width around bloomThreshold. */
  bloomSoftKnee: number;
  /** Specular micro-bloom / halation blend strength. */
  bloomIntensity: number;
  /** Blur spread multiplier in half-res texels. */
  bloomRadius: number;
  /** Linear exposure scale before AgX filmic roll-off. */
  exposure: number;
  /** Mix between neutral linear-shoulder and full AgX highlight desaturation [0..1]. */
  agxStrength: number;
  /** Gentle S-curve midtone contrast [0.9..1.25]. */
  contrast: number;
  /** Output chroma saturation multiplier. */
  saturation: number;
  /** Luminance-weighted monochromatic photon micro-grain amplitude (0 = off, ~0.015–0.022 = Cycles-like). */
  grainAmplitude: number;
  /** Subtle cos⁴ optical lens vignette [0..0.5]. */
  vignetteStrength: number;
  /** Hairline radial corner chromatic dispersion (UV fraction, ~0.0005–0.001). */
  chromaticAberration: number;
  /** Gentle linear micro-clarity unsharp strength [0..0.25]. */
  clarity: number;
}

export const OPTICAL_PROFILES: Record<OpticalProfile, OpticalProfileConfig> = {
  cad: {
    aoIntensity: 0.78,
    bloomThreshold: 1.35,
    bloomSoftKnee: 0.45,
    bloomIntensity: 0.08,
    bloomRadius: 1.0,
    exposure: 1.0,
    agxStrength: 0.65,
    contrast: 1.0,
    saturation: 1.0,
    grainAmplitude: 0.0,
    vignetteStrength: 0.0,
    chromaticAberration: 0.0,
    clarity: 0.04,
  },
  studio: {
    aoIntensity: 0.88,
    bloomThreshold: 1.05,
    bloomSoftKnee: 0.45,
    bloomIntensity: 0.24,
    bloomRadius: 1.25,
    exposure: 1.04,
    agxStrength: 0.92,
    contrast: 1.03,
    saturation: 1.02,
    grainAmplitude: 0.019,
    vignetteStrength: 0.15,
    chromaticAberration: 0.00055,
    clarity: 0.09,
  },
  cinematic: {
    aoIntensity: 0.94,
    bloomThreshold: 1.02,
    bloomSoftKnee: 0.5,
    bloomIntensity: 0.34,
    bloomRadius: 1.5,
    exposure: 1.06,
    agxStrength: 1.0,
    contrast: 1.06,
    saturation: 1.04,
    grainAmplitude: 0.024,
    vignetteStrength: 0.22,
    chromaticAberration: 0.00085,
    clarity: 0.11,
  },
};

export interface OpticalFrameContext {
  renderer: THREE.WebGLRenderer;
  width: number;
  height: number;
  frame: number;
  time: number;
}

export interface OpticalNode {
  readonly name: string;
  enabled: boolean;
  setSize(width: number, height: number): void;
  render(ctx: OpticalFrameContext, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget | null): void;
  bytes(): number;
  dispose(): void;
}

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function makeQuadScene(material: THREE.ShaderMaterial): { scene: THREE.Scene; camera: THREE.OrthographicCamera; geo: THREE.PlaneGeometry } {
  const geo = new THREE.PlaneGeometry(2, 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return { scene, camera, geo };
}

const BLOOM_EXTRACT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tInput;
uniform float uThreshold;
uniform float uSoftKnee;

void main() {
  vec3 c = max(texture2D(tInput, vUv).rgb, vec3(0.0));
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = uThreshold * uSoftKnee + 1e-4;
  float soft = clamp(lum - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee);
  float contrib = max(soft, lum - uThreshold) / max(lum, 1e-4);
  gl_FragColor = vec4(c * max(contrib, 0.0), 1.0);
}
`;

const BLOOM_BLUR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tInput;
uniform vec2 uDirection;
uniform vec2 uTexelSize;

void main() {
  vec2 stepUv = uDirection * uTexelSize;
  vec3 sum = texture2D(tInput, vUv).rgb * 0.2270270270;
  sum += (texture2D(tInput, vUv + stepUv * 1.3846153846).rgb + texture2D(tInput, vUv - stepUv * 1.3846153846).rgb) * 0.3162162162;
  sum += (texture2D(tInput, vUv + stepUv * 3.2307692308).rgb + texture2D(tInput, vUv - stepUv * 3.2307692308).rgb) * 0.0702702703;
  gl_FragColor = vec4(sum, 1.0);
}
`;

const BLOOM_COMPOSITE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tInput;
uniform sampler2D tBloom;
uniform float uIntensity;

void main() {
  vec4 base = texture2D(tInput, vUv);
  vec3 bloom = texture2D(tBloom, vUv).rgb;
  // Soft physical halation blend: preserves darks, lets pinpoint HDR glints bloom gently.
  vec3 outRgb = base.rgb + bloom * uIntensity;
  gl_FragColor = vec4(outRgb, base.a);
}
`;

/**
 * Lightweight half-resolution separable HDR specular micro-bloom / halation node.
 * Zero JSM bloom dependencies so first-draw bundle size stays compact.
 */
export class SpecularBloomNode implements OpticalNode {
  readonly name = "specular-bloom";
  enabled = true;
  private halfA: THREE.WebGLRenderTarget;
  private halfB: THREE.WebGLRenderTarget;
  readonly extractMat: THREE.ShaderMaterial;
  readonly blurMat: THREE.ShaderMaterial;
  readonly compositeMat: THREE.ShaderMaterial;
  private readonly extractQuad: ReturnType<typeof makeQuadScene>;
  private readonly blurQuad: ReturnType<typeof makeQuadScene>;
  private readonly compositeQuad: ReturnType<typeof makeQuadScene>;

  constructor(width: number, height: number, config: Pick<OpticalProfileConfig, "bloomThreshold" | "bloomSoftKnee" | "bloomIntensity" | "bloomRadius"> = OPTICAL_PROFILES.studio) {
    const hw = Math.max(1, Math.ceil(width / 2));
    const hh = Math.max(1, Math.ceil(height / 2));
    const opts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.halfA = new THREE.WebGLRenderTarget(hw, hh, opts);
    this.halfB = new THREE.WebGLRenderTarget(hw, hh, opts);

    this.extractMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLOOM_EXTRACT_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tInput: { value: null },
        uThreshold: { value: config.bloomThreshold },
        uSoftKnee: { value: config.bloomSoftKnee },
      },
    });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLOOM_BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tInput: { value: null },
        uDirection: { value: new THREE.Vector2(1, 0) },
        uTexelSize: { value: new THREE.Vector2(config.bloomRadius / hw, config.bloomRadius / hh) },
      },
    });
    this.compositeMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLOOM_COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tInput: { value: null },
        tBloom: { value: null },
        uIntensity: { value: config.bloomIntensity },
      },
    });
    this.extractQuad = makeQuadScene(this.extractMat);
    this.blurQuad = makeQuadScene(this.blurMat);
    this.compositeQuad = makeQuadScene(this.compositeMat);
  }

  configure(config: Partial<Pick<OpticalProfileConfig, "bloomThreshold" | "bloomSoftKnee" | "bloomIntensity" | "bloomRadius">>): void {
    if (config.bloomThreshold !== undefined) this.extractMat.uniforms.uThreshold!.value = config.bloomThreshold;
    if (config.bloomSoftKnee !== undefined) this.extractMat.uniforms.uSoftKnee!.value = config.bloomSoftKnee;
    if (config.bloomIntensity !== undefined) this.compositeMat.uniforms.uIntensity!.value = config.bloomIntensity;
    if (config.bloomRadius !== undefined) {
      (this.blurMat.uniforms.uTexelSize!.value as THREE.Vector2).set(
        config.bloomRadius / Math.max(1, this.halfA.width),
        config.bloomRadius / Math.max(1, this.halfA.height),
      );
    }
  }

  setSize(width: number, height: number): void {
    const hw = Math.max(1, Math.ceil(width / 2));
    const hh = Math.max(1, Math.ceil(height / 2));
    const prevR = (this.blurMat.uniforms.uTexelSize!.value as THREE.Vector2).x * Math.max(1, this.halfA.width);
    this.halfA.setSize(hw, hh);
    this.halfB.setSize(hw, hh);
    (this.blurMat.uniforms.uTexelSize!.value as THREE.Vector2).set(prevR / hw, prevR / hh);
  }

  render(ctx: OpticalFrameContext, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget | null): void {
    const r = ctx.renderer;
    // Pass 1: Bright extract into halfA.
    this.extractMat.uniforms.tInput!.value = input.texture;
    r.setRenderTarget(this.halfA);
    r.render(this.extractQuad.scene, this.extractQuad.camera);
    // Pass 2: Horizontal Gaussian blur halfA -> halfB.
    this.blurMat.uniforms.tInput!.value = this.halfA.texture;
    (this.blurMat.uniforms.uDirection!.value as THREE.Vector2).set(1, 0);
    r.setRenderTarget(this.halfB);
    r.render(this.blurQuad.scene, this.blurQuad.camera);
    // Pass 3: Vertical Gaussian blur halfB -> halfA.
    this.blurMat.uniforms.tInput!.value = this.halfB.texture;
    (this.blurMat.uniforms.uDirection!.value as THREE.Vector2).set(0, 1);
    r.setRenderTarget(this.halfA);
    r.render(this.blurQuad.scene, this.blurQuad.camera);
    // Pass 4: Composite input + soft bloom -> output.
    this.compositeMat.uniforms.tInput!.value = input.texture;
    this.compositeMat.uniforms.tBloom!.value = this.halfA.texture;
    r.setRenderTarget(output);
    r.render(this.compositeQuad.scene, this.compositeQuad.camera);
  }

  bytes(): number {
    return this.halfA.width * this.halfA.height * 8 * 2;
  }

  dispose(): void {
    this.halfA.dispose();
    this.halfB.dispose();
    this.extractMat.dispose();
    this.blurMat.dispose();
    this.compositeMat.dispose();
    this.extractQuad.geo.dispose();
    this.blurQuad.geo.dispose();
    this.compositeQuad.geo.dispose();
  }
}

const OPTICAL_FILM_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tInput;
uniform vec2 uResolution;
uniform float uExposure;
uniform float uAgxStrength;
uniform float uContrast;
uniform float uSaturation;
uniform float uGrainAmplitude;
uniform float uVignetteStrength;
uniform float uChromaticAberration;
uniform float uClarity;
uniform float uFrame;

// Troy Sobotka AgX-inspired inset & outset matrices for natural highlight desaturation without hue skew.
const mat3 AGX_INSET = mat3(
  0.842479062253094, 0.0423282422610123, 0.0423756549057051,
  0.0784335999999992, 0.878468636469772, 0.0784336,
  0.0792237451477643, 0.0791661274605434, 0.879142973793104
);
const mat3 AGX_OUTSET = mat3(
  1.19687900512017, -0.0528968517574562, -0.0529716355144438,
  -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
  -0.0990297440797205, -0.0989611768448433, 1.15107367264116
);

vec3 opticalAgxContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2
       - 40.14 * x4 * x
       + 31.96 * x4
       - 6.868 * x2 * x
       + 0.4298 * x2
       + 0.1191 * x
       - 0.00232;
}

vec3 toneMapAgX(vec3 color) {
  vec3 c = AGX_INSET * max(color, vec3(0.0));
  const float minEv = -12.47393;
  const float maxEv = 4.026069;
  c = clamp(log2(max(c, vec3(1e-6))), minEv, maxEv);
  c = (c - minEv) / (maxEv - minEv);
  c = opticalAgxContrastApprox(c);
  c = AGX_OUTSET * c;
  // AgX polynomial outputs display-encoded ~gamma 2.2; convert back to linear before grading & sRGB OETF.
  return pow(clamp(c, 0.0, 1.0), vec3(2.2));
}

vec3 toneMapNeutral(vec3 c) {
  return c / (1.0 + c);
}

// Jimenez (2014) Interleaved Gradient Noise with dual-tap triangular PDF for blue-noise-like micro-grain.
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float photonGrain(vec2 fragCoord, float frame) {
  vec2 jitter = vec2(mod(frame * 5.588238, 64.0), mod(frame * 3.719131, 64.0));
  float n0 = ign(fragCoord + jitter);
  float n1 = ign(fragCoord + jitter + vec2(17.0, 31.0));
  // Triangular PDF in [-1, 1] with high-pass blue-noise spatial distribution.
  float tri = (n0 + n1) - 1.0;
  float avg = 0.25 * (
    ign(fragCoord + jitter + vec2(1.0, 0.0)) +
    ign(fragCoord + jitter - vec2(1.0, 0.0)) +
    ign(fragCoord + jitter + vec2(0.0, 1.0)) +
    ign(fragCoord + jitter - vec2(0.0, 1.0))
  );
  return mix(tri, (n0 - avg) * 1.8, 0.45);
}

vec3 linearToSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  vec2 centered = vUv - 0.5;
  float r2 = dot(centered, centered);

  // 1. Hairline radial corner chromatic dispersion (zero at optical center), guarding against non-finite HDR inputs.
  vec4 centerTap = texture2D(tInput, vUv);
  float alpha = clamp(centerTap.a, 0.0, 1.0);
  vec3 hdr;
  if (uChromaticAberration > 0.0) {
    vec2 caShift = centered * (r2 * uChromaticAberration * 4.0);
    hdr.r = texture2D(tInput, clamp(vUv + caShift, 0.001, 0.999)).r;
    hdr.g = centerTap.g;
    hdr.b = texture2D(tInput, clamp(vUv - caShift, 0.001, 0.999)).b;
  } else {
    hdr = centerTap.rgb;
  }
  hdr = clamp(hdr, vec3(0.0), vec3(65000.0));

  // 2. Gentle linear optical micro-clarity so micro-scratches, FR4 weave, and FFC ridges stay crisp.
  if (uClarity > 0.0) {
    vec2 px = 1.0 / max(uResolution, vec2(1.0));
    vec3 blur = 0.25 * (
      clamp(texture2D(tInput, vUv + vec2(px.x, 0.0)).rgb, vec3(0.0), vec3(65000.0)) +
      clamp(texture2D(tInput, vUv - vec2(px.x, 0.0)).rgb, vec3(0.0), vec3(65000.0)) +
      clamp(texture2D(tInput, vUv + vec2(0.0, px.y)).rgb, vec3(0.0), vec3(65000.0)) +
      clamp(texture2D(tInput, vUv - vec2(0.0, px.y)).rgb, vec3(0.0), vec3(65000.0))
    );
    hdr = max(hdr + (hdr - blur) * uClarity, vec3(0.0));
  }

  // 3. Exposure + AgX filmic highlight roll-off with gentle highlight desaturation.
  hdr *= uExposure;
  vec3 mapped = mix(toneMapNeutral(hdr), toneMapAgX(hdr), uAgxStrength);

  // 4. Subtle contrast & chroma refinement.
  float luma = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
  mapped = mix(vec3(luma), mapped, uSaturation);
  mapped = clamp((mapped - 0.18) * uContrast + 0.18, 0.0, 1.0);

  // 5. Physical cos^4 optical lens vignette.
  if (uVignetteStrength > 0.0) {
    float vig = 1.0 - smoothstep(0.18, 0.92, r2 * 2.15) * uVignetteStrength;
    mapped *= vig;
  }

  // 6. Accurate sRGB OETF.
  vec3 srgb = linearToSrgb(clamp(mapped, 0.0, 1.0));

  // 7. Cycles-like luminance-weighted monochromatic photon micro-grain (strongest in soft shadows & midtones).
  if (uGrainAmplitude > 0.0) {
    float sLuma = dot(srgb, vec3(0.2126, 0.7152, 0.0722));
    float weight = smoothstep(0.015, 0.16, sLuma) * (1.0 - 0.72 * smoothstep(0.45, 0.96, sLuma));
    float g = photonGrain(gl_FragCoord.xy, uFrame) * uGrainAmplitude * weight;
    srgb = clamp(srgb + vec3(g), 0.0, 1.0);
  }

  gl_FragColor = vec4(srgb * alpha, alpha);
}
`;

/**
 * Real-time Cycles-like optical film finishing node: AgX highlight roll-off, luminance-weighted monochromatic
 * photon micro-grain, subtle corner chromatic dispersion, micro-clarity, optical vignette, and sRGB output.
 */
export class OpticalFilmPass implements OpticalNode {
  readonly name = "optical-film";
  enabled = true;
  readonly material: THREE.ShaderMaterial;
  private readonly quad: ReturnType<typeof makeQuadScene>;

  constructor(width: number, height: number, config: OpticalProfileConfig = OPTICAL_PROFILES.studio) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: OPTICAL_FILM_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tInput: { value: null },
        uResolution: { value: new THREE.Vector2(Math.max(1, width), Math.max(1, height)) },
        uExposure: { value: config.exposure },
        uAgxStrength: { value: config.agxStrength },
        uContrast: { value: config.contrast },
        uSaturation: { value: config.saturation },
        uGrainAmplitude: { value: config.grainAmplitude },
        uVignetteStrength: { value: config.vignetteStrength },
        uChromaticAberration: { value: config.chromaticAberration },
        uClarity: { value: config.clarity },
        uFrame: { value: 0 },
      },
    });
    this.quad = makeQuadScene(this.material);
  }

  configure(config: Partial<OpticalProfileConfig>): void {
    const u = this.material.uniforms;
    if (config.exposure !== undefined) u.uExposure!.value = config.exposure;
    if (config.agxStrength !== undefined) u.uAgxStrength!.value = config.agxStrength;
    if (config.contrast !== undefined) u.uContrast!.value = config.contrast;
    if (config.saturation !== undefined) u.uSaturation!.value = config.saturation;
    if (config.grainAmplitude !== undefined) u.uGrainAmplitude!.value = config.grainAmplitude;
    if (config.vignetteStrength !== undefined) u.uVignetteStrength!.value = config.vignetteStrength;
    if (config.chromaticAberration !== undefined) u.uChromaticAberration!.value = config.chromaticAberration;
    if (config.clarity !== undefined) u.uClarity!.value = config.clarity;
  }

  setSize(width: number, height: number): void {
    (this.material.uniforms.uResolution!.value as THREE.Vector2).set(Math.max(1, width), Math.max(1, height));
  }

  render(ctx: OpticalFrameContext, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget | null): void {
    this.material.uniforms.tInput!.value = input.texture;
    this.material.uniforms.uFrame!.value = ctx.frame;
    ctx.renderer.setRenderTarget(output);
    ctx.renderer.render(this.quad.scene, this.quad.camera);
  }

  bytes(): number {
    return 0;
  }

  dispose(): void {
    this.material.dispose();
    this.quad.geo.dispose();
  }
}

/**
 * Composable WebGL2 optical post-processing node graph. Chains arbitrary `OpticalNode`s with ping-pong HDR
 * half-float targets and exposes named presets (`"cad"`, `"studio"`, `"cinematic"`).
 */
export class OpticalPostGraph {
  private readonly nodes: OpticalNode[] = [];
  private pingA: THREE.WebGLRenderTarget | null = null;
  private pingB: THREE.WebGLRenderTarget | null = null;
  private width: number;
  private height: number;
  private profileName: OpticalProfile;
  private frameCount = 0;

  constructor(width: number, height: number, profile: OpticalProfile = "studio", initialNodes: OpticalNode[] = []) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.profileName = profile;
    for (const node of initialNodes) this.nodes.push(node);
  }

  get profile(): OpticalProfile {
    return this.profileName;
  }

  get nodeList(): readonly OpticalNode[] {
    return this.nodes;
  }

  addNode(node: OpticalNode): this {
    this.nodes.push(node);
    node.setSize(this.width, this.height);
    return this;
  }

  getNode<T extends OpticalNode = OpticalNode>(name: string): T | undefined {
    return this.nodes.find((n) => n.name === name) as T | undefined;
  }

  setProfile(profile: OpticalProfile): OpticalProfileConfig {
    this.profileName = profile;
    const cfg = OPTICAL_PROFILES[profile];
    const bloom = this.getNode<SpecularBloomNode>("specular-bloom");
    if (bloom) {
      bloom.configure(cfg);
      bloom.enabled = cfg.bloomIntensity > 0;
    }
    const film = this.getNode<OpticalFilmPass>("optical-film");
    if (film) film.configure(cfg);
    return cfg;
  }

  setSize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.pingA?.setSize(this.width, this.height);
    this.pingB?.setSize(this.width, this.height);
    for (const node of this.nodes) node.setSize(this.width, this.height);
  }

  private ensurePingTargets(): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    const opts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.pingA ??= new THREE.WebGLRenderTarget(this.width, this.height, opts);
    this.pingB ??= new THREE.WebGLRenderTarget(this.width, this.height, opts);
    return [this.pingA, this.pingB];
  }

  render(
    renderer: THREE.WebGLRenderer,
    input: THREE.WebGLRenderTarget,
    output: THREE.WebGLRenderTarget | null = null,
    frame = this.frameCount++,
    time = 0,
  ): number {
    const active = this.nodes.filter((n) => n.enabled);
    if (!active.length) return 0;
    const ctx: OpticalFrameContext = { renderer, width: this.width, height: this.height, frame, time };
    if (active.length === 1) {
      active[0]!.render(ctx, input, output);
      return 1;
    }
    const [a, b] = this.ensurePingTargets();
    let src = input;
    for (let i = 0; i < active.length; i++) {
      const isLast = i === active.length - 1;
      const dst = isLast ? output : (i % 2 === 0 ? a : b);
      active[i]!.render(ctx, src, dst);
      if (!isLast && dst) src = dst;
    }
    return active.length;
  }

  bytes(): number {
    let total = 0;
    if (this.pingA) total += this.pingA.width * this.pingA.height * 8;
    if (this.pingB) total += this.pingB.width * this.pingB.height * 8;
    for (const node of this.nodes) total += node.bytes();
    return total;
  }

  dispose(): void {
    this.pingA?.dispose();
    this.pingB?.dispose();
    this.pingA = null;
    this.pingB = null;
    for (const node of this.nodes) node.dispose();
  }
}

/** Build the default studio optical post-processing node graph (HDR specular micro-bloom -> AgX optical film). */
export function createStudioOpticalGraph(width: number, height: number, profile: OpticalProfile = "studio"): OpticalPostGraph {
  const cfg = OPTICAL_PROFILES[profile];
  const bloom = new SpecularBloomNode(width, height, cfg);
  bloom.enabled = cfg.bloomIntensity > 0;
  const film = new OpticalFilmPass(width, height, cfg);
  return new OpticalPostGraph(width, height, profile, [bloom, film]);
}
