/**
 * PHOTO'S WORKING SURFACE — float32, sRGB-encoded, straight alpha — plus the measurement Photo owns.
 *
 * ## Float, not bytes, and why that is a REQUEST rather than an architecture
 *
 * A photograph arrives with its highlights and shadows already near the ends of the range; an exposure
 * lift followed by a curve pull-back is two quantisations to 256 levels, and the second cannot recover
 * what the first threw away — the sky posterises into bands. Stack four adjustment layers, an ordinary
 * edit, and eight bits is visibly not enough.
 *
 * That used to be stated as an architecture ("Draw is the uint8 engine, Photo is the float engine"),
 * and it never was one. It is a POLICY: Photo asks `@commandagi/2d-core` for an `rgba32f` surface, a
 * thumbnail of the same document asks for `rgba8`, and both go through the same operators. The
 * descriptor below is Photo's request, and nothing more than that.
 *
 * The three conventions, each chosen against a real alternative:
 *
 * - **Straight (un-premultiplied) alpha.** Premultiplied composites faster and destroys colour in
 *   transparent regions — exactly where a mask edge lives, so a feathered mask fringes.
 * - **sRGB-ENCODED, not linear light.** Blend modes are DEFINED on encoded values (the CSS compositing
 *   spec, and Photoshop); "multiply" in linear light is a visibly different operation. Adjustments that
 *   are physically about LIGHT (exposure, in stops) convert to linear internally and come back.
 * - **0..1, allowed out of range in flight.** A highlight lifted past 1 by an exposure layer and pulled
 *   back by a curve above it must survive the trip. Clamping happens once, at export.
 */

import {
  createSurface,
  defaultDescriptor,
  type Surface2D,
  type SurfaceDescriptor,
} from "@commandagi/2d-core/image";
import { clamp01, luma } from "@commandagi/2d-core/color";

/** The descriptor Photo works in. Every intermediate in a Photo render has exactly this shape. */
export function photoDescriptor(width: number, height: number): SurfaceDescriptor {
  return {
    ...defaultDescriptor(width, height),
    sampleFormat: "rgba32f",
    colorSpace: "srgb",
    alphaMode: "straight",
  };
}

export function photoSurface(width: number, height: number): Surface2D {
  return createSurface(photoDescriptor(width, height));
}

/**
 * The float samples of a working surface.
 *
 * Throws rather than converting when handed something else. A conversion here would be a FALLBACK: the
 * caller asked for a float pipeline and got bytes, and quietly widening them hides which of the two is
 * actually wrong.
 */
export function floatSamples(s: Surface2D): Float32Array {
  if (!(s.data instanceof Float32Array)) {
    throw new Error(
      `photo operates on float surfaces; got ${s.descriptor.sampleFormat} (${s.data.constructor.name})`,
    );
  }
  return s.data;
}

export const surfaceWidth = (s: Surface2D): number => s.descriptor.extent.width;
export const surfaceHeight = (s: Surface2D): number => s.descriptor.extent.height;

/**
 * A 256-bin histogram per channel plus luma, over the OPAQUE part of the surface.
 *
 * Transparent pixels are excluded rather than counted as black — a document with a transparent margin
 * would otherwise show a spike at zero that belongs to nothing in the picture, and the spike is exactly
 * where a photographer looks to decide whether the shadows are clipped.
 *
 * Photo-specific measurement: a paint stroke has no exposure-analysis use for this, which is why it
 * lives here and not in the graphics package.
 */
export function histogram(surface: Surface2D): {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  count: number;
} {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  let count = 0;
  const data = floatSamples(surface);
  const bin = (v: number): number => Math.min(255, Math.max(0, Math.round(clamp01(v) * 255)));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! <= 0) continue;
    const rv = data[i]!;
    const gv = data[i + 1]!;
    const bv = data[i + 2]!;
    r[bin(rv)]!++;
    g[bin(gv)]!++;
    b[bin(bv)]!++;
    l[bin(luma(rv, gv, bv))]!++;
    count++;
  }
  return { r, g, b, luma: l, count };
}
