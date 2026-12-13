// The short-time Fourier transform and its inverse. Frame f is centred on sample f * hop (the sound is padded by
// half a window at each end), so a frame's time is f * hop / sampleRate with no half-window bias.
import { fft, nextPowerOfTwo, window as makeWindow, type WindowName } from "../fft";
import type { Pcm } from "../performance";
import { mono } from "../wav";

export interface StftOptions {
  /** Window length in samples. Default 2048. */
  size?: number;
  /** Samples between frames. Default size / 4. */
  hop?: number;
  window?: WindowName;
  /** Transform length when it is longer than the window (zero padding). Default: the window's power of two. */
  fftSize?: number;
  /** Keep the phase (the inverse needs it). Default false. */
  phase?: boolean;
  /** One channel by index. Default: the channels' mean. */
  channel?: number;
}

export interface Stft {
  sampleRate: number;
  size: number;
  fftSize: number;
  hop: number;
  window: WindowName;
  /** Samples of the source. */
  length: number;
  bins: number;
  /** Per frame, the amplitude per bin: a sine of amplitude 1 at a bin's centre reads 1. */
  mag: Float32Array[];
  /** Per frame, radians per bin. Present when asked. */
  phase?: Float32Array[];
}

export const frameTime = (s: { hop: number; sampleRate: number }, frame: number) => (frame * s.hop) / s.sampleRate;
export const binHz = (s: { fftSize: number; sampleRate: number }, bin: number) => (bin * s.sampleRate) / s.fftSize;

export function stft(pcm: Pcm, options: StftOptions = {}): Stft {
  const x = options.channel === undefined ? mono(pcm) : pcm.channels[options.channel]!;
  const size = options.size ?? 2048;
  const hop = options.hop ?? size >> 2;
  const name = options.window ?? "hann";
  const fftSize = Math.max(nextPowerOfTwo(size), options.fftSize ?? 0);
  const w = makeWindow(name, size);
  let sum = 0;
  for (let i = 0; i < size; i++) sum += w[i]!;
  const scale = 2 / sum;
  const plan = fft(fftSize);
  const bins = fftSize / 2 + 1;
  const frames = Math.floor(x.length / hop) + 1;
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const half = size >> 1;
  const mag: Float32Array[] = new Array(frames);
  const phase: Float32Array[] | undefined = options.phase ? new Array(frames) : undefined;
  for (let f = 0; f < frames; f++) {
    const start = f * hop - half;
    re.fill(0);
    im.fill(0);
    const from = Math.max(0, -start);
    const to = Math.min(size, x.length - start);
    for (let i = from; i < to; i++) re[i] = x[start + i]! * w[i]!;
    plan.forward(re, im);
    const m = new Float32Array(bins);
    for (let k = 0; k < bins; k++) m[k] = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!) * scale;
    mag[f] = m;
    if (phase) {
      const p = new Float32Array(bins);
      for (let k = 0; k < bins; k++) p[k] = Math.atan2(im[k]!, re[k]!);
      phase[f] = p;
    }
  }
  return { sampleRate: pcm.sampleRate, size, fftSize, hop, window: name, length: x.length, bins, mag, phase };
}

/** Overlap-add with the analysis window as the synthesis window, divided by the windows' summed squares: exact
 *  for an unchanged transform, and the least-squares sound for a changed one (Griffin & Lim, 1984). */
export function istft(s: Stft, phase: Float32Array[] | undefined = s.phase): Pcm {
  if (!phase) throw new Error("istft needs the phase: ask stft for { phase: true }");
  const { size, fftSize, hop } = s;
  const w = makeWindow(s.window, size);
  let sum = 0;
  for (let i = 0; i < size; i++) sum += w[i]!;
  const unscale = sum / 2;
  const plan = fft(fftSize);
  const half = size >> 1;
  const out = new Float64Array(s.length);
  const norm = new Float64Array(s.length);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let f = 0; f < s.mag.length; f++) {
    const m = s.mag[f]!;
    const p = phase[f]!;
    for (let k = 0; k < s.bins; k++) {
      const a = m[k]! * unscale;
      re[k] = a * Math.cos(p[k]!);
      im[k] = a * Math.sin(p[k]!);
    }
    for (let k = 1; k < s.bins - 1; k++) {
      re[fftSize - k] = re[k]!;
      im[fftSize - k] = -im[k]!;
    }
    plan.inverse(re, im);
    const start = f * hop - half;
    const from = Math.max(0, -start);
    const to = Math.min(size, s.length - start);
    for (let i = from; i < to; i++) {
      out[start + i] = out[start + i]! + re[i]! * w[i]!;
      norm[start + i] = norm[start + i]! + w[i]! * w[i]!;
    }
  }
  const y = new Float32Array(s.length);
  for (let i = 0; i < y.length; i++) y[i] = norm[i]! > 1e-9 ? out[i]! / norm[i]! : 0;
  return { sampleRate: s.sampleRate, channels: [y] };
}
