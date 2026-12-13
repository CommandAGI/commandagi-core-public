// Harmony: the key (and where it changes) and the chords, both from chroma.
import type { Pcm } from "../performance";
import { hzToPitch } from "../performance";
import { durationOf, pitchClassName, round, sizeFor, spectrogram } from "./common";
import { chroma, framePeaks, type Chroma } from "./spectra";

export type KeyProfile = "krumhansl" | "temperley";

// How well each degree fits a major and a minor key: Krumhansl & Kessler (1982) from listeners' ratings,
// Temperley (1999) revised for key finding.
const PROFILES: Record<KeyProfile, { major: number[]; minor: number[] }> = {
  krumhansl: {
    major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
  },
  temperley: {
    major: [5, 2, 3.5, 2, 4.5, 4, 2, 4.5, 2, 3.5, 1.5, 4],
    minor: [5, 2, 3.5, 4.5, 2, 4, 2, 4.5, 3.5, 2, 1.5, 4],
  },
};

export interface KeyEstimate {
  /** Pitch class of the tonic, 0 is C. */
  tonic: number;
  mode: "major" | "minor";
  /** "F# minor". */
  name: string;
  /** The correlation with the key's profile less the next key's (0..1). */
  confidence: number;
}

export interface KeySpan extends KeyEstimate {
  from: number;
  to: number;
}

export interface Key extends KeyEstimate {
  /** The key over time: one span when it does not change. */
  spans: KeySpan[];
}

export interface KeyOptions {
  profile?: KeyProfile;
  /** Seconds of sound one local estimate reads. Default 16. */
  window?: number;
  chroma?: Chroma;
}

function correlations(profile: number[], rotate: number, c: ArrayLike<number>): number {
  let mp = 0, mc = 0;
  for (let i = 0; i < 12; i++) {
    mp += profile[i]! / 12;
    mc += c[i]! / 12;
  }
  let num = 0, a = 0, b = 0;
  for (let i = 0; i < 12; i++) {
    const p = profile[(i - rotate + 12) % 12]! - mp;
    const v = c[i]! - mc;
    num += p * v; a += p * p; b += v * v;
  }
  return a > 0 && b > 0 ? num / Math.sqrt(a * b) : 0;
}

function scores(c: ArrayLike<number>, profile: KeyProfile): Float64Array {
  const out = new Float64Array(24);
  for (let k = 0; k < 12; k++) {
    out[k] = correlations(PROFILES[profile].major, k, c);
    out[12 + k] = correlations(PROFILES[profile].minor, k, c);
  }
  return out;
}

function estimate(s: Float64Array, index?: number): KeyEstimate {
  let best = index ?? 0;
  if (index === undefined) for (let k = 1; k < 24; k++) if (s[k]! > s[best]!) best = k;
  let second = -1;
  for (let k = 0; k < 24; k++) if (k !== best && (second < 0 || s[k]! > s[second]!)) second = k;
  const mode = best < 12 ? "major" : "minor";
  return { tonic: best % 12, mode, name: `${pitchClassName(best % 12)} ${mode}`, confidence: round(Math.max(0, s[best]! - s[second]!), 3) };
}

/** The key by Krumhansl and Schmuckler's method (Krumhansl, 1990): the summed chroma is correlated with each
 *  key's profile. Over time, the same in windows, joined by a Viterbi path that pays for each change of key. */
