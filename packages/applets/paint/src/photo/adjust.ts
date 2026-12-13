/**
 * ADJUSTMENTS — the non-destructive half of the editor.
 *
 * An adjustment is a pure function from a pixel to a pixel, described by DATA (a few numbers on a node),
 * never by baked pixels. That is the whole claim of "non-destructive": the layer stack stores what you
 * asked for, and the picture is recomputed from the original samples every time. Change the exposure of
 * a layer that has four adjustments above it and the original bytes are still the original bytes.
 *
 * ## The one structural decision: LUT where possible, per-pixel where not
 *
 * Most of these are per-CHANNEL and monotonic — levels, curves, exposure, posterize, threshold, invert.
 * For those, `buildLut` samples the function 1024 times per channel and interpolates, which turns a
 * `Math.pow` per sample into a lerp and is the difference between an adjustment that previews live at
 * 24 megapixels and one that does not. The remaining four (HSL, vibrance, colour balance, black and
 * white) mix channels together, so they run per pixel and say so.
 *
 * 1024 entries, not 256: the buffer is float and allowed out of range, so a 256-entry table quantises
 * the very headroom `pixels.ts` exists to preserve. The LUT is indexed over 0..1 and the ends are held.
 */

import { clamp01, linearToSrgb, luma, srgbToLinear } from "@commandagi/2d-core/color";
import type { Surface2D } from "@commandagi/2d-core/image";
import { floatSamples } from "./surface";
import { rgbToHsl, hslToRgb } from "@commandagi/2d-core/color";
import { applyLocalContrast, localReach } from "./local";

// ── The vocabulary ───────────────────────────────────────────────────────────────────────────────

/** A spline control point, both coordinates 0..1. */
export type CurvePoint = readonly [number, number];

/** A tone curve: at least two points, sorted by x. Identity is `[[0,0],[1,1]]`. */
export interface Curve {
  points: CurvePoint[];
}

// Each adjustment's fields are declared once, here: the engine, the code's element (`<levels inBlack={…} />`), the
// op panel that adds the layer and the agent's `photo_add_<type>` / `paint_add_<type>` tool all read these types
// (adjustment-schemas.json, scripts/workbench/schemas.mjs). Every default is the identity.

/** Photographic exposure in STOPS, applied in linear light — see `applyExposure`. */
export interface Exposure {
  type: "exposure";
  /** Exposure in stops: +1 doubles the light. @unit EV @minimum -5 @maximum 5 @step 0.05 @default 0 @widget slider */
  ev: number;
  /** Added to every value after the exposure (lifts or sinks the blacks). @minimum -0.5 @maximum 0.5 @step 0.01 @default 0 @widget slider */
  offset: number;
  /** The midtones' power after the exposure; 1 changes nothing. @exclusiveMinimum 0 @maximum 3 @step 0.01 @default 1 */
  gamma: number;
}

/** Levels: the input black and white points, a midtone gamma, the output range. */
export interface Levels {
  type: "levels";
  /** The channel the levels act on. @default "rgb" */
  channel: "rgb" | "r" | "g" | "b";
  /** The input value that becomes black. @unit % @minimum 0 @maximum 1 @default 0 */
  inBlack: number;
  /** The input value that becomes white. @unit % @minimum 0 @maximum 1 @default 1 */
  inWhite: number;
  /** The midtone gamma; 1 changes nothing. @exclusiveMinimum 0 @maximum 10 @step 0.01 @default 1 */
  gamma: number;
  /** The darkest output value. @unit % @minimum 0 @maximum 1 @default 0 */
  outBlack: number;
  /** The brightest output value. @unit % @minimum 0 @maximum 1 @default 1 */
  outWhite: number;
}

/** Tone curves, the composite and per channel. */
export interface Curves {
  type: "curves";
  /** The composite curve. @default {"points":[[0,0],[1,1]]} */
  rgb: Curve;
  r?: Curve;
  g?: Curve;
  b?: Curve;
}

