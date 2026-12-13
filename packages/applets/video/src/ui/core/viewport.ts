/**
 * THE PROGRAM MONITOR'S COORDINATE SPACES.
 *
 * Four surfaces sit on top of the program monitor — the transform gizmo, the mask editor, the
 * motion-path editor and the tap/drop handling on the wrapper itself — and every one of them needs the
 * same two answers: where in the FRAME did the pointer land, and where on SCREEN does this frame point
 * sit. Each had written that out itself, as a private `Geom` record of `{left, top, sx, sy}` measured
 * from a pair of `getBoundingClientRect()` calls, plus its own `toProj`/`toScreen` pair over bare
 * `{x, y}` records. Four copies, and they had already drifted: two measured the frame from its
 * top-left corner while the third measured from its centre, and nothing in the types could tell a
 * point in one convention from a point in the other.
 *
 * This module is the one copy, expressed in `@commandagi/2d-core/2d/view`'s typed spaces:
 *
 *   document   FRAME pixels (`project.settings.width` x `height`), origin at the frame's top-left —
 *              the space `clipCorners` and the compositor both work in.
 *   client     the overlay wrapper's own box in CSS pixels, origin at its top-left — the space an SVG
 *              overlay draws in, and the space a `PointerEvent` reaches after the wrapper's page
 *              origin is subtracted.
 *   uv         a clip's content space, 0..1 across its own quad — what a mask's params are stored in.
 *
 * A `Point<"document">` is not assignable to a `Point<"client">`, so the mistake those four copies
 * were one refactor away from is now a type error.
 *
 * ## The one assumption, stated
 *
 * The monitor canvas carries the frame size as its intrinsic size and is laid out with
 * `max-width/max-height: 100%; width/height: auto` (editor.css), so the browser preserves its aspect
 * ratio and one scale factor describes both axes. The old copies derived `sx` and `sy` independently,
 * which meant a canvas whose box disagreed with the frame's aspect rendered a silently non-uniform
 * mapping instead of showing that the layout was wrong. A single `zoom` is taken from the width.
 */

import { type Mat2D, type Vec2 } from "@commandagi/2d-core/2d/geometry";
import {
  View2D,
  apply,
  bare,
  inverse,
  point,
  transform,
  type Point,
  type Transform2D,
} from "@commandagi/2d-core/2d/view";

/** The project's frame in pixels — `project.settings.width` / `height`. */
export interface FrameSize {
  width: number;
  height: number;
}

/** A point in FRAME pixels, origin at the frame's top-left. */
export type FramePoint = Point<"document">;
/** A point in the overlay wrapper's box, in CSS pixels, origin at its top-left. */
export type WrapPoint = Point<"client">;
/** A point in a clip's content space, 0..1 across its own quad. */
export type UvPoint = Point<"uv">;

/** Name a pair of numbers as frame pixels — the one place a bare `{x, y}` becomes a `FramePoint`. */
export const framePoint = (x: number, y: number): FramePoint => point("document", x, y);
/** Name a pair of numbers as wrapper CSS pixels. */
export const wrapPoint = (x: number, y: number): WrapPoint => point("client", x, y);
/** Name a pair of numbers as a clip's content UV. */
export const uvPoint = (u: number, v: number): UvPoint => point("uv", u, v);

/** A DOM rect, reduced to the four numbers this needs. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The two measurements a monitor overlay takes: the wrapper it draws inside, and the canvas the
 * picture is actually on, both in page-client pixels.
 */
export interface MonitorLayout {
  wrap: Box;
  canvas: Box;
}

/** The program monitor as it is currently laid out. */
export interface Monitor {
  /** The camera whose document is the frame and whose client space is the wrapper's box. */
  readonly view: View2D;
  /** The wrapper's page origin, so a `PointerEvent` can be made wrapper-relative. */
  readonly page: { left: number; top: number };
  /** The canvas box, measured inside the wrapper — what an overlay's backdrop covers. */
  readonly box: Box;
}

/** The one selector for the program monitor's canvas — the element `Preview` renders. */
export const PREVIEW_CANVAS_SELECTOR = "canvas.preview-canvas";

/**
 * The monitor camera for a measured layout, or null when there is nothing to map yet.
 *
 * Null is the honest answer while the panel is collapsed or the first layout pass has not run: a zero
 * -width canvas has no scale, and every caller already refuses to draw without a geometry. Guessing a
 * scale of 1 there is what puts a gizmo at the wrong place for one frame.
 */
