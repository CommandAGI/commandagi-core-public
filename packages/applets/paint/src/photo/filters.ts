/**
 * FILTERS — the neighbourhood operations. Where an adjustment reads one pixel, a filter reads a window.
 *
 * That difference decides the implementation: every one of these has to be SEPARABLE or bounded, or it
 * does not belong in a live preview. A true 2D gaussian at radius 40 is 6561 taps per pixel; the same
 * kernel run as two 1D passes is 162, and the result is identical because a gaussian is the one kernel
 * that factors exactly. Filters that cannot be made cheap (a real median, a bilateral) are deliberately
 * absent rather than shipped slow.
 *
 * Everything works on straight-alpha float RGBA and blurs the ALPHA with the colour — a blur that leaves
 * alpha alone produces a hard-edged shape full of soft colour, which is the classic "why does my
 * feathered layer have a crisp edge" bug.
 */

import { clamp01, luma } from "@commandagi/2d-core/color";
import {
  cloneSurface,
  gaussianBlurSupport,
  gaussianBlurSurface,
  type Surface2D,
} from "@commandagi/2d-core/image";
import { floatSamples, photoSurface } from "./surface";

// Each filter's fields are declared once, here: the engine, the code's element, the op panel that adds the filter and
// the agent's `photo_add_<type>` tool read these types (filter-schemas.json, scripts/workbench/schemas.mjs).

/** A gaussian blur. */
export interface GaussianBlur {
  type: "gaussianBlur";
  /** How far the blur reaches. @unit px @minimum 0 @maximum 250 @step 0.5 @default 4 @widget slider */
  radius: number;
}

/** Unsharp mask: the difference from a blur, added back. */
export interface UnsharpMask {
  type: "unsharpMask";
  /** The blur the edges are found against. @unit px @minimum 0 @maximum 250 @step 0.1 @default 1 @widget slider */
  radius: number;
  /** How much of the difference is added. @unit % @minimum 0 @maximum 5 @default 0.8 @widget slider */
  amount: number;
  /** A difference smaller than this is left alone (keeps smooth areas smooth). @unit % @minimum 0 @maximum 1 @default 0 @widget slider */
  threshold: number;
}

/** A small, fixed sharpen. */
export interface Sharpen {
  type: "sharpen";
  /** @unit % @minimum 0 @maximum 5 @default 0.5 @widget slider */
  amount: number;
}

/** Noise (grain), the same for the same seed and position. */
export interface Noise {
  type: "noise";
  /** @unit % @minimum 0 @maximum 1 @default 0.05 @widget slider */
  amount: number;
  /** Grey grain, not coloured. @default true */
  monochrome: boolean;
  /** The grain's pattern. @integer @minimum 0 @default 1 */
  seed?: number;
}

export type Filter = GaussianBlur | UnsharpMask | Sharpen | Noise;

export type FilterType = Filter["type"];

export const FILTER_TYPES = ["gaussianBlur", "unsharpMask", "sharpen", "noise"] as const;

export function defaultFilter(type: FilterType): Filter {
  switch (type) {
    case "gaussianBlur":
      return { type, radius: 4 };
    case "unsharpMask":
      // Radius 1, amount 0.8, threshold 0 — the mild capture-sharpening default, not a dramatic one.
      return { type, radius: 1, amount: 0.8, threshold: 0 };
    case "sharpen":
      return { type, amount: 0.5 };
    case "noise":
      return { type, amount: 0.05, monochrome: true, seed: 1 };
  }
}

/**
 * Gaussian blur — the SUBSTRATE's true separable Gaussian.
 *
 * This file used to carry its own: a kernel builder, a separable convolution and the blur on top, about
 * 105 lines, written because `@commandagi/2d-core`'s `blurSurface` is three box passes and that is the
 * wrong instrument for photographic work. That reasoning was right and the code was not — the accurate
 * implementation belonged BELOW the app, where every other editor could reach it. It is
 * `gaussianBlurSurface` now, registered as a second implementation of the `blur` operator, and it went
 * on to fix two things this copy had wrong: the kernel is integrated over each pixel rather than
 * point-sampled (which matters below sigma 1), and it premultiplies, so a transparent region's colour
 * cannot bleed into visible pixels.
 *
 * `radius` here is the TRUNCATION radius the Photo UI exposes, and the substrate takes a standard
 * deviation, so the sigma = radius / 3 convention that was baked into this file's kernel builder is
 * applied at the call instead — same numbers, one place.
 */
export function gaussianBlur(surface: Surface2D, radius: number): Surface2D {
  if (radius <= 0) return cloneSurface(surface);
  return gaussianBlurSurface(surface, radius / 3);
}

/**
 * A deterministic value hash — the noise source.
 *
 * Not `Math.random()`, and the reason is structural rather than stylistic: the graph memoizes by a
 * structural hash of its nodes, so a node that produces different pixels for the same params would make
 * every rebuild a visible change and every export differ from its preview. Noise has to be a function
 * of (seed, position) or it is not part of the document.
 */
/** A document pixel's position as ONE integer, so the grain is a function of where it is. */
function noiseIndex(x: number, y: number): number {
  return (Math.imul(y | 0, 0x9e3779b1) ^ (x | 0)) | 0;
}

