// The representations the other analyses read: mel bands, the tuning, chroma, and the per-frame spectral features.
import type { Pcm } from "../performance";
import { hzToPitch } from "../performance";
import type { Stft } from "../dsp/stft";
import { parabola, sizeFor, spectrogram } from "./common";

export interface FrameOptions {
  /** Window in samples. Default about 46 ms (2048 at 44.1 and 48 kHz). */
  size?: number;
  /** Samples between frames. Default a quarter of the window. */
  hop?: number;
}

const framing = (pcm: Pcm, o: FrameOptions, seconds = 0.046) => {
  const size = o.size ?? sizeFor(pcm.sampleRate, seconds);
  return { size, hop: o.hop ?? size >> 2 };
};

export interface MelSpectrogram {
  sampleRate: number;
  hop: number;
  /** Hz of each band's centre. */
  centres: number[];
  /** Per frame, the power per band. */
  power: Float32Array[];
}

const hzToMel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
const melToHz = (mel: number) => 700 * (10 ** (mel / 2595) - 1);

/** Triangular bands evenly spaced on the mel scale (Stevens, Volkmann & Newman, 1937; the 2595 log10 form). */
export function melBands(s: Stft, bands: number, fmin: number, fmax: number): { centres: number[]; apply(mag: Float32Array): Float32Array } {
  const lo = hzToMel(fmin);
  const hi = hzToMel(Math.min(fmax, s.sampleRate / 2));
  const edge = (i: number) => (melToHz(lo + ((hi - lo) * i) / (bands + 1)) * s.fftSize) / s.sampleRate;
  const first = new Int32Array(bands);
  const weights: Float32Array[] = [];
  for (let b = 0; b < bands; b++) {
    const a = edge(b), c = edge(b + 1), d = edge(b + 2);
    const from = Math.max(1, Math.ceil(a));
    const to = Math.min(s.bins - 1, Math.floor(d));
    const w = new Float32Array(Math.max(1, to - from + 1));
    for (let k = from; k <= to; k++) w[k - from] = k <= c ? (k - a) / Math.max(c - a, 1e-9) : (d - k) / Math.max(d - c, 1e-9);
    // A band narrower than one bin still reads its nearest bin.
    if (to < from) w[0] = 1;
    first[b] = to < from ? Math.min(s.bins - 1, Math.round(c)) : from;
    weights.push(w);
  }
  return {
    centres: Array.from({ length: bands }, (_, b) => (edge(b + 1) * s.sampleRate) / s.fftSize),
    apply(mag) {
      const out = new Float32Array(bands);
      for (let b = 0; b < bands; b++) {
        const w = weights[b]!;
        let p = 0;
        for (let i = 0, k = first[b]!; i < w.length; i++, k++) p += w[i]! * mag[k]! * mag[k]!;
        out[b] = p;
      }
      return out;
    },
  };
}

export function melSpectrogram(pcm: Pcm, options: FrameOptions & { bands?: number; fmin?: number; fmax?: number } = {}): MelSpectrogram {
  const { size, hop } = framing(pcm, options);
  const s = spectrogram(pcm, size, hop);
  const mel = melBands(s, options.bands ?? 64, options.fmin ?? 30, options.fmax ?? 16000);
  return { sampleRate: pcm.sampleRate, hop, centres: mel.centres, power: s.mag.map((m) => mel.apply(m)) };
}

export interface SpectralPeak {
  hz: number;
  /** Amplitude (1 is full scale). */
  amp: number;
}

/** The local maxima of one frame, each placed between bins by a parabola through its log amplitudes. */
export function framePeaks(s: Stft, mag: Float32Array, minHz: number, maxHz: number, floor: number): SpectralPeak[] {
  const lo = Math.max(1, Math.floor((minHz * s.fftSize) / s.sampleRate));
  const hi = Math.min(s.bins - 2, Math.ceil((maxHz * s.fftSize) / s.sampleRate));
  const peaks: SpectralPeak[] = [];
  for (let k = lo; k <= hi; k++) {
    const m = mag[k]!;
    if (m <= floor || m < mag[k - 1]! || m <= mag[k + 1]!) continue;
    const p = parabola(Math.log(mag[k - 1]! + 1e-12), Math.log(m), Math.log(mag[k + 1]! + 1e-12));
    peaks.push({ hz: ((k + p.offset) * s.sampleRate) / s.fftSize, amp: Math.exp(p.value) });
  }
  return peaks;
}

export interface Tuning {
  /** Cents the recording's pitches sit from A4 = 440 Hz, -50..50. */
  cents: number;
  /** The A4 the recording is tuned to. */
  hz: number;
  /** 0..1: how tightly the partials agree on one offset (0 for noise). */
  confidence: number;
}

const chromaFraming = (pcm: Pcm, o: FrameOptions) => {
  const size = o.size ?? sizeFor(pcm.sampleRate, 0.093);
  return { size, hop: o.hop ?? size >> 2 };
};

function peaksPerFrame(pcm: Pcm, o: FrameOptions): { s: Stft; peaks: SpectralPeak[][] } {
  const { size, hop } = chromaFraming(pcm, o);
  const s = spectrogram(pcm, size, hop);
  const peaks = s.mag.map((m) => {
    let top = 0;
    for (let k = 1; k < s.bins; k++) if (m[k]! > top) top = m[k]!;
    return framePeaks(s, m, 60, 5000, Math.max(top * 0.01, 1e-5));
  });
  return { s, peaks };
}

