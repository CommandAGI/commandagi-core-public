import * as React from "react";

/**
 * Global SVG filter behind the `.select-halo` utility (tokens.css) — the silhouette-following
 * selected state. Instead of a rounded-2xl ring, a selected thumbnail gets a semi-transparent
 * "sticker" traced from its OWN alpha mask, inflated by a few px of padding with rounded edges:
 * a squircle plate glows as a squircle, the manila folder as a folder, an app/connection mark as
 * its signature shape.
 *
 * Pipeline: dilate the source alpha (the padding) → blur (rounds the inflated corners) → alpha
 * threshold (re-solidifies the edge so it reads as a shape, not a shadow) → flood the accent at
 * low opacity → composite under the source. The flood is themed via CSS (`.select-halo-flood`
 * sets `flood-color: var(--accent)`), with a neutral attribute fallback for engines that don't
 * style filter primitives.
 *
 * Mount ONCE near the app root (it renders a 0×0 svg); then `className="select-halo"` on any
 * element selects it. Radius/blur are user-space px, so apply the class to the thumbnail wrapper
 * (HTML), not inside a scaled svg viewBox.
 */
export function SelectionHaloDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
      <defs>
        <filter
          id="cagi-select-halo"
          x="-25%"
          y="-25%"
          width="150%"
          height="150%"
          colorInterpolationFilters="sRGB"
        >
          <feMorphology in="SourceAlpha" operator="dilate" radius="3" />
          <feGaussianBlur stdDeviation="2.2" />
          <feComponentTransfer result="halo-mask">
            <feFuncA type="linear" slope="16" intercept="-1.6" />
          </feComponentTransfer>
          <feFlood floodColor="#8a8a8a" floodOpacity="0.32" className="select-halo-flood" />
          <feComposite in2="halo-mask" operator="in" />
          <feMerge>
            <feMergeNode />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
    </svg>
  );
}
