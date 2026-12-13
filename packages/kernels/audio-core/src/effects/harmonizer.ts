// The harmonizer: copies of a monophonic line at intervals in a key (a third and a fifth above a voice, in C major).
// The line's fundamental is tracked (YIN), its note is read as the nearest note of the scale, and each copy is moved
// by the semitones from that note to the note `interval` steps of the scale away, by PSOLA (`dsp/pitch-shift.ts`).
// A copy keeps the singer's own intonation and vibrato: it is moved by whole semitones.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { KEYS, Psola, SCALE_NAMES, scaleOf, type ScaleName } from "../dsp/pitch-shift";
import { DryDelay } from "./pitch-shift";
import { choice, num } from "./spec";

export interface HarmonizerSpec extends EffectSpec {
  kind: "harmonizer";
  /** The key's tonic. Default "C". */
  key?: (typeof KEYS)[number];
  /** Default "major". */
  scale?: ScaleName;
  /** The copy's interval as a musician counts it in the scale: 3 a third above, 5 a fifth, 8 an octave, −3 a third
   *  below; 1 the same note. Default 3. Read when `voices` is not given. */
  interval?: number;
  /** Several copies, one interval each: `[3, 5]`. */
  voices?: readonly number[];
  /** 0 dry .. 1 only the copies. Default 0.5. */
  mix?: number;
}

/** Scale steps for an interval as a musician counts it (3 → 2 steps up, −3 → 2 steps down, 1 and 0 → none). */
export const stepsOf = (interval: number) => (interval > 0 ? interval - 1 : interval < 0 ? interval + 1 : 0);

registerEffect("harmonizer", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const tonic = KEYS.indexOf(choice(spec.key, KEYS, "C"));
  const scale = scaleOf(tonic, choice(spec.scale, SCALE_NAMES, "major"));
  const list = Array.isArray(spec.voices) && spec.voices.length > 0 ? spec.voices.slice(0, 4) : [spec.interval];
  const steps = list.map((v) => stepsOf(Math.round(num(v, 3, -15, 15))));
  const mix = num(spec.mix, 0.5, 0, 1);
  const psola = new Psola(fs, 2, steps.length, (voice, hz) => {
    const pitch = 69 + 12 * Math.log2(hz / ctx.tuningHz);
    const step = scale.nearest(pitch);
    return 2 ** ((scale.noteOf(step + steps[voice]!) - scale.noteOf(step)) / 12);
  });
  const dry = new DryDelay(psola.latency);
  const wet = new Float64Array(2 * steps.length);
  const held = new Float64Array(2);
  return {
    latency: psola.latency,
    tail: (2 * psola.tracker.maxLag) / fs,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        psola.tick(left[i]!, right[i]!, wet);
        dry.tick(left[i]!, right[i]!, held);
        let l = 0, r = 0;
        for (let v = 0; v < steps.length; v++) {
          l += wet[2 * v]!;
          r += wet[2 * v + 1]!;
        }
        left[i] = held[0]! * (1 - mix) + l * mix;
        right[i] = held[1]! * (1 - mix) + r * mix;
      }
    },
  };
});
