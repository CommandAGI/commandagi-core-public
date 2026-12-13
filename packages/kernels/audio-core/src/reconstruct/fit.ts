// An `additive` instrument fitted to one part's notes. The instrument is shared: a tone for every third of an
// octave the part plays in, each the level of every harmonic over a note's time, taken as the median over the
// zone's notes. A sound on one of a note's harmonics is in that note alone, so the median is the instrument's
// own level, and a hidden note's energy is not written into the instrument (it stays in the residual until the
// note is found). `profile` is the 30th percentile at the start of a note: what `proposeHidden` holds a note's
// partials against. What is one note's own goes on the note: its velocity, its level curve
// against the tone's, and its pitch curve.
import type { Curve, NoteEvent, Pcm } from "../performance";
import type { AdditivePartial, AdditiveSpec, AdditiveTone } from "../instruments/additive";
import { median } from "../analysis/common";
import { peakNear, spectraOf, type Heard } from "./hear";
import { HARMONICS, type HeardNote } from "./notes";

/** One note's harmonics over its life, read from the spectrogram. */
export interface Voiced {
  note: HeardNote;
  /** The spectrogram frame of the onset. */
  frame0: number;
  /** Per harmonic, the amplitude at each frame from the onset. */
  amps: Float32Array[];
  /** Cents of the fundamental from the note's pitch at each frame; NaN where it is not seen. */
  cents: Float32Array;
  /** The note's level per frame (its harmonics together), and the top of it in the first 0.2 s. */
  total: Float32Array;
  level: number;
}

const stretched = (h: number, b: number) => h * Math.sqrt((1 + b * h * h) / (1 + b));

const readings = new WeakMap<HeardNote, { within: object; t: number; dur: number; voiced: Voiced }>();

/** A note's harmonics in the spectra it was found in (`note.within`), else in `heard`. The reading of one
 *  note is kept: a fit's trials build the same notes many times. */
export function voiceOf(heard: Pick<Heard, "mix" | "lowMix" | "dt">, note: HeardNote): Voiced {
  const within = note.within ?? heard;
  const kept = readings.get(note);
  if (kept && kept.within === within && kept.t === note.t && kept.dur === note.dur) return kept.voiced;
  const voiced = readVoice(within, note);
  readings.set(note, { within, t: note.t, dur: note.dur, voiced });
  return voiced;
}

function readVoice(heard: Pick<Heard, "mix" | "lowMix" | "dt">, note: HeardNote): Voiced {
  const { mix: spec, lowMix: low, dt } = heard;
  const frame0 = Math.round(note.t / dt);
  const frames = Math.max(2, Math.min(spec.mag.length - frame0, Math.round(note.dur / dt) + 1));
  const amps = Array.from({ length: HARMONICS }, () => new Float32Array(frames));
  const cents = new Float32Array(frames).fill(NaN);
  const total = new Float32Array(frames);
  // The pitch is read on the first partial (else the second). A peak is found within 0.7 of a bin, which is 140
  // cents at a bass's 45 Hz: there a drum or the note before moved the reading by a semitone and more, and the
  // part swooped. So a note whose first partial is not placed to 50 cents is read on its lowest partials that are,
  // the middle of the first three among its first eight: a pitch that moves moves all its partials.
  const fine = (want: number) => want * (2 ** (50 / 1200) - 1) >= (0.7 * (want < 180 ? low : spec).sampleRate) / (want < 180 ? low : spec).fftSize;
  const coarse = !fine(note.hz);
  const seen: number[] = [];
  for (let j = 0; j < frames; j++) {
    let sum = 0;
    let first = NaN;
    seen.length = 0;
    for (let h = 1; h <= HARMONICS; h++) {
      const want = note.hz * stretched(h, note.stretch);
      if (want > spec.sampleRate * 0.45) break;
      const p = peakNear(want < 180 ? low : spec, frame0 + j, want, 35);
      if (!p) continue;
      amps[h - 1]![j] = p.amp;
      sum += p.amp * p.amp;
      const off = 1200 * Math.log2(p.hz / want);
      if (h === 1 || (h === 2 && Number.isNaN(first))) first = off;
      if (coarse && h <= 8 && seen.length < 3 && fine(want)) seen.push(off);
    }
    cents[j] = seen.length ? seen.sort((x, y) => x - y)[seen.length >> 1]! : first;
    total[j] = Math.sqrt(sum);
  }
  let level = 0;
  for (let j = 0; j < Math.min(frames, Math.round(0.2 / dt) + 1); j++) level = Math.max(level, total[j]!);
  return { note, frame0, amps, cents, total, level };
}

