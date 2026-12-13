// Draw — the loader. A drawing is code (`.draw.tsx`): its code session reads and runs it, and this file supplies
// the pixels its placed images and raster layers name (`hydrateRasters`, the files beside the code). It also turns
// an image the person opens in Draw — an `.svg`, or a raster image — into an `OpGraph`, an import whose first save
// writes a drawing in code beside it (`importDrawGraph`), and it writes a bitmap the editor places into a drawing in
// code beside the code (`placeBitmapBesideCode`). Decoding and SVG import are DOM-only (createImageBitmap / canvas /
// DOMParser); the place helper is pure. SVG import is best-effort (common elements only); a raster import is a single
// raster layer that names the image file.
//
// A paint document is NOT handled here: app-paint owns it.

import type { RefFileMeta } from "@commandagi/document/references";
import type { ReadRelative } from "@commandagi/document/package";
import { NODE_ASSET_PARAM } from "@commandagi/document/package";
import { PIXEL_NODES, createDrawGraph, drawDescriptor, drawMeta, rasterOf, type RasterValue } from "@commandagi/app-draw/graph";
import { encodePng, surfaceFromBytes } from "@commandagi/2d-core/image";
import { parseSvgPath } from "@commandagi/2d-core/2d/svgPath";
import { addNode } from "@commandagi/document/graph/mutate";
import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import type { SubPath } from "@commandagi/app-draw/types";
import { addLayer, addShape } from "./graphdoc.js";
import { compositeId } from "@commandagi/app-draw/graph";
import { fromGeometrySubPath } from "@commandagi/app-draw/scene";

import { literals, appendChannel } from "@commandagi/document/graph";
const DEFAULT_SIZE = { w: 1280, h: 720 };

export interface DrawImportResult {
  graph: OpGraph;
  rasters: Record<string, RasterValue>;
  size: { w: number; h: number };
  /** What was imported (drives the ImportBanner; the first save writes `<stem>.draw.tsx` beside it). */
  importedFrom: string;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Decode encoded image bytes/blob into a straight-alpha RasterValue sized `w×h` (page-sized). */
async function decodeSized(src: Blob | Uint8Array, w: number, h: number): Promise<RasterValue | null> {
  try {
    const blob = src instanceof Blob ? src : new Blob([new Uint8Array(src)]);
    const bmp = await createImageBitmap(blob);
    const c = makeCanvas(w, h);
    // A scratch canvas that exists only to be read back.
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, w, h);
    return rasterFromImageData(ctx.getImageData(0, 0, c.width, c.height));
  } catch {
    return null;
  }
}

/** An `ImageData`'s bytes as a Draw raster value (float working surface). */
function rasterFromImageData(data: ImageData): RasterValue {
  return rasterOf(surfaceFromBytes(data.data, data.width, data.height, drawDescriptor(data.width, data.height)));
}

/** Decode into a NATURAL-size RasterValue (for placeable image nodes — the image op places it into the doc). */
async function decodeNatural(src: Blob | Uint8Array): Promise<{ raster: RasterValue; w: number; h: number } | null> {
  try {
    const blob = src instanceof Blob ? src : new Blob([new Uint8Array(src)]);
    const bmp = await createImageBitmap(blob);
    const c = makeCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    return { raster: rasterFromImageData(ctx.getImageData(0, 0, c.width, c.height)), w: bmp.width, h: bmp.height };
  } catch {
    return null;
  }
}


/** The image file a placed image or a raster layer names (its `__asset`, a path relative to the drawing), or null. */
export function pixelFileOf(n: GraphNode): string | null {
  const a = literals(n)[NODE_ASSET_PARAM] as { kind?: string; $file?: string } | undefined;
  return PIXEL_NODES.has(n.type) && a?.kind === "file" && a.$file ? a.$file : null;
}

/**
 * The pixels of every placed image and raster layer in `graph` that names an image file, read beside the drawing
 * through `read` (`skip`: node ids whose pixels are already held). A raster layer covers the page; a placed image
 * keeps its natural size. A file that is missing or does not decode leaves its node empty, and is named in `missing`.
 */
export async function hydrateRasters(
  graph: OpGraph,
  read: ReadRelative,
  skip: ReadonlySet<string> = new Set(),
): Promise<{ rasters: Record<string, RasterValue>; missing: string[] }> {
  const m = drawMeta(graph);
  const w = m.width ?? DEFAULT_SIZE.w;
  const h = m.height ?? DEFAULT_SIZE.h;
  const rasters: Record<string, RasterValue> = {};
  const missing: string[] = [];
  await Promise.all(
    Object.values(graph.nodes).map(async (n) => {
      const file = pixelFileOf(n);
      if (!file || skip.has(n.id)) return;
      const bytes = await read(file).catch(() => null);
      const rv = !bytes
        ? null
        : n.type === "raster-layer"
          ? await decodeSized(new Uint8Array(bytes), w, h)
          : ((await decodeNatural(new Uint8Array(bytes)))?.raster ?? null);
      if (rv) rasters[n.id] = rv;
      else missing.push(file);
    }),
  );
  return { rasters, missing };
}

