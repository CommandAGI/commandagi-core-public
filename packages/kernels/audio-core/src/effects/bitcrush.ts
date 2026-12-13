// The bit crusher: fewer levels and fewer samples. Each sample is rounded to one of 2^bits levels across full scale
// (a mid-tread step, so silence stays silence), and the sound is held for whole periods of `rateHz` (sample and hold,
// with no filter before it): a tone above half of `rateHz` folds back as a tone that is not its harmonic. Both are
// the point of the effect.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { num } from "./spec";

export interface BitcrushSpec extends EffectSpec {
  kind: "bitcrush";
  /** Levels are 2^bits across −1..1. Default 8. */
  bits?: number;
  /** Hz at which a new sample is taken and held. Default 12000; the sample rate or more takes every sample. */
  rateHz?: number;
  /** 0 dry .. 1 crushed. Default 1. */
  mix?: number;
}

registerEffect("bitcrush", (spec, ctx): Effect => {
  const bits = Math.round(num(spec.bits, 8, 1, 24));
  const steps = 2 ** (bits - 1);
  const step = Math.min(1, num(spec.rateHz, 12000, 100, 192000) / ctx.sampleRate);
  const mix = num(spec.mix, 1, 0, 1);
  // The phase of the hold, in periods of `rateHz`: a new sample is taken where it passes 1.
  let phase = 1;
  let heldLeft = 0;
  let heldRight = 0;
  return {
    // A held sample lasts one period of `rateHz` after the sound.
    tail: step < 1 ? Math.ceil(1 / step) / ctx.sampleRate : 0,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const l = left[i]!, r = right[i]!;
        phase += step;
        if (phase >= 1) {
          phase -= 1;
          heldLeft = Math.round(l * steps) / steps;
          heldRight = Math.round(r * steps) / steps;
        }
        left[i] = l * (1 - mix) + heldLeft * mix;
        right[i] = r * (1 - mix) + heldRight * mix;
      }
    },
  };
});
