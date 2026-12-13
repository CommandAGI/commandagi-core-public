// The constant-Q transform: bins spaced by a fixed musical interval, each with a window as many periods long as
// the others. Method: Brown & Puckette (1992) spectral kernels, used one octave at a time on a sound halved in
// rate between octaves (Schörkhuber & Klapuri, 2010), so every octave costs one small transform per frame.
import { fft, nextPowerOfTwo } from "../fft";
import type { Pcm } from "../performance";
import { mono } from "../wav";

export interface CqtOptions {
  /** Default 36 (a third of a semitone). */
  binsPerOctave?: number;
  /** Default 8, or as many as fit under 0.4 of the sample rate. */
  octaves?: number;
  /** Hz of the lowest bin. Default C1 (32.70 Hz) moved by `tuningCents`. */
  fmin?: number;
  tuningCents?: number;
  /** Samples between frames at the sound's rate: a multiple of 2^(octaves-1). Default about 12 ms. */
  hop?: number;
  /** A window shorter than the constant-Q one by this factor trades pitch sharpness for time sharpness. Default 1. */
  qScale?: number;
}

export interface Cqt {
  sampleRate: number;
  hop: number;
  binsPerOctave: number;
  fmin: number;
  bins: number;
  /** Per frame, the amplitude per bin, lowest pitch first: a sine of amplitude 1 at a bin's centre reads 1. */
  mag: Float32Array[];
}

export const cqtBinHz = (c: { fmin: number; binsPerOctave: number }, bin: number) => c.fmin * 2 ** (bin / c.binsPerOctave);
/** The MIDI pitch of a bin (fractions for bins between semitones). */
export const cqtBinPitch = (c: { fmin: number; binsPerOctave: number }, bin: number) => 69 + 12 * Math.log2(cqtBinHz(c, bin) / 440);

const HALF_TAPS = 31;
let halfband: Float64Array | null = null;

// A low-pass at a quarter of the rate: the band an octave keeps is under 0.2 of the rate, and what would fold
// into it is above 0.3. 63 Blackman-windowed taps put that 70 dB down.
function halve(x: Float32Array): Float32Array {
  if (!halfband) {
    halfband = new Float64Array(2 * HALF_TAPS + 1);
    for (let i = -HALF_TAPS; i <= HALF_TAPS; i++) {
      const sinc = i === 0 ? 0.5 : Math.sin(Math.PI * i * 0.5) / (Math.PI * i);
      const a = (Math.PI * (i + HALF_TAPS)) / HALF_TAPS;
      halfband[i + HALF_TAPS] = sinc * (0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a));
    }
  }
  const h = halfband;
  const n = x.length >> 1;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const centre = 2 * i;
    let acc = h[HALF_TAPS]! * x[centre]!;
    // Every second tap of a half-band filter is zero.
    for (let k = 1; k <= HALF_TAPS; k += 2) {
      const a = centre - k;
      const b = centre + k;
      acc += h[HALF_TAPS + k]! * ((a >= 0 ? x[a]! : 0) + (b < x.length ? x[b]! : 0));
    }
    y[i] = acc;
  }
  return y;
}

interface Kernel {
  size: number;
  /** Per bin of the octave: the transform bins it reads and their conjugated weights. */
  index: Int32Array[];
  re: Float32Array[];
  im: Float32Array[];
}

function kernelOf(sampleRate: number, lowestHz: number, binsPerOctave: number, qScale: number): Kernel {
  const q = qScale / (2 ** (1 / binsPerOctave) - 1);
  const size = nextPowerOfTwo(Math.ceil((q * sampleRate) / lowestHz));
  const plan = fft(size);
  const kernel: Kernel = { size, index: [], re: [], im: [] };
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let b = 0; b < binsPerOctave; b++) {
    const hz = lowestHz * 2 ** (b / binsPerOctave);
    const n = Math.ceil((q * sampleRate) / hz);
    re.fill(0);
    im.fill(0);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    const start = (size - n) >> 1;
    for (let i = 0; i < n; i++) {
      const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)) / sum;
      const phase = (2 * Math.PI * hz * (start + i - size / 2)) / sampleRate;
      re[start + i] = w * Math.cos(phase);
      im[start + i] = w * Math.sin(phase);
    }
    plan.forward(re, im);
    let peak = 0;
    for (let k = 0; k < size; k++) peak = Math.max(peak, Math.hypot(re[k]!, im[k]!));
    const keep: number[] = [];
    for (let k = 0; k < size; k++) if (Math.hypot(re[k]!, im[k]!) > peak * 0.003) keep.push(k);
    kernel.index.push(Int32Array.from(keep));
    // Twice the correlation, over the transform's length: a real sine of amplitude 1 then reads 1.
    kernel.re.push(Float32Array.from(keep, (k) => (2 * re[k]!) / size));
    kernel.im.push(Float32Array.from(keep, (k) => (-2 * im[k]!) / size));
  }
  return kernel;
}

export function cqt(pcm: Pcm, options: CqtOptions = {}): Cqt {
  const binsPerOctave = options.binsPerOctave ?? 36;
  const fmin = options.fmin ?? 32.703195662574829 * 2 ** ((options.tuningCents ?? 0) / 1200);
  const octaves = Math.max(1, Math.min(options.octaves ?? 8, Math.floor(Math.log2((0.4 * pcm.sampleRate) / fmin))));
  const step = 2 ** (octaves - 1);
  const hop = Math.max(step, Math.round((options.hop ?? 2 ** Math.round(Math.log2(pcm.sampleRate * 0.0116))) / step) * step);
  let x = mono(pcm);
  const frames = Math.floor(x.length / hop) + 1;
  const bins = binsPerOctave * octaves;
  const mag: Float32Array[] = Array.from({ length: frames }, () => new Float32Array(bins));
  const kernel = kernelOf(pcm.sampleRate, fmin * 2 ** (octaves - 1), binsPerOctave, options.qScale ?? 1);
  const size = kernel.size;
  const plan = fft(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let o = octaves - 1; o >= 0; o--) {
    const octaveHop = hop >> (octaves - 1 - o);
    for (let f = 0; f < frames; f++) {
      const start = f * octaveHop - size / 2;
      const from = Math.max(0, -start);
      const to = Math.min(size, x.length - start);
      re.fill(0);
      im.fill(0);
      for (let i = from; i < to; i++) re[i] = x[start + i]!;
      plan.forward(re, im);
      const row = mag[f]!;
      for (let b = 0; b < binsPerOctave; b++) {
        const index = kernel.index[b]!;
        const kr = kernel.re[b]!;
        const ki = kernel.im[b]!;
        let ar = 0;
        let ai = 0;
        for (let j = 0; j < index.length; j++) {
          const k = index[j]!;
          ar += re[k]! * kr[j]! - im[k]! * ki[j]!;
          ai += re[k]! * ki[j]! + im[k]! * kr[j]!;
        }
        row[o * binsPerOctave + b] = Math.sqrt(ar * ar + ai * ai);
      }
    }
    if (o > 0) x = halve(x);
  }
  return { sampleRate: pcm.sampleRate, hop, binsPerOctave, fmin, bins, mag };
}