/** Frames from the onset at which a tone's curves have a point: dense at the start, then every quarter as long
 *  again (with a half, a line between two points cuts across a partial's beat, and the timbre is 0.06 farther). */
function gridOf(frames: number): number[] {
  const grid = [1, 2, 3, 4];
  while (grid.at(-1)! < frames - 1) grid.push(Math.min(frames - 1, Math.ceil(grid.at(-1)! * 1.25)));
  return grid.filter((j, i) => j < frames && grid.indexOf(j) === i);
}

/** The 30th percentile: the level that is a sound's own, where other sounds on the same partial only add. */
const lowOf = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(0.3 * (sorted.length - 1))] ?? 0;
};
/** The middle value of three or more; the lower of two. */
const middleOf = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1] ?? 0;
};

export interface FittedPart {
  instrument: AdditiveSpec;
  notes: NoteEvent[];
  /** The harmonic levels at the start of a note, against the note's level: the part's timbre in one row. */
  profile: number[];
  /** Seconds from a tenth to nine tenths of a note's top level. */
  attack: number;
  /** dB per second a note falls after its top (0 for a held tone). */
  decayDbPerSecond: number;
  inharmonicity: number;
  /** The tone a note of this pitch plays (the zone nearest to it), and the level of that tone's fundamental
   *  50 ms into a note at full velocity. */
  place(pitch: number): { tone: number; fundamental: number };
  /** The level of each of the first twelve harmonics of a note of this pitch against its fundamental, 50 ms
   *  into the note: what a note of this part must show of itself. */
  shape(pitch: number): number[];
}

const ZONE = 4;

