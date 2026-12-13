// The shimmer: a reverb whose tail is fed back into it through a pitch shifter, so each pass of the tail comes back
// `shift` semitones higher (an octave by default): a held chord blooms into a choir of octaves above it.
//
// The reverb is the feedback delay network of `reverb` (`dsp/fdn.ts`), scaled to one unit of energy out for one in.
// Its output, made mono, goes through the phase vocoder's shifter (`dsp/pitch-shift.ts`), a low-pass at `highHz`
// and a high-pass at 60 Hz, and back into the network's input at `amount`. A pass loses at least `1 - amount` of
// its energy, the shift moves it out of the band within a few passes, and a soft bound on the fed-back sound keeps
// any setting from running away.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Fdn } from "../dsp/fdn";
import { VocoderShift } from "../dsp/pitch-shift";
import { num } from "./spec";

export interface ShimmerSpec extends EffectSpec {
  kind: "shimmer";
  /** Seconds for the reverb to fall 60 dB (before the feedback adds to it). Default 4. */
  rt60?: number;
  /** Semitones of each pass, −24..24 (under 1 either way is held to 1). Default 12. */
  shift?: number;
  /** 0..0.9: how much of the tail goes back in shifted. Default 0.5. */
  amount?: number;
  /** Hz of the low-pass on the fed-back sound. Default 8000. */
  highHz?: number;
  /** 0 dry .. 1 only the reverb. Default 0.4. */
  mix?: number;
}

registerEffect("shimmer", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const rt60 = num(spec.rt60, 4, 0.3, 20);
  let shift = num(spec.shift, 12, -24, 24);
  if (Math.abs(shift) < 1) shift = shift < 0 ? -1 : 1;
  const amount = num(spec.amount, 0.5, 0, 0.9);
  const highHz = num(spec.highHz, 8000, 1000, 0.45 * fs);
  const mix = num(spec.mix, 0.4, 0, 1);
  const fdn = new Fdn({ sampleRate: fs, rt60: { low: rt60, mid: rt60, high: rt60 * 0.6 }, diffusion: 0.8, modDepth: 6, random: ctx.random });
  const gain = fdn.unitEnergyGain;
  const shifter = new VocoderShift(2 ** (shift / 12), 1, false, fs);
  const low = 1 - Math.exp((-2 * Math.PI * highHz) / fs);
  const high = Math.exp((-2 * Math.PI * 60) / fs);
  const shifted = new Float64Array(2);
  let lp = 0, hpIn = 0, hpOut = 0, back = 0;
  // The tail's energy decays at the reverb's rate less what the feedback gives back (at most amount² of it): an
  // upper bound, reached when the shift is smallest (measured to 60 dB: 3.75 s for the default's 5.6, 10.2 s at
  // amount 0.9 and a shift of 1 for 21.3).
  const tail = rt60 / (1 - amount * amount) + shifter.latency / fs + 0.2;
  return {
    latency: 0,
    tail,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        shifter.tick(back, 0, shifted);
        lp += low * (shifted[0]! - lp);
        hpOut = high * (hpOut + lp - hpIn);
        hpIn = lp;
        // A soft bound: at the levels of music it is a straight line.
        const fed = amount * 4 * Math.tanh(hpOut / 4);
        const l = left[i]!, r = right[i]!;
        fdn.tick(l + fed, r + fed);
        const wl = fdn.outLeft * gain, wr = fdn.outRight * gain;
        back = 0.5 * (wl + wr);
        if (Math.abs(back) < 1e-30) back = 0;
        left[i] = l * (1 - mix) + wl * mix;
        right[i] = r * (1 - mix) + wr * mix;
      }
      fdn.flush();
    },
  };
});