/** Hue, saturation and lightness. */
export interface Hsl {
  type: "hsl";
  /** The hue turn, in turns of the colour wheel. @unit turn @minimum -0.5 @maximum 0.5 @default 0 @widget slider */
  hue: number;
  /** @unit % @minimum -1 @maximum 1 @default 0 @widget slider */
  saturation: number;
  /** @unit % @minimum -1 @maximum 1 @default 0 @widget slider */
  lightness: number;
}

/** Vibrance (the muted colours more than the saturated ones) and saturation. */
export interface Vibrance {
  type: "vibrance";
  /** @unit % @minimum -1 @maximum 1 @default 0 @widget slider */
  vibrance: number;
  /** @unit % @minimum -1 @maximum 1 @default 0 @widget slider */
  saturation: number;
}

/** Colour balance: cyan–red, magenta–green and yellow–blue shifts of the shadows, the midtones and the highlights. */
export interface ColorBalance {
  type: "colorBalance";
  /** Cyan–red, magenta–green, yellow–blue of the shadows. @items {"minimum": -0.5, "maximum": 0.5} @default [0,0,0] */
  shadows: readonly [number, number, number];
  /** Cyan–red, magenta–green, yellow–blue of the midtones. @items {"minimum": -0.5, "maximum": 0.5} @default [0,0,0] */
  midtones: readonly [number, number, number];
  /** Cyan–red, magenta–green, yellow–blue of the highlights. @items {"minimum": -0.5, "maximum": 0.5} @default [0,0,0] */
  highlights: readonly [number, number, number];
  /** Keep each pixel's luminosity. @default true */
  preserveLuminosity: boolean;
}

/** Black and white: how much each hue adds to the grey. */
export interface BlackWhite {
  type: "blackWhite";
  /** @unit % @minimum -2 @maximum 3 @default 0.4 @widget slider */
  red: number;
  /** @unit % @minimum -2 @maximum 3 @default 0.6 @widget slider */
  yellow: number;
  /** @unit % @minimum -2 @maximum 3 @default 0.4 @widget slider */
  green: number;
  /** @unit % @minimum -2 @maximum 3 @default 0.6 @widget slider */
  cyan: number;
  /** @unit % @minimum -2 @maximum 3 @default 0.2 @widget slider */
  blue: number;
  /** @unit % @minimum -2 @maximum 3 @default 0.8 @widget slider */
  magenta: number;
}

/** Invert every channel. */
export interface Invert {
  type: "invert";
}

/** Threshold: black below the level, white above it. */
export interface Threshold {
  type: "threshold";
  /** The level, as a fraction of white. @unit % @minimum 0 @maximum 1 @default 0.5 @widget slider */
  level: number;
}

/** Posterize: each channel in a few steps. */
export interface Posterize {
  type: "posterize";
  /** The steps per channel. @integer @minimum 2 @maximum 64 @default 4 @widget slider */
  levels: number;
}

export type Adjustment = Exposure | Levels | Curves | Hsl | Vibrance | ColorBalance | BlackWhite | Invert | Threshold | Posterize | Develop;

/**
 * DEVELOP — a photograph's basic edit in one place, as a raw developer states it (Light, Color, Effects). The sliders
 * are in the photographer's units: exposure in stops, the rest -100..100 (grain 0..100). One adjustment, so the code
 * says the whole edit in one tag, as an XMP develop record does.
 */
export interface Develop {
  type: "develop";
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  dehaze: number;
  /** Fine detail (Lightroom's Texture), -100..100: reads a small neighbourhood. */
  texture?: number;
  /** Midtone local contrast (Lightroom's Clarity), -100..100: reads a wide neighbourhood. */
  clarity?: number;
  vignette: number;
  grain: number;
  /** The Edit sections switched off (their sliders kept, not applied): "light", "color", "effects". */
  off?: DevelopSection[];
  /** The black-and-white treatment (the "B&W" profile). */
  monochrome: boolean;
  /** The tone curve after the sliders. */
  curve: Curve;
}

