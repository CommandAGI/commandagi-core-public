// A song's own instruments, made from the song (docs/music.md § the song's own instruments). A library set is some
// other instrument: a recording's piano is one piano, in one room, through one chain. Here the notes that were
// found in a stem are described one by one, grouped by how they sound, and the cleanest notes of each group are
// cut out of the stem as the recordings of a sample set (`SampleSet`, instruments/sampled/types.ts): the
// instrument the song itself plays. What the song never plays alone is filled, and the fills are measured.
//
//   describe   each note's sound, read through a mask of its own harmonics: the harmonics' slope and centre, the
//              odd against the even, how it starts, how it falls, what stays after a quarter of a second, the
//              noise between its harmonics, the click at its start. No register: a low note and a high note of one
//              instrument are one instrument.
//   cluster    k-means on those readings; the number of groups is the one with the best mean silhouette, and one
//              group when no split reaches `SPLIT_AT`.
//   harvest    a note's cleanness is how much of what is under its own harmonics no other note claims (`alone`),
//              times the fourth root of its share of everything the stem holds while it sounds (`share`) and of the
//              stem's share of the recording there (`stem`). The cleanest notes of each pitch are cut out through
//              the mask.
//   fill       a pitch farther from every harvested note than `reach` semitones is played by a recording of the
//              nearest library set, reshaped toward the group's profile (its envelope, its fall, its start, its
//              noise). `reach` is measured: each harvested note is held out and made again from its neighbour moved
//              in pitch and from the reshaped library note, and each is read against the note itself.
//
// Pure: PCM and notes in, sets and PCM out. The sounds cut from a recording are that recording's: a place that
// writes them keeps them where the recording may be (docs/music.md).
import type { Pcm } from "../performance";
import { median, percentile, round } from "../analysis/common";
import { f0 } from "../analysis/pitch";
import { resample } from "../dsp/resample";
import { istft, stft, type Stft } from "../dsp/stft";
import type { SampleSet, SampleZone } from "../instruments/sampled/types";

/** A note as the harvest reads it: where it sounds in the stem, and its pitch. */
export interface SongNote {
  t: number;
  dur: number;
  /** MIDI as it sounds, with its fraction. */
  pitch: number;
  hz: number;
  /** B of a stretched string's partials (notes.ts). Default 0. */
  stretch?: number;
  /** The part it was found in: a group of notes keeps its parts apart in the answer. */
  part?: string;
  /** Whether the instrument its part plays now holds its notes: what a group goes by when its own fall does not
   *  say (`HOLDS_OVER`, `FALLS_UNDER`). */
  held?: boolean;
}

/** The bands a tone's envelope is read in: half octaves from 62.5 Hz to 16 kHz. */
export const ENVELOPE_BANDS: readonly number[] = Array.from({ length: 17 }, (_, i) => 62.5 * 2 ** (i / 2));

/** One note's sound. */
export interface NoteSound {
  /** dB an octave of its harmonics (the first twelve), by a line. */
  slope: number;
  /** Octaves over the fundamental of the harmonics' centre of mass. */
  centroid: number;
  /** Octaves over 1 kHz of the same centre. */
  bright: number;
  /** dB of the odd harmonics from the third against the even ones. */
  oddEven: number;
  /** Seconds from a tenth to nine tenths of the rise at its start. */
  attack: number;
  /** dB a second after its top; NaN for a note too short to say. */
  fall: number;
  /** 0..1, what is left a quarter of a second after its top; NaN for a note too short to say. */
  held: number;
  /** dB of what is between the harmonics against the harmonics, while it sounds. */
  noise: number;
  /** dB of what is over 4 kHz at its start against the same 0.1 to 0.3 s later. */
  click: number;
  /** dB per band of `ENVELOPE_BANDS` against the harmonics together; NaN under its fundamental and over its top. */
  bands: number[];
  /** 0..1, the share of the energy under its own harmonics that no other note claims. */
  alone: number;
  /** 0..1, its share of all the stem holds while it sounds. */
  share: number;
  /** 0..1, the stem's share of the recording while it sounds (1 with no recording given). */
  stem: number;
  /** alone × ∜(share × stem): what is under its harmonics must be its own; a note of a chord, or under a loud
   *  drum, is still cut out through its mask, and counts for less. */
  clean: number;
  /** The amplitude of its harmonics together at its top. */
  level: number;
}

const FEATURES = ["slope", "centroid", "bright", "oddEven", "attack", "fall", "held", "noise", "click"] as const;
type Feature = (typeof FEATURES)[number];
type Tone = Pick<NoteSound, Feature | "bands">;

/** What one unit of a tone's distance is, per reading: about the difference between two instruments of unlike
 *  kinds. The attack counts by its octaves, the fall between 45 dB a second down and 5 up. */
export const READING_SCALE = { oddEven: 12, attack: 1.5, fall: 15, held: 0.35, noise: 10, click: 10, envelope: 8, slope: 6 } as const;
const READING_WEIGHT = { oddEven: 0.4, attack: 1, fall: 1.5, held: 1, noise: 0.6, click: 0.5, envelope: 1.5 } as const;

/** How far two tones are apart: the root of the weighed mean square of their readings' differences, each in its
 *  unit. Their envelopes are held to each other band by band where both have the band (the mean difference taken
 *  out: a level is no tone), so a low note and a high note of one instrument are near; with under three bands in
 *  common, the slopes of their harmonics stand for the envelopes. No register counts. */
export function readingDistance(a: Tone, b: Tone): number {
  let sum = 0, weight = 0;
  const add = (difference: number, scale: number, w: number) => {
    if (Number.isNaN(difference)) return;
    sum += w * (difference / scale) ** 2;
    weight += w;
  };
  add(a.oddEven - b.oddEven, READING_SCALE.oddEven, READING_WEIGHT.oddEven);
  // No start reads under about 30 ms in windows of 93 ms: under that, two starts are alike.
  add(Math.log2(Math.max(a.attack, 0.03) / Math.max(b.attack, 0.03)), READING_SCALE.attack, READING_WEIGHT.attack);
  add(Math.max(-45, Math.min(5, a.fall)) - Math.max(-45, Math.min(5, b.fall)), READING_SCALE.fall, READING_WEIGHT.fall);
  add(a.held - b.held, READING_SCALE.held, READING_WEIGHT.held);
  add(a.noise - b.noise, READING_SCALE.noise, READING_WEIGHT.noise);
  add(a.click - b.click, READING_SCALE.click, READING_WEIGHT.click);
  const both = a.bands.map((v, i) => [v, b.bands[i]!] as const).filter(([x, y]) => !Number.isNaN(x) && !Number.isNaN(y));
  if (both.length >= 3) {
    const shift = both.reduce((s, [x, y]) => s + (x - y), 0) / both.length;
    add(Math.sqrt(both.reduce((s, [x, y]) => s + (x - y - shift) ** 2, 0) / both.length), READING_SCALE.envelope, READING_WEIGHT.envelope);
  } else add(a.slope - b.slope, READING_SCALE.slope, READING_WEIGHT.envelope);
  return weight > 0 ? Math.sqrt(sum / weight) : 0;
}

// ── The stem as the notes are read in it ────────────────────────────────────────────────────────────────────────────

interface Field {
  sr: number;
  size: number;
  hop: number;
  bins: number;
  perBin: number;
  dt: number;
  frames: number;
  /** Each channel's transform, with its phase: what a note is cut out of. */
  channels: Stft[];
  /** Per frame and bin, the channels' mean power. */
  power: Float32Array[];
  /** Per frame and bin, the notes' claims together: each note's modelled power under its harmonics' lobes. */
  claim: Float32Array[];
  /** Each note as its harmonics' levels times its level over time, read where no other note's harmonic is. */
  models: Map<SongNote, Model>;
  /** Per frame: the notes that sound, the energy no note claims, and all the energy. */
  count: Uint16Array;
  free: Float32Array;
  energy: Float32Array;
  /** The recording's energy per frame, where one was given. */
  mix?: Float32Array;
  /** The level every 5 ms (RMS of 10 ms), and the same of what is over about 4 kHz. */
  env: Float32Array;
  high: Float32Array;
  envHop: number;
}

