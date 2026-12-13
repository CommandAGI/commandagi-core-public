// The spectral freeze: at `at` seconds the spectrum of the sound is caught and held for `length` seconds, crossfaded
// in and out over `fade`. Two short-time frames a hop apart give each bin its magnitude and its true frequency (the
// phase vocoder's estimate); the held sound advances each bin's phase by that frequency every hop, so a partial
// stays one steady sine across the bins it lights (their phases move together: a locked phase, Laroche & Dolson
// 1999) and a noise stays a steady noise. 2048-point frames, a hop of 512, Hann windows both ways.
//
// The output is late by 1.5 frames (3072 samples at any rate): the frames that sound at `at` must be made from the
// sound at `at` before they are heard. The live sound is delayed by the same, so the effect is a delay outside the
// freeze.
import { fft } from "../fft";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { frameCounter, num } from "./spec";

export interface SpectralFreezeSpec extends EffectSpec {
  kind: "spectralFreeze";
  /** Seconds of the performance where the spectrum is caught. Default 0.25. */
  at?: number;
  /** Seconds it is held. Default 2. */
  length?: number;
  /** Seconds of the crossfade at each end. Default 0.05. */
  fade?: number;
  /** 0 the live sound .. 1 the held spectrum, while it is held. Default 1. */
  mix?: number;
}

const N = 2048;
const H = N / 4;
const LATENCY = N + N / 2;
const BINS = N / 2 + 1;

registerEffect("spectralFreeze", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const atFrame = Math.round(num(spec.at, 0.25, 0, 1e6) * fs);
  const lengthFrames = Math.round(num(spec.length, 2, 0.05, 60) * fs);
  const fadeFrames = Math.max(1, Math.round(num(spec.fade, 0.05, 0.001, 2) * fs));
  const mix = num(spec.mix, 1, 0, 1);
  const plan = fft(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // Hann analysis and synthesis at a hop of N/4 sum to 1.5.
  const norm = 1 / 1.5;
  const RING = 4 * N;
  const rings = [new Float64Array(RING), new Float64Array(RING)];
  const ola = [new Float64Array(N), new Float64Array(N)];
  const mags = [new Float64Array(BINS), new Float64Array(BINS)];
  const phases = [new Float64Array(BINS), new Float64Array(BINS)];
  const steps = [new Float64Array(BINS), new Float64Array(BINS)];
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const count = frameCounter();
  let n = 0;
  let caught = false;

  /** The spectrum of the N samples of channel `c` that end `back` samples before the newest. */
  const analyse = (c: number, back: number) => {
    const ring = rings[c]!;
    for (let i = 0; i < N; i++) {
      re[i] = ring[(n - back - N + 1 + i) & (RING - 1)]! * win[i]!;
      im[i] = 0;
    }
    plan.forward(re, im);
  };
  const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));
  const catchSpectrum = () => {
    for (let c = 0; c < 2; c++) {
      analyse(c, H);
      const before = new Float64Array(BINS);
      for (let k = 0; k < BINS; k++) before[k] = Math.atan2(im[k]!, re[k]!);
      analyse(c, 0);
      for (let k = 0; k < BINS; k++) {
        const phase = Math.atan2(im[k]!, re[k]!);
        const centre = (2 * Math.PI * k * H) / N;
        mags[c]![k] = Math.hypot(re[k]!, im[k]!);
        phases[c]![k] = phase;
        steps[c]![k] = centre + wrap(phase - before[k]! - centre);
      }
    }
    caught = true;
  };
  const synthesise = () => {
    for (let c = 0; c < 2; c++) {
      const m = mags[c]!, p = phases[c]!, s = steps[c]!;
      re.fill(0);
      im.fill(0);
      for (let k = 0; k < BINS; k++) {
        p[k] = wrap(p[k]! + s[k]!);
        re[k] = m[k]! * Math.cos(p[k]!);
        im[k] = m[k]! * Math.sin(p[k]!);
        if (k > 0 && k < N / 2) {
          re[N - k] = re[k]!;
          im[N - k] = -im[k]!;
        }
      }
      plan.inverse(re, im);
      const out = ola[c]!;
      for (let i = 0; i < N; i++) out[(n + i) & (N - 1)] = out[(n + i) & (N - 1)]! + re[i]! * win[i]! * norm;
    }
  };
  // The inverse transform's own scale: a forward then an inverse of this plan gives the input times this.
  re.fill(0);
  im.fill(0);
  re[0] = 1;
  plan.forward(re, im);
  plan.inverse(re, im);
  const inverseScale = re[0]!;
  const unscale = 1 / inverseScale;

  return {
    tail: (lengthFrames + 2 * fadeFrames) / fs,
    latency: LATENCY,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const frame = count.at(at, i);
        rings[0]![n & (RING - 1)] = left[i]!;
        rings[1]![n & (RING - 1)] = right[i]!;
        // The performance's frame that this output sample is.
        const out = frame - LATENCY;
        if (!caught && frame >= atFrame + N / 2 && out <= atFrame + lengthFrames) catchSpectrum();
        if (caught && n % H === 0 && out <= atFrame + lengthFrames + fadeFrames) synthesise();
        // The held sound's share now: up over `fade` from `at`, down over `fade` after `length`.
        const into = out - atFrame;
        const held = into < 0 || into >= lengthFrames + fadeFrames ? 0 : Math.min(1, into / fadeFrames, (lengthFrames + fadeFrames - into) / fadeFrames) * mix;
        const dryLeft = rings[0]![(n - LATENCY) & (RING - 1)]!;
        const dryRight = rings[1]![(n - LATENCY) & (RING - 1)]!;
        const slot = n & (N - 1);
        const wetLeft = ola[0]![slot]! * unscale, wetRight = ola[1]![slot]! * unscale;
        ola[0]![slot] = 0;
        ola[1]![slot] = 0;
        left[i] = dryLeft * (1 - held) + wetLeft * held;
        right[i] = dryRight * (1 - held) + wetRight * held;
        n++;
      }
      count.advance(frames);
    },
  };
});
