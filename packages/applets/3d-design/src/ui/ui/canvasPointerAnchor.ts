"use client";

// THE SELECTION PALETTE'S ANCHOR IN A WEBGL VIEWPORT — see ./selectionPalette.ts for the declaration
// this positions.
//
// Docs/Decks anchor the palette to a DOM rect (`Range.getBoundingClientRect()`, an element's box)
// because every selectable thing there IS a DOM node. A sketch entity or a picked face is neither — it
// lives inside `Viewport.tsx`'s Three.js scene, and reaching its screen position would mean exposing
// the viewport's camera/projection across a new public API for this one purpose (`Viewport.tsx`
// already has a private `projectToScreen`, used internally for dimension/annotation labels — plumbing
// it out was judged not worth the surface for a first cut).
//
// The pragmatic, honest anchor instead: WHERE THE POINTER LAST WENT DOWN ON THE CANVAS. A selection
// changes because the user clicked (or tapped) on the viewport, so the last canvas pointerdown is,
// almost always, still sitting right on top of what they just selected — "near the selection" in the
// most literal sense available without the deeper integration. It is revisited if a future selection
// mode (marquee, a keyboard-driven pick) makes that assumption wrong often enough to notice.
import { useEffect, useState } from "react";

export interface CanvasPointerRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The last pointerdown position on ANY `<canvas>` element, as a small rect the SelectionPalette can
 *  anchor to. `null` until the first canvas pointerdown in this mount. */
export function useLastCanvasPointerRect(active: boolean): CanvasPointerRect | null {
  const [rect, setRect] = useState<CanvasPointerRect | null>(null);

  useEffect(() => {
    if (!active) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof HTMLCanvasElement)) return;
      setRect({ top: e.clientY - 2, left: e.clientX - 2, width: 4, height: 4 });
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [active]);

  return active ? rect : null;
}
