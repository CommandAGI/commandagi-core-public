// Pitch: the fundamental of one voice over time, the pitches that sound together in each frame, and the notes
// they make.
import { fft } from "../fft";
import type { Curve, NoteEvent, Pcm } from "../performance";
import { hzToPitch, pitchToHz } from "../performance";
import type { Stft } from "../dsp/stft";
import { clamp, median, monoOf, parabola, round, sizeFor, spectrogram } from "./common";
import { harmonicMask } from "./hpss";
import { onsets, type Onset } from "./onsets";

export interface F0Options {
  /** Default 55..1800 Hz. The window is as long as two periods of `minHz` need. */
  minHz?: number;
  maxHz?: number;
  /** Samples between frames. Default about 5.8 ms. */
  hop?: number;
}

export interface F0Track {
  sampleRate: number;
  hop: number;
  /** Per frame, the MIDI pitch (fractions), or 0 where no voice sounds. */
  pitch: Float32Array;
  /** Per frame, 0..1: how periodic the frame is at that pitch. */
  confidence: Float32Array;
  /** Per frame, the level of the sound, dB. */
  levelDb: Float32Array;
}

// Thresholds of the difference function's dip are drawn from this distribution (a beta of mean 0.15 in 50
// steps), as pYIN does, so each dip gets the chance that it is the period instead of one hard cut.
const THRESHOLDS = (() => {
  const steps = 50;
  const weight = new Float64Array(steps);
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const s = (i + 1) / steps;
    weight[i] = s ** 1 * (1 - s) ** (2 / 0.15 - 3);
    sum += weight[i]!;
  }
  for (let i = 0; i < steps; i++) weight[i] = weight[i]! / sum;
  return weight;
})();

interface Candidate {
  pitch: number;
  logP: number;
  dip: number;
}

/** One voice's fundamental. Method: the cumulative-mean-normalized difference function of YIN (de Cheveigné &
 *  Kawahara, 2002); every dip is a candidate with a probability (pYIN, Mauch & Dixon, 2014); a Viterbi path
 *  through the candidates and "no voice" picks the smoothest likely line. */
