// Width: the stereo image as a middle (what the channels share) and a side (what differs between them). More side
// is wider, none is mono. Below `monoBelowHz` the side is removed, so the bass sits in the middle: two speakers
// then move together, and a record's groove or a club's subwoofer gets one bass. `bands` gives each band of the
// side a width of its own (a narrow low end, a wide top).
import { Biquad, biquadCoefficients } from "../biquad";
import { dbToGain, type EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Crossover } from "../dsp/crossover";
import { num } from "./spec";

export interface WidthSpec extends EffectSpec {
  kind: "width";
  /** The side's gain as a factor: 0 mono, 1 as it is, 2 twice as wide. Default 1. */
  width?: number;
  /** Default 0. */
  midDb?: number;
  sideDb?: number;
  /** The side is high-passed at this frequency (12 dB per octave). Default 0: not at all. */
  monoBelowHz?: number;
  /** A width per band of the side: each entry is the width under its `hz` (and over the entry before it); over the
   *  last `hz` the side's width is `width`. The side is split by fourth-order Linkwitz–Riley crossovers, which sum
   *  flat, so equal widths give the side back with an all-pass's phase; the middle is not split. */
  bands?: WidthBand[];
}

export interface WidthBand {
  hz: number;
  width: number;
}

registerEffect("width", (spec, ctx): Effect => {
  const mid = dbToGain(num(spec.midDb, 0, -60, 24));
  const width = num(spec.width, 1, 0, 4);
  const sideGain = dbToGain(num(spec.sideDb, 0, -60, 24));
  const side = width * sideGain;
  const monoBelow = num(spec.monoBelowHz, 0, 0, 2000);
  const highpass = monoBelow > 0 ? new Biquad(biquadCoefficients("highpass", ctx.sampleRate, monoBelow)) : null;
  const listed = (Array.isArray(spec.bands) ? (spec.bands as unknown[]) : [])
    .filter((b): b is WidthBand => typeof b === "object" && b !== null && typeof (b as WidthBand).hz === "number" && Number.isFinite((b as WidthBand).hz))
    .map((b) => ({ hz: num(b.hz, 1000, 20, 0.45 * ctx.sampleRate), width: num(b.width, 1, 0, 4) }))
    .sort((a, b) => a.hz - b.hz);
  if (listed.length > 0) {
    const split = new Crossover(listed.map((b) => b.hz), ctx.sampleRate);
    const gains = Float64Array.from([...listed.map((b) => b.width * sideGain), side]);
    const bands = new Float64Array(gains.length);
    return {
      tail: 8 / listed[0]!.hz,
      latency: 0,
      process(left, right, frames) {
        for (let i = 0; i < frames; i++) {
          const m = 0.5 * (left[i]! + right[i]!) * mid;
          split.split(0.5 * (left[i]! - right[i]!), bands);
          let s = 0;
          for (let k = 0; k < gains.length; k++) s += bands[k]! * gains[k]!;
          if (highpass) s = highpass.tick(s);
          left[i] = m + s;
          right[i] = m - s;
        }
        split.flush();
        highpass?.flush();
      },
    };
  }
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const m = 0.5 * (left[i]! + right[i]!) * mid;
        let s = 0.5 * (left[i]! - right[i]!) * side;
        if (highpass) s = highpass.tick(s);
        left[i] = m + s;
        right[i] = m - s;
      }
      highpass?.flush();
    },
  };
});