export function key(pcm: Pcm, options: KeyOptions = {}): Key {
  const profile = options.profile ?? "krumhansl";
  const c = options.chroma ?? chroma(pcm);
  const total = new Float64Array(12);
  for (let f = 0; f < c.frames.length; f++) for (let k = 0; k < 12; k++) total[k] = total[k]! + c.frames[f]![k]! * c.energy[f]!;
  const whole = estimate(scores(total, profile));
  const duration = durationOf(pcm);
  const fps = c.sampleRate / c.hop;
  const window = options.window ?? 16;
  const step = window / 4;
  if (duration < window * 1.5) return { ...whole, spans: [{ ...whole, from: 0, to: round(duration, 2) }] };
  const local: Float64Array[] = [];
  for (let start = 0; start + window <= duration + step; start += step) {
    const sum = new Float64Array(12);
    for (let f = Math.floor(start * fps); f < Math.min(c.frames.length, Math.floor((start + window) * fps)); f++) for (let k = 0; k < 12; k++) sum[k] = sum[k]! + c.frames[f]![k]! * c.energy[f]!;
    local.push(scores(sum, profile));
  }
  // A change of key costs as much as a window that fits the other key better by 0.6 of a correlation.
  const penalty = 0.6;
  let score = Float64Array.from(local[0]!);
  const back: Int8Array[] = [];
  for (let w = 1; w < local.length; w++) {
    let top = 0;
    for (let k = 1; k < 24; k++) if (score[k]! > score[top]!) top = k;
    const next = new Float64Array(24);
    const from = new Int8Array(24);
    for (let k = 0; k < 24; k++) {
      const stay = score[k]!, move = score[top]! - penalty;
      from[k] = stay >= move ? k : top;
      next[k] = Math.max(stay, move) + local[w]![k]!;
    }
    back.push(from);
    score = next;
  }
  const path = new Array<number>(local.length);
  let state = 0;
  for (let k = 1; k < 24; k++) if (score[k]! > score[state]!) state = k;
  for (let w = local.length - 1; w >= 0; w--) {
    path[w] = state;
    if (w > 0) state = back[w - 1]![state]!;
  }
  const spans: KeySpan[] = [];
  for (let w = 0; w < path.length; w++) {
    // A window is centred on its middle: the change is placed there.
    const from = w === 0 ? 0 : w * step + window / 2 - step / 2;
    const last = spans.at(-1);
    if (last && last.tonic === path[w]! % 12 && (last.mode === "major") === path[w]! < 12) continue;
    if (last) last.to = round(from, 2);
    spans.push({ ...estimate(local[w]!, path[w]), from: round(from, 2), to: round(duration, 2) });
  }
  return { ...whole, spans };
}

export type ChordQuality = "maj" | "min" | "dim" | "aug" | "sus4" | "7" | "maj7" | "min7" | "N";

const QUALITIES: { quality: Exclude<ChordQuality, "N">; suffix: string; tones: number[]; seventh: boolean }[] = [
  { quality: "maj", suffix: "", tones: [0, 4, 7], seventh: false },
  { quality: "min", suffix: "m", tones: [0, 3, 7], seventh: false },
  { quality: "dim", suffix: "dim", tones: [0, 3, 6], seventh: false },
  { quality: "aug", suffix: "aug", tones: [0, 4, 8], seventh: false },
  { quality: "sus4", suffix: "sus4", tones: [0, 5, 7], seventh: false },
  { quality: "7", suffix: "7", tones: [0, 4, 7, 10], seventh: true },
  { quality: "maj7", suffix: "maj7", tones: [0, 4, 7, 11], seventh: true },
  { quality: "min7", suffix: "m7", tones: [0, 3, 7, 10], seventh: true },
];

// What a chord's tones put into each pitch class, with the third, fifth and seventh harmonics of every tone
// counted (they fall on other classes), each harmonic 0.6 of the one before (Gómez, 2006; Papadopoulos &
// Peeters, 2007).
const HARMONIC_CLASSES: [number, number][] = [[0, 1 + 0.6 + 0.6 ** 3], [7, 0.6 ** 2 + 0.6 ** 5], [4, 0.6 ** 4], [10, 0.6 ** 6]];

interface Template {
  root: number;
  q: (typeof QUALITIES)[number];
  values: Float64Array;
}

