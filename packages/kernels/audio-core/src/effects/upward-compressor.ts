// The upward compressor: under the threshold the sound is raised toward it, each dB under coming out 1/ratio dB
// under (a quiet tail, a breath, a room's decay brought up), never by more than `maxGainDb`. Over the threshold it
// changes nothing. The level is the compressor's (`dsp/dynamics.ts`, RMS by default); the gain moves in dB.
//
// - attack: seconds for the lift to fall when the sound gets louder (fast, so a hit after a quiet span is not
//   blown up). release: seconds for the lift to grow in a quiet span.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Ballistics, Detector, fromDb, toDb } from "../dsp/dynamics";
import { choice, num } from "./spec";

export interface UpwardCompressorSpec extends EffectSpec {
  kind: "upwardCompressor";
  /** dB. Default −30. */
  thresholdDb?: number;
  /** Default 2. */
  ratio?: number;
  /** dB: the most the sound is raised. Default 12. */
  maxGainDb?: number;
  /** Seconds. Defaults 0.005 and 0.2. */
  attack?: number;
  release?: number;
  /** Default "rms". */
  detector?: "peak" | "rms";
}

registerEffect("upwardCompressor", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const thresholdDb = num(spec.thresholdDb, -30, -100, 0);
  const slope = 1 - 1 / num(spec.ratio, 2, 1, 20);
  const most = num(spec.maxGainDb, 12, 0, 40);
  const detector = new Detector(choice(spec.detector, ["peak", "rms"] as const, "rms"), fs, 0.03);
  // The lift is followed as a negative number: more lift is "more reduction" to the ballistics, so it moves at
  // `release`, and less lift at `attack`.
  const ballistics = new Ballistics(num(spec.release, 0.2, 0.001, 10), num(spec.attack, 0.005, 0, 2), fs);
  return {
    latency: 0,
    tail: 0,
    process(left, right, frames, _at, key) {
      const kl = key ? key[0] : left;
      const kr = key ? key[1] : right;
      for (let i = 0; i < frames; i++) {
        const level = detector.tick(kl[i]!, kr[i]!);
        // Silence is not lifted: a level of nothing has no "under".
        const under = level > 0 ? thresholdDb - toDb(level) : 0;
        const lift = -ballistics.tick(under > 0 ? -Math.min(under * slope, most) : 0);
        const g = lift === 0 ? 1 : fromDb(lift);
        left[i] = left[i]! * g;
        right[i] = right[i]! * g;
      }
    },
  };
});