export function monitorFor(layout: MonitorLayout, frame: FrameSize): Monitor | null {
  const { wrap, canvas } = layout;
  if (!(canvas.width > 0 && canvas.height > 0)) return null;
  if (!(frame.width > 0 && frame.height > 0)) return null;

  const box: Box = {
    left: canvas.left - wrap.left,
    top: canvas.top - wrap.top,
    width: canvas.width,
    height: canvas.height,
  };
  const zoom = box.width / frame.width;
  // `View2D` puts its `center` at the panel's centre, so the document point that lands there is the
  // one the canvas's own offset within the wrapper puts under it. Solving that once here is what lets
  // the rest of this module be `View2D` calls and nothing else.
  return {
    view: new View2D({
      width: wrap.width,
      height: wrap.height,
      center: {
        x: (wrap.width / 2 - box.left) / zoom,
        y: (wrap.height / 2 - box.top) / zoom,
      },
      zoom,
      rotation: 0,
      devicePixelRatio: 1,
    }),
    page: { left: wrap.left, top: wrap.top },
    box,
  };
}

/** Measure the monitor inside an overlay's wrapper element. Null when it is not on screen yet. */
export function measureMonitor(wrap: HTMLElement | null | undefined, frame: FrameSize): Monitor | null {
  const canvas = wrap?.querySelector(PREVIEW_CANVAS_SELECTOR) as HTMLCanvasElement | null;
  if (!wrap || !canvas) return null;
  const wr = wrap.getBoundingClientRect();
  const cr = canvas.getBoundingClientRect();
  return monitorFor(
    { wrap: { left: wr.left, top: wr.top, width: wr.width, height: wr.height },
      canvas: { left: cr.left, top: cr.top, width: cr.width, height: cr.height } },
    frame,
  );
}

/** A pointer event → the wrapper's own box, where the overlays draw. */
export function wrapOf(m: Monitor, ev: { clientX: number; clientY: number }): WrapPoint {
  return point("client", ev.clientX - m.page.left, ev.clientY - m.page.top);
}

/** A pointer event → frame pixels. */
export function frameAt(m: Monitor, ev: { clientX: number; clientY: number }): FramePoint {
  return apply(m.view.clientToDocument, wrapOf(m, ev));
}

/** The inverse of {@link frameAt} — a frame point → the wrapper's box, where the overlays draw. */
export function wrapAt(m: Monitor, p: FramePoint): WrapPoint {
  return m.view.toClient(p);
}

// ── the frame-centre convention ───────────────────────────────────────────────────────────────────
//
// A clip's `transform.x`/`y` are OFFSETS FROM THE FRAME'S CENTRE, which is the NLE's own convention and
// not something the shared camera should learn. It is converted here, at the boundary, in the two
// functions that name it.

/** A frame point → the clip-transform convention: an offset from the frame's centre. */
export function offsetOf(p: FramePoint, frame: FrameSize): Vec2 {
  return { x: p.x - frame.width / 2, y: p.y - frame.height / 2 };
}

/** A clip-transform offset → a frame point. */
export function pointOfOffset(offset: Vec2, frame: FrameSize): FramePoint {
  return point("document", offset.x + frame.width / 2, offset.y + frame.height / 2);
}

// ── a clip's content space ────────────────────────────────────────────────────────────────────────

/**
 * The map from a clip's content UV (0..1) into the wrapper's box, given the clip's four on-screen
 * corners in TL, TR, BR, BL order.
 *
 * A clip's quad is a rotated, scaled rectangle, so the map is affine and its two edge vectors ARE the
 * matrix's linear part — which means the inverse comes from `invert()` rather than from a hand-written
 * 2x2 solve. The mask editor's copy of that solve ended `|| 1` on a zero determinant, so a degenerate
 * quad (a clip scaled to nothing on one axis) produced coordinates rather than an error; here the
 * inverse is null and the caller must say so.
 */
export function uvToWrap(corners: readonly [Vec2, Vec2, Vec2, Vec2]): Transform2D<"uv", "client"> {
  const [tl, tr, , bl] = corners;
  const m: Mat2D = [tr.x - tl.x, tr.y - tl.y, bl.x - tl.x, bl.y - tl.y, tl.x, tl.y];
  return transform("uv", "client", m);
}

/** The inverse of {@link uvToWrap}, or null when the quad is degenerate. */
export function wrapToUv(
  corners: readonly [Vec2, Vec2, Vec2, Vec2],
): Transform2D<"client", "uv"> | null {
  return inverse(uvToWrap(corners));
}

export { apply, bare };
