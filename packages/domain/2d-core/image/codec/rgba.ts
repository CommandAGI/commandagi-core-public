/**
 * An image file's bytes as 8-bit straight-alpha RGBA, `{ width, height, data }` (the shape of a browser's ImageData):
 * what a reader with no canvas hands a raster consumer (the local host's character_art tool,
 * packages/domain/world/character-art.js). The decoders are `decodeImage`'s; bundled for the host as
 * `code/image-codec.js` (scripts/workbench/bundle.mjs).
 */
import { surfaceToBytes } from "../surface.js";
import { DECODED_FORMATS, decodeImage } from "./decode.js";

export { DECODED_FORMATS };

/** The pixels of an image file, or null when the bytes are in no format read here. */
export function decodeRgba(bytes: Uint8Array): { width: number; height: number; data: Uint8ClampedArray } | null {
  const surface = decodeImage(bytes);
  if (!surface) return null;
  const { width, height } = surface.descriptor.extent;
  return { width, height, data: surfaceToBytes(surface) };
}
