// The equalizer: any number of bands. A bell lifts or cuts around a frequency, a shelf lifts or cuts everything
// below or above one, a cut removes what is below or above one at a slope, a notch removes one frequency.
//
// Two ways to apply the same curve. "minimum" is the bands as filters in series: no latency, and the phase turns
// where the gain changes (what an analogue equalizer does). "linear" is one symmetric filter with the same gains
// and no turn of phase at all: transients keep their shape, at the price of a latency of half its length, which is
// why it is for the master.
import { Biquad, biquadCoefficients, biquadMagnitude, type BiquadCoefficients } from "../biquad";
import { fft, window } from "../fft";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Convolver } from "../dsp/convolve";
import { choice, num } from "./spec";

export type EqBandType = "bell" | "lowShelf" | "highShelf" | "lowCut" | "highCut" | "notch";

export interface EqBand {
  type: EqBandType;
  hz: number;
  /** For a bell and the shelves. Default 0. */
  gainDb?: number;
  /** A bell's and a notch's sharpness (centre / width), and a shelf's bend. Default 0.707 (a bell: 1). */
  q?: number;
  /** A cut's slope in dB per octave: 6, 12, 18 … 48. Default 12. */
  slope?: number;
}

export interface EqSpec extends EffectSpec {
  kind: "eq";
  bands?: readonly EqBand[];
  /** Default "minimum". */
  phase?: "minimum" | "linear";
  /** Length of the linear-phase filter, a power of two from 1024 to 16384. Default 4096 (at 48 kHz: 43 ms of
   *  latency, and detail finer than about 50 Hz is smoothed). */
  taps?: number;
}

const TYPES = ["bell", "lowShelf", "highShelf", "lowCut", "highCut", "notch"] as const;

/** A first-order low or high pass as a section (its second-order terms are 0). */
function firstOrder(low: boolean, sampleRate: number, hz: number): BiquadCoefficients {
  const k = Math.tan((Math.PI * Math.min(hz, sampleRate * 0.499)) / sampleRate);
  return low ? { b0: k / (1 + k), b1: k / (1 + k), b2: 0, a1: (k - 1) / (k + 1), a2: 0 } : { b0: 1 / (1 + k), b1: -1 / (1 + k), b2: 0, a1: (k - 1) / (k + 1), a2: 0 };
}

/** The second-order sections that make the bands, in order. A cut of n × 6 dB per octave is a Butterworth filter
 *  of order n: flat up to its corner, −3 dB at it. */
export function eqSections(bands: readonly EqBand[], sampleRate: number): BiquadCoefficients[] {
  const sections: BiquadCoefficients[] = [];
  for (const band of bands) {
    const type = choice(band?.type, TYPES, "bell");
    const hz = num(band?.hz, 1000, 5, sampleRate * 0.49);
    const gainDb = num(band?.gainDb, 0, -48, 48);
    if (type === "bell") sections.push(biquadCoefficients("peaking", sampleRate, hz, num(band.q, 1, 0.05, 50), gainDb));
    else if (type === "notch") sections.push(biquadCoefficients("notch", sampleRate, hz, num(band.q, 4, 0.05, 50)));
    else if (type === "lowShelf" || type === "highShelf") {
      sections.push(biquadCoefficients(type === "lowShelf" ? "lowshelf" : "highshelf", sampleRate, hz, num(band.q, Math.SQRT1_2, 0.1, 4), gainDb));
    } else {
      const low = type === "highCut";
      const order = Math.round(num(band.slope, 12, 6, 48) / 6);
      for (let k = 0; k < Math.floor(order / 2); k++) {
        const q = 1 / (2 * Math.sin((Math.PI * (2 * k + 1)) / (2 * order)));
        sections.push(biquadCoefficients(low ? "lowpass" : "highpass", sampleRate, hz, q));
      }
      if (order % 2) sections.push(firstOrder(low, sampleRate, hz));
    }
  }
  return sections;
}

/** The gain of the bands together at `hz`, in dB: the curve an editor draws. */
export function eqResponseDb(bands: readonly EqBand[], sampleRate: number, hz: number): number {
  let db = 0;
  for (const section of eqSections(bands, sampleRate)) db += 20 * Math.log10(Math.max(biquadMagnitude(section, sampleRate, hz), 1e-9));
  return db;
}

/** The symmetric filter of `taps` points with the sections' gains and no phase: latency `taps / 2`. */
function linearPhase(sections: readonly BiquadCoefficients[], sampleRate: number, taps: number): Float64Array {
  const re = new Float64Array(taps);
  const im = new Float64Array(taps);
  for (let k = 0; k <= taps / 2; k++) {
    let gain = 1;
    for (const section of sections) gain *= biquadMagnitude(section, sampleRate, (k * sampleRate) / taps);
    re[k] = gain;
    if (k > 0 && k < taps / 2) re[taps - k] = gain;
  }
  fft(taps).inverse(re, im);
  // The response is centred on tap 0 and wraps: turn it to the middle, and fade its two ends to nothing.
  const fade = window("blackmanHarris", taps);
  const out = new Float64Array(taps);
  for (let i = 0; i < taps; i++) out[i] = re[(i + taps / 2) % taps]! * fade[i]!;
  return out;
}

registerEffect("eq", (spec, ctx): Effect => {
  const bands = Array.isArray(spec.bands) ? (spec.bands as EqBand[]) : [];
  const sections = eqSections(bands, ctx.sampleRate);
  if (choice(spec.phase, ["minimum", "linear"] as const, "minimum") === "linear") {
    const taps = 2 ** Math.round(Math.log2(num(spec.taps, 4096, 1024, 16384)));
    const response = linearPhase(sections, ctx.sampleRate, taps);
    const convolvers = [new Convolver(response), new Convolver(response)];
    return {
      tail: taps / ctx.sampleRate,
      latency: taps / 2,
      process(left, right, frames) {
        for (let i = 0; i < frames; i++) {
          left[i] = convolvers[0]!.tick(left[i]!);
          right[i] = convolvers[1]!.tick(right[i]!);
        }
      },
    };
  }
  const filters = [sections.map((c) => new Biquad(c)), sections.map((c) => new Biquad(c))];
  // The longest ring is the sharpest band's: about q / (π hz) seconds to fall to 1/e.
  const ring = bands.reduce((most, band) => Math.max(most, (7 * num(band?.q, 1, 0.05, 50)) / (Math.PI * num(band?.hz, 1000, 5, 1e5))), 0);
  return {
    tail: Math.min(ring, 5),
    latency: 0,
    process(left, right, frames) {
      for (const filter of filters[0]!) filter.process(left, frames);
      for (const filter of filters[1]!) filter.process(right, frames);
    },
  };
});
