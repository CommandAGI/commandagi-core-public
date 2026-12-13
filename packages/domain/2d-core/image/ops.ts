/**
 * SURFACE OPERATIONS — the arithmetic every 2D domain shares.
 *
 * These were duplicated three times before this package existed: `document/raster.ts` (float, for
 * Photo and Paint), `draw/src/graph/raster.ts` (bytes, for Draw's pure core) and the ad-hoc
 * `putImageData`/`drawImage` paths in half a dozen browser renderers. They implemented the same
 * source-over-with-blend algebra with three different rounding stories.
 *
 * Everything here is region-aware: an op takes an optional `PixelRect` and touches only that. That is
 * what makes a one-pixel edit cost a one-pixel recompute instead of a full frame.
 */

import { blendRgb, type BlendMode } from "../color/blend.js";
import { luma } from "../color/srgb.js";
import {
  createSurface,
  getSample,
  setSample,
  surfaceRect,
  withExtent,
  type Sample,
  type Surface2D,
  type SurfaceDescriptor,
} from "./surface.js";
import { intersectRect, isEmptyRect, rectOfSize, type PixelRect } from "./region.js";

type RGB = [number, number, number];

/**
 * ONE pixel of source-over compositing with a blend mode, on straight alpha.
 *
 * The spec's formula, and the part worth stating: the blended colour is mixed with the RAW source by
 * the BACKDROP's alpha (`cs' = (1 - ab)*cs + ab*B(cb, cs)`) before the source-over. That is why a
 * multiply layer over transparency shows its own colour instead of going black — there is no backdrop
 * to multiply with, so the blend contributes nothing. Getting this wrong is the single most common
 * compositor bug, and it is now wrong-or-right in exactly one place.
 */
export function compositeSample(
  mode: BlendMode,
  cb: RGB,
  ab: number,
  cs: RGB,
  as: number,
): { rgb: RGB; a: number } {
  const blended = ab > 0 && mode !== "normal" ? blendRgb(mode, cb, cs) : cs;
  const mixed: RGB = [
    (1 - ab) * cs[0] + ab * blended[0],
    (1 - ab) * cs[1] + ab * blended[1],
    (1 - ab) * cs[2] + ab * blended[2],
  ];
  const ao = as + ab * (1 - as);
  if (ao <= 0) return { rgb: [0, 0, 0], a: 0 };
  const rgb: RGB = [
    (as * mixed[0] + ab * cb[0] * (1 - as)) / ao,
    (as * mixed[1] + ab * cb[1] * (1 - as)) / ao,
    (as * mixed[2] + ab * cb[2] * (1 - as)) / ao,
  ];
  return { rgb, a: ao > 1 ? 1 : ao };
}

/** The two composite-level operators that are not blend functions at all. */
export type CompositeOp = "source-over" | "destination-out";

export interface CompositeOptions {
  /** Blend mode (default `normal`). */
  mode?: BlendMode;
  /** Scales the source alpha — a layer's opacity, a stroke's flow. Default 1. */
  opacity?: number;
  /** A greyscale coverage surface. A mask is a PICTURE, not an alpha channel: its LUMA times its alpha
   *  is the coverage, which is what lets any layer be used as a mask and any mask be painted and
   *  previewed with the same tools. A sample outside the mask's extent means NOT PAINTED IN (0). */
  mask?: Surface2D | null;
  /** `destination-out` erases instead of compositing (the eraser). Default `source-over`. */
  op?: CompositeOp;
  /** Restrict the operation to this region of the destination. */
  region?: PixelRect;
  /** Where the source's (0,0) sits in destination space. Default (0,0). */
  offset?: { x: number; y: number };
}

