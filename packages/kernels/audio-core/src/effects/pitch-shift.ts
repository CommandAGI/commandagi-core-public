// The pitch shifter: the sound up or down by `semitones` (and `cents`) at its own speed.
//
// - mode "vocoder": a phase vocoder with phase locking (Laroche & Dolson, 1999) stretches the sound and a windowed
//   sinc reads it back faster or slower (`dsp/pitch-shift.ts`). Any sound, chords too. `formant` keeps the spectral
//   envelope where it was (the cepstrum's smooth part is moved back), so a voice a fifth up is not a smaller person.
//   Latency: half a frame and the stretched frame's half read at the new speed (36 ms a fifth up, 64 ms an octave
//   down).
// - mode "psola": pitch-synchronous overlap-add of two-period grains at marks the fundamental tracker places
//   (`Psola`). For one voice or one monophonic line: it keeps the formants by itself, and its latency (41 ms) does
//   not depend on the shift. A sound with no pitch (noise, a consonant) passes unshifted.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Psola, VocoderShift } from "../dsp/pitch-shift";
import { choice, flag, num } from "./spec";

export interface PitchShiftSpec extends EffectSpec {
  kind: "pitchShift";
  /** −24..24. Default 0. */
  semitones?: number;
  /** −100..100, added. Default 0. */
  cents?: number;
  /** Keep the formants (vocoder mode; PSOLA keeps them always). Default false. */
  formant?: boolean;
  /** "vocoder" (any sound) or "psola" (one voice, lower latency). Default "vocoder". */
  mode?: "vocoder" | "psola";
  /** 0 dry .. 1 only the shifted sound. Default 1. */
  mix?: number;
}

/** A delay of a whole number of frames for the dry path beside a late wet one. */
export class DryDelay {
  private readonly left: Float64Array;
  private readonly right: Float64Array;
  private at = 0;
  constructor(private readonly frames: number) {
    this.left = new Float64Array(Math.max(1, frames));
    this.right = new Float64Array(Math.max(1, frames));
  }
  /** Pushes a frame and answers the frame `frames` ago in `out`. */
  tick(l: number, r: number, out: Float64Array) {
    if (this.frames === 0) {
      out[0] = l;
      out[1] = r;
      return;
    }
    out[0] = this.left[this.at]!;
    out[1] = this.right[this.at]!;
    this.left[this.at] = l;
    this.right[this.at] = r;
    this.at = this.at + 1 === this.frames ? 0 : this.at + 1;
  }
}

registerEffect("pitchShift", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const semitones = Math.max(-24, Math.min(24, num(spec.semitones, 0, -24, 24) + num(spec.cents, 0, -100, 100) / 100));
  const ratio = 2 ** (semitones / 12);
  const mode = choice(spec.mode, ["vocoder", "psola"] as const, "vocoder");
  const mix = num(spec.mix, 1, 0, 1);
  const vocoder = mode === "vocoder" ? new VocoderShift(ratio, 2, flag(spec.formant, false), fs) : null;
  const psola = mode === "psola" ? new Psola(fs, 2, 1, () => ratio) : null;
  const latency = vocoder ? vocoder.latency : psola!.latency;
  const dry = new DryDelay(latency);
  const wet = new Float64Array(2);
  const held = new Float64Array(2);
  // After the input stops: the frames that still hold it (vocoder) or the last grains (PSOLA).
  const tail = vocoder ? (1024 + (1024 + 16 * Math.max(1, ratio)) / ratio) / fs : (2 * psola!.tracker.maxLag) / fs;
  return {
    latency,
    tail,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const l = left[i]!, r = right[i]!;
        if (vocoder) vocoder.tick(l, r, wet);
        else psola!.tick(l, r, wet);
        dry.tick(l, r, held);
        left[i] = held[0]! * (1 - mix) + wet[0]! * mix;
        right[i] = held[1]! * (1 - mix) + wet[1]! * mix;
      }
    },
  };
});
