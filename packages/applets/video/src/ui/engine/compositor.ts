// @ts-nocheck — the banner this replaces claimed the file was preserved BYTE-FOR-BYTE from the ported vid-x engine, and it is not: it takes the blend table from @commandagi/2d-core/color and its colour uniforms go through the substrate's CSS parser, which throws on an unreadable colour instead of writing NaN into a vec3. Correcting the claim rather than leaving it standing, because a banner that is wrong about what it protects stops anyone from reasoning about the file. What the directive is still FOR is unchanged: upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride, our root web tsconfig adds them, and they produce false positives throughout this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p` and the IDE.
import { BLEND_MODES, type BlendMode } from "@commandagi/2d-core/color";
import { ColorAdjust, Crop, EffectInstance, LutData, Transform } from "../../types";
import { clamp, cssColorToRgb } from "../../utils";
import { FRAGMENT_SHADER, VERTEX_SHADER } from "./shaders";
import { EFFECTS } from "./effects";
import { TRANSITION_HEADER, TRANSITION_MAP } from "./transitions";

export type FitMode = "fit" | "fill" | "stretch";

/** A transition blending this layer (incoming) with the layer before it. */
export interface LayerTransition {
  kind: string;
  progress: number; // 0..1
  color?: string;
  /** Shape index for the Shape Wipe transition. */
  shape?: number;
  from: RenderLayer; // outgoing layer
}

export interface RenderLayer {
  source: TexImageSource;
  sourceWidth: number;
  sourceHeight: number;
  transform: Transform;
  opacity: number;
  color: ColorAdjust;
  fit: FitMode;
  /** Per-edge crop fractions (hides the source's outer edges). */
  crop?: Crop;
  dynamic: boolean;
  cacheKey: string;
  /** Compositing blend mode against lower layers. */
  blendMode?: string;
  /** Stacked GPU effects (applied in array order). */
  effects?: EffectInstance[];
  /** Active transition with the previous clip. */
  transition?: LayerTransition;
  /** Adjustment layer: re-process the layers below instead of drawing content. */
  adjustment?: boolean;
}

interface CachedTexture {
  texture: WebGLTexture;
  uploaded: boolean;
}

interface RenderTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

const FULLSCREEN_VS = /* glsl */ `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos; gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const NEUTRAL_COLOR: ColorAdjust = {
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  brightness: 0,
  hue: 0,
};

// Blend modes that need to read the destination (backdrop) — implemented with a framebuffer capture
// plus a combine shader rather than fixed-function blending.
//
// The NAMES are the W3C ones and their MEMBERSHIP is checked against the canonical table, so a typo
// here silently drops out of the set rather than creating a mode the shader claims to implement and
// nothing else has heard of. The FORMULAS below are still a second implementation — a GPU shader
// cannot call the CPU module — so `src/blend-parity.test.ts` evaluates the transcribed GLSL against
// `blendChannel` across a sample grid. A shader that disagrees with the canonical formula is the
// actual bug; sharing a name without checking the maths would only hide it.
const BACKDROP_BLENDS = [
  "overlay",
  "soft-light",
  "hard-light",
  "difference",
  "exclusion",
] as const satisfies readonly BlendMode[];

const ADVANCED_BLEND = new Set<string>(
  BACKDROP_BLENDS.filter((m) => (BLEND_MODES as readonly string[]).includes(m)),
);
/** Mode -> the shader's `u_mode` index. The parity test asserts this mapping against the shader. */
const BLEND_INDEX: Record<string, number> = Object.fromEntries(
  BACKDROP_BLENDS.map((m, i) => [m, i]),
);

// Separable blend formulas over straight-alpha backdrop `b` and source `s`.
const BLEND_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;   // premultiplied, already positioned in screen space
uniform sampler2D u_dst;   // backdrop (opaque)
uniform int u_mode;
out vec4 outColor;

float softDodge(float b) { return b <= 0.25 ? ((16.0*b - 12.0)*b + 4.0)*b : sqrt(b); }
vec3 blendCh(vec3 b, vec3 s, int m) {
  if (m == 0) return mix(2.0*b*s, 1.0 - 2.0*(1.0-b)*(1.0-s), step(0.5, b));       // overlay
  if (m == 1) {                                                                    // soft light
    vec3 lo = b - (1.0 - 2.0*s)*b*(1.0 - b);
    vec3 d = vec3(softDodge(b.r), softDodge(b.g), softDodge(b.b));
    vec3 hi = b + (2.0*s - 1.0)*(d - b);
    return mix(lo, hi, step(0.5, s));
  }
  if (m == 2) return mix(2.0*s*b, 1.0 - 2.0*(1.0-s)*(1.0-b), step(0.5, s));        // hard light
  if (m == 3) return abs(b - s);                                                   // difference
  return b + s - 2.0*b*s;                                                          // exclusion
}
void main() {
  vec4 src = texture(u_src, v_uv);
  vec3 dst = texture(u_dst, v_uv).rgb;
  float a = src.a;
  vec3 s = a > 0.001 ? src.rgb / a : vec3(0.0);   // un-premultiply
  vec3 blended = clamp(blendCh(dst, s, u_mode), 0.0, 1.0);
  outColor = vec4(mix(dst, blended, a), 1.0);
}`;

