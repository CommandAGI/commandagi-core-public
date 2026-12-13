// What the instruments' tests measure on rendered sound: where a partial is, how fast it dies, how bright a tone
// is, how much of it is not a partial. Only the tests import this file.
import { fft, window } from "../fft";
import type { InstrumentSpec, NoteEvent, Performance } from "../performance";

/** Magnitudes of `size` samples from `start`, under a Blackman-Harris window, padded to `pad` times the size. */
export function spectrum(x: Float32Array, start: number, size: number, pad = 4): Float64Array {
  const n = size * pad;
  const re = new Float64Array(n), im = new Float64Array(n);
  const w = window("blackmanHarris", size);
  for (let i = 0; i < size; i++) re[i] = (x[start + i] ?? 0) * w[i]!;
  fft(n).forward(re, im);
  const out = new Float64Array(n / 2);
  // 0.35875 is the window's mean: a sine of amplitude 1 reads 1.
  for (let k = 0; k < n / 2; k++) out[k] = Math.hypot(re[k]!, im[k]!) / (size * 0.35875 * 0.5);
  return out;
}

/** The strongest peak within `cents` of `hz`: its frequency (parabola through the log magnitudes) and amplitude. */
export function peakNear(mags: Float64Array, sampleRate: number, hz: number, cents = 60): { hz: number; amp: number } {
  const perBin = sampleRate / (mags.length * 2);
  const lo = Math.max(1, Math.floor((hz * 2 ** (-cents / 1200)) / perBin));
  const hi = Math.min(mags.length - 2, Math.ceil((hz * 2 ** (cents / 1200)) / perBin));
  let k = lo;
  for (let i = lo; i <= hi; i++) if (mags[i]! > mags[k]!) k = i;
  const a = Math.log(mags[k - 1]! + 1e-30), b = Math.log(mags[k]! + 1e-30), c = Math.log(mags[k + 1]! + 1e-30);
  const shift = (0.5 * (a - c)) / (a - 2 * b + c || 1);
  return { hz: (k + shift) * perBin, amp: Math.exp(b - 0.25 * (a - c) * shift) };
}

export const cents = (hz: number, reference: number) => 1200 * Math.log2(hz / reference);

/** The amplitude-weighted mean frequency. */
export function centroid(mags: Float64Array, sampleRate: number): number {
  const perBin = sampleRate / (mags.length * 2);
  let sum = 0, weight = 0;
  for (let k = 1; k < mags.length; k++) {
    sum += k * perBin * mags[k]!;
    weight += mags[k]!;
  }
  return sum / weight;
}

export function rms(x: Float32Array, start = 0, end = x.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += x[i]! * x[i]!;
  return Math.sqrt(sum / Math.max(1, end - start));
}

/** Seconds for the partial at `hz` to fall 60 dB: a line through its level in dB, read every 50 ms from `from` to `to`. */
export function decayTime(x: Float32Array, sampleRate: number, hz: number, from: number, to: number): number {
  const size = 4096;
  const times: number[] = [], levels: number[] = [];
  for (let t = from; t + size / sampleRate <= to; t += 0.05) {
    const amp = peakNear(spectrum(x, Math.round(t * sampleRate), size, 2), sampleRate, hz, 80).amp;
    times.push(t);
    levels.push(20 * Math.log10(amp + 1e-30));
  }
  const n = times.length;
  const mt = times.reduce((a, b) => a + b, 0) / n, ml = levels.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (times[i]! - mt) * (levels[i]! - ml);
    den += (times[i]! - mt) ** 2;
  }
  return -60 / (num / den);
}

/** The largest change from one sample to the next. */
export function largestStep(x: Float32Array, start = 0, end = x.length): number {
  let most = 0;
  for (let i = Math.max(1, start); i < end; i++) most = Math.max(most, Math.abs(x[i]! - x[i - 1]!));
  return most;
}

/** The level in dB, against the strongest partial, of the strongest component that is not within `guard` hertz of
 *  a multiple of `hz`: what a tone holds that its harmonic series does not explain (aliasing, when the tone has no
 *  noise of its own). */
export function strongestStray(mags: Float64Array, sampleRate: number, hz: number, guard: number, fromHz = 20): number {
  const perBin = sampleRate / (mags.length * 2);
  let partial = 0, stray = 0;
  for (let k = Math.ceil(fromHz / perBin); k < mags.length; k++) {
    const f = k * perBin;
    const off = Math.abs(f - Math.round(f / hz) * hz);
    if (off <= guard) partial = Math.max(partial, mags[k]!);
    else stray = Math.max(stray, mags[k]!);
  }
  return 20 * Math.log10((stray + 1e-30) / (partial + 1e-30));
}

/** How sudden the rise of level is near `at` seconds: the largest ratio of the energy of one 5 ms window to the
 *  one before it, within 60 ms. An attack reads high; a joined note reads near 1. */
export function attackRatio(x: Float32Array, sampleRate: number, at: number): number {
  const size = Math.round(0.005 * sampleRate);
  let most = 0;
  for (let start = Math.round((at - 0.03) * sampleRate); start < (at + 0.03) * sampleRate; start += size >> 1) {
    most = Math.max(most, (rms(x, start, start + size) + 1e-6) / (rms(x, start - size, start) + 1e-6));
  }
  return most;
}

export const finite = (x: Float32Array) => x.every((v) => Number.isFinite(v));

/** A performance of one part. */
export function solo(instrument: InstrumentSpec, notes: NoteEvent[], duration: number, more: Partial<Performance> = {}): Performance {
  return { duration, parts: [{ id: "solo", instrument, notes }], seed: 7, ...more };
}

/** Fails with the first sample that differs. (A deep-equal of two long buffers that differ spends a minute on its message.) */
export function same(actual: Float32Array | undefined, expected: Float32Array | undefined, what = "samples"): void {
  if (!actual || !expected) throw new Error(`${what}: a buffer is missing`);
  if (actual.length !== expected.length) throw new Error(`${what}: ${actual.length} samples against ${expected.length}`);
  for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw new Error(`${what}: sample ${i} is ${actual[i]} against ${expected[i]}`);
}