function templates(sevenths: boolean): Template[] {
  const out: Template[] = [];
  for (const q of QUALITIES) {
    if (q.seventh && !sevenths) continue;
    for (let root = 0; root < 12; root++) {
      const values = new Float64Array(12);
      for (const tone of q.tones) for (const [interval, weight] of HARMONIC_CLASSES) values[(root + tone + interval) % 12] = values[(root + tone + interval) % 12]! + weight;
      let norm = 0;
      for (let i = 0; i < 12; i++) {
        values[i] = Math.sqrt(values[i]!);
        norm += values[i]! * values[i]!;
      }
      for (let i = 0; i < 12; i++) values[i] = values[i]! / Math.sqrt(norm);
      out.push({ root, q, values });
    }
  }
  return out;
}

export interface Chord {
  from: number;
  to: number;
  /** Pitch class of the root, 0 is C; -1 for no chord. */
  root: number;
  quality: ChordQuality;
  /** "Am7", "G/B" (the bass after the slash when it is not the root), "N" for no chord. */
  name: string;
  /** Pitch class of the lowest strong note in the span; -1 when the low register is empty. */
  bass: number;
  /** 0..1: how well the span's chroma fits the chord (the cosine with its template). */
  confidence: number;
}

export interface ChordOptions {
  /** Seconds where a chord may change (the beats). Default: every 0.19 s. */
  beats?: readonly number[];
  /** Also seek 7, maj7 and m7. Default true. */
  sevenths?: boolean;
  chroma?: Chroma;
}

/** The chords: each span's chroma against the templates of triads and sevenths on the 12 roots, then a Viterbi
 *  path that pays for each change, so one frame does not make a chord (Sheh & Ellis, 2003, with templates in
 *  place of trained models, as Fujishima, 1999). The bass is the strongest pitch class under 260 Hz. */
