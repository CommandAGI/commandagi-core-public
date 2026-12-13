// The family of a part's instrument (a bowed string, a reed, a synthesizer's pad …), recognised by a small trained
// model: the one model of the reconstruction. Each note is read as the rest of the reconstruction reads it (the
// level of each of its first 12 harmonics over its first 0.6 s, its pitch's motion, the floor between its
// harmonics, how its strings are stretched), the reading is made into 51 numbers, and a network of one hidden
// layer (51 → 96 → 14) gives the chance of each family. A part's family is the product of its notes' chances.
// The weights (families.weights.ts) were trained on NSynth (CC BY 4.0) and on the kernel's own presets; the
// training script is scripts/music/train-families.mts. docs/music.md § reconstruction, the family of a part.
import { peakNear, type Heard } from "./hear";
import type { HeardNote } from "./notes";
import { WEIGHTS } from "./families.weights";

/** The families the model tells apart. A preset's family is one of them (instruments/presets.ts `presetInfo`). */
export const FAMILIES = ["bass", "synth bass", "strings", "brass", "flute", "reed", "guitar", "keys", "mallets", "organ", "voice", "synth lead", "synth pad", "synth pluck"] as const;
export type Family = (typeof FAMILIES)[number];
/** The families that are synthesizers: a part of these is never played by an acoustic preset, nor the reverse. */
export const SYNTH: ReadonlySet<string> = new Set(["synth bass", "synth lead", "synth pad", "synth pluck"]);

type Spectra = Pick<Heard, "mix" | "lowMix" | "dt">;

/** One note as the model reads it. */
export interface NoteReading {
  /** Per frame from the onset, the amplitude of harmonics 1 to 12; NaN for a harmonic over 7.5 kHz (the training
   *  audio is sampled at 16 kHz) or over the recording's band. */
  harm: Float32Array[];
  /** Per frame, the harmonics together. */
  total: Float32Array;
  /** Per frame, cents of the fundamental (else the second harmonic) from the note's pitch; NaN where not seen. */
  cents: Float32Array;
  /** Per frame, the mean level between the first six harmonics. */
  floor: Float32Array;
  /** Per frame, how wide the first six partials are: the energy of the five bins around each over five times the
   *  peak bin's (1 for a line; more for detuned voices, a chorus, a bow's noise). */
  width: Float32Array;
  /** The top of `total` in the first 0.2 s. */
  level: number;
  /** B of f_h = h f_1 sqrt(1 + B h²), read here (the grid that holds the most energy). */
  stretch: number;
  pitch: number;
  dt: number;
}

const COUNT = 12;
const TOP_HZ = 7500;
const SPAN = 0.6;
const stretched = (h: number, b: number) => h * Math.sqrt((1 + b * h * h) / (1 + b));

