/**
 * THE BROWSER'S OVERLAY RASTERIZER — a cache around the shared compiler, and nothing else.
 *
 * This replaces `textRenderer.ts` and `stickerRenderer.ts`, which between them held a private copy of
 * the text algorithm (kept "in lock-step" with `src/textDraw.ts` by hand) and a private canvas walker
 * for sticker shapes. Neither drew anything the shared substrate cannot; what they really contributed
 * was a per-clip offscreen canvas and a content hash, which is all that is left here.
 *
 * The layout comes from `layoutText()`, the drawing from the Canvas2D backend, and the SAME two calls
 * run in the headless Lambda. The only browser-specific thing in this file is `document.createElement`.
 */

import type { RenderReport } from "@commandagi/2d-core/2d/runtime";
import type { FontMetricsProvider } from "@commandagi/2d-core/text";
import {
  compileRenderableClip,
  compileStickerClip,
  compileTextClip,
  fullFramePlacement,
} from "@commandagi/app-video/overlay";
import { overlayMetrics, renderOverlay } from "@commandagi/app-video/overlayRender";
import { renderableCacheKey } from "@commandagi/app-video/renderableClip";
import type { RenderableResolver } from "@commandagi/app-video/renderableClip";
import type { RenderableOptions, StickerOptions, TextOptions } from "../../types";

/** Each resolver a renderable was drawn with, by a number: a resolver installed later (the drawing loaded, or its code
 *  changed) draws the artboard again instead of returning the frame the one before drew. */
const resolverIds = new WeakMap<RenderableResolver, number>();
let lastResolver = 0;
function resolverKey(resolve: RenderableResolver | undefined): string {
  if (!resolve) return "unresolved";
  let id = resolverIds.get(resolve);
  if (id === undefined) resolverIds.set(resolve, (id = ++lastResolver));
  return `live${id}`;
}

/**
 * ONE metrics provider for the whole document.
 *
 * It is shared rather than per-rasterizer because its advance cache is the expensive part and because
 * the provider's identity is part of every layout digest — two rasterizers with two providers would be
 * two layouts of the same title as far as any cache is concerned.
 */
let shared: FontMetricsProvider | null = null;
function metrics(): FontMetricsProvider {
  if (!shared) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("overlay rasterizer: this browser gave no 2D context to measure text with");
    shared = overlayMetrics(ctx, typeof navigator === "undefined" ? "browser" : navigator.userAgent);
  }
  return shared;
}

export interface RasterizedOverlay {
  canvas: HTMLCanvasElement;
  report: RenderReport;
}

/**
 * Rasterizes one clip's overlay into a frame-sized canvas, so it composites 1:1 with no extra scaling.
 * Cached on the content that decides the pixels; a repeat call at the same content is free.
 */
export class OverlayRasterizer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private key = "";
  private report: RenderReport | null = null;

  constructor() {
    this.canvas = document.createElement("canvas");
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("overlay rasterizer: this browser gave no 2D context to draw on");
    this.ctx = ctx;
  }

  /** The report for the frame currently in the canvas — what it could not draw, and why. */
  get lastReport(): RenderReport | null {
    return this.report;
  }

  text(opts: TextOptions, frameWidth: number, frameHeight: number, reveal = 1): RasterizedOverlay {
    const visible =
      reveal >= 1
        ? "full"
        : Math.max(0, Math.ceil(reveal * opts.text.split("\n").reduce((a, l) => a + l.length, 0)));
    const key = [
      "text",
      opts.text,
      opts.fontFamily,
      opts.fontSize,
      opts.color,
      opts.bold,
      opts.italic,
      opts.align,
      opts.background,
      opts.strokeColor,
      opts.strokeWidth,
      frameWidth,
      frameHeight,
      visible,
    ].join("|");
    return this.draw(key, frameWidth, frameHeight, () =>
      compileTextClip(opts, frameWidth, frameHeight, reveal, { metrics: metrics() }),
    );
  }

  sticker(opts: StickerOptions, frameWidth: number, frameHeight: number): RasterizedOverlay {
    const key = [
      "sticker",
      opts.kind,
      opts.content,
      opts.fill,
      opts.stroke,
      opts.strokeWidth,
      frameWidth,
      frameHeight,
    ].join("|");
    return this.draw(key, frameWidth, frameHeight, () =>
      compileStickerClip(opts, frameWidth, frameHeight, { metrics: metrics() }),
    );
  }

  /**
   * Rasterize a clip that INSTANCES a live 2D document.
   *
   * The placement passed to the compiler is {@link fullFramePlacement}: in the browser the COMPOSITOR
   * places the frame-sized overlay canvas with the clip's animated transform, exactly as it does a
   * title, so baking the placement in here would apply it twice. A host with no compositor (the
   * headless Lambda) passes the resolved placement instead. The placement is applied once, either way.
   *
   * `resolve` is INJECTED and never assumed. It is also part of the cache key, through the ref's
   * DIGEST: a consumer does not watch the source, it stores the digest it referenced, so a source edit
   * yields a different key and this canvas is redrawn. Without a resolver the report carries
   * `renderable-unresolved` — a broken link, stated, rather than a frame that quietly lost an artboard.
   */
  renderable(
    opts: RenderableOptions,
    frameWidth: number,
    frameHeight: number,
    resolve?: RenderableResolver,
  ): RasterizedOverlay {
    const placement = fullFramePlacement(frameWidth, frameHeight);
    const key = `${renderableCacheKey(opts.ref, opts.fit, placement, frameWidth, frameHeight, opts.crop)}|${resolverKey(resolve)}`;
    return this.draw(
      key,
      frameWidth,
      frameHeight,
      () => compileRenderableClip(opts, frameWidth, frameHeight, placement),
      resolve,
    );
  }

  private draw(
    key: string,
    frameWidth: number,
    frameHeight: number,
    compile: () => ReturnType<typeof compileTextClip>,
    renderable?: RenderableResolver,
  ): RasterizedOverlay {
    if (key === this.key && this.report) return { canvas: this.canvas, report: this.report };
    this.key = key;
    this.canvas.width = Math.max(1, frameWidth);
    this.canvas.height = Math.max(1, frameHeight);
    this.report = renderOverlay(this.ctx, compile(), renderable ? { renderable } : {});
    return { canvas: this.canvas, report: this.report };
  }
}
