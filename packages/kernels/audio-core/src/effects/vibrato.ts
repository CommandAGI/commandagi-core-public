// Vibrato: the pitch moves with a slow wave. The sound is read from a delay whose length moves: while the delay
// shortens the pitch is up, while it lengthens the pitch is down.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { DelayLine } from "../dsp/delay";
import { Lfo } from "./modulation";
import { num } from "./spec";

export interface VibratoSpec extends EffectSpec {
  kind: "vibrato";
  /** Hz. Default 5.5. */
  rate?: number;
  /** Cents the pitch moves to each side. Default 20. */
  depthCents?: number;
}

registerEffect("vibrato", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const rate = num(spec.rate, 5.5, 0.05, 20);
  const cents = num(spec.depthCents, 20, 0, 200);
  // A delay d(t) = D + A sin(2π f t) plays at the speed 1 − d'(t): the most is A 2π f.
  const swing = ((2 ** (cents / 1200) - 1) / (2 * Math.PI * rate)) * fs;
  const centre = Math.ceil(swing) + 3;
  const lines = [new DelayLine(2 * centre), new DelayLine(2 * centre)];
  const lfo = new Lfo(rate, fs);
  return {
    tail: centre / fs,
    latency: centre,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const delay = centre + 1 + swing * lfo.tick();
        lines[0]!.push(left[i]!);
        lines[1]!.push(right[i]!);
        left[i] = lines[0]!.readAt(delay);
        right[i] = lines[1]!.readAt(delay);
      }
    },
  };
});
