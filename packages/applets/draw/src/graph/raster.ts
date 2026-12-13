/**
 * Draw 2D op-graph — the RASTER FILTERS.
 *
 * ## What used to be here, and why it is gone
 *
 * This file was a 750-line software rasterizer: scanline polygon fills, stroke expansion by disc
 * stamping, per-pixel gradient sampling, blend-mode compositing — and text drawn as a filled BOX,
 * gradients that were a different implementation from the browser's, patterns that collapsed to
 * nothing, and rotation of a placed image silently dropped. Meanwhile `graphRender.ts` drew the same
 * document through Canvas2D with real glyphs and real gradients. One document, two renderers, two
 * fidelity envelopes, and no way to tell from the output which one you were looking at.
 *
 * Both are deleted. Draw compiles to a `Scene2D` (`../scene.ts`) and every surface renders THAT through
 * a `@commandagi/2d-core` backend that declares what it can do and reports what it could not.
 *
 * What survives is what was genuinely Draw's: the FILTERS the raster-family ops run — blur, levels,
 * threshold, bucket fill, photo adjust, crop, place. They are real domain operations on pixels, not a
 * second renderer, and they now operate on `Surface2D` in 0..1 floats.
 *
 * ## The 0..255 parameter convention, stated
 *
 * Levels, threshold, flood-fill tolerance and the adjust ranges are authored in 0..255 — that is what
 * `./input-spec.ts` declares and what every drawing holds. The SAMPLES are 0..1. So each filter
 * converts at its own boundary rather than the document changing units, which would silently reinterpret
 * every saved file.
 */

import { hslToRgb, rgbToHsl, luma, clamp01 } from "@commandagi/2d-core/color";
import {
  blitSurface,
  gaussianBlurSurface,
  createSurface,
  cropSurface,
  resampleSurface,
  type Surface2D,
} from "@commandagi/2d-core/image";
import type { RasterValue } from "./values.js";
import { blankRaster, cloneRaster, drawDescriptor, parseColor, rasterSamples } from "./values.js";

const BYTE = 1 / 255;

/**
 * Blur a raster by a RADIUS in pixels.
 *
 * The blur itself is `@commandagi/2d-core`'s — this file used to carry its own single box pass, which
 * existed for one good reason: the substrate's blur did not premultiply, and blurring straight-alpha
 * samples drags the colour of fully transparent pixels into visible ones (an eraser stroke leaves
 * alpha 0 over whatever was underneath, and that colour came back as a halo). The substrate honours
 * `alphaMode` now, so the copy is gone.
 *
 * Two things had to be got right to make the swap not a regression.
 *
 * THE PARAMETER IS A RADIUS, and `blurSurface`/`gaussianBlurSurface` take a STANDARD DEVIATION. The
 * mapping is the one that PRESERVES THE SPREAD of the box the parameter used to mean: a single box of
 * radius r has variance ((2r+1)^2 - 1) / 12, so sigma = sqrt of that. The visible change is that the
 * kernel is Gaussian-shaped instead of square, not that the blur got wider or narrower. The tempting
 * sigma = radius/3 convention is for a TRUNCATION radius, not a box width, and using it here would
 * have made the default radius of 4 a barely-visible blur.
 *
 * AND IT IS THE GAUSSIAN, not the three-box approximation. At Draw's radii the box decomposition is
 * below its own declared validity floor (radius 4 maps to sigma 2.58, radius 1 to 0.816, and
 * `graphics/blur-box3` declares [1.5, 512]); a raster filter is also the one place where the extra
 * cost is irrelevant, because it runs once per graph rebuild rather than once per frame.
 */
export function boxBlur(src: RasterValue, radius: number): RasterValue {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return cloneRaster(src);
  const sigma = Math.sqrt(((2 * r + 1) ** 2 - 1) / 12);
  return { ...src, surface: gaussianBlurSurface(src.surface, sigma) };
}

