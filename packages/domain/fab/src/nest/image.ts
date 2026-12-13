/**
 * AN ENGRAVE'S IMAGE FILE AS GREY — the bytes of the file an `<engrave src>` names, to the {@link GrayImage} the
 * raster engine burns. One decoder for every reader (the nesting mode in a browser, a test, a headless run):
 * 2d-core's portable codecs, so a picture burns the same whoever read it.
 *
 * Grey is Rec. 601 luma. A transparent pixel is composited over white, and white is never burned: the part of a logo
 * with no ink stays bare stock.
 */
import { DECODED_FORMATS, decodeImage, surfaceToBytes } from "@commandagi/2d-core/image";
import type { GrayImage } from "./raster";

export function grayOfImageFile(bytes: Uint8Array, name = "the image"): GrayImage {
  const surface = decodeImage(bytes);
  if (!surface) throw new Error(`${name} is in no format read here (${DECODED_FORMATS} are)`);
  const { width, height } = surface.descriptor.extent;
  const rgba = surfaceToBytes(surface);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const a = rgba[i * 4 + 3]! / 255;
    const luma = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
    gray[i] = Math.round(luma * a + 255 * (1 - a));
  }
  return { widthPx: width, heightPx: height, gray };
}