/** The offset every partial shares from the nearest equal-tempered pitch: the circular mean of the peaks'
 *  deviations, weighted by amplitude. */
export function tuning(pcm: Pcm, options: FrameOptions = {}): Tuning {
  const { peaks } = peaksPerFrame(pcm, options);
  let x = 0, y = 0, total = 0;
  for (const frame of peaks) {
    for (const p of frame) {
      const pitch = hzToPitch(p.hz);
      const angle = 2 * Math.PI * (pitch - Math.round(pitch));
      x += p.amp * Math.cos(angle);
      y += p.amp * Math.sin(angle);
      total += p.amp;
    }
  }
  if (total === 0) return { cents: 0, hz: 440, confidence: 0 };
  const cents = (Math.atan2(y, x) / (2 * Math.PI)) * 100;
  return { cents, hz: 440 * 2 ** (cents / 1200), confidence: Math.hypot(x, y) / total };
}

export interface Chroma {
  sampleRate: number;
  hop: number;
  tuning: Tuning;
  /** Per frame, 12 values from C: each frame's largest is 1 (a silent frame is zeros). */
  frames: Float32Array[];
  /** Per frame, the summed amplitude that went into it. */
  energy: Float32Array;
}

/** Pitch-class profiles from spectral peaks, on the recording's own tuning (the harmonic pitch class profile of
 *  Gómez, 2006, without its harmonic weighting): each peak adds its amplitude to the classes within a semitone. */
export function chroma(pcm: Pcm, options: FrameOptions & { tuning?: Tuning; minHz?: number; maxHz?: number } = {}): Chroma {
  const { s, peaks } = peaksPerFrame(pcm, options);
  const tune = options.tuning ?? tuning(pcm, options);
  const minHz = options.minHz ?? 60;
  const maxHz = options.maxHz ?? 5000;
  const energy = new Float32Array(peaks.length);
  const frames = peaks.map((frame, f) => {
    const c = new Float32Array(12);
    for (const p of frame) {
      if (p.hz < minHz || p.hz > maxHz) continue;
      const pitch = hzToPitch(p.hz) - tune.cents / 100;
      const near = Math.round(pitch);
      const d = pitch - near;
      const w = Math.cos((Math.PI / 2) * d) ** 2;
      const a = ((near % 12) + 12) % 12;
      const b = (a + (d > 0 ? 1 : 11)) % 12;
      c[a] = c[a]! + p.amp * w;
      c[b] = c[b]! + p.amp * (1 - w);
      energy[f] = energy[f]! + p.amp;
    }
    let top = 0;
    for (let i = 0; i < 12; i++) top = Math.max(top, c[i]!);
    if (top > 0) for (let i = 0; i < 12; i++) c[i] = c[i]! / top;
    return c;
  });
  return { sampleRate: pcm.sampleRate, hop: s.hop, tuning: tune, frames, energy };
}

export interface SpectralFeatures {
  sampleRate: number;
  hop: number;
  /** Hz: the spectrum's centre of mass (brightness). */
  centroid: Float32Array;
  /** Hz: the standard deviation around the centroid. */
  spread: Float32Array;
  /** 0..1: geometric over arithmetic mean of the power (1 is white noise, near 0 is a few sines). */
  flatness: Float32Array;
  /** Hz under which 85% of the power lies. */
  rolloff: Float32Array;
  /** The rise of the spectrum from the frame before, over this frame's size (0..1). */
  flux: Float32Array;
}

export function spectralFeatures(pcm: Pcm, options: FrameOptions = {}): SpectralFeatures {
  const { size, hop } = framing(pcm, options);
  const s = spectrogram(pcm, size, hop);
  const n = s.mag.length;
  const out: SpectralFeatures = { sampleRate: pcm.sampleRate, hop, centroid: new Float32Array(n), spread: new Float32Array(n), flatness: new Float32Array(n), rolloff: new Float32Array(n), flux: new Float32Array(n) };
  const hzPerBin = s.sampleRate / s.fftSize;
  for (let f = 0; f < n; f++) {
    const m = s.mag[f]!;
    const before = f > 0 ? s.mag[f - 1]! : m;
    let total = 0, first = 0, logSum = 0, rise = 0, norm = 0;
    for (let k = 1; k < s.bins; k++) {
      const p = m[k]! * m[k]!;
      total += p;
      first += p * k;
      logSum += Math.log(p + 1e-20);
      const d = m[k]! - before[k]!;
      if (d > 0) rise += d * d;
      norm += p;
    }
    if (total < 1e-14) continue;
    const centre = first / total;
    let second = 0, acc = 0, roll = s.bins - 1;
    for (let k = 1; k < s.bins; k++) {
      const p = m[k]! * m[k]!;
      second += p * (k - centre) ** 2;
      if (acc < 0.85 * total && acc + p >= 0.85 * total) roll = k;
      acc += p;
    }
    out.centroid[f] = centre * hzPerBin;
    out.spread[f] = Math.sqrt(second / total) * hzPerBin;
    out.flatness[f] = Math.exp(logSum / (s.bins - 1)) / (total / (s.bins - 1));
    out.rolloff[f] = roll * hzPerBin;
    out.flux[f] = Math.min(1, Math.sqrt(rise / norm));
  }
  return out;
}
