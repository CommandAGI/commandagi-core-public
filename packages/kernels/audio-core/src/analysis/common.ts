// What the analysis files share: the mono mix and the spectrograms of a sound (kept while the sound is alive, so
// one `analyze` transforms a sound once per resolution), small statistics, and the names of pitches and bands.
import type { Pcm } from "../performance";
import { mono } from "../wav";
import { stft, type Stft } from "../dsp/stft";

const monos = new WeakMap<Pcm, Float32Array>();
const spectra = new WeakMap<Pcm, Map<string, Stft>>();

export function monoOf(pcm: Pcm): Float32Array {
  let m = monos.get(pcm);
  if (!m) monos.set(pcm, (m = mono(pcm)));
  return m;
}

/** The magnitude spectrogram of the mono mix (hann). */
export function spectrogram(pcm: Pcm, size: number, hop: number): Stft {
  let kept = spectra.get(pcm);
  if (!kept) spectra.set(pcm, (kept = new Map()));
  const key = `${size}/${hop}`;
  let s = kept.get(key);
  if (!s) kept.set(key, (s = stft({ sampleRate: pcm.sampleRate, channels: [monoOf(pcm)] }, { size, hop })));
  return s;
}

/** A power of two near `seconds` of sound, so the methods keep their time scale at any sample rate. */
export const sizeFor = (sampleRate: number, seconds: number) => 2 ** Math.round(Math.log2(sampleRate * seconds));

export const durationOf = (pcm: Pcm) => (pcm.channels[0]?.length ?? 0) / pcm.sampleRate;
export const db = (amplitude: number) => 20 * Math.log10(Math.max(amplitude, 1e-10));
export const powerDb = (power: number) => 10 * Math.log10(Math.max(power, 1e-20));
export const round = (v: number, digits = 2) => {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
};
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function percentile(values: ArrayLike<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values as ArrayLike<number>).sort();
  const at = p * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

export const median = (values: ArrayLike<number>) => percentile(values, 0.5);

export function mean(values: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < values.length; i++) s += values[i]!;
  return values.length ? s / values.length : 0;
}

/** The vertex of the parabola through three equally spaced values: its offset from the middle one (-0.5..0.5)
 *  and its height. */
export function parabola(a: number, b: number, c: number): { offset: number; value: number } {
  const d = a - 2 * b + c;
  if (d === 0) return { offset: 0, value: b };
  const offset = clamp((0.5 * (a - c)) / d, -0.5, 0.5);
  return { offset, value: b - 0.25 * (a - c) * offset };
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export const pitchClassName = (pc: number) => NAMES[((Math.round(pc) % 12) + 12) % 12]!;
/** "F#4" for 66. */
export const pitchName = (pitch: number) => `${pitchClassName(pitch)}${Math.floor(Math.round(pitch) / 12) - 1}`;

export interface Band {
  name: string;
  lo: number;
  hi: number;
}

/** Octave bands named by their centres, the ones a mix is talked about in. */
export function octaveBands(sampleRate: number): Band[] {
  const edges = [22, 44, 88, 177, 354, 707, 1414, 2828, 5657, 11314, 22627];
  const names = ["31", "63", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];
  const bands: Band[] = [];
  for (let i = 0; i < names.length; i++) if (edges[i]! * 1.2 < sampleRate / 2) bands.push({ name: names[i]!, lo: edges[i]!, hi: Math.min(edges[i + 1]!, sampleRate / 2) });
  return bands;
}

/** Each band's power per frame (the sum of its bins' squared amplitudes). */
export function bandPowers(s: Stft, bands: readonly Band[]): Float32Array[] {
  const ranges = bands.map((b) => [Math.max(1, Math.ceil((b.lo * s.fftSize) / s.sampleRate)), Math.min(s.bins - 1, Math.ceil((b.hi * s.fftSize) / s.sampleRate) - 1)] as const);
  return s.mag.map((m) => {
    const out = new Float32Array(bands.length);
    for (let b = 0; b < bands.length; b++) {
      let p = 0;
      const [lo, hi] = ranges[b]!;
      for (let k = lo; k <= hi; k++) p += m[k]! * m[k]!;
      out[b] = p;
    }
    return out;
  });
}

/** A sliding median over `width` (odd) values. The ends use the values there are. */
export function slidingMedian(x: ArrayLike<number>, width: number, out = new Float32Array(x.length)): Float32Array {
  const n = x.length;
  const half = width >> 1;
  const sorted = new Float64Array(width + 1);
  let count = 0;
  const insert = (v: number) => {
    let i = count++;
    while (i > 0 && sorted[i - 1]! > v) {
      sorted[i] = sorted[i - 1]!;
      i--;
    }
    sorted[i] = v;
  };
  const remove = (v: number) => {
    let i = 0;
    while (i < count - 1 && sorted[i]! !== v) i++;
    for (count--; i < count; i++) sorted[i] = sorted[i + 1]!;
  };
  for (let i = 0; i < Math.min(half, n); i++) insert(x[i]!);
  for (let i = 0; i < n; i++) {
    if (i + half < n) insert(x[i + half]!);
    if (i - half - 1 >= 0) remove(x[i - half - 1]!);
    out[i] = sorted[count >> 1]!;
  }
  return out;
}