export function f0(pcm: Pcm, options: F0Options = {}): F0Track {
  const x = monoOf(pcm);
  const sr = pcm.sampleRate;
  const minHz = options.minHz ?? 55, maxHz = options.maxHz ?? 1800;
  const maxLag = Math.ceil(sr / minHz) + 2;
  const minLag = Math.max(2, Math.floor(sr / maxHz));
  const w = maxLag;
  const size = 2 ** Math.ceil(Math.log2(w + maxLag + 1));
  const hop = options.hop ?? sizeFor(sr, 0.0058);
  const frames = Math.floor(x.length / hop) + 1;
  const plan = fft(size);
  const ar = new Float64Array(size), ai = new Float64Array(size), br = new Float64Array(size), bi = new Float64Array(size);
  const d = new Float64Array(maxLag + 1);
  const frame = new Float64Array(w + maxLag);
  const candidates: Candidate[][] = new Array(frames);
  const levelDb = new Float32Array(frames);
  const half = (w + maxLag) >> 1;
  for (let f = 0; f < frames; f++) {
    const start = f * hop - half;
    ar.fill(0); ai.fill(0); br.fill(0); bi.fill(0);
    let power = 0;
    for (let i = 0; i < w + maxLag; i++) {
      const v = start + i >= 0 && start + i < x.length ? x[start + i]! : 0;
      br[i] = v;
      frame[i] = v;
      if (i < w) ar[i] = v;
      power += v * v;
    }
    levelDb[f] = 10 * Math.log10(power / (w + maxLag) + 1e-12);
    candidates[f] = [];
    if (levelDb[f]! < -70) continue;
    // The correlation of the first `w` samples with the frame, by the transform.
    plan.forward(ar, ai);
    plan.forward(br, bi);
    for (let k = 0; k < size; k++) {
      const re = ar[k]! * br[k]! + ai[k]! * bi[k]!;
      const im = ar[k]! * bi[k]! - ai[k]! * br[k]!;
      ar[k] = re;
      ai[k] = im;
    }
    plan.inverse(ar, ai);
    let energy = 0;
    for (let i = 0; i < w; i++) energy += frame[i]! * frame[i]!;
    const first = energy;
    let running = 0;
    d[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      energy += frame[lag + w - 1]! ** 2 - frame[lag - 1]! ** 2;
      const diff = Math.max(0, first + energy - 2 * ar[lag]!);
      running += diff;
      d[lag] = running > 0 ? (diff * lag) / running : 1;
    }
    const dips: { lag: number; value: number }[] = [];
    for (let lag = minLag; lag < maxLag; lag++) {
      if (d[lag]! < d[lag - 1]! && d[lag]! <= d[lag + 1]! && d[lag]! < 0.8) {
        const p = parabola(d[lag - 1]!, d[lag]!, d[lag + 1]!);
        dips.push({ lag: lag + p.offset, value: Math.max(0, p.value) });
      }
    }
    if (dips.length === 0) continue;
    const prob = new Float64Array(dips.length);
    for (let s = 0; s < THRESHOLDS.length; s++) {
      const threshold = (s + 1) / THRESHOLDS.length;
      const i = dips.findIndex((dip) => dip.value < threshold);
      if (i >= 0) prob[i] = prob[i]! + THRESHOLDS[s]!;
    }
    for (let i = 0; i < dips.length; i++) if (prob[i]! > 1e-4) candidates[f]!.push({ pitch: hzToPitch(sr / dips[i]!.lag), logP: Math.log(prob[i]!), dip: dips[i]!.value });
  }
  // Viterbi. State 0 is "no voice"; the others are the frame's candidates.
  const stay = Math.log(0.99), change = Math.log(0.01);
  let prevScore: number[] = [0];
  let prevCands: Candidate[] = [];
  const back: Int16Array[] = new Array(frames);
  for (let f = 0; f < frames; f++) {
    const cands = candidates[f]!;
    let voicedP = 0;
    for (const c of cands) voicedP += Math.exp(c.logP);
    const score = new Array<number>(cands.length + 1);
    const from = new Int16Array(cands.length + 1);
    for (let s = 0; s <= cands.length; s++) {
      const emit = s === 0 ? Math.log(Math.max(1e-3, 1 - voicedP)) : cands[s - 1]!.logP;
      let best = -Infinity, arg = 0;
      for (let p = 0; p < prevScore.length; p++) {
        let t: number;
        if (s === 0) t = p === 0 ? stay : change;
        else if (p === 0) t = change;
        else {
          const jump = Math.abs(cands[s - 1]!.pitch - prevCands[p - 1]!.pitch);
          t = stay - 2.5 * Math.min(jump, 6);
        }
        if (prevScore[p]! + t > best) {
          best = prevScore[p]! + t;
          arg = p;
        }
      }
      score[s] = best + emit;
      from[s] = arg;
    }
    back[f] = from;
    prevScore = score;
    prevCands = cands;
  }
  const pitch = new Float32Array(frames);
  const confidence = new Float32Array(frames);
  let state = prevScore.indexOf(Math.max(...prevScore));
  for (let f = frames - 1; f >= 0; f--) {
    if (state > 0) {
      const c = candidates[f]![state - 1]!;
      pitch[f] = c.pitch;
      confidence[f] = 1 - Math.min(1, c.dip);
    }
    state = back[f]![state]!;
  }
  return { sampleRate: sr, hop, pitch, confidence, levelDb };
}

export interface PitchFrame {
  /** MIDI, fractions. */
  pitch: number;
  /** 0..1 against the strongest pitch of the whole sound. */
  salience: number;
  /** The level of the pitch's partials together, dB. */
  levelDb: number;
}

export interface MultiPitch {
  sampleRate: number;
  hop: number;
  /** Per frame, the pitches that sound, strongest first. */
  frames: PitchFrame[][];
}

