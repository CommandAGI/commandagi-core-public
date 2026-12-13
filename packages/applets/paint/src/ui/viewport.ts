/**
 * PAINT'S VIEWPORT — the element-rect mapping, expressed in the SHARED typed coordinate spaces.
 *
 * The layout: the canvas ELEMENT's on-screen CSS rect is `doc.width * zoom` by `doc.height * zoom`,
 * independently of the resolution its intrinsic pixel BUFFER holds (`PaintEditor.tsx` composites at a
 * downsampled preview scale for performance while the element stays at full CSS size). So a pointer
 * event's document coordinate needs only the element's `getBoundingClientRect()` and the document's
 * full pixel size — never the buffer's own resolution.
 *
 * ## Why this is not a private copy any more
 *
 * It used to be four hand-rolled functions over bare `{x, y}` records, and its own docblock recorded
 * the bug that shape produced: `screenToDoc` took `{clientX, clientY}` while `docToScreen` returned
 * `{x, y}`, so feeding one into the other — the definition of "inverse" — did not typecheck, and
 * nothing noticed until a round-trip test tried it.
 *
 * It is now built on `@commandagi/2d-core/2d/view`, where a `Point<"client">` is NOT assignable to a
 * `Point<"document">`. The mapping is a `View2D` camera: an element sized `doc * zoom` is exactly a
 * camera centred on the document at that zoom, and saying so gets the round-trip, the fit and the
 * zoom-about-a-point arithmetic from one implementation instead of four.
 *
 * The one behaviour deliberately NOT carried over: the old version derived x and y scales
 * independently from the rect, so a mis-sized element silently rendered a non-uniform mapping. That
 * was never a feature; a rect whose aspect disagrees with the document is a layout bug, and a shared
 * camera makes it visible instead of absorbing it.
 */

import {
  View2D,
  apply,
  inverse,
  point,
  type Point,
  type Transform2D,
} from "@commandagi/2d-core/2d/view";

export interface ViewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DocSize {
  width: number;
  height: number;
}

export type DocPoint = Point<"document">;
export type ClientPoint = Point<"client">;

/** A client-space point in the shape a `PointerEvent` already has. */
export interface PointerLike {
  clientX: number;
  clientY: number;
}

/**
 * The camera an element-sized canvas implies: centred on the document, zoomed so the document exactly
 * fills the element's rect. Client coordinates here are ELEMENT-RELATIVE (the caller subtracts the
 * rect's origin), which is what keeps this pure and testable without a DOM.
 */
export function viewFor(rect: ViewRect, doc: DocSize): View2D {
  const zoom = doc.width > 0 && rect.width > 0 ? rect.width / doc.width : 1;
  return new View2D({
    width: rect.width,
    height: rect.height,
    center: { x: doc.width / 2, y: doc.height / 2 },
    zoom,
    rotation: 0,
    devicePixelRatio: 1,
  });
}

/** The element-relative client → document transform. */
export function clientToDoc(rect: ViewRect, doc: DocSize): Transform2D<"client", "document"> {
  return viewFor(rect, doc).clientToDocument;
}

/** A pointer event → document pixel space. */
export function screenToDoc(client: PointerLike, rect: ViewRect, doc: DocSize): DocPoint {
  if (rect.width <= 0 || rect.height <= 0) return point("document", 0, 0);
  return apply(
    clientToDoc(rect, doc),
    point("client", client.clientX - rect.left, client.clientY - rect.top),
  );
}

/** The inverse of {@link screenToDoc} — a document point → page client space. */
export function docToScreen(p: DocPoint, rect: ViewRect, doc: DocSize): PointerLike {
  if (doc.width <= 0 || doc.height <= 0) return { clientX: rect.left, clientY: rect.top };
  const forward = inverse(clientToDoc(rect, doc));
  if (!forward) return { clientX: rect.left, clientY: rect.top };
  const c = apply(forward, p);
  return { clientX: rect.left + c.x, clientY: rect.top + c.y };
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 16;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** The zoom that fits a document into a viewport box with the given margin, never upscaling past 1. */
export function fitZoom(doc: DocSize, viewport: DocSize, margin = 48): number {
  const w = Math.max(1, viewport.width - margin * 2);
  const h = Math.max(1, viewport.height - margin * 2);
  return clampZoom(Math.min(1, Math.min(w / Math.max(1, doc.width), h / Math.max(1, doc.height))));
}