/** Composite `src` onto `dst`, in place on `dst`. */
export function compositeSurface(dst: Surface2D, src: Surface2D, options: CompositeOptions = {}): void {
  const mode = options.mode ?? "normal";
  const opacity = options.opacity ?? 1;
  const op = options.op ?? "source-over";
  const ox = Math.round(options.offset?.x ?? 0);
  const oy = Math.round(options.offset?.y ?? 0);
  const srcRect = surfaceRect(src);
  const bounds = intersectRect(
    options.region ? intersectRect(surfaceRect(dst), options.region) : surfaceRect(dst),
    { x0: srcRect.x0 + ox, y0: srcRect.y0 + oy, x1: srcRect.x1 + ox, y1: srcRect.y1 + oy },
  );
  if (isEmptyRect(bounds) || opacity <= 0) return;

  const s: Sample = [0, 0, 0, 0];
  const b: Sample = [0, 0, 0, 0];
  const m: Sample = [0, 0, 0, 0];
  for (let y = bounds.y0; y < bounds.y1; y++) {
    for (let x = bounds.x0; x < bounds.x1; x++) {
      getSample(src, x - ox, y - oy, s);
      let as = s[3] * opacity;
      if (options.mask) {
        getSample(options.mask, x, y, m);
        as *= luma(m[0], m[1], m[2]) * m[3];
      }
      if (as <= 0) continue;
      getSample(dst, x, y, b);
      if (op === "destination-out") {
        setSample(dst, x, y, [b[0], b[1], b[2], b[3] * (1 - as)]);
        continue;
      }
      const { rgb, a } = compositeSample(mode, [b[0], b[1], b[2]], b[3], [s[0], s[1], s[2]], as);
      setSample(dst, x, y, [rgb[0], rgb[1], rgb[2], a]);
    }
  }
}

/** Fill a region with one straight-alpha colour (replacing, not blending). */
export function fillSurface(s: Surface2D, color: Sample, region?: PixelRect): void {
  const bounds = region ? intersectRect(surfaceRect(s), region) : surfaceRect(s);
  if (isEmptyRect(bounds)) return;
  for (let y = bounds.y0; y < bounds.y1; y++)
    for (let x = bounds.x0; x < bounds.x1; x++) setSample(s, x, y, color);
}

/** A new surface of `descriptor`, filled with one colour. */
export function filledSurface(descriptor: SurfaceDescriptor, color: Sample): Surface2D {
  const out = createSurface(descriptor);
  fillSurface(out, color);
  return out;
}

/** Draw `src` into `dst` at an integer offset, REPLACING (not blending). Placing a layer's own pixels
 *  onto a canvas-sized surface before a stack composites it — a layer smaller than the canvas is the
 *  normal case (a pasted object, a crop) and must not be stretched to fit. */
export function blitSurface(dst: Surface2D, src: Surface2D, dx: number, dy: number): void {
  const ox = Math.round(dx);
  const oy = Math.round(dy);
  const srcRect = surfaceRect(src);
  const bounds = intersectRect(surfaceRect(dst), {
    x0: srcRect.x0 + ox,
    y0: srcRect.y0 + oy,
    x1: srcRect.x1 + ox,
    y1: srcRect.y1 + oy,
  });
  if (isEmptyRect(bounds)) return;
  const c: Sample = [0, 0, 0, 0];
  for (let y = bounds.y0; y < bounds.y1; y++)
    for (let x = bounds.x0; x < bounds.x1; x++) {
      getSample(src, x - ox, y - oy, c);
      setSample(dst, x, y, c);
    }
}

/** A rectangular region of `src` as its own surface. Out-of-bounds reads as transparent. */
export function cropSurface(src: Surface2D, region: PixelRect): Surface2D {
  const w = Math.max(0, region.x1 - region.x0);
  const h = Math.max(0, region.y1 - region.y0);
  const out = createSurface(withExtent(src.descriptor, w, h));
  const c: Sample = [0, 0, 0, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      getSample(src, region.x0 + x, region.y0 + y, c);
      setSample(out, x, y, c);
    }
  return out;
}

export type ResampleFilter = "nearest" | "bilinear" | "box";

/**
 * Resample to a new extent.
 *
 * `bilinear` for upscaling and mild downscaling; `box` (area average) when downscaling by more than 2x,
 * because bilinear point-samples there and aliases visibly on real imagery. `nearest` exists for mask
 * and index data where interpolation would invent values that mean nothing.
 *
 * Alpha is resampled with the colour, correct for straight alpha as long as the source has no colour
 * garbage in its transparent regions — nothing in this package produces any (`createSurface` zeroes and
 * every op writes colour and alpha together).
 */
