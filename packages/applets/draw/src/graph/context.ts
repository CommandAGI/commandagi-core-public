// Draw 2D op-graph — the EVALUATION CONTEXT (`TCtx` for the substrate's `evaluateGraph`). It carries the
// document resolution (px size + a DPI/scale for raster ops) and the coercion helpers that let vector and
// raster ops interoperate. RASTER-SOURCE nodes (imported bitmaps, paintable raster layers) read their
// live decoded pixels from `rasters[nodeId]` — the pure core never decodes an image; the host (web editor
// / server draw-eval) injects the pixels, keeping app-draw DOM-free.

import type { Draw2DValue, RasterValue, VectorValue, VShape } from "./values.js";
import { blankRaster, drawDescriptor, isRaster, isVector, rasterOf, vector } from "./values.js";
import { parseCssColor } from "@commandagi/2d-core/color";
import { compositeSurface, fillSurface, rectOfSize, resampleSurface } from "@commandagi/2d-core/image";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { renderSceneOnto, renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import { emptyScene } from "@commandagi/2d-core/2d/scene";
import { vectorNodes } from "../scene.js";
import type { InstanceResolver } from "@commandagi/document/graph";
import type { OpRegistry } from "@commandagi/document/graph/registry";
import type { GeometryOperatorRegistry } from "@commandagi/2d-core/geometry";

export interface DrawEvalCtx {
  /** Document width in canvas pixels. */
  width: number;
  /** Document height in canvas pixels. */
  height: number;
  /** DPI multiplier applied when a node needs to RASTERIZE vectors (device px = doc px × scale). */
  scale: number;
  /** Live decoded pixels for raster-SOURCE nodes (image-import, raster-layer), keyed by node id. */
  rasters?: Record<string, RasterValue>;

  /** The drawings this drawing's links name, loaded before evaluation (`./link.ts prepareLinks`): a synchronous
   *  lookup. Without one (the default) a link draws nothing; who evaluates says which links did not load. */
  resolver: InstanceResolver<DrawEvalCtx>;
  /** The Draw op registry. Present when the ctx is built by `evaluateDrawGraph`; optional to keep this module free
   *  of an import of the registry. */
  registry?: OpRegistry<DrawEvalCtx>;
  /** How deep inside linked drawings this evaluation is (`./linked.ts`); absent: the drawing shown. */
  linkDepth?: number;

  /**
   * The geometry registry with the HOST'S class-C kernels (the polygon boolean `clip` needs), or `null`
   * in a build that installed none — see {@link installGeometryKernel}.
   */
  geometry: GeometryOperatorRegistry | null;

  /** A fresh transparent document-sized raster buffer (at `scale`). */
  blank(): RasterValue;
  /** Rasterize any value to a document-sized raster (vector → scanline fill; raster → resampled to fit). */
  asRaster(v: Draw2DValue | undefined): RasterValue;
  /** Coerce any value to a vector value (raster → a single full-frame image shape is NOT possible purely,
   *  so a raster coerces to an EMPTY vector; ops that require true vectors should read `isVector`). */
  asVector(v: Draw2DValue | undefined): VectorValue;
}

/**
 * Rasterize a set of Draw shapes at the device size.
 *
 * This used to be a private 400-line software rasterizer in `./raster.ts` whose text was a filled box
 * and whose gradients were a second implementation of the browser's. It is now the SAME compile-to-
 * Scene2D path the editor and the export use, executed by the reference backend — so the pure path and
 * the browser path can differ in glyph RASTERIZATION and in nothing else.
 */
function rasterizeVector(value: VectorValue, w: number, h: number, scale = 1): RasterValue {
  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
  scene.unit = "px";
  scene.nodes.push(...vectorNodes(value, "value"));
  const { surface } = renderSceneToSurface(
    scene,
    {
      region: rectOfSize(w, h),
      scale,
      target: drawDescriptor(0, 0),
      policy: DRAFT_POLICY,
    },
    // A linked drawing's images are the only pixels a vector value names.
    { image: (ref) => value.surfaces?.[ref.id] ?? null },
  );
  return rasterOf(surface!);
}

let installedGeometry: GeometryOperatorRegistry | null = null;

/**
 * THE HOST'S POLYGON KERNEL. `@commandagi/app-draw` is published and `@commandagi/2d-core` keeps its one
 * dependency, so the class-C geometry a Draw op needs — `clip`'s polygon boolean — is INJECTED by
 * whoever runs the engine, exactly as PlaneGCS is injected into the sketch solve. The browser editor and
 * the eval Lambda install `@commandagi/polygon-core`'s kernel at startup:
 *
 *     installGeometryKernel(registerClipperKernel(builtinGeometryOperators()));
 *
 * A context may carry its own instead (`createDrawCtx({ geometry })`). With neither, an op that needs a
 * kernel THROWS and names this function; it never quietly rasterizes what it was asked to intersect.
 */
export function installGeometryKernel(registry: GeometryOperatorRegistry | null): void {
  installedGeometry = registry;
}

/** Build the evaluation context for a document of `width×height` px at `scale` (default 1). `resolver`
 *  defaults to a no-op (instance nodes render empty); `registry` is threaded by the host for live instances. */
export function createDrawCtx(opts: {
  width: number;
  height: number;
  scale?: number;
  rasters?: Record<string, RasterValue>;
  resolver?: InstanceResolver<DrawEvalCtx>;
  registry?: OpRegistry<DrawEvalCtx>;
  geometry?: GeometryOperatorRegistry | null;
  linkDepth?: number;
}): DrawEvalCtx {
  const width = Math.max(1, Math.round(opts.width));
  const height = Math.max(1, Math.round(opts.height));
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  return {
    width,
    height,
    scale,
    rasters: opts.rasters,
    resolver: opts.resolver ?? { get: () => undefined },
    registry: opts.registry,
    ...(opts.linkDepth ? { linkDepth: opts.linkDepth } : {}),
    geometry: opts.geometry !== undefined ? opts.geometry : installedGeometry,
    blank: () => blankRaster(dw, dh),
    asRaster(v) {
      if (!v) return blankRaster(dw, dh);
      if (isRaster(v)) {
        const e = v.surface.descriptor.extent;
        if (e.width === dw && e.height === dh) return v;
        return rasterOf(resampleSurface(v.surface, dw, dh, "bilinear"), v.blend, v.transform);
      }
      return rasterizeVector(v, width, height, scale);
    },
    asVector(v) {
      if (isVector(v)) return v;
      return vector([]);
    },
  };
}

/** Composite an ordered stack of values (bottom → top) into one raster at the ctx size. Each layer's blend
 *  mode comes from the explicit `blend` (a caller override) or the value's own `blend` tag (a group node's
 *  mode). A non-`source-over` blend (or opacity < 1) rasterizes the layer to its own buffer first, so the
 *  mode acts against the accumulated backdrop; a plain opaque source-over layer takes the STRAIGHT-onto fast
 *  path (which preserves per-shape blends like an eraser's destination-out). */
export function compositeValues(
  ctx: DrawEvalCtx,
  layers: Array<{ value: Draw2DValue; opacity?: number; blend?: string }>,
  background?: string,
): RasterValue {
  const out = ctx.blank();
  if (background) {
    const c = parseCssColor(background);
    if (c) fillSurface(out.surface, c);
  }
  for (const l of layers) {
    const v = l.value;
    const opacity = l.opacity ?? 1;
    const mode = l.blend ?? v.blend ?? "source-over";
    const erase = mode === "destination-out";
    const blend = erase || mode === "source-over" || mode === "normal" ? "normal" : mode;

    // A plain source-over VECTOR layer draws STRAIGHT ONTO the accumulated backdrop. That is not a
    // performance shortcut: a shape whose own blend is `destination-out` — an eraser stroke — erases
    // the BACKDROP, and it can only mean anything if the backdrop is already in the target. Rasterizing
    // the layer into its own buffer first would erase an empty surface and composite the nothing.
    if (v.kind === "vector" && !erase && blend === "normal" && opacity >= 0.999) {
      const scene = emptyScene({ x: 0, y: 0, width: ctx.width, height: ctx.height });
      scene.unit = "px";
      scene.nodes.push(...vectorNodes(v, "layer"));
      renderSceneOnto(
        out.surface,
        scene,
        {
          region: rectOfSize(ctx.width, ctx.height),
          scale: ctx.scale,
          target: drawDescriptor(0, 0),
          policy: DRAFT_POLICY,
        },
        { image: (ref) => ctx.rasters?.[ref.id]?.surface ?? null },
      );
      continue;
    }

    compositeSurface(out.surface, ctx.asRaster(v).surface, {
      mode: blend as never,
      opacity,
      op: erase ? "destination-out" : "source-over",
    });
  }
  return out;
}

export type { Draw2DValue, RasterValue, VectorValue, VShape };
