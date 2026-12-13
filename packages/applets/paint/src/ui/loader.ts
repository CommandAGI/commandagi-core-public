// Paint — the image decoder. DOM-only (`createImageBitmap` / `OffscreenCanvas`), which is why it lives in `ui/`
// rather than the headless `../` engine. It turns the bytes of an image file a paint document in code names (a
// layer's `src`) into a `Surface2D` the compositor reads.

import { surfaceFromBytes, type Surface2D } from "@commandagi/2d-core/image";
import { paintDescriptor } from "../surface";

export function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, "") || name;
}

/**
 * DECODE CHOICE, stated rather than defaulted silently (the task that added this file asked for it):
 * `createImageBitmap`/`OffscreenCanvas` — the browser's own decoder — rather than the pure-JS
 * `decodeLayerAssets` (`@commandagi/2d-core/image`), which exists so a DOM-free consumer (the api worker's agent
 * tools, a headless eval Lambda) can still read a layer's pixels. Both decode the same RGBA8 PNGs; the browser
 * path is materially faster on a large layer (a native decoder vs. a zlib-inflate + Paeth-unfilter loop in JS),
 * and a headless consumer never imports this module.
 */
export async function decodeImageBytes(
  bytes: Uint8Array,
): Promise<{ buffer: Surface2D; width: number; height: number }> {
  const blob = new Blob([bytes as BlobPart]);
  const bitmap = await createImageBitmap(blob);
  // Read the size BEFORE close(): a closed ImageBitmap reports 0 × 0, which decoded every picture to nothing.
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  ctx.drawImage(bitmap, 0, 0);
  const data = ctx.getImageData(0, 0, width, height);
  bitmap.close();
  return {
    buffer: surfaceFromBytes(data.data, width, height, paintDescriptor(width, height)),
    width,
    height,
  };
}