export interface MultiPitchOptions {
  /** Window and hop in samples. Defaults about 93 ms and 23 ms. */
  size?: number;
  hop?: number;
  /** MIDI range searched. Default 28..96 (E1..C7). */
  minPitch?: number;
  maxPitch?: number;
  /** The most pitches in one frame. Default 6. */
  maxVoices?: number;
  /** A pitch is kept while its salience is over this share of the frame's strongest. Default 0.3. */
  relative?: number;
  /** Read the pitches in the whole spectrum, hits included. Default false: the percussive part is masked out
   *  first (`hpss`'s mask), so a drum does not read as notes. */
  withHits?: boolean;
}

const STEPS = 3;
const HARMONICS = 20;

interface PitchGrid {
  pitches: Float64Array;
  /** Per candidate and harmonic: the first bin, the bin count, the weight. A count of 0 ends the candidate. */
  lo: Int32Array;
  count: Int32Array;
  weight: Float32Array;
}

const grids = new Map<string, PitchGrid>();

function gridOf(s: Stft, minPitch: number, maxPitch: number): PitchGrid {
  const key = `${s.sampleRate}/${s.fftSize}/${minPitch}/${maxPitch}`;
  let g = grids.get(key);
  if (g) return g;
  const n = (maxPitch - minPitch) * STEPS + 1;
  g = { pitches: new Float64Array(n), lo: new Int32Array(n * HARMONICS), count: new Int32Array(n * HARMONICS), weight: new Float32Array(n * HARMONICS) };
  const hzPerBin = s.sampleRate / s.fftSize;
  // Klapuri's weights for a 93 ms frame: a low harmonic of a low pitch counts most.
  const alpha = 52, beta = 320;
  for (let c = 0; c < n; c++) {
    const pitch = minPitch + c / STEPS;
    g.pitches[c] = pitch;
    const hz = pitchToHz(pitch);
    for (let h = 1; h <= HARMONICS; h++) {
      const centre = (h * hz) / hzPerBin;
      if (centre >= s.bins - 2 || h * hz > 8000) break;
      // The bins a partial of this candidate can be in: a sixth of a semitone each way, one bin at least.
      const reach = Math.max(1, centre * (2 ** (1 / 72) - 1));
      const lo = Math.max(1, Math.round(centre - reach));
      g.lo[c * HARMONICS + h - 1] = lo;
      g.count[c * HARMONICS + h - 1] = Math.min(s.bins - 1, Math.round(centre + reach)) - lo + 1;
      g.weight[c * HARMONICS + h - 1] = (hz + alpha) / (h * hz + beta);
    }
  }
  grids.set(key, g);
  return g;
}

// The spectrum is flattened in bands of the critical-band scale (each band's level to the power 0.33 - 1), so
// one instrument's formant or one loud partial does not decide which pitch is found.
function whiten(s: Stft, mag: Float32Array, out: Float32Array): void {
  const hzPerBin = s.sampleRate / s.fftSize;
  const centres: number[] = [];
  for (let b = 0; b <= 31; b++) centres.push((229 * (10 ** ((b + 1) / 21.4) - 1)) / hzPerBin);
  const gains: number[] = [];
  for (let b = 1; b <= 30; b++) {
    const lo = centres[b - 1]!, mid = centres[b]!, hi = centres[b + 1]!;
    let sum = 0;
    for (let k = Math.max(1, Math.ceil(lo)); k <= Math.min(s.bins - 1, Math.floor(hi)); k++) {
      const w = k <= mid ? (k - lo) / (mid - lo) : (hi - k) / (hi - mid);
      sum += w * mag[k]! * mag[k]!;
    }
    gains.push(Math.sqrt(sum / s.fftSize));
  }
  // A band 40 dB under the strongest is raised no more than a band at that level: the leakage of a short tone
  // into empty bands must not become a spectrum of its own.
  const floor = 0.01 * Math.max(...gains);
  for (let b = 0; b < gains.length; b++) gains[b] = floor > 1e-9 ? Math.max(gains[b]!, floor) ** (0.33 - 1) : 0;
  let b = 0;
  for (let k = 0; k < s.bins; k++) {
    while (b < 29 && centres[b + 2]! <= k) b++;
    const a = centres[b + 1]!, c = centres[b + 2]!;
    const g = k <= a ? gains[b]! : k >= c ? gains[Math.min(29, b + 1)]! : gains[b]! + ((gains[Math.min(29, b + 1)]! - gains[b]!) * (k - a)) / (c - a);
    out[k] = mag[k]! * g;
  }
}