/** The instrument and the notes of one part. `attack` is the part's measured attack time (10% to 90%). */
export function fitPart(heard: Heard, read: readonly Voiced[], attack: number, transient?: AdditiveTone["transient"], shared?: (note: HeardNote, harmonic: number) => boolean): FittedPart {
  const { dt } = heard;
  const lowest = Math.min(...read.map((v) => v.note.pitch));
  const zoneOf = (v: Voiced) => Math.floor((v.note.pitch - lowest + 0.5) / ZONE);
  const zones = [...new Set(read.map(zoneOf))].sort((a, b) => a - b);
  // A note's level is not the sum of what is read at its harmonics: another part's partials lie on some of
  // them. It is the level at which the zone's shared spectrum fits the note's harmonics, by the median over
  // the harmonics (the ones another sound adds to are the few). Spectrum and levels are found in turn.
  // A slow start (a pad, a bow) has not spoken 46 ms in: its level and its spectrum are read at its top.
  const slowStart = attack - 0.045 > 0.09;
  const topOf = (v: Voiced) => v.total.reduce((best, x, j) => (x > v.total[best]! ? j : best), 0);
  const early = (v: Voiced, h: number) => (slowStart ? v.amps[h]![topOf(v)]! : Math.max(v.amps[h]![2] ?? 0, v.amps[h]![3] ?? 0));
  const voiced = read.map((v) => ({ ...v, ...(slowStart ? { level: v.total[topOf(v)]! } : {}) }));
  for (let round = 0; round < 3; round++) {
    for (const zone of zones) {
      const members = voiced.filter((v) => zoneOf(v) === zone && v.level > 0);
      if (members.length < 3) continue;
      const shape = Array.from({ length: HARMONICS }, (_, h) => middleOf(members.map((v) => early(v, h) / v.level)));
      const strong = shape.map((s, h) => [s, h] as const).sort((a, b) => b[0] - a[0]).slice(0, 6).filter(([s]) => s > 0.02);
      if (strong.length < 2) continue;
      for (const v of members) v.level = middleOf(strong.map(([s, h]) => early(v, h) / s)) || v.level;
    }
  }
  const top = voiced.reduce((m, v) => Math.max(m, v.level), 1e-9);
  // A 93 ms window reads a sharp start as 45 ms long: that much is the window's, not the instrument's.
  const rise = Math.max(0.003, attack - 0.045);
  const tones: AdditiveTone[] = [];
  const totals: Curve[] = [];
  for (const zone of zones) {
    const members = voiced.filter((v) => zoneOf(v) === zone && v.level > 0);
    const frames = Math.max(...members.map((v) => v.total.length));
    const grid = gridOf(frames);
    const partials: AdditivePartial[] = [];
    const sums = new Float64Array(grid.length);
    for (let h = 1; h <= HARMONICS; h++) {
      const values = grid.map((j) => middleOf(members.filter((v) => v.total.length > j).map((v) => v.amps[h - 1]![j]! / v.level)));
      if (Math.max(...values) < 1e-3) continue;
      // The frames at the onset hold the window's rise: the start is the level two frames on, moved back along
      // the fall that follows it.
      const second = values[1] ?? values[0] ?? 0, fourth = values[3] ?? 0;
      const first = second * (second > 0 && fourth > 0 ? Math.min(3, Math.max(1, second / fourth)) : 1);
      // A slow start (a pad, a bow) is read as it is: the window is short beside it.
      const slow = rise > 0.09;
      const curve: [number, number][] = slow ? [[0, 0]] : [[0, 0], [rise, +(first * top).toPrecision(4)]];
      values.forEach((v, i) => {
        if (slow || (i >= 2 && grid[i]! * dt > rise)) curve.push([+(grid[i]! * dt).toFixed(3), +(v * top).toPrecision(4)]);
        sums[i] = sums[i]! + (i < 2 && !slow ? first : v) ** 2;
      });
      partials.push([h, curve]);
    }
    tones.push({ partials, ...(transient ? { transient } : {}) });
    totals.push(grid.map((j, i) => [j * dt, Math.sqrt(sums[i]!)] as const));
  }
  const at = (curve: Curve, t: number) => {
    let i = 0;
    while (i + 1 < curve.length && curve[i + 1]![0] <= t) i++;
    const a = curve[i]!, b = curve[Math.min(curve.length - 1, i + 1)]!;
    return b[0] > a[0] ? a[1] + ((b[1] - a[1]) * Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0])))) : a[1];
  };
  const notes: NoteEvent[] = voiced.map((v) => {
    const zone = zones.indexOf(zoneOf(v));
    const rounded = Math.round(v.note.pitch);
    const note: NoteEvent = {
      t: +v.note.t.toFixed(4),
      dur: +v.note.dur.toFixed(4),
      pitch: Math.abs(v.note.pitch - rounded) <= 0.03 ? rounded : +v.note.pitch.toFixed(2),
      vel: +Math.max(0.02, Math.min(1, Math.sqrt(v.level / top))).toFixed(3),
    };
    // What this stroke has more or less of than the tone, per partial: the median over the note's time of what
    // is read against the tone's level, in dB. A partial that another note sounds on gets no rise (`shared`):
    // that energy is the other note's.
    const own = new Float64Array(HARMONICS).fill(1);
    const params: Record<string, number> = { tone: zone + 1 };
    tones[zone]!.partials.forEach(([h, level], k) => {
      const ratios: number[] = [];
      for (const j of gridOf(v.total.length)) {
        if (j < 2) continue;
        const model = at(level as Curve, j * dt) * (v.level / top);
        if (model > 0.05 * at(totals[zone]!, j * dt) * v.level) ratios.push(v.amps[h - 1]![j]! / model);
      }
      if (ratios.length === 0) return;
      const db = Math.max(-12, Math.min(shared?.(v.note, h) ? 0 : 6, 20 * Math.log10(Math.max(middleOf(ratios), 1e-3))));
      if (Math.abs(db) < 1) return;
      params[`p${k + 1}`] = +db.toFixed(1);
      own[h - 1] = 10 ** (db / 20);
    });
    note.params = params;
    // The note's own level over time against the tone's, by the median over its strong harmonics: kept when
    // it differs by 3 dB somewhere.
    const curve: [number, number][] = [];
    let differs = false;
    const tone = tones[zone]!.partials;
    for (const j of gridOf(v.total.length)) {
      if (j < 2) continue;
      const ratios: number[] = [];
      for (const [h, level] of tone) {
        const model = at(level as Curve, j * dt) * (v.level / top);
        if (model > 0.05 * at(totals[zone]!, j * dt) * v.level) ratios.push(v.amps[h - 1]![j]! / (model * own[h - 1]!));
      }
      if (ratios.length === 0) continue;
      const ratio = Math.max(0.25, Math.min(2, middleOf(ratios)));
      if (Math.abs(Math.log10(ratio)) > 0.15) differs = true;
      curve.push([+(j * dt).toFixed(3), +ratio.toFixed(3)]);
    }
    if (differs && curve.length >= 2) note.ampCurve = curve;
    // The pitch over the note, where the fundamental is strong (a weak peak's place is its neighbours' doing),
    // each value the middle of three: kept when it moves by 25 cents (a vibrato, a bend).
    const strong = Math.max(...v.amps[0]!) * 0.3;
    const raw: [number, number][] = [];
    for (let j = 2; j < v.cents.length; j++) if (!Number.isNaN(v.cents[j]!) && v.amps[0]![j]! >= strong) raw.push([j * dt, v.cents[j]!]);
    const seen = raw.map(([t, c], i) => [t, middleOf([raw[Math.max(0, i - 1)]![1], c, raw[Math.min(raw.length - 1, i + 1)]![1]])] as [number, number]);
    if (seen.length >= 6) {
      const centre = (note.pitch - v.note.pitch) * -100;
      const values = seen.map((p) => p[1]);
      if (Math.max(...values) - Math.min(...values) > 25) {
        const step = Math.max(1, Math.ceil(seen.length / 24));
        note.pitchCurve = seen.filter((_, i) => i % step === 0).map(([t, c]) => [+t.toFixed(3), +(c + centre).toFixed(1)] as const);
      }
    }
    return note;
  });
  // The fall after the top, over the notes that last: a line through the level in dB.
  const falls: number[] = [];
  for (const v of voiced) {
    let peak = 0;
    for (let j = 1; j < v.total.length; j++) if (v.total[j]! > v.total[peak]!) peak = j;
    const until = peak + Math.floor(0.8 * (v.total.length - 1 - peak));
    if (until - peak < 4 || v.total[until]! <= 0) continue;
    falls.push(Math.max(0, (20 * Math.log10(v.total[peak]! / v.total[until]!)) / ((until - peak) * dt)));
  }
  const stretch = median(voiced.map((v) => v.note.stretch));
  const profile = Array.from({ length: HARMONICS }, (_, h) => lowOf(voiced.filter((v) => v.level > 0).map((v) => Math.max(v.amps[h]![2] ?? 0, v.amps[h]![3] ?? 0) / v.level)));
  return {
    instrument: { kind: "additive", partials: [], tones, velocityCurve: 2, release: 0.08, ...(stretch > 2e-5 ? { inharmonicity: +stretch.toPrecision(3) } : {}) },
    notes,
    profile: profile.map((v) => +v.toFixed(4)),
    attack: +rise.toFixed(4),
    decayDbPerSecond: +(falls.length ? median(falls) : 0).toFixed(1),
    inharmonicity: +stretch.toPrecision(3),
    place(pitch) {
      const zone = Math.floor((pitch - lowest + 0.5) / ZONE);
      const tone = zones.reduce((best, z, i) => (Math.abs(z - zone) < Math.abs(zones[best]! - zone) ? i : best), 0);
      const partials = tones[tone]!.partials;
      const first = partials.find((p) => p[0] === 1) ?? partials[0];
      return { tone: tone + 1, fundamental: first ? at(first[1] as Curve, 0.05) : 0 };
    },
    shape(pitch) {
      const partials = tones[this.place(pitch).tone - 1]!.partials;
      const first = partials.find((p) => p[0] === 1);
      const base = first ? at(first[1] as Curve, 0.05) : 0;
      return Array.from({ length: 12 }, (_, h) => {
        const partial = partials.find((p) => p[0] === h + 1);
        return partial && base > 0 ? at(partial[1] as Curve, 0.05) / base : 0;
      });
    },
  };
}

