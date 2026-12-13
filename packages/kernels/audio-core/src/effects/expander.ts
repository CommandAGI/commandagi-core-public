// The expander: under the threshold the sound is lowered, each dB under going `ratio` dB under, up to `rangeDb` (a
// gentle gate: the noise between phrases sinks, a soft note keeps its decay). Over the threshold it changes nothing.
// The level is the compressor's (`dsp/dynamics.ts`, RMS by default); the gain moves in dB.
//
// - attack: seconds for the sound to come back up when it gets louder. release: seconds to sink when it falls.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Ballistics, Detector, fromDb, toDb } from "../dsp/dynamics";
import { choice, num } from "./spec";

export interface ExpanderSpec extends EffectSpec {
  kind: "expander";
  /** dB. Default −40. */
  thresholdDb?: number;
  /** Default 2. */
  ratio?: number;
  /** dB: the most the sound is lowered. Default 40. */
  rangeDb?: number;
  /** Seconds. Defaults 0.002 and 0.1. */
  attack?: number;
  release?: number;
  /** Default "rms". */
  detector?: "peak" | "rms";
}

registerEffect("expander", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const thresholdDb = num(spec.thresholdDb, -40, -100, 0);
  const slope = num(spec.ratio, 2, 1, 20) - 1;
  const range = num(spec.rangeDb, 40, 0, 120);
  const detector = new Detector(choice(spec.detector, ["peak", "rms"] as const, "rms"), fs, 0.03);
  // More reduction comes as the sound falls: the ballistics' "attack" is the expander's release.
  const ballistics = new Ballistics(num(spec.release, 0.1, 0.001, 10), num(spec.attack, 0.002, 0, 2), fs);
  return {
    latency: 0,
    tail: 0,
    process(left, right, frames, _at, key) {
      const kl = key ? key[0] : left;
      const kr = key ? key[1] : right;
      for (let i = 0; i < frames; i++) {
        const under = thresholdDb - toDb(detector.tick(kl[i]!, kr[i]!));
        const cut = ballistics.tick(under > 0 ? -Math.min(under * slope, range) : 0);
        const g = cut === 0 ? 1 : fromDb(cut);
        left[i] = left[i]! * g;
        right[i] = right[i]! * g;
      }
    },
  };
});