/** A note's harmonics over its first `span` seconds (0.6 at most), from the spectra it is heard in. */
export function readNote(spectra: Spectra, note: Pick<HeardNote, "t" | "dur" | "hz" | "pitch">, span = note.dur): NoteReading {
  const { mix, lowMix, dt } = spectra;
  const top = Math.min(TOP_HZ, 0.45 * mix.sampleRate);
  const at = (f: number, hz: number, cents = 35) => peakNear(hz < 180 ? lowMix : mix, f, hz, cents)?.amp ?? 0;
  // A slow start (a breath, a bow) is found where it has risen, after the sound began: the reading starts where
  // the fundamental was last under a tenth of its level 46 ms after the note's start, 0.15 s back at most.
  let f0 = Math.round(note.t / dt);
  const held = at(f0 + 2, note.hz);
  for (let back = 1; back <= Math.round(0.15 / dt) && f0 > 0; back++) {
    if (at(f0 - 1, note.hz) < 0.1 * held) break;
    f0--;
  }
  const frames = Math.max(2, Math.min(mix.mag.length - f0, Math.round(Math.min(span + (Math.round(note.t / dt) - f0) * dt, SPAN) / dt) + 1));
  // A stiff string's partials run sharp: the stretch is the one of a grid whose partials hold the most energy at
  // the start, and a nonzero one must hold a twentieth more than none.
  let stretch = 0, best = -1;
  for (const b of [0, 2e-5, 6e-5, 2e-4, 6e-4, 2e-3]) {
    let sum = 0;
    for (let j = 1; j <= 3 && j < frames; j++) for (let h = 1; h <= 16; h++) {
      const hz = note.hz * stretched(h, b);
      if (hz < top) sum += at(f0 + j, hz, 15) ** 2;
    }
    if (best < 0 || sum > best * 1.05) [best, stretch] = [sum, b];
  }
  const harm = Array.from({ length: frames }, () => new Float32Array(COUNT));
  const total = new Float32Array(frames), cents = new Float32Array(frames).fill(NaN), floor = new Float32Array(frames), width = new Float32Array(frames);
  const perBin = mix.sampleRate / mix.fftSize;
  for (let j = 0; j < frames; j++) {
    let sum = 0;
    for (let h = 1; h <= COUNT; h++) {
      const want = note.hz * stretched(h, stretch);
      if (want > top) {
        harm[j]![h - 1] = NaN;
        continue;
      }
      const p = peakNear(want < 180 ? lowMix : mix, f0 + j, want, 35);
      const amp = p?.amp ?? 0;
      harm[j]![h - 1] = amp;
      sum += amp * amp;
      if (p && (h === 1 || (h === 2 && Number.isNaN(cents[j]!)))) cents[j] = 1200 * Math.log2(p.hz / want);
    }
    total[j] = Math.sqrt(sum);
    const mag = mix.mag[f0 + j];
    let between = 0, n = 0;
    for (let h = 1; h <= 6 && mag; h++) {
      const k = Math.round((note.hz * (h + 0.5)) / perBin);
      if ((h + 0.5) * note.hz < top && k > 0 && k < mag.length) {
        between += mag[k]!;
        n++;
      }
    }
    floor[j] = n ? between / n : 0;
    let spread = 0, lines = 0;
    for (let h = 1; h <= 6 && mag; h++) {
      const k = Math.round((note.hz * stretched(h, stretch)) / perBin);
      if (note.hz * h >= top || k < 3 || k + 2 >= mag.length) continue;
      let peak = 0, sum = 0;
      for (let d = -2; d <= 2; d++) {
        peak = Math.max(peak, mag[k + d]!);
        sum += mag[k + d]! ** 2;
      }
      if (peak > 0) {
        spread += sum / (5 * peak * peak);
        lines++;
      }
    }
    width[j] = lines ? spread / lines : 0;
  }
  let level = 0;
  for (let j = 0; j < Math.min(frames, Math.round(0.2 / dt) + 1); j++) level = Math.max(level, total[j]!);
  return { harm, total, cents, floor, width, level, stretch, pitch: note.pitch, dt };
}

const db = (x: number, ref: number) => Math.max(-60, 20 * Math.log10(Math.max(x, 1e-12) / Math.max(ref, 1e-12)));
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
/** The standard deviation of a series less its best line. */
function wobble(ys: readonly number[]): number {
  if (ys.length < 3) return 0;
  const xm = (ys.length - 1) / 2, ym = mean(ys);
  let sxy = 0, sxx = 0;
  ys.forEach((y, i) => {
    sxy += (i - xm) * (y - ym);
    sxx += (i - xm) ** 2;
  });
  const slope = sxx ? sxy / sxx : 0;
  return Math.sqrt(mean(ys.map((y, i) => (y - ym - slope * (i - xm)) ** 2)));
}

export const FEATURES = 51;

/** The 51 numbers the model reads of a note. `tilt` (dB per octave of harmonic number) is added to the harmonics'
 *  levels: what the training does to teach the model that an equalizer is no instrument. */