export type AdjustmentType = Adjustment["type"];

/** The develop's sections, each with an on/off switch in Edit. */
export type DevelopSection = "light" | "color" | "effects";

export const ADJUSTMENT_TYPES = [
  "exposure",
  "levels",
  "curves",
  "hsl",
  "vibrance",
  "colorBalance",
  "blackWhite",
  "invert",
  "threshold",
  "posterize",
  "develop",
] as const;

/** A neutral instance of each adjustment — what "add an adjustment layer" starts from. Every default is
 *  the IDENTITY, so adding a layer never changes the picture until the user moves something. */
export function defaultAdjustment(type: AdjustmentType): Adjustment {
  switch (type) {
    case "exposure":
      return { type, ev: 0, offset: 0, gamma: 1 };
    case "levels":
      return { type, channel: "rgb", inBlack: 0, inWhite: 1, gamma: 1, outBlack: 0, outWhite: 1 };
    case "curves":
      return { type, rgb: identityCurve() };
    case "hsl":
      return { type, hue: 0, saturation: 0, lightness: 0 };
    case "vibrance":
      return { type, vibrance: 0, saturation: 0 };
    case "colorBalance":
      return {
        type,
        shadows: [0, 0, 0],
        midtones: [0, 0, 0],
        highlights: [0, 0, 0],
        preserveLuminosity: true,
      };
    case "blackWhite":
      // Photoshop's default mix. It sums to more than 1 on purpose — a straight luma conversion renders
      // a blue sky far darker than a photographer expects, and this is the mix that looks like film.
      return { type, red: 0.4, yellow: 0.6, green: 0.4, cyan: 0.6, blue: 0.2, magenta: 0.8 };
    case "invert":
      return { type };
    case "threshold":
      return { type, level: 0.5 };
    case "posterize":
      return { type, levels: 4 };
    case "develop":
      return {
        type, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0,
        vibrance: 0, saturation: 0, texture: 0, clarity: 0, dehaze: 0, vignette: 0, grain: 0, monochrome: false, curve: identityCurve(),
      };
  }
}

export function identityCurve(): Curve {
  return {
    points: [
      [0, 0],
      [1, 1],
    ],
  };
}

// ── Curves ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Evaluate a tone curve with a MONOTONE cubic (Fritsch–Carlson) interpolant.
 *
 * A natural cubic spline is the obvious choice and it is wrong here: it overshoots between control
 * points, so a curve pulled down in the shadows produces values BELOW the point the user placed, and
 * an S-curve gains a visible wobble in the midtones. Monotone cubic guarantees the interpolant is
 * monotone wherever the data is, which is exactly the property a tone curve must have — a brighter
 * input must never produce a darker output.
 */
export function evalCurve(curve: Curve, x: number): number {
  const p = curve.points;
  if (p.length === 0) return x;
  if (p.length === 1) return p[0]![1];
  if (x <= p[0]![0]) return p[0]![1];
  if (x >= p[p.length - 1]![0]) return p[p.length - 1]![1];

  let i = 0;
  while (i < p.length - 2 && x > p[i + 1]![0]) i++;
  const [x0, y0] = p[i]!;
  const [x1, y1] = p[i + 1]!;
  const h = x1 - x0;
  if (h <= 0) return y1;

  // Secant slopes either side, then the Fritsch–Carlson tangents at the two knots.
  const slope = (a: number, b: number) => {
    const d = p[b]![0] - p[a]![0];
    return d === 0 ? 0 : (p[b]![1] - p[a]![1]) / d;
  };
  const d1 = slope(i, i + 1);
  const dPrev = i > 0 ? slope(i - 1, i) : d1;
  const dNext = i + 2 < p.length ? slope(i + 1, i + 2) : d1;
  const tangent = (a: number, b: number) => (a * b <= 0 ? 0 : (a + b) / 2);
  const m0 = i === 0 ? d1 : tangent(dPrev, d1);
  const m1 = i + 2 >= p.length ? d1 : tangent(d1, dNext);

  const t = (x - x0) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * y0 +
    (t3 - 2 * t2 + t) * h * m0 +
    (-2 * t3 + 3 * t2) * y1 +
    (t3 - t2) * h * m1
  );
}

