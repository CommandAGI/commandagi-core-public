/**
 * THE CANVAS OF A PAINTING OR A PHOTO: its size and its export. Pure.
 *
 * `CanvasSizeOptions` and `ExportOptions` are the declarations of the Canvas size and Export operations
 * (operations.ts): the op panel's form, the agent's `paint_canvas_size` / `paint_export` / `photo_export` tools and
 * their handlers read the schema generated from these types (canvas.schemas.json, scripts/workbench/schemas.mjs).
 */
import { encodeJpeg, encodePng, encodeWebp, type Surface2D } from "@commandagi/2d-core/image";

export type Anchor = "topLeft" | "top" | "topRight" | "left" | "center" | "right" | "bottomLeft" | "bottom" | "bottomRight";

/** The canvas made a new size; the picture keeps its pixels and sits at the anchor. */
export interface CanvasSizeOptions {
  /** The canvas width. @unit px @integer @minimum 1 @maximum 30000 */
  width: number;
  /** The canvas height. @unit px @integer @minimum 1 @maximum 30000 */
  height: number;
  /** Where the picture sits in the new canvas. @default "center" */
  anchor: Anchor;
}

/** The flattened picture as an image file. */
export interface ExportOptions {
  /** The file format. A WebP is lossless: the same pixels as the PNG, in a smaller file. @default "png" */
  format: "png" | "jpeg" | "webp";
  /** A JPEG's quality. @unit % @minimum 0.1 @maximum 1 @step 0.01 @default 0.92 @showIf {"format": "jpeg"} */
  quality?: number;
}

const ANCHOR_AT: Record<Anchor, readonly [number, number]> = {
  topLeft: [0, 0], top: [0.5, 0], topRight: [1, 0],
  left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
  bottomLeft: [0, 1], bottom: [0.5, 1], bottomRight: [1, 1],
};

/**
 * The crop rectangle, in the old canvas's pixels, that makes the new size with the picture at the anchor: a crop with a
 * negative corner grows the canvas (both documents' crops move every position by the corner).
 */
export function canvasRect(size: { width: number; height: number }, o: CanvasSizeOptions): { x: number; y: number; width: number; height: number } {
  const [fx, fy] = ANCHOR_AT[o.anchor] ?? ANCHOR_AT.center;
  return { x: Math.round((size.width - o.width) * fx), y: Math.round((size.height - o.height) * fy), width: o.width, height: o.height };
}

export const EXPORT_MIME: Record<ExportOptions["format"], string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
export const EXPORT_EXT: Record<ExportOptions["format"], string> = { png: "png", jpeg: "jpg", webp: "webp" };

/**
 * A flattened picture as the Export operation's file. The editor and the api Worker both call this, so a format the
 * panel offers is one every surface writes, and the bytes are the same wherever the export is made.
 */
export function encodeImage(flat: Surface2D, o: ExportOptions): Uint8Array {
  if (o.format === "png") return encodePng(flat);
  if (o.format === "jpeg") return encodeJpeg(flat, { quality: o.quality ?? 0.92 });
  if (o.format === "webp") return encodeWebp(flat);
  throw new Error(`no encoder for ${String((o as { format: unknown }).format)}`);
}