/** dB by which the recording stands over a render at the notes' own partials: the median, over the notes'
 *  strong harmonics from 46 ms to 0.25 s after each onset, of the level read in the recording against the level
 *  read the same way in the render. A fit that reads a level through a window, a room and a pan is held to the
 *  recording by rendering it and reading it again; this is the gain that closes the loop. Null when nothing
 *  can be read. */
export function levelGap(heard: Heard, sound: Pcm, notes: readonly HeardNote[]): number | null {
  const again = spectraOf(sound);
  const gaps: number[] = [];
  for (const note of notes) {
    // A note read in a stem is held at its level there, and the render is read where it is. A note read in what
    // the other notes left is read on both sides in those spectra, so it counts as a gap of 0 dB: it holds the
    // level where it is. (Read in the render, or left out, the band's pass of note trials moved the whole render
    // 0.05 past its tolerance, and its recall stayed at 0.41 for 0.61.)
    const a = voiceOf(heard, note), b = note.inStem ? readVoice(again, note) : voiceOf(again, note);
    for (let j = 2; j < Math.min(11, a.total.length, b.total.length); j++) {
      for (let h = 0; h < 16; h++) {
        if (a.amps[h]![j]! > 0.1 * a.level && b.amps[h]![j]! > 0) gaps.push(20 * Math.log10(a.amps[h]![j]! / b.amps[h]![j]!));
      }
    }
  }
  return gaps.length >= 8 ? median(gaps) : null;
}