export function resampleSurface(
  src: Surface2D,
  width: number,
  height: number,
  filter: ResampleFilter = "bilinear",
): Surface2D {
  const w = Math.max(0, Math.round(width));
  const h = Math.max(0, Math.round(height));
  const out = createSurface(withExtent(src.descriptor, w, h));
  const sw = src.descriptor.extent.width;
  const sh = src.descriptor.extent.height;
  if (!w || !h || !sw || !sh) return out;
  if (sw === w && sh === h) {
    blitSurface(out, src, 0, 0);
    return out;
  }

  const scaleX = sw / w;
  const scaleY = sh / h;
  const effective =
    filter === "bilinear" && (scaleX > 2 || scaleY > 2) ? "box" : filter;

  const c: Sample = [0, 0, 0, 0];
  const acc: Sample = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      switch (effective) {
        case "nearest": {
          getSample(src, Math.min(sw - 1, Math.floor(x * scaleX)), Math.min(sh - 1, Math.floor(y * scaleY)), c);
          setSample(out, x, y, c);
          break;
        }
        case "box": {
          const x0 = Math.floor(x * scaleX);
          const y0 = Math.floor(y * scaleY);
          const x1 = Math.max(x0 + 1, Math.min(sw, Math.ceil((x + 1) * scaleX)));
          const y1 = Math.max(y0 + 1, Math.min(sh, Math.ceil((y + 1) * scaleY)));
          acc[0] = acc[1] = acc[2] = acc[3] = 0;
          let n = 0;
          for (let sy = y0; sy < y1; sy++)
            for (let sx = x0; sx < x1; sx++) {
              getSample(src, sx, sy, c);
              acc[0] += c[0];
              acc[1] += c[1];
              acc[2] += c[2];
              acc[3] += c[3];
              n++;
            }
          if (n > 0) setSample(out, x, y, [acc[0] / n, acc[1] / n, acc[2] / n, acc[3] / n]);
          break;
        }
        default: {
          const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
          const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const x1 = Math.min(sw - 1, x0 + 1);
          const y1 = Math.min(sh - 1, y0 + 1);
          const wx = fx - x0;
          const wy = fy - y0;
          const p00: Sample = [0, 0, 0, 0];
          const p10: Sample = [0, 0, 0, 0];
          const p01: Sample = [0, 0, 0, 0];
          const p11: Sample = [0, 0, 0, 0];
          getSample(src, x0, y0, p00);
          getSample(src, x1, y0, p10);
          getSample(src, x0, y1, p01);
          getSample(src, x1, y1, p11);
          for (let k = 0; k < 4; k++) {
            const top = p00[k]! * (1 - wx) + p10[k]! * wx;
            const bot = p01[k]! * (1 - wx) + p11[k]! * wx;
            acc[k] = top * (1 - wy) + bot * wy;
          }
          setSample(out, x, y, acc);
          break;
        }
      }
    }
  }
  return out;
}

/**
 * The INTERSECTION of a mask with a clip source's alpha, as a fresh greyscale surface.
 *
 * "Clip to the layer below" is this operation, and it was written twice — identically — in Photo's and
 * Paint's compositors. It is one operation on surfaces and has nothing to do with either domain.
 */
export function intersectMask(
  mask: Surface2D | null,
  clip: Surface2D | null,
  descriptor: SurfaceDescriptor,
): Surface2D | null {
  if (!clip) return mask;
  const out = createSurface(descriptor);
  const { width, height } = descriptor.extent;
  const m: Sample = [0, 0, 0, 0];
  const c: Sample = [0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      getSample(clip, x, y, c);
      let cov = c[3];
      if (mask) {
        getSample(mask, x, y, m);
        cov *= luma(m[0], m[1], m[2]) * m[3];
      }
      setSample(out, x, y, [cov, cov, cov, 1]);
    }
  }
  return out;
}

/** Coverage (0..1) of a mask surface at a pixel: its luma times its alpha. */
export function maskCoverage(mask: Surface2D, x: number, y: number): number {
  const c: Sample = [0, 0, 0, 0];
  getSample(mask, x, y, c);
  return luma(c[0], c[1], c[2]) * c[3];
}

