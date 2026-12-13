/**
 * BLEND MODES — the sixteen from the W3C compositing spec, which is also what Photoshop implements.
 *
 * Two families, and the split is not cosmetic:
 *
 * - **Separable** (normal … exclusion): each channel is a function of that channel alone, `B(cb, cs)`.
 * - **Non-separable** (hue, saturation, color, luminosity): the result depends on all three channels
 *   together, because they are defined in terms of a colour's LUMINOSITY and SATURATION rather than its
 *   samples. These are the four that a naive per-channel implementation gets silently wrong — it
 *   produces something that looks plausible on a test swatch and falls apart on skin tones.
 *
 * Everything here operates on sRGB-ENCODED values (see `./srgb.ts` for why) and knows nothing about
 * alpha or compositing — a caller that needs source-over arithmetic (mixing the blended colour back in
 * by the backdrop/source alphas, over a `PixelBuffer`) builds that on top of {@link blendRgb}; it does
 * not belong in this module, which stays a pure function of two colours.
 *
 * Reference: https://www.w3.org/TR/compositing-1/#blending — the formulas are transcribed from it
 * deliberately, rather than derived, so that a document made in any CommandAGI editor and the same
 * document rendered by a browser's `mix-blend-mode` agree.
 */

import { luma } from "./srgb.js";

export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;

export type BlendMode = (typeof BLEND_MODES)[number];

export function isBlendMode(v: unknown): v is BlendMode {
  return typeof v === "string" && (BLEND_MODES as readonly string[]).includes(v);
}

/** The four modes whose result needs all three channels at once. */
const NON_SEPARABLE = new Set<BlendMode>(["hue", "saturation", "color", "luminosity"]);

/** One separable channel blend: backdrop `cb`, source `cs`, both 0..1. */
export function blendChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case "normal":
      return cs;
    case "multiply":
      return cb * cs;
    case "screen":
      return cb + cs - cb * cs;
    case "overlay":
      return blendChannel("hard-light", cs, cb);
    case "darken":
      return Math.min(cb, cs);
    case "lighten":
      return Math.max(cb, cs);
    case "color-dodge":
      // The two guards are the spec's, and they matter: without the `cb === 0` case a dodge over black
      // lifts it to white, which is the classic "why did my shadows blow out" bug.
      if (cb <= 0) return 0;
      if (cs >= 1) return 1;
      return Math.min(1, cb / (1 - cs));
    case "color-burn":
      if (cb >= 1) return 1;
      if (cs <= 0) return 0;
      return 1 - Math.min(1, (1 - cb) / cs);
    case "hard-light":
      return cs <= 0.5 ? cb * (2 * cs) : cb + (2 * cs - 1) - cb * (2 * cs - 1);
    case "soft-light": {
      // The spec's D() — a smooth pivot at 0.5 with a square-root branch above 0.25, which is what
      // stops soft-light from banding in the deep shadows the way the naive `cb^(1-2cs)` form does.
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return cs <= 0.5 ? cb - (1 - 2 * cs) * cb * (1 - cb) : cb + (2 * cs - 1) * (d - cb);
    }
    case "difference":
      return Math.abs(cb - cs);
    case "exclusion":
      return cb + cs - 2 * cb * cs;
    default:
      return cs;
  }
}

type RGB = [number, number, number];

function lum(c: RGB): number {
  return luma(c[0], c[1], c[2]);
}

/** The spec's ClipColor — pull an out-of-gamut colour back toward its own luminosity rather than clamping
 *  per channel, which would shift the hue of anything that overflows. */
function clipColor(c: RGB): RGB {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let out = c;
  if (n < 0) {
    const d = l - n;
    out =
      d === 0
        ? [l, l, l]
        : [l + ((out[0] - l) * l) / d, l + ((out[1] - l) * l) / d, l + ((out[2] - l) * l) / d];
  }
  if (x > 1) {
    const d = x - l;
    out =
      d === 0
        ? [l, l, l]
        : [
            l + ((out[0] - l) * (1 - l)) / d,
            l + ((out[1] - l) * (1 - l)) / d,
            l + ((out[2] - l) * (1 - l)) / d,
          ];
  }
  return out;
}

function setLum(c: RGB, l: number): RGB {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}

function sat(c: RGB): number {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
}

/** The spec's SetSat: rescale the min/mid/max spread to `s`, keeping which channel is which. */
function setSat(c: RGB, s: number): RGB {
  const idx = [0, 1, 2].sort((a, b) => c[a]! - c[b]!) as [number, number, number];
  const [minI, midI, maxI] = idx;
  const out: RGB = [0, 0, 0];
  if (c[maxI]! > c[minI]!) {
    out[midI] = ((c[midI]! - c[minI]!) * s) / (c[maxI]! - c[minI]!);
    out[maxI] = s;
  }
  return out;
}

function blendNonSeparable(mode: BlendMode, cb: RGB, cs: RGB): RGB {
  switch (mode) {
    case "hue":
      return setLum(setSat(cs, sat(cb)), lum(cb));
    case "saturation":
      return setLum(setSat(cb, sat(cs)), lum(cb));
    case "color":
      return setLum(cs, lum(cb));
    case "luminosity":
      return setLum(cb, lum(cs));
    default:
      return cs;
  }
}

/** The blend function alone (no alpha) — the one entry point a caller needs for either family. */
export function blendRgb(mode: BlendMode, cb: RGB, cs: RGB): RGB {
  if (NON_SEPARABLE.has(mode)) return blendNonSeparable(mode, cb, cs);
  return [
    blendChannel(mode, cb[0], cs[0]),
    blendChannel(mode, cb[1], cs[1]),
    blendChannel(mode, cb[2], cs[2]),
  ];
}