function hashNoise(seed: number, i: number): number {
  let h = (seed | 0) * 374761393 + i * 668265263;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * HOW FAR A FILTER REACHES, in pixels — what a region-limited or TILED render must inflate by.
 *
 * Derived from the same kernel the filter will actually use (`gaussianBlurSupport` over `radius / 3`,
 * the exact conversion `gaussianBlur` performs), not from a rule of thumb about the radius, so the
 * declared reach and the applied kernel cannot disagree. An underestimate is a seam at every tile
 * boundary; an overestimate is only wasted work.
 */
export function filterSupport(filter: Filter | undefined): number {
  if (!filter) return 0;
  switch (filter.type) {
    case "gaussianBlur":
      return gaussianBlurSupport(filter.radius / 3);
    case "unsharpMask":
      // Subtracts a blur of its own radius, so it reads exactly as far as that blur.
      return gaussianBlurSupport(filter.radius / 3);
    case "sharpen":
      // Expressed as an unsharp mask of radius 1 — see the `sharpen` case in `applyFilter`.
      return gaussianBlurSupport(1 / 3);
    case "noise":
      // Position-keyed, but it reads only the pixel it perturbs.
      return 0;
  }
}

/**
 * Apply a filter, returning a NEW surface (the neighbourhood ops cannot run in place).
 *
 * `origin` is where this surface SITS in the document, and it exists for one filter: `noise` keys its
 * pseudo-randomness off the pixel's position, so a window that does not know its own position produces
 * the SAME noise pattern in every tile. That is not a subtle difference — it is a repeating stipple on
 * a tile grid, and it also makes a tiled render disagree with a whole one. Every other filter here is
 * translation invariant and ignores it.
 */
export function applyFilter(
  surface: Surface2D,
  filter: Filter,
  origin: { x: number; y: number } = { x: 0, y: 0 },
): Surface2D {
  const { width, height } = surface.descriptor.extent;
  const buf = floatSamples(surface);
  switch (filter.type) {
    case "gaussianBlur":
      return gaussianBlur(surface, filter.radius);

    case "unsharpMask": {
      // The photographer's sharpen: subtract a blurred copy and add the difference back, scaled. The
      // THRESHOLD is what separates it from a naive high-pass — a difference smaller than the threshold
      // is left alone, so film grain and sensor noise are not amplified along with the edges.
      const blurred = floatSamples(gaussianBlur(surface, filter.radius));
      const result = photoSurface(width, height);
      const out = floatSamples(result);
      out.set(buf);
      for (let i = 0; i < out.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          const d = buf[i + c]! - blurred[i + c]!;
          if (Math.abs(d) < filter.threshold) continue;
          out[i + c] = buf[i + c]! + d * filter.amount;
        }
      }
      return result;
    }

    case "sharpen": {
      // A 3x3 laplacian, expressed as unsharp with radius 1 so there is ONE sharpening implementation
      // and the two controls cannot disagree about what "amount" means.
      return applyFilter(
        surface,
        { type: "unsharpMask", radius: 1, amount: filter.amount * 2, threshold: 0 },
        origin,
      );
    }

    case "noise": {
      const result = photoSurface(width, height);
      const out = floatSamples(result);
      out.set(buf);
      const seed = filter.seed ?? 1;
      // Keyed by the DOCUMENT coordinate, never by the buffer index. Indexing by `i` made the grain a
      // function of where a pixel sat in whatever buffer happened to hold it, so the same grain
      // restarted at every tile's top-left corner and a tiled render disagreed with a whole one.
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (out[i + 3]! <= 0) continue;
          const at = noiseIndex(origin.x + x, origin.y + y);
          if (filter.monochrome) {
            const n = (hashNoise(seed, at) - 0.5) * 2 * filter.amount;
            out[i] = clamp01(out[i]! + n);
            out[i + 1] = clamp01(out[i + 1]! + n);
            out[i + 2] = clamp01(out[i + 2]! + n);
          } else {
            for (let c = 0; c < 3; c++) {
              const n = (hashNoise(seed + c * 7919, at) - 0.5) * 2 * filter.amount;
              out[i + c] = clamp01(out[i + c]! + n);
            }
          }
        }
      return result;
    }
  }
}

/**
 * A LUMINOSITY MASK — the buffer's own brightness as a greyscale mask.
 *
 * The one derived mask worth shipping in v1, because it is what a photographer reaches for constantly
 * ("darken only the sky", "warm only the shadows") and because it needs no interaction at all: the
 * picture already contains it. `range` selects which end — `1` keeps the highlights, `-1` the shadows.
 */
export function luminosityMask(surface: Surface2D, range: number): Surface2D {
  const { width, height } = surface.descriptor.extent;
  const src = floatSamples(surface);
  const result = photoSurface(width, height);
  const out = floatSamples(result);
  for (let i = 0; i < out.length; i += 4) {
    const l = clamp01(luma(src[i]!, src[i + 1]!, src[i + 2]!));
    const v = range >= 0 ? l : 1 - l;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 1;
  }
  return result;
}
