// The frequency shifter: every partial moves by the same number of Hz (not the same interval), so harmonics stop
// being harmonic. Single sideband: the sound is made analytic by a Hilbert pair (`dsp/hilbert.ts`) and turned by a
// complex sine, so only f + hz comes out, where a ring modulator gives f − hz too. A negative `hz` moves down; a
// partial moved under 0 Hz comes back as its mirror.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Hilbert } from "../dsp/hilbert";
import { num } from "./spec";

export interface FrequencyShiftSpec extends EffectSpec {
  kind: "frequencyShift";
  /** Hz every partial moves; negative moves down. Default 100. */
  hz?: number;
  /** 0 dry .. 1 shifted. Default 1. Between, the two beat. */
  mix?: number;
}

registerEffect("frequencyShift", (spec, ctx): Effect => {
  const hz = num(spec.hz, 100, -5000, 5000);
  const mix = num(spec.mix, 1, 0, 1);
  const pairs = [new Hilbert(), new Hilbert()];
  let turn = 0;
  return {
    // The slowest pole of the pair is at 0.99875 a sample: 60 dB in 5530 samples at any rate near 48 kHz.
    tail: 5600 / ctx.sampleRate,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const w = 2 * Math.PI * turn;
        const c = Math.cos(w), s = Math.sin(w);
        turn += hz / ctx.sampleRate;
        turn -= Math.floor(turn);
        const pl = pairs[0]!, pr = pairs[1]!;
        pl.tick(left[i]!);
        pr.tick(right[i]!);
        left[i] = left[i]! * (1 - mix) + (pl.re * c + pl.im * s) * mix;
        right[i] = right[i]! * (1 - mix) + (pr.re * c + pr.im * s) * mix;
      }
      pairs[0]!.flush();
      pairs[1]!.flush();
    },
  };
});