/** A note as the stem shows it where it is alone: the power of harmonic h in frame f is `e[h] * g[f - from]`. Two
 *  notes that share a harmonic (an octave, a fifth) share its bins by these, not half and half: a held organ under
 *  a plucked string keeps what does not fall. */
interface Model {
  from: number;
  e: Float64Array;
  g: Float64Array;
}

const RING = 0.1;
const LEAD = 0.05;
const MODEL_HARMONICS = 48;
const harmonicHz = (n: SongNote, h: number) => h * n.hz * Math.sqrt((1 + (n.stretch ?? 0) * h * h) / (1 + (n.stretch ?? 0)));

/** The frames a note sounds in, with the ring after it. */
const spanOf = (field: Field, n: SongNote): [number, number] => {
  const from = Math.max(0, Math.min(field.frames - 1, Math.floor((n.t - LEAD) / field.dt)));
  return [from, Math.max(from, Math.min(field.frames - 1, Math.ceil((n.t + n.dur + RING) / field.dt)))];
};

/** Every bin under a note's harmonics, with the lobe's weight there (1 at the harmonic, a raised cosine to its
 *  edge: 2.5% of the frequency each side for a pitch that moves, two bins at least, under half the way to the next
 *  harmonic). */
function eachLobe(field: Field, n: SongNote, fn: (bin: number, weight: number, harmonic: number) => void): void {
  const top = Math.min(field.sr * 0.47, 16000);
  for (let h = 1; h <= MODEL_HARMONICS; h++) {
    const hz = harmonicHz(n, h);
    if (hz > top) break;
    const centre = hz / field.perBin;
    const half = Math.min(Math.max(2, (0.025 * hz) / field.perBin), Math.max(1.2, (0.48 * n.hz) / field.perBin));
    for (let b = Math.max(1, Math.ceil(centre - half)); b <= Math.min(field.bins - 2, Math.floor(centre + half)); b++) fn(b, Math.cos((0.5 * Math.PI * (b - centre)) / (half + 1)) ** 2, h);
  }
}

function levels(x: Float32Array, sr: number, hop: number): Float32Array {
  const out = new Float32Array(Math.floor(x.length / hop) + 1);
  for (let i = 0; i < out.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i * hop - hop); j < Math.min(x.length, i * hop + hop); j++, c++) s += x[j]! * x[j]!;
    out[i] = Math.sqrt(c ? s / c : 0);
  }
  return out;
}

function fieldOf(stem: Pcm, notes: readonly SongNote[], mix?: Pcm): Field {
  const sr = stem.sampleRate;
  const size = 2 ** Math.round(Math.log2(sr * 0.093)), hop = size >> 2;
  const channels = stem.channels.map((_, c) => stft(stem, { size, hop, phase: true, channel: c }));
  const frames = channels[0]!.mag.length, bins = channels[0]!.bins;
  const power = Array.from({ length: frames }, (_, f) => {
    const row = new Float32Array(bins);
    for (const ch of channels) for (let k = 0; k < bins; k++) row[k] = row[k]! + ch.mag[f]![k]! ** 2 / channels.length;
    return row;
  });
  const field: Field = { sr, size, hop, bins, perBin: sr / channels[0]!.fftSize, dt: hop / sr, frames, channels, power, claim: Array.from({ length: frames }, () => new Float32Array(bins)), models: new Map(), count: new Uint16Array(frames), free: new Float32Array(frames), energy: new Float32Array(frames), env: new Float32Array(0), high: new Float32Array(0), envHop: Math.max(1, Math.round(0.005 * sr)) };
  // First every note claims its lobes alike: where a harmonic's lobe holds no other note's claim it is read as the
  // note's own, and those readings are the note's model.
  const cover = Array.from({ length: frames }, () => new Float32Array(bins));
  for (const n of notes) {
    const [from, to] = spanOf(field, n);
    for (let f = from; f <= to; f++) field.count[f] = field.count[f]! + 1;
    eachLobe(field, n, (b, w) => {
      for (let f = from; f <= to; f++) cover[f]![b] = cover[f]![b]! + w;
    });
  }
  for (const n of notes) {
    const [from, to] = spanOf(field, n);
    const span = to - from + 1;
    const own = Array.from({ length: MODEL_HARMONICS + 1 }, () => new Float64Array(span));
    const mine = Array.from({ length: MODEL_HARMONICS + 1 }, () => new Float64Array(span));
    const all = Array.from({ length: MODEL_HARMONICS + 1 }, () => new Float64Array(span));
    eachLobe(field, n, (b, w, h) => {
      for (let f = from; f <= to; f++) {
        own[h]![f - from] = own[h]![f - from]! + power[f]![b]!;
        mine[h]![f - from] = mine[h]![f - from]! + w;
        all[h]![f - from] = all[h]![f - from]! + cover[f]![b]!;
      }
    });
    const free = (h: number, i: number) => mine[h]![i]! > 0 && all[h]![i]! - mine[h]![i]! <= 0.1 * mine[h]![i]!;
    const g0 = new Float64Array(span);
    for (let i = 0; i < span; i++) for (let h = 1; h <= MODEL_HARMONICS; h++) if (free(h, i)) g0[i] = g0[i]! + own[h]![i]!;
    const e = new Float64Array(MODEL_HARMONICS + 1).fill(-1);
    for (let h = 1; h <= MODEL_HARMONICS; h++) {
      let top = 0, under = 0;
      for (let i = 0; i < span; i++) if (free(h, i) && g0[i]! > 0) {
        top += own[h]![i]!;
        under += g0[i]!;
      }
      if (under > 0) e[h] = top / under;
    }
    // A harmonic that is never alone lies between its neighbours (in dB), or falls from the last one known at 12 dB
    // an octave; a note with none alone falls so from its first.
    const known = Array.from({ length: MODEL_HARMONICS }, (_, i) => i + 1).filter((h) => e[h]! >= 0);
    for (let h = 1; h <= MODEL_HARMONICS; h++) {
      if (e[h]! >= 0) continue;
      const below = known.filter((k) => k < h).at(-1), above = known.find((k) => k > h);
      if (below !== undefined && above !== undefined) e[h] = Math.exp(Math.log(Math.max(e[below]!, 1e-12)) + ((Math.log(Math.max(e[above]!, 1e-12)) - Math.log(Math.max(e[below]!, 1e-12))) * Math.log(h / below)) / Math.log(above / below));
      else if (below !== undefined) e[h] = e[below]! * (below / h) ** 4;
      else if (above !== undefined) e[h] = e[above]!;
      else e[h] = h ** -4;
    }
    // Its level over time: what is alone in a frame against what the model says is alone there; a frame with
    // nothing alone lies between its neighbours.
    const g = new Float64Array(span).fill(-1);
    for (let i = 0; i < span; i++) {
      let said = 0;
      for (let h = 1; h <= MODEL_HARMONICS; h++) if (free(h, i)) said += e[h]!;
      if (said > 0) g[i] = g0[i]! / said;
    }
    const seen = Array.from({ length: span }, (_, i) => i).filter((i) => g[i]! >= 0);
    for (let i = 0; i < span; i++) {
      if (g[i]! >= 0) continue;
      const before = seen.filter((k) => k < i).at(-1), after = seen.find((k) => k > i);
      if (before !== undefined && after !== undefined) g[i] = g[before]! + ((g[after]! - g[before]!) * (i - before)) / (after - before);
      else if (before !== undefined) g[i] = g[before]!;
      else if (after !== undefined) g[i] = g[after]!;
      else {
        // Never alone: its share of what is under its lobes, split alike.
        let sum = 0;
        for (let h = 1; h <= MODEL_HARMONICS; h++) if (all[h]![i]! > 0) sum += (own[h]![i]! * mine[h]![i]!) / all[h]![i]!;
        g[i] = sum / e.reduce((t, v, h) => (h ? t + v : t), 0);
      }
    }
    field.models.set(n, { from, e, g });
  }
  for (const n of notes) {
    const [from, to] = spanOf(field, n);
    const model = field.models.get(n)!;
    eachLobe(field, n, (b, w, h) => {
      for (let f = from; f <= to; f++) field.claim[f]![b] = field.claim[f]![b]! + model.e[h]! * model.g[f - from]! * w;
    });
  }
  for (let f = 0; f < frames; f++) {
    let all = 0, free = 0;
    for (let k = 1; k < bins - 1; k++) {
      all += power[f]![k]!;
      if (field.claim[f]![k]! <= 0) free += power[f]![k]!;
    }
    field.energy[f] = all;
    field.free[f] = free;
  }
  if (mix && mix.sampleRate === sr) {
    const whole = stft(mix, { size, hop });
    field.mix = Float32Array.from({ length: frames }, (_, f) => (whole.mag[f] ? whole.mag[f]!.reduce((s, v) => s + v * v, 0) : 0));
  }
  const mono = new Float32Array(stem.channels[0]!.length);
  for (const c of stem.channels) for (let i = 0; i < mono.length; i++) mono[i] = mono[i]! + c[i]! / stem.channels.length;
  field.env = levels(mono, sr, field.envHop);
  // What is over about 4 kHz: the second difference rises 12 dB an octave to the top.
  const sharp = new Float32Array(mono.length);
  for (let i = 2; i < mono.length; i++) sharp[i] = mono[i]! - 2 * mono[i - 1]! + mono[i - 2]!;
  field.high = levels(sharp, sr, field.envHop);
  return field;
}

