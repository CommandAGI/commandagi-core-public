/**
 * Pixels of a page: a canvas in the browser (OffscreenCanvas, or a <canvas>), `@napi-rs/canvas` in Node. Export,
 * visual compare, OCR, redaction's image pass and compression all draw through here.
 */
import type { Pdf } from "./document.ts";

export interface Raster {
  width: number;
  height: number;
  /** RGBA, row by row from the top. */
  data: Uint8ClampedArray;
}

type AnyCanvas = { width: number; height: number; getContext(kind: "2d"): unknown };

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined";
/** Node's canvas, named in a variable so the browser bundle does not try to carry a native module. */
const NODE_CANVAS = "@napi-rs/canvas";

export async function createCanvas(width: number, height: number): Promise<AnyCanvas> {
  if (isNode) {
    const { createCanvas } = (await import(NODE_CANVAS)) as unknown as { createCanvas(w: number, h: number): AnyCanvas };
    return createCanvas(width, height);
  }
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height) as unknown as AnyCanvas;
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c as unknown as AnyCanvas;
}

/** Encode a canvas as PNG or JPEG bytes. */
export async function encodeCanvas(canvas: AnyCanvas, type: "png" | "jpeg", quality = 0.9): Promise<Uint8Array> {
  const c = canvas as { encode?: (f: string, q?: number) => Promise<Uint8Array>; convertToBlob?: (o: unknown) => Promise<Blob>; toBlob?: (cb: (b: Blob | null) => void, t: string, q?: number) => void };
  if (c.encode) return new Uint8Array(await c.encode(type, type === "jpeg" ? Math.round(quality * 100) : undefined));
  const blob = c.convertToBlob
    ? await c.convertToBlob({ type: `image/${type}`, quality })
    : await new Promise<Blob>((resolve, reject) => c.toBlob!((b) => (b ? resolve(b) : reject(new Error("the canvas could not be encoded"))), `image/${type}`, quality));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Draw page `index` on a white background at `dpi` (72 = 1 pixel per point). */
export async function renderPageCanvas(pdf: Pdf, index: number, opts: { dpi?: number; annotations?: boolean; layers?: Record<string, boolean> } = {}): Promise<AnyCanvas> {
  const canvas = await createCanvas(1, 1);
  await pdf.render(index, canvas, { scale: (opts.dpi ?? 144) / 72, background: "rgb(255,255,255)", ...(opts.annotations !== undefined ? { annotations: opts.annotations } : {}), ...(opts.layers ? { layers: opts.layers } : {}) });
  return canvas;
}

export async function renderPage(pdf: Pdf, index: number, opts: { dpi?: number; annotations?: boolean } = {}): Promise<Raster> {
  const canvas = await renderPageCanvas(pdf, index, opts);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: img.width, height: img.height, data: img.data };
}

/** RGBA pixels as PNG or JPEG bytes. */
export async function encodeRaster(r: Raster, type: "png" | "jpeg", quality = 0.9): Promise<Uint8Array> {
  const canvas = await createCanvas(r.width, r.height);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const img = ctx.createImageData(r.width, r.height);
  img.data.set(r.data);
  ctx.putImageData(img, 0, 0);
  return encodeCanvas(canvas, type, quality);
}

/** Decode PNG or JPEG bytes to RGBA pixels. */
export async function decodeImage(bytes: Uint8Array): Promise<Raster> {
  if (isNode) {
    const { Image } = (await import(NODE_CANVAS)) as unknown as { Image: new () => { src: Uint8Array; width: number; height: number } };
    const img = new Image();
    img.src = bytes;
    const canvas = await createCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    ctx.drawImage(img as unknown as CanvasImageSource, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height);
    return { width: d.width, height: d.height, data: d.data };
  }
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  const canvas = await createCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.drawImage(bitmap, 0, 0);
  const d = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  return { width: d.width, height: d.height, data: d.data };
}