export function featuresOf(r: NoteReading, tilt = 0): number[] {
  const frames = r.total.length, dt = r.dt;
  const windowOf = (from: number, to: number) => {
    const a = Math.min(from, frames - 1), b = Math.max(a + 1, Math.min(to + 1, frames));
    const out: number[] = [];
    for (let h = 0; h < COUNT; h++) {
      if (Number.isNaN(r.harm[0]![h]!)) {
        out.push(NaN);
        continue;
      }
      let s = 0;
      for (let j = a; j < b; j++) s += r.harm[j]![h]!;
      out.push(s / (b - a));
    }
    return out;
  };
  const shapeOf = (amps: number[]) => {
    const dbs = amps.map((a, h) => (Number.isNaN(a) ? NaN : clamp(db(a, r.level) + tilt * Math.log2(h + 1), -60, 12)));
    // A harmonic over the band is the one under it less 6 dB a harmonic: the training's audio stops at 8 kHz.
    for (let h = 1; h < COUNT; h++) if (Number.isNaN(dbs[h]!)) dbs[h] = Math.max(-60, (Number.isNaN(dbs[h - 1]!) ? -60 : dbs[h - 1]!) - 6);
    if (Number.isNaN(dbs[0]!)) dbs[0] = -60;
    const known = dbs.map((_, h) => h).filter((h) => !Number.isNaN(amps[h]!) && dbs[h]! > -55);
    const xs = known.map((h) => Math.log2(h + 1)), ys = known.map((h) => dbs[h]!);
    const xm = mean(xs), ym = mean(ys);
    const sxx = xs.reduce((s, x) => s + (x - xm) ** 2, 0);
    const slope = sxx > 0 ? xs.reduce((s, x, i) => s + (x - xm) * (ys[i]! - ym), 0) / sxx : 0;
    const odd = mean([2, 4, 6].map((h) => dbs[h]!)) - mean([1, 3, 5].map((h) => dbs[h]!));
    let num = 0, den = 0;
    dbs.forEach((d, h) => {
      const p = 10 ** (d / 10);
      num += (h + 1) * p;
      den += p;
    });
    return { dbsRaw: dbs.filter((_, h) => !Number.isNaN(amps[h]!)), dbs: dbs.slice(0, 10).map((d) => d / 60), slope: clamp(slope / 20, -3, 3), odd: clamp(odd / 20, -3, 3), centroid: den > 0 ? Math.log2(num / den) / 3 : 0 };
  };
  const lateFrom = Math.round(0.23 / dt), lateTo = Math.round(0.45 / dt);
  const haveLate = frames - 1 >= Math.round(0.3 / dt);
  const early = windowOf(1, 4);
  const late = haveLate ? windowOf(lateFrom, lateTo) : early;
  const a = shapeOf(early), b = shapeOf(late);
  const peak = Math.max(...r.total, 1e-12);
  const env = (t: number) => db(r.total[Math.min(frames - 1, Math.round(t / dt))]!, peak) / 60;
  let top = 0;
  for (let j = 0; j < Math.min(frames, Math.round(0.4 / dt) + 1); j++) if (r.total[j]! > r.total[top]!) top = j;
  const fall: number[] = [];
  for (let j = top; j < frames; j++) fall.push(db(r.total[j]!, peak));
  const decay = fall.length >= 3 ? (fall.at(-1)! - fall[0]!) / ((fall.length - 1) * dt) : 0;
  const bandDb = (amps: number[], hs: number[]) => db(mean(hs.map((h) => amps[h] ?? 0).filter((x) => !Number.isNaN(x))), r.level);
  const highFall = haveLate ? bandDb(late, [3, 4, 5, 6, 7]) - bandDb(early, [3, 4, 5, 6, 7]) - (bandDb(late, [0, 1]) - bandDb(early, [0, 1])) : 0;
  const cents: number[] = [];
  for (let j = 2; j < frames; j++) if (!Number.isNaN(r.cents[j]!)) cents.push(r.cents[j]!);
  const jumps = cents.slice(1).map((c, i) => Math.abs(c - cents[i]!));
  const beat = (hs: number[]) => mean(hs.map((h) => {
    const ys: number[] = [];
    for (let j = 3; j < frames; j++) if (r.harm[j]![h]! > 0) ys.push(db(r.harm[j]![h]!, r.level));
    return wobble(ys);
  }).filter((x) => x > 0));
  const meanOver = (xs: Float32Array, from: number, to: number) => {
    const v: number[] = [];
    for (let j = from; j <= Math.min(to, frames - 1); j++) v.push(xs[j]!);
    return mean(v);
  };
  const floorDb = (from: number, to: number) => {
    const xs: number[] = [];
    for (let j = from; j <= Math.min(to, frames - 1); j++) xs.push(r.floor[j]!);
    return db(mean(xs), r.level) / 60;
  };
  return [
    ...a.dbs, ...b.dbs, a.slope, b.slope, a.odd, b.odd, a.centroid, b.centroid,
    ...[0.023, 0.046, 0.09, 0.18, 0.28, 0.37, 0.46, 0.6].map(env),
    Math.min(1, ((frames - 1) * dt) / SPAN), haveLate ? 1 : 0,
    (top * dt) / 0.4, clamp(decay / 60, -3, 1), clamp(highFall / 30, -2, 2),
    clamp(wobble(cents) / 30, 0, 3), clamp(mean(jumps) / 20, 0, 3),
    clamp(beat([0, 1, 2]) / 10, 0, 3), clamp(beat([3, 4, 5, 6, 7]) / 10, 0, 3),
    floorDb(1, 4), haveLate ? floorDb(lateFrom, lateTo) : floorDb(1, 4), floorDb(0, 1),
    meanOver(r.width, 1, 4), haveLate ? meanOver(r.width, lateFrom, lateTo) : meanOver(r.width, 1, 4),
    a.dbsRaw.filter((d) => d > -40).length / COUNT,
    (Math.log10(r.stretch + 1e-6) + 6) / 3, (r.pitch - 60) / 24,
  ];
}

