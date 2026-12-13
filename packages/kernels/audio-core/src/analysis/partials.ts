// The sines + noise + transients model of a sound (Serra & Smith, 1990; Verma & Meng, 2000): partials tracked
// over time (McAulay & Quatieri, 1986), what is left as a band-energy envelope, and the hits as times with
// their short spectra. `resynthesize` plays the model back, so it can be heard and compared.
import type { Pcm } from "../performance";
import { pitchToHz } from "../performance";
import { prng } from "../registry";
import { fft } from "../fft";
import { istft, stft } from "../dsp/stft";
import { clamp, durationOf, median, powerDb, round, sizeFor, spectrogram, type Band } from "./common";
import { onsets, type Onset } from "./onsets";
import { framePeaks } from "./spectra";
import type { AnalyzedNote } from "./pitch";

/** `[seconds, Hz, amplitude]`: amplitude 1 is full scale. */
export type PartialPoint = [number, number, number];

export interface PartialsModel {
  sampleRate: number;
  duration: number;
  /** Each track is one partial from its birth to its death. */
  tracks: PartialPoint[][];
  /** What the partials do not explain: the power in each band over time. */
  residual: {
    bands: Band[];
    /** Seconds between frames, and the window's length in samples. */
    step: number;
    size: number;
    /** Per frame, dB per band. */
    levelsDb: number[][];
  };
  /** Hits: the power per band (the residual's bands) that a hit adds over the residual around it, in dB. */
  transients: { t: number; levelsDb: number[] }[];
}

export interface PartialsOptions {
  /** Window and hop in samples. Defaults about 93 ms and 23 ms. */
  size?: number;
  hop?: number;
  /** A peak is a partial when it is over this level. Default -80 dB. */
  floorDb?: number;
  /** And within this many dB of its frame's strongest peak. Default 70. */
  rangeDb?: number;
  /** The most partials in one frame. Default 80. */
  maxPartials?: number;
  /** A track may move this many cents between frames. Default 60. */
  maxCents?: number;
  /** Seconds a track lasts at least. Default 0.1: noise makes shorter ones by chance. */
  minDur?: number;
  onsets?: readonly Onset[];
}

const SILENT_DB = -120;

function residualBands(sampleRate: number): Band[] {
  const bands: Band[] = [];
  // Third-octave bands from 45 Hz: the ear's resolution for noise.
  for (let lo = 44.7; lo < sampleRate / 2; lo *= 2 ** (1 / 3)) {
    const hi = Math.min(sampleRate / 2, lo * 2 ** (1 / 3));
    const centre = Math.sqrt(lo * hi);
    bands.push({ name: centre >= 1000 ? `${round(centre / 1000, 1)}k` : `${Math.round(centre)}`, lo, hi });
  }
  return bands;
}

// The amplitude a hann-windowed sine shows `d` bins from its frequency, against its peak.
const hannLobe = (d: number) => {
  const a = Math.abs(d);
  if (a < 1e-6) return 1;
  if (Math.abs(a - 1) < 1e-6) return 0.5;
  return Math.abs(Math.sin(Math.PI * a) / (Math.PI * a * (1 - a * a)));
};

