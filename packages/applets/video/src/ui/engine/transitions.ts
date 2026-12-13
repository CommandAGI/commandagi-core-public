// ---------------------------------------------------------------------------
// Transition registry
// ---------------------------------------------------------------------------
// A transition blends an outgoing frame (u_from) and an incoming frame (u_to)
// by `u_progress` (0 = fully from, 1 = fully to). Each is one GLSL pass.
// ---------------------------------------------------------------------------

import { TransitionKind } from "../../types";

export interface TransitionDef {
  kind: TransitionKind;
  name: string;
  /** Whether this transition exposes a color picker (dip-to-color). */
  hasColor?: boolean;
  /** GLSL body: must `return vec4(...)`. Uses uv, u_from, u_to, u_progress, u_color, u_resolution. */
  glsl?: string;
}

/** Shapes available to the Shape Wipe transition (index = u_shape). */
export const SHAPE_WIPE_SHAPES: string[] = [
  "Circle",
  "Square",
  "Diamond",
  "Star",
  "Plus",
  "Hexagon",
  "Flower",
  "Blinds",
  "Stripes",
  "Rings",
];

// Shared helpers prepended to every transition program.
export const TRANSITION_HEADER = /* glsl */ `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec4 fromTex(vec2 uv){ return texture(u_from, uv); }
vec4 toTex(vec2 uv){ return texture(u_to, uv); }
// Normalized "fill field" for an arbitrary matte shape: 0 at centre, ~1 at the
// farthest covered point. Revealing where field < progress grows the shape.
float trField(vec2 uv, int shape) {
  vec2 p = uv - 0.5;
  float a = atan(p.y, p.x);
  float r = length(p);
  float f;
  if (shape == 1) f = max(abs(p.x), abs(p.y)) / 0.5;
  else if (shape == 2) f = (abs(p.x) + abs(p.y)) / 0.72;
  else if (shape == 3) f = (r / 0.72) / (0.55 + 0.45 * cos(5.0 * a));
  else if (shape == 4) f = min(abs(p.x), abs(p.y)) / 0.5;
  else if (shape == 5) { float hx = abs(p.x); f = max(hx * 0.866 + abs(p.y) * 0.5, abs(p.y)) / 0.5; }
  else if (shape == 6) f = (r / 0.72) / (0.6 + 0.4 * cos(6.0 * a));
  else if (shape == 7) f = fract((p.x + 0.5) * 6.0);
  else if (shape == 8) f = fract((p.x + p.y + 1.0) * 5.0);
  else if (shape == 9) f = fract(r * 6.0);
  else f = r / 0.72; // circle (0)
  return clamp(f, 0.0, 1.0);
}
`;

