// The dynamic equalizer: bands that move only when their band is loud. Each band hears its own band (a band-pass at
// its frequency for a bell, a low-pass or a high-pass for a shelf) of the sound, or of the `sidechain`'s sound, as an
// RMS level over 10 ms; over `thresholdDb` each dB in moves the band's gain by (1 − 1/ratio) dB, up to `gainDb`
// (a cut when it is under 0, a boost over it), with an attack and a release in dB as the compressor's. Under the
// threshold the band is flat, so a harsh note is tamed when it rings and the rest of the song is not touched.
//
// One band is written with the single fields (`hz`, `q`, `type`, `thresholdDb`, `ratio`, `gainDb`, `attack`,
// `release`); `bands` gives any number, each with the same fields (a field it leaves out is the single field's).
import { Biquad, biquadCoefficients, type BiquadType } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Ballistics, Detector, toDb } from "../dsp/dynamics";
import { choice, num } from "./spec";

export type DynamicEqBandType = "bell" | "lowShelf" | "highShelf";

export interface DynamicEqBand {
  type?: DynamicEqBandType;
  /** Hz. Default 1000. */
  hz?: number;
  /** Default 1. */
  q?: number;
  /** dB (RMS of the band). Default −30. */
  thresholdDb?: number;
  /** Default 4. */
  ratio?: number;
  /** dB: the most the band moves; under 0 a cut, over 0 a boost. Default −12. */
  gainDb?: number;
  /** Seconds. Defaults 0.005 and 0.1. */
  attack?: number;
  release?: number;
}

export interface DynamicEqSpec extends EffectSpec, DynamicEqBand {
  kind: "dynamicEq";
  bands?: DynamicEqBand[];
}

/** Coefficients are made again every this many frames, counted from the effect's first frame. */
const EVERY = 8;

registerEffect("dynamicEq", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const base = spec as DynamicEqSpec;
  const list = Array.isArray(base.bands) && base.bands.length > 0 ? base.bands : [{}];
  const bands = list.map((own) => {
    const field = <K extends keyof DynamicEqBand>(name: K) => (own as DynamicEqBand)[name] ?? base[name];
    const type = choice(field("type"), ["bell", "lowShelf", "highShelf"] as const, "bell");
    const hz = num(field("hz"), 1000, 20, 0.45 * fs);
    const q = num(field("q"), 1, 0.1, 20);
    const filterType: BiquadType = type === "bell" ? "peaking" : type === "lowShelf" ? "lowshelf" : "highshelf";
    const listen: BiquadType = type === "bell" ? "bandpass" : type === "lowShelf" ? "lowpass" : "highpass";
    const sense = biquadCoefficients(listen, fs, hz, type === "bell" ? q : Math.SQRT1_2);
    return {
      hz,
      q,
      filterType,
      thresholdDb: num(field("thresholdDb"), -30, -100, 0),
      slope: 1 - 1 / num(field("ratio"), 4, 1, 100),
      gainDb: num(field("gainDb"), -12, -24, 24),
      ballistics: new Ballistics(num(field("attack"), 0.005, 0, 1), num(field("release"), 0.1, 0.001, 5), fs),
      detector: new Detector("rms", fs, 0.01),
      senseLeft: new Biquad(sense),
      senseRight: new Biquad(sense),
      left: new Biquad(biquadCoefficients(filterType, fs, hz, q, 0)),
      right: new Biquad(biquadCoefficients(filterType, fs, hz, q, 0)),
      moved: 0,
    };
  });
  let count = 0;
  return {
    latency: 0,
    // The bands' filters ring for a few periods of the lowest; a band's gain comes back over its release.
    tail: Math.max(...bands.map((b) => (4 * b.q) / b.hz)),
    process(left, right, frames, _at, key) {
      const kl = key ? key[0] : left;
      const kr = key ? key[1] : right;
      for (let i = 0; i < frames; i++) {
        const xl = kl[i]!, xr = kr[i]!;
        let l = left[i]!, r = right[i]!;
        for (const b of bands) {
          const over = toDb(b.detector.tick(b.senseLeft.tick(xl), b.senseRight.tick(xr))) - b.thresholdDb;
          // The band's movement in dB, as a reduction the ballistics move (0 or less).
          const want = over > 0 ? -Math.min(over * b.slope, Math.abs(b.gainDb)) : 0;
          const moved = b.ballistics.tick(want);
          if ((count + i) % EVERY === 0 && moved !== b.moved) {
            b.moved = moved;
            const c = biquadCoefficients(b.filterType, fs, b.hz, b.q, b.gainDb < 0 ? moved : -moved);
            b.left.set(c);
            b.right.set(c);
          }
          l = b.left.tick(l);
          r = b.right.tick(r);
        }
        left[i] = l;
        right[i] = r;
      }
      count += frames;
      for (const b of bands) {
        b.senseLeft.flush();
        b.senseRight.flush();
        b.left.flush();
        b.right.flush();
      }
    },
  };
});
