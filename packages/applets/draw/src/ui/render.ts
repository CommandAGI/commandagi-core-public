/**
 * Draw — RENDERING A PAGE, through the one compiler.
 *
 * There used to be two renderers over one document: `graph/raster.ts`'s pure software rasterizer (text
 * as a filled box, its own gradient sampler, patterns dropped) and `graphRender.ts`'s Canvas2D path
 * (real glyphs, real gradients). Which one you got depended on where the document was evaluated, and
 * the output never said which. Both are gone.
 *
 * A page is now: evaluate the graph → compile to a `Scene2D` (`../scene.ts`) → hand it to a
 * `@commandagi/2d-core` backend. The editor viewport, page thumbnails, Present and PNG export all take
 * that one path; the eval Lambda takes the same one with a different backend. The RenderReport says
 * which backend ran and what it could not do.
 */

import {
  compositeId,
  evaluateDrawGraph,
  pageSizeOf,
  type DrawEvalCtx,
  type Draw2DValue,
  type DrawEvalResult,
  type RasterValue,
} from "@commandagi/app-draw/graph";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { InstanceResolver } from "@commandagi/document/graph";
import { rectOfSize, type Surface2D } from "@commandagi/2d-core/image";
import { DRAFT_POLICY, type RenderPolicy, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import {
  domImageSource,
  renderSceneToCanvas,
  type Canvas2DContext,
} from "@commandagi/2d-core/2d/backends/canvas2d";
import { renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { renderScenesToPdf } from "@commandagi/2d-core/2d/backends/pdf";
import type { ImageRef, Scene2D } from "@commandagi/2d-core/2d/scene";

/** The substrate's own DOM bridge, module-level so its per-digest drawable cache survives frames. */
const DOM_IMAGES = domImageSource();
import { compileScene, type CompileSceneOptions } from "../scene.js";
import { drawDescriptor } from "../graph/values.js";

/** Evaluate a page (composite node) — returns the eval result + the page's pixel size. */
export function evalPage(
  graph: OpGraph,
  compId?: string,
  rasters?: Record<string, RasterValue>,
  resolver?: InstanceResolver<DrawEvalCtx>,
): { res: DrawEvalResult; size: { w: number; h: number }; compId: string } {
  const id = compId ?? compositeId(graph);
  const res = evaluateDrawGraph(graph, { rasters, compositeId: id, resolver });
  return { res, size: pageSizeOf(graph, id), compId: id };
}

/**
 * Evaluate and compile a page to a `Scene2D` — the ONE entry point every surface goes through.
 *
 * `rasters` are the live decoded pixels the host injected for raster-source nodes; they become the
 * scene's image references, so a backend resolves the same pixels the evaluator saw.
 */
export function scenePage(
  graph: OpGraph,
  compId?: string,
  rasters?: Record<string, RasterValue>,
  resolver?: InstanceResolver<DrawEvalCtx>,
  options: CompileSceneOptions = {},
): { scene: Scene2D; size: { w: number; h: number }; compId: string; res: DrawEvalResult; linked: Record<string, Surface2D> } {
  const { res, size, compId: id } = evalPage(graph, compId, rasters, resolver);
  // The pixels of the images inside linked drawings, by the ids their scene nodes name them by.
  const linked: Record<string, Surface2D> = {};
  for (const ports of Object.values(res.outputs)) {
    const v = ports?.out as Draw2DValue | undefined;
    if (v && v.kind === "vector" && v.surfaces) Object.assign(linked, v.surfaces);
  }
  const images: Record<string, ImageRef> = { ...(options.images ?? {}) };
  for (const [nodeId, value] of Object.entries(rasters ?? {})) {
    images[nodeId] = {
      id: nodeId,
      width: value.surface.descriptor.extent.width,
      height: value.surface.descriptor.extent.height,
    };
  }
  return { scene: compileScene(graph, res, id, { ...options, images }), size, compId: id, res, linked };
}

/** The resolver a backend needs: node id → the surface the evaluator produced for it. */
export function surfaceResolver(
  rasters: Record<string, RasterValue> | undefined,
  extra?: Record<string, Surface2D>,
): { image: (ref: ImageRef) => Surface2D | null } {
  return {
    image: (ref) => extra?.[ref.id] ?? rasters?.[ref.id]?.surface ?? null,
  };
}

export interface PaintPageOptions extends CompileSceneOptions {
  policy?: RenderPolicy;
  /** Device pixels per document unit. */
  scale?: number;
}

/**
 * Paint a page onto a Canvas2D context, in document-pixel space.
 *
 * The context is an interface, so this same call serves the browser and `@napi-rs/canvas`. `skipId`
 * hides one node (a text node being edited in place).
 */
export function paintPageInto(
  ctx: Canvas2DContext,
  graph: OpGraph,
  compId?: string,
  rasters?: Record<string, RasterValue>,
  resolver?: InstanceResolver<DrawEvalCtx>,
  options: PaintPageOptions = {},
): RenderReport {
  const { scene, size, linked } = scenePage(graph, compId, rasters, resolver, options);
  const scale = options.scale ?? 1;
  const { report } = renderSceneToCanvas(
    scene,
    {
      region: rectOfSize(size.w, size.h),
      scale,
      target: { ...drawDescriptor(0, 0), sampleFormat: "rgba8" },
      policy: options.policy ?? DRAFT_POLICY,
    },
    surfaceResolver(rasters, linked),
    // NO READBACK. This function returns the report and nothing else, so the backend's default
    // `getImageData` of the finished frame produced a Surface2D nobody could reach — on the editor
    // viewport that was a full-frame GPU→CPU copy on EVERY repaint, and it is what Chrome's repeated
    // "Multiple readback operations … willReadFrequently" warning was about. Setting
    // `willReadFrequently` instead would have silenced it by moving the display canvas to the CPU.
    // A caller that wants pixels reads its own canvas (export.ts `toDataURL`, the eval's `toBuffer`).
    { ctx, images: DOM_IMAGES, readback: false },
  );
  return report;
}

/** Render a page to pixels with the DETERMINISTIC reference backend (no DOM, no installed fonts). */
export function renderPageSurface(
  graph: OpGraph,
  compId?: string,
  rasters?: Record<string, RasterValue>,
  resolver?: InstanceResolver<DrawEvalCtx>,
  options: PaintPageOptions = {},
): { surface: Surface2D; report: RenderReport; size: { w: number; h: number } } {
  const { scene, size, linked } = scenePage(graph, compId, rasters, resolver, options);
  const { surface, report } = renderSceneToSurface(
    scene,
    {
      region: rectOfSize(size.w, size.h),
      scale: options.scale ?? 1,
      target: drawDescriptor(0, 0),
      policy: options.policy ?? DRAFT_POLICY,
    },
    surfaceResolver(rasters, linked),
  );
  return { surface: surface!, report, size };
}

/** Render a page to SVG — vector out, same scene in. */
export function renderPageSvg(
  graph: OpGraph,
  compId?: string,
  rasters?: Record<string, RasterValue>,
  resolver?: InstanceResolver<DrawEvalCtx>,
  options: PaintPageOptions = {},
): { svg: string; report: RenderReport } {
  const { scene, size, linked } = scenePage(graph, compId, rasters, resolver, options);
  const { vector, report } = renderSceneToSvg(
    scene,
    {
      region: rectOfSize(size.w, size.h),
      scale: options.scale ?? 1,
      target: drawDescriptor(0, 0),
      policy: options.policy ?? DRAFT_POLICY,
    },
    surfaceResolver(rasters, linked),
  );
  return { svg: vector ?? "", report };
}


/** Pages as one PDF file, a page each, in the order given — vector out, the same scenes in. */
export function renderPagesPdf(
  graph: OpGraph,
  compIds: string[],
  rasters?: Record<string, RasterValue>,
  resolver?: InstanceResolver<DrawEvalCtx>,
  options: { title?: string } = {},
): { bytes: Uint8Array; report: RenderReport } {
  const linked: Record<string, Surface2D> = {};
  const scenes = compIds.map((id) => {
    const page = scenePage(graph, id, rasters, resolver);
    Object.assign(linked, page.linked);
    return { ...page.scene, bounds: { x: 0, y: 0, width: page.size.w, height: page.size.h }, unit: "px" as const };
  });
  return renderScenesToPdf(scenes, surfaceResolver(rasters, linked), { title: options.title, producer: "CommandAGI draw" });
}