/** One note read through its mask. */
function readNote(field: Field, n: SongNote): NoteSound {
  const [from, to] = spanOf(field, n);
  const model = field.models.get(n)!;
  const H = 24;
  const frames = to - from + 1;
  const harmonic = Array.from({ length: frames }, () => new Float64Array(H + 1));
  const own = new Float64Array(frames), under = new Float64Array(frames);
  eachLobe(field, n, (b, w, h) => {
    for (let f = from; f <= to; f++) {
      const p = field.power[f]![b]!;
      const mine = (p * model.e[h]! * model.g[f - from]! * w) / Math.max(field.claim[f]![b]!, 1e-30);
      own[f - from] = own[f - from]! + mine;
      under[f - from] = under[f - from]! + p;
      if (h <= H) harmonic[f - from]![h] = harmonic[f - from]![h]! + mine;
    }
  });
  let ownAll = 0, underAll = 0, withFree = 0, everything = 0, stemAll = 0, mixAll = 0;
  for (let i = 0; i < frames; i++) {
    const f = from + i;
    ownAll += own[i]!;
    underAll += under[i]!;
    withFree += own[i]! + field.free[f]! / Math.max(1, field.count[f]!);
    everything += field.energy[f]!;
    if (field.mix) {
      stemAll += field.energy[f]!;
      mixAll += field.mix[f]!;
    }
  }
  const alone = underAll > 0 ? ownAll / underAll : 0;
  const share = everything > 0 ? Math.min(1, withFree / everything) : 0;
  const stem = field.mix ? (mixAll > 0 ? Math.min(1, stemAll / mixAll) : 0) : 1;
  // Its top in the first quarter of a second, and its life after.
  const first = Math.max(0, Math.round(n.t / field.dt) - from);
  let peak = Math.min(frames - 1, first);
  for (let i = first; i < Math.min(frames, first + Math.round(0.25 / field.dt) + 1); i++) if (own[i]! > own[peak]!) peak = i;
  const end = Math.min(frames - 1, Math.round((n.t + n.dur) / field.dt) - from);
  // Its fall is read before its let-go (the last 70 ms are a damper's, a hand's), over 0.6 s at most: a short
  // note and a long note of one instrument then read alike. A note that gives under 0.14 s of that does not say.
  const steady = end - Math.round(0.07 / field.dt);
  const points: [number, number][] = [];
  for (let i = peak; i <= Math.min(steady, peak + Math.round(0.6 / field.dt)); i++) if (own[i]! > 0 && own[peak]! > 0) points.push([(i - peak) * field.dt, 10 * Math.log10(own[i]! / own[peak]!)]);
  let fall = NaN;
  if (points.length >= Math.max(4, Math.round(0.14 / field.dt))) {
    const mx = points.reduce((s, p) => s + p[0], 0) / points.length, my = points.reduce((s, p) => s + p[1], 0) / points.length;
    const spread = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
    fall = spread > 0 ? points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / spread : NaN;
  }
  const later = peak + Math.round(0.25 / field.dt);
  // What is left a quarter of a second after its top: read where the note lasts so long, else what its fall says.
  const held = own[peak]! > 0 ? (later <= steady ? Math.min(1, Math.sqrt(own[later]! / own[peak]!)) : Number.isNaN(fall) ? NaN : Math.min(1, 10 ** ((fall * 0.25) / 20))) : NaN;
  // The harmonics while it sounds: from its top for 0.3 s, or to its end.
  const amps = new Float64Array(H + 1);
  let noise = 0, tone = 0;
  for (let i = peak; i <= Math.min(end, peak + Math.round(0.3 / field.dt)); i++) {
    for (let h = 1; h <= H; h++) amps[h] = amps[h]! + harmonic[i]![h]!;
    noise += field.free[from + i]! / Math.max(1, field.count[from + i]!);
    tone += own[i]!;
  }
  const total = amps.reduce((s, v) => s + v, 0);
  const top = Math.min(H, Math.floor(Math.min(field.sr * 0.47, 16000) / n.hz));
  const dbOf = (h: number) => 10 * Math.log10(Math.max(amps[h]!, total * 1e-7, 1e-30) / Math.max(total, 1e-30));
  let sx = 0, sy = 0, sxx = 0, sxy = 0, count = 0, weighed = 0, odd = 0, even = 0;
  for (let h = 1; h <= top; h++) {
    weighed += h * amps[h]!;
    if (h % 2 === 0) even += amps[h]!;
    else if (h >= 3) odd += amps[h]!;
    if (h <= 12) {
      const x = Math.log2(h), y = dbOf(h);
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      count++;
    }
  }
  const slope = count >= 3 ? (count * sxy - sx * sy) / Math.max(count * sxx - sx * sx, 1e-9) : 0;
  const centre = total > 0 ? weighed / total : 1;
  const bands = ENVELOPE_BANDS.map((hz) => {
    const at = hz / n.hz;
    if (at < 0.9 || at > top + 0.1 || total <= 0) return NaN;
    const lo = Math.max(1, Math.min(top, Math.floor(at))), hi = Math.min(top, lo + 1);
    const mix = hi > lo ? Math.max(0, Math.min(1, Math.log2(Math.max(at, 1) / lo) / Math.log2(hi / lo))) : 0;
    return round(dbOf(lo) + (dbOf(hi) - dbOf(lo)) * mix, 2);
  });
  // The start, in the note's own level frame by frame: from a tenth to nine tenths of its top (a window is
  // 93 ms long, so no start reads under about 30 ms; the click says what is faster).
  const levelAt = (i: number) => Math.sqrt(Math.max(0, own[Math.max(0, Math.min(frames - 1, i))]!));
  const crossing = (share: number) => {
    const want = share * levelAt(peak);
    for (let i = 0; i <= peak; i++) {
      if (levelAt(i) >= want) return i === 0 ? 0 : i - 1 + (want - levelAt(i - 1)) / Math.max(levelAt(i) - levelAt(i - 1), 1e-12);
    }
    return peak;
  };
  const attack = Math.max(0.004, (crossing(0.9) - crossing(0.1)) * field.dt);
  const at = (seconds: number) => Math.max(0, Math.min(field.env.length - 1, Math.round((seconds * field.sr) / field.envHop)));
  let click = 0, after = 0, afters = 0;
  for (let i = at(n.t - 0.01); i <= at(n.t + 0.04); i++) click = Math.max(click, field.high[i]!);
  for (let i = at(n.t + 0.1); i <= at(n.t + 0.3); i++, afters++) after += field.high[i]!;
  return {
    slope: round(slope, 2),
    centroid: round(Math.log2(Math.max(centre, 1)), 3),
    bright: round(Math.log2(Math.max(centre * n.hz, 20) / 1000), 3),
    oddEven: round(Math.max(-24, Math.min(24, 10 * Math.log10(Math.max(odd, 1e-30) / Math.max(even, 1e-30)))), 2),
    attack: round(attack, 4),
    fall: Number.isNaN(fall) ? NaN : round(fall, 2),
    held: Number.isNaN(held) ? NaN : round(held, 3),
    noise: round(Math.max(-60, Math.min(6, 10 * Math.log10(Math.max(noise, 1e-30) / Math.max(tone, 1e-30)))), 2),
    click: round(Math.max(-12, Math.min(40, 20 * Math.log10(Math.max(click, 1e-12) / Math.max(afters ? after / afters : 0, 1e-12)))), 2),
    bands,
    alone: round(alone, 3),
    share: round(share, 3),
    stem: round(stem, 3),
    clean: round(alone * (share * stem) ** 0.25, 3),
    level: Math.sqrt(Math.max(own[peak]!, 0)),
  };
}