/** Per-channel levels: remap [inBlack,inWhite] -> [outBlack,outWhite] with gamma. Parameters in 0..255. */
export function levels(
  src: RasterValue,
  o: { inBlack?: number; inWhite?: number; gamma?: number; outBlack?: number; outWhite?: number },
): RasterValue {
  const inB = (o.inBlack ?? 0) * BYTE;
  const inW = (o.inWhite ?? 255) * BYTE;
  const g = o.gamma && o.gamma > 0 ? o.gamma : 1;
  const outB = (o.outBlack ?? 0) * BYTE;
  const outW = (o.outWhite ?? 255) * BYTE;
  const out = cloneRaster(src);
  const d = rasterSamples(out);
  const map = (v: number): number => {
    let t = (v - inB) / Math.max(1e-6, inW - inB);
    t = clamp01(t);
    t = Math.pow(t, 1 / g);
    return outB + t * (outW - outB);
  };
  for (let i = 0; i < d.length; i += 4) {
    d[i] = map(d[i]!);
    d[i + 1] = map(d[i + 1]!);
    d[i + 2] = map(d[i + 2]!);
  }
  return out;
}

/** Threshold to black/white on luminance at `level` 0..255 (alpha preserved). */
export function threshold(src: RasterValue, level: number): RasterValue {
  const cut = level * BYTE;
  const out = cloneRaster(src);
  const d = rasterSamples(out);
  for (let i = 0; i < d.length; i += 4) {
    const v = luma(d[i]!, d[i + 1]!, d[i + 2]!) >= cut ? 1 : 0;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  return out;
}

/** Scanline flood fill at (x,y) with a color, matching within `tolerance` (0..255 per channel). */
export function floodFill(
  src: RasterValue,
  x: number,
  y: number,
  color: string,
  tolerance = 16,
): RasterValue {
  const out = cloneRaster(src);
  const { width: w, height: h } = out.surface.descriptor.extent;
  const data = rasterSamples(out);
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= w || py >= h) return out;
  const start = (py * w + px) * 4;
  const t = [data[start]!, data[start + 1]!, data[start + 2]!, data[start + 3]!];
  const [fr, fg, fb, fa] = parseColor(color);
  const tol = tolerance * BYTE;
  const match = (i: number): boolean =>
    Math.abs(data[i]! - t[0]!) <= tol &&
    Math.abs(data[i + 1]! - t[1]!) <= tol &&
    Math.abs(data[i + 2]! - t[2]!) <= tol &&
    Math.abs(data[i + 3]! - t[3]!) <= tol;
  const stack: Array<[number, number]> = [[px, py]];
  while (stack.length) {
    const [cx, cy] = stack.pop()!;
    let nx = cx;
    while (nx >= 0 && match((cy * w + nx) * 4)) nx--;
    nx++;
    let up = false;
    let down = false;
    while (nx < w && match((cy * w + nx) * 4)) {
      const i = (cy * w + nx) * 4;
      data[i] = fr;
      data[i + 1] = fg;
      data[i + 2] = fb;
      data[i + 3] = fa;
      if (cy > 0 && match(((cy - 1) * w + nx) * 4)) {
        if (!up) {
          stack.push([nx, cy - 1]);
          up = true;
        }
      } else up = false;
      if (cy < h - 1 && match(((cy + 1) * w + nx) * 4)) {
        if (!down) {
          stack.push([nx, cy + 1]);
          down = true;
        }
      } else down = false;
      nx++;
    }
  }
  return out;
}

/** Coverage mask (the alpha channel, 0..1) of a raster — used by the compound and clip ops. */
export function alphaMask(r: RasterValue): Float32Array {
  const { width, height } = r.surface.descriptor.extent;
  const data = rasterSamples(r);
  const m = new Float32Array(width * height);
  for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3]!;
  return m;
}

/**
 * Crop `src` to the pixel rect `[x,y,w,h]`.
 *
 * Out-of-bounds pixels stay transparent, which is `getSample`'s contract rather than a special case
 * this file has to implement: a crop reaching past the source is a legitimate authoring operation
 * (crop-to-expand), and edge replication there would be a different, wrong picture.
 */
export function cropRaster(
  src: RasterValue,
  x: number,
  y: number,
  w: number,
  h: number,
): RasterValue {
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  return {
    ...src,
    surface: cropSurface(src.surface, {
      x0,
      y0,
      x1: x0 + Math.max(1, Math.round(w)),
      y1: y0 + Math.max(1, Math.round(h)),
    }),
  };
}