export function partials(pcm: Pcm, options: PartialsOptions = {}): PartialsModel {
  const sr = pcm.sampleRate;
  const size = options.size ?? sizeFor(sr, 0.093);
  const hop = options.hop ?? size >> 2;
  const s = spectrogram(pcm, size, hop);
  const floor = 10 ** ((options.floorDb ?? -80) / 20);
  const range = 10 ** (-(options.rangeDb ?? 70) / 20);
  const maxPartials = options.maxPartials ?? 80;
  const maxCents = options.maxCents ?? 60;
  const dt = hop / sr;
  const minFrames = Math.max(2, Math.round((options.minDur ?? 0.1) / dt));

  interface Live {
    points: PartialPoint[];
    hz: number;
    missed: number;
  }
  const live: Live[] = [];
  const done: PartialPoint[][] = [];
  const end = (track: Live) => {
    if (track.points.length >= minFrames) {
      const first = track.points[0]!, last = track.points.at(-1)!;
      // A track fades in from and out to nothing over one frame, as it does in the sound.
      done.push([[Math.max(0, first[0] - dt), first[1], 0], ...track.points, [last[0] + dt, last[1], 0]]);
    }
  };
  for (let f = 0; f < s.mag.length; f++) {
    const mag = s.mag[f]!;
    let top = 0;
    for (let k = 1; k < s.bins; k++) if (mag[k]! > top) top = mag[k]!;
    let peaks = framePeaks(s, mag, 20, sr / 2, Math.max(floor, top * range));
    if (peaks.length > maxPartials) peaks = peaks.sort((a, b) => b.amp - a.amp).slice(0, maxPartials);
    // Every pair of a live track and a peak near it, nearest first: each takes the other once.
    const pairs: [number, number, number][] = [];
    for (let t = 0; t < live.length; t++) {
      for (let p = 0; p < peaks.length; p++) {
        const cents = Math.abs(1200 * Math.log2(peaks[p]!.hz / live[t]!.hz));
        if (cents <= maxCents) pairs.push([cents, t, p]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const trackTaken = new Uint8Array(live.length), peakTaken = new Uint8Array(peaks.length);
    for (const [, t, p] of pairs) {
      if (trackTaken[t] || peakTaken[p]) continue;
      trackTaken[t] = peakTaken[p] = 1;
      const track = live[t]!;
      track.points.push([f * dt, peaks[p]!.hz, peaks[p]!.amp]);
      track.hz = peaks[p]!.hz;
      track.missed = 0;
    }
    for (let t = live.length - 1; t >= 0; t--) {
      if (trackTaken[t]) continue;
      // One frame without its peak does not end a track: the peak can dip under a neighbour for a frame.
      if (++live[t]!.missed > 1) {
        end(live[t]!);
        live.splice(t, 1);
      }
    }
    for (let p = 0; p < peaks.length; p++) if (!peakTaken[p]) live.push({ points: [[f * dt, peaks[p]!.hz, peaks[p]!.amp]], hz: peaks[p]!.hz, missed: 0 });
  }
  for (const track of live) end(track);
  done.sort((a, b) => a[0]![0] - b[0]![0] || a[0]![1] - b[0]![1]);
  const tracks = done.map((t) => t.map((p) => [round(p[0], 4), round(p[1], 2), +p[2].toPrecision(4)] as PartialPoint));

  // The residual: a short-window spectrum with each partial's main lobe taken off.
  const shortSize = sizeFor(sr, 0.023);
  const shortHop = shortSize >> 1;
  const short = spectrogram(pcm, shortSize, shortHop);
  const bands = residualBands(sr);
  const left = short.mag.map((m) => Float32Array.from(m));
  const step = shortHop / sr;
  for (const track of tracks) {
    for (let i = 0; i + 1 < track.length; i++) {
      const a = track[i]!, b = track[i + 1]!;
      for (let f = Math.max(0, Math.ceil(a[0] / step)); f < left.length && f * step < b[0]; f++) {
        const x = (f * step - a[0]) / (b[0] - a[0]);
        const amp = a[2] + (b[2] - a[2]) * x;
        const bin = ((a[1] + (b[1] - a[1]) * x) * short.fftSize) / sr;
        const row = left[f]!;
        for (let k = Math.max(1, Math.ceil(bin - 6)); k <= Math.min(short.bins - 1, Math.floor(bin + 6)); k++) row[k] = Math.max(0, row[k]! - amp * hannLobe(k - bin));
      }
    }
  }
  const edges = bands.map((b) => [Math.max(1, Math.ceil((b.lo * short.fftSize) / sr)), Math.min(short.bins - 1, Math.ceil((b.hi * short.fftSize) / sr) - 1)] as const);
  const power = left.map((row) => edges.map(([lo, hi]) => {
    let p = 0;
    for (let k = lo; k <= hi; k++) p += row[k]! * row[k]!;
    return p;
  }));
  // A hit: an onset where the residual stands 6 dB over the residual around it. Its excess goes to the
  // transient, and the residual keeps the level around it.
  const transients: PartialsModel["transients"] = [];
  for (const onset of options.onsets ?? onsets(pcm)) {
    if (onset.kind !== "percussive") continue;
    const f = Math.round(onset.t / step) + 1;
    if (f < 3 || f + 3 >= power.length) continue;
    const before = power[f - 3]!, after = power[f + 3]!;
    const excess = bands.map((_, b) => Math.max(power[f - 1]![b]!, power[f]![b]!, power[f + 1]![b]!) - (before[b]! + after[b]!) / 2);
    const around = before.reduce((x, v) => x + v, 0) + after.reduce((x, v) => x + v, 0);
    const added = excess.reduce((x, v) => x + Math.max(0, v), 0);
    if (added < 2 * around || added < 1e-9) continue;
    transients.push({ t: round(onset.t, 4), levelsDb: excess.map((v) => (v > 0 ? round(Math.max(SILENT_DB, powerDb(v)), 1) : SILENT_DB)) });
    for (let i = -2; i <= 2; i++) power[f + i] = bands.map((_, b) => before[b]! + ((after[b]! - before[b]!) * (i + 3)) / 6);
  }
  return {
    sampleRate: sr,
    duration: round(durationOf(pcm), 4),
    tracks,
    residual: { bands, step, size: shortSize, levelsDb: power.map((row) => row.map((v) => Math.round(Math.max(SILENT_DB, powerDb(v))))) },
    transients,
  };
}

/** The model as sound: an oscillator per track (frequency and amplitude straight between its points), noise
 *  shaped to the residual's bands, and a short burst of shaped noise per transient. Phases are not kept, so the
 *  result matches the source in its spectrum over time, not sample by sample. */
export function resynthesize(model: PartialsModel, options: { seed?: number; sines?: boolean; noise?: boolean; transients?: boolean } = {}): Pcm {
  const sr = model.sampleRate;
  const n = Math.round(model.duration * sr);
  const out = new Float32Array(n);
  const random = prng(options.seed ?? 1);
  if (options.sines ?? true) {
    for (const track of model.tracks) {
      let phase = 2 * Math.PI * random();
      for (let i = 0; i + 1 < track.length; i++) {
        const a = track[i]!, b = track[i + 1]!;
        const from = Math.max(0, Math.round(a[0] * sr)), to = Math.min(n, Math.round(b[0] * sr));
        const count = to - from;
        if (count <= 0) continue;
        const w0 = (2 * Math.PI * a[1]) / sr, dw = ((2 * Math.PI * b[1]) / sr - w0) / count, da = (b[2] - a[2]) / count;
        for (let j = 0; j < count; j++) {
          out[from + j] = out[from + j]! + (a[2] + da * j) * Math.sin(phase);
          phase += w0 + dw * j;
        }
      }
    }
  }
  const { bands, size, step, levelsDb } = model.residual;
  const edges = bands.map((b) => [Math.max(1, Math.ceil((b.lo * size) / sr)), Math.min(size / 2, Math.ceil((b.hi * size) / sr) - 1)] as const);
  if ((options.noise ?? true) && levelsDb.length > 0) {
    const white = new Float32Array(n);
    for (let i = 0; i < n; i++) white[i] = random() * 2 - 1;
    const s = stft({ sampleRate: sr, channels: [white] }, { size, hop: size >> 2, phase: true });
    for (let f = 0; f < s.mag.length; f++) {
      const at = clamp((f * (size >> 2)) / sr / step, 0, levelsDb.length - 1);
      const lo = Math.floor(at), hi = Math.min(levelsDb.length - 1, lo + 1);
      const m = s.mag[f]!;
      let k0 = 0;
      for (let b = 0; b < bands.length; b++) {
        const [from, to] = edges[b]!;
        for (; k0 < from; k0++) m[k0] = 0;
        let have = 0;
        for (let k = from; k <= to; k++) have += m[k]! * m[k]!;
        const want = 10 ** ((levelsDb[lo]![b]! + (levelsDb[hi]![b]! - levelsDb[lo]![b]!) * (at - lo)) / 10);
        const gain = have > 0 && want > 1e-11 ? Math.sqrt(want / have) : 0;
        for (let k = from; k <= to; k++) m[k] = m[k]! * gain;
        k0 = Math.max(k0, to + 1);
      }
      for (; k0 < s.bins; k0++) m[k0] = 0;
    }
    const shaped = istft(s).channels[0]!;
    for (let i = 0; i < n; i++) out[i] = out[i]! + shaped[i]!;
  }
  if (options.transients ?? true) {
    const plan = fft(size);
    const re = new Float64Array(size), im = new Float64Array(size);
    // The same scale the analysis reads a hann frame in.
    const scale = 2 / (size / 2);
    for (const hit of model.transients) {
      for (let i = 0; i < size; i++) {
        re[i] = (random() * 2 - 1) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
        im[i] = 0;
      }
      plan.forward(re, im);
      let k0 = 0;
      const shape = (k: number, gain: number) => {
        re[k] = re[k]! * gain; im[k] = im[k]! * gain;
        if (k > 0 && k < size / 2) {
          re[size - k] = re[size - k]! * gain; im[size - k] = im[size - k]! * gain;
        }
      };
      for (let b = 0; b < bands.length; b++) {
        const [from, to] = edges[b]!;
        for (; k0 < from; k0++) shape(k0, 0);
        let have = 0;
        for (let k = from; k <= to; k++) have += (re[k]! * re[k]! + im[k]! * im[k]!) * scale * scale;
        const want = 10 ** (hit.levelsDb[b]! / 10);
        const gain = have > 0 && want > 1e-11 ? Math.sqrt(want / have) : 0;
        for (let k = from; k <= to; k++) shape(k, gain);
        k0 = Math.max(k0, to + 1);
      }
      for (; k0 <= size / 2; k0++) shape(k0, 0);
      plan.inverse(re, im);
      const start = Math.round(hit.t * sr) - (size >> 2);
      for (let i = 0; i < size; i++) if (start + i >= 0 && start + i < n) out[start + i] = out[start + i]! + re[i]!;
    }
  }
  return { sampleRate: sr, channels: [out] };
}

export interface Timbre {
  /** Notes measured. */
  notes: number;
  /** dB of each harmonic from the first, against the strongest, over the notes' held parts. */
  harmonicsDb: number[];
  /** The same at moments after a note's onset: how the spectrum changes inside a note. */
  overTime: { at: number; harmonicsDb: number[] }[];
  /** dB each harmonic gains per dB the whole note gains, across notes of different loudness: 1 keeps the
   *  spectrum's shape, over 1 is a harmonic that grows faster (a louder note is brighter). None when the notes'
   *  levels span under 6 dB. */
  perLevelDb?: number[];
  /** Seconds from 10% to 90% of the note's peak amplitude (median over notes). */
  attack: number;
  /** dB per second the note falls after its peak (median; 0 for a held tone). */
  decayDbPerSecond: number;
  /** B in f_h = h f_1 sqrt(1 + B h²): 0 for exact harmonics, about 1e-4..1e-3 for a piano string. */
  inharmonicity: number;
  /** The amplitude-weighted mean harmonic number: one number for brightness. */
  centroid: number;
}

const TIMBRE_HARMONICS = 16;
const MOMENTS = [0.01, 0.03, 0.1, 0.3, 1, 3];

interface NoteHarmonics {
  /** Per harmonic: `[seconds from the note's onset, amplitude, hz]`. */
  series: [number, number, number][][];
}

function indexTracks(model: PartialsModel): PartialPoint[][][] {
  const buckets: PartialPoint[][][] = Array.from({ length: Math.ceil(model.duration) + 2 }, () => []);
  for (const track of model.tracks) for (let b = Math.floor(track[0]![0]); b <= Math.min(buckets.length - 1, Math.floor(track.at(-1)![0])); b++) buckets[b]!.push(track);
  return buckets;
}

function harmonicsOf(note: AnalyzedNote, buckets: PartialPoint[][][], tuningHz: number): NoteHarmonics {
  const f1 = pitchToHz(note.pitch, tuningHz);
  const series: [number, number, number][][] = Array.from({ length: TIMBRE_HARMONICS }, () => []);
  const seen = new Set<PartialPoint[]>();
  const end = note.t + note.dur;
  for (let b = Math.max(0, Math.floor(note.t)); b <= Math.min(buckets.length - 1, Math.floor(end)); b++) {
    for (const track of buckets[b]!) {
      if (seen.has(track)) continue;
      seen.add(track);
      if (track.at(-1)![0] < note.t || track[0]![0] > end) continue;
      const inside = track.filter((p) => p[0] >= note.t - 0.03 && p[0] <= end + 0.03 && p[2] > 0);
      if (inside.length < 2) continue;
      const hz = median(inside.map((p) => p[1]));
      const h = Math.round(hz / f1);
      // A stiff string's partials run sharp: the allowance grows with the harmonic number.
      if (h < 1 || h > TIMBRE_HARMONICS || Math.abs(1200 * Math.log2(hz / (h * f1))) > 35 + 4 * h) continue;
      for (const p of inside) series[h - 1]!.push([p[0] - note.t, p[2], p[1]]);
    }
  }
  for (const s of series) s.sort((a, b) => a[0] - b[0]);
  return { series };
}

const at = (series: [number, number, number][], t: number): number => {
  if (series.length === 0 || t < series[0]![0] - 0.02 || t > series.at(-1)![0] + 0.02) return 0;
  let i = 0;
  while (i + 1 < series.length && series[i + 1]![0] <= t) i++;
  const a = series[i]!, b = series[Math.min(series.length - 1, i + 1)]!;
  return b[0] > a[0] ? a[1] + ((b[1] - a[1]) * clamp((t - a[0]) / (b[0] - a[0]), 0, 1)) : a[1];
};

interface NoteTimbre {
  /** Mean amplitude per harmonic over the held part. */
  amps: number[];
  level: number;
  attack: number;
  decay: number;
  inharmonicity: number;
  series: [number, number, number][][];
}

function measure(note: AnalyzedNote, buckets: PartialPoint[][][], tuningHz: number): NoteTimbre | null {
  const { series } = harmonicsOf(note, buckets, tuningHz);
  if (series.every((s) => s.length === 0)) return null;
  const amps = series.map((s) => (s.length ? Math.sqrt(s.reduce((x, p) => x + p[1] * p[1], 0) / s.length) : 0));
  // The note's level over time: its harmonics together.
  const times = [...new Set(series.flatMap((s) => s.map((p) => round(p[0], 4))))].sort((a, b) => a - b);
  const level = times.map((t) => Math.sqrt(series.reduce((x, s) => x + at(s, t) ** 2, 0)));
  let peak = 0;
  for (let i = 1; i < level.length; i++) if (level[i]! > level[peak]!) peak = i;
  const cross = (share: number) => {
    for (let i = 0; i <= peak; i++) {
      if (level[i]! >= share * level[peak]!) {
        if (i === 0) return times[0]!;
        const a = level[i - 1]!, b = level[i]!;
        return times[i - 1]! + ((times[i]! - times[i - 1]!) * (share * level[peak]! - a)) / Math.max(1e-12, b - a);
      }
    }
    return times[peak]!;
  };
  // The fall after the peak: a line through the level in dB, over the first 0.8 of what follows the peak (the
  // end of a note is its release, not its decay).
  let decay = 0;
  const until = times[peak]! + 0.8 * (Math.min(note.dur, times.at(-1)!) - times[peak]!);
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = peak; i < level.length && times[i]! <= until; i++) {
    if (level[i]! <= 0) continue;
    const y = 20 * Math.log10(level[i]!);
    n++; sx += times[i]!; sy += y; sxx += times[i]! ** 2; sxy += times[i]! * y;
  }
  if (n >= 3 && n * sxx - sx * sx > 0) decay = Math.max(0, -(n * sxy - sx * sy) / (n * sxx - sx * sx));
  // B from each harmonic's sharpness against the first: (f_h / (h f_1))² = (1 + B h²) / (1 + B).
  let num = 0, den = 0;
  const f1 = series[0]!.length ? median(series[0]!.map((p) => p[2])) : 0;
  for (let h = 2; f1 > 0 && h <= TIMBRE_HARMONICS; h++) {
    const s = series[h - 1]!;
    if (s.length < 2) continue;
    const ratio = (median(s.map((p) => p[2])) / (h * f1)) ** 2 - 1;
    num += ratio * (h * h - 1) * amps[h - 1]!;
    den += (h * h - 1) ** 2 * amps[h - 1]!;
  }
  return { amps, level: level[peak] ?? 0, attack: Math.max(0, cross(0.9) - cross(0.1)), decay, inharmonicity: den > 0 ? Math.max(0, num / den) : 0, series };
}

const relativeDb = (amps: number[]): number[] => {
  const top = Math.max(...amps, 1e-12);
  const out = amps.map((a) => round(Math.max(-90, 20 * Math.log10(Math.max(a, 1e-12) / top)), 1));
  while (out.length > 1 && out.at(-1)! <= -90) out.pop();
  return out;
};

function summarize(measured: NoteTimbre[]): Timbre {
  const mean = (pick: (m: NoteTimbre) => number[]) => Array.from({ length: TIMBRE_HARMONICS }, (_, h) => Math.sqrt(measured.reduce((x, m) => x + (pick(m)[h]! / Math.max(m.level, 1e-12)) ** 2, 0) / Math.max(1, measured.length)));
  const amps = mean((m) => m.amps);
  const overTime: Timbre["overTime"] = [];
  for (const moment of MOMENTS) {
    const reach = measured.filter((m) => m.series.some((s) => s.length && s.at(-1)![0] >= moment));
    if (reach.length < Math.max(1, measured.length / 2)) continue;
    const frame = Array.from({ length: TIMBRE_HARMONICS }, (_, h) => Math.sqrt(reach.reduce((x, m) => x + (at(m.series[h]!, moment) / Math.max(m.level, 1e-12)) ** 2, 0) / reach.length));
    overTime.push({ at: moment, harmonicsDb: relativeDb(frame) });
  }
  const levels = measured.map((m) => 20 * Math.log10(Math.max(m.level, 1e-12)));
  let perLevelDb: number[] | undefined;
  if (measured.length >= 3 && Math.max(...levels) - Math.min(...levels) >= 6) {
    perLevelDb = [];
    for (let h = 0; h < TIMBRE_HARMONICS; h++) {
      const pairs = measured.map((m, i) => [levels[i]!, m.amps[h]!] as const).filter((p) => p[1] > 1e-7);
      if (pairs.length < 3) break;
      const my = pairs.reduce((a, p) => a + 20 * Math.log10(p[1]), 0) / pairs.length;
      const mxh = pairs.reduce((a, p) => a + p[0], 0) / pairs.length;
      let sxy = 0, sxx = 0;
      for (const p of pairs) {
        sxy += (p[0] - mxh) * (20 * Math.log10(p[1]) - my);
        sxx += (p[0] - mxh) ** 2;
      }
      perLevelDb.push(sxx > 0 ? round(sxy / sxx, 2) : 1);
    }
  }
  const total = amps.reduce((a, v) => a + v, 0);
  return {
    notes: measured.length,
    harmonicsDb: relativeDb(amps),
    overTime,
    perLevelDb,
    attack: round(median(measured.map((m) => m.attack)), 4),
    decayDbPerSecond: round(median(measured.map((m) => m.decay)), 1),
    inharmonicity: +median(measured.map((m) => m.inharmonicity)).toPrecision(3),
    centroid: round(total > 0 ? amps.reduce((a, v, h) => a + v * (h + 1), 0) / total : 0, 2),
  };
}

/** What an `additive` instrument needs of a group of notes: the level of each harmonic, how that changes
 *  inside a note and with the note's loudness, the attack, the decay and the stretch of the partials. Each
 *  note's harmonics are the model's tracks that lie on multiples of its pitch while it sounds. */
export function timbreOf(notes: readonly AnalyzedNote[], model: PartialsModel, options: { tuningHz?: number } = {}): Timbre {
  const buckets = indexTracks(model);
  return summarize(notes.map((n) => measure(n, buckets, options.tuningHz ?? 440)).filter((m): m is NoteTimbre => m !== null));
}

export interface TimbreGroup {
  /** Indices into the notes given. */
  notes: number[];
  /** Lowest and highest pitch, MIDI. */
  range: [number, number];
  timbre: Timbre;
}

/** Notes sorted into parts: k-means (Lloyd, 1982) from farthest-first seeds on each note's harmonic levels,
 *  attack time, decay rate and register; the number of groups is the one with the best mean silhouette
 *  (Rousseeuw, 1987), and one group when no split reaches 0.5. Largest group first. */
export function groupByTimbre(notes: readonly AnalyzedNote[], model: PartialsModel, options: { maxGroups?: number; tuningHz?: number } = {}): TimbreGroup[] {
  const buckets = indexTracks(model);
  const measured = notes.map((n) => measure(n, buckets, options.tuningHz ?? 440));
  const ids = measured.map((m, i) => (m ? i : -1)).filter((i) => i >= 0);
  if (ids.length === 0) return [];
  const features = ids.map((i) => {
    const m = measured[i]!;
    const top = Math.max(...m.amps, 1e-12);
    const v = m.amps.slice(0, 10).map((a) => clamp(20 * Math.log10(Math.max(a, 1e-12) / top), -50, 0) / 50);
    v.push(clamp(Math.log10(Math.max(m.attack, 1e-3) / 0.01), -1, 1.5));
    v.push(clamp(m.decay / 60, 0, 1));
    v.push((notes[i]!.pitch - 60) / 48);
    return v;
  });
  const dist = (a: number[], b: number[]) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += (a[i]! - b[i]!) ** 2;
    return Math.sqrt(s);
  };
  const cluster = (k: number): number[] => {
    const centres = [features[0]!.slice()];
    while (centres.length < k) {
      let far = 0, farD = -1;
      for (let i = 0; i < features.length; i++) {
        const d = Math.min(...centres.map((c) => dist(features[i]!, c)));
        if (d > farD) {
          farD = d;
          far = i;
        }
      }
      centres.push(features[far]!.slice());
    }
    let assign = new Array<number>(features.length).fill(0);
    for (let round = 0; round < 30; round++) {
      const next = features.map((f) => {
        let best = 0;
        for (let c = 1; c < k; c++) if (dist(f, centres[c]!) < dist(f, centres[best]!)) best = c;
        return best;
      });
      const same = next.every((v, i) => v === assign[i]);
      assign = next;
      if (same && round > 0) break;
      for (let c = 0; c < k; c++) {
        const members = features.filter((_, i) => assign[i] === c);
        if (members.length) centres[c] = centres[c]!.map((_, d) => members.reduce((a, m) => a + m[d]!, 0) / members.length);
      }
    }
    return assign;
  };
  const silhouette = (assign: number[], k: number): number => {
    const sample = features.length > 400 ? Array.from({ length: 400 }, (_, i) => Math.floor((i * features.length) / 400)) : features.map((_, i) => i);
    let total = 0;
    for (const i of sample) {
      const sums = new Float64Array(k), counts = new Float64Array(k);
      for (const j of sample) {
        if (i === j) continue;
        sums[assign[j]!] = sums[assign[j]!]! + dist(features[i]!, features[j]!);
        counts[assign[j]!] = counts[assign[j]!]! + 1;
      }
      const own = counts[assign[i]!]! > 0 ? sums[assign[i]!]! / counts[assign[i]!]! : 0;
      let other = Infinity;
      for (let c = 0; c < k; c++) if (c !== assign[i] && counts[c]! > 0) other = Math.min(other, sums[c]! / counts[c]!);
      if (Number.isFinite(other)) total += (other - own) / Math.max(other, own, 1e-12);
    }
    return total / sample.length;
  };
  // A group of one or two notes is a mismeasured note, not an instrument: it joins the group nearest to it.
  const settle = (assign: number[], k: number): { assign: number[]; k: number } => {
    const least = Math.max(2, Math.ceil(features.length * 0.04));
    const counts = new Array<number>(k).fill(0);
    for (const a of assign) counts[a] = counts[a]! + 1;
    const kept = counts.map((c, i) => (c >= least ? i : -1)).filter((i) => i >= 0);
    if (kept.length === k || kept.length === 0) return { assign, k };
    const centres = kept.map((c) => features[0]!.map((_, d) => features.reduce((a, f, i) => a + (assign[i] === c ? f[d]! : 0), 0) / counts[c]!));
    return {
      k: kept.length,
      assign: assign.map((a, i) => {
        if (kept.includes(a)) return kept.indexOf(a);
        let best = 0;
        for (let c = 1; c < centres.length; c++) if (dist(features[i]!, centres[c]!) < dist(features[i]!, centres[best]!)) best = c;
        return best;
      }),
    };
  };
  let best = new Array<number>(features.length).fill(0), bestK = 1, bestScore = 0.5;
  for (let k = 2; k <= Math.min(options.maxGroups ?? 6, features.length - 1); k++) {
    const settled = settle(cluster(k), k);
    if (settled.k < 2) continue;
    const score = silhouette(settled.assign, settled.k);
    if (score > bestScore) {
      best = settled.assign;
      bestK = settled.k;
      bestScore = score;
    }
  }
  const groups: TimbreGroup[] = [];
  for (let c = 0; c < bestK; c++) {
    const members = ids.filter((_, i) => best[i] === c);
    if (members.length === 0) continue;
    const pitches = members.map((i) => notes[i]!.pitch);
    groups.push({ notes: members, range: [round(Math.min(...pitches), 2), round(Math.max(...pitches), 2)], timbre: summarize(members.map((i) => measured[i]!)) });
  }
  return groups.sort((a, b) => b.notes.length - a.notes.length);
}
