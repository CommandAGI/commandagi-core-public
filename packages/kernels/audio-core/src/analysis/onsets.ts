// Onsets: where sounds start. Three detection functions (a rise of the log spectrum, a rise of the
// high-frequency content, and the complex-domain deviation), one peak picker with an adaptive threshold.
import type { Pcm } from "../performance";
import { stft } from "../dsp/stft";
import { monoOf, parabola, sizeFor, spectrogram } from "./common";
import { melBands } from "./spectra";

export type OnsetMethod = "flux" | "hfc" | "complex";

export interface OnsetEnvelope {
  method: OnsetMethod;
  sampleRate: number;
  hop: number;
  /** Per frame, how much new sound starts there (no unit; compare within one envelope). */
  values: Float32Array;
}

export interface OnsetOptions {
  method?: OnsetMethod;
  /** Window and hop in samples. Defaults about 46 ms and 11.6 ms: a shorter window lets the partials of a low
   *  note beat inside one bin, and the beats read as onsets. */
  size?: number;
  hop?: number;
  /** The share of the strong level near a peak that it must rise over its surroundings. Default 0.08; lower
   *  finds softer onsets and more false ones. */
  sensitivity?: number;
  /** Seconds two onsets are apart at least. Default 0.03. */
  minGap?: number;
}

export interface Onset {
  t: number;
  /** 0..1 against the strongest onset of the sound. */
  strength: number;
  /** A guess from how evenly the new sound fills the spectrum. */
  kind: "percussive" | "pitched";
  /** 0..1: the evenness itself (a noise burst is near 1, a sine near 0). */
  noisiness: number;
}

const framing = (pcm: Pcm, o: OnsetOptions) => {
  const size = o.size ?? sizeFor(pcm.sampleRate, 0.046);
  return { size, hop: o.hop ?? size >> 2 };
};

/** `flux`: the summed rise of the log amplitude in 64 mel bands (spectral flux, Dixon 2006, in the banded log
 *  form of Böck, Krebs & Schedl 2012). In bands, a tone's start counts beside a drum's. Each band is compared
 *  with the largest of its neighbours in the frame before, so a vibrato that moves a partial to the next band
 *  is not a new sound (the maximum filter of Böck & Widmer, 2013).
 *  `hfc`: the rise of the bin-weighted power (Masri, 1996), strong on percussion.
 *  `complex`: the distance of each bin from the value its last two frames predict, counted where the
 *  magnitude rises (Bello et al., 2004; Dixon, 2006), which also sees a new pitch with no rise in level. */
export function onsetEnvelope(pcm: Pcm, options: OnsetOptions = {}): OnsetEnvelope {
  const method = options.method ?? "flux";
  const { size, hop } = framing(pcm, options);
  if (method === "complex") {
    const s = stft({ sampleRate: pcm.sampleRate, channels: [monoOf(pcm)] }, { size, hop, phase: true });
    const values = new Float32Array(s.mag.length);
    for (let f = 2; f < s.mag.length; f++) {
      const m = s.mag[f]!, m1 = s.mag[f - 1]!, p = s.phase![f]!, p1 = s.phase![f - 1]!, p2 = s.phase![f - 2]!;
      let sum = 0;
      for (let k = 1; k < s.bins; k++) {
        if (m[k]! < m1[k]!) continue;
        const expected = 2 * p1[k]! - p2[k]!;
        const dr = m[k]! * Math.cos(p[k]!) - m1[k]! * Math.cos(expected);
        const di = m[k]! * Math.sin(p[k]!) - m1[k]! * Math.sin(expected);
        sum += Math.sqrt(dr * dr + di * di);
      }
      values[f] = sum;
    }
    return { method, sampleRate: pcm.sampleRate, hop, values };
  }
  const s = spectrogram(pcm, size, hop);
  const values = new Float32Array(s.mag.length);
  if (method === "hfc") {
    let before = 0;
    for (let f = 0; f < s.mag.length; f++) {
      const m = s.mag[f]!;
      let sum = 0;
      for (let k = 1; k < s.bins; k++) sum += k * m[k]! * m[k]!;
      const now = Math.log(1 + 1e4 * sum);
      values[f] = Math.max(0, now - before);
      before = now;
    }
    return { method, sampleRate: pcm.sampleRate, hop, values };
  }
  const mel = melBands(s, 64, 30, 16000);
  // Silence is taken to come before the first frame: a recording that starts with a sound starts with an onset.
  let before: Float32Array = new Float32Array(64);
  const power = new Float64Array(s.mag.length);
  for (let f = 0; f < s.mag.length; f++) {
    const now = mel.apply(s.mag[f]!);
    let sum = 0;
    for (let b = 0; b < now.length; b++) {
      power[f] = power[f]! + now[b]!;
      now[b] = Math.log(1 + 100 * Math.sqrt(now[b]!));
    }
    for (let b = 0; b < now.length; b++) {
      const reference = Math.max(before[Math.max(0, b - 1)]!, before[b]!, before[Math.min(now.length - 1, b + 1)]!);
      if (now[b]! > reference) sum += now[b]! - reference;
    }
    values[f] = sum;
    before = now;
  }
  // A sound that is cut off spreads over the spectrum while the cut is in the window. That rise is an end, not
  // a start: no onset where the level two frames on is under 0.7 of the level one frame back.
  for (let f = 1; f < values.length; f++) if (power[Math.min(values.length - 1, f + 2)]! < 0.7 * power[f - 1]!) values[f] = 0;
  return { method, sampleRate: pcm.sampleRate, hop, values };
}