/** Each note's sound, read in the stem through the mask of its own harmonics. `mix`: the recording the stem was
 *  separated from, for the stem's share of it. */
export function describeNotes(stem: Pcm, notes: readonly SongNote[], mix?: Pcm): NoteSound[] {
  const field = fieldOf(stem, notes, mix);
  return notes.map((n) => readNote(field, n));
}

/** A sound of one note read as the notes of a stem are: a recording of a library set, a harvested note. */
export function describeTone(sound: Pcm, pitchHz: number, start = 0.005): NoteSound {
  const seconds = sound.channels[0]!.length / sound.sampleRate;
  const note: SongNote = { t: start, dur: Math.max(0.05, seconds - start - RING), pitch: 69 + 12 * Math.log2(pitchHz / 440), hz: pitchHz };
  // Half a window of silence before it: its start is read as a note's in a stem is.
  const lead = Math.round(0.1 * sound.sampleRate);
  const padded: Pcm = { sampleRate: sound.sampleRate, channels: sound.channels.map((c) => { const out = new Float32Array(c.length + lead); out.set(c, lead); return out; }) };
  const placed = { ...note, t: note.t + 0.1 };
  return readNote(fieldOf(padded, [placed]), placed);
}

// ── The groups ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The mean silhouette from which the notes are more than one instrument, and how far the middles of two groups
 *  must be apart (in the tone's distance: 1 is about two instruments of unlike kinds). */
export const SPLIT_AT = 0.45;
export const APART = 0.6;
/** A note says how it sounds when half of what is under its harmonics is its own, and it lasts a tenth of a second. */
const SAYS = 0.5;

export interface Grouping {
  /** The group of each note. */
  assign: number[];
  groups: number;
  /** The mean silhouette of each number of groups that was tried (Rousseeuw, 1987), its smallest group, and the
   *  least distance between two groups' middle notes. */
  tried: { groups: number; silhouette: number; smallest: number; apart: number }[];
}

/** The notes grouped by how they sound: k-medoids (Kaufman & Rousseeuw, 1987) on the
 *  tone's distance between the notes that say how they sound; the others go with the nearest group's middle note.
 *  The number of groups is the one with the best mean silhouette over `SPLIT_AT` whose groups are `APART` and hold
 *  four notes and a twelfth of the notes each; else one group. */
export function groupNotes(readings: readonly NoteSound[], notes: readonly SongNote[], most = 4): Grouping {
  const clear = readings.map((_, i) => i).filter((i) => readings[i]!.alone >= SAYS && notes[i]!.dur >= 0.1);
  const one: Grouping = { assign: readings.map(() => 0), groups: 1, tried: [] };
  const n = clear.length;
  if (n < 8) return one;
  const d = Array.from({ length: n }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) d[i]![j] = d[j]![i] = readingDistance(readings[clear[i]!]!, readings[clear[j]!]!);
  const total = (i: number, of: readonly number[]) => of.reduce((s, j) => s + d[i]![j]!, 0);
  const everyone = Array.from({ length: n }, (_, i) => i);
  const cluster = (k: number): { medoids: number[]; at: number[] } => {
    // The first seed is the note nearest to all the others: the same notes give the same groups.
    const medoids = [everyone.reduce((best, i) => (total(i, everyone) < total(best, everyone) ? i : best))];
    // Each next seed is the note that brings the most notes nearer to a seed (the BUILD step): a single odd note
    // is far from every seed and brings nothing with it.
    while (medoids.length < k) {
      const now = everyone.map((i) => Math.min(...medoids.map((m) => d[i]![m]!)));
      const gain = (c: number) => everyone.reduce((s, i) => s + Math.max(0, now[i]! - d[i]![c]!), 0);
      medoids.push(everyone.filter((i) => !medoids.includes(i)).reduce((best, c) => (gain(c) > gain(best) ? c : best)));
    }
    let at = everyone.map(() => 0);
    for (let pass = 0; pass < 30; pass++) {
      at = everyone.map((i) => medoids.reduce((best, m, c) => (d[i]![m]! < d[i]![medoids[best]!]! ? c : best), 0));
      let changed = false;
      medoids.forEach((m, c) => {
        const members = everyone.filter((i) => at[i] === c);
        if (!members.length) return;
        const next = members.reduce((best, i) => (total(i, members) < total(best, members) ? i : best));
        if (next !== m) {
          medoids[c] = next;
          changed = true;
        }
      });
      if (!changed) break;
    }
    return { medoids, at };
  };
  const silhouette = (at: number[], k: number) => {
    let sum = 0;
    for (const i of everyone) {
      const sums = new Array<number>(k).fill(0), counts = new Array<number>(k).fill(0);
      for (const j of everyone) {
        if (i === j) continue;
        sums[at[j]!] = sums[at[j]!]! + d[i]![j]!;
        counts[at[j]!] = counts[at[j]!]! + 1;
      }
      const own = counts[at[i]!]! > 0 ? sums[at[i]!]! / counts[at[i]!]! : 0;
      const other = Math.min(...sums.map((s, c) => (c !== at[i] && counts[c]! > 0 ? s / counts[c]! : Infinity)));
      if (Number.isFinite(other)) sum += (other - own) / Math.max(other, own, 1e-12);
    }
    return sum / n;
  };
  let best = one, bestScore = SPLIT_AT;
  const tried: Grouping["tried"] = [];
  for (let k = 2; k <= Math.min(most, n - 1); k++) {
    const { medoids, at } = cluster(k);
    const smallest = Math.min(...Array.from({ length: k }, (_, c) => at.filter((x) => x === c).length));
    const score = silhouette(at, k);
    let apart = Infinity;
    for (let x = 0; x < k; x++) for (let y = x + 1; y < k; y++) apart = Math.min(apart, d[medoids[x]!]![medoids[y]!]!);
    tried.push({ groups: k, silhouette: round(score, 3), smallest, apart: round(apart, 3) });
    // A group of a few notes is a few misread notes, not an instrument.
    if (smallest < Math.max(4, n / 12) || apart < APART) continue;
    // More groups must be clearly better than fewer: one instrument's notes always part a little better in many.
    if (score > bestScore + (best.groups > 1 ? 0.05 : 0)) {
      bestScore = score;
      const middles = medoids.map((m) => readings[clear[m]!]!);
      best = { assign: readings.map((r) => middles.reduce((nearest, m, c) => (readingDistance(r, m) < readingDistance(r, middles[nearest]!) ? c : nearest), 0)), groups: k, tried };
    }
  }
  return { ...best, tried };
}

// ── The harvest ────────────────────────────────────────────────────────────────────────────────────────────────────

/** One harvested note: its file, and how it was read. */
export interface Harvested {
  file: string;
  /** The note's index among the notes given. */
  note: number;
  pitch: number;
  clean: number;
  alone: number;
  share: number;
  seconds: number;
}

/** What a group of notes is, as one instrument. */
export interface Profile extends Pick<NoteSound, Feature | "bands"> {
  /** True: its notes hold (a bow, a breath, a pad). False: they fall (a hammer, a pluck). */
  holds: boolean;
}

/** A group whose notes fall by under `HOLDS_OVER` dB a second holds them: its recordings repeat while a key is
 *  down. A group that falls by `FALLS_UNDER` or faster (the rule of falls.ts) plays its recordings as they are.
 *  Between the two the fall does not say (a struck note in a long room, a bowed note let go, a chord's note read
 *  through its mask): the group is what most of its notes' parts play now (`SongNote.held`), and struck where they
 *  do not say (a bass guitar's note falls by 8 dB a second: repeated, its fall would be a swell every pass). */
export const HOLDS_OVER = -4;
export const FALLS_UNDER = -12;

const middleOf = (values: number[]) => {
  const have = values.filter((v) => !Number.isNaN(v));
  return have.length ? median(have) : NaN;
};

/** The middle of each reading over the notes that say how they sound (or over all, when under four do). */
export function profileOf(readings: readonly NoteSound[]): Profile {
  const clear = readings.filter((r) => r.alone >= SAYS);
  const from = clear.length >= 4 ? clear : readings;
  const mid = Object.fromEntries(FEATURES.map((f) => [f, middleOf(from.map((r) => r[f]))])) as Record<Feature, number>;
  const bands = ENVELOPE_BANDS.map((_, b) => {
    const have = from.map((r) => r.bands[b]!).filter((v) => !Number.isNaN(v));
    return have.length >= Math.max(2, 0.2 * from.length) ? round(median(have), 2) : NaN;
  });
  return { ...mid, fall: Number.isNaN(mid.fall) ? 0 : mid.fall, bands, holds: !(mid.fall <= HOLDS_OVER) };
}

const monoOf = (pcm: Pcm) => {
  const out = new Float32Array(pcm.channels[0]!.length);
  for (const c of pcm.channels) for (let i = 0; i < out.length; i++) out[i] = out[i]! + c[i]! / pcm.channels.length;
  return out;
};

/** A note cut out of the stem through its mask: its own share of every bin under its harmonics, and its share of
 *  what no note claims (its noise, its start). A note that sounds alone comes out as the stem itself. */
function cut(field: Field, n: SongNote, holds: boolean): Pcm {
  const pad = field.size / field.hop;
  const from = Math.max(0, Math.floor((n.t - LEAD) / field.dt)), to = Math.min(field.frames - 1, Math.ceil((n.t + n.dur + (holds ? 0.3 : RING)) / field.dt));
  const first = Math.max(0, from - pad), last = Math.min(field.frames - 1, to + pad);
  const model = field.models.get(n)!;
  const reach = model.g.length - 1;
  const masks = Array.from({ length: last - first + 1 }, (_, i) => {
    const f = first + i;
    const mask = new Float32Array(field.bins);
    if (f < from || f > to) return mask;
    const others = Math.max(1, field.count[f]!);
    for (let k = 0; k < field.bins; k++) if (field.claim[f]![k]! <= 0) mask[k] = 1 / others;
    return mask;
  });
  eachLobe(field, n, (b, w, h) => {
    for (let f = from; f <= to; f++) if (field.claim[f]![b]! > 0) masks[f - first]![b] = Math.min(1, (model.e[h]! * model.g[Math.min(reach, f - model.from)]! * w) / field.claim[f]![b]!);
  });
  const channels = field.channels.map((ch) => {
    const slice: Stft = { ...ch, length: (last - first) * field.hop, mag: masks.map((m, i) => Float32Array.from(ch.mag[first + i]!, (v, k) => v * m[k]!)), phase: ch.phase!.slice(first, last + 1) };
    return istft(slice).channels[0]!;
  });
  // One channel: the louder one. A recording of the set is the instrument, not its place in the song's picture: a
  // part's place and width are the song's (seat.ts), and a cut of two channels would bring the stem's own width
  // under them (2026-11-14: a ballad's notes read 0.96 broad for the recording's 0.53). The channels' mean would
  // cancel what a mix has made unlike in its two sides.
  const energy = channels.map((c) => c.reduce((s, v) => s + v * v, 0));
  return { sampleRate: field.sr, channels: [channels[energy.indexOf(Math.max(...energy))]!] };
}

/** A cut note as a recording of a set: from 5 ms before it passes 30 dB under its top to where it is last within
 *  50 dB (faded over 30 ms), at full scale. Null for a sound of nothing. */
function trimmed(sound: Pcm): Pcm | null {
  const x = monoOf(sound), sr = sound.sampleRate;
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (!(peak > 1e-6)) return null;
  let start = 0;
  while (start < x.length && Math.abs(x[start]!) < peak * 0.0316) start++;
  start = Math.max(0, start - Math.round(0.005 * sr));
  let end = x.length - 1;
  while (end > start && Math.abs(x[end]!) < peak * 0.00316) end--;
  end = Math.min(x.length, end + Math.round(0.03 * sr));
  if (end - start < 0.05 * sr) return null;
  let top = 0;
  for (const c of sound.channels) for (let i = start; i < end; i++) top = Math.max(top, Math.abs(c[i]!));
  const rise = Math.round(0.002 * sr), fade = Math.round(0.03 * sr);
  return {
    sampleRate: sr,
    channels: sound.channels.map((c) => {
      const out = new Float32Array(end - start);
      for (let i = 0; i < out.length; i++) out[i] = ((c[start + i]! * 0.98) / top) * Math.min(1, (i + 1) / rise, (out.length - i) / fade);
      return out;
    }),
  };
}

/** The seconds of a held recording that repeat: both ends as loud, and the wave at the end most like the wave at
 *  the start, a longer loop preferred. Null where under an eighth of a second can repeat. */
export function loopOf(x: Float32Array, sr: number, hz: number, from: number, to: number): [number, number] | null {
  const period = sr / hz;
  const a0 = Math.round(from * sr), b0 = Math.round(to * sr);
  if (b0 - a0 < Math.max(0.125 * sr, 8 * period)) return null;
  const width = Math.round(Math.max(4 * period, 0.02 * sr));
  const rms = (at: number) => {
    let s = 0;
    for (let i = at; i < at + width; i++) s += (x[i] ?? 0) ** 2;
    return Math.sqrt(s / width);
  };
  const alike = (a: number, b: number) => {
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < width; i++) {
      const u = x[a + i] ?? 0, v = x[b + i] ?? 0;
      ab += u * v;
      aa += u * u;
      bb += v * v;
    }
    return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : -1;
  };
  let best: { a: number; b: number; score: number } | null = null;
  for (let step = 0; step < 6; step++) {
    const a = a0 + Math.round((step / 6) * 0.4 * (b0 - a0));
    const most = Math.floor((b0 - width - a) / period);
    for (let k = most; k >= Math.max(8, most - 12); k--) {
      const near = a + Math.round(k * period);
      // The end is moved within half a period to where the wave fits best.
      let b = near, fit = -1;
      for (let d = -Math.ceil(period / 2); d <= Math.ceil(period / 2); d++) {
        const c = alike(a, near + d);
        if (c > fit) {
          fit = c;
          b = near + d;
        }
      }
      if (b + width > x.length || b - a < 0.125 * sr) continue;
      const la = rms(a), lb = rms(b);
      const score = fit - 0.02 * Math.abs(20 * Math.log10(Math.max(la, 1e-9) / Math.max(lb, 1e-9))) + (0.1 * (b - a)) / (b0 - a0);
      if (!best || score > best.score) best = { a, b, score };
    }
  }
  return best ? [round(best.a / sr, 4), round(best.b / sr, 4)] : null;
}

