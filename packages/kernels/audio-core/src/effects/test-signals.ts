// What the effects' tests share: signals to put in, and measures of what comes out. A test processes sound and
// measures it; it does not read an effect's state.
import { Biquad, biquadCoefficients } from "../biquad";
import { fft, nextPowerOfTwo } from "../fft";
import { makeEffect, prng, type Effect, type KernelContext } from "../registry";
import type { EffectSpec } from "../performance";

export const RATE = 48000;
export const db = (factor: number) => 20 * Math.log10(Math.max(factor, 1e-12));

export const context = (seed = 1): KernelContext => ({ sampleRate: RATE, tuningHz: 440, media: {}, random: prng(seed) });

export function sine(hz: number, seconds: number, amplitude = 1, phase = 0): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < x.length; i++) x[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / RATE + phase);
  return x;
}

export function noise(seconds: number, amplitude = 1, seed = 7): Float32Array {
  const random = prng(seed);
  const x = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < x.length; i++) x[i] = amplitude * (2 * random() - 1);
  return x;
}

export function impulse(seconds: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  x[0] = 1;
  return x;
}

/** Processes in place, in blocks of a size that does not divide the usual lengths (so block edges are tested). */
export function run(effect: Effect, left: Float32Array, right: Float32Array, block = 500) {
  for (let at = 0; at < left.length; at += block) {
    const n = Math.min(block, left.length - at);
    effect.process(left.subarray(at, at + n), right.subarray(at, at + n), n);
  }
}

/** The effect of `spec` over a copy of the input: [left, right]. */
export function through(spec: EffectSpec, left: Float32Array, right: Float32Array = left, seed = 1): [Float32Array, Float32Array] {
  const l = left.slice();
  const r = right.slice();
  run(makeEffect(spec, context(seed)), l, r);
  return [l, r];
}

export function rms(x: ArrayLike<number>, from = 0, to = x.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i]! * x[i]!;
  return Math.sqrt(sum / Math.max(1, to - from));
}

export function peak(x: ArrayLike<number>, from = 0, to = x.length): number {
  let max = 0;
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(x[i]!));
  return max;
}

/** The amplitude of the sine at `hz` in a span (a single-bin Fourier sum over whole cycles). */
export function tone(x: ArrayLike<number>, hz: number, from = 0, to = x.length): number {
  const cycles = Math.floor(((to - from) * hz) / RATE);
  const n = Math.round((cycles * RATE) / hz);
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const w = (2 * Math.PI * hz * i) / RATE;
    re += x[from + i]! * Math.cos(w);
    im += x[from + i]! * Math.sin(w);
  }
  return (2 * Math.hypot(re, im)) / n;
}

/** Magnitudes of the bins 0..N/2 of a signal padded to a power of two; bin k is k × RATE / N Hz. */
export function spectrum(x: ArrayLike<number>, size = nextPowerOfTwo(x.length)): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < Math.min(size, x.length); i++) re[i] = x[i]!;
  fft(size).forward(re, im);
  const out = new Float64Array(size / 2 + 1);
  for (let k = 0; k <= size / 2; k++) out[k] = Math.hypot(re[k]!, im[k]!);
  return out;
}

/** The octave band around `hz` of a signal. */
export function octave(x: ArrayLike<number>, hz: number): Float64Array {
  const out = Float32Array.from(x);
  for (let pass = 0; pass < 3; pass++) new Biquad(biquadCoefficients("bandpass", RATE, hz, 1.414)).process(out);
  return Float64Array.from(out);
}

/** Seconds to fall 60 dB, from the slope of the backward-integrated energy between −5 and −35 dB (Schroeder). With
 *  several responses of one room (its two ears) their energies are added: a narrow band of one response holds few
 *  modes, and their beating moves the slope. */
export function decayTime(...responses: ArrayLike<number>[]): number {
  const n = responses[0]!.length;
  const energy = new Float64Array(n + 1);
  for (let i = n - 1; i >= 0; i--) {
    let sum = 0;
    for (const response of responses) sum += response[i]! * response[i]!;
    energy[i] = energy[i + 1]! + sum;
  }
  const level = (i: number) => 10 * Math.log10(energy[i]! / energy[0]!);
  let from = 0;
  while (from < n && level(from) > -5) from++;
  let to = from;
  while (to < n && level(to) > -35) to++;
  // Least squares over the span.
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  const count = to - from;
  for (let i = from; i < to; i++) {
    const t = i / RATE;
    const y = level(i);
    sx += t; sy += y; sxx += t * t; sxy += t * y;
  }
  const slope = (count * sxy - sx * sy) / (count * sxx - sx * sx);
  return -60 / slope;
}

export function finite(...channels: ArrayLike<number>[]): boolean {
  for (const c of channels) for (let i = 0; i < c.length; i++) if (!Number.isFinite(c[i]!)) return false;
  return true;
}

export function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