/**
 * A bitmap the draw editor places into a drawing in code: its pixels are written beside the code as a PNG
 * (`<stem>.assets/<id>.png`, the same place the paint editor writes a placed picture) and the raster layer names
 * that file, so the code holds a picture, never pixels. The caller writes `bytes` through its file door before it
 * commits `graph`: without the file the edit has no honest code.
 */
export function placeBitmapBesideCode(
  graph: OpGraph,
  id: string,
  stem: string,
  pixels: { data: Uint8ClampedArray; width: number; height: number },
): { file: string; bytes: Uint8Array; graph: OpGraph } {
  const node = graph.nodes[id];
  if (!node) throw new Error(`no node ${id} to place a picture on`);
  const file = `${stem}.assets/${id}.png`;
  const surface = surfaceFromBytes(pixels.data, pixels.width, pixels.height, drawDescriptor(pixels.width, pixels.height));
  return {
    file,
    bytes: encodePng(surface),
    graph: {
      ...graph,
      nodes: {
        ...graph.nodes,
        [id]: { ...node, inputs: { ...node.inputs, [NODE_ASSET_PARAM]: { kind: "file", $file: file, mime: "image/png" } } },
      },
    },
  };
}

/**
 * An image opened in Draw, as a drawing: an `.svg` becomes vector nodes; a raster image a page-sized raster layer
 * that names the image file itself (`fileName`, beside the drawing its first save writes), so no pixels are copied.
 */
export async function importDrawGraph(opts: {
  bytes: Uint8Array;
  fileType: RefFileMeta["type"];
  /** The image file's name in its folder. */
  fileName: string;
  fetchBlob: () => Promise<Blob>;
}): Promise<DrawImportResult> {
  const { bytes, fileType } = opts;
  if (fileType !== "image") throw new Error(`Draw cannot open node type ${fileType}`);
  const text = new TextDecoder().decode(bytes).trim();

  // SVG → vector nodes (best-effort).
  if (/^<\?xml|^<svg/i.test(text)) {
    const svgText = text || (await opts.fetchBlob().then((b) => b.text()));
    return { ...loadSvg(svgText), rasters: {}, importedFrom: "SVG" };
  }

  // Raster image → a single page-sized raster layer naming the image file.
  const blob = await opts.fetchBlob();
  const nat = await decodeNatural(blob);
  const w = nat?.w ?? DEFAULT_SIZE.w;
  const h = nat?.h ?? DEFAULT_SIZE.h;
  let g = createDrawGraph({ width: w, height: h });
  const layer = addLayer(g, compositeId(g), "Image");
  g = layer.graph;
  const name = opts.fileName.split("/").pop() || opts.fileName;
  const shape = addShape(g, layer.id, "raster-layer", { [NODE_ASSET_PARAM]: { kind: "file", $file: name, ...(blob.type ? { mime: blob.type } : {}) } }, { x: 60, y: 60 });
  g = shape.graph;
  const rasters: Record<string, RasterValue> = {};
  const sized = await decodeSized(blob, w, h);
  if (sized) rasters[shape.id] = sized;
  return { graph: g, rasters, size: { w, h }, importedFrom: "Image" };
}

// ── SVG → vector nodes (DOMParser; common elements only, honestly partial) ────────────────────────────
function loadSvg(text: string): { graph: OpGraph; size: { w: number; h: number } } {
  const dom = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = dom.querySelector("svg");
  const vb = svg
    ?.getAttribute("viewBox")
    ?.split(/[\s,]+/)
    .map(Number);
  const w = (vb && vb.length === 4 ? vb[2]! : num(svg?.getAttribute("width"))) || DEFAULT_SIZE.w;
  const h = (vb && vb.length === 4 ? vb[3]! : num(svg?.getAttribute("height"))) || DEFAULT_SIZE.h;
  let g = createDrawGraph({ width: Math.round(w), height: Math.round(h), background: "#ffffff" });
  const layer = addLayer(g, compositeId(g), "Layer 1");
  g = layer.graph;
  if (svg)
    for (const child of Array.from(svg.children)) g = collectSvg(child as Element, g, layer.id);
  return { graph: g, size: { w: Math.round(w), h: Math.round(h) } };
}

const num = (s: string | null | undefined): number => {
  if (!s) return 0;
  const m = parseFloat(s);
  return Number.isFinite(m) ? m : 0;
};

function fillAttr(el: Element): string {
  const v = el.getAttribute("fill");
  if (v == null) return "#000000";
  if (v === "none") return "none";
  if (v.startsWith("url(")) return "none";
  return v;
}
function strokeParams(el: Element): Record<string, unknown> {
  const v = el.getAttribute("stroke");
  if (!v || v === "none" || v.startsWith("url(")) return {};
  return { strokeColor: v, strokeWidth: num(el.getAttribute("stroke-width")) || 1 };
}