// ── Per-channel adjustments, as lookup tables ────────────────────────────────────────────────────

const LUT_SIZE = 1024;

/** Sample a scalar function into a LUT over 0..1. */
function buildLut(f: (v: number) => number): Float32Array {
  const lut = new Float32Array(LUT_SIZE);
  for (let i = 0; i < LUT_SIZE; i++) lut[i] = f(i / (LUT_SIZE - 1));
  return lut;
}

/** Read a LUT with linear interpolation; values outside 0..1 hold the end sample. */
function sampleLut(lut: Float32Array, v: number): number {
  if (v <= 0) return lut[0]!;
  if (v >= 1) return lut[LUT_SIZE - 1]!;
  const f = v * (LUT_SIZE - 1);
  const i = Math.floor(f);
  const t = f - i;
  return lut[i]! * (1 - t) + lut[Math.min(LUT_SIZE - 1, i + 1)]! * t;
}

function levelsFn(a: Extract<Adjustment, { type: "levels" }>): (v: number) => number {
  const span = a.inWhite - a.inBlack;
  return (v) => {
    const n = span === 0 ? 0 : (v - a.inBlack) / span;
    const g = a.gamma === 1 ? clamp01(n) : Math.pow(clamp01(n), 1 / Math.max(1e-6, a.gamma));
    return a.outBlack + g * (a.outWhite - a.outBlack);
  };
}

/**
 * Exposure, the photographic one: a gain in STOPS applied in LINEAR LIGHT.
 *
 * This is the adjustment that most justifies the float buffer and the sRGB round trip. "+1 EV" means
 * twice the light, which is a multiply by 2 on linear values — doing it on encoded values instead
 * (which is what a naive brightness slider does) brightens the midtones far more than the highlights
 * and looks like a wash rather than a longer shutter. `offset` is a linear black-point lift, and
 * `gamma` is applied last on encoded values, where a gamma control belongs.
 */
function exposureFn(a: Extract<Adjustment, { type: "exposure" }>): (v: number) => number {
  const gain = Math.pow(2, a.ev);
  return (v) => {
    const lin = srgbToLinear(v) * gain + a.offset;
    const enc = linearToSrgb(Math.max(0, lin));
    return a.gamma === 1 ? enc : Math.pow(Math.max(0, enc), 1 / Math.max(1e-6, a.gamma));
  };
}

/** The per-channel LUTs for an adjustment, or null when it mixes channels and must run per pixel. */
function channelLuts(adj: Adjustment): [Float32Array, Float32Array, Float32Array] | null {
  switch (adj.type) {
    case "exposure": {
      const lut = buildLut(exposureFn(adj));
      return [lut, lut, lut];
    }
    case "levels": {
      const lut = buildLut(levelsFn(adj));
      const id = buildLut((v) => v);
      switch (adj.channel) {
        case "rgb":
          return [lut, lut, lut];
        case "r":
          return [lut, id, id];
        case "g":
          return [id, lut, id];
        case "b":
          return [id, id, lut];
      }
      return [lut, lut, lut];
    }
    case "curves": {
      // The composite curve runs FIRST, then the per-channel one — the same order as every other
      // editor, and the order that lets a photographer set contrast once and colour-grade on top.
      const master = (v: number) => evalCurve(adj.rgb, v);
      return [
        buildLut((v) => (adj.r ? evalCurve(adj.r, master(v)) : master(v))),
        buildLut((v) => (adj.g ? evalCurve(adj.g, master(v)) : master(v))),
        buildLut((v) => (adj.b ? evalCurve(adj.b, master(v)) : master(v))),
      ];
    }
    case "invert": {
      const lut = buildLut((v) => 1 - v);
      return [lut, lut, lut];
    }
    case "posterize": {
      const n = Math.max(2, Math.round(adj.levels));
      const lut = buildLut((v) => Math.round(clamp01(v) * (n - 1)) / (n - 1));
      return [lut, lut, lut];
    }
    default:
      return null;
  }
}

