"use client";

/**
 * A histogram: luma and the three channels as filled areas, log-scaled (a photograph's linear histogram is one spike,
 * and the tails are where clipping shows). Drawn into a 256 × 100 box that the caller sizes.
 */

import type { Surface2D } from "@commandagi/2d-core/image";
import { histogram } from "../photo/surface";

export type HistogramData = ReturnType<typeof histogram>;

export { histogram };

/** The histogram of a surface, or null when it has nothing opaque. */
export function measure(surface: Surface2D | null): HistogramData | null {
  if (!surface) return null;
  const h = histogram(surface);
  return h.count ? h : null;
}

function area(bins: Uint32Array): string {
  let max = 0;
  for (const v of bins) max = Math.max(max, v);
  const k = max > 0 ? 1 / Math.log1p(max) : 0;
  let d = "M0,100";
  bins.forEach((v, i) => (d += ` L${i},${(100 - Math.log1p(v) * k * 96).toFixed(1)}`));
  return `${d} L255,100 Z`;
}

/** `channel`: draw one channel only (a curve or levels of R, G or B); absent: luma under the three channels. */
export function Histogram({ data, channel, className, label }: { data: HistogramData | null; channel?: "r" | "g" | "b"; className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 255 100" preserveAspectRatio="none" className={className} role="img" aria-label={label} data-histogram="">
      {data && (channel ? (
        <path d={area(data[channel])} fill={CHANNEL_COLOR[channel]} fillOpacity="0.35" />
      ) : (
        <>
          <path d={area(data.luma)} className="fill-text-soft/25" />
          <path d={area(data.r)} fill={CHANNEL_COLOR.r} fillOpacity="0.2" />
          <path d={area(data.g)} fill={CHANNEL_COLOR.g} fillOpacity="0.2" />
          <path d={area(data.b)} fill={CHANNEL_COLOR.b} fillOpacity="0.2" />
        </>
      ))}
    </svg>
  );
}

/** A channel is drawn in its own colour in either theme: data, like a chart's series, not chrome. */
export const CHANNEL_COLOR = { r: "#e5484d", g: "#30a46c", b: "#3e7bfa" } as const;
