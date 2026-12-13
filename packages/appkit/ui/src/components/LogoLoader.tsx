"use client";
import * as React from "react";
import { cn } from "../cn";

/** The brand ⌘ mark as a single continuous path (larger corner loops, tight inner square). */
const MARK_PATH =
  "M4.635 8.265A3.63 3.63 0 1 1 8.265 4.635L8.265 19.365A3.63 3.63 0 1 1 4.635 15.735L19.365 15.735A3.63 3.63 0 1 1 15.735 19.365L15.735 4.635A3.63 3.63 0 1 1 19.365 8.265L4.635 8.265Z";

// One shared 2s timeline, driven entirely by stroke-dashoffset on a path whose pathLength is
// normalized to 1 (with dasharray "1 1"): offset 1 → hidden, 0 → fully drawn, -1 → erased off the
// far end. So the four equal phases the loader cycles through are:
//   0.0–0.5s  draw   — head sweeps start→end (offset 1→0)
//   0.5–1.0s  hold   — fully drawn
//   1.0–1.5s  erase  — tail lifts off start→end (offset 0→-1)
//   1.5–2.0s  empty  — only the ghost remains
const KEYFRAMES = `
@keyframes cagi-logo-loader {
  0%   { stroke-dashoffset: 1; }
  25%  { stroke-dashoffset: 0; }
  50%  { stroke-dashoffset: 0; }
  75%  { stroke-dashoffset: -1; }
  100% { stroke-dashoffset: -1; }
}
@media (prefers-reduced-motion: reduce) {
  .cagi-logo-loader-stroke { animation: none !important; stroke-dashoffset: 0 !important; }
}`;

/**
 * Animated brand loader — the ⌘ mark draws itself edge-to-edge, holds, then unwinds, on a steady
 * 2s loop (draw 0.5s · hold 0.5s · erase 0.5s · empty 0.5s). A faint full-path "ghost" stays
 * behind the bright animated stroke so the unfilled space always reads as the command mark rather
 * than going blank. Color inherits from `currentColor` by default (set `text-accent`, etc.).
 * Honors `prefers-reduced-motion` by holding the mark fully drawn at the ghost-vs-ink contrast.
 *
 * Pass `percent` (0–100) to switch to DETERMINATE mode: the sweep stops and the bright stroke is
 * drawn proportionally along the same mark (percent of the path inked), animating smoothly as the
 * value climbs. Omit / null for the continuous indeterminate loop.
 */
export function LogoLoader({
  size = 28,
  className,
  color = "currentColor",
  strokeWidth = 3.6,
  /** Per-cycle duration in seconds (the four phases split it evenly). */
  duration = 2,
  /** Opacity of the always-present underlay path. */
  ghostOpacity = 0.16,
  /** 0–100 for determinate draw-along-percent. Omit / null for the indeterminate loop. */
  percent,
}: {
  size?: number | string;
  className?: string;
  color?: string;
  strokeWidth?: number;
  duration?: number;
  ghostOpacity?: number;
  percent?: number | null;
}) {
  const pct =
    percent != null && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  const determinate = pct != null;
  return (
    <span
      role="status"
      aria-label={determinate ? `Loading ${Math.round(pct)}%` : "Loading"}
      aria-valuenow={determinate ? Math.round(pct) : undefined}
      className={cn("inline-flex shrink-0", className)}
      style={{ width: size, height: size, color }}
    >
      {/* React 19 hoists + dedupes this by href, so N loaders share one keyframes block. */}
      <style href="cagi-logo-loader" precedence="default">
        {KEYFRAMES}
      </style>
      <svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" aria-hidden>
        {/* Ghost: the full mark, faint, always present (the "unfilled" space). */}
        <path
          d={MARK_PATH}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={ghostOpacity}
        />
        {/* Bright stroke: sweeping head/tail (indeterminate) or drawn-to-percent (determinate). */}
        <path
          d={MARK_PATH}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={determinate ? 1 - pct / 100 : 1}
          style={
            determinate
              ? { transition: "stroke-dashoffset 0.35s ease-out" }
              : { animation: `cagi-logo-loader ${duration}s linear infinite` }
          }
          className={determinate ? undefined : "cagi-logo-loader-stroke"}
        />
      </svg>
    </span>
  );
}
