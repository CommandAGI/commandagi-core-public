// draw-eval — the thin @napi-rs/canvas adapter, on the ONE scene compiler.
//
// The Worker runs a drawing's code (`X.draw.tsx`) and sends the op graph it declares. Evaluate the selected page,
// compile it to a `Scene2D`, and render THAT through the Canvas2D backend on a Skia context. This service and the
// browser editor now run the same compiler and the same backend implementation — before, the service
// ran the pure software rasterizer (text as a filled box, its own gradient sampler) while the editor
// ran Canvas2D, so an eval graded a picture the author never saw.
//
// The render REPORT comes back with the PNG, so a grader can see which fonts were substituted and what
// the backend could not do rather than scoring an approximation as if it were the document.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createDrawCtx, drawMeta, drawRegistry, fromFolderOf, listPages, loaderOf, prepareLinks, drawDescriptor, rasterOf, type LinkedFile } from "@commandagi/app-draw/graph";
import type { RasterValue } from "@commandagi/app-draw/graph/values";
import { paintPageInto } from "@commandagi/app-draw/ui/render";
import { surfaceFromBytes } from "@commandagi/2d-core/image";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";
import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";

export interface RasterizeOpts {
  /** Output width in px; overrides `scale` (scale := width / page.width). */
  width?: number;
  /** Device-pixel scale over document space (default 1). Ignored when `width` is set. */
  scale?: number;
  /** Page index to render (default 0). */
  page?: number;
  /** Optional base fill under the page background (e.g. "#ffffff" to flatten transparency). */
  background?: string;
  /** The image files the graph's nodes name, keyed by the relative path they name them by. */
  files?: Record<string, Uint8Array>;
  /**
   * The drawings the graph's links name (and the drawings those link), already run: each by its path from the
   * drawing's folder. Their image files are in `files`, by their path from the drawing's folder too.
   */
  links?: LinkedFile[];
}

export interface RasterizeResult {
  png: Buffer;
  width: number;
  height: number;
  page: number;
  /** What the backend actually did. Never discard this — it is how a grader sees a substitution. */
  report: RenderReport;
  /** The linked drawings that were drawn; `unread`: the files a link names that were not sent. */
  linked: number;
  unread: string[];
}

/** Decode one embedded/streamed raster-source node's bytes into a Draw raster value. */
async function decodeRaster(bytes: Uint8Array | string): Promise<RasterValue | null> {
  try {
    const buf = typeof bytes === "string" ? Buffer.from(bytes, "base64") : Buffer.from(bytes);
    const img = await loadImage(buf);
    const w = img.width;
    const h = img.height;
    if (!w || !h) return null;
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    return rasterOf(surfaceFromBytes(data, w, h, drawDescriptor(w, h)));
  } catch {
    return null;
  }
}

/** The file a node names beside the document (`__asset.$file`, the code's `src`), or null. */
function fileOf(node: GraphNode): string | null {
  const a = (node.inputs as { __asset?: { kind?: string; $file?: string } }).__asset;
  return a?.kind === "file" && typeof a.$file === "string" ? a.$file : null;
}

/** Decode every raster-source node whose image file was supplied, keyed by node id. */
async function decodeRasters(
  graph: OpGraph,
  files: Record<string, Uint8Array>,
  /** The graph's own path from the folder `files` are named from (a linked drawing's); absent: the drawing itself. */
  from?: string,
): Promise<Record<string, RasterValue>> {
  const rasters: Record<string, RasterValue> = {};
  for (const node of Object.values(graph.nodes) as GraphNode[]) {
    if (node.type !== "image" && node.type !== "raster-layer") continue;
    const path = fileOf(node);
    const bytes = path ? files[fromFolderOf(from, path)] : undefined;
    if (!bytes) continue; // no file supplied — render as placeholder
    const px = await decodeRaster(bytes);
    if (px) rasters[node.id] = px;
  }
  return rasters;
}

/** Rasterize a drawing's op graph (plus its image files) to a PNG Buffer through the shared scene compiler. */
export async function rasterizeGraph(
  graph: OpGraph,
  opts: RasterizeOpts = {},
): Promise<RasterizeResult> {
  if (!graph || typeof graph !== "object" || !graph.nodes) throw new Error("graph is not an op graph");
  const pages = listPages(graph);
  if (!pages.length) throw new Error("document has no pages");

  const pageIndex = Math.max(0, Math.min(pages.length - 1, opts.page ?? 0));
  const page = pages[pageIndex]!;
  const scale = opts.width && page.width > 0 ? opts.width / page.width : (opts.scale ?? 1);

  const rasters = await decodeRasters(graph, opts.files ?? {});
  // Every linked drawing's pixels are decoded first: the lookup the evaluator reads is synchronous.
  const pixels = new Map<LinkedFile, Record<string, RasterValue>>();
  for (const file of opts.links ?? []) pixels.set(file, await decodeRasters(file.graph, opts.files ?? {}, file.path));
  const links = await prepareLinks(
    graph,
    loaderOf(opts.links ?? [], (file, resolver) => {
      const m = drawMeta(file.graph);
      return createDrawCtx({ width: m.width, height: m.height, rasters: pixels.get(file) ?? {}, resolver, registry: drawRegistry });
    }),
  );
  const outW = Math.max(1, Math.round(page.width * scale));
  const outH = Math.max(1, Math.round(page.height * scale));

  const canvas = createCanvas(outW, outH);
  const ctx = canvas.getContext("2d");
  if (opts.background) {
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, outW, outH);
  }
  const report = paintPageInto(
    ctx as unknown as Parameters<typeof paintPageInto>[0],
    graph,
    page.compositeId,
    rasters,
    links.resolver,
    { scale },
  );

  return { png: canvas.toBuffer("image/png"), width: outW, height: outH, page: pageIndex, report, linked: (opts.links ?? []).length, unread: links.unread };
}
