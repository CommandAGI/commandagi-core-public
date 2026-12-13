// Chorus: copies of the sound a few milliseconds late, each a little off pitch because its delay moves. One voice
// becomes several that are never quite together.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { DelayLine } from "../dsp/delay";
import { Lfo } from "./modulation";
import { num } from "./spec";

export interface ChorusSpec extends EffectSpec {
  kind: "chorus";
  /** Copies per channel, 1 to 6. Default 3. */
  voices?: number;
  /** Hz of the delays' movement. Default 0.8. */
  rate?: number;
  /** Seconds the delays move to each side. Default 0.003. */
  depth?: number;
  /** Seconds of the delays' centre. Default 0.018. */
  delay?: number;
  /** 0..1: how different the two channels' movement is. Default 1. */
  spread?: number;
  /** 0 dry .. 1 only the copies. Default 0.5. */
  mix?: number;
}

registerEffect("chorus", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const voices = Math.round(num(spec.voices, 3, 1, 6));
  const rate = num(spec.rate, 0.8, 0.01, 10);
  const centre = num(spec.delay, 0.018, 0.002, 0.1) * fs;
  const depth = Math.min(num(spec.depth, 0.003, 0, 0.02) * fs, centre - 3);
  const spread = num(spec.spread, 1, 0, 1);
  const mix = num(spec.mix, 0.5, 0, 1);
  const lines = [new DelayLine(centre + depth + 4), new DelayLine(centre + depth + 4)];
  // Each voice is a part of a turn from the next, at a slightly different rate, so they never line up again.
  const start = ctx.random();
  const lfos = [0, 1].map((channel) =>
    Array.from({ length: voices }, (_, v) => new Lfo(rate * (1 + 0.11 * v), fs, start + v / voices + channel * spread * 0.25)),
  );
  const level = 1 / Math.sqrt(voices);
  return {
    tail: (centre + depth) / fs,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        lines[0]!.push(left[i]!);
        lines[1]!.push(right[i]!);
        let wetLeft = 0;
        let wetRight = 0;
        for (let v = 0; v < voices; v++) {
          wetLeft += lines[0]!.readAt(centre + 1 + depth * lfos[0]![v]!.tick());
          wetRight += lines[1]!.readAt(centre + 1 + depth * lfos[1]![v]!.tick());
        }
        left[i] = left[i]! * (1 - mix) + wetLeft * level * mix;
        right[i] = right[i]! * (1 - mix) + wetRight * level * mix;
      }
    },
  };
});