/**
 * Place `src` pixels into a fresh document-sized raster at the vector-space rect `[x,y,w,h]`.
 *
 * This is how an `image` node sits among vector shapes and can be moved and scaled like a placed
 * picture. ROTATION is not applied here and never was — it rides on the value's `transform` and is
 * applied by the scene compiler, where it is a real affine on an image node rather than an "honest
 * limit of the DOM-free rasterizer" that only one of Draw's two renderers used to honour.
 *
 * Resample then blit, both from the substrate. The private version this replaced point-sampled
 * (`Math.floor(u * sw)`), so a placed photo scaled down aliased visibly — `resampleSurface` is
 * bilinear and switches to an area-average box filter past 2x downscale, which is the case that
 * aliased worst.
 */
export function placeRaster(
  src: RasterValue,
  docW: number,
  docH: number,
  scale: number,
  place: { x: number; y: number; w: number; h: number },
): RasterValue {
  const out = blankRaster(docW * scale, docH * scale);
  const pw = place.w * scale;
  const ph = place.h * scale;
  if (pw <= 0 || ph <= 0) return out;
  blitSurface(
    out.surface,
    resampleSurface(src.surface, pw, ph),
    Math.round(place.x * scale),
    Math.round(place.y * scale),
  );
  return out;
}

/**
 * Per-pixel photo adjustments on straight-alpha RGB (alpha preserved). Every parameter is 0 = identity
 * (all-zero ⇒ exact no-op clone). Order: exposure → brightness → contrast → temperature → saturation →
 * vibrance → hue. Ranges are ~[-1,1] (hue in degrees).
 */
export interface AdjustParams {
  brightness?: number;
  contrast?: number;
  saturation?: number;
  hue?: number;
  exposure?: number;
  temperature?: number;
  vibrance?: number;
}

export function adjust(src: RasterValue, o: AdjustParams): RasterValue {
  const brightness = o.brightness ?? 0;
  const contrast = o.contrast ?? 0;
  const saturation = o.saturation ?? 0;
  const hue = o.hue ?? 0;
  const exposure = o.exposure ?? 0;
  const temperature = o.temperature ?? 0;
  const vibrance = o.vibrance ?? 0;
  const out = cloneRaster(src);
  if (!brightness && !contrast && !saturation && !hue && !exposure && !temperature && !vibrance)
    return out; // identity
  const gain = Math.pow(2, exposure);
  const contrastF = 1 + contrast;
  const satF = 1 + saturation;
  const d = rasterSamples(out);
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i]!;
    let g = d[i + 1]!;
    let b = d[i + 2]!;
    r *= gain;
    g *= gain;
    b *= gain;
    if (brightness) {
      r += brightness;
      g += brightness;
      b += brightness;
    }
    if (contrast) {
      r = (r - 0.5) * contrastF + 0.5;
      g = (g - 0.5) * contrastF + 0.5;
      b = (b - 0.5) * contrastF + 0.5;
    }
    if (temperature) {
      const t = temperature * (50 * BYTE);
      r += t;
      b -= t;
    }
    if (saturation) {
      const lum = luma(r, g, b);
      r = lum + (r - lum) * satF;
      g = lum + (g - lum) * satF;
      b = lum + (b - lum) * satF;
    }
    if (vibrance) {
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const vf = 1 + vibrance * (1 - sat);
      const lum = luma(r, g, b);
      r = lum + (r - lum) * vf;
      g = lum + (g - lum) * vf;
      b = lum + (b - lum) * vf;
    }
    if (hue) {
      const [h, s, l] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      const h2 = (((h + hue / 360) % 1) + 1) % 1;
      const [nr, ng, nb] = hslToRgb(h2, s, l);
      r = nr;
      g = ng;
      b = nb;
    }
    // Clamped here and nowhere else: an adjust chain is allowed to run out of range in flight, but a
    // saved raster op's OUTPUT is a picture, and a picture's samples are in gamut.
    d[i] = clamp01(r);
    d[i + 1] = clamp01(g);
    d[i + 2] = clamp01(b);
  }
  return out;
}
