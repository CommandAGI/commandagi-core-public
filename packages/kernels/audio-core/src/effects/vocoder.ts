// The channel vocoder (Dudley, 1939): the sound it changes is the carrier (a pad, a saw, a choir), and the sound it
// listens to is the modulator (a voice, by `sidechain`). Both are split into the same `bands`, spaced evenly in
// log frequency from `lowHz` to `highHz` (each a fourth-order band-pass, two biquads); the modulator's level in each
// band is followed (RMS, with attack and release), and each carrier band is played at that level. With `flatten`
// (the default) a carrier band is first brought to one level by its own follower, so the output's band levels are
// the modulator's whatever the carrier's spectrum, as far as 40 dB of lift; without it they are the product of the
// two, as on the classic analogue units. With no sidechain the carrier is its own modulator.
import { Biquad, type BiquadCoefficients } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { flag, num, onePole } from "./spec";

export interface VocoderSpec extends EffectSpec {
  kind: "vocoder";
  /** Bands, 8 to 32. Default 16. */
  bands?: number;
  /** Hz of the lowest band's lower edge and the highest band's upper edge. Defaults 100 and 8000. */
  lowHz?: number;
  highHz?: number;
  /** Seconds for a band's level to follow the modulator up and down. Defaults 0.002 and 0.02. */
  attack?: number;
  release?: number;
  /** Each carrier band brought to one level first. Default true. */
  flatten?: boolean;
  /** dB after the vocoder. Default 0. */
  gainDb?: number;
  /** 0 the carrier, 1 the vocoder. Default 1. */
  mix?: number;
}

/** A fourth-order Butterworth band-pass from `lowHz` to `highHz` (−3 dB at both), as two biquads: the low-pass
 *  prototype's two poles moved to the band (s → (s² + ω0²) / (B s)) give two pole pairs, one section each, mapped
 *  by the bilinear transform with both edges prewarped. Unity gain at the band's centre. */
export function butterworthBand(sampleRate: number, lowHz: number, highHz: number): [BiquadCoefficients, BiquadCoefficients] {
  const c = 2 * sampleRate;
  const w1 = c * Math.tan((Math.PI * lowHz) / sampleRate);
  const w2 = c * Math.tan((Math.PI * highHz) / sampleRate);
  const w0 = Math.sqrt(w1 * w2), width = w2 - w1;
  // The prototype pole (−1 + j)/√2: the band's poles are the roots of s² − p·B·s + ω0² = 0.
  const pr = -Math.SQRT1_2 * width, pi = Math.SQRT1_2 * width;
  // The square root of (pB)² − 4ω0², a complex number.
  const dr = pr * pr - pi * pi - 4 * w0 * w0, di = 2 * pr * pi;
  const m = Math.hypot(dr, di);
  const sr = Math.sqrt((m + dr) / 2), si = Math.sign(di) * Math.sqrt((m - dr) / 2);
  return [
    [(pr + sr) / 2, (pi + si) / 2],
    [(pr - sr) / 2, (pi - si) / 2],
  ].map(([re, im]): BiquadCoefficients => {
    // Section: B·s / (s² − 2·Re·s + |p|²), then s = c(1 − z⁻¹)/(1 + z⁻¹).
    const a1 = -2 * re!, a0 = re! * re! + im! * im!;
    const d0 = c * c + a1 * c + a0;
    return { b0: (width * c) / d0, b1: 0, b2: -(width * c) / d0, a1: (2 * a0 - 2 * c * c) / d0, a2: (c * c - a1 * c + a0) / d0 };
  }) as [BiquadCoefficients, BiquadCoefficients];
}

/** A follower of a signal's mean square, with an attack and a release. */
const follow = (state: Float64Array, b: number, square: number, attack: number, release: number) => {
  const coef = square > state[b]! ? attack : release;
  return (state[b] = square + coef * (state[b]! - square));
};

registerEffect("vocoder", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const count = Math.round(num(spec.bands, 16, 8, 32));
  const lowHz = num(spec.lowHz, 100, 20, 2000);
  const highHz = num(spec.highHz, 8000, lowHz * 2, 0.45 * fs);
  const attack = onePole(num(spec.attack, 0.002, 0, 1), fs);
  const releaseSeconds = num(spec.release, 0.02, 0.001, 2);
  const release = onePole(releaseSeconds, fs);
  const flatten = flag(spec.flatten, true);
  const gain = fromDb(num(spec.gainDb, 0, -40, 40));
  const mix = num(spec.mix, 1, 0, 1);
  // Band k spans low·r^k to low·r^(k+1), −3 dB at its edges, so the bands' powers sum flat.
  const ratio = (highHz / lowHz) ** (1 / count);
  const q = 1 / (Math.sqrt(ratio) - 1 / Math.sqrt(ratio));
  const sections = Array.from({ length: count }, (_, k) => butterworthBand(fs, lowHz * ratio ** k, lowHz * ratio ** (k + 1)));
  const make = () => sections.map(([a, b]) => [new Biquad(a), new Biquad(b)] as const);
  const carrierLeft = make(), carrierRight = make(), modulator = make();
  const levelM = new Float64Array(count), levelC = new Float64Array(count);
  const all = [...carrierLeft, ...carrierRight, ...modulator];
  return {
    // A follower of the mean square falls 60 dB in amplitude in 13.8 release times; then the lowest band's two
    // band-passes ring out.
    tail: 14 * releaseSeconds + (14 * q) / (Math.PI * lowHz),
    latency: 0,
    process(left, right, frames, _at, key) {
      const kl = key ? key[0] : left;
      const kr = key ? key[1] : right;
      for (let i = 0; i < frames; i++) {
        const m = 0.5 * (kl[i]! + kr[i]!);
        const xl = left[i]!, xr = right[i]!;
        let yl = 0, yr = 0;
        for (let b = 0; b < count; b++) {
          const mb = modulator[b]![1].tick(modulator[b]![0].tick(m));
          const lb = carrierLeft[b]![1].tick(carrierLeft[b]![0].tick(xl));
          const rb = carrierRight[b]![1].tick(carrierRight[b]![0].tick(xr));
          const em = Math.sqrt(follow(levelM, b, mb * mb, attack, release));
          let g = em;
          if (flatten) {
            // The carrier's own level is a mean, the same both ways: a fast attack would read the beating of the
            // harmonics in a band high, and turn the band down.
            const ec = Math.sqrt(follow(levelC, b, 0.5 * (lb * lb + rb * rb), release, release));
            // A band of the carrier is lifted by 40 dB at most: a carrier with nothing there stays quiet there.
            g = em / Math.max(ec, 0.01 * em, 1e-12);
          }
          yl += lb * g;
          yr += rb * g;
        }
        left[i] = (1 - mix) * xl + mix * gain * yl;
        right[i] = (1 - mix) * xr + mix * gain * yr;
      }
      for (const [a, b] of all) {
        a.flush();
        b.flush();
      }
      for (let b = 0; b < count; b++) {
        if (levelM[b]! < 1e-30) levelM[b] = 0;
        if (levelC[b]! < 1e-30) levelC[b] = 0;
      }
    },
  };
});
