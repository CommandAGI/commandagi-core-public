// Headless rasterization of a video overlay (a text clip, a sticker) to RGBA PNG, through the SAME
// compiler and the SAME backend the browser editor uses: `compileTextClip`/`compileStickerClip` build a
// Scene2D, `layoutText()` decides every line break and glyph position, and
// @commandagi/2d-core/2d/backends/canvas2d draws it onto a @napi-rs/canvas (Skia) context — whose
// Canvas2D surface is the interface that backend was written against.
//
// This replaces the old `drawTextClip` import. That routine's own header asked whoever changed it to
// keep it "in lock-step" with the browser's `ui/engine/textRenderer.ts`; both are deleted, and the two
// sides now share one file rather than one convention.
//
// Fonts are loaded from the system font DIRECTORIES the Docker image populates (Liberation/DejaVu/Noto);
// an unknown fontFamily falls back to the Skia default sans, and — because metrics come from THIS
// context — the layout is measured against whatever actually resolved.
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import {
  compileRenderableClip,
  compileStickerClip,
  compileTextClip,
  type RenderablePlacement,
} from "@commandagi/app-video/overlay";
import { overlayMetrics, renderOverlay } from "@commandagi/app-video/overlayRender";
import type { RenderableOptions, StickerOptions, TextOptions } from "@commandagi/app-video/types";
import type { Canvas2DContext } from "@commandagi/2d-core/2d/backends/canvas2d";
import type { FontMetricsProvider } from "@commandagi/2d-core/text";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";

let fontsReady = false;
function ensureFonts(): void {
  if (fontsReady) return;
  fontsReady = true;
  // `GlobalFonts.loadSystemFonts()` used to lead this function and was DELETED: @napi-rs/canvas has no
  // such method (its `IGlobalFonts` is `register` / `registerFromPath` / `loadFontsFromDir` / `has` /
  // `families`), so the call threw `TypeError` on every invocation — straight into the `catch` beside
  // it, which swallowed it. Text has always been rasterized with whatever the directory scan below
  // found, and the comment at the top of this file claiming we "load them once" from the system was
  // describing a line that never ran.
  //
  // It survived because nothing typechecked this Lambda: `eval/` is excluded from the package's
  // tsconfig and is not a workspace member, so no `tsc` ever walked it
  // (docs/records/findings/2026-08-13-the-app-video-eval-lambda-is-typechecked-by-nothing.md). It was the
  // FIRST error the typecheck reported once it could be run.
  for (const dir of ["/usr/share/fonts", "/usr/local/share/fonts"]) {
    try {
      GlobalFonts.loadFontsFromDir(dir);
    } catch {
      /* dir absent — ignore */
    }
  }
}

/**
 * ONE metrics provider for the process.
 *
 * The provider's identity is part of every layout digest, so a second provider over a second scratch
 * canvas would be a second layout of the same title as far as any cache is concerned. `platform` names
 * the host because the same code measuring on macOS and on a Linux Lambda genuinely produces different
 * numbers, and a cache that cannot tell them apart is a cache that serves one to the other.
 */
let metrics: FontMetricsProvider | null = null;
function measurer(): FontMetricsProvider {
  if (!metrics) {
    ensureFonts();
    const ctx = createCanvas(1, 1).getContext("2d");
    metrics = overlayMetrics(ctx as unknown as Canvas2DContext, `napi-rs-canvas/${process.platform}`);
  }
  return metrics;
}

/** A frame-sized RGBA PNG of one overlay, plus what the render could not do. */
export interface RasterizedOverlay {
  png: Buffer;
  report: RenderReport;
}

/** Rasterize a text clip to a frame-sized RGBA PNG (transparent where there's no text/background). */
export function rasterizeText(
  opts: TextOptions,
  width: number,
  height: number,
  reveal = 1,
): RasterizedOverlay {
  return raster(width, height, (ctx) =>
    renderOverlay(ctx, compileTextClip(opts, width, height, reveal, { metrics: measurer() })),
  );
}

/** Rasterize a sticker / clip-art annotation to a frame-sized RGBA PNG. */
export function rasterizeSticker(
  opts: StickerOptions,
  width: number,
  height: number,
): RasterizedOverlay {
  return raster(width, height, (ctx) =>
    renderOverlay(ctx, compileStickerClip(opts, width, height, { metrics: measurer() })),
  );
}

/**
 * Rasterize a clip that INSTANCES a live 2D document — the headless half of cross-app composition.
 *
 * Two things distinguish this from the browser path and neither is a second implementation. The
 * PLACEMENT arrives resolved (`renderablePlacementAt` reads it off the clip's own keyframe tracks),
 * because this host has no compositor to apply it afterwards — in the browser the compositor does,
 * and the placement is applied exactly once either way. This host has no source document to resolve
 * (a video in code holds no linked artboard), so the returned report carries `renderable-unresolved`
 * instead of a frame with a hole in it.
 */
export function rasterizeRenderable(
  opts: RenderableOptions,
  width: number,
  height: number,
  placement?: RenderablePlacement,
): RasterizedOverlay {
  return raster(width, height, (ctx) =>
    renderOverlay(ctx, compileRenderableClip(opts, width, height, placement, { metrics: measurer() }), {}),
  );
}

function raster(
  width: number,
  height: number,
  draw: (ctx: Canvas2DContext) => RenderReport,
): RasterizedOverlay {
  ensureFonts();
  const canvas = createCanvas(width, height);
  const report = draw(canvas.getContext("2d") as unknown as Canvas2DContext);
  return { png: canvas.toBuffer("image/png"), report };
}
