/**
 * PAINT'S WORKING SURFACE — float32, sRGB-encoded, straight alpha.
 *
 * Same request as Photo's, for a different reason. Photo needs the headroom because a photograph
 * arrives with its tones already near the ends of the range; Paint needs it because a brush stroke is
 * DOZENS of low-alpha stamps composited onto each other, and at 8 bits each stamp is a quantisation
 * that compounds into visible banding along the stroke.
 *
 * Both are a REQUEST, not an architecture: a `.paint.tsx` thumbnail asks the same document for `rgba8`
 * and gets it, through the same operators.
 */

import {
  createSurface,
  defaultDescriptor,
  type Surface2D,
  type SurfaceDescriptor,
} from "@commandagi/2d-core/image";

export function paintDescriptor(width: number, height: number): SurfaceDescriptor {
  return {
    ...defaultDescriptor(width, height),
    sampleFormat: "rgba32f",
    colorSpace: "srgb",
    alphaMode: "straight",
  };
}

export function paintSurface(width: number, height: number): Surface2D {
  return createSurface(paintDescriptor(width, height));
}

/**
 * The float samples of a working surface. Throws rather than converting when handed something else —
 * a silent widening would hide which of the caller and the surface is actually wrong.
 */
export function floatSamples(s: Surface2D): Float32Array {
  if (!(s.data instanceof Float32Array)) {
    throw new Error(
      `paint operates on float surfaces; got ${s.descriptor.sampleFormat} (${s.data.constructor.name})`,
    );
  }
  return s.data;
}

export const extentOf = (s: Surface2D): { width: number; height: number } => s.descriptor.extent;
