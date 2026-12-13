/**
 * Draw — EXPORTERS, both through the one scene compiler.
 *
 * This file used to contain Draw's THIRD 2D renderer: a hand-rolled shape-to-SVG serializer that
 * emitted `<text>` with its own idea of where a line breaks, `<path>` with its own paint attribute
 * mapping, and a `<image>` for a raster value. It agreed with neither the browser renderer nor the
 * pure rasterizer, and like both of them it could not say what it had failed to do.
 *
 * PNG, WebP and SVG now come from the same `Scene2D` the editor viewport draws, through
 * `@commandagi/2d-core` backends. Both return a `RenderReport`, so an export that substituted a font
 * or dropped an effect says so instead of looking finished.
 */

import { compositeId, type DrawEvalCtx, type RasterValue } from "@commandagi/app-draw/graph";
import type { InstanceResolver } from "@commandagi/document/graph";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";
import { encodeWebp, surfaceFromBytes } from "@commandagi/2d-core/image";
import { pageSize } from "./graphdoc.js";
import { paintPageInto, renderPageSvg } from "./render.js";

export interface ExportResult<T> {
  data: T;
  /** What the backend actually did — the fonts it used, and every substitution or approximation. */
  report: RenderReport;
}

/** Flatten one page (composite node) to a PNG data URL at an optional scale. */
export function pageToPngWithReport(
  graph: OpGraph,
  compId: string,
  rasters: Record<string, RasterValue>,
  scale = 1,
  links?: InstanceResolver<DrawEvalCtx>,
): ExportResult<string> {
  const { canvas, report } = pageCanvas(graph, compId, rasters, scale, links);
  return { data: canvas.toDataURL("image/png"), report };
}

/** One page painted on a canvas over white, at `scale`: what the PNG and the WebP exports hold. */
function pageCanvas(
  graph: OpGraph,
  compId: string,
  rasters: Record<string, RasterValue>,
  scale: number,
  links?: InstanceResolver<DrawEvalCtx>,
): { canvas: HTMLCanvasElement; report: RenderReport } {
  const size = pageSize(graph, compId);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(size.w * scale));
  canvas.height = Math.max(1, Math.round(size.h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.restore();
  const report = paintPageInto(ctx, graph, compId, rasters, links, { scale });
  return { canvas, report };
}

/**
 * One page as a lossless WebP: the pixels of the PNG export, written by the shared encoder (the same bytes the api
 * Worker writes for the same pixels).
 */
export function pageToWebp(
  graph: OpGraph,
  compId: string,
  rasters: Record<string, RasterValue>,
  scale = 1,
  links?: InstanceResolver<DrawEvalCtx>,
): Uint8Array {
  const { canvas } = pageCanvas(graph, compId, rasters, scale, links);
  const { width, height } = canvas;
  const pixels = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
  return encodeWebp(surfaceFromBytes(pixels, width, height));
}

export function pageToPng(
  graph: OpGraph,
  compId: string,
  rasters: Record<string, RasterValue>,
  scale = 1,
  links?: InstanceResolver<DrawEvalCtx>,
): string {
  return pageToPngWithReport(graph, compId, rasters, scale, links).data;
}

/** Serialize a page to a standalone SVG — vector out, the same scene in. */
export function pageToSvgWithReport(
  graph: OpGraph,
  compId: string,
  rasters: Record<string, RasterValue>,
  links?: InstanceResolver<DrawEvalCtx>,
): ExportResult<string> {
  const { svg, report } = renderPageSvg(graph, compId, rasters, links);
  return { data: svg, report };
}

export function pageToSvg(
  graph: OpGraph,
  compId: string,
  rasters: Record<string, RasterValue>,
  links?: InstanceResolver<DrawEvalCtx>,
): string {
  return pageToSvgWithReport(graph, compId, rasters, links).data;
}

export { download } from "../transport/download.js";

export { compositeId };