/** The pitch a sound of one note is read at (MIDI, the middle of the kernel's `f0` over it), or null where none is read. */
function pitchOf(sound: Pcm): number | null {
  const track = f0({ sampleRate: sound.sampleRate, channels: [monoOf(sound)] });
  const voiced = Array.from(track.pitch).filter((p, i) => p > 0 && track.confidence[i]! > 0.5).sort((a, b) => a - b);
  return voiced.length >= 4 ? voiced[voiced.length >> 1]! : null;
}

/** The numbers of a recording as a zone: its level's gain, how long it takes to speak, its fall or its loop. */
function zoneOf(file: string, sound: Pcm, hz: number, holds: boolean, letGo?: number): SampleZone {
  const x = monoOf(sound), sr = sound.sampleRate;
  const hop = Math.max(1, Math.round(0.005 * sr));
  const env = levels(x, sr, hop);
  let top = 0;
  for (let i = 1; i < env.length; i++) if (env[i]! > env[top]!) top = i;
  let risen = 0;
  while (risen < top && env[risen]! < 0.9 * env[top]!) risen++;
  const attack = (risen * hop) / sr;
  const seconds = x.length / sr;
  // Its loud part: the loudest fifth of a second.
  const span = Math.max(1, Math.round(0.2 / 0.005));
  let loud = 0;
  for (let i = 0; i + span <= Math.max(span, env.length); i++) {
    let s = 0;
    for (let j = i; j < Math.min(env.length, i + span); j++) s += env[j]! ** 2;
    loud = Math.max(loud, Math.sqrt(s / span));
  }
  const zone: SampleZone = { file, root: round(69 + 12 * Math.log2(hz / 440), 2), layer: 0, gainDb: round(-20 - 20 * Math.log10(Math.max(loud, 1e-6)), 2), seconds: round(seconds, 4), attack: round(attack, 4) };
  if (holds) {
    const end = Math.min(letGo ?? seconds, seconds - 0.03);
    // The loop starts 0.3 s after the note has risen where the recording is long enough to leave 0.35 s to repeat
    // (the voice crossfades the loop's end into the quarter of a second before its start: a loop that starts at
    // the rise is joined over 10 ms, and bumps at every pass), and 0.06 s after it at least.
    const loop = loopOf(x, sr, hz, attack + Math.max(0.06, Math.min(0.3, end - attack - 0.37)), end - 0.02);
    if (loop) {
      zone.loop = loop;
      if (letGo !== undefined && letGo < seconds - 0.05) zone.tail = round(letGo, 4);
    }
  } else {
    const points: [number, number][] = [];
    for (let i = top; i < Math.min(env.length, top + Math.round(1 / 0.005)); i++) if (env[i]! > env[top]! * 0.003) points.push([((i - top) * hop) / sr, 20 * Math.log10(env[i]! / env[top]!)]);
    if (points.length >= 8) {
      const mx = points.reduce((s, p) => s + p[0], 0) / points.length, my = points.reduce((s, p) => s + p[1], 0) / points.length;
      const spread = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
      // 60 dB a second at most: a faster reading is a short note's let-go.
      if (spread > 0) zone.fall = round(Math.max(-60, Math.min(0, points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / spread)), 2);
    }
  }
  return zone;
}