/**
 * GAUSSIAN BLUR by the three-box-pass decomposition — the approximation the SVG spec itself prescribes
 * for `feGaussianBlur`, not a hand-rolled "three boxes of the same width".
 *
 * `sigma` is a STANDARD DEVIATION, matching SVG's `stdDeviation` and CSS's `blur(Npx)`. That is the
 * published convention and choosing anything else would make a document's blur mean one thing here and
 * another in a browser.
 *
 * The box WIDTHS are computed (`boxSizesForGaussian`), not fixed: three equal boxes are a much cruder
 * approximation than three boxes whose widths are solved for the target variance, and the difference
 * is measurable — 11.8% peak-relative error against a true Gaussian for equal widths, 1.4% for these.
 * Both numbers are from `operators/operators.test.ts`, which asserts the implementation's DECLARED
 * `expectedError` against a real Gaussian rather than against yesterday's output.
 */
/**
 * HOW FAR `blurSurface` REACHES, in pixels per axis — the exact support of the kernel it will apply.
 *
 * Derived from the same `boxSizesForGaussian` the blur itself uses, rather than from a rule of thumb
 * about sigma, because the two must not be able to disagree: a renderer inflates a tile by this number
 * and crops back, so an underestimate is a seam and an overestimate is wasted work. Each box pass of
 * odd width `w` reaches `(w-1)/2` in each direction and the passes compose additively.
 */
export function blurSupport(sigma: number, passes = 3): number {
  const s = Math.max(0, sigma);
  if (s <= 0) return 0;
  return boxSizesForGaussian(s, Math.max(1, Math.round(passes))).reduce(
    (total, size) => total + Math.max(0, (size - 1) / 2),
    0,
  );
}

/** The same question for {@link gaussianBlurSurface}: half the truncated kernel it builds. */
export function gaussianBlurSupport(sigma: number): number {
  const sd = Math.max(0, sigma);
  if (sd <= 0) return 0;
  return (gaussianKernel(sd).length - 1) / 2;
}

export function blurSurface(src: Surface2D, sigma: number, passes = 3): Surface2D {
  const s = Math.max(0, sigma);
  if (s <= 0) return src;
  const sizes = boxSizesForGaussian(s, Math.max(1, Math.round(passes)));
  const { width, height } = src.descriptor.extent;
  const cur = loadPremultiplied(src);
  const next = new Float32Array(cur.length);
  for (const size of sizes) {
    const r = Math.max(0, (size - 1) / 2);
    if (r === 0) continue;
    boxPass(cur, next, width, height, r, true);
    boxPass(next, cur, width, height, r, false);
  }
  return storeUnpremultiplied(cur, src);
}

/**
 * Box widths whose successive convolution has the target variance.
 *
 * Solve `n` box widths from `sigma`: the ideal odd width is `sqrt(12*sigma^2/n + 1)`; take the odd
 * width below it and the one two above, and split the passes between them by the published rounding
 * (Wells 1986, as popularised for `feGaussianBlur`). Transcribed, not derived, so this agrees with
 * every other implementation of the same approximation.
 *
 * A tempting "improvement" was tried and REJECTED: choosing the split that minimises the VARIANCE
 * error instead of rounding. It makes the variance closer and the peak error WORSE — 24% instead of
 * 8% at sigma 2 — because at small widths the discrete box SHAPE dominates, not the variance. Tuning
 * a published algorithm against one metric of our own choosing is how an implementation stops
 * agreeing with everyone else's.
 *
 * The residual error is irreducible: a box of odd width `w` has variance `(w^2-1)/12`, so achievable
 * variances are quantised and a given sigma generally cannot be hit exactly. That is why this
 * implementation declares a MEASURED `expectedError` rather than the "~3%" the approximation is
 * usually quoted at — that figure is an RMS claim, and the peak error is several times larger.
 */