export const TRANSITIONS: TransitionDef[] = [
  { kind: "none", name: "None" },
  { kind: "cut", name: "Cut" },
  {
    kind: "crossDissolve",
    name: "Cross Dissolve",
    glsl: `return mix(fromTex(uv), toTex(uv), u_progress);`,
  },
  {
    kind: "fadeToBlack",
    name: "Fade to Black",
    glsl: `if (u_progress < 0.5){ return mix(fromTex(uv), vec4(0,0,0,1), u_progress*2.0); } return mix(vec4(0,0,0,1), toTex(uv), (u_progress-0.5)*2.0);`,
  },
  {
    kind: "fadeToWhite",
    name: "Fade to White",
    glsl: `if (u_progress < 0.5){ return mix(fromTex(uv), vec4(1,1,1,1), u_progress*2.0); } return mix(vec4(1,1,1,1), toTex(uv), (u_progress-0.5)*2.0);`,
  },
  {
    kind: "dipToColor",
    name: "Dip to Color",
    hasColor: true,
    glsl: `vec4 col = vec4(u_color, 1.0); if (u_progress < 0.5){ return mix(fromTex(uv), col, u_progress*2.0); } return mix(col, toTex(uv), (u_progress-0.5)*2.0);`,
  },
  {
    kind: "wipeLeft",
    name: "Wipe Left",
    glsl: `float m = smoothstep(0.0, 0.05, u_progress - uv.x); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "wipeRight",
    name: "Wipe Right",
    glsl: `float m = smoothstep(0.0, 0.05, u_progress - (1.0-uv.x)); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "wipeUp",
    name: "Wipe Up",
    glsl: `float m = smoothstep(0.0, 0.05, u_progress - (1.0-uv.y)); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "wipeDown",
    name: "Wipe Down",
    glsl: `float m = smoothstep(0.0, 0.05, u_progress - uv.y); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "diagonalWipe",
    name: "Diagonal Wipe",
    glsl: `float g = (uv.x + uv.y) * 0.5; float m = smoothstep(0.0, 0.06, u_progress - g); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "barnDoors",
    name: "Barn Doors",
    glsl: `float dx = abs(uv.x - 0.5); float m = smoothstep(0.0, 0.05, u_progress*0.5 - dx); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "iris",
    name: "Iris (Circle)",
    glsl: `float d = distance(uv, vec2(0.5)); float r = u_progress * 0.78; float m = 1.0 - smoothstep(r-0.03, r+0.03, d); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "diamond",
    name: "Diamond",
    glsl: `float d = abs(uv.x-0.5) + abs(uv.y-0.5); float r = u_progress * 1.0; float m = 1.0 - smoothstep(r-0.03, r+0.03, d); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "clockWipe",
    name: "Clock Wipe",
    glsl: `float a = atan(uv.y-0.5, uv.x-0.5); float n = (a + 3.14159265)/6.2831853; float m = smoothstep(0.0, 0.03, u_progress - n); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "pixelDissolve",
    name: "Pixel Dissolve",
    glsl: `float r = hash(floor(uv * vec2(60.0, 34.0))); float m = step(r, u_progress); return mix(fromTex(uv), toTex(uv), m);`,
  },
  {
    kind: "pushLeft",
    name: "Push Left",
    glsl: `if (uv.x < 1.0 - u_progress) return fromTex(vec2(uv.x + u_progress, uv.y)); return toTex(vec2(uv.x - (1.0 - u_progress), uv.y));`,
  },
  {
    kind: "pushRight",
    name: "Push Right",
    glsl: `if (uv.x > u_progress) return fromTex(vec2(uv.x - u_progress, uv.y)); return toTex(vec2(uv.x + (1.0 - u_progress), uv.y));`,
  },
  {
    kind: "slideUp",
    name: "Slide Up",
    glsl: `if (uv.y > 1.0 - u_progress) return toTex(vec2(uv.x, uv.y - (1.0 - u_progress))); return fromTex(uv);`,
  },
  {
    kind: "slideDown",
    name: "Slide Down",
    glsl: `if (uv.y < u_progress) return toTex(vec2(uv.x, uv.y + (1.0 - u_progress))); return fromTex(uv);`,
  },
  {
    kind: "zoomIn",
    name: "Zoom In",
    glsl: `vec2 z = (uv - 0.5) / max(0.001, u_progress) + 0.5; vec4 b = (z.x>=0.0 && z.x<=1.0 && z.y>=0.0 && z.y<=1.0) ? toTex(z) : vec4(0.0); return mix(fromTex(uv), b, smoothstep(0.0,1.0,u_progress));`,
  },
  {
    kind: "zoomBlur",
    name: "Zoom Blur",
    glsl: `vec4 b = vec4(0.0); for (int i=0;i<8;i++){ float t = float(i)/8.0; vec2 d = (uv-0.5) * (1.0 - (1.0-u_progress)*t*0.4); b += toTex(0.5 + d); } b /= 8.0; return mix(fromTex(uv), b, u_progress);`,
  },
  {
    kind: "glitch",
    name: "Glitch",
    glsl: `float r = hash(vec2(floor(uv.y*40.0), floor(u_progress*30.0))); float off = (r-0.5)*0.12*(1.0-abs(u_progress-0.5)*2.0); vec4 a = fromTex(uv+vec2(off,0.0)); vec4 b = toTex(uv+vec2(off,0.0)); return mix(a, b, smoothstep(0.3,0.7,u_progress + (r-0.5)*0.3));`,
  },
  {
    kind: "kineticMatte",
    name: "Kinetic Matte",
    glsl: `float grad = (uv.x*0.6 + uv.y*0.4); float n = hash(floor(uv*vec2(90.0,50.0)))*0.18; float thr = u_progress*1.3 - 0.15; float reveal = 1.0 - smoothstep(thr-0.07, thr+0.07, grad + n); return mix(fromTex(uv), toTex(uv), reveal);`,
  },
  {
    kind: "shapeWipe",
    name: "Shape Wipe",
    glsl: `int sh = int(u_shape + 0.5); float f = trField(uv, sh); float fw = 0.04; float m = 1.0 - smoothstep(u_progress - fw, u_progress + fw, f); m = max(m, smoothstep(0.985, 1.0, u_progress)); return mix(fromTex(uv), toTex(uv), m);`,
  },
];

export const TRANSITION_MAP: Record<string, TransitionDef> = Object.fromEntries(
  TRANSITIONS.map((t) => [t.kind, t]),
);

export function transitionName(kind: TransitionKind): string {
  return TRANSITION_MAP[kind]?.name ?? kind;
}
