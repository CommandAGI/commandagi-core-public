// The bridge that makes 3D Paint mode reuse the FULL Draw OP-GRAPH engine — one drawing system, not a
// lite fork. A body's surface paint is a Draw `OpGraph` (`@commandagi/app-draw/graph`) laid out
// over the part's 0..1 UV atlas, scaled to a PAINT_SIZE² page; strokes/shapes/text/images are op-graph
// LAYER nodes built with the SAME app-3d-design builders (`brushStrokeParams`/`rectParams`/…) the Draw
// (Paint) editor uses, and rasterized with the SAME pure `evaluateDrawGraph(...).scene` → the atlas
// texture bitmap. This module owns:
//   • the graph lifecycle (blank / from stored graph),
//   • the sticker-pixel priming (embedded images → the eval `rasters` map),
//   • the rasterizer wrapper (evaluated scene → the per-body texture canvas),
//   • the tool → layer-node builders (feed UV points, append/patch a layer node on the graph).
//
// The GRAPH is the source of truth; the paint canvas is a projection of it. Vector tools (brush, shapes,
// text) store their geometry in node params — pure JSON that round-trips inside the document. Stickers
// keep their decoded pixels out-of-band (injected via the eval `rasters[nodeId]` map), and carry their
// data-URL on the image node's `__dataUrl` param so the pixels can be re-primed after a reload.

import {
  createDrawGraph,
  evaluateDrawGraph,
  appendLayer,
  compositeId,
  drawDescriptor,
  layerNodeIds,
  brushStrokeParams,
  rectParams,
  ellipseParams,
  lineParams,
  textParams,
  type OpGraph,
  type RasterValue,
} from "@commandagi/app-draw/graph";
import { compileScene } from "@commandagi/app-draw/scene";
import { setLiterals } from "@commandagi/document/graph/mutate";
import { literalOf } from "@commandagi/document/graph";
import { rectOfSize, surfaceFromBytes } from "@commandagi/2d-core/image";
import {
  domImageSource,
  renderSceneToCanvas,
  type Canvas2DContext,
} from "@commandagi/2d-core/2d/backends/canvas2d";

/** The substrate's own DOM bridge. This file carried a byte-identical copy of it, written BECAUSE
 *  `@commandagi/app-draw` kept its own version unexported — the copy is deleted, and the bridge now
 *  caches its uploads per digest, which the copy did not. */