/** Add an SVG element as an op-graph node into `parentId` (a layer group or a nested group). Returns graph. */
function collectSvg(el: Element, graph: OpGraph, parentId: string): OpGraph {
  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case "g": {
      // Nested group node fed into the parent.
      const grp = addShapeGroup(graph, parentId);
      let g = grp.graph;
      for (const c of Array.from(el.children)) g = collectSvg(c as Element, g, grp.id);
      return g;
    }
    case "rect":
      return addShape(
        graph,
        parentId,
        "rect",
        {
          x: num(el.getAttribute("x")),
          y: num(el.getAttribute("y")),
          w: num(el.getAttribute("width")),
          h: num(el.getAttribute("height")),
          rx: num(el.getAttribute("rx")) || 0,
          fill: fillAttr(el),
          ...strokeParams(el),
        },
        { x: 60, y: 60 },
      ).graph;
    case "circle": {
      const r = num(el.getAttribute("r"));
      return addShape(
        graph,
        parentId,
        "ellipse",
        {
          cx: num(el.getAttribute("cx")),
          cy: num(el.getAttribute("cy")),
          rx: r,
          ry: r,
          fill: fillAttr(el),
          ...strokeParams(el),
        },
        { x: 60, y: 60 },
      ).graph;
    }
    case "ellipse":
      return addShape(
        graph,
        parentId,
        "ellipse",
        {
          cx: num(el.getAttribute("cx")),
          cy: num(el.getAttribute("cy")),
          rx: num(el.getAttribute("rx")),
          ry: num(el.getAttribute("ry")),
          fill: fillAttr(el),
          ...strokeParams(el),
        },
        { x: 60, y: 60 },
      ).graph;
    case "line":
      return addShape(
        graph,
        parentId,
        "path",
        {
          subpaths: [
            {
              start: { x: num(el.getAttribute("x1")), y: num(el.getAttribute("y1")) },
              segs: [{ to: { x: num(el.getAttribute("x2")), y: num(el.getAttribute("y2")) } }],
            },
          ],
          fill: "none",
          strokeColor: el.getAttribute("stroke") || "#000000",
          strokeWidth: num(el.getAttribute("stroke-width")) || 1,
        },
        { x: 60, y: 60 },
      ).graph;
    case "polyline":
    case "polygon": {
      const pts = (el.getAttribute("points") || "")
        .trim()
        .split(/\s+/)
        .map((pair) => pair.split(",").map(Number));
      if (pts.length >= 2 && pts[0]!.length === 2) {
        const start = { x: pts[0]![0]!, y: pts[0]![1]! };
        const segs = pts.slice(1).map((p) => ({ to: { x: p[0]!, y: p[1]! } }));
        return addShape(
          graph,
          parentId,
          "path",
          {
            subpaths: [{ start, segs, closed: tag === "polygon" }],
            fill: tag === "polygon" ? fillAttr(el) : "none",
            ...strokeParams(el),
          },
          { x: 60, y: 60 },
        ).graph;
      }
      return graph;
    }
    case "path": {
      // The substrate's parser, not a private one. This file used to carry ~90 lines of "minimal,
      // best-effort" path parsing that handled no arcs, treated a `Z` as if the pen stayed where it
      // was, and reflected `S` handles unconditionally — and app-lasers had grown its own, differently
      // wrong. `parseSvgPath` is the inverse of the emitter every backend writes, and it REPORTS what
      // it could not read instead of quietly dropping it.
      const parsed = parseSvgPath(el.getAttribute("d") || "");
      // `fromGeometrySubPath` and not a cast: Draw's stored shape calls the field `segs` and the
      // substrate calls it `segments`, and `addShape` takes loose params — so handing the substrate's
      // shape straight in would typecheck and silently produce a path with no segments at all.
      const sub: SubPath[] = parsed.path.subpaths.map(fromGeometrySubPath);
      if (sub.length)
        return addShape(
          graph,
          parentId,
          "path",
          { subpaths: sub, fill: fillAttr(el), ...strokeParams(el) },
          { x: 60, y: 60 },
        ).graph;
      return graph;
    }
    case "text":
      return addShape(
        graph,
        parentId,
        "text",
        {
          text: el.textContent ?? "",
          x: num(el.getAttribute("x")),
          y: num(el.getAttribute("y")),
          family: el.getAttribute("font-family") || "system-ui, sans-serif",
          size: num(el.getAttribute("font-size")) || 16,
          fill: fillAttr(el),
        },
        { x: 60, y: 60 },
      ).graph;
    default:
      return graph;
  }
}

/** Add an empty nested `group` node into `parentId` and return the new group id. */
function addShapeGroup(graph: OpGraph, parentId: string): { graph: OpGraph; id: string } {
  const id = `group_${Math.random().toString(36).slice(2, 10)}`;
  const node: GraphNode = {
    id,
    type: "group",
    inputs: { name: "Group", opacity: 1, blend: "source-over", visible: true, locked: false },
    meta: { x: 60, y: 60 },
  };
  let g = addNode(graph, node);
  g = appendChannel(g, id, "out", parentId, "children");
  return { graph: g, id };
}