/**
 * Load a surface into a flat float buffer, PREMULTIPLIED.
 *
 * Every convolution below — box or Gaussian — must run on premultiplied samples, and this is not a
 * refinement: blurring straight-alpha RGBA mixes the colour of fully transparent pixels into visible
 * ones, so an eraser stroke (alpha 0 over whatever colour was there) bleeds that colour back out as a
 * halo, and a hard edge against transparency darkens. Both blurs here ignored the `alphaMode` their
 * own descriptor carries, which is exactly why `@commandagi/app-draw` kept a private box blur that did it
 * correctly rather than calling this one.
 */
function loadPremultiplied(src: Surface2D): Float32Array {
  const { width, height } = src.descriptor.extent;
  const buf = new Float32Array(width * height * 4);
  const c: Sample = [0, 0, 0, 0];
  const straight = src.descriptor.alphaMode === "straight";
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      getSample(src, x, y, c);
      const i = (y * width + x) * 4;
      const a = c[3];
      buf[i] = straight ? c[0] * a : c[0];
      buf[i + 1] = straight ? c[1] * a : c[1];
      buf[i + 2] = straight ? c[2] * a : c[2];
      buf[i + 3] = a;
    }
  return buf;
}

/** The inverse of {@link loadPremultiplied}, into a fresh surface with the source's descriptor. */
function storeUnpremultiplied(buf: Float32Array, src: Surface2D): Surface2D {
  const { width, height } = src.descriptor.extent;
  const out = createSurface(src.descriptor);
  const straight = src.descriptor.alphaMode === "straight";
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = buf[i + 3]!;
      // At alpha 0 the colour is unrecoverable and any value is equally (in)valid — zero is the one
      // that cannot bleed if something later ignores the alpha.
      const k = straight && a > 0 ? 1 / a : straight ? 0 : 1;
      setSample(out, x, y, [buf[i]! * k, buf[i + 1]! * k, buf[i + 2]! * k, a]);
    }
  return out;
}

/**
 * A TRUE separable Gaussian — direct convolution, not a box approximation.
 *
 * `blurSurface` is three box passes: the right default for a UI shadow, and the wrong one for
 * photographic work, where its 4-10% peak deviation from a real Gaussian shows as faint ringing on
 * high-contrast edges. It is also simply INVALID below sigma 1.5, where the solved box widths collapse
 * to 1 and the peak error reaches 57%.
 *
 * So both exist, and `blur` resolves to whichever the policy asks for — that is exactly what the
 * operator/implementation split is for. This one costs O(sigma) per pixel per axis where the box
 * passes cost O(1), which is why it is not the default.
 *
 * Truncated at 3 sigma, holding 99.73% of the weight, and the kernel is RENORMALISED over the truncated
 * support so the total is exactly 1 — an unrenormalised truncation darkens the whole image by 0.27%.
 * Edges CLAMP (the border pixel repeats) rather than zero-filling, which would darken every edge by
 * half the kernel and read as a vignette nobody asked for.
 */
export function gaussianBlurSurface(src: Surface2D, sigma: number): Surface2D {
  const sd = Math.max(0, sigma);
  if (sd <= 0) return src;
  const kernel = gaussianKernel(sd);
  const r = (kernel.length - 1) / 2;
  const { width, height } = src.descriptor.extent;
  if (!width || !height || r === 0) return src;

  const cur = loadPremultiplied(src);
  const tmp = new Float32Array(cur.length);
  convolvePass(cur, tmp, width, height, kernel, true);
  convolvePass(tmp, cur, width, height, kernel, false);
  return storeUnpremultiplied(cur, src);
}

/**
 * A normalised 1D Gaussian truncated at 3 sigma, INTEGRATED over each pixel rather than point-sampled.
 *
 * A pixel is an area, not a point, so the weight for offset `i` is the Gaussian's integral across that
 * pixel — `0.5 * (erf((i+0.5)/(sigma*sqrt2)) - erf((i-0.5)/(sigma*sqrt2)))` — and not `exp(-i^2/2s^2)`
 * evaluated at its centre. The two agree to three decimal places by sigma 2 and diverge sharply below
 * sigma 1, where point-sampling a curve that turns inside one pixel is simply the wrong quadrature:
 * measured against a Gaussian in closed form, point sampling is 2.8% off at sigma 0.5 where this is
 * 0.4%. That difference is the entire reason this implementation can claim a validity floor at all.
 *
 * Renormalised over the truncated support, so the weights total exactly 1 rather than 0.9973 — an
 * unrenormalised truncation darkens the whole image uniformly, which reads as a colour-management
 * problem rather than as a blur bug.
 */
