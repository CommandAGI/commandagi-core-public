// Flanger: the sound added to a copy of itself a millisecond or so late. The sum has notches at even spacings (a
// comb), and the notches sweep as the delay moves. Feedback makes them sharper.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { DelayLine } from "../dsp/delay";
import { feedbackTail, Lfo } from "./modulation";
import { num } from "./spec";

export interface FlangerSpec extends EffectSpec {
  kind: "flanger";
  /** Hz of the sweep. Default 0.25. */
  rate?: number;
  /** Seconds: the shortest delay. Default 0.0005. */
  delay?: number;
  /** Seconds the delay sweeps above the shortest. Default 0.004. */
  depth?: number;
  /** −0.95..0.95: how much of the delayed sound goes back into the delay. Default 0.5. */
  feedback?: number;
  /** Degrees the right channel's sweep is ahead of the left's. Default 90. */
  stereoPhase?: number;
  /** 0 dry .. 1 only the delayed sound. Default 0.5 (the deepest notches). */
  mix?: number;
}

registerEffect("flanger", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const rate = num(spec.rate, 0.25, 0.01, 10);
  const shortest = num(spec.delay, 0.0005, 0, 0.02) * fs + 2;
  const depth = num(spec.depth, 0.004, 0, 0.02) * fs;
  const feedback = num(spec.feedback, 0.5, -0.95, 0.95);
  const mix = num(spec.mix, 0.5, 0, 1);
  const lines = [new DelayLine(shortest + depth + 4), new DelayLine(shortest + depth + 4)];
  const lfos = [new Lfo(rate, fs, 0), new Lfo(rate, fs, num(spec.stereoPhase, 90, -360, 360) / 360)];
  const channel = (c: number, x: number) => {
    const wet = lines[c]!.readAt(shortest + depth * (0.5 + 0.5 * lfos[c]!.tick()));
    const into = x + feedback * wet;
    lines[c]!.push(Math.abs(into) < 1e-30 ? 0 : into);
    return x * (1 - mix) + wet * mix;
  };
  return {
    tail: feedbackTail((shortest + depth) / fs, feedback),
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        left[i] = channel(0, left[i]!);
        right[i] = channel(1, right[i]!);
      }
    },
  };
});