const masks = new WeakMap<Pcm, Map<Stft, Float32Array[]>>();

function harmonicMaskOf(pcm: Pcm, s: Stft): Float32Array[] {
  let kept = masks.get(pcm);
  if (!kept) masks.set(pcm, (kept = new Map()));
  let mask = kept.get(s);
  if (!mask) kept.set(s, (mask = harmonicMask(s)));
  return mask;
}

/** The pitches of each frame. Method: Klapuri (2006): whiten the spectrum, sum each candidate's harmonic
 *  amplitudes with his weights, take the strongest, cancel its partials from the spectrum (each no higher than
 *  its neighbours allow: his spectral-smoothness rule of 2003, so a partial shared with another note stays),
 *  and repeat. */
export function multiPitch(pcm: Pcm, options: MultiPitchOptions = {}): MultiPitch {
  const size = options.size ?? sizeFor(pcm.sampleRate, 0.093);
  const hop = options.hop ?? size >> 2;
  const s = spectrogram(pcm, size, hop);
  const grid = gridOf(s, options.minPitch ?? 28, options.maxPitch ?? 96);
  const maxVoices = options.maxVoices ?? 6;
  const relative = options.relative ?? 0.3;
  const n = grid.pitches.length;
  const y = new Float32Array(s.bins);
  const salience = new Float32Array(n);
  const peakBin = new Int32Array(HARMONICS);
  const amps = new Float64Array(HARMONICS);
  const hzPerBin = s.sampleRate / s.fftSize;
  const frames: PitchFrame[][] = [];
  let top = 0;
  const mask = options.withHits ? null : harmonicMaskOf(pcm, s);
  const held = new Float32Array(s.bins);
  for (let f = 0; f < s.mag.length; f++) {
    let mag = s.mag[f]!;
    if (mask) {
      for (let k = 0; k < s.bins; k++) held[k] = mag[k]! * mask[f]![k]!;
      mag = held;
    }
    const found: PitchFrame[] = [];
    frames.push(found);
    let power = 0;
    for (let k = 1; k < s.bins; k++) power += mag[k]! * mag[k]!;
    if (power < 1e-7) continue;
    whiten(s, mag, y);
    let first = 0;
    for (let voice = 0; voice < maxVoices; voice++) {
      let best = -1;
      for (let c = 0; c < n; c++) {
        let sum = 0;
        for (let h = 0, at = c * HARMONICS; h < HARMONICS && grid.count[at]! > 0; h++, at++) {
          let m = 0;
          for (let k = grid.lo[at]!, end = k + grid.count[at]!; k < end; k++) if (y[k]! > m) m = y[k]!;
          sum += grid.weight[at]! * m;
        }
        salience[c] = sum;
        if (best < 0 || sum > salience[best]!) best = c;
      }
      // A pitch within a semitone of one already found is that pitch's remainder, not a new note.
      while (best >= 0 && found.some((p) => Math.abs(p.pitch - grid.pitches[best]!) < 0.8)) {
        salience[best] = -1;
        let next = -1;
        for (let c = 0; c < n; c++) if (salience[c]! >= 0 && (next < 0 || salience[c]! > salience[next]!)) next = c;
        best = next;
      }
      // The candidate's harmonics must be peaks of the spectrum at their places (within 35 cents, or 0.6 of a
      // bin where that is more). A comb of low harmonics also sums a single partial's skirt and any noise:
      // such a candidate holds under half of its salience in true peaks, and the next one is tried.
      for (let tries = 0; best >= 0 && tries < 24; tries++) {
        let inPeaks = 0, all = 0;
        const hz = pitchToHz(grid.pitches[best]!);
        for (let h = 0, at = best * HARMONICS; h < HARMONICS && grid.count[at]! > 0; h++, at++) {
          let m = grid.lo[at]!;
          for (let k = m, end = k + grid.count[at]!; k < end; k++) if (y[k]! > y[m]!) m = k;
          const part = grid.weight[at]! * y[m]!;
          all += part;
          while (m > 1 && mag[m - 1]! > mag[m]!) m--;
          while (m < s.bins - 2 && mag[m + 1]! > mag[m]!) m++;
          const peak = (m + parabola(Math.log(mag[m - 1]! + 1e-12), Math.log(mag[m]! + 1e-12), Math.log(mag[m + 1]! + 1e-12)).offset) * hzPerBin;
          const want = (h + 1) * hz;
          if (Math.abs(peak - want) <= Math.max(want * (2 ** (35 / 1200) - 1), 0.6 * hzPerBin)) inPeaks += part;
        }
        if (all > 0 && inPeaks >= 0.5 * all) break;
        salience[best] = -1;
        let next = -1;
        for (let c = 0; c < n; c++) if (salience[c]! >= 0 && !found.some((p) => Math.abs(p.pitch - grid.pitches[c]!) < 0.8) && (next < 0 || salience[c]! > salience[next]!)) next = c;
        best = next;
        if (tries === 23) best = -1;
      }
      if (best < 0) break;
      const value = salience[best]!;
      if (voice === 0) first = value;
      else if (value < relative * first) break;
      let count = 0, refined = 0, refinedWeight = 0, level = 0;
      for (let h = 0, at = best * HARMONICS; h < HARMONICS && grid.count[at]! > 0; h++, at++, count++) {
        let m = grid.lo[at]!;
        for (let k = m, end = k + grid.count[at]!; k < end; k++) if (y[k]! > y[m]!) m = k;
        peakBin[h] = m;
        amps[h] = y[m]!;
        level += mag[m]! * mag[m]!;
        if (h < 5 && m > 1 && m < s.bins - 1 && mag[m]! >= mag[m - 1]! && mag[m]! >= mag[m + 1]!) {
          const p = parabola(Math.log(mag[m - 1]! + 1e-12), Math.log(mag[m]! + 1e-12), Math.log(mag[m + 1]! + 1e-12));
          refined += mag[m]! * (((m + p.offset) * hzPerBin) / (h + 1));
          refinedWeight += mag[m]!;
        }
      }
      const pitch = refinedWeight > 0 ? hzToPitch(refined / refinedWeight) : grid.pitches[best]!;
      found.push({ pitch: Math.abs(pitch - grid.pitches[best]!) < 0.5 ? pitch : grid.pitches[best]!, salience: value, levelDb: 10 * Math.log10(level + 1e-20) });
      top = Math.max(top, value);
      for (let h = 0; h < count; h++) {
        // The mean of a partial and its two neighbours, or of it and the next ones of its own parity when that
        // is more: a reed or a square wave has every second harmonic near zero, and its own odd ones must go.
        const adjacent = (amps[Math.max(0, h - 1)]! + amps[h]! + amps[Math.min(count - 1, h + 1)]!) / 3;
        const parity = h >= 2 && h + 2 < count ? (amps[h - 2]! + amps[h]! + amps[h + 2]!) / 3 : h + 2 < count ? (amps[h]! + amps[h + 2]!) / 2 : h >= 2 ? (amps[h - 2]! + amps[h]!) / 2 : amps[h]!;
        const around = Math.max(adjacent, parity);
        const keep = amps[h]! > 0 ? 1 - Math.min(amps[h]!, around) / amps[h]! : 0;
        for (let k = Math.max(1, peakBin[h]! - 2); k <= Math.min(s.bins - 1, peakBin[h]! + 2); k++) y[k] = y[k]! * keep;
      }
    }
  }
  for (const frame of frames) for (const p of frame) p.salience = top > 0 ? p.salience / top : 0;
  return { sampleRate: pcm.sampleRate, hop, frames };
}

