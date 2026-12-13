/**
 * The pixels of a drawing's placed images and raster layers, decoded without a canvas: what a headless reader (the
 * api Worker's `draw_export`, a test) gives the evaluator and the scene compiler, as the editor gives them the pixels
 * its browser decoded (`ui/loader.ts hydrateRasters`). A placed image keeps its natural size; a raster layer covers
 * the page. Pure: the portable decoders of `@commandagi/2d-core/image` (`decodeImage`).
 */
import { DECODED_FORMATS, decodeImage, resampleSurface } from "@commandagi/2d-core/image";
import type { OpGraph } from "@commandagi/document/graph/types";
import { drawMeta } from "./document.js";
import { drawDescriptor, rasterOf, type RasterValue } from "./values.js";

/** The node types that hold pixels read from an image file. */
export const PIXEL_NODES: ReadonlySet<string> = new Set(["image", "raster-layer"]);

/**
 * `files` are the image files the nodes name, by node id. A file the portable decoders do not read (a progressive
 * JPEG, a lossy or animated WebP, another format) leaves its node without pixels and is named in `undecoded` with the
 * reason: a picture is never guessed.
 */
export function decodeRasters(
  graph: OpGraph,
  files: Readonly<Record<string, { bytes: Uint8Array; mime?: string }>>,
): { rasters: Record<string, RasterValue>; undecoded: { node: string; reason: string }[] } {
  const page = drawMeta(graph);
  const rasters: Record<string, RasterValue> = {};
  const undecoded: { node: string; reason: string }[] = [];
  for (const [id, file] of Object.entries(files)) {
    const node = graph.nodes[id];
    if (!node || !PIXEL_NODES.has(node.type)) continue;
    try {
      const natural = decodeImage(file.bytes, drawDescriptor(1, 1));
      if (!natural) {
        undecoded.push({ node: id, reason: `${file.mime ?? "this format"} is not decoded here (${DECODED_FORMATS} are)` });
        continue;
      }
      rasters[id] = rasterOf(node.type === "raster-layer" ? resampleSurface(natural, page.width, page.height) : natural);
    } catch (e) {
      undecoded.push({ node: id, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { rasters, undecoded };
}