// ── The fills ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A library set as the fills read it. */
export interface LibrarySet {
  set: SampleSet;
  /** The set's recordings that are at hand, by zone. */
  sound(zone: SampleZone): Pcm | undefined;
}

/** A recording of a library set reshaped toward a profile: its envelope band by band (12 dB at most, the means
 *  taken out), the noise between its harmonics, its fall (a struck one) and its start. */
export function reshape(sound: Pcm, hz: number, from: Pick<NoteSound, Feature | "bands">, to: Profile): Pcm {
  const sr = sound.sampleRate;
  const both = ENVELOPE_BANDS.map((_, b) => [to.bands[b]!, from.bands[b]!] as const);
  const defined = both.map(([x, y], b) => (!Number.isNaN(x) && !Number.isNaN(y) ? b : -1)).filter((b) => b >= 0);
  const shift = defined.length ? defined.reduce((s, b) => s + both[b]![0] - both[b]![1], 0) / defined.length : 0;
  const gains = ENVELOPE_BANDS.map((_, b) => {
    if (defined.length < 3) return 0;
    const nearest = defined.reduce((best, d) => (Math.abs(d - b) < Math.abs(best - b) ? d : best));
    // A band neither tone has keeps the nearest band's change, less with each half octave away.
    return (Math.max(-12, Math.min(12, both[nearest]![0] - both[nearest]![1] - shift)) * 1) / (1 + 0.5 * Math.abs(nearest - b));
  });
  const noiseDb = Math.max(-12, Math.min(12, to.noise - from.noise));
  const size = 2 ** Math.round(Math.log2(sr * 0.046)), hop = size >> 2;
  const note: SongNote = { t: 0, dur: sound.channels[0]!.length / sr, pitch: 69 + 12 * Math.log2(hz / 440), hz };
  const channels = sound.channels.map((_, c) => {
    const s = stft(sound, { size, hop, phase: true, channel: c });
    const perBin = sr / s.fftSize;
    const curve = new Float32Array(s.bins);
    for (let k = 1; k < s.bins; k++) {
      const at = Math.max(0, Math.min(ENVELOPE_BANDS.length - 1, 2 * Math.log2(Math.max(k * perBin, 62.5) / 62.5)));
      const lo = Math.floor(at), hi = Math.min(ENVELOPE_BANDS.length - 1, lo + 1);
      curve[k] = gains[lo]! + (gains[hi]! - gains[lo]!) * (at - lo);
    }
    // Between the harmonics: the noise's own change, over the envelope's.
    const between = new Float32Array(s.bins).fill(1);
    eachLobe({ sr, bins: s.bins, perBin } as Field, note, (b, w) => {
      between[b] = Math.min(between[b]!, 1 - w);
    });
    for (const m of s.mag) for (let k = 1; k < s.bins; k++) m[k] = m[k]! * 10 ** ((curve[k]! + noiseDb * between[k]!) / 20);
    return istft(s).channels[0]!.slice(0, sound.channels[c]!.length);
  });
  // The fall and the start, on the samples. A struck note falls at the profile's rate; a start slower than the
  // profile's by half begins inside the recording, a faster one rises over the profile's.
  const more = to.holds || Number.isNaN(to.fall) || Number.isNaN(from.fall) ? 0 : Math.max(-40, Math.min(20, to.fall - from.fall));
  const skip = from.attack > 1.5 * to.attack ? Math.round((from.attack - to.attack) * sr) : 0;
  const rise = to.attack > 1.5 * from.attack && to.attack > 0.02 ? Math.round(to.attack * sr) : Math.round(0.002 * sr);
  const begins = Math.round(from.attack * sr);
  const shaped = channels.map((ch) => {
    const out = new Float32Array(Math.max(1, ch.length - skip));
    for (let i = 0; i < out.length; i++) {
      const at = i + skip;
      const fallen = more ? 10 ** (Math.max(-60, Math.min(12, (more * Math.max(0, at - begins)) / sr)) / 20) : 1;
      out[i] = ch[at]! * fallen * (i < rise ? 0.5 - 0.5 * Math.cos((Math.PI * (i + 1)) / rise) : 1);
    }
    return out;
  });
  let top = 0;
  for (const ch of shaped) for (const v of ch) top = Math.max(top, Math.abs(v));
  return { sampleRate: sr, channels: top > 0 ? shaped.map((ch) => ch.map((v) => (v * 0.98) / top)) : shaped };
}

/** A sound moved in pitch by reading it faster or slower (as the sampler's voice does). */
function moved(sound: Pcm, semitones: number): Pcm {
  if (Math.abs(semitones) < 0.02) return sound;
  return { sampleRate: sound.sampleRate, channels: sound.channels.map((c) => resample(c, sound.sampleRate * 2 ** (semitones / 12), sound.sampleRate)) };
}

/** The steps of semitones a fill is measured in, by their far ends. */
const REACHES = [2, 4, 7, 12] as const;

export interface FillMeasure {
  /** A harvested note made again from its neighbour moved by up to `semitones`: the tone's distance to the note
   *  itself (the mean over `notes` of them). */
  own: { semitones: number; distance: number; notes: number }[];
  /** The same from the library set's recording as it is, and reshaped. */
  library?: { set: string; raw: number; reshaped: number; notes: number };
  /** Semitones up to which a harvested note moved in pitch is nearer than the library's reshaped note. */
  reach: number;
  /** True: the fills are reshaped (they measured nearer than the set's recordings as they are). */
  reshaped: boolean;
}

