// Loudness match: a gain that brings the sound to `target` LUFS, measured as BS.1770 measures it (K-weighting, the
// channels' powers added) over the last `window` seconds. The window moves in steps of 100 ms; the gain moves to what
// the window asks for with a time constant of `smooth` seconds, in dB, and never past ±`maxGainDb`. A window under −70 LUFS
// (the standard's absolute gate) leaves the gain where it is, so silence is not pulled up. The gain follows what was
// heard, so a sound that jumps in level is at the gain it had for a moment: it is a leveller, not a limiter.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { kWeighting } from "./loudness";
import { num, onePole } from "./spec";

export interface LoudnessMatchSpec extends EffectSpec {
  kind: "loudnessMatch";
  /** LUFS. Default −16. */
  target?: number;
  /** Seconds measured. Default 3 (the short-term loudness). */
  window?: number;
  /** dB: the most the gain moves either way. Default 24. */
  maxGainDb?: number;
  /** Seconds for the gain to cover 63% of a change. Default 0.5. */
  smooth?: number;
}

registerEffect("loudnessMatch", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const target = num(spec.target, -16, -60, 0);
  const steps = Math.max(1, Math.round(num(spec.window, 3, 0.4, 30) / 0.1));
  const most = num(spec.maxGainDb, 24, 0, 40);
  const coef = onePole(num(spec.smooth, 0.5, 0.01, 10), fs);
  const step = Math.round(0.1 * fs);
  const [shelf, high] = kWeighting(fs);
  const state = [new Float64Array(4), new Float64Array(4)];
  const weigh = (c: number, x: number) => {
    const s = state[c]!;
    const w = x - shelf.a1 * s[0]! - shelf.a2 * s[1]!;
    const y = shelf.b0 * w + shelf.b1 * s[0]! + shelf.b2 * s[1]!;
    s[1] = s[0]!;
    s[0] = w;
    const v = y - high.a1 * s[2]! - high.a2 * s[3]!;
    const z = high.b0 * v + high.b1 * s[2]! + high.b2 * s[3]!;
    s[3] = s[2]!;
    s[2] = v;
    return z * z;
  };
  const powers = new Float64Array(steps);
  let filled = 0;
  let next = 0;
  let sum = 0;
  let count = 0;
  let wantDb = 0;
  let gainDb = 0;
  return {
    latency: 0,
    tail: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const l = left[i]!, r = right[i]!;
        sum += weigh(0, l) + weigh(1, r);
        if (++count === step) {
          powers[next] = sum / step;
          next = (next + 1) % steps;
          filled = Math.min(steps, filled + 1);
          sum = 0;
          count = 0;
          let p = 0;
          for (let k = 0; k < filled; k++) p += powers[k]!;
          p /= filled;
          const lufs = p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity;
          if (lufs > -70) wantDb = Math.max(-most, Math.min(most, target - lufs));
        }
        gainDb = wantDb + coef * (gainDb - wantDb);
        const g = 10 ** (gainDb / 20);
        left[i] = l * g;
        right[i] = r * g;
      }
      for (const s of state) for (let k = 0; k < 4; k++) if (Math.abs(s[k]!) < 1e-30) s[k] = 0;
    },
  };
});