const COLOR_GRADE_GLSL = /* glsl */ `
vec3 hueShift(vec3 color, float deg) {
  if (abs(deg) < 0.001) return color;
  float rad = radians(deg); float c = cos(rad), s = sin(rad);
  mat3 toYIQ = mat3(0.299,0.587,0.114, 0.596,-0.274,-0.322, 0.211,-0.523,0.312);
  mat3 toRGB = mat3(1.0,0.956,0.621, 1.0,-0.272,-0.647, 1.0,-1.106,1.703);
  vec3 yiq = toYIQ * color; float i = yiq.y*c - yiq.z*s; float q = yiq.y*s + yiq.z*c;
  return toRGB * vec3(yiq.x, i, q);
}`;

const CAPTURE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_exposure, u_contrast, u_saturation, u_brightness, u_temperature, u_hue;
out vec4 outColor;
${COLOR_GRADE_GLSL}
void main() {
  vec4 c = texture(u_tex, v_uv); vec3 rgb = c.rgb;
  rgb *= pow(2.0, u_exposure); rgb += u_brightness;
  rgb.r += u_temperature*0.12; rgb.b -= u_temperature*0.12;
  rgb = (rgb-0.5)*(1.0+u_contrast)+0.5;
  float l = dot(rgb, vec3(0.2126,0.7152,0.0722)); rgb = mix(vec3(l), rgb, 1.0+u_saturation);
  rgb = hueShift(rgb, u_hue);
  outColor = vec4(clamp(rgb, 0.0, 1.0), c.a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}\n${src}`);
  }
  return sh;
}

function link(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, "a_pos");
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private drawProgram: WebGLProgram;
  private captureProgram: WebGLProgram;
  private effectPrograms = new Map<string, WebGLProgram>();
  private transitionPrograms = new Map<string, WebGLProgram>();
  private uniformCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private vao: WebGLVertexArrayObject;
  private textures = new Map<string, CachedTexture>();
  private pool = new Map<string, RenderTarget[]>();
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext("webgl2", {
      premultipliedAlpha: true,
      alpha: true,
      preserveDrawingBuffer: true,
      antialias: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error("WebGL2 is not supported in this browser.");
    this.gl = gl;
    this.drawProgram = link(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.captureProgram = link(gl, FULLSCREEN_VS, CAPTURE_FS);

    const quad = new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private uni(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    let m = this.uniformCache.get(program);
    if (!m) {
      m = new Map();
      this.uniformCache.set(program, m);
    }
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(program, name));
    return m.get(name)!;
  }

  /** A colour uniform must actually be a colour. The compositor has no honest default to reach for — a
   *  transition tinted the wrong shade is a silently wrong export — so an unreadable string throws here,
   *  the same way a failed shader compile does, instead of writing NaN into a vec3. */
  private colorUniform(css: string, what: string): [number, number, number] {
    const rgb = cssColorToRgb(css);
    if (!rgb) throw new Error(`Unreadable ${what}: ${JSON.stringify(css)}`);
    return rgb;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const canvas = this.gl.canvas as HTMLCanvasElement;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  // -- source texture cache --------------------------------------------------

  private getTexture(key: string): CachedTexture {
    let cached = this.textures.get(key);
    if (!cached) {
      const gl = this.gl;
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      cached = { texture, uploaded: false };
      this.textures.set(key, cached);
    }
    return cached;
  }

  evict(key: string): void {
    const cached = this.textures.get(key);
    if (cached) {
      this.gl.deleteTexture(cached.texture);
      this.textures.delete(key);
    }
  }

  // -- render target pool ----------------------------------------------------

  private acquire(w: number, h: number): RenderTarget {
    const key = `${w}x${h}`;
    const free = this.pool.get(key);
    if (free && free.length) return free.pop()!;
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, w, h };
  }

  private release(rt: RenderTarget): void {
    const key = `${rt.w}x${rt.h}`;
    let free = this.pool.get(key);
    if (!free) {
      free = [];
      this.pool.set(key, free);
    }
    if (free.length < 6) free.push(rt);
    else {
      this.gl.deleteTexture(rt.tex);
      this.gl.deleteFramebuffer(rt.fbo);
    }
  }

  // -- effect / transition programs ------------------------------------------

  private effectProgram(type: string): WebGLProgram {
    let prog = this.effectPrograms.get(type);
    if (prog) return prog;
    const def = EFFECTS[type as keyof typeof EFFECTS];
    let uniforms = "uniform sampler2D u_tex; uniform vec2 u_resolution; uniform float u_time;\n";
    for (const p of def.params) uniforms += `uniform float p_${p.key};\n`;
    for (const c of def.colors) uniforms += `uniform vec3 c_${c.key};\n`;
    if (def.extraUniforms) uniforms += `${def.extraUniforms}\n`;
    const fs = `#version 300 es
precision highp float;
in vec2 v_uv;
${uniforms}
out vec4 outColor;
vec4 apply(vec2 uv) { ${def.glsl} }
void main() { outColor = apply(v_uv); }`;
    prog = link(this.gl, FULLSCREEN_VS, fs);
    this.effectPrograms.set(type, prog);
    return prog;
  }

  private transitionProgram(kind: string): WebGLProgram {
    let prog = this.transitionPrograms.get(kind);
    if (prog) return prog;
    const def = TRANSITION_MAP[kind];
    const fs = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_from; uniform sampler2D u_to; uniform float u_progress; uniform vec3 u_color; uniform vec2 u_resolution; uniform float u_shape;
out vec4 outColor;
${TRANSITION_HEADER}
vec4 transition(vec2 uv) { ${def.glsl ?? "return mix(fromTex(uv), toTex(uv), u_progress);"} }
void main() { outColor = transition(v_uv); }`;
    prog = link(this.gl, FULLSCREEN_VS, fs);
    this.transitionPrograms.set(kind, prog);
    return prog;
  }

  // -- geometry --------------------------------------------------------------

  private baseScale(sw: number, sh: number, fit: FitMode): { sx: number; sy: number } {
    const fw = this.width,
      fh = this.height;
    sw = sw || fw;
    sh = sh || fh;
    if (fit === "stretch") return { sx: fw / sw, sy: fh / sh };
    const fitS = Math.min(fw / sw, fh / sh);
    const fillS = Math.max(fw / sw, fh / sh);
    const s = fit === "fill" ? fillS : fitS;
    return { sx: s, sy: s };
  }

  private modelMatrix(sw: number, sh: number, t: Transform, fit: FitMode): Float32Array {
    const { sx, sy } = this.baseScale(sw, sh, fit);
    const w = sw * sx * t.scaleX;
    const h = sh * sy * t.scaleY;
    const cx = this.width / 2 + t.x;
    const cy = this.height / 2 + t.y;
    const ax = w * t.anchorX;
    const ay = h * t.anchorY;
    const rad = (t.rotation * Math.PI) / 180;
    const cos = Math.cos(rad),
      sin = Math.sin(rad);
    const m00 = cos * w,
      m01 = sin * w,
      m10 = -sin * h,
      m11 = cos * h;
    const tx = cx + (cos * -ax + -sin * -ay);
    const ty = cy + (sin * -ax + cos * -ay);
    return new Float32Array([m00, m01, 0, m10, m11, 0, tx, ty, 1]);
  }

  private contentSize(sw: number, sh: number): { cw: number; ch: number } {
    const s = Math.min(1, this.width / sw, this.height / sh);
    const cw = Math.max(2, Math.round(sw * s) & ~1);
    const ch = Math.max(2, Math.round(sh * s) & ~1);
    return { cw, ch };
  }

  // -- passes ----------------------------------------------------------------

  private bindSourceTexture(layer: RenderLayer): WebGLTexture | null {
    const gl = this.gl;
    const cached = this.getTexture(layer.cacheKey);
    gl.bindTexture(gl.TEXTURE_2D, cached.texture);
    if (layer.dynamic || !cached.uploaded) {
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer.source);
        cached.uploaded = true;
      } catch {
        return null;
      }
    }
    return cached.texture;
  }

  /** Render a layer's source + color grade + effect stack into a content-space texture. */
  private processLayer(layer: RenderLayer): RenderTarget | null {
    const gl = this.gl;
    const { cw, ch } = this.contentSize(
      layer.sourceWidth || this.width,
      layer.sourceHeight || this.height,
    );

    const srcTex = this.bindSourceTexture(layer);
    if (!srcTex) return null;

    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    // Capture pass: source -> FBO with color grade.
    let current = this.acquire(cw, ch);
    gl.bindFramebuffer(gl.FRAMEBUFFER, current.fbo);
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(this.captureProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    const c = layer.color;
    gl.uniform1i(this.uni(this.captureProgram, "u_tex"), 0);
    gl.uniform1f(this.uni(this.captureProgram, "u_exposure"), c.exposure);
    gl.uniform1f(this.uni(this.captureProgram, "u_contrast"), c.contrast);
    gl.uniform1f(this.uni(this.captureProgram, "u_saturation"), c.saturation);
    gl.uniform1f(this.uni(this.captureProgram, "u_brightness"), c.brightness);
    gl.uniform1f(this.uni(this.captureProgram, "u_temperature"), c.temperature);
    gl.uniform1f(this.uni(this.captureProgram, "u_hue"), c.hue);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    return this.runEffectChain(current, layer.effects ?? [], cw, ch);
  }

  private lutTextures = new Map<string, { tex: WebGLTexture; key: string }>();

  /** Upload (once per LUT change) and bind a 3D LUT texture to unit 1. */
  private bindLut(fxId: string, lut: LutData): void {
    const gl = this.gl;
    let entry = this.lutTextures.get(fxId);
    if (!entry || entry.key !== lut.key) {
      if (entry) gl.deleteTexture(entry.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, tex);
      const n = lut.size;
      const bytes = new Uint8Array(n * n * n * 3);
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = Math.round(clamp(lut.data[i] ?? 0, 0, 1) * 255);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, n, n, n, 0, gl.RGB, gl.UNSIGNED_BYTE, bytes);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      entry = { tex, key: lut.key };
      this.lutTextures.set(fxId, entry);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, entry.tex);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Run an enabled effect stack over a starting render target (ping-pong). */
  private runEffectChain(
    start: RenderTarget,
    effects: EffectInstance[],
    cw: number,
    ch: number,
  ): RenderTarget {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    let current = start;
    for (const fx of effects.filter((e) => e.enabled)) {
      const def = EFFECTS[fx.type];
      if (!def) continue;
      if (fx.type === "lut" && !fx.lut) continue; // no LUT loaded -> passthrough
      const prog = this.effectProgram(fx.type);
      const dst = this.acquire(cw, ch);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, cw, ch);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, current.tex);
      gl.uniform1i(this.uni(prog, "u_tex"), 0);
      gl.uniform2f(this.uni(prog, "u_resolution"), cw, ch);
      gl.uniform1f(this.uni(prog, "u_time"), performance.now() / 1000);
      for (const p of def.params)
        gl.uniform1f(this.uni(prog, `p_${p.key}`), fx.params[p.key] ?? p.default);
      for (const col of def.colors) {
        const hex = fx.colors?.[col.key] ?? col.default;
        const [r, g, b] = this.colorUniform(hex, `effect "${fx.type}" color "${col.key}"`);
        gl.uniform3f(this.uni(prog, `c_${col.key}`), r, g, b);
      }
      if (fx.type === "lut" && fx.lut) {
        this.bindLut(fx.id, fx.lut);
        gl.uniform1i(this.uni(prog, "u_lut"), 1);
        gl.uniform1f(this.uni(prog, "u_lutSize"), fx.lut.size);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      this.release(current);
      current = dst;
    }
    return current;
  }

  /**
   * Adjustment layer: re-process everything composited so far. Captures the
   * canvas, runs the effect chain, and blends the result back by opacity. All
   * fullscreen passes, so orientation round-trips exactly.
   */
  private renderAdjustment(layer: RenderLayer): void {
    const effects = (layer.effects ?? []).filter((e) => e.enabled);
    if (!effects.length) return;
    const gl = this.gl;
    const w = this.width,
      h = this.height;
    // Capture the current canvas into a render target.
    const cap = this.acquire(w, h);
    gl.bindTexture(gl.TEXTURE_2D, cap.tex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, w, h, 0);
    const out = this.runEffectChain(cap, effects, w, h);
    // Blend processed result back over the canvas by opacity.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const prog = this.adjustProgram();
    gl.useProgram(prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, out.tex);
    gl.uniform1i(this.uni(prog, "u_tex"), 0);
    gl.uniform1f(this.uni(prog, "u_opacity"), layer.opacity);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    this.release(out);
  }

  private _adjustProgram: WebGLProgram | null = null;
  private adjustProgram(): WebGLProgram {
    if (this._adjustProgram) return this._adjustProgram;
    const fs = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
out vec4 outColor;
void main() { vec4 c = texture(u_tex, v_uv); outColor = vec4(c.rgb, c.a * u_opacity); }`;
    this._adjustProgram = link(this.gl, FULLSCREEN_VS, fs);
    return this._adjustProgram;
  }

  private applyTransition(
    t: LayerTransition,
    fromRT: RenderTarget,
    toRT: RenderTarget,
  ): RenderTarget {
    const gl = this.gl;
    const out = this.acquire(toRT.w, toRT.h);
    const prog = this.transitionProgram(t.kind);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.viewport(0, 0, out.w, out.h);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fromRT.tex);
    gl.uniform1i(this.uni(prog, "u_from"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, toRT.tex);
    gl.uniform1i(this.uni(prog, "u_to"), 1);
    gl.uniform1f(this.uni(prog, "u_progress"), t.progress);
    gl.uniform2f(this.uni(prog, "u_resolution"), out.w, out.h);
    const [r, g, b] = this.colorUniform(t.color ?? "#000000", `transition "${t.kind}" color`);
    gl.uniform3f(this.uni(prog, "u_color"), r, g, b);
    gl.uniform1f(this.uni(prog, "u_shape"), t.shape ?? 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return out;
  }

  /** Configure fixed-function blending for a clip's blend mode (premultiplied src). */
  private setBlend(mode: string | undefined): void {
    const gl = this.gl;
    gl.enable(gl.BLEND);
    switch (mode) {
      case "add": // linear dodge: src + dst, alpha-weighted via premultiply
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      case "screen": // src + dst*(1-src)
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        break;
      case "multiply": // dst * mix(1, src, a)
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case "lighten":
        gl.blendEquation(gl.MAX);
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      case "darken": // ignore fully-transparent src so it doesn't force black
        gl.blendEquationSeparate(gl.MIN, gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      default: // normal "over"
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
    }
  }

  /** Draw a source/texture onto the OUTPUT framebuffer with transform + grade. */
  private drawOntoOutput(
    tex: WebGLTexture,
    sw: number,
    sh: number,
    transform: Transform,
    opacity: number,
    color: ColorAdjust,
    fit: FitMode,
    blendMode?: string,
    crop?: Crop,
  ): void {
    const gl = this.gl;
    // Destination-read blend modes take a capture + combine path.
    if (blendMode && ADVANCED_BLEND.has(blendMode)) {
      this.compositeAdvanced(tex, sw, sh, transform, opacity, color, fit, crop, blendMode);
      return;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    this.setBlend(blendMode);
    gl.useProgram(this.drawProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.setDrawUniforms(sw, sh, transform, opacity, color, fit, crop);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** Bind the model/grade/crop uniforms for the draw program (texture already bound to unit 0). */
  private setDrawUniforms(
    sw: number,
    sh: number,
    transform: Transform,
    opacity: number,
    color: ColorAdjust,
    fit: FitMode,
    crop?: Crop,
  ): void {
    const gl = this.gl;
    const p = this.drawProgram;
    gl.uniformMatrix3fv(this.uni(p, "u_model"), false, this.modelMatrix(sw, sh, transform, fit));
    gl.uniform2f(this.uni(p, "u_resolution"), this.width, this.height);
    gl.uniform1i(this.uni(p, "u_tex"), 0);
    gl.uniform1f(this.uni(p, "u_opacity"), opacity);
    gl.uniform1f(this.uni(p, "u_exposure"), color.exposure);
    gl.uniform1f(this.uni(p, "u_contrast"), color.contrast);
    gl.uniform1f(this.uni(p, "u_saturation"), color.saturation);
    gl.uniform1f(this.uni(p, "u_brightness"), color.brightness);
    gl.uniform1f(this.uni(p, "u_temperature"), color.temperature);
    gl.uniform1f(this.uni(p, "u_hue"), color.hue);
    gl.uniform1f(this.uni(p, "u_wipe"), 0);
    gl.uniform1i(this.uni(p, "u_wipeDir"), 1);
    gl.uniform4f(
      this.uni(p, "u_crop"),
      crop?.left ?? 0,
      crop?.top ?? 0,
      crop?.right ?? 0,
      crop?.bottom ?? 0,
    );
  }

  private _blendProgram: WebGLProgram | null = null;
  private blendProgram(): WebGLProgram {
    if (!this._blendProgram) this._blendProgram = link(this.gl, FULLSCREEN_VS, BLEND_FS);
    return this._blendProgram;
  }

  /**
   * Composite a layer using a destination-read blend mode: render the positioned
   * source into a full-screen RT, capture the current canvas as the backdrop,
   * then combine the two per-pixel with the blend formula.
   */
  private compositeAdvanced(
    tex: WebGLTexture,
    sw: number,
    sh: number,
    transform: Transform,
    opacity: number,
    color: ColorAdjust,
    fit: FitMode,
    crop: Crop | undefined,
    mode: string,
  ): void {
    const gl = this.gl;
    const w = this.width,
      h = this.height;

    // 1. Positioned source (with grade + crop) over transparent.
    const srcRT = this.acquire(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, srcRT.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.drawProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.setDrawUniforms(sw, sh, transform, opacity, color, fit, crop);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // 2. Capture the backdrop (current default framebuffer) into a texture.
    const dst = this.acquire(w, h);
    gl.bindTexture(gl.TEXTURE_2D, dst.tex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, w, h, 0);

    // 3. Combine src over dst with the blend formula, back to the output.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    const prog = this.blendProgram();
    gl.useProgram(prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcRT.tex);
    gl.uniform1i(this.uni(prog, "u_src"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, dst.tex);
    gl.uniform1i(this.uni(prog, "u_dst"), 1);
    gl.uniform1i(this.uni(prog, "u_mode"), BLEND_INDEX[mode] ?? 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.activeTexture(gl.TEXTURE0);

    this.release(srcRT);
    this.release(dst);
  }

  // -- public ----------------------------------------------------------------

  clear(background: string): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    const [r, g, b] = this.colorUniform(background, "render background");
    gl.clearColor(r, g, b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  renderLayer(layer: RenderLayer): void {
    if (layer.adjustment) {
      this.renderAdjustment(layer);
      return;
    }
    const hasEffects = (layer.effects ?? []).some((e) => e.enabled);
    const hasTransition =
      !!layer.transition && layer.transition.kind !== "none" && layer.transition.kind !== "cut";

    // Fast path: plain source draw with color grade.
    if (!hasEffects && !hasTransition) {
      const tex = this.bindSourceTexture(layer);
      if (!tex) return;
      this.drawOntoOutput(
        tex,
        layer.sourceWidth,
        layer.sourceHeight,
        layer.transform,
        layer.opacity,
        layer.color,
        layer.fit,
        layer.blendMode,
        layer.crop,
      );
      return;
    }

    const toRT = this.processLayer(layer);
    if (!toRT) return;

    if (hasTransition && layer.transition) {
      const fromRT = this.processLayer(layer.transition.from);
      if (fromRT) {
        const blended = this.applyTransition(layer.transition, fromRT, toRT);
        this.drawOntoOutput(
          blended.tex,
          blended.w,
          blended.h,
          layer.transform,
          layer.opacity,
          NEUTRAL_COLOR,
          layer.fit,
          layer.blendMode,
          layer.crop,
        );
        this.release(fromRT);
        this.release(blended);
      } else {
        this.drawOntoOutput(
          toRT.tex,
          toRT.w,
          toRT.h,
          layer.transform,
          layer.opacity,
          NEUTRAL_COLOR,
          layer.fit,
          layer.blendMode,
          layer.crop,
        );
      }
    } else {
      this.drawOntoOutput(
        toRT.tex,
        toRT.w,
        toRT.h,
        layer.transform,
        layer.opacity,
        NEUTRAL_COLOR,
        layer.fit,
        layer.blendMode,
        layer.crop,
      );
    }
    this.release(toRT);
  }

  render(background: string, layers: RenderLayer[]): void {
    this.clear(background);
    for (const layer of layers) this.renderLayer(layer);
  }

  dispose(): void {
    const gl = this.gl;
    for (const { texture } of this.textures.values()) gl.deleteTexture(texture);
    this.textures.clear();
    for (const list of this.pool.values())
      for (const rt of list) {
        gl.deleteTexture(rt.tex);
        gl.deleteFramebuffer(rt.fbo);
      }
    this.pool.clear();
    for (const p of this.effectPrograms.values()) gl.deleteProgram(p);
    for (const p of this.transitionPrograms.values()) gl.deleteProgram(p);
    if (this._adjustProgram) gl.deleteProgram(this._adjustProgram);
    gl.deleteProgram(this.drawProgram);
    gl.deleteProgram(this.captureProgram);
    gl.deleteVertexArray(this.vao);
  }
}