export interface Weights {
  mean: number[];
  scale: number[];
  /** hidden × features, then hidden; families × hidden, then families. */
  w1: number[][];
  b1: number[];
  w2: number[][];
  b2: number[];
}

/** Every family's log chance for one note's numbers. */
export function logChances(x: readonly number[], weights: Weights = WEIGHTS): number[] {
  const z = x.map((v, i) => (v - weights.mean[i]!) / weights.scale[i]!);
  const hidden = weights.w1.map((row, k) => Math.max(0, row.reduce((s, w, i) => s + w * z[i]!, weights.b1[k]!)));
  const out = weights.w2.map((row, k) => row.reduce((s, w, i) => s + w * hidden[i]!, weights.b2[k]!));
  const top = Math.max(...out);
  const norm = top + Math.log(out.reduce((s, v) => s + Math.exp(v - top), 0));
  return out.map((v) => v - norm);
}

export interface Recognised {
  family: Family;
  /** The chance, 0..1. */
  p: number;
}

/** A part's families, likeliest first: the product of its notes' chances (their mean log chance), made a
 *  chance again. Empty when no note could be read. */
export function recognise(readings: readonly NoteReading[], weights: Weights = WEIGHTS): Recognised[] {
  const usable = readings.filter((r) => r.level > 0 && r.total.length >= 3);
  if (usable.length === 0) return [];
  const sums = new Array<number>(FAMILIES.length).fill(0);
  for (const r of usable) logChances(featuresOf(r), weights).forEach((v, k) => (sums[k] = sums[k]! + v / usable.length));
  const top = Math.max(...sums);
  const total = sums.reduce((s, v) => s + Math.exp(v - top), 0);
  return FAMILIES.map((family, k) => ({ family, p: Math.exp(sums[k]! - top) / total })).sort((x, y) => y.p - x.p);
}

/** The families a part is played from: the likeliest, then the next while the chance held stays under 0.8
 *  (three at most), each with a chance of 0.05 at least. */
export function familiesToTry(recognised: readonly Recognised[]): Family[] {
  const out: Family[] = [];
  let held = 0;
  for (const r of recognised) {
    if (out.length && (held >= 0.8 || out.length >= 3 || r.p < 0.05)) break;
    out.push(r.family);
    held += r.p;
  }
  return out;
}