/** A frame is an onset when it is the largest within 30 ms and stands over the mean of the 100 ms before and
 *  70 ms after it by `sensitivity` of the strong level near it: the envelope's largest value within 4 s, and not
 *  under a quarter of the largest of the whole sound (so a quiet passage keeps its onsets and a held tone's
 *  ripple is not one). */
export function pickPeaks(values: ArrayLike<number>, framesPerSecond: number, sensitivity: number, minGap: number): number[] {
  const n = values.length;
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, values[i]!);
  if (top <= 0) return [];
  const block = Math.max(1, Math.round(framesPerSecond));
  const blockTop = new Float64Array(Math.ceil(n / block));
  for (let i = 0; i < n; i++) blockTop[Math.floor(i / block)] = Math.max(blockTop[Math.floor(i / block)]!, values[i]!);
  const deltaAt = (i: number) => {
    const b = Math.floor(i / block);
    let local = 0;
    for (let j = Math.max(0, b - 4); j <= Math.min(blockTop.length - 1, b + 4); j++) local = Math.max(local, blockTop[j]!);
    return sensitivity * Math.max(local, 0.25 * top);
  };
  const near = Math.max(1, Math.round(0.03 * framesPerSecond));
  const pre = Math.max(1, Math.round(0.1 * framesPerSecond));
  const post = Math.max(1, Math.round(0.07 * framesPerSecond));
  const gap = Math.max(1, Math.round(minGap * framesPerSecond));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + values[i]!;
  const peaks: number[] = [];
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    const delta = deltaAt(i);
    if (v <= delta || i - last < gap) continue;
    let highest = true;
    for (let j = Math.max(0, i - near); j <= Math.min(n - 1, i + near) && highest; j++) if (values[j]! > v || (values[j]! === v && j < i)) highest = false;
    if (!highest) continue;
    const a = Math.max(0, i - pre), b = Math.min(n, i + post + 1);
    if (v < (prefix[b]! - prefix[a]!) / (b - a) + delta) continue;
    peaks.push(i);
    last = i;
  }
  return peaks;
}

export function onsets(pcm: Pcm, options: OnsetOptions = {}): Onset[] {
  const env = onsetEnvelope(pcm, options);
  const { size, hop } = framing(pcm, options);
  const fps = pcm.sampleRate / hop;
  const peaks = pickPeaks(env.values, fps, options.sensitivity ?? 0.08, options.minGap ?? 0.03);
  const s = spectrogram(pcm, size, hop);
  let top = 0;
  for (const p of peaks) top = Math.max(top, env.values[p]!);
  return peaks.map((p) => {
    const noisiness = riseFlatness(s.mag[Math.max(0, p - 2)]!, s.mag[Math.min(s.mag.length - 1, p + 2)]!);
    const at = p > 0 && p < env.values.length - 1 ? p + parabola(env.values[p - 1]!, env.values[p]!, env.values[p + 1]!).offset : p;
    return { t: Math.max(0, (at * hop) / pcm.sampleRate), strength: env.values[p]! / top, kind: noisiness > 0.25 ? "percussive" : "pitched", noisiness };
  });
}

// The new sound's power is averaged in 32 equal bands first, so a noise burst reads as flat in spite of its
// random bins, and a tone reads as a few full bands among empty ones.
function riseFlatness(before: Float32Array, after: Float32Array): number {
  const bands = 32;
  const width = Math.floor((after.length - 1) / bands);
  let logSum = 0, sum = 0;
  for (let b = 0; b < bands; b++) {
    let p = 0;
    for (let k = 1 + b * width; k < 1 + (b + 1) * width; k++) {
      const d = after[k]! - before[k]!;
      if (d > 0) p += d * d;
    }
    logSum += Math.log(p + 1e-14);
    sum += p;
  }
  return sum <= 0 ? 0 : Math.min(1, Math.exp(logSum / bands) / (sum / bands + 1e-14));
}
