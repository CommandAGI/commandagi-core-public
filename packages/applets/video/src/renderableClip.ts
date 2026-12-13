/**
 * VIDEO'S HALF OF CROSS-APP COMPOSITION — animating a live reference, and resolving one.
 *
 * `overlay.ts` turns a {@link RenderableOptions} plus a resolved placement into a `Scene2D`; this file
 * is the two things around it that are genuinely video's:
 *
 *  1. **`renderablePlacementAt`** — where the referenced artboard sits at one instant, read off the
 *     clip's OWN transform and its OWN keyframe tracks. There is no second timeline here: the same
 *     `transform.x/y/scaleX/scaleY/rotation` and `opacity` tracks that animate a title animate an
 *     instanced artboard, through the same `evaluateTrack` and the same easings. Time, tracks, easing
 *     and interpolation stay video's; only the drawing is shared.
 *
 *  2. **`drawingRenderableResolver`** — the injection point for turning a locator into the source's
 *     scene. Video reads no drawing itself and names no address: it is handed a loader of the graph the
 *     drawing's code declares and calls `@commandagi/app-draw`'s `resolveDrawRenderable`, the ONE place a
 *     drawing becomes a scene. A second one is exactly the drift this architecture exists to delete.
 *
 * Nothing here ever flattens a reference. A drawing is read to produce a scene for THIS frame and
 * thrown away; the clip keeps the locator and the digest and nothing else, which is why editing the
 * source changes the video and editing the video never touches the source.
 */

import type { Scene2D, RenderableRef } from "@commandagi/2d-core/2d/scene";
import type { Surface2D } from "@commandagi/2d-core/image";
import { resolveDrawRenderable } from "@commandagi/app-draw/renderable";
import type { OpGraph } from "@commandagi/document/graph/types";
import { effectiveValue } from "./keyframes";
import type { Clip } from "./types";
import type { RenderablePlacement } from "./overlay";

/** The graph a drawing's code declares when it is run with `overrides` (the values an artboard gives its parameters;
 *  none: the drawing's own). Null: the drawing is not there or does not run. */
export type DrawingLoader = (locator: string, overrides?: Record<string, unknown>) => OpGraph | null;

/** One drawing run with one set of values is one key: an artboard with other values is another run of the file. */
export function overridesKey(overrides: Record<string, unknown> | undefined): string {
  const names = Object.keys(overrides ?? {}).sort();
  return names.length ? JSON.stringify(names.map((k) => [k, overrides![k]])) : "";
}

/**
 * The placement of a renderable clip's artboard at a TIMELINE time.
 *
 * The clip's natural box is the whole frame — the same starting point a title or a sticker gets — and
 * `transform` moves it from there: `scaleX/scaleY` about the anchor, then `x/y` in project pixels.
 * Every one of those five numbers, plus `opacity`, goes through `effectiveValue`, so a keyframed value
 * wins over the static one and an un-keyframed clip costs nothing.
 *
 * `anchorX/anchorY` are fractions of the clip's own box (0.5,0.5 = centre), so scaling about a corner
 * keeps that corner still — which is what the compositor does with the same numbers, and why this is a
 * re-reading of video's model rather than a second one.
 */
export function renderablePlacementAt(
  clip: Clip,
  timelineTime: number,
  frameWidth: number,
  frameHeight: number,
): RenderablePlacement {
  const t = timelineTime - clip.start;
  const scaleX = effectiveValue(clip, "transform.scaleX", t);
  const scaleY = effectiveValue(clip, "transform.scaleY", t);
  const width = frameWidth * scaleX;
  const height = frameHeight * scaleY;
  const anchorX = clip.transform.anchorX ?? 0.5;
  const anchorY = clip.transform.anchorY ?? 0.5;
  // The anchor is the point that stays put under scale; the box grows away from it.
  const x = frameWidth * anchorX - width * anchorX + effectiveValue(clip, "transform.x", t);
  const y = frameHeight * anchorY - height * anchorY + effectiveValue(clip, "transform.y", t);
  return {
    rect: { x, y, width, height },
    rotation: effectiveValue(clip, "transform.rotation", t),
    opacity: effectiveValue(clip, "opacity", t),
  };
}

/**
 * A cache key for one renderable clip's rendered frame.
 *
 * The source's DIGEST is in it, and that is the entire invalidation mechanism: a consumer never
 * watches the source, it just stores the digest it referenced, and a source edit produces a different
 * digest and therefore a different key. Source identity and rendered-cache identity stay separate —
 * `docs/architecture/platform/GRAPHICS_2D.md`, "Cross-app composition".
 */
export function renderableCacheKey(
  ref: RenderableRef,
  fit: string,
  placement: RenderablePlacement,
  frameWidth: number,
  frameHeight: number,
  crop?: { x: number; y: number; width: number; height: number },
): string {
  const r = placement.rect;
  return [
    "renderable",
    crop ? `${crop.x},${crop.y},${crop.width},${crop.height}` : "",
    ref.locator,
    ref.digest ?? "",
    ref.view ?? "",
    overridesKey(ref.overrides),
    ref.representation ?? "auto",
    fit,
    r.x,
    r.y,
    r.width,
    r.height,
    placement.rotation,
    placement.opacity,
    frameWidth,
    frameHeight,
  ].join("|");
}

/** Resolves a reference to the scene a backend draws inline, or null when the link is broken. */
export type RenderableResolver = (ref: RenderableRef) => Scene2D | Surface2D | null;

/**
 * The resolver a host that has not injected one yet uses.
 *
 * It answers null for everything, and that is the honest answer: it means "nothing here can fetch
 * documents", which the backend states as `renderable-unresolved`. It is NOT a fallback renderer and
 * must never grow into one — a resolver that invented a placeholder would turn a broken link into a
 * frame that looks fine.
 */
export const NO_RENDERABLE_RESOLVER: RenderableResolver = () => null;

/**
 * Build the resolver from a drawing loader (the graph a drawing's code declares).
 *
 * INJECTED, never assumed: the browser editor's loader reads Drive, the Lambda's reads whatever the
 * job bundled, and video is indifferent to both. A `null` from the loader (or from a view that does
 * not exist) propagates as a `null` from here, which the backend turns into `renderable-unresolved` —
 * so a broken link reads as a broken link and never as an empty artboard. The loader is asked for the drawing run with
 * the reference's `overrides`, so two artboards of one drawing with other values draw two pictures.
 */
export function drawingRenderableResolver(load: DrawingLoader): RenderableResolver {
  return (ref) => resolveDrawRenderable(ref, (locator) => load(locator, ref.overrides));
}