const DOM_IMAGES = domImageSource();
import { DRAFT_POLICY, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import type { ImageRef } from "@commandagi/2d-core/2d/scene";
import type { BodyPaint } from "@commandagi/3d-core/materials";

/** The paint page is a square canvas over the whole UV atlas; UV (0..1) maps to page px = uv * PAINT_SIZE. */
export const PAINT_SIZE = 1024;
const S = PAINT_SIZE;

/** A 2D point in paint-page pixel space (UV·PAINT_SIZE). */
export type PaintPt = { x: number; y: number };
/** A live decoded-pixel map for the graph's sticker (image) source nodes, keyed by node id. */
export type PaintRasters = Record<string, RasterValue>;
/** The shape tools that drag out a from→to box. */
export type ShapeKind = "line" | "rect" | "ellipse";

/** A blank paint graph: one page over the UV atlas with a TRANSPARENT background (it's an overlay). */
export function blankPaintGraph(): OpGraph {
  const g = createDrawGraph({ width: PAINT_SIZE, height: PAINT_SIZE });
  return clearBackground(g);
}

/** Null out the terminal composite's background (and page/meta background) so the atlas stays transparent. */
function clearBackground(g: OpGraph): OpGraph {
  const compId = compositeId(g);
  const comp = g.nodes[compId];
  const nodes = comp
    ? { ...g.nodes, [compId]: { ...comp, inputs: { ...comp.inputs, background: null } } }
    : g.nodes;
  const meta = { ...(g.meta ?? {}) } as Record<string, unknown> & {
    background?: unknown;
    pages?: Array<Record<string, unknown>>;
  };
  delete meta.background;
  if (Array.isArray(meta.pages))
    meta.pages = meta.pages.map((p) => ({ ...p, background: undefined }));
  return { ...g, nodes, meta };
}

/** The stored paint (a graph) → a working paint graph. A paint with no graph yields a blank graph. */
export function paintGraphFrom(paint: BodyPaint | undefined): OpGraph {
  const g = paint?.graph;
  if (g && g.nodes && g.outputs) return g;
  return blankPaintGraph();
}

/** How many LAYER nodes feed the composite (i.e. is there any artwork to persist). */
export function paintLayerCount(graph: OpGraph): number {
  return layerNodeIds(graph).length;
}

// ── rasterize: the paint graph → the body's texture canvas ─────────────────────────────────────────────
/**
 * Clear + repaint the body's UV atlas texture from its paint graph.
 *
 * This used to read `evaluateDrawGraph(...).scene` — a `Uint8ClampedArray` produced by Draw's own
 * software rasterizer, which drew text as a filled BOX and sampled gradients differently from the
 * browser. That rasterizer is deleted. The graph now compiles to a `Scene2D` through Draw's ONE scene
 * compiler and is drawn by the shared Canvas2D backend, so a stroke, a shape and a piece of text on a
 * body's skin land exactly where the same ops land in the Draw editor.
 *
 * Every render returns a `RenderReport`; the caller decides what to do with a degradation, but there is
 * always one to look at.
 */
export function rasterizePaintGraph(
  ctx: CanvasRenderingContext2D,
  graph: OpGraph,
  rasters: PaintRasters,
): RenderReport {
  ctx.clearRect(0, 0, PAINT_SIZE, PAINT_SIZE);
  const compId = compositeId(graph);
  const res = evaluateDrawGraph(graph, { rasters, compositeId: compId });
  const images: Record<string, ImageRef> = {};
  for (const [nodeId, value] of Object.entries(rasters))
    images[nodeId] = {
      id: nodeId,
      width: value.surface.descriptor.extent.width,
      height: value.surface.descriptor.extent.height,
    };
  const scene = compileScene(graph, res, compId, { images });
  const { report } = renderSceneToCanvas(
    scene,
    {
      region: rectOfSize(PAINT_SIZE, PAINT_SIZE),
      scale: 1,
      target: { ...drawDescriptor(0, 0), sampleFormat: "rgba8" },
      policy: DRAFT_POLICY,
    },
    { image: (ref) => rasters[ref.id]?.surface ?? null },
    { ctx: ctx as unknown as Canvas2DContext, images: DOM_IMAGES },
  );
  return report;
}

// ── sticker pixels: decode embedded image data-URLs into the eval `rasters` map ─────────────────────────
function decodeDataUrl(dataUrl: string, cb: (rv: RasterValue | null) => void): void {
  const im = new Image();
  im.onload = () => {
    const w = im.naturalWidth || 1;
    const h = im.naturalHeight || 1;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const cx = c.getContext("2d");
    if (!cx) return cb(null);
    cx.drawImage(im, 0, 0);
    // Draw's raster value is a `Surface2D` now, not loose bytes: the sample format, colour space and
    // alpha convention are part of the value rather than an assumption each consumer makes.
    cb({
      kind: "raster",
      surface: surfaceFromBytes(cx.getImageData(0, 0, w, h).data, w, h, drawDescriptor(w, h)),
    });
  };
  im.onerror = () => cb(null);
  im.src = dataUrl;
}

/** Decode a graph's embedded sticker images into `rasters` so `evaluateDrawGraph` can draw them; `onLoad`
 *  re-rasters as each finishes. Image (sticker) nodes carry their source data-URL on `params.__dataUrl`. */
export function primePaintImages(graph: OpGraph, rasters: PaintRasters, onLoad: () => void): void {
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== "image") continue;
    if (rasters[node.id]) continue;
    const url = literalOf(node, "__dataUrl");
    if (typeof url !== "string") continue;
    decodeDataUrl(url, (rv) => {
      if (rv) {
        rasters[node.id] = rv;
        onLoad();
      }
    });
  }
}

// ── UV → page ──────────────────────────────────────────────────────────────────────────────────────────
/** UV (0..1, atlas space) → paint-page pixel. */
export function uvToPage(uv: [number, number]): PaintPt {
  return { x: uv[0] * S, y: uv[1] * S };
}

