// The exciter: new highs made from the sound's own upper band. The band above `hz` is bent by a curve, which adds
// its harmonics an octave and more above; only what is above `hz` of the result is kept and added to the sound. An
// equalizer can only lift highs that are there; this adds ones that were not.
import { Biquad, biquadCoefficients } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { Oversampler } from "../dsp/oversample";
import { Hold } from "./compressor";
import { saturationCurve } from "./saturate";
import { num } from "./spec";

export interface ExciterSpec extends EffectSpec {
  kind: "exciter";
  /** Hz above which the sound is excited. Default 3000. */
  hz?: number;
  /** dB of the band into the curve: more makes more harmonics. Default 12. */
  driveDb?: number;
  /** 0..1: the level of the new highs against the sound. Default 0.25. */
  amount?: number;
  /** 1, 2, 4 or 8. Default 4. */
  oversample?: number;
}

registerEffect("exciter", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const hz = num(spec.hz, 3000, 500, 0.4 * fs);
  const drive = fromDb(num(spec.driveDb, 12, 0, 48));
  const amount = num(spec.amount, 0.25, 0, 1);
  const factor = [1, 2, 4, 8].includes(spec.oversample as number) ? (spec.oversample as number) : 4;
  const curve = saturationCurve("tube", 0.4);
  const shaped = (x: number) => curve(x * drive);
  const highpass = biquadCoefficients("highpass", fs, hz);
  const channels = [0, 1].map(() => ({ before: new Biquad(highpass), after: [new Biquad(highpass), new Biquad(highpass)], over: new Oversampler(factor) }));
  const latency = channels[0]!.over.latency;
  const dry = new Hold(latency);
  const one = (c: number, x: number) => {
    const ch = channels[c]!;
    return ch.after[1]!.tick(ch.after[0]!.tick(ch.over.process(ch.before.tick(x), shaped)));
  };
  return {
    tail: latency / fs + 8 / hz,
    latency,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        dry.tick(left[i]!, right[i]!);
        left[i] = dry.outLeft + amount * one(0, left[i]!);
        right[i] = dry.outRight + amount * one(1, right[i]!);
      }
      for (const ch of channels) for (const filter of [ch.before, ...ch.after]) filter.flush();
    },
  };
});
