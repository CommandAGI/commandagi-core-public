// Small value/label formatting shared across panels.
import type { ValueQuality } from "./schemas";

export function fmtValue(v: number | null | undefined, units?: string): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  let s: string;
  if (abs >= 1e12) s = (v / 1e12).toFixed(2) + "T";
  else if (abs >= 1e9) s = (v / 1e9).toFixed(2) + "B";
  else if (abs >= 1e6) s = (v / 1e6).toFixed(2) + "M";
  else if (abs >= 1e3) s = (v / 1e3).toFixed(1) + "k";
  else if (abs > 0 && abs < 1) s = v.toFixed(3);
  else s = v.toFixed(1);
  return units ? `${s} ${units}` : s;
}

export function fmtPct(frac: number): string {
  const v = frac * 100;
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(1)}%`;
}

// NOT HERE: `QUALITY_LABEL`, the Title-Case word for each `ValueQuality`. It was a
// `Record<ValueQuality, string>` of English rendered verbatim by `QualityDot`
// (deployments/platform/cloudflare/web-app-worker/.../geo/components/shared.tsx) — and this package has no locale, so it could not be
// translated where it sat. The words are `app.geo.shared.quality.*` now, resolved at that one badge.
//
// They are deliberately NOT the same keys as `app.geo.series.quality.*`, which the series summary
// uses mid-sentence ("… measured"). Standalone label and mid-sentence fragment are different
// grammatical positions, and Spanish and Chinese inflect them differently; one shared table would
// force one of the two to read wrong.

/** Deterministic id generator (avoids Math.random in a couple of UI-only create paths). */
let idSeq = 0;
export function localId(prefix: string): string {
  idSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${idSeq}`;
}
