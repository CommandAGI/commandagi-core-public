// The pitch corrector: a monophonic line pulled to the nearest note of a scale. The fundamental is tracked (YIN)
// and the line is moved by PSOLA (`dsp/pitch-shift.ts`), grain by grain, by the correction it needs.
//
// - speed: seconds for the correction to cover 95% of the way to the note; 0 is a hard tune (the step itself).
// - humanize: the share of the line's own movement around its note (vibrato, a scoop) that is kept: the note is
//   read from the pitch's mean over 150 ms, and only that mean is corrected.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { KEYS, Psola, SCALE_NAMES, scaleOf, type ScaleName } from "../dsp/pitch-shift";
import { DryDelay } from "./pitch-shift";
import { choice, num } from "./spec";

export interface AutotuneSpec extends EffectSpec {
  kind: "autotune";
  /** Default "C". */
  key?: (typeof KEYS)[number];
  /** Default "chromatic": every semitone is a note. */
  scale?: ScaleName;
  /** Seconds to 95% of the correction; 0 at once. Default 0.05. */
  speed?: number;
  /** 0..1 of the line's own movement kept. Default 0. */
  humanize?: number;
  /** 0 dry .. 1 only the corrected line. Default 1. */
  mix?: number;
}

registerEffect("autotune", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const scale = scaleOf(KEYS.indexOf(choice(spec.key, KEYS, "C")), choice(spec.scale, SCALE_NAMES, "chromatic"));
  const speed = num(spec.speed, 0.05, 0, 2);
  const humanize = num(spec.humanize, 0, 0, 1);
  const mix = num(spec.mix, 1, 0, 1);
  let correction = 0;
  let mean = NaN;
  let last = 0;
  const psola = new Psola(fs, 2, 1, (_voice, hz, position) => {
    const pitch = 69 + 12 * Math.log2(hz / ctx.tuningHz);
    const dt = Math.max(0, position - last) / fs;
    last = position;
    mean = Number.isNaN(mean) ? pitch : pitch + Math.exp(-dt / 0.15) * (mean - pitch);
    const heard = pitch * (1 - humanize) + mean * humanize;
    const needed = scale.noteOf(scale.nearest(heard)) - heard;
    correction = speed <= 0 ? needed : needed + Math.exp((-3 * dt) / speed) * (correction - needed);
    return 2 ** (correction / 12);
  });
  const dry = new DryDelay(psola.latency);
  const wet = new Float64Array(2);
  const held = new Float64Array(2);
  return {
    latency: psola.latency,
    tail: (2 * psola.tracker.maxLag) / fs,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        psola.tick(left[i]!, right[i]!, wet);
        dry.tick(left[i]!, right[i]!, held);
        left[i] = held[0]! * (1 - mix) + wet[0]! * mix;
        right[i] = held[1]! * (1 - mix) + wet[1]! * mix;
      }
    },
  };
});
