// Phaser: the sound added to a copy of itself that went through a chain of all-pass filters. Where the chain has
// turned the phase half a turn the two cancel: a few notches, not evenly spaced, that sweep as the filters move.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { feedbackTail, Lfo } from "./modulation";
import { num } from "./spec";

export interface PhaserSpec extends EffectSpec {
  kind: "phaser";
  /** Hz of the sweep. Default 0.4. */
  rate?: number;
  /** All-pass filters in the chain, 2 to 12; every two make one notch. Default 6. */
  stages?: number;
  /** The sweep's lowest and highest frequency. Defaults 300 and 3000 Hz. */
  minHz?: number;
  maxHz?: number;
  /** −0.95..0.95. Default 0.5. */
  feedback?: number;
  /** Degrees the right channel's sweep is ahead of the left's. Default 90. */
  stereoPhase?: number;
  /** 0 dry .. 1 only the filtered sound. Default 0.5 (the deepest notches). */
  mix?: number;
}

registerEffect("phaser", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const rate = num(spec.rate, 0.4, 0.01, 10);
  const stages = Math.round(num(spec.stages, 6, 2, 12));
  const minHz = num(spec.minHz, 300, 20, 0.4 * fs);
  const maxHz = Math.max(minHz, num(spec.maxHz, 3000, 20, 0.45 * fs));
  const feedback = num(spec.feedback, 0.5, -0.95, 0.95);
  const mix = num(spec.mix, 0.5, 0, 1);
  const lfos = [new Lfo(rate, fs, 0), new Lfo(rate, fs, num(spec.stereoPhase, 90, -360, 360) / 360)];
  // Per channel: each stage's last input and output, and the chain's last output for the feedback.
  const x1 = [new Float64Array(stages), new Float64Array(stages)];
  const y1 = [new Float64Array(stages), new Float64Array(stages)];
  const last = [0, 0];
  const channel = (c: number, x: number) => {
    const hz = minHz * (maxHz / minHz) ** (0.5 + 0.5 * lfos[c]!.tick());
    const t = Math.tan((Math.PI * hz) / fs);
    const a = (t - 1) / (t + 1);
    let v = x + feedback * last[c]!;
    const px = x1[c]!;
    const py = y1[c]!;
    for (let s = 0; s < stages; s++) {
      const y = a * v + px[s]! - a * py[s]!;
      px[s] = v;
      py[s] = Math.abs(y) < 1e-30 ? 0 : y;
      v = y;
    }
    last[c] = v;
    return x * (1 - mix) + v * mix;
  };
  return {
    tail: feedbackTail(stages / (2 * Math.PI * minHz), feedback),
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        left[i] = channel(0, left[i]!);
        right[i] = channel(1, right[i]!);
      }
    },
  };
});
