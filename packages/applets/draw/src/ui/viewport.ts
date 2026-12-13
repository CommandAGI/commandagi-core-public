/**
 * DRAW'S VIEWPORT — the element-rect mapping, in the SHARED typed coordinate spaces.
 *
 * Draw's canvas element is sized `doc * zoom` in CSS pixels while its intrinsic buffer stays at
 * document resolution, so a pointer event's document coordinate needs only the element's rect and the
 * page size. That is the same layout Paint uses, and until now both had their own copy of the two
 * lines of arithmetic — Draw's inline in `DrawEditor.tsx`, Paint's in its own `ui/viewport.ts`, with
 * different clamping conventions and no shared notion of which space a `{x, y}` was in.
 *
 * `@commandagi/2d-core/2d/view` owns the arithmetic now, and its `Point<"client">` is not assignable
 * to a `Point<"document">`, so the class of bug where one is passed for the other is a type error.
 */

import { View2D, apply, point, type Point } from "@commandagi/2d-core/2d/view";

export interface ViewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageSize {
  w: number;
  h: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** The camera an element-sized canvas implies: centred on the page, zoomed so it fills the rect. */
export function viewFor(rect: ViewRect, size: PageSize): View2D {
  const zoom = size.w > 0 && rect.width > 0 ? rect.width / size.w : 1;
  return new View2D({
    width: rect.width,
    height: rect.height,
    center: { x: size.w / 2, y: size.h / 2 },
    zoom,
    rotation: 0,
    devicePixelRatio: 1,
  });
}

/** A pointer event → document (page) pixel space. */
export function toDocument(
  client: { clientX: number; clientY: number },
  rect: ViewRect,
  size: PageSize,
): Point<"document"> {
  if (rect.width <= 0 || rect.height <= 0) return point("document", 0, 0);
  return apply(
    viewFor(rect, size).clientToDocument,
    point("client", client.clientX - rect.left, client.clientY - rect.top),
  );
}

/** The zoom that fits a page into a viewport box, never upscaling past 1. */
export function fitZoom(size: PageSize, viewport: { width: number; height: number }, margin = 48): number {
  const w = Math.max(1, viewport.width - margin * 2);
  const h = Math.max(1, viewport.height - margin * 2);
  return clampZoom(Math.min(1, Math.min(w / Math.max(1, size.w), h / Math.max(1, size.h))));
}