/** A note of the recording, in the performance's form, with what the analysis measured beside it. */
export interface AnalyzedNote extends NoteEvent {
  /** The note's loudest level, dB. */
  levelDb: number;
  /** Present when the pitch swings regularly: the rate in Hz and the depth each way in cents. */
  vibrato?: { rate: number; cents: number };
}

export interface NoteOptions {
  /** "one": one voice, from `f0` (fine pitch curves). "many" (default): from `multiPitch`. */
  voices?: "one" | "many";
  /** Seconds a note lasts at least. Default 0.06. */
  minDur?: number;
  /** Seconds of gap inside one note that are bridged. Default 0.05. */
  bridge?: number;
  /** Earlier results to reuse. */
  onsets?: readonly Onset[];
  f0?: F0Track;
  multiPitch?: MultiPitch;
}

/** dB to velocity: -6 dB and over is 1, and each 6 dB under it takes 0.125 off, to 0.05 at least. */
export const velocityOf = (levelDb: number) => round(clamp(1 + (levelDb + 6) / 48, 0.05, 1), 3);

// A curve keeps its shape in at most 24 points.
function thin(points: [number, number][], digits: number): [number, number][] {
  const step = Math.max(1, Math.ceil(points.length / 24));
  const out: [number, number][] = [];
  for (let i = 0; i < points.length; i += step) out.push([round(points[i]![0], 3), round(points[i]![1], digits)]);
  const last = points.at(-1)!;
  if (out.at(-1)![0] !== round(last[0], 3)) out.push([round(last[0], 3), round(last[1], digits)]);
  return out;
}

