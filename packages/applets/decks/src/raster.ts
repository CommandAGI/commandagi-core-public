/**
 * Pictures a PDF or a PowerPoint cannot hold as they are, made into PNG at the size they are drawn.
 *
 * A PDF embeds a PNG or a baseline JPEG. A PowerPoint holds PNG, JPEG, GIF and (since Office 2016) SVG with a PNG
 * fallback. So before an export, an SVG, a WebP or (for the PDF) a GIF becomes a PNG:
 *   - WebP and GIF are decoded by the portable decoders of 2d-core (`decodeImage`), at their own size.
 *   - SVG is drawn by resvg (WebAssembly) at twice the size of its box on the slide, so it stays sharp when a viewer
 *     zooms. resvg is given no fonts: an SVG's `<text>` is not drawn, and a linked image inside it is not fetched.
 * A picture that cannot be decoded (a lossy or animated WebP) stays as it came; the export reports it by name.
 */
import { decodeImage, encodePng } from "@commandagi/2d-core/image";
import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import type { CompiledSlide } from "./scene";
import type { ImageBytes } from "./export";
import { svgToPng } from "#svg-drawer";

/** How many device pixels an SVG gets for each pixel of its box on the slide. */
const SVG_SCALE = 2;
const SVG_MAX_SIDE = 4096;

const head = (bytes: Uint8Array) => new TextDecoder().decode(bytes.subarray(0, 1024));

/** Whether the bytes are an SVG document (by what they hold, not by a name or a declared type). */
export function isSvgBytes(bytes: Uint8Array): boolean {
  return /^﻿?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>\s*)?<svg[\s>]/i.test(head(bytes));
}

/**
 * Draws an SVG document as a PNG whose width is `width` pixels (its height keeps the SVG's proportions), with no fonts.
 * The default draws in this process (raster-local.ts); the api worker passes one that has the share card's worker draw.
 */
export type Rasterise = (svg: Uint8Array, width: number) => Promise<Uint8Array>;

/** The widest PNG an SVG is drawn as, so a rasteriser far away is asked for what the local one would clamp to. */
export const SVG_MAX_WIDTH = SVG_MAX_SIDE;

// ── the pictures of a deck ────────────────────────────────────────────────────────────────────────────────────

interface Box {
  width: number;
  height: number;
  fit: string;
}

/** The box of every picture the slides draw, by element id, as large as any slide draws it. */
function pictureBoxes(compiled: CompiledSlide[]): Map<string, Box> {
  const boxes = new Map<string, Box>();
  const walk = (node: SceneNode) => {
    if (node.kind === "group") {
      for (const child of node.children) walk(child);
      return;
    }
    if (node.kind !== "image") return;
    const prior = boxes.get(node.image.id);
    if (!prior || prior.width * prior.height < node.rect.width * node.rect.height) boxes.set(node.image.id, { width: node.rect.width, height: node.rect.height, fit: node.fit ?? "contain" });
  };
  for (const c of compiled) for (const node of c.scene.nodes) walk(node);
  return boxes;
}

/** The width an SVG is drawn at, so that after its box's fit it has `SVG_SCALE` pixels for each pixel of the box. */
function svgWidth(svg: Uint8Array, box: Box): number {
  const text = head(svg);
  const viewBox = text.match(/viewBox\s*=\s*["']\s*[-\d.eE]+[\s,]+[-\d.eE]+[\s,]+([\d.eE]+)[\s,]+([\d.eE]+)/);
  const w = Number(text.match(/<svg\b[^>]*?\swidth\s*=\s*["']\s*([\d.]+)/)?.[1]);
  const h = Number(text.match(/<svg\b[^>]*?\sheight\s*=\s*["']\s*([\d.]+)/)?.[1]);
  const iw = w > 0 ? w : Number(viewBox?.[1]);
  const ih = h > 0 ? h : Number(viewBox?.[2]);
  if (!(iw > 0 && ih > 0)) return box.width * SVG_SCALE;
  const fit = box.fit === "cover" ? Math.max(box.width / iw, box.height / ih) : box.fit === "fill" ? box.width / iw : box.fit === "none" ? 1 : Math.min(box.width / iw, box.height / ih);
  return iw * fit * SVG_SCALE;
}

export type PictureFormat = "svg" | "webp" | "gif";

export interface ExportPictures {
  /** What the format embeds, by element id. */
  images: ImageBytes;
  /** What was made into a PNG (or given a PNG fallback), by element id: the format it was. */
  converted: Record<string, PictureFormat>;
  /** The pictures that could not be decoded, by element id: the reason. */
  failed: Record<string, string>;
}

/**
 * The deck's pictures as a format embeds them. An SVG becomes a PNG, and a WebP becomes a PNG. A GIF becomes a PNG
 * unless `keep.gif`. With `keep.svg` an SVG stays an SVG and carries its PNG as `png` (a PowerPoint holds both).
 */
export async function exportPictures(
  compiled: CompiledSlide[],
  images: ImageBytes,
  keep: { svg?: boolean; gif?: boolean } = {},
  rasterise: Rasterise = svgToPng,
): Promise<ExportPictures> {
  const boxes = pictureBoxes(compiled);
  const out: ImageBytes = { ...images };
  const converted: ExportPictures["converted"] = {};
  const failed: ExportPictures["failed"] = {};
  for (const [id, asset] of Object.entries(images)) {
    const bytes = asset.bytes;
    const box = boxes.get(id);
    if (!box) continue;
    try {
      if (isSvgBytes(bytes)) {
        const png = await rasterise(bytes, Math.max(1, Math.min(SVG_MAX_WIDTH, Math.round(svgWidth(bytes, box)))));
        converted[id] = "svg";
        out[id] = keep.svg ? { bytes, mime: "image/svg+xml", png } : { bytes: png, mime: "image/png" };
        continue;
      }
      const webp = bytes[0] === 0x52 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
      const gif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
      if (webp || (gif && !keep.gif)) {
        const surface = decodeImage(bytes);
        if (!surface) continue;
        converted[id] = webp ? "webp" : "gif";
        out[id] = { bytes: encodePng(surface), mime: "image/png" };
      }
    } catch (e) {
      failed[id] = e instanceof Error ? e.message : String(e);
    }
  }
  return { images: out, converted, failed };
}
