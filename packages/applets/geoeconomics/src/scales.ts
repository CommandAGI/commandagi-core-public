// SCALES + LEGENDS — the quantitative color/size mapping shared by every renderer. A layer's `scale`
// (kind + domain + color ramp) is FILE data, so colors live in the `.geolayer.tsx` file the user edits, never
// hardcoded in a component. This module turns (value, scale, values[]) → a color, and produces the
// legend model (ticks + swatches + the value-quality note) every legend must show.

import { formatCssRgba, parseCssColor } from "@commandagi/2d-core/color";

import type { LayerScale } from "./schemas";
import type { ValueQuality } from "./schemas";

export interface ResolvedScale {
  kind: LayerScale["kind"];
  domain: [number, number];
  /** Quantile break values (for quantile scales). */
  breaks: number[];
  ramp: { t: number; color: string }[];
  color(value: number): string;
  /** Normalized position [0,1] of a value within the domain. */
  norm(value: number): number;
}

/** Build a runnable scale from a layer's scale config + the actual values present. */
export function resolveScale(cfg: LayerScale, values: number[]): ResolvedScale {
  const finite = values.filter((v) => Number.isFinite(v));
  const min = cfg.domain?.[0] ?? (finite.length ? Math.min(...finite) : 0);
  const max = cfg.domain?.[1] ?? (finite.length ? Math.max(...finite) : 1);
  const domain: [number, number] = [min, max === min ? min + 1 : max];
  const ramp = cfg.ramp.length ? [...cfg.ramp].sort((a, b) => a.t - b.t) : DEFAULT_RAMP;

  const sorted = [...finite].sort((a, b) => a - b);
  const breaks = cfg.kind === "quantile" ? quantileBreaks(sorted, 5) : [];

  const norm = (value: number): number => {
    switch (cfg.kind) {
      case "log": {
        const lo = Math.log(Math.max(domain[0], 1e-9));
        const hi = Math.log(Math.max(domain[1], 1e-9));
        return clamp01((Math.log(Math.max(value, 1e-9)) - lo) / (hi - lo || 1));
      }
      case "quantile": {
        if (!breaks.length) return 0.5;
        let i = 0;
        while (i < breaks.length && value > breaks[i]!) i++;
        return breaks.length ? i / breaks.length : 0.5;
      }
      case "diverging": {
        // 0 maps to the ramp midpoint; symmetric around the larger magnitude endpoint.
        const m = Math.max(Math.abs(domain[0]), Math.abs(domain[1])) || 1;
        return clamp01(0.5 + value / (2 * m));
      }
      case "linear":
      default:
        return clamp01((value - domain[0]) / (domain[1] - domain[0] || 1));
    }
  };

  return { kind: cfg.kind, domain, breaks, ramp, norm, color: (v) => rampColor(norm(v), ramp) };
}

/** A neutral monochrome default ramp (respects the monochrome design; a layer can override it). */
export const DEFAULT_RAMP: { t: number; color: string }[] = [
  { t: 0, color: "#e8e8ea" },
  { t: 0.5, color: "#8a8a90" },
  { t: 1, color: "#1a1a1e" },
];

/** Diverging loss↔gain ramp for difference/impact maps — uses status semantics (red loss ↔ green gain),
 *  the design's sanctioned colorful exception. */
export const DIVERGING_RAMP: { t: number; color: string }[] = [
  { t: 0, color: "#c0392b" },
  { t: 0.5, color: "#ececec" },
  { t: 1, color: "#2e7d5b" },
];

export function rampColor(t: number, ramp: { t: number; color: string }[]): string {
  const x = clamp01(t);
  if (x <= ramp[0]!.t) return ramp[0]!.color;
  if (x >= ramp[ramp.length - 1]!.t) return ramp[ramp.length - 1]!.color;
  for (let i = 1; i < ramp.length; i++) {
    if (x <= ramp[i]!.t) {
      const a = ramp[i - 1]!;
      const b = ramp[i]!;
      const f = (x - a.t) / (b.t - a.t || 1);
      return lerpHex(a.color, b.color, f);
    }
  }
  return ramp[ramp.length - 1]!.color;
}

export interface LegendModel {
  swatches: { color: string; label: string }[];
  units: string;
  quality: ValueQuality | "mixed";
  domain: [number, number];
}

export function buildLegend(
  scale: ResolvedScale,
  units: string,
  quality: ValueQuality | "mixed",
): LegendModel {
  const n = 5;
  const swatches = Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    const value = scale.domain[0] + t * (scale.domain[1] - scale.domain[0]);
    return { color: rampColor(t, scale.ramp), label: formatTick(value) };
  });
  return { swatches, units, quality, domain: scale.domain };
}

// ── helpers ──
function quantileBreaks(sorted: number[], n: number): number[] {
  if (sorted.length < 2) return [];
  const breaks: number[] = [];
  for (let i = 1; i < n; i++) {
    const pos = (i / n) * (sorted.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    breaks.push(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo));
  }
  return breaks;
}

/** Interpolate between two ramp stops. Parsing is the 2D substrate's; the copy that lived here read only
 *  hex, so a stop written as `rgb()` or a colour name became `NaN` on every channel — which CSS then
 *  discards, leaving the choropleth painted in whatever colour happened to be set last. A stop is FILE
 *  data and `colorStopSchema` types it as a bare string, so an unreadable one means a bad `.geolayer.tsx` file:
 *  it throws, naming the string, instead of shading a whole map in a colour nobody chose. */
function lerpHex(a: string, b: string, f: number): string {
  const ca = parseCssColor(a);
  const cb = parseCssColor(b);
  if (!ca) throw new Error(`Unreadable ramp stop color: ${JSON.stringify(a)}`);
  if (!cb) throw new Error(`Unreadable ramp stop color: ${JSON.stringify(b)}`);
  return formatCssRgba([
    ca[0] + (cb[0] - ca[0]) * f,
    ca[1] + (cb[1] - ca[1]) * f,
    ca[2] + (cb[2] - ca[2]) * f,
    ca[3] + (cb[3] - ca[3]) * f,
  ]);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function formatTick(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e12) return (v / 1e12).toFixed(1) + "T";
  if (abs >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (abs >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (abs >= 1e3) return (v / 1e3).toFixed(1) + "k";
  if (abs < 1 && abs > 0) return v.toFixed(2);
  return v.toFixed(0);
}