function vibratoOf(times: number[], cents: number[]): { rate: number; cents: number } | undefined {
  if (times.length < 8) return undefined;
  const centre = median(cents);
  const crossings: number[] = [];
  for (let i = 1; i < cents.length; i++) {
    const a = cents[i - 1]! - centre, b = cents[i]! - centre;
    if (a < 0 && b >= 0) crossings.push(times[i - 1]! + ((times[i]! - times[i - 1]!) * -a) / (b - a));
  }
  if (crossings.length < 3) return undefined;
  const periods = crossings.slice(1).map((t, i) => t - crossings[i]!);
  const period = median(periods);
  const steady = periods.filter((p) => Math.abs(p / period - 1) < 0.25).length / periods.length;
  const sorted = [...cents].sort((a, b) => a - b);
  const depth = (sorted[Math.floor(0.95 * (sorted.length - 1))]! - sorted[Math.floor(0.05 * (sorted.length - 1))]!) / 2;
  const rate = 1 / period;
  return steady > 0.7 && rate > 3 && rate < 10 && depth > 8 ? { rate: round(rate, 2), cents: round(depth, 1) } : undefined;
}

function finish(start: number, times: number[], pitches: number[], levels: number[], dur: number): AnalyzedNote {
  const pitch = median(pitches);
  const cents = pitches.map((p) => (p - pitch) * 100);
  const peak = Math.max(...levels);
  const note: AnalyzedNote = { t: round(start, 4), dur: round(dur, 4), pitch: round(pitch, 3), vel: velocityOf(peak), levelDb: round(peak, 1) };
  const relative = times.map((t) => Math.max(0, t - start));
  if (Math.max(...cents) - Math.min(...cents) > 15) {
    note.pitchCurve = thin(relative.map((t, i) => [t, cents[i]!]), 1);
    const v = vibratoOf(relative, cents);
    if (v) note.vibrato = v;
  }
  if (peak - Math.min(...levels) > 3) note.ampCurve = thin(relative.map((t, i) => [t, 10 ** ((levels[i]! - peak) / 20)]), 3);
  return note;
}