// ── One instrument ─────────────────────────────────────────────────────────────────────────────────────────────────

/** One instrument of the song: a sample set of its own notes, with its files. */
export interface SongInstrument {
  name: string;
  set: SampleSet;
  /** The set's recordings by file name. */
  files: Record<string, Pcm>;
  /** The notes it plays, by their index among the notes given. */
  notes: number[];
  profile: Profile;
  harvested: Harvested[];
  /** The library set nearest to its profile, with the tone's distance; none where no set is at hand. */
  nearest?: { set: string; family: string; distance: number; others: { set: string; distance: number }[] };
  /** The files that fill what the song never plays clean, each a reshaped recording of the nearest set. */
  filled: { file: string; pitch: number; from: string }[];
  measure: FillMeasure;
  /** The middle and the best cleanness of the notes that were harvested, how many notes passed `CLEAN`, and how
   *  many cuts were left out because they sound another pitch. */
  clean: { middle: number; best: number; passed: number; of: number; mispitched: number };
}

/** A note is clean enough to be a recording from this cleanness. Under three such notes, the three cleanest are
 *  taken all the same, and the instrument says so (`clean.passed`). */
export const CLEAN = 0.35;
/** The most recordings of one pitch, and of one instrument. */
const TAKES = 2;
const MOST = 36;

export interface HarvestOptions {
  /** The recording the stem was separated from: a note the stem holds little of is less clean. */
  mix?: Pcm;
  /** The library sets at hand, to fill from. */
  library?: readonly LibrarySet[];
  /** The most instruments. Default 4. */
  most?: number;
  /** Names for the instruments, in the folder of each (`<folder>/<name>`). Default "instruments". */
  folder?: string;
  /** What the instruments are named after: the stem ("bass", "other"). Default "song". */
  name?: string;
  /** Where the sounds are from, said in each set (its `source`). */
  source?: string;
}

export interface SongInstruments {
  instruments: SongInstrument[];
  /** The instrument (its index) of each note. */
  assign: number[];
  readings: NoteSound[];
  grouping: Grouping;
}

/** The nearest zone of a set's hardest layer to a pitch. */
const zoneNear = (set: SampleSet, pitch: number, has: (z: SampleZone) => boolean): SampleZone | null => {
  const hardest = Math.max(...set.zones.map((z) => z.layer));
  const of = set.zones.filter((z) => z.layer === hardest && has(z));
  return of.length ? of.reduce((best, z) => (Math.abs(z.root - pitch) < Math.abs(best.root - pitch) ? z : best)) : null;
};
const hzOf = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