// ── tool → layer-node builders (append a layer, or patch the live one) ─────────────────────────────────
const strokeW = (widthUv: number) => Math.max(1, widthUv * S);

/** Append a brush/eraser stroke layer; returns the new graph + the created node id (the live node). */
export function appendStroke(
  graph: OpGraph,
  pts: PaintPt[],
  color: string,
  widthUv: number,
  erase: boolean,
): { graph: OpGraph; id: string } {
  return appendLayer(
    graph,
    "brush-stroke",
    brushStrokeParams(pts, { color, width: strokeW(widthUv), texture: "round", erase }),
    { x: 40, y: 40 },
  );
}
/** Patch the live stroke node's points (a drag extends the same node until pointer-up). */
export function updateStroke(
  graph: OpGraph,
  id: string,
  pts: PaintPt[],
  color: string,
  widthUv: number,
  erase: boolean,
): OpGraph {
  return setLiterals(
    graph,
    id,
    brushStrokeParams(pts, { color, width: strokeW(widthUv), texture: "round", erase }),
  );
}

function shapeParams(
  kind: ShapeKind,
  from: PaintPt,
  to: PaintPt,
  color: string,
  widthUv: number,
  fill: boolean,
): Record<string, unknown> {
  const w = strokeW(widthUv);
  if (kind === "line") return lineParams(from, to, { strokeColor: color, strokeWidth: w });
  if (kind === "rect")
    return rectParams(
      Math.min(from.x, to.x),
      Math.min(from.y, to.y),
      Math.abs(to.x - from.x),
      Math.abs(to.y - from.y),
      { fill: fill ? color : null, strokeColor: color, strokeWidth: w },
    );
  return ellipseParams(
    (from.x + to.x) / 2,
    (from.y + to.y) / 2,
    Math.abs(to.x - from.x) / 2,
    Math.abs(to.y - from.y) / 2,
    { fill: fill ? color : null, strokeColor: color, strokeWidth: w },
  );
}
const shapeNodeType = (kind: ShapeKind) => (kind === "line" ? "path" : kind);

/** Append a line/rect/ellipse layer; returns the new graph + the created (live) node id. */
export function appendShape(
  graph: OpGraph,
  kind: ShapeKind,
  from: PaintPt,
  to: PaintPt,
  color: string,
  widthUv: number,
  fill: boolean,
): { graph: OpGraph; id: string } {
  return appendLayer(
    graph,
    shapeNodeType(kind),
    shapeParams(kind, from, to, color, widthUv, fill),
    { x: 40, y: 40 },
  );
}
/** Patch the live shape node's geometry during a drag. */
export function updateShape(
  graph: OpGraph,
  id: string,
  kind: ShapeKind,
  from: PaintPt,
  to: PaintPt,
  color: string,
  widthUv: number,
  fill: boolean,
): OpGraph {
  return setLiterals(graph, id, shapeParams(kind, from, to, color, widthUv, fill));
}

/** Append a text layer (committed immediately — no drag). `widthUv` sizes the glyphs. */
export function appendText(
  graph: OpGraph,
  at: PaintPt,
  text: string,
  color: string,
  widthUv: number,
): OpGraph {
  return appendLayer(
    graph,
    "text",
    textParams(text, at.x, at.y, { size: Math.max(6, widthUv * 3 * S), fill: color }),
    { x: 40, y: 40 },
  ).graph;
}

/** Append a sticker (an `image` layer): places the picture in page space AND decodes its pixels into
 *  `rasters` (injected at eval). The data-URL is stashed on `params.__dataUrl` so the pixels survive a
 *  save/reload round-trip (re-primed by {@link primePaintImages}). `onLoad` re-rasters when decode finishes. */
export function appendSticker(
  graph: OpGraph,
  rasters: PaintRasters,
  dataUrl: string,
  at: PaintPt,
  w: number,
  h: number,
  onLoad: () => void,
): { graph: OpGraph; id: string } {
  const { graph: g, id } = appendLayer(
    graph,
    "image",
    { x: at.x, y: at.y, w, h, __dataUrl: dataUrl },
    { x: 40, y: 40 },
  );
  decodeDataUrl(dataUrl, (rv) => {
    if (rv) {
      rasters[id] = rv;
      onLoad();
    }
  });
  return { graph: g, id };
}
