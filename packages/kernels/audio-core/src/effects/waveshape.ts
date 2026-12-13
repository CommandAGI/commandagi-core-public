// The wave shaper: a transfer curve drawn as points `[in, out]`, read between them by a monotone cubic
// (Fritsch–Carlson: no overshoot between points, so a curve drawn rising never dips). Outside the first and last
// point the curve holds their values. The curve is moved so that 0 in gives 0 out (an asymmetric curve then adds
// even harmonics and no step at silence), and runs at `oversample` times the rate like `saturate`.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { Oversampler } from "../dsp/oversample";
import { Hold } from "./compressor";
import { num } from "./spec";

export interface WaveshapeSpec extends EffectSpec {
  kind: "waveshape";
  /** Points `[in, out]`; at least two. Default a soft S: (−1, −0.8), (−0.3, −0.45), (0, 0), (0.3, 0.45), (1, 0.8). */
  curve?: readonly (readonly [number, number])[];
  /** dB into the curve. Default 0. */
  driveDb?: number;
  /** dB after the curve. Default 0. */
  outputDb?: number;
  /** 1, 2, 4 or 8. Default 4. */
  oversample?: number;
  /** 0 dry .. 1 shaped. Default 1. */
  mix?: number;
}

const SOFT_S: readonly (readonly [number, number])[] = [[-1, -0.8], [-0.3, -0.45], [0, 0], [0.3, 0.45], [1, 0.8]];

/** The curve through the points as a function (monotone cubic Hermite). */
export function transferCurve(points: readonly (readonly [number, number])[]): (x: number) => number {
  const sorted = points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).slice().sort((a, b) => a[0] - b[0]);
  const xs: number[] = [], ys: number[] = [];
  for (const [x, y] of sorted) {
    if (xs.length && x === xs[xs.length - 1]) continue;
    xs.push(x);
    ys.push(y);
  }
  const n = xs.length;
  if (n < 2) return (x) => x;
  const d = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!);
  const m = new Float64Array(n);
  m[0] = d[0]!;
  m[n - 1] = d[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / d[i]!, b = m[i + 1]! / d[i]!;
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * d[i]!;
      m[i + 1] = t * b * d[i]!;
    }
  }
  return (x) => {
    if (!(x > xs[0]!)) return ys[0]!;
    if (x >= xs[n - 1]!) return ys[n - 1]!;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid]! <= x) lo = mid;
      else hi = mid;
    }
    const h = xs[lo + 1]! - xs[lo]!;
    const t = (x - xs[lo]!) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[lo]! + (t3 - 2 * t2 + t) * h * m[lo]! + (-2 * t3 + 3 * t2) * ys[lo + 1]! + (t3 - t2) * h * m[lo + 1]!;
  };
}

registerEffect("waveshape", (spec, ctx): Effect => {
  const points = Array.isArray(spec.curve) && spec.curve.length >= 2 ? (spec.curve as [number, number][]) : SOFT_S;
  const shape = transferCurve(points);
  const zero = shape(0);
  const drive = fromDb(num(spec.driveDb, 0, -24, 48));
  const output = fromDb(num(spec.outputDb, 0, -48, 24));
  const mix = num(spec.mix, 1, 0, 1);
  const factor = [1, 2, 4, 8].includes(spec.oversample as number) ? (spec.oversample as number) : 4;
  const shaped = (x: number) => (shape(x * drive) - zero) * output;
  const over = [new Oversampler(factor), new Oversampler(factor)];
  const latency = over[0]!.latency;
  const dry = new Hold(latency);
  return {
    tail: latency / ctx.sampleRate,
    latency,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        dry.tick(left[i]!, right[i]!);
        left[i] = dry.outLeft * (1 - mix) + over[0]!.process(left[i]!, shaped) * mix;
        right[i] = dry.outRight * (1 - mix) + over[1]!.process(right[i]!, shaped) * mix;
      }
    },
  };
});