// ── Channel-mixing adjustments, per pixel ────────────────────────────────────────────────────────

// rgbToHsl / hslToRgb (0..1 hue, turns not degrees — the convention this app already used) now live in
// @commandagi/2d-core/color, imported above.

/** Apply one channel-mixing adjustment to a single pixel. */
function applyPerPixel(adj: Adjustment, r: number, g: number, b: number): [number, number, number] {
  switch (adj.type) {
    case "hsl": {
      const [h, s, l] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      const h2 = (((h + adj.hue) % 1) + 1) % 1;
      const s2 = clamp01(s * (1 + adj.saturation));
      const l2 = clamp01(
        adj.lightness >= 0 ? l + (1 - l) * adj.lightness : l * (1 + adj.lightness),
      );
      return hslToRgb(h2, s2, l2);
    }
    case "vibrance": {
      // VIBRANCE is saturation weighted by how unsaturated a pixel already is, which is why it does not
      // wreck skin: a face is already fairly saturated, so it gets almost none of the boost that a dull
      // sky gets. `saturation` on top is the flat one, for when that is what you actually want.
      const [h, s, l] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      const boosted = s + adj.vibrance * (1 - s) * s * 2 + adj.saturation * s;
      return hslToRgb(h, clamp01(boosted), l);
    }
    case "colorBalance": {
      // Three shadow/midtone/highlight weights that sum to 1 at every input level, so a pure shadow
      // push cannot bleed into the highlights. The midtone weight is a triangle peaking at 0.5.
      const l = luma(r, g, b);
      const wMid = Math.max(0, 1 - Math.abs(l - 0.5) * 2);
      const wShadow = Math.max(0, 1 - l * 2) * (1 - wMid) + Math.max(0, 1 - l * 2) * 0;
      const wHigh = Math.max(0, l * 2 - 1) * (1 - wMid) + Math.max(0, l * 2 - 1) * 0;
      const total = wShadow + wMid + wHigh || 1;
      const out: [number, number, number] = [r, g, b];
      for (let c = 0; c < 3; c++) {
        const shift =
          (adj.shadows[c]! * wShadow + adj.midtones[c]! * wMid + adj.highlights[c]! * wHigh) /
          total;
        out[c] = out[c]! + shift;
      }
      if (adj.preserveLuminosity) {
        const before = luma(r, g, b);
        const after = luma(out[0], out[1], out[2]);
        const d = before - after;
        out[0] += d;
        out[1] += d;
        out[2] += d;
      }
      return out;
    }
    case "blackWhite": {
      // Six weights over the three primaries and three secondaries: a pixel's contribution is split
      // between the two nearest of the six by how much of each primary it holds. This is what makes a
      // red filter darken a blue sky, which a luma conversion cannot do at all.
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const mid = r + g + b - max - min;
      let w: number;
      if (max === min)
        w = (adj.red + adj.yellow + adj.green + adj.cyan + adj.blue + adj.magenta) / 6;
      else if (r >= g && g >= b) w = mix(adj.red, adj.yellow, (mid - min) / (max - min));
      else if (g > r && r >= b) w = mix(adj.green, adj.yellow, (mid - min) / (max - min));
      else if (g >= b && b > r) w = mix(adj.green, adj.cyan, (mid - min) / (max - min));
      else if (b > g && g > r) w = mix(adj.blue, adj.cyan, (mid - min) / (max - min));
      else if (b > r && r >= g) w = mix(adj.blue, adj.magenta, (mid - min) / (max - min));
      else w = mix(adj.red, adj.magenta, (mid - min) / (max - min));
      const v = min + (max - min) * w;
      return [v, v, v];
    }
    case "threshold": {
      const v = luma(r, g, b) >= adj.level ? 1 : 0;
      return [v, v, v];
    }
    default:
      return [r, g, b];
  }
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

// ── The entry point ──────────────────────────────────────────────────────────────────────────────

/**
 * Apply an adjustment to a buffer, in place.
 *
 * Alpha is never touched — an adjustment changes colour, not coverage — and a fully transparent pixel is
 * skipped, both because the work is wasted and because a straight-alpha buffer's transparent samples
 * carry no meaningful colour to adjust.
 */
export function applyAdjustment(surface: Surface2D, adj: Adjustment, where?: Placement): void {
  if (adj.type === "develop") return applyDevelop(surface, adj, where);
  const luts = channelLuts(adj);
  const data = floatSamples(surface);
  if (luts) {
    const [lr, lg, lb] = luts;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! <= 0) continue;
      data[i] = sampleLut(lr, data[i]!);
      data[i + 1] = sampleLut(lg, data[i + 1]!);
      data[i + 2] = sampleLut(lb, data[i + 2]!);
    }
    return;
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! <= 0) continue;
    const [r, g, b] = applyPerPixel(adj, data[i]!, data[i + 1]!, data[i + 2]!);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

