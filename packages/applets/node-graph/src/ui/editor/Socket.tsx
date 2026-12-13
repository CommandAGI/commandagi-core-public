"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn } from "@commandagi/ui";
import { socketShape, type SocketGlyph, type SocketDirection } from "../types";

// ── Monochrome socket glyphs ────────────────────────────────────────────────────────────────────
// Type is encoded by SHAPE (from socketShape) + a subtle neutral fill-opacity ramp — NEVER by hue.
// Everything is `currentColor` so the surrounding text-* token drives the shade; connected/hovered
// sockets read stronger, idle ones lighter. This keeps the whole thing on-theme + accent-driven.
//
// The SAME glyph is drawn on the wire that leaves a port (`./Noodle.tsx` calls `glyphPath` below), so a
// reader learns one mark and it means the same thing on the pin and in mid-air. That is the only reason
// the geometry lives in a shared path function rather than inline JSX per shape.

/** Unit glyph (centered at 0,0, radius ~1) as an SVG path `d` — shared by the socket and the wire bead. */
export function glyphPath(glyph: SocketGlyph): string {
  switch (glyph) {
    case "circle":
      return "M -1 0 A 1 1 0 1 0 1 0 A 1 1 0 1 0 -1 0 Z";
    case "square":
      return "M -0.85 -0.85 H 0.85 V 0.85 H -0.85 Z";
    case "bar":
      return "M -1 -0.36 H 1 V 0.36 H -1 Z";
    case "diamond":
      return "M 0 -1 L 1 0 L 0 1 L -1 0 Z";
    case "triangle":
      return "M 0 -1 L 0.9 0.72 L -0.9 0.72 Z";
    case "hex":
      return polygonPath(6, -Math.PI / 2);
    case "pentagon":
      return polygonPath(5, -Math.PI / 2);
  }
}

function polygonPath(sides: number, rot: number): string {
  const pts: string[] = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    pts.push(`${Math.cos(a).toFixed(3)} ${Math.sin(a).toFixed(3)}`);
  }
  return `M ${pts.join(" L ")} Z`;
}

/** A gentle per-glyph fill-opacity so distinct types read distinct without any hue. */
const GLYPH_OPACITY: Record<SocketGlyph, number> = {
  circle: 0.55,
  square: 0.7,
  diamond: 0.62,
  triangle: 0.66,
  hex: 0.58,
  pentagon: 0.6,
  // A compiler-read tap (a gate, a compiled plan) reads flatter than any data pin, on purpose: nothing
  // downstream can be wired to it, and a port drawn like the others invites exactly that attempt.
  bar: 0.75,
};

const GLYPH_PX = 12; // rendered glyph diameter

/**
 * THE GRAB TARGET, versus the glyph.
 *
 * The glyph is 12px and stays 12px: a socket drawn finger-sized would make the whole graph look like a
 * toy, and the thing a person aims at is not the thing they see. So only the invisible target grows —
 * 22px under a mouse, 44px under a finger (CLAUDE.md → touch targets ≥44px). Gated on POINTER TYPE, not
 * on viewport width: a touch laptop has fingers on a wide screen, and a phone in landscape does not stop
 * being a phone.
 */
export const SOCKET_HIT_PX = 22;
export const SOCKET_HIT_PX_COARSE = 44;

export function socketHitPx(coarse: boolean): number {
  return coarse ? SOCKET_HIT_PX_COARSE : SOCKET_HIT_PX;
}

export interface SocketProps {
  type: string;
  direction: SocketDirection;
  connected?: boolean;
  active?: boolean; // hovered / valid drop target / part of a live connect
  dimmed?: boolean;
  /** The pointer is a finger: grow the invisible target to 44px (the glyph never changes). */
  coarse?: boolean;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerEnter?: (e: React.PointerEvent) => void;
  onPointerLeave?: (e: React.PointerEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

/**
 * A single socket glyph with an enlarged transparent grab-target. Rendered on a node's left (input)
 * or right (output) edge; the caller absolutely-positions the wrapper so the glyph center sits ON the
 * node edge (matching `socketCenter` geometry).
 */
export const Socket = React.forwardRef<HTMLButtonElement, SocketProps>(function Socket(
  {
    type,
    direction,
    connected,
    active,
    dimmed,
    coarse,
    onPointerDown,
    onPointerEnter,
    onPointerLeave,
    onContextMenu,
  },
  ref,
) {
  const t = useTranslations("app.nodegraph.socket");
  const glyph = socketShape(type);
  const hit = socketHitPx(!!coarse);
  return (
    <button
      ref={ref}
      type="button"
      tabIndex={-1}
      data-sockethit="1"
      aria-label={direction === "in" ? t("inputSocket", { type }) : t("outputSocket", { type })}
      onPointerDown={onPointerDown}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onContextMenu={onContextMenu}
      className={cn(
        "group/socket relative grid place-items-center rounded-full",
        "transition-transform hover:scale-110 focus-visible:outline-none",
        dimmed ? "opacity-40" : "opacity-100",
        active ? "text-accent" : connected ? "text-text-strong" : "text-text-soft",
      )}
      style={{ touchAction: "none", width: hit, height: hit }}
    >
      <svg
        width={GLYPH_PX}
        height={GLYPH_PX}
        viewBox="-1.35 -1.35 2.7 2.7"
        className="pointer-events-none overflow-visible"
        aria-hidden
      >
        <path
          d={glyphPath(glyph)}
          fill={connected || active ? "currentColor" : "var(--panel)"}
          fillOpacity={connected || active ? GLYPH_OPACITY[glyph] : 1}
          stroke="currentColor"
          strokeWidth={0.32}
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
});
