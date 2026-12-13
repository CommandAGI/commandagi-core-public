/**
 * ONE DOOR TO THE PORTABLE DECODERS: an image file's bytes to a surface, by what the bytes are (never by a file name
 * or a declared type). What a headless reader (the api Worker, the host, a test) calls for a picture a document names.
 *
 * Read: PNG (every colour type and depth, interlaced too), baseline JPEG, lossless WebP, a GIF's first frame.
 * Refused by name, by the decoder that knows the format: a progressive JPEG, a lossy or animated WebP.
 */
import type { Surface2D, SurfaceDescriptor } from "../surface.js";
import { decodeGif, isGif } from "./gif.js";
import { decodeJpeg, isJpeg } from "./jpeg.js";
import { decodePng, isPng } from "./png.js";
import { decodeWebp, isWebp } from "./webp.js";

/** The formats `decodeImage` reads, for a message that says what is read. */
export const DECODED_FORMATS = "PNG, baseline JPEG, lossless WebP and GIF (its first frame)";

/** The surface an image file holds. Null: the bytes are in no format read here. A format read in part throws by name. */
export function decodeImage(bytes: Uint8Array, descriptor?: SurfaceDescriptor): Surface2D | null {
  if (isPng(bytes)) return decodePng(bytes, descriptor);
  if (isJpeg(bytes)) return decodeJpeg(bytes, descriptor);
  if (isWebp(bytes)) return decodeWebp(bytes, descriptor);
  if (isGif(bytes)) return decodeGif(bytes, descriptor);
  return null;
}

/**
 * A whole document's raster layers, decoded: what a headless consumer needs before it can composite. A layer whose
 * bytes are in no format read here throws by its id: a picture with a layer left out is a wrong picture.
 */
export function decodeLayerAssets(
  assets: Record<string, { bytes: Uint8Array; mime?: string }>,
  descriptor?: SurfaceDescriptor,
): Record<string, Surface2D> {
  const out: Record<string, Surface2D> = {};
  for (const [id, asset] of Object.entries(assets)) {
    const surface = decodeImage(asset.bytes, descriptor);
    if (!surface) throw new Error(`layer ${id}: ${asset.mime ?? "this format"} is not decoded here (${DECODED_FORMATS} are)`);
    out[id] = surface;
  }
  return out;
}
