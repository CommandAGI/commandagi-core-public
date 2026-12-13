/**
 * DRAWING A VIDEO OVERLAY — one entry point, one backend, both hosts.
 *
 * `overlay.ts` says what an overlay LOOKS like (a `Scene2D`); this says how it becomes pixels. The
 * context is `@commandagi/2d-core`'s `Canvas2DContext` INTERFACE, so the browser preview
 * (`ui/engine/overlayRaster.ts`), the browser exporter and the headless Lambda
 * (`eval/src/rasterize.ts` over `@napi-rs/canvas`) all call this same function. There is no second
 * implementation to keep "in lock-step" — that phrase, from the header of the deleted `textDraw.ts`,
 * is what this replaces.
 *
 * Every render returns a `RenderReport`, and the compiler's own degradations are merged into it, so a
 * caller can always ask what the frame it just got could not do.
 */

import { formatCssRgba } from "@commandagi/2d-core/color";
import {
  canvasMetricsProvider,
  type FontMetricsProvider,
  type TextMeasureContext,
} from "@commandagi/2d-core/text";
import { rectOfSize } from "@commandagi/2d-core/image";
import {
  renderSceneToCanvas,
  type Canvas2DContext,
  domImageSource,
} from "@commandagi/2d-core/2d/backends/canvas2d";
import { DRAFT_POLICY, type RenderPolicy, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import type {
  RenderableRef,
  Scene2D,
  SceneNode,
  SceneText,
  Stroke,
} from "@commandagi/2d-core/2d/scene";
import type { Surface2D } from "@commandagi/2d-core/image";
import type { CompiledOverlay } from "./overlay";

/** The substrate's own DOM bridge. This was `drawable: () => null`, which does not mean "no images
 *  here" — it means an image node reports `asset-undrawable` and vanishes. */
const DOM_IMAGES = domImageSource();

/** Metrics from the very context that will draw — so the layout is measured against the real faces. */
export function overlayMetrics(ctx: TextMeasureContext, platform: string): FontMetricsProvider {
  return canvasMetricsProvider(ctx, { platform });
}

export interface RenderOverlayOptions {
  policy?: RenderPolicy;
  /** Device pixels per frame pixel. Overlays composite 1:1, so this is 1 unless a caller says otherwise. */
  scale?: number;
  /**
   * Resolves a `RenderableRef` to the referenced document's scene, so a clip that INSTANCES a live
   * drawing artboard draws it inline.
   *
   * INJECTED, and deliberately so: video names no address and reads no drawing. The browser passes a
   * resolver over a Drive loader, the Lambda one over its bundle, and a caller that passes nothing
   * gets an honest `renderable-unresolved` in the report rather than a silently blank frame. Build one
   * with `drawingRenderableResolver` in `./renderableClip.ts`.
   */
  renderable?: (ref: RenderableRef) => Scene2D | Surface2D | null;
}

/**
 * Draw a compiled overlay onto a frame-sized Canvas2D context.
 *
 * The caller keeps the CANVAS, never a read-back surface — see `noReadbackContext` for why that
 * matters and what it costs.
 */
export function renderOverlay(
  ctx: Canvas2DContext,
  compiled: CompiledOverlay,
  options: RenderOverlayOptions = {},
): RenderReport {
  const { scene } = compiled;
  const wrapped = noReadbackContext(outlineTextContext(ctx, textStrokeOf(scene)));
  const { report } = renderSceneToCanvas(
    scene,
    {
      region: rectOfSize(scene.bounds.width, scene.bounds.height),
      scale: options.scale ?? 1,
      target: {
        sampleFormat: "rgba8",
        colorSpace: "srgb",
        alphaMode: "straight",
        storage: "cpu",
        extent: { width: 0, height: 0 },
      },
      policy: options.policy ?? DRAFT_POLICY,
    },
    { image: () => null, ...(options.renderable ? { renderable: options.renderable } : {}) },
    { ctx: wrapped, images: DOM_IMAGES },
  );
  report.degradations.push(...compiled.degradations, {
    code: "surface-readback-skipped",
    detail:
      "the caller composites the canvas itself, so the backend's full-frame getImageData was suppressed; report.descriptor describes a surface that was not materialized",
    severity: "info",
  });
  return report;
}

/** The stroke on the scene's text node, if it has one. */
function textStrokeOf(scene: Scene2D): Stroke | null {
  const find = (nodes: readonly SceneNode[]): SceneText | null => {
    for (const n of nodes) {
      if (n.kind === "text" && n.stroke) return n;
      if (n.kind === "group") {
        const inner = find(n.children);
        if (inner) return inner;
      }
    }
    return null;
  };
  return find(scene.nodes)?.stroke ?? null;
}

/** A `Canvas2DContext` that also strokes text — what both hosts actually provide. */
export type StrokingCanvas2DContext = Canvas2DContext & {
  strokeText(text: string, x: number, y: number): void;
};

/**
 * A context that delegates to `ctx`, with a few members replaced.
 *
 * Methods are bound to the REAL context and the bindings are cached: an unbound native
 * `CanvasRenderingContext2D` method called with a proxy as its receiver throws `Illegal invocation`,
 * and re-binding on every `get` would allocate once per glyph.
 */
function delegating(
  ctx: Canvas2DContext,
  overrides: Partial<Record<keyof Canvas2DContext | string, unknown>>,
): Canvas2DContext {
  const bound = new Map<string | symbol, unknown>();
  return new Proxy(ctx, {
    get(target, prop) {
      if (prop in overrides) return overrides[prop as string];
      const cached = bound.get(prop);
      if (cached !== undefined) return cached;
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== "function") return value;
      const fn = (value as (...args: unknown[]) => unknown).bind(target);
      bound.set(prop, fn);
      return fn;
    },
    set(target, prop, value) {
      Reflect.set(target, prop, value);
      return true;
    },
  });
}

