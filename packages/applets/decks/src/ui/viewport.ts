/**
 * THE SLIDE STAGE'S CAMERA.
 *
 * A deck is authored in SLIDE UNITS — every box, every font size, every export is in them — and shown
 * on screen through exactly one thing: a scale factor. Three surfaces derive that factor (the editing
 * stage, the Present overlay, and the left rail's thumbnails) and two of them had written the fit out
 * themselves, with different conventions: the stage subtracted a 24px pad from each axis, Present
 * subtracted nothing, and neither bounded the result. A slide whose stored size is tiny — a corrupt
 * `size`, or a template that never set one — therefore produced a scale of several hundred and a DOM
 * node hundreds of thousands of pixels wide.
 *
 * The fit is `@commandagi/2d-core/2d/view`'s now, and so is the drag arithmetic: a pointer delta in
 * CSS pixels becomes a delta in slide units by running it through the camera's inverse rather than by
 * dividing by a captured number, and a resize runs through the substrate's `resizeRect` with the
 * substrate's `HandleId`.
 *
 * The spaces, named: `document` is slide units, `client` is CSS pixels on screen. What stays here is
 * the deck's own policy — the minimum element size, and the ceiling on how far a slide is scaled up.
 */

import { applyVector, type Rect, type Vec2 } from "@commandagi/2d-core/2d/geometry";
import { View2D, handlesForRect, resizeRect, type HandleId } from "@commandagi/2d-core/2d/view";

export type { HandleId };

/**
 * The eight handles a slide element can be resized by — the substrate's set minus `move` and
 * `rotate`, neither of which is a resize and neither of which this stage draws.
 */
export type ResizeHandleId = Exclude<HandleId, "move" | "rotate">;

/** A slide's authored size, in slide units. */
export interface SlideSize {
  width: number;
  height: number;
}

/** An element's box on a slide, in slide units — `DeckBox` minus the parts a resize does not touch. */
export interface StageBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The largest a slide is ever shown. A slide is authored at its real size and the stage only ever
 * scales it to fit, so a factor beyond this cannot come from a real viewport — it comes from a slide
 * whose stored size is degenerate, and unbounded it lays out a DOM node big enough to hang the tab.
 */
export const MAX_STAGE_ZOOM = 8;

/**
 * The camera that fits a slide into a wrapper, or null when there is nothing to fit yet.
 *
 * Null is the honest answer before the first layout pass and while the panel is collapsed: a wrapper
 * of zero size has no scale. Callers keep showing the slide at 1:1 until a real measurement arrives,
 * which is what the hand-written copies' `k > 0 && Number.isFinite(k)` guard was reaching for.
 *
 * `padding` is in CSS pixels and is applied to BOTH sides of each axis, which is the substrate's
 * convention — the stage's old `pad = 24` was a single subtraction, so it passes 12.
 */
export function stageView(
  wrap: { width: number; height: number },
  slide: SlideSize,
  padding = 0,
): View2D | null {
  if (!(wrap.width > 0 && wrap.height > 0)) return null;
  if (!(slide.width > 0 && slide.height > 0)) return null;
  const rect: Rect = { x: 0, y: 0, width: slide.width, height: slide.height };
  return View2D.of(wrap.width, wrap.height).fit(rect, padding, MAX_STAGE_ZOOM);
}

/** The scale a `transform: scale(...)` on the slide element takes. */
export const stageScale = (view: View2D | null): number => view?.state.zoom ?? 1;

/**
 * The scale a fixed-WIDTH thumbnail shows a slide at.
 *
 * Not a fit, and deliberately not pretending to be one: a thumbnail's height is DERIVED from the
 * slide's aspect rather than given, so there is no box to fit into. What it does share with the stage
 * is the ceiling and the degenerate-size guard — a slide whose stored width is zero made the rail's
 * own `THUMB_W / size.width` come out `Infinity`, and the thumbnail's height `NaN`.
 */
export function thumbnailScale(slide: SlideSize, widthPx: number): number {
  if (!(slide.width > 0 && widthPx > 0)) return 1;
  return Math.min(MAX_STAGE_ZOOM, widthPx / slide.width);
}

/** A pointer delta in CSS pixels → the same delta in slide units. */
export function slideDelta(view: View2D, dxClient: number, dyClient: number): Vec2 {
  return applyVector(view.clientToDocument.matrix, { x: dxClient, y: dyClient });
}

/**
 * Drag one selection handle by a slide-unit delta.
 *
 * The geometry is the substrate's: `handlesForRect` says where the handle started and `resizeRect`
 * says what the box becomes when it is dragged to there. What is the deck's own is the FLOOR, and it
 * is expressed as what a minimum size actually is — a limit on how far the dragged edge may travel
 * toward the edge opposite it. Constraining the target rather than the result is what keeps the box
 * from ever passing through zero and coming back out the other side.
 *
 * The floor is uniform now, and it was not before. The old inline arithmetic clamped the east and
 * south edges with a `Math.max` but made the west and north edges leave the box untouched, so pushing
 * a left edge past the minimum snapped the whole element back to the size it had when the drag began
 * — and it kept snapping back for as long as the drag continued.
 */
export function resizeBox(
  box: StageBox,
  handle: ResizeHandleId,
  delta: Vec2,
  minSize: number,
): StageBox {
  const rect: Rect = { x: box.x, y: box.y, width: box.w, height: box.h };
  const start = handlesForRect(rect).find((h) => h.id === handle);
  if (!start) throw new Error(`resizeBox: "${handle}" is not a resize handle`);

  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const to = { x: start.at.x + delta.x, y: start.at.y + delta.y };
  if (handle.includes("w")) to.x = Math.min(to.x, right - minSize);
  if (handle.includes("e")) to.x = Math.max(to.x, rect.x + minSize);
  if (handle.includes("n")) to.y = Math.min(to.y, bottom - minSize);
  if (handle.includes("s")) to.y = Math.max(to.y, rect.y + minSize);

  const next = resizeRect(rect, handle, to);
  return { x: next.x, y: next.y, w: next.width, h: next.height };
}