// ── Develop ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Where a surface sits, for the two develop effects that depend on position (vignette, grain): `origin` is the
 * composition point of the surface's pixel (0, 0), `scale` device pixels per composition pixel, `extent` the
 * document's size. Without it the surface is taken as the whole document.
 */
export interface Placement {
  origin: { x: number; y: number };
  scale: number;
  extent: { width: number; height: number };
}

const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** The tone of one encoded channel: black and white points, shadows and highlights, contrast, then the curve. */
function developTone(d: Develop): (v: number) => number {
  const bp = (-d.blacks / 100) * 0.12;
  const wp = 1 - (d.whites / 100) * 0.12;
  const sh = d.shadows / 100, hi = d.highlights / 100, c = d.contrast / 100;
  const curved = d.curve && d.curve.points.length >= 2 && !isIdentity(d.curve);
  return (v0) => {
    let v = (v0 - bp) / Math.max(1e-6, wp - bp);
    v += sh * 0.25 * (1 - smooth(0, 0.6, v)) * (1 - Math.max(0, -sh) * 0.2);
    v += hi * 0.25 * smooth(0.4, 1, v);
    v = clamp01(v);
    v = c >= 0 ? v + (v * v * (3 - 2 * v) - v) * c : v + (0.5 + (v - 0.5) * 0.5 - v) * -c;
    return curved ? evalCurve(d.curve, v) : v;
  };
}

/** A develop with its switched-off sections at their neutral values. */
export function sectionsApplied(d: Develop): Develop {
  const off = d.off ?? [];
  if (!off.length) return d;
  const neutral = defaultAdjustment("develop") as Develop;
  const keys: Record<DevelopSection, readonly (keyof Develop)[]> = {
    light: DEVELOP_SECTIONS.light,
    color: DEVELOP_SECTIONS.color,
    effects: DEVELOP_SECTIONS.effects,
  };
  const out = { ...d } as Record<string, unknown>;
  for (const s of off) for (const k of keys[s] ?? []) out[k] = neutral[k];
  return out as unknown as Develop;
}

/** Which develop fields each Edit section holds. */
export const DEVELOP_SECTIONS = {
  light: ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "curve"],
  color: ["temperature", "tint", "vibrance", "saturation"],
  effects: ["texture", "clarity", "dehaze", "vignette", "grain"],
} as const satisfies Record<DevelopSection, readonly (keyof Develop)[]>;

/** How far a develop reads around a pixel, in document pixels (Texture and Clarity; 0 for the rest). */
export function developReach(d: Develop, extent: { width: number; height: number }): number {
  const a = sectionsApplied(d);
  return localReach(a.texture ?? 0, a.clarity ?? 0, extent);
}

