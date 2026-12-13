"use client";

import * as React from "react";
import type { WireStyle } from "../wireStyle";
import { wireMidpoint } from "../wireStyle";
import { glyphPath } from "./Socket";

/**
 * A cubic-bezier "noodle" wire between an output (x1,y1) and an input (x2,y2), drawn in WORLD space
 * inside the transformed SVG layer (under the nodes). Muted wires dash; endpoints bow horizontally
 * (left→right dataflow).
 *
 * A wire SAYS WHAT IT CARRIES. `style` comes from `../wireStyle.ts` (pure, tested): the stroke is a
 * neutral token by default and a generated hue only in the opt-in "Colour by type" mode, and the port's
 * own socket glyph rides at the wire's midpoint in BOTH modes — so the type is never encoded by hue
 * alone. `marker` is the editor's zoom/length gate: a glyph on every wire of a graph zoomed out to fit
 * is a field of specks, so it appears only where there is room for it.
 *
 * A wire is also the PREVIEW target (hover it to see what it carries), which makes its hit-path
 * load-bearing rather than a convenience. `hitWidth` is passed in WORLD units by the editor, computed
 * from the live zoom so the grabbable band stays a constant size ON SCREEN: a fixed world width shrank
 * to a few pixels when zoomed out, exactly when wires are hardest to hit. It is also widened on coarse
 * pointers to clear the 44px touch minimum. The visible stroke never changes with it — only the
 * invisible target does, so the graph does not look heavier to buy a bigger target.
 */

export interface NoodleProps {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** How this wire draws — stroke, width, dash, and its type glyph. See `../wireStyle.ts`. */
  style: WireStyle;
  selected?: boolean;
  dimmed?: boolean;
  /** Dangling rubber-band wire following the cursor (no hit-path, slightly translucent). */
  pending?: boolean;
  /** Draw the type glyph at the wire's midpoint (the editor gates this on zoom + wire length). */
  marker?: boolean;
  /** Invisible hit-path stroke width in WORLD units (the editor divides by the camera scale). */
  hitWidth?: number;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerEnter?: (e: React.PointerEvent) => void;
  onPointerLeave?: (e: React.PointerEvent) => void;
}

export function noodlePath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.abs(x2 - x1);
  const off = Math.max(36, dx * 0.5);
  return `M ${x1} ${y1} C ${x1 + off} ${y1}, ${x2 - off} ${y2}, ${x2} ${y2}`;
}

/** Half-size of the midpoint type glyph, in world units. Small enough to sit inside a 1.7px wire's lane. */
const MARKER_R = 4.5;

export const Noodle = React.memo(function Noodle({
  x1,
  y1,
  x2,
  y2,
  style,
  selected,
  dimmed,
  pending,
  marker,
  hitWidth = 14,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
}: NoodleProps) {
  const d = noodlePath(x1, y1, x2, y2);
  const mid = marker && style.marker ? wireMidpoint(x1, y1, x2, y2) : null;
  return (
    <g opacity={dimmed ? 0.16 : 1}>
      {!pending && (
        // Fat invisible hit-path for easy grabbing/selection/preview.
        <path
          d={d}
          fill="none"
          stroke="transparent"
          strokeWidth={hitWidth}
          pointerEvents="stroke"
          style={{ cursor: "pointer" }}
          onPointerDown={onPointerDown}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
        />
      )}
      <path
        d={d}
        fill="none"
        stroke={style.stroke}
        strokeWidth={style.width}
        strokeLinecap="round"
        strokeDasharray={style.dash}
        opacity={pending ? 0.85 : 1}
        pointerEvents="none"
      />
      {mid && (
        // The type glyph, filled with the wire's own stroke and ringed in the canvas colour so it reads
        // as a bead ON the wire rather than a blob the wire passes behind.
        <g transform={`translate(${mid.x} ${mid.y}) scale(${MARKER_R})`} pointerEvents="none">
          <path
            d={glyphPath(style.glyph)}
            fill={style.stroke}
            stroke="var(--bg)"
            strokeWidth={0.34}
            strokeLinejoin="round"
            opacity={selected ? 1 : 0.9}
          />
        </g>
      )}
    </g>
  );
});