/** The notes of a recording: onset, held duration, pitch, a velocity from the level, and the pitch and level
 *  curves inside each note. A pitch must last `minDur` to be a note and may drop out for `bridge` inside one
 *  (hysteresis), so notes do not flicker. A note's start is moved to a detected onset within 60 ms of it. */
export function notes(pcm: Pcm, options: NoteOptions = {}): AnalyzedNote[] {
  const minDur = options.minDur ?? 0.06;
  const bridge = options.bridge ?? 0.05;
  const starts = (options.onsets ?? onsets(pcm)).map((o) => o.t);
  const snap = (t: number) => {
    let best = t;
    for (const s of starts) if (Math.abs(s - t) < 0.06 && Math.abs(s - t) < Math.abs(best - t || Infinity)) best = s;
    return best;
  };
  const out: AnalyzedNote[] = [];
  if (options.voices === "one") {
    const track = options.f0 ?? f0(pcm);
    const dt = track.hop / track.sampleRate;
    let run: number[] = [];
    const close = () => {
      if (run.length * dt >= minDur) {
        const times = run.map((f) => f * dt);
        const start = snap(times[0]!);
        out.push(finish(start, times, run.map((f) => track.pitch[f]!), run.map((f) => track.levelDb[f]!), times.at(-1)! + dt - start));
      }
      run = [];
    };
    for (let f = 0; f < track.pitch.length; f++) {
      const p = track.pitch[f]!;
      if (p === 0) {
        if (run.length && (f - run.at(-1)!) * dt > bridge) close();
        continue;
      }
      if (run.length) {
        const last = track.pitch[run.at(-1)!]!;
        const restruck = starts.some((s) => s > run[0]! * dt + 0.06 && Math.abs(s - f * dt) < dt / 2 && track.levelDb[Math.min(track.pitch.length - 1, f + 4)]! - track.levelDb[Math.max(0, f - 4)]! > 3);
        if (Math.abs(p - last) > 0.6 || restruck) close();
      }
      run.push(f);
    }
    close();
    return out;
  }
  const multi = options.multiPitch ?? multiPitch(pcm);
  const dt = multi.hop / multi.sampleRate;
  const gapFrames = Math.max(1, Math.round(bridge / dt));
  // The window reaches a quarter of its length past a note's ends before the pitch drops out of the frame.
  const reach = dt;
  const open = new Map<number, { frames: number[]; pitches: number[]; levels: number[] }>();
  const close = (key: number) => {
    const run = open.get(key)!;
    open.delete(key);
    const from = run.frames[0]! * dt, to = run.frames.at(-1)! * dt;
    if (to - from + dt < minDur + reach) return;
    const start = snap(from + reach);
    out.push(finish(start, run.frames.map((f) => f * dt), run.pitches, run.levels, Math.max(dt, to - reach - start + dt)));
  };
  for (let f = 0; f <= multi.frames.length; f++) {
    const frame = multi.frames[f] ?? [];
    for (const p of frame) {
      const key = Math.round(p.pitch);
      let run = open.get(key);
      if (run) {
        // The same pitch struck again: an onset here with the pitch's level rising by 3 dB over the last frames.
        const t = f * dt;
        const before = run.levels.at(-1)!;
        if (p.levelDb - before > 3 && t - run.frames[0]! * dt > 0.1 && starts.some((s) => Math.abs(s - t) <= dt)) {
          close(key);
          run = undefined;
        }
      }
      if (!run) open.set(key, (run = { frames: [], pitches: [], levels: [] }));
      run.frames.push(f);
      run.pitches.push(p.pitch);
      run.levels.push(p.levelDb);
    }
    for (const [key, run] of [...open]) if (f - run.frames.at(-1)! > gapFrames || f === multi.frames.length) close(key);
  }
  return out.sort((a, b) => a.t - b.t || a.pitch - b.pitch);
}
