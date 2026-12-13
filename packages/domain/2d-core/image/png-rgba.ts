// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): raw RGBA to and from PNG.
// The sim's raw-RGBA ↔ PNG bridge. NOT a codec — the codec is `@commandagi/2d-core/image`.
//
// The PNG bitstream itself — CRC'd chunks, the zlib IDAT stream, the five row filters, and the
// 8-bit / non-interlaced / non-palette envelope those are read under — lives once, in the graphics
// substrate. A second complete implementation used to live here, down to the same restriction set
// enforced with its own error messages: two copies that could drift apart on what a valid PNG is,
// which is precisely what the substrate exists to prevent.
//
// What is genuinely local, and all that survives, is the impedance mismatch. The sim speaks raw
// `Uint8ClampedArray` RGBA — that is what `renderView` produces and what the frame transport carries
// as a data URL — while the substrate speaks `Surface2D`, because sample format, colour space and
// alpha convention are an explicit request there rather than a per-caller convention. This module
// states the sim's convention once and converts in both directions.
//
// Lossless on purpose. A vision eval that grades a policy on what it saw must not have JPEG ringing
// between the solver and the grade: an artifact is indistinguishable from a perception failure, and
// the whole point of owning the renderer is that the pixels are exactly what the geometry implies.

import {
  decodePng as decodeSurfacePng,
  encodePng as encodeSurfacePng,
  surfaceToBytes,
  wrapSurface,
  type SurfaceDescriptor,
} from "./index.js";

/** The sim's byte convention: 8-bit straight-alpha sRGB RGBA in one contiguous CPU allocation. */
function rgba8(width: number, height: number): SurfaceDescriptor {
  return {
    sampleFormat: "rgba8",
    colorSpace: "srgb",
    alphaMode: "straight",
    storage: "cpu",
    extent: { width, height },
  };
}

/**
 * Encode RGBA8 pixels as a PNG.
 *
 * `rgba` must be exactly `width * height * 4` bytes: `wrapSurface` throws on any other length rather
 * than encoding a raster whose descriptor disagrees with its own bytes, which the previous local
 * encoder turned into a silently black image.
 */
export function encodePng(width: number, height: number, rgba: Uint8ClampedArray): Uint8Array {
  return encodeSurfacePng(wrapSurface(rgba8(width, height), rgba));
}

/** Base64 for a byte array, without assuming `Buffer` (the engine also runs in the browser). */
export function toBase64(bytes: Uint8Array): string {
  const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += CHARS[a >> 2];
    out += CHARS[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : CHARS[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : CHARS[c & 63];
  }
  return out;
}

/** A `data:` URL for a rendered frame — what the frame transport carries. */
export function pngDataUrl(width: number, height: number, rgba: Uint8ClampedArray): string {
  return `data:image/png;base64,${toBase64(encodePng(width, height, rgba))}`;
}

/** A decoded raster: 8-bit RGBA, row-major from the top-left. */
export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/**
 * Decode a PNG into raw RGBA — real elevation data (`sim/terrain.ts`) is published as PNG, and this
 * is where a terrarium tile becomes samples.
 *
 * A 16-bit PNG is refused by name: its samples do not fit 8 bits, and a DEM read through a wrong
 * assumption about its sample layout becomes noise that looks like mountains. Palette, greyscale and
 * greyscale+alpha are expanded to RGBA by the decoder, so the shape here is the same whatever the
 * source colour type was.
 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  // IHDR's bit depth is the 25th byte of the file.
  if (bytes.length > 24 && bytes[24] === 16) throw new Error("a 16-bit PNG is not read as 8-bit RGBA here: its samples would be rounded");
  const surface = decodeSurfacePng(bytes, rgba8(0, 0));
  const { width, height } = surface.descriptor.extent;
  // `surfaceToBytes` already returns a fresh, exclusively-owned buffer; view it rather than copy again.
  const clamped = surfaceToBytes(surface);
  return {
    width,
    height,
    rgba: new Uint8Array(clamped.buffer, clamped.byteOffset, clamped.byteLength),
  };
}
