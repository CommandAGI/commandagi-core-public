// Harmonic and percussive parts. A held tone is a horizontal line in the spectrogram and a hit is a vertical
// one: a median along time keeps the first and removes the second, a median along frequency does the reverse
// (Fitzgerald, 2010).
import type { Pcm } from "../performance";
import { istft, stft, type Stft } from "../dsp/stft";
import { sizeFor, slidingMedian, spectrogram } from "./common";

export interface HpssOptions {
  /** Window and hop in samples. Defaults about 46 ms and 11.6 ms. */
  size?: number;
  hop?: number;
  /** Seconds of the median along time. Default 0.2. */
  harmonicSeconds?: number;
  /** Hz of the median along frequency. Default 360. */
  percussiveHz?: number;
}

export interface Hpss {
  harmonic: Pcm;
  percussive: Pcm;
  /** The share of the sound's energy in the percussive part, 0..1. */
  percussiveShare: number;
}

/** Per frame and bin, the harmonic part's share of the power (a soft mask: H² / (H² + P²)). */
export function harmonicMask(s: Stft, options: HpssOptions = {}): Float32Array[] {
  const frames = s.mag.length;
  const wide = Math.max(3, Math.round(((options.harmonicSeconds ?? 0.2) * s.sampleRate) / s.hop) | 1);
  const tall = Math.max(3, Math.round(((options.percussiveHz ?? 360) * s.fftSize) / s.sampleRate) | 1);
  const mask: Float32Array[] = Array.from({ length: frames }, () => new Float32Array(s.bins));
  const column = new Float32Array(frames);
  const smooth = new Float32Array(frames);
  for (let k = 0; k < s.bins; k++) {
    for (let f = 0; f < frames; f++) column[f] = s.mag[f]![k]!;
    slidingMedian(column, wide, smooth);
    for (let f = 0; f < frames; f++) mask[f]![k] = smooth[f]!;
  }
  const row = new Float32Array(s.bins);
  for (let f = 0; f < frames; f++) {
    slidingMedian(s.mag[f]!, tall, row);
    const m = mask[f]!;
    for (let k = 0; k < s.bins; k++) {
      const h = m[k]! * m[k]!, p = row[k]! * row[k]!;
      m[k] = h + p > 0 ? h / (h + p) : 0.5;
    }
  }
  return mask;
}

/** The percussive part's share of the energy, without making the two sounds. */
export function percussiveShare(pcm: Pcm, options: HpssOptions = {}): number {
  const size = options.size ?? sizeFor(pcm.sampleRate, 0.046);
  const s = spectrogram(pcm, size, options.hop ?? size >> 2);
  const mask = harmonicMask(s, options);
  let total = 0, percussive = 0;
  for (let f = 0; f < s.mag.length; f++) {
    for (let k = 1; k < s.bins; k++) {
      const p = s.mag[f]![k]! ** 2;
      total += p;
      percussive += p * (1 - mask[f]![k]!);
    }
  }
  return total > 0 ? percussive / total : 0;
}

/** Both parts as sound, channel by channel. The two add up to the input. */
export function hpss(pcm: Pcm, options: HpssOptions = {}): Hpss {
  const size = options.size ?? sizeFor(pcm.sampleRate, 0.046);
  const hop = options.hop ?? size >> 2;
  const harmonic: Float32Array[] = [], percussive: Float32Array[] = [];
  let total = 0, hit = 0;
  for (let c = 0; c < pcm.channels.length; c++) {
    const s = stft(pcm, { size, hop, phase: true, channel: c });
    const mask = harmonicMask(s, options);
    const h: Stft = { ...s, mag: s.mag.map((m, f) => m.map((v, k) => v * mask[f]![k]!)) };
    const p: Stft = { ...s, mag: s.mag.map((m, f) => m.map((v, k) => v * (1 - mask[f]![k]!))) };
    harmonic.push(istft(h).channels[0]!);
    percussive.push(istft(p).channels[0]!);
    for (let i = 0; i < harmonic[c]!.length; i++) {
      total += pcm.channels[c]![i]! ** 2;
      hit += percussive[c]![i]! ** 2;
    }
  }
  return { harmonic: { sampleRate: pcm.sampleRate, channels: harmonic }, percussive: { sampleRate: pcm.sampleRate, channels: percussive }, percussiveShare: total > 0 ? hit / total : 0 };
}
