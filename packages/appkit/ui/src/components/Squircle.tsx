"use client";
import * as React from "react";
import { cn } from "../cn";

/**
 * A real superellipse "squircle" container (not a rounded rectangle). Measures itself and applies
 * an SVG superellipse mask so the corners are smooth on every browser. Used for the visual
 * (screen/camera) views and feed thumbnails.
 */
// n is the superellipse exponent: n=2 is a plain circular-corner rounded rect; higher n bulges the
// corner into the classic "squircle". We keep just a whisper of squircle (n≈2.5) so corners read as
// near-rounded-rects — the smoothing is barely perceptible, symmetric on both axes, by design.
function squirclePath(w: number, h: number, r: number, n = 2.5): string {
  const k = Math.min(r, w / 2, h / 2);
  const SEG = 16;
  // A quarter superellipse from axis A to axis B, sampled as points (cx,cy is the corner center).
  const quarter = (cx: number, cy: number, sx: number, sy: number) => {
    const pts: string[] = [];
    for (let i = 0; i <= SEG; i++) {
      const t = (i / SEG) * (Math.PI / 2);
      const x = cx + sx * k * Math.cos(t) ** (2 / n);
      const y = cy + sy * k * Math.sin(t) ** (2 / n);
      pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
    }
    return pts;
  };
  const tr = quarter(w - k, k, 1, -1); // top-right (from right edge up to top edge)
  const tl = quarter(k, k, -1, -1); // top-left
  const bl = quarter(k, h - k, -1, 1); // bottom-left
  const br = quarter(w - k, h - k, 1, 1); // bottom-right
  // Order: top edge → TR → right edge → BR → bottom → BL → left → TL → close
  const ring = [
    ...tr.slice().reverse(), // start at top edge near TR going to right edge
    ...br, // right edge → bottom
    ...bl.slice().reverse(), // bottom → left edge
    ...tl, // left edge → top
  ];
  return `M${ring.join(" L")} Z`;
}

export function Squircle({
  radius = 10,
  className,
  children,
  style,
  as: Tag = "div",
  innerRef,
  outline = false,
  outlineColor,
  outlineWidth,
  ...rest
}: React.HTMLAttributes<HTMLElement> & {
  radius?: number;
  /** Render as a different element (e.g. "button") while keeping the superellipse mask. */
  as?: "div" | "button" | "figure";
  /** Observe the masked element (e.g. to measure its rendered size). The component keeps its own ref. */
  innerRef?: React.Ref<HTMLElement>;
  /**
   * Draw a gentle 1px hairline that *follows the superellipse* (a stroked copy of the same path,
   * inset so it stays crisp inside the mask). Same weight/colour as the app header's bottom divider
   * (`var(--line)`). In the rounded-2xl fallback (or before first measure) it's an inset box-shadow
   * that follows the border-radius instead, so the edge reads consistently in either squircle mode.
   * A plain CSS `border`/`ring` on a masked squircle gets its corners clipped — always use this.
   */
  outline?: boolean;
  /** Outline colour override (default `var(--line)`) — e.g. `var(--accent)` for a selection state. */
  outlineColor?: string;
  /** Outline stroke width override (default hairline). */
  outlineWidth?: number;
}) {
  const ref = React.useRef<HTMLElement>(null);
  React.useImperativeHandle(innerRef, () => ref.current as HTMLElement, []);
  const [size, setSize] = React.useState({ w: 0, h: 0 });

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const mask =
    size.w > 0 && size.h > 0
      ? `url("data:image/svg+xml,${encodeURIComponent(
          `<svg xmlns='http://www.w3.org/2000/svg' width='${size.w}' height='${size.h}' viewBox='0 0 ${size.w} ${size.h}'><path d='${squirclePath(
            size.w,
            size.h,
            radius,
          )}' fill='black'/></svg>`,
        )}")`
      : undefined;

  // When masked, the outline is a stroked copy of the superellipse, inset so the full stroke stays
  // inside the mask (an edge-centred stroke would lose its outer half to the mask). When there's no
  // mask (rounded-2xl fallback / pre-measure), an inset box-shadow follows the border-radius.
  const strokeW = outlineWidth ?? 0.75;
  const strokeColor = outlineColor ?? "var(--line)";
  const inset = Math.max(1, Math.ceil(strokeW / 2) + 0.5);
  const outlinePath =
    outline && mask && size.w > inset * 2 && size.h > inset * 2
      ? squirclePath(size.w - inset * 2, size.h - inset * 2, radius)
      : undefined;

  return (
    <Tag
      ref={ref as React.Ref<HTMLDivElement & HTMLButtonElement>}
      className={cn("relative", className)}
      style={{
        ...style,
        WebkitMaskImage: mask,
        maskImage: mask,
        WebkitMaskSize: "100% 100%",
        maskSize: "100% 100%",
        WebkitMaskRepeat: "no-repeat",
        maskRepeat: "no-repeat",
        // Fall back to a rounded rect until measured (avoids a hard-cornered flash).
        borderRadius: mask ? undefined : radius,
        // Rounded-rect / pre-measure outline: an inset hairline that follows the border-radius.
        boxShadow:
          outline && !mask
            ? `inset 0 0 0 ${Math.max(1, strokeW)}px ${strokeColor}`
            : style?.boxShadow,
      }}
      {...rest}
    >
      {children}
      {outlinePath && (
        <svg
          aria-hidden
          width={size.w}
          height={size.h}
          viewBox={`0 0 ${size.w} ${size.h}`}
          className="pointer-events-none absolute inset-0"
        >
          {/* Default 0.75, not 1: an SVG stroke is centred on the path and antialiases across two pixel
              rows, so a nominal 1px reads heavier than the crisp 1px CSS `border-r` on the nav rail.
              0.75 lands the hairline at the same visual weight as that sidebar edge. */}
          <path
            d={outlinePath}
            transform={`translate(${inset},${inset})`}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeW}
            shapeRendering="geometricPrecision"
          />
        </svg>
      )}
    </Tag>
  );
}
