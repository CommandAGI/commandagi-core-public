/**
 * SOCKET PREVIEWS — a small picture of one evaluated value, for the host's node-graph dock.
 *
 * It used to live in `graphRender.ts` beside Draw's second renderer, and it drew the value with that
 * renderer's own vocabulary. It now compiles the value to a `Scene2D` like everything else and renders
 * it through the Canvas2D backend, so a socket preview and the viewport cannot disagree about what a
 * node produces.
 */

import { rectOfSize, type Surface2D } from "@commandagi/2d-core/image";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { domImageSource, renderSceneToCanvas } from "@commandagi/2d-core/2d/backends/canvas2d";
import { emptyScene } from "@commandagi/2d-core/2d/scene";

/** The substrate's own DOM bridge — this file had a third copy of it inline. */
const DOM_IMAGES = domImageSource();
import { valueToNodes } from "../scene.js";
import { drawDescriptor, type Draw2DValue } from "@commandagi/app-draw/graph";

const PREVIEW_W = 320;
const PREVIEW_H = 200;

/**
 * Render any evaluated Draw value to a PNG data URL. Returns `undefined` off the DOM (the headless eval
 * path never calls it) or when the value fails to render — which the host reads as "no picture".
 */
export function rasterPreviewDataUrl(
  value: unknown,
  w = PREVIEW_W,
  h = PREVIEW_H,
): string | undefined {
  const v = value as Draw2DValue | undefined;
  if (!v || typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  try {
    const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
    scene.nodes.push(...valueToNodes(v, "preview", w, h));
    const surfaces: Record<string, Surface2D> =
      v.kind === "raster" ? { preview: v.surface } : {};
    renderSceneToCanvas(
      scene,
      {
        region: rectOfSize(w, h),
        scale: 1,
        target: { ...drawDescriptor(0, 0), sampleFormat: "rgba8" },
        policy: DRAFT_POLICY,
      },
      { image: (ref) => surfaces[ref.id] ?? null },
      // The picture is the canvas's own `toDataURL`; a Surface2D readback would be discarded.
      { ctx, images: DOM_IMAGES, readback: false },
    );
    return canvas.toDataURL("image/png");
  } catch {
    return undefined;
  }
}