function isIdentity(c: Curve): boolean {
  return c.points.every(([x, y]) => Math.abs(x - y) < 1e-6);
}

/** Every slider of a develop at zero (and no curve): it changes nothing. */
export function isNeutralDevelop(d: Develop): boolean {
  return (["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "vibrance", "saturation", "texture", "clarity", "dehaze", "vignette", "grain"] as const)
    .every((k) => !d[k]) && !d.monochrome && (!d.curve || isIdentity(d.curve));
}

function grainAt(x: number, y: number): number {
  let h = Math.imul(y | 0, 0x9e3779b1) ^ (x | 0);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295 - 0.5;
}

/**
 * Develop in the order a raw developer runs: white balance and exposure in linear light, the tone in encoded values (a
 * LUT, the same for each channel), then dehaze, colour, the B&W treatment, vignette and grain.
 */
function applyDevelop(surface: Surface2D, d0: Develop, where?: Placement): void {
  const d = sectionsApplied(d0);
  const data = floatSamples(surface);
  const { width, height } = surface.descriptor.extent;
  const gain = Math.pow(2, d.exposure);
  const t = d.temperature / 100, tn = d.tint / 100;
  const wb: [number, number, number] = [gain * (1 + 0.25 * t), gain * (1 - 0.2 * tn), gain * (1 - 0.25 * t)];
  const tone = buildLut(developTone(d));
  const haze = d.dehaze / 100;
  const vib = d.vibrance / 100, sat = d.saturation / 100;
  const vig = d.vignette / 100, grain = d.grain / 100;
  const origin = where?.origin ?? { x: 0, y: 0 }, scale = where?.scale ?? 1;
  const extent = where?.extent ?? { width: surface.descriptor.extent.width / scale, height: surface.descriptor.extent.height / scale };
  const cx = extent.width / 2, cy = extent.height / 2, reach = Math.hypot(cx, cy) || 1;
  applyLocalContrast(data, width, height, d.texture ?? 0, d.clarity ?? 0, scale, extent);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! <= 0) continue;
    let r = sampleLut(tone, linearToSrgb(Math.max(0, srgbToLinear(data[i]!) * wb[0])));
    let g = sampleLut(tone, linearToSrgb(Math.max(0, srgbToLinear(data[i + 1]!) * wb[1])));
    let b = sampleLut(tone, linearToSrgb(Math.max(0, srgbToLinear(data[i + 2]!) * wb[2])));
    if (haze > 0) {
      const a = haze * 0.12;
      r = (r - a) / (1 - a); g = (g - a) / (1 - a); b = (b - a) / (1 - a);
    } else if (haze < 0) {
      const a = -haze * 0.3;
      r = r * (1 - a) + a * 0.8; g = g * (1 - a) + a * 0.8; b = b * (1 - a) + a * 0.8;
    }
    const boost = sat + Math.max(0, haze) * 0.2;
    if (vib || boost) {
      const [h, s, l] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      [r, g, b] = hslToRgb(h, clamp01(s + vib * (1 - s) * s * 2 + boost * s), l);
    }
    if (d.monochrome) r = g = b = luma(r, g, b);
    if (vig || grain) {
      const p = i / 4, px = p % width, py = (p - px) / width;
      const x = origin.x + (px + 0.5) / scale, y = origin.y + (py + 0.5) / scale;
      if (vig) {
        const m = smooth(0.35, 1, Math.hypot(x - cx, y - cy) / reach) * vig;
        if (m < 0) { r *= 1 + m; g *= 1 + m; b *= 1 + m; }
        else { r += (1 - r) * m; g += (1 - g) * m; b += (1 - b) * m; }
      }
      if (grain) {
        const n = grainAt(Math.floor(x), Math.floor(y)) * grain * 0.3;
        r += n; g += n; b += n;
      }
    }
    data[i] = clamp01(r);
    data[i + 1] = clamp01(g);
    data[i + 2] = clamp01(b);
  }
}
