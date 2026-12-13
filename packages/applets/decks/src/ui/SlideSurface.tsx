"use client";

/**
 * SLIDE SURFACE — THE one component that draws a slide, anywhere in the browser.
 *
 * The editing stage, the left rail's thumbnails and the Present overlay were three DOM
 * re-implementations of the deck model, each with its own CSS for text, its own SVG for shapes and
 * its own idea of what a colour was. All three drew the same slide differently from each other AND
 * from the PDF. They are one component now: compile the slide to a `Scene2D`, render it through the
 * shared SVG backend, and put the resulting markup on screen.
 *
 * ## Why SVG and not a canvas
 *
 * A slide is vector content with selectable text, and the SVG backend emits `<text>` with EXPLICIT
 * per-glyph positions taken from the layout plan — so the browser cannot re-break a line, and a
 * screen reader still reads real text. A canvas would give neither.
 *
 * ## Why the deterministic metrics provider, in a browser
 *
 * `renderSlide` defaults to the deck's provider (the built-in AFM tables, and Noto Sans Arabic for
 * Arabic: `fonts.ts`), and the editor deliberately does not override it with the browser's own
 * `measureText`. A deck's whole promise is that the export looks like the
 * editor; measuring with the installed face here and with base-14 metrics in the PDF writer would
 * break exactly that, in the invisible way — same words, different line breaks. One provider, one
 * set of line breaks, everywhere.
 */

import { useMemo, useEffect, useSyncExternalStore } from "react";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";
import { renderSlide, type ImageBytes } from "../export";
import type { ResolvedSlide } from "../types";
import { loadScriptFaces, scriptFacesVersion, subscribeScriptFaces } from "../fonts";

export interface SlideSurfaceProps {
  slide: ResolvedSlide;
  /** Encoded image bytes from the container, keyed by element node id. */
  images?: ImageBytes;
  /** Hide one element — the text box being edited in place, which the DOM draws instead. */
  skipId?: string;
  /** Called with the render report, so a surface can surface what could not be drawn. */
  onReport?: (report: RenderReport) => void;
  className?: string;
}

/**
 * Draw a slide at its NATIVE size, in slide units. Scaling is the caller's job (a `transform: scale`
 * on a wrapper), so all the geometry maths in the editor stays in slide units.
 */
export function SlideSurface({ slide, images, skipId, onReport, className }: SlideSurfaceProps) {
  // The Arabic face arrives after the first paint; every surface lays its slide out again then (`fonts.ts`).
  const faces = useSyncExternalStore(subscribeScriptFaces, scriptFacesVersion, scriptFacesVersion);
  useEffect(() => {
    void loadScriptFaces();
  }, []);
  const rendered = useMemo(
    () => renderSlide(slide, { ...(images ? { images } : {}), ...(skipId ? { skipId } : {}) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `faces` changes the layout's provider, read inside.
    [slide, images, skipId, faces],
  );
  // Reporting during render would set state in a parent mid-render; the caller passes a stable
  // callback and reads it after paint.
  if (onReport) queueMicrotask(() => onReport(rendered.report));

  return (
    <div
      className={className}
      style={{ position: "absolute", inset: 0 }}
      // The SVG is produced by our own backend from our own scene — there is no user-authored
      // markup in it; every string that came from the document was escaped on the way in.
      dangerouslySetInnerHTML={{ __html: rendered.svg }}
    />
  );
}