export function chords(pcm: Pcm, options: ChordOptions = {}): Chord[] {
  const c = options.chroma ?? chroma(pcm);
  const fps = c.sampleRate / c.hop;
  const duration = durationOf(pcm);
  const edges: number[] = [];
  if (options.beats && options.beats.length > 1) {
    if (options.beats[0]! > 0.2) edges.push(0);
    edges.push(...options.beats);
    if (duration - edges.at(-1)! > 0.2) edges.push(duration);
  } else for (let t = 0; t < duration + 0.19; t += 0.19) edges.push(Math.min(t, duration));
  const spans = edges.length - 1;
  if (spans < 1) return [];
  const all = templates(options.sevenths ?? true);
  const low = lowRegister(pcm, c.tuning.cents / 100);
  const lowFps = low.fps;
  const sums: Float64Array[] = [], basses: number[] = [], levels: number[] = [], alone: boolean[] = [];
  let loudest = 0;
  for (let s = 0; s < spans; s++) {
    const sum = new Float64Array(12);
    let level = 0, count = 0;
    for (let f = Math.max(0, Math.ceil(edges[s]! * fps)); f < Math.min(c.frames.length, Math.ceil(edges[s + 1]! * fps)); f++, count++) {
      for (let k = 0; k < 12; k++) sum[k] = sum[k]! + c.frames[f]![k]! * c.energy[f]!;
      level += c.energy[f]!;
    }
    // The square root: a doubled root must not outweigh the one note that makes a chord a seventh.
    for (let k = 0; k < 12; k++) sum[k] = Math.sqrt(sum[k]!);
    sums.push(sum);
    // One pitch class alone (the others under a fifth of its amplitude) is a note, not a chord.
    const strongest = Math.max(...sum);
    alone.push(sum.filter((v) => v >= 0.45 * strongest).length < 2);
    levels.push(count ? level / count : 0);
    loudest = Math.max(loudest, levels[s]!);
    const bass = new Float64Array(12);
    for (let f = Math.max(0, Math.ceil(edges[s]! * lowFps)); f < Math.min(low.frames.length, Math.ceil(edges[s + 1]! * lowFps)); f++) for (let k = 0; k < 12; k++) bass[k] = bass[k]! + low.frames[f]![k]!;
    let top = 0;
    for (let k = 1; k < 12; k++) if (bass[k]! > bass[top]!) top = k;
    basses.push(bass[top]! > 0 ? top : -1);
  }
  const states = all.length + 1;
  const fit = (s: number, state: number) => {
    if (levels[s]! < 0.02 * loudest || alone[s]) return state === all.length ? 0.5 : 0;
    if (state === all.length) return 0.5;
    let dot = 0, norm = 0;
    const t = all[state]!.values, v = sums[s]!;
    for (let k = 0; k < 12; k++) {
      dot += t[k]! * v[k]!;
      norm += v[k]! * v[k]!;
    }
    return norm > 0 ? dot / Math.sqrt(norm) : 0;
  };
  const penalty = 0.12;
  let score = new Float64Array(states);
  for (let k = 0; k < states; k++) score[k] = fit(0, k);
  const back: Int16Array[] = [];
  for (let s = 1; s < spans; s++) {
    let top = 0;
    for (let k = 1; k < states; k++) if (score[k]! > score[top]!) top = k;
    const next = new Float64Array(states);
    const from = new Int16Array(states);
    for (let k = 0; k < states; k++) {
      const stay = score[k]!, move = score[top]! - penalty;
      from[k] = stay >= move ? k : top;
      next[k] = Math.max(stay, move) + fit(s, k);
    }
    back.push(from);
    score = next;
  }
  const path = new Array<number>(spans);
  let state = 0;
  for (let k = 1; k < states; k++) if (score[k]! > score[state]!) state = k;
  for (let s = spans - 1; s >= 0; s--) {
    path[s] = state;
    if (s > 0) state = back[s - 1]![state]!;
  }
  const out: Chord[] = [];
  for (let s = 0; s < spans; ) {
    let e = s;
    while (e + 1 < spans && path[e + 1] === path[s]) e++;
    const t = all[path[s]!];
    let confidence = 0;
    const bassVotes = new Float64Array(12);
    for (let i = s; i <= e; i++) {
      confidence += fit(i, path[s]!) / (e - s + 1);
      if (basses[i]! >= 0) bassVotes[basses[i]!] = bassVotes[basses[i]!]! + levels[i]!;
    }
    let bass = 0;
    for (let k = 1; k < 12; k++) if (bassVotes[k]! > bassVotes[bass]!) bass = k;
    if (bassVotes[bass]! === 0) bass = -1;
    const name = !t ? "N" : `${pitchClassName(t.root)}${t.q.suffix}${bass >= 0 && bass !== t.root ? `/${pitchClassName(bass)}` : ""}`;
    out.push({ from: round(edges[s]!, 3), to: round(edges[e + 1]!, 3), root: t ? t.root : -1, quality: t ? t.q.quality : "N", name, bass: t ? bass : -1, confidence: round(t ? confidence : 0, 3) });
    s = e + 1;
  }
  return out;
}

// Pitch classes of the peaks from 40 to 260 Hz (the bass register), by squared amplitude.
function lowRegister(pcm: Pcm, tune: number): { fps: number; frames: Float64Array[] } {
  const size = sizeFor(pcm.sampleRate, 0.186);
  const s = spectrogram(pcm, size, size >> 2);
  return {
    fps: pcm.sampleRate / s.hop,
    frames: s.mag.map((m) => {
      const out = new Float64Array(12);
      let top = 0;
      const peaks = framePeaks(s, m, 40, 260, 1e-4);
      for (const p of peaks) top = Math.max(top, p.amp);
      for (const p of peaks) {
        if (p.amp < 0.25 * top) continue;
        const pc = ((Math.round(hzToPitch(p.hz) - tune) % 12) + 12) % 12;
        out[pc] = out[pc]! + p.amp * p.amp;
      }
      return out;
    }),
  };
}