export function gaussianKernel(sigma: number): Float32Array {
  const r = Math.max(0, Math.ceil(sigma * 3));
  const size = r * 2 + 1;
  const k = new Float32Array(size);
  if (r === 0) {
    k[0] = 1;
    return k;
  }
  const scale = 1 / (sigma * Math.SQRT2);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const x = i - r;
    const v = 0.5 * (erf((x + 0.5) * scale) - erf((x - 0.5) * scale));
    k[i] = v;
    sum += v;
  }
  for (let i = 0; i < size; i++) k[i]! /= sum;
  return k;
}

/**
 * The error function, by Abramowitz & Stegun 7.1.26.
 *
 * Maximum absolute error 1.5e-7 — three orders of magnitude below anything that survives quantisation
 * into a rendered pixel, and the coefficients are published rather than fitted here.
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-a * a);
  return sign * y;
}

function convolvePass(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  kernel: Float32Array,
  horizontal: boolean,
): void {
  const r = (kernel.length - 1) / 2;
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  const stride = horizontal ? 4 : width * 4;
  const lineStep = horizontal ? width * 4 : 4;
  for (let o = 0; o < outer; o++) {
    const base = o * lineStep;
    for (let p = 0; p < inner; p++) {
      let a0 = 0;
      let a1 = 0;
      let a2 = 0;
      let a3 = 0;
      for (let k = -r; k <= r; k++) {
        const idx = base + Math.min(inner - 1, Math.max(0, p + k)) * stride;
        const w = kernel[k + r]!;
        a0 += src[idx]! * w;
        a1 += src[idx + 1]! * w;
        a2 += src[idx + 2]! * w;
        a3 += src[idx + 3]! * w;
      }
      const di = base + p * stride;
      dst[di] = a0;
      dst[di + 1] = a1;
      dst[di + 2] = a2;
      dst[di + 3] = a3;
    }
  }
}

export function boxSizesForGaussian(sigma: number, n: number): number[] {
  const target = sigma * sigma;
  const wIdeal = Math.sqrt((12 * target) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  if (wl < 1) wl = 1;
  const wu = wl + 2;
  const mIdeal = (12 * target - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes: number[] = [];
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
  return sizes;
}

function boxPass(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  r: number,
  horizontal: boolean,
): void {
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  const stride = horizontal ? 4 : width * 4;
  const lineStep = horizontal ? width * 4 : 4;
  const window = 2 * r + 1;
  for (let o = 0; o < outer; o++) {
    const base = o * lineStep;
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    for (let k = -r; k <= r; k++) {
      const idx = base + Math.min(inner - 1, Math.max(0, k)) * stride;
      s0 += src[idx]!;
      s1 += src[idx + 1]!;
      s2 += src[idx + 2]!;
      s3 += src[idx + 3]!;
    }
    for (let i = 0; i < inner; i++) {
      const idx = base + i * stride;
      dst[idx] = s0 / window;
      dst[idx + 1] = s1 / window;
      dst[idx + 2] = s2 / window;
      dst[idx + 3] = s3 / window;
      const addIdx = base + Math.min(inner - 1, i + r + 1) * stride;
      const subIdx = base + Math.max(0, i - r) * stride;
      s0 += src[addIdx]! - src[subIdx]!;
      s1 += src[addIdx + 1]! - src[subIdx + 1]!;
      s2 += src[addIdx + 2]! - src[subIdx + 2]!;
      s3 += src[addIdx + 3]! - src[subIdx + 3]!;
    }
  }
}

/** The tightest region containing every non-transparent pixel. Empty when the surface is empty. */
export function opaqueBounds(s: Surface2D, threshold = 0): PixelRect {
  const { width, height } = s.descriptor.extent;
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  const c: Sample = [0, 0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      getSample(s, x, y, c);
      if (c[3] > threshold) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x >= x1) x1 = x + 1;
        if (y >= y1) y1 = y + 1;
      }
    }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : rectOfSize(0, 0);
}