/** The instruments of the notes found in one stem. */
export function songInstruments(stem: Pcm, notes: readonly SongNote[], options: HarvestOptions = {}): SongInstruments {
  const field = fieldOf(stem, notes, options.mix);
  const readings = notes.map((n) => readNote(field, n));
  const grouping = groupNotes(readings, notes, options.most ?? 4);
  const base = options.name ?? "song";
  const taken = new Set<string>();
  const read = new Map<string, NoteSound>();
  const libraryReading = (lib: LibrarySet, zone: SampleZone): NoteSound | null => {
    const key = `${lib.set.name}/${zone.file}`;
    if (!read.has(key)) {
      const sound = lib.sound(zone);
      if (!sound) return null;
      // Three seconds say how a recording sounds.
      read.set(key, describeTone({ sampleRate: sound.sampleRate, channels: sound.channels.map((c) => c.subarray(0, Math.round(3 * sound.sampleRate))) }, hzOf(zone.root)));
    }
    return read.get(key)!;
  };
  const instruments: SongInstrument[] = [];
  const order = Array.from({ length: grouping.groups }, (_, g) => g).filter((g) => grouping.assign.includes(g));
  for (const g of order) {
    const members = notes.map((_, i) => i).filter((i) => grouping.assign[i] === g);
    const read = profileOf(members.map((i) => readings[i]!));
    const said = members.filter((i) => notes[i]!.held !== undefined);
    const between = read.fall > FALLS_UNDER && read.fall <= HOLDS_OVER;
    const profile: Profile = between && said.length ? { ...read, holds: said.filter((i) => notes[i]!.held).length > said.length / 2 } : read;
    const kind = profile.holds ? "held" : "struck";
    let name = `${base}-${kind}`;
    for (let n = 2; taken.has(name); n++) name = `${base}-${kind}-${n}`;
    taken.add(name);
    // The cleanest notes, two of a pitch at most: a note under 0.12 s is its start and nothing more, and a held
    // instrument's recording needs a quarter of a second to repeat.
    const long = members.filter((i) => notes[i]!.dur >= (profile.holds ? 0.3 : 0.12));
    // A recording of half a second or more plays a longer note: a shorter one counts for less among equals.
    const worth = (i: number) => readings[i]!.clean * Math.sqrt(Math.min(1, notes[i]!.dur / 0.5));
    const ranked = (long.length >= 3 ? long : members).slice().sort((a, b) => worth(b) - worth(a) || a - b);
    const passed = ranked.filter((i) => readings[i]!.clean >= CLEAN);
    const pool = passed.length >= 3 ? passed : ranked.slice(0, 3);
    const perPitch = new Map<number, number>();
    const files: Record<string, Pcm> = {};
    const zones: SampleZone[] = [];
    const harvested: Harvested[] = [];
    let mispitched = 0;
    for (const i of pool) {
      if (zones.length >= MOST) break;
      const n = notes[i]!;
      const pitch = Math.round(n.pitch);
      const take = perPitch.get(pitch) ?? 0;
      if (take >= TAKES) continue;
      const sound = trimmed(cut(field, n, profile.holds));
      if (!sound) continue;
      // A cut that sounds another pitch is another note's partial that passed for a note (a second reader, the
      // kernel's `f0`: where it reads a pitch, the pitch is the note's within six tenths of a semitone).
      const heardAt = pitchOf(sound);
      if (heardAt !== null && Math.abs(heardAt - n.pitch) > 0.6) {
        mispitched++;
        continue;
      }
      const file = `own-${String(pitch).padStart(3, "0")}-${take + 1}.wav`;
      // The let-go: the note's length from where the recording starts (5 ms before the note).
      const zone = zoneOf(file, sound, n.hz, profile.holds, n.dur + 0.005);
      if (profile.holds && !zone.loop && n.dur < 0.5) continue;
      perPitch.set(pitch, take + 1);
      files[file] = sound;
      zones.push(zone);
      harvested.push({ file, note: i, pitch: round(n.pitch, 2), clean: readings[i]!.clean, alone: readings[i]!.alone, share: readings[i]!.share, seconds: zone.seconds });
    }
    // The nearest library set, by three of its recordings about the group's middle pitch.
    const pitches = members.map((i) => notes[i]!.pitch);
    const middle = median(pitches);
    const near = (options.library ?? [])
      // A group that holds its notes repeats its recordings: a struck set's note cannot repeat. A struck group
      // plays a recording as it is, a held set's too (a bowed note from its start to its let-go).
      .filter((lib) => lib.set.role === "melodic" && (lib.set.held || !profile.holds))
      .map((lib) => {
        const zonesNear = [middle - 5, middle, middle + 5].map((p) => zoneNear(lib.set, p, (z) => !!lib.sound(z))).filter((z, i, all): z is SampleZone => z !== null && all.indexOf(z) === i && Math.abs(z.root - middle) <= 14);
        const distances = zonesNear.map((z) => libraryReading(lib, z)).filter((r): r is NoteSound => r !== null).map((r) => readingDistance(r, profile));
        return { lib, distance: distances.length ? distances.reduce((s, d) => s + d, 0) / distances.length : Infinity };
      })
      .filter((x) => Number.isFinite(x.distance))
      .sort((a, b) => a.distance - b.distance || a.lib.set.name.localeCompare(b.lib.set.name));
    const nearest = near[0];
    // The fills, measured: each harvested note (twelve at most) held out and made again.
    const ownReadings = harvested.map((h) => describeTone(files[h.file]!, hzOf(zones.find((z) => z.file === h.file)!.root)));
    const sums = REACHES.map(() => ({ sum: 0, n: 0 }));
    let raw = 0, reshapedSum = 0, libraryNotes = 0;
    harvested.slice(0, 12).forEach((h, i) => {
      const zone = zones[i]!;
      // From the neighbour of another pitch that is nearest.
      const others = zones.map((z, j) => ({ z, j })).filter(({ z, j }) => j !== i && Math.abs(z.root - zone.root) >= 0.5);
      if (others.length) {
        const { z, j } = others.reduce((best, o) => (Math.abs(o.z.root - zone.root) < Math.abs(best.z.root - zone.root) ? o : best));
        const apart = Math.abs(z.root - zone.root);
        const step = REACHES.findIndex((r) => apart <= r + 0.5);
        if (step >= 0) {
          sums[step]!.sum += readingDistance(describeTone(moved(files[harvested[j]!.file]!, zone.root - z.root), hzOf(zone.root)), ownReadings[i]!);
          sums[step]!.n++;
        }
      }
      if (nearest) {
        const from = zoneNear(nearest.lib.set, zone.root, (z) => !!nearest.lib.sound(z));
        const sound = from && nearest.lib.sound(from);
        const reading = from && libraryReading(nearest.lib, from);
        if (from && sound && reading) {
          const short: Pcm = { sampleRate: sound.sampleRate, channels: sound.channels.map((c) => c.slice(0, Math.round(3 * sound.sampleRate))) };
          raw += readingDistance(describeTone(moved(short, zone.root - from.root), hzOf(zone.root)), ownReadings[i]!);
          reshapedSum += readingDistance(describeTone(moved(reshape(short, hzOf(from.root), reading, profile), zone.root - from.root), hzOf(zone.root)), ownReadings[i]!);
          libraryNotes++;
        }
      }
    });
    const own = REACHES.map((semitones, i) => ({ semitones, distance: sums[i]!.n ? round(sums[i]!.sum / sums[i]!.n, 3) : NaN, notes: sums[i]!.n })).filter((x) => x.notes > 0);
    const useReshaped = libraryNotes > 0 ? reshapedSum <= raw : true;
    const libraryDistance = libraryNotes ? (useReshaped ? reshapedSum : raw) / libraryNotes : Infinity;
    // A harvested note reaches as far as it measures nearer than the library's note: four semitones where that
    // step was not measured, an octave at most; with no library, as far as it must.
    let reach = nearest && libraryNotes ? 2 : 127;
    if (nearest && libraryNotes) {
      for (const [i, semitones] of REACHES.entries()) {
        const measured = sums[i]!.n ? sums[i]!.sum / sums[i]!.n : semitones <= 4 ? 0 : Infinity;
        if (measured > libraryDistance) break;
        reach = semitones;
      }
    }
    const measure: FillMeasure = { own, ...(nearest && libraryNotes ? { library: { set: nearest.lib.set.name, raw: round(raw / libraryNotes, 3), reshaped: round(reshapedSum / libraryNotes, 3), notes: libraryNotes } } : {}), reach, reshaped: useReshaped };
    // The pitches the part plays that no harvested note reaches: each by the library's nearest recording.
    const filled: SongInstrument["filled"] = [];
    if (nearest) {
      const wanted = [...new Set(pitches.map((p) => Math.round(p)))].sort((a, b) => a - b).filter((p) => !zones.some((z) => Math.abs(z.root - p) <= reach));
      const used = new Set<SampleZone>();
      for (const p of wanted) {
        const from = zoneNear(nearest.lib.set, p, (z) => !!nearest.lib.sound(z) && !zones.some((own) => !filled.some((f) => f.file === own.file) && Math.abs(own.root - z.root) <= reach / 2));
        // A recording moved further than a fifth is no longer the instrument: such a pitch keeps the nearest
        // note there is.
        if (!from || used.has(from) || Math.abs(from.root - p) > 7) continue;
        used.add(from);
        const sound = nearest.lib.sound(from)!;
        const reading = libraryReading(nearest.lib, from);
        if (!reading) continue;
        const shaped = useReshaped ? reshape(sound, hzOf(from.root), reading, profile) : sound;
        const file = `fill-${String(Math.round(from.root)).padStart(3, "0")}.wav`;
        if (files[file]) continue;
        files[file] = shaped;
        const zone = zoneOf(file, shaped, hzOf(from.root), profile.holds, from.tail);
        // A held recording keeps the library's own loop and let-go, moved by what the reshaping cut from its start.
        if (profile.holds && from.loop) {
          const cutSeconds = sound.channels[0]!.length / sound.sampleRate - shaped.channels[0]!.length / shaped.sampleRate;
          zone.loop = [round(Math.max(0, from.loop[0] - cutSeconds), 4), round(from.loop[1] - cutSeconds, 4)];
          if (from.tail !== undefined) zone.tail = round(from.tail - cutSeconds, 4);
          else delete zone.tail;
        }
        zone.root = from.root;
        zones.push(zone);
        filled.push({ file, pitch: from.root, from: `${nearest.lib.set.name}/${from.file}` });
      }
    }
    if (zones.length === 0) continue;
    const cleans = harvested.map((h) => h.clean);
    const bytes = Object.values(files).reduce((s, f) => s + f.channels.length * f.channels[0]!.length * 2 + 44, 0);
    const like = nearest?.lib.set;
    const set: SampleSet = {
      name,
      title: `the song's own ${kind} instrument${like ? `, nearest to ${like.name}` : ""}: ${harvested.length} of its notes${filled.length ? `, and ${filled.length} of ${like!.name} reshaped toward them` : ""}`,
      family: like?.family ?? "other",
      sound: like?.sound ?? "acoustic",
      role: "melodic",
      held: profile.holds,
      damped: profile.holds ? false : (like?.damped ?? true),
      release: like?.release ?? (profile.holds ? 0.25 : 0.2),
      layers: [1],
      velocityCurve: like?.velocityCurve ?? 1.3,
      low: Math.floor(Math.min(...pitches)) - 2,
      high: Math.ceil(Math.max(...pitches)) + 2,
      zones: zones.slice().sort((a, b) => a.root - b.root || a.file.localeCompare(b.file)),
      folder: `${options.folder ?? "instruments"}/${name}`,
      source: {
        name: `${options.source ?? "the song's recording"}: notes cut from it${filled.length ? `; fills from ${like!.source.name}` : ""}`,
        url: filled.length ? like!.source.url : "",
        licence: `the recording's own${filled.length ? `; the fills: ${like!.source.licence}` : ""}`,
        ...(filled.length && like!.source.attribution ? { attribution: like!.source.attribution } : {}),
      },
      bytes,
    };
    instruments.push({
      name,
      set,
      files,
      notes: members,
      profile,
      harvested,
      ...(nearest ? { nearest: { set: nearest.lib.set.name, family: nearest.lib.set.family, distance: round(nearest.distance, 3), others: near.slice(1, 4).map((x) => ({ set: x.lib.set.name, distance: round(x.distance, 3) })) } } : {}),
      filled,
      measure,
      clean: { middle: cleans.length ? round(median(cleans), 3) : 0, best: cleans.length ? round(Math.max(...cleans), 3) : 0, passed: passed.length, of: members.length, mispitched },
    });
  }
  // A group that gave no recording plays the instrument nearest to it.
  const index = new Map<number, number>();
  instruments.forEach((inst, i) => inst.notes.forEach((n) => index.set(n, i)));
  const assign = notes.map((_, i) => index.get(i) ?? 0);
  if (instruments.length) notes.forEach((_, i) => { if (!index.has(i)) instruments[0]!.notes.push(i); });
  return { instruments, assign, readings, grouping };
}

/** The share of a list at or over a quantile: what a report says of the notes' cleanness. */
export const cleanAt = (readings: readonly NoteSound[], q: number): number => (readings.length ? round(percentile(readings.map((r) => r.clean), q), 3) : 0);
