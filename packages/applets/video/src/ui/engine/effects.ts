// ---------------------------------------------------------------------------
// Effect registry
// ---------------------------------------------------------------------------
// Each effect is a single fullscreen GLSL pass. The registry declares its
// parameters (for UI + uniforms) and a fragment snippet that returns the
// processed color. The compositor compiles one program per effect type and
// runs them as a ping-pong chain over each clip's rendered texture.
// ---------------------------------------------------------------------------

import { EffectInstance, EffectType } from "../../types";
import { uid } from "../../utils";

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
}
export interface ColorSpec {
  key: string;
  label: string;
  default: string;
}
export interface EffectDef {
  type: EffectType;
  name: string;
  category: "Color" | "Blur" | "Stylize" | "Distort" | "Keying" | "Mask";
  params: ParamSpec[];
  colors: ColorSpec[];
  /** GLSL body: must `return vec4(...)`. May use `uv`, `u_tex`, `u_resolution`, `u_time`, params (p_<key>), colors (c_<key>). */
  glsl: string;
  /** Extra uniform declarations injected into the fragment shader (e.g. a sampler3D). */
  extraUniforms?: string;
}

const P = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  def: number,
): ParamSpec => ({ key, label, min, max, step, default: def });

export const EFFECTS: Record<EffectType, EffectDef> = {
  brightnessContrast: {
    type: "brightnessContrast",
    name: "Brightness / Contrast",
    category: "Color",
    params: [
      P("brightness", "Brightness", -1, 1, 0.01, 0),
      P("contrast", "Contrast", -1, 1, 0.01, 0),
    ],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); vec3 rgb = c.rgb + p_brightness; rgb = (rgb - 0.5) * (1.0 + p_contrast) + 0.5; return vec4(rgb, c.a);`,
  },
  saturation: {
    type: "saturation",
    name: "Saturation",
    category: "Color",
    params: [P("amount", "Amount", -1, 1, 0.01, 0)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); float l = dot(c.rgb, vec3(0.2126,0.7152,0.0722)); return vec4(mix(vec3(l), c.rgb, 1.0 + p_amount), c.a);`,
  },
  hueRotate: {
    type: "hueRotate",
    name: "Hue Rotate",
    category: "Color",
    params: [P("degrees", "Degrees", -180, 180, 1, 0)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); float a = radians(p_degrees); float co=cos(a), s=sin(a);
      mat3 m = mat3(0.299,0.587,0.114, 0.299,0.587,0.114, 0.299,0.587,0.114) +
        co * mat3(0.701,-0.587,-0.114, -0.299,0.413,-0.114, -0.300,-0.588,0.886) +
        s * mat3(0.168,0.330,-0.497, -0.328,0.035,0.292, 1.250,-1.050,-0.203);
      return vec4(clamp(m * c.rgb, 0.0, 1.0), c.a);`,
  },
  gaussianBlur: {
    type: "gaussianBlur",
    name: "Gaussian Blur",
    category: "Blur",
    params: [P("radius", "Radius", 0, 24, 0.5, 4)],
    colors: [],
    glsl: `vec2 px = (1.0/u_resolution) * p_radius; vec4 sum = vec4(0.0); float wsum = 0.0;
      for (int i=-3;i<=3;i++){ for (int j=-3;j<=3;j++){ float w = exp(-float(i*i+j*j)/6.0);
        sum += texture(u_tex, uv + vec2(float(i),float(j))*px) * w; wsum += w; } }
      return sum / wsum;`,
  },
  sharpen: {
    type: "sharpen",
    name: "Sharpen",
    category: "Blur",
    params: [P("amount", "Amount", 0, 3, 0.05, 0.6)],
    colors: [],
    glsl: `vec2 px = 1.0/u_resolution; vec4 c = texture(u_tex, uv);
      vec4 b = (texture(u_tex,uv+vec2(px.x,0.0))+texture(u_tex,uv-vec2(px.x,0.0))+texture(u_tex,uv+vec2(0.0,px.y))+texture(u_tex,uv-vec2(0.0,px.y)))*0.25;
      return vec4(c.rgb + (c.rgb - b.rgb) * p_amount, c.a);`,
  },
  pixelate: {
    type: "pixelate",
    name: "Pixelate",
    category: "Stylize",
    params: [P("size", "Block size", 1, 80, 1, 12)],
    colors: [],
    glsl: `vec2 s = vec2(max(1.0,p_size))/u_resolution; vec2 uvp = (floor(uv/s)+0.5)*s; return texture(u_tex, uvp);`,
  },
  chromaKey: {
    type: "chromaKey",
    name: "Green Screen (Chroma Key)",
    category: "Keying",
    params: [
      P("similarity", "Similarity", 0, 1, 0.01, 0.35),
      P("smoothness", "Smoothness", 0, 1, 0.01, 0.1),
      P("spill", "Spill removal", 0, 1, 0.01, 0.5),
    ],
    colors: [{ key: "key", label: "Key color", default: "#00ff00" }],
    glsl: `vec4 c = texture(u_tex, uv); float d = distance(c.rgb, c_key);
      float a = smoothstep(p_similarity, p_similarity + p_smoothness + 0.001, d);
      vec3 rgb = c.rgb; float g = rgb.g - max(rgb.r, rgb.b); rgb.g -= max(0.0, g) * p_spill;
      return vec4(rgb, c.a * a);`,
  },
  twist: {
    type: "twist",
    name: "Twist / Swirl",
    category: "Distort",
    params: [
      P("angle", "Angle", -6.28, 6.28, 0.05, 2.0),
      P("radius", "Radius", 0.05, 1.0, 0.01, 0.5),
    ],
    colors: [],
    glsl: `vec2 ctr = vec2(0.5); vec2 d = uv - ctr; float r = length(d);
      float a = p_angle * smoothstep(p_radius, 0.0, r); float s=sin(a), co=cos(a);
      vec2 ruv = ctr + mat2(co,-s,s,co) * d; return texture(u_tex, ruv);`,
  },
  wave: {
    type: "wave",
    name: "Wave Warp",
    category: "Distort",
    params: [
      P("amp", "Amplitude", 0, 0.1, 0.001, 0.02),
      P("freq", "Frequency", 1, 60, 1, 18),
      P("speed", "Speed", 0, 8, 0.1, 2),
    ],
    colors: [],
    glsl: `vec2 w = uv; w.x += sin(uv.y*p_freq + u_time*p_speed)*p_amp; w.y += cos(uv.x*p_freq + u_time*p_speed)*p_amp; return texture(u_tex, w);`,
  },
  mirror: {
    type: "mirror",
    name: "Mirror / Kaleidoscope",
    category: "Distort",
    params: [P("axis", "Mode", 0, 3, 1, 0)],
    colors: [],
    glsl: `vec2 m = uv;
      if (p_axis < 0.5) { m.x = uv.x > 0.5 ? 1.0-uv.x : uv.x; }
      else if (p_axis < 1.5) { m.x = uv.x < 0.5 ? 1.0-uv.x : uv.x; }
      else if (p_axis < 2.5) { m.y = uv.y > 0.5 ? 1.0-uv.y : uv.y; }
      else { m.x = uv.x > 0.5 ? 1.0-uv.x : uv.x; m.y = uv.y > 0.5 ? 1.0-uv.y : uv.y; }
      return texture(u_tex, m);`,
  },
  vignette: {
    type: "vignette",
    name: "Vignette",
    category: "Stylize",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.6), P("radius", "Radius", 0.1, 1.2, 0.01, 0.75)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); float d = distance(uv, vec2(0.5));
      float v = smoothstep(p_radius, p_radius-0.45, d); c.rgb *= mix(1.0, v, p_amount); return c;`,
  },
  glow: {
    type: "glow",
    name: "Glow / Bloom",
    category: "Stylize",
    params: [P("amount", "Amount", 0, 2, 0.01, 0.7), P("threshold", "Threshold", 0, 1, 0.01, 0.55)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); vec3 g = vec3(0.0); vec2 px = (1.0/u_resolution)*3.0;
      for (int i=-3;i<=3;i++){ for (int j=-3;j<=3;j++){ vec3 s = texture(u_tex, uv + vec2(float(i),float(j))*px).rgb;
        float l = dot(s, vec3(0.299,0.587,0.114)); g += max(vec3(0.0), s - vec3(p_threshold)) * step(p_threshold, l); } }
      g /= 49.0; return vec4(c.rgb + g * p_amount * 4.0, c.a);`,
  },
  grayscale: {
    type: "grayscale",
    name: "Grayscale",
    category: "Color",
    params: [P("amount", "Amount", 0, 1, 0.01, 1)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); float l = dot(c.rgb, vec3(0.299,0.587,0.114)); return vec4(mix(c.rgb, vec3(l), p_amount), c.a);`,
  },
  sepia: {
    type: "sepia",
    name: "Sepia",
    category: "Color",
    params: [P("amount", "Amount", 0, 1, 0.01, 1)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); vec3 s = vec3(dot(c.rgb, vec3(0.393,0.769,0.189)), dot(c.rgb, vec3(0.349,0.686,0.168)), dot(c.rgb, vec3(0.272,0.534,0.131))); return vec4(mix(c.rgb, s, p_amount), c.a);`,
  },
  invert: {
    type: "invert",
    name: "Invert",
    category: "Color",
    params: [P("amount", "Amount", 0, 1, 0.01, 1)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); return vec4(mix(c.rgb, 1.0 - c.rgb, p_amount), c.a);`,
  },
  posterize: {
    type: "posterize",
    name: "Posterize",
    category: "Stylize",
    params: [P("levels", "Levels", 2, 16, 1, 6)],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); float n = max(2.0, p_levels); return vec4(floor(c.rgb * n)/n, c.a);`,
  },
  edges: {
    type: "edges",
    name: "Edge Detect",
    category: "Stylize",
    params: [P("amount", "Amount", 0, 3, 0.05, 1)],
    colors: [],
    glsl: `vec2 px = 1.0/u_resolution;
      float gx=0.0, gy=0.0; float lum;
      lum = dot(texture(u_tex, uv+vec2(-px.x,-px.y)).rgb, vec3(0.299,0.587,0.114)); gx += -lum; gy += -lum;
      lum = dot(texture(u_tex, uv+vec2(0.0,-px.y)).rgb, vec3(0.299,0.587,0.114)); gy += -2.0*lum;
      lum = dot(texture(u_tex, uv+vec2(px.x,-px.y)).rgb, vec3(0.299,0.587,0.114)); gx += lum; gy += -lum;
      lum = dot(texture(u_tex, uv+vec2(-px.x,0.0)).rgb, vec3(0.299,0.587,0.114)); gx += -2.0*lum;
      lum = dot(texture(u_tex, uv+vec2(px.x,0.0)).rgb, vec3(0.299,0.587,0.114)); gx += 2.0*lum;
      lum = dot(texture(u_tex, uv+vec2(-px.x,px.y)).rgb, vec3(0.299,0.587,0.114)); gx += -lum; gy += lum;
      lum = dot(texture(u_tex, uv+vec2(0.0,px.y)).rgb, vec3(0.299,0.587,0.114)); gy += 2.0*lum;
      lum = dot(texture(u_tex, uv+vec2(px.x,px.y)).rgb, vec3(0.299,0.587,0.114)); gx += lum; gy += lum;
      float g = length(vec2(gx,gy)) * p_amount; return vec4(vec3(g), texture(u_tex, uv).a);`,
  },
  chromaticAberration: {
    type: "chromaticAberration",
    name: "Chromatic Aberration",
    category: "Distort",
    params: [P("amount", "Amount", 0, 0.04, 0.001, 0.008)],
    colors: [],
    glsl: `vec2 dir = uv - 0.5; float r = texture(u_tex, uv - dir*p_amount).r; float g = texture(u_tex, uv).g; float b = texture(u_tex, uv + dir*p_amount).b; return vec4(r,g,b, texture(u_tex, uv).a);`,
  },
  bulge: {
    type: "bulge",
    name: "Bulge / Pinch",
    category: "Distort",
    params: [
      P("strength", "Strength", -1, 1, 0.01, 0.5),
      P("radius", "Radius", 0.1, 1.0, 0.01, 0.5),
    ],
    colors: [],
    glsl: `vec2 d = uv - 0.5; float r = clamp(length(d)/p_radius, 0.0, 1.0); float k = 1.0 - p_strength*(1.0 - r*r); return texture(u_tex, 0.5 + d*k);`,
  },
  colorWheels: {
    type: "colorWheels",
    name: "3-Way Color (Lift / Gamma / Gain)",
    category: "Color",
    params: [
      P("lift", "Lift (shadows)", -0.5, 0.5, 0.01, 0),
      P("gamma", "Gamma (mids)", 0.2, 3, 0.01, 1),
      P("gain", "Gain (highs)", 0, 2, 0.01, 1),
    ],
    colors: [
      { key: "shadows", label: "Shadows tint", default: "#808080" },
      { key: "mids", label: "Midtones tint", default: "#808080" },
      { key: "highs", label: "Highlights tint", default: "#808080" },
    ],
    glsl: `vec4 cc = texture(u_tex, uv); vec3 rgb = cc.rgb;
      vec3 ts = (c_shadows - 0.5) * 2.0; vec3 tm = (c_mids - 0.5) * 2.0; vec3 th = (c_highs - 0.5) * 2.0;
      rgb += (p_lift + ts * 0.5) * (1.0 - rgb);
      rgb *= (p_gain + th * 0.5);
      vec3 g = max(vec3(0.04), vec3(p_gamma) - tm * 0.5);
      rgb = pow(max(rgb, 0.0), 1.0 / g);
      return vec4(clamp(rgb, 0.0, 1.0), cc.a);`,
  },
  duotone: {
    type: "duotone",
    name: "Duotone",
    category: "Color",
    params: [],
    colors: [
      { key: "dark", label: "Shadows", default: "#1a1040" },
      { key: "light", label: "Highlights", default: "#ff7e4f" },
    ],
    glsl: `vec4 c = texture(u_tex, uv); float l = dot(c.rgb, vec3(0.299,0.587,0.114)); return vec4(mix(c_dark, c_light, l), c.a);`,
  },
  mask: {
    type: "mask",
    name: "Shape Mask",
    category: "Mask",
    params: [
      P("shape", "Shape (0 rect / 1 ellipse)", 0, 1, 1, 1),
      P("cx", "Center X", 0, 1, 0.01, 0.5),
      P("cy", "Center Y", 0, 1, 0.01, 0.5),
      P("width", "Width", 0.02, 2, 0.01, 0.6),
      P("height", "Height", 0.02, 2, 0.01, 0.6),
      P("feather", "Feather", 0, 0.5, 0.005, 0.04),
      P("invert", "Invert", 0, 1, 1, 0),
    ],
    colors: [],
    glsl: `vec4 c = texture(u_tex, uv); vec2 pp = uv - vec2(p_cx, p_cy); float m;
      if (p_shape < 0.5) { vec2 d = abs(pp) - vec2(p_width*0.5, p_height*0.5); float dist = max(d.x, d.y); m = 1.0 - smoothstep(-p_feather, p_feather, dist); }
      else { vec2 q = pp / vec2(max(0.001, p_width*0.5), max(0.001, p_height*0.5)); float dist = (length(q) - 1.0) * min(p_width, p_height) * 0.5; m = 1.0 - smoothstep(-p_feather, p_feather, dist); }
      if (p_invert > 0.5) m = 1.0 - m;
      return vec4(c.rgb, c.a * m);`,
  },
  // 3D LUT colour grade. The cube texture is bound to unit 1 by the compositor;
  // u_lutSize lets us apply the standard half-texel inset for correct sampling.
  lut: {
    type: "lut",
    name: "LUT (.cube)",
    category: "Color",
    params: [P("amount", "Amount", 0, 1, 0.01, 1)],
    colors: [],
    extraUniforms: "uniform highp sampler3D u_lut; uniform float u_lutSize;",
    glsl: `vec4 c = texture(u_tex, uv);
      vec3 src = clamp(c.rgb, 0.0, 1.0);
      vec3 uvw = src * ((u_lutSize - 1.0) / u_lutSize) + (0.5 / u_lutSize);
      vec3 graded = texture(u_lut, uvw).rgb;
      return vec4(mix(src, graded, p_amount), c.a);`,
  },
};

export const EFFECT_LIST: EffectDef[] = Object.values(EFFECTS);

export function effectCategories(): { category: string; effects: EffectDef[] }[] {
  const cats = ["Mask", "Keying", "Color", "Blur", "Stylize", "Distort"];
  return cats.map((category) => ({
    category,
    effects: EFFECT_LIST.filter((e) => e.category === category),
  }));
}

/** Create an effect instance pre-filled with default params/colors. */
export function createEffect(type: EffectType): EffectInstance {
  const def = EFFECTS[type];
  const params: Record<string, number> = {};
  for (const p of def.params) params[p.key] = p.default;
  const colors: Record<string, string> = {};
  for (const c of def.colors) colors[c.key] = c.default;
  return {
    id: uid("fx"),
    type,
    enabled: true,
    params,
    colors: def.colors.length ? colors : undefined,
  };
}