/**
 * OUTLINE THE GLYPHS THE BACKEND FILLS.
 *
 * `SceneText.stroke` is part of the frozen `@commandagi/2d-core` scene model, but the Canvas2D
 * backend's text path only ever `fillText`s — a stroked title would silently lose its outline, which
 * for a video title over footage is the difference between legible and not. Rather than fork the
 * backend (it is frozen, and a second text path is exactly what this whole change deletes), the HOST
 * decorates the context it owns: every glyph the backend fills is outlined first, at the backend's own
 * position, with the backend's own font. The layout is still the plan's and nobody re-derives it.
 *
 * The needed substrate change is small and is reported upstream: `drawText` should honour
 * `node.stroke` via `strokeText`, at which point this decorator is deleted with no other edit.
 */
export function outlineTextContext(ctx: Canvas2DContext, stroke: Stroke | null): Canvas2DContext {
  if (!stroke || stroke.paint.kind !== "solid" || stroke.width <= 0) return ctx;
  const color = formatCssRgba(stroke.paint.color);
  const width = stroke.width;
  const join = stroke.join ?? "round";
  const strokeText = (ctx as Partial<StrokingCanvas2DContext>).strokeText?.bind(ctx);
  const fillText = ctx.fillText.bind(ctx);
  return delegating(ctx, {
    fillText: (text: string, x: number, y: number): void => {
      if (strokeText) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineJoin = join;
        strokeText(text, x, y);
      }
      fillText(text, x, y);
    },
  });
}

/**
 * SUPPRESS THE BACKEND'S FULL-FRAME READ-BACK.
 *
 * `renderSceneToCanvas` finishes by calling `getImageData` over the whole output and decoding it into
 * a `Surface2D`. For a consumer that wants a `Surface2D` that is exactly right; for the video preview,
 * which composites the CANVAS itself onto the GPU, it is an 8 MB GPU→CPU read plus an 8-million-element
 * decode loop on every frame a typewriter reveal changes — which is every frame.
 *
 * So the host returns a one-pixel buffer: `surfaceFromBytes` copies `min(bytes.length, …)` samples, so
 * the read and the decode both collapse to nothing, and `renderOverlay` never hands the resulting
 * surface to anyone. The suppression is stated as an `info` degradation on every report rather than
 * left for a reader to discover. The substrate change that removes this is a `readback?: boolean` on
 * `Canvas2DBackendOptions`; it is reported upstream.
 */
export function noReadbackContext(ctx: Canvas2DContext): Canvas2DContext {
  const stub = { data: new Uint8ClampedArray(4) };
  return delegating(ctx, { getImageData: () => stub });
}
