// HOW A PLANNING MODEL SAYS ITS UNCERTAINTY: draws of its uncertain parameters, and the quantiles of what follows.
//
// A planning model's parameter bounds (`<parameter min max>` in its `.geomodel.tsx`) are the range it is unsure over,
// and its value (the manifest's default, or a parameter set's) is the most likely one. Each draw takes every uncertain
// parameter from the triangular distribution on (min, value, max); the model computes its numbers once per draw; a row
// reports the median as `scenario` and the 10th and 90th percentiles as `low` and `high`. The draws come from the
// run's seed, so a run with the same seed gives the same numbers.
//
// Pure: no files, no clock.

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One draw from the triangular distribution on [min, max] with its mode at `mode` (held inside the bounds). */
export function triangular(u: number, min: number, mode: number, max: number): number {
  if (!(max > min)) return mode;
  const c = Math.min(max, Math.max(min, mode));
  const f = (c - min) / (max - min);
  return u < f ? min + Math.sqrt(u * (max - min) * (c - min)) : max - Math.sqrt((1 - u) * (max - min) * (max - c));
}

export interface Bounds {
  min: number;
  max: number;
}

/**
 * `n` draws of the parameters: each name in `uncertain` drawn on its bounds around its value, every other parameter as
 * given. The first draw is the parameters themselves, so a run of one draw is the point estimate.
 */
export function drawParams(
  params: Readonly<Record<string, number>>,
  bounds: Readonly<Record<string, Bounds>>,
  uncertain: readonly string[],
  n: number,
  seed: number,
): Record<string, number>[] {
  const rng = mulberry32(seed);
  const out: Record<string, number>[] = [{ ...params }];
  for (let i = 1; i < n; i++) {
    const d: Record<string, number> = { ...params };
    for (const k of uncertain) {
      const b = bounds[k];
      const v = params[k];
      if (!b || v === undefined) continue;
      d[k] = triangular(rng(), b.min, v, b.max);
    }
    out.push(d);
  }
  return out;
}

/** The q-quantile (0..1) of a sample, linearly interpolated. */
export function quantile(xs: readonly number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const at = (s.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
}

export interface Spread {
  p10: number;
  p50: number;
  p90: number;
}

export function spread(xs: readonly number[]): Spread {
  return { p10: quantile(xs, 0.1), p50: quantile(xs, 0.5), p90: quantile(xs, 0.9) };
}
