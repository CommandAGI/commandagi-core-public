// Saturation: a curve that bends loud samples, as tape and valves do. It adds harmonics, and it rounds peaks so a
// sound seems louder at the same peak level.
//
// - "tape": tanh, the same both ways (odd harmonics: 3rd, 5th). The highs are lifted before the curve and lowered
//   by the same amount after it, so they saturate first, as on tape; a quiet sound passes flat.
// - "tube": tanh around a bias, so the two halves of the wave bend differently (even harmonics too: 2nd, 3rd).
// - "soft": x / √(1 + x²), a wider bend. "hard": a clip at ±1 (its corner makes harmonics that fall off slowly, so
//   more of them fold back than with the smooth curves: `tone.test.ts` gives the levels).
//
// The curve runs at `oversample` times the rate (`dsp/oversample.ts`): the harmonics it adds above half the sample
// rate would fold back as tones that are not harmonics of the sound.
import { Biquad, biquadCoefficients } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { Oversampler } from "../dsp/oversample";
import { Hold } from "./compressor";
import { choice, num } from "./spec";

export type SaturationCurve = "tape" | "tube" | "soft" | "hard";

export interface SaturateSpec extends EffectSpec {
  kind: "saturate";
  /** Default "tape". */
  curve?: SaturationCurve;
  /** dB into the curve. A quiet sound comes out at its own level whatever the drive. Default 6. */
  driveDb?: number;
  /** "tube" only, 0..0.9: how unlike the two halves are. Default 0.25. */
  bias?: number;
  /** dB after the curve. Default 0. */
  outputDb?: number;
  /** 1, 2, 4 or 8. Default 4. */
  oversample?: number;
  /** 0 dry .. 1 saturated. Default 1. */
  mix?: number;
}

/** The curve as a function with the slope 1 at 0, so a small signal passes at its own level. */
export function saturationCurve(curve: SaturationCurve, bias = 0.25): (x: number) => number {
  if (curve === "tape") return Math.tanh;
  if (curve === "soft") return (x) => x / Math.sqrt(1 + x * x);
  if (curve === "hard") return (x) => (x > 1 ? 1 : x < -1 ? -1 : x);
  const offset = Math.tanh(bias);
  const slope = 1 - offset * offset;
  return (x) => (Math.tanh(x + bias) - offset) / slope;
}

registerEffect("saturate", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const kind = choice(spec.curve, ["tape", "tube", "soft", "hard"] as const, "tape");
  const drive = fromDb(num(spec.driveDb, 6, -24, 48));
  const output = fromDb(num(spec.outputDb, 0, -48, 24));
  const mix = num(spec.mix, 1, 0, 1);
  const factor = [1, 2, 4, 8].includes(spec.oversample as number) ? (spec.oversample as number) : 4;
  const curve = saturationCurve(kind, num(spec.bias, 0.25, 0, 0.9));
  const shaped = (x: number) => curve(x * drive) / drive;
  const channels = [0, 1].map(() => ({
    over: new Oversampler(factor),
    // +4 dB above 3 kHz into the curve and −4 dB out of it: the two shelves cancel exactly for a quiet sound.
    lift: kind === "tape" ? new Biquad(biquadCoefficients("highshelf", fs, 3000, Math.SQRT1_2, 4)) : null,
    lower: kind === "tape" ? new Biquad(biquadCoefficients("highshelf", fs, 3000, Math.SQRT1_2, -4)) : null,
    // A curve that is not the same both ways moves the wave's centre: a 10 Hz high-pass puts it back.
    block: kind === "tube" ? new Biquad(biquadCoefficients("highpass", fs, 10)) : null,
  }));
  const latency = channels[0]!.over.latency;
  const dry = new Hold(latency);
  const one = (c: number, x: number) => {
    const ch = channels[c]!;
    let y = ch.over.process(ch.lift ? ch.lift.tick(x) : x, shaped);
    if (ch.lower) y = ch.lower.tick(y);
    if (ch.block) y = ch.block.tick(y);
    return y * output;
  };
  return {
    // The filters of the way down ring for as long again as the latency; the tape's shelf and the tube's
    // high-pass ring a little longer.
    tail: latency / fs + (kind === "tube" ? 0.1 : kind === "tape" ? 0.01 : 0),
    latency,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        dry.tick(left[i]!, right[i]!);
        left[i] = dry.outLeft * (1 - mix) + one(0, left[i]!) * mix;
        right[i] = dry.outRight * (1 - mix) + one(1, right[i]!) * mix;
      }
      for (const ch of channels) {
        ch.lift?.flush();
        ch.lower?.flush();
        ch.block?.flush();
      }
    },
  };
});
