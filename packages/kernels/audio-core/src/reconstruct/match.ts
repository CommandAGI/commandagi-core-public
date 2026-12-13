// A real instrument for a reconstructed part: the preset of the kernel's library that sounds most like the part.
// Each preset plays a few of the part's own notes (their pitches, velocities and lengths, one after another with
// silence between), and its sound is read as the recording is read: the level of every harmonic at the start of
// the note and 0.3 s on, the note's level over its life, and the floor between the harmonics. A preset is as far
// from the part as those readings differ from the recording's at the same notes, in dB. The notes are the
// part's most isolated ones (the fewest other notes sound with them), across its range. The presets held to a part
// are those of the families the model recognises in it (recognise.ts) and of the other sound in the same role
// (`COUNTERPARTS`). A preset is also held to how the part's sound is made (traits.ts), playing the part alone: the
// reading is spectra and levels, which a synthesizer comes near whatever the instrument was. `refine` renders the
// nearest few in the whole mix, tunes their fields and keeps the nearest (docs/music.md § reconstruction).
import type { InstrumentSpec, NoteEvent, Pcm } from "../performance";
import { presetInfo, presets, type PresetName } from "../instruments/presets";
import { sampleKey, sampleSet } from "../instruments/sampled";
import { SAMPLE_SETS } from "../instruments/sampled/index";
import type { SampleSet } from "../instruments/sampled/types";
import { readNote, recognise, SYNTH, type Recognised } from "./recognise";
import { INSTRUMENT_FIELDS } from "../describe";
import { render } from "../render";
import { voiceOf, type Voiced } from "./fit";
import { spectraOf, type Heard } from "./hear";
import type { HeardNote } from "./notes";
import { traitDistance, traitsOf, type Traits } from "./traits";

/** A sampled instrument among the candidates: `sampled:<set>` (instruments/sampled.ts). A preset is its own name. */
export const SAMPLED = "sampled:";
export const isSampled = (name: string): boolean => name.startsWith(SAMPLED);
const setOf = (name: string): SampleSet => sampleSet(name.slice(SAMPLED.length));
const SETS: readonly SampleSet[] = Object.values(SAMPLE_SETS);

/** A candidate as the instrument a part plays: a preset by its name, or a sampled set. */
export const specOf = (name: string): InstrumentSpec => (isSampled(name) ? { kind: "sampled", set: name.slice(SAMPLED.length) } : ({ preset: name } as unknown as InstrumentSpec));

/** The family of every preset, as a listener names it (instruments/presets.ts `presetInfo`), and of every sampled set. */
export const FAMILY: Readonly<Record<string, string>> = Object.fromEntries([...Object.entries(presetInfo).map(([name, info]) => [name, info.family]), ...SETS.map((set) => [`${SAMPLED}${set.name}`, set.family])]);

/** The sampled sets that play a line or a chord, and whose recordings the media hold (one of them at least): a
 *  reconstruction tries them where the place that runs it has the sets' files. */
export const sampledCandidates = (media: Readonly<Record<string, Pcm>> | undefined): string[] =>
  media ? SETS.filter((set) => set.role === "melodic" && set.zones.some((z) => media[sampleKey(set.name, z.file)])).map((set) => `${SAMPLED}${set.name}`) : [];

/** The families that are synthesizers: what a part of electronic sound is told apart by. */
export const SYNTH_FAMILIES: ReadonlySet<string> = SYNTH;

/** The presets that play a line or a chord: no kit (the drum part has its own, drums.ts), no hit or effect that
 *  sounds its own shape whatever the note's length (a taiko, a braam, a riser). */
export const CANDIDATES: readonly string[] = Object.keys(presets).filter((name) => presetInfo[name as PresetName]?.role === "melodic");

/** Every candidate where `media` hold sample sets: the sampled sets, and the presets but those a set of the same
 *  name stands for (a real instrument's recordings in place of the table read from one). */
export function candidatesWith(media?: Readonly<Record<string, Pcm>>): string[] {
  const sampled = sampledCandidates(media);
  return [...CANDIDATES.filter((name) => !sampled.includes(`${SAMPLED}${name}`)), ...sampled];
}

/** The candidates of the families named. */
export const candidatesFor = (families: readonly string[], media?: Readonly<Record<string, Pcm>>): string[] => candidatesWith(media).filter((name) => families.includes(FAMILY[name]!));

/** The played families that have the role of a family of synthesizers: a bass guitar for a synthesizer's bass, a
 *  string section for a pad. The model's verdict "a synthesizer" is not believed on a recording (on the bass stem
 *  of a commercial ballad it heard `synth bass` 0.50, `keys` 0.20 and `guitar` 0.10, and no bass guitar was tried):
 *  it says the role, the played families of that role are tried too at the synthesizer family's chance, and the
 *  reading and the traits (traits.ts) decide between them. */
export const COUNTERPARTS: Readonly<Record<string, readonly string[]>> = {
  "synth bass": ["bass"],
  "synth lead": ["flute", "reed", "brass", "strings"],
  "synth pad": ["strings", "organ", "voice"],
  "synth pluck": ["guitar", "keys", "mallets"],
};

/** The candidates that sound one note at a time: a wind, a brass, a bass, and one bowed string (two notes at most).
 *  A section, a keyboard, a guitar, a harp, a mallet instrument, a choir and a pad sound many. */
const ONE_VOICE_FAMILIES: ReadonlySet<string> = new Set(["flute", "reed", "brass", "bass", "synth bass"]);
const ONE_VOICE: ReadonlySet<string> = new Set(["violin", "viola", "cello", "doubleBass", `${SAMPLED}violin`, `${SAMPLED}doubleBass`]);
export const oneVoice = (name: string): boolean => ONE_VOICE.has(name) || ONE_VOICE_FAMILIES.has(FAMILY[name] ?? "");

/** The share of a part's notes that start while two other notes of it or more sound (30 ms after their start):
 *  chords of three notes and more. */
export function chordShare(notes: readonly { t: number; dur: number }[]): number {
  if (notes.length === 0) return 0;
  const inChord = notes.filter((n) => notes.filter((m) => m !== n && m.t <= n.t + 0.03 && m.t + m.dur > n.t + 0.03).length >= 2).length;
  return inChord / notes.length;
}
/** A part with this share of its notes in chords of three and more is played by no instrument of one voice
 *  (refine.ts `screenGroup`): on 2026-11-13 a ballad's piano chords and strings, 204 notes, were given a trumpet,
 *  which was nearest by the reading and by the mix. A reading holds a note to a note; it does not know what an
 *  instrument can play. */
export const CHORDS_SHARE = 0.25;

/** Whether an instrument can play a part's notes: a sampled set, when four in five of them are in the set's range
 *  or within two semitones of it (a recording moved further is no longer the instrument). A preset has no range
 *  written, and plays any part. On 2026-11-13 a bass line down to E1 was given the sampled choir (its singers'
 *  lowest note is B2: half the line was sung an octave and more under any singer), and a part from D#4 the orchestra
 *  bells (from G5). */
export const RANGE_SHARE = 0.8;
export function inRange(name: string, pitches: readonly number[]): boolean {
  if (!isSampled(name) || pitches.length === 0) return true;
  const set = setOf(name);
  return pitches.filter((p) => p >= set.low - 2 && p <= set.high + 2).length >= RANGE_SHARE * pitches.length;
}

/** A part whose notes are mostly under this pitch (C3) is a bass line, whatever family the model heard in its
 *  partials: a bass and a synthesizer's bass are tried, at the likeliest family's chance. (A synthesizer's bass
 *  under a lead was heard as `synth pad` 0.53, `organ` 0.33, and no bass was tried.) */
export const BASS_UNDER = 48;

/** The model's chances with every played family at the chance of the synthesizer family whose role it has at
 *  least (and both basses at the likeliest family's for a bass line), likeliest first; and the families to try:
 *  those given, their played counterparts, and the basses for a bass line. */
export function withCounterparts(recognised: readonly Recognised[], families: readonly string[], bassLine = false): { recognised: Recognised[]; families: string[] } {
  const own = (family: string) => recognised.find((r) => r.family === family)?.p ?? 0;
  const top = Math.max(0, ...recognised.map((r) => r.p));
  const tried = [...families];
  for (const family of families) for (const other of COUNTERPARTS[family] ?? []) if (!tried.includes(other)) tried.push(other);
  if (bassLine) for (const bass of ["bass", "synth bass"]) if (!tried.includes(bass)) tried.push(bass);
  const raised = (family: string) => Math.max(own(family), bassLine && (family === "bass" || family === "synth bass") ? top : 0, ...families.filter((f) => COUNTERPARTS[f]?.includes(family)).map(own));
  const names = [...new Set([...recognised.map((r) => r.family), ...tried])];
  const shared = names.map((family) => ({ family, p: raised(family) }) as Recognised).sort((a, b) => b.p - a.p);
  return { recognised: shared, families: tried };
}

/** dB of the reading that one unit of the traits' distance counts as (traits.ts `traitDistance`: about one for
 *  two instruments of unlike kinds). The readings of a part's notes in a dense stem differ by 2 to 4 dB between
 *  most presets, which is their noise there; on a solo recording the nearest presets are 0.1 to 0.6 from it
 *  and a supersaw or a synth lead 1 to 1.6. */
export const TRAIT_DB = 8;

/** dB that a synthesizer's preset is held back by against a played instrument's, whatever the model heard. A
 *  synthesizer is made to come near other instruments, and many voices on one part read as its detuned voices do:
 *  on the rest stem of a commercial ballad (a piano and strings, heard as `synth lead` 0.24) `superSaw` read
 *  3.7 dB nearer than the string presets on the sampled notes, whose own fitted partials read 20.7 dB from them,
 *  and 0.13 farther on the traits. A side taken, not a measure: no listener set it. */
export const SYNTH_DB = 2;
/** dB of the reading a family's preset is held back by for each halving of its family's chance against the
 *  likeliest family's (refine.ts `byChance`), and a class's for each halving of its chance against the other
 *  class's (`classDb`). Without it the right family still ended at a far-off preset: on 2026-11-13 a piano part
 *  (keys 0.51, guitar 0.35) was played by the harp, a synth bass (synth bass 0.35) by the nylon guitar. */
export const CHANCE_DB = 1.5;
/** The mix's distance a preset of a less likely family must gain for each halving of its family's chance: a dB
 *  held back counts as `MIX_MARGIN / CHANCE_DB` in the mix. */
export const MIX_MARGIN = 0.04;
/** The most dB a class is held back by. */
const CLASS_CAP_DB = 9;
/** The reading of the part's own fitted partials on the sampled notes, in dB, up to which a preset's reading
 *  counts in full: past it the notes are not read alone (other notes, a room, a separation's leaks), the presets'
 *  readings differ by that noise, and they count for less in proportion. */
export const READING_CLEAN_DB = 10;

export const isSynth = (preset: string): boolean => presetInfo[preset as PresetName]?.sound === "synth";

/** dB that a preset (tones measured on an instrument, a model of one, or a synthesizer) is held back by against a
 *  sampled set, where the sets are at hand: a recording stands before what is not one. A side taken, not a measure
 *  (owner, 2026-11-13: every rebuild with the tables was "pretty bad", and before that the synthesizers were
 *  "way more synth-y"; what sounds real is a real instrument's recorded notes). The reading holds spectra and
 *  levels to the part, and a table of 40 partials was fitted by this same reading: on a recorded piano the measured
 *  table read 0.4 dB nearer than the recordings of the piano it was measured on, and 0.05 nearer in the mix. A real
 *  bass's pluck and string noise are far from a separated bass stem's traits (it holds a steady low tone: no hit,
 *  no floor), and a clean synthesizer's bass is near them: with the tables held back alone, the bass of the
 *  owner's song 3 went back to `synthBass` (22.0 dB against the recorded finger bass's 23.2). */
export const TABLE_DB = 3;

/** dB a preset is held back by for its class, a synthesizer's or a played instrument's: `CHANCE_DB` for each
 *  halving of its class's chance against the other's, by the model's chances of all the families together (the
 *  model as it heard the part, before `withCounterparts`), and `SYNTH_DB` more for a synthesizer. Where the model
 *  is sure of a synthesizer (0.97 on a synth lead of the kernel's own) a played instrument is 7.5 dB back; where
 *  it is not (0.54 on the ballad's rest stem) the two classes are 2 dB apart, the synthesizer behind. Where the
 *  sample sets are at hand (`sampledAtHand`), every preset stands `TABLE_DB` more behind: a sampled set is the
 *  only candidate that pays nothing for what it is. */
export function classDb(preset: string, heardAs: readonly Recognised[], sampledAtHand = false): number {
  const notRecorded = sampledAtHand && !isSampled(preset) ? TABLE_DB : 0;
  const synth = heardAs.filter((r) => SYNTH.has(r.family)).reduce((sum, r) => sum + r.p, 0);
  const all = heardAs.reduce((sum, r) => sum + r.p, 0);
  if (!(all > 0)) return notRecorded + (isSynth(preset) ? SYNTH_DB : 0);
  const odds = Math.log2(Math.max(synth, 1e-3) / Math.max(all - synth, 1e-3));
  return notRecorded + (isSynth(preset) ? SYNTH_DB + Math.min(CLASS_CAP_DB, CHANCE_DB * Math.max(0, -odds)) : Math.min(CLASS_CAP_DB, CHANCE_DB * Math.max(0, odds)));
}

/** A screened preset's reading as it is weighed against the others': scaled down where the part's own fitted
 *  partials read far from its notes, and held back for its class (`classDb`). */
export const weighedReading = (score: number, preset: string, own: number | null, heardAs: readonly Recognised[] = [], sampledAtHand = false): number =>
  score * Math.min(1, READING_CLEAN_DB / Math.max(own ?? 0, 1e-9)) + classDb(preset, heardAs, sampledAtHand);

/** How far a sound's traits are from a part's own sound's: the sound is a preset playing the part's notes alone,
 *  as the song plays them (in the song's room: a room makes partials beat, and the part's own sound has it). */
export function traitsWith(own: Traits, sound: Pcm): { traits: Traits; distance: number } {
  const traits = traitsOf(sound);
  return { traits, distance: traitDistance(own, traits).distance };
}

export const familyOf = (spec: InstrumentSpec | undefined): string => {
  // A song's own set says its family itself.
  if (spec?.kind === "sampled" && spec.set && typeof spec.set === "object") return sampleSet(spec.set).family;
  const name = spec && typeof spec.preset === "string" ? spec.preset : spec?.kind === "sampled" ? `${SAMPLED}${String(spec.set)}` : null;
  return name ? (FAMILY[name] ?? "other") : spec?.kind === "additive" ? "fitted partials" : (spec?.kind ?? "");
};

/** A part's families by the model (recognise.ts), from up to 16 of its notes, the most isolated across its range
 *  (`sampleNotes`), each read in the spectra it was found in. */
export function recognisePart(heard: Heard, samples: readonly Sample[], all: readonly HeardNote[]): Recognised[] {
  const notes = sampleNotes(samples, all, 16).map((s) => s.note);
  return recognise(notes.map((n) => readNote(n.within ?? heard, n, Math.min(n.dur, 0.6))));
}

/** What a part's notes must hold to be played by a preset in a reading: a note to read and the event it is. */
export interface Sample {
  note: HeardNote;
  event: NoteEvent;
  /** Seconds after the note's end that no other note starts in (0.3 at most; 0 for a note over 1 s, and under
   *  0.1 s): where its release is read. */
  tail?: number;
  /** The part's note before it, when it starts under 1 s before: it is played before it as it was, so a ring or a
   *  release that sounds into the note is in the preset's sound as it is in the recording's. */
  before?: { event: NoteEvent; ahead: number; dur: number };
}

/** Up to `count` notes of a part to hold the presets to: from each of `count` stretches of its range by pitch,
 *  the note that the fewest other notes sound with (ties: the louder). Notes under 80 ms are left out. */
export function sampleNotes(samples: readonly Sample[], all: readonly HeardNote[], count = 8): Sample[] {
  const usable = samples.filter((s) => s.note.dur >= 0.08 && s.note.from !== "harmony").sort((a, b) => a.note.pitch - b.note.pitch);
  if (usable.length === 0) return [];
  const crowd = (n: HeardNote) => all.filter((m) => m !== n && m.t < n.t + Math.min(n.dur, 0.5) && m.t + m.dur > n.t).length;
  const out: Sample[] = [];
  const chunks = Math.min(count, usable.length);
  for (let c = 0; c < chunks; c++) {
    const some = usable.slice(Math.floor((c * usable.length) / chunks), Math.floor(((c + 1) * usable.length) / chunks));
    out.push(some.reduce((best, s) => (crowd(s.note) < crowd(best.note) || (crowd(s.note) === crowd(best.note) && s.note.amp > best.note.amp) ? s : best)));
  }
  const inOrder = samples.slice().sort((a, b) => a.note.t - b.note.t);
  return out
    .map((s) => {
      const prev = inOrder.filter((p) => p.note.t < s.note.t - 0.02 && s.note.t - p.note.t <= 1).at(-1);
      const before = prev ? { event: prev.event, ahead: +(s.note.t - prev.note.t).toFixed(4), dur: Math.min(prev.note.dur, 1) } : undefined;
      const end = s.note.t + s.note.dur;
      const next = Math.min(end + 0.3, ...all.filter((m) => m.t > s.note.t + 0.02).map((m) => m.t));
      const tail = next - end - 0.05;
      return { ...s, tail: s.note.dur > 1 || tail < 0.1 ? 0 : +tail.toFixed(3), ...(before ? { before } : {}) };
    })
    .sort((a, b) => a.note.t - b.note.t);
}

/** Semitones from the pitch a preset sounds to the pitch it is written at: 12 for one whose lowest partial is an
 *  octave under its note (a bass synthesizer's sub-oscillator), else 0. Read once per preset from one note of
 *  its own: the level at half the note's frequency against the level at the note's. */
const offsets = new Map<string, number>();
export function writtenOffset(name: string): number {
  // A recording sounds the note it is of.
  if (isSampled(name)) return 0;
  const known = offsets.get(name);
  if (known !== undefined) return known;
  let offset = 0;
  try {
    const sr = 44100;
    const out = render({ duration: 1, seed: 1, parts: [{ id: "a", instrument: { preset: name } as unknown as InstrumentSpec, notes: [{ t: 0, dur: 0.8, pitch: 48, vel: 0.8 }] }] }, { sampleRate: sr, to: 1 });
    const x = out.channels[0]!;
    const level = (hz: number) => {
      let re = 0, im = 0;
      const from = Math.round(0.15 * sr), n = Math.round(0.4 * sr);
      for (let i = 0; i < n; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
        re += x[from + i]! * w * Math.cos((2 * Math.PI * hz * i) / sr);
        im += x[from + i]! * w * Math.sin((2 * Math.PI * hz * i) / sr);
      }
      return Math.hypot(re, im);
    };
    const f0 = 440 * 2 ** ((48 - 69) / 12);
    if (level(f0 / 2) > 0.5 * level(f0)) offset = 12;
  } catch {
    offset = 0;
  }
  offsets.set(name, offset);
  return offset;
}

export interface Screened {
  preset: string;
  /** Semitones added to every note so the preset sounds the part's pitches (`writtenOffset`). */
  transpose: number;
  family: string;
  /** dB: the median over the sampled notes of the readings' difference (lower is nearer). */
  score: number;
  /** The reading itself, where `score` is the reading weighed (`weighedReading`) with the traits. */
  reading?: number;
  /** How far the preset's traits are from the part's own sound's when it plays the part alone (traits.ts), in
   *  the traits' units; absent when the traits were not read. `score` holds it at `TRAIT_DB` a unit. */
  traits?: number;
  /** Its parts, in dB: the harmonics at the start, the harmonics 0.3 s on, the level over the note's first half
   *  second, the level after the note's end (its release), the floor. */
  parts: { start: number; later: number; envelope: number; tail: number; floor: number };
}

const db = (x: number, ref: number) => Math.max(-50, 20 * Math.log10(Math.max(x, 1e-9) / Math.max(ref, 1e-9)));
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const middle = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
};

/** The mean level between a note's first eight harmonics, against the note's level: how much of the sound is
 *  breath, bow, hiss or detuned voices rather than partials. */
function floorOf(spectra: Pick<Heard, "mix">, v: Voiced, frame: number): number {
  const mag = spectra.mix.mag[v.frame0 + frame];
  if (!mag) return -50;
  const perBin = spectra.mix.sampleRate / spectra.mix.fftSize;
  const values: number[] = [];
  for (let h = 1; h <= 8; h++) {
    const k = Math.round((v.note.hz * (h + 0.5)) / perBin);
    if (k > 0 && k < mag.length) values.push(mag[k]!);
  }
  return db(mean(values), v.level);
}

/** How far a preset's reading of a note is from the recording's. */
function apart(r: Voiced, c: Voiced, rs: Pick<Heard, "mix">, cs: Pick<Heard, "mix">, dt: number, dur: number, shared: (h: number) => boolean): Screened["parts"] {
  const len = Math.min(r.total.length, c.total.length);
  // A harmonic's level over a stretch of frames, the mean in amplitude: one frame is a beat between partials.
  const over = (from: number, to: number) => (v: Voiced, h: number) => {
    const a = Math.min(from, len - 1), b = Math.max(a + 1, Math.min(to, len));
    let sum = 0;
    for (let j = a; j < b; j++) sum += v.amps[h]![j] ?? 0;
    return sum / (b - a);
  };
  // The difference of the two spectra less its best line in dB over log2 of the harmonic: a tilt is what an
  // equalizer and a preset's brightness change (refine fits both), the shape that is left is the instrument's.
  // A quarter of the tilt counts. A harmonic another note shares is left out, unless that leaves under three.
  const shape = (at: (v: Voiced, h: number) => number, rl: number, cl: number) => {
    const read = (skip: boolean) => {
      const xs: number[] = [], ds: number[] = [];
      for (let h = 0; h < 12; h++) {
        if (skip && shared(h + 1)) continue;
        const a = db(at(r, h), rl), b = db(at(c, h), cl);
        if (a > -40 || b > -40) {
          xs.push(Math.log2(h + 1));
          ds.push(a - b);
        }
      }
      return { xs, ds };
    };
    let { xs, ds } = read(true);
    if (ds.length < 3) ({ xs, ds } = read(false));
    if (ds.length < 3) return mean(ds.map(Math.abs));
    const mx = mean(xs), md = mean(ds);
    const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    const slope = sxx > 0 ? xs.reduce((s, x, i) => s + (x - mx) * (ds[i]! - md), 0) / sxx : 0;
    return mean(ds.map((d, i) => Math.abs(d - md - slope * (xs[i]! - mx)))) + 0.25 * Math.abs(slope);
  };
  // The start: 46 to 140 ms after the onset. Later: 0.25 to 0.45 s.
  const start = shape(over(2, 6), r.level, c.level);
  const a = Math.round(0.25 / dt), b = Math.round(0.45 / dt);
  const later = len > a + 1 ? shape(over(a, b), r.level, c.level) : start;
  const rTop = Math.max(...r.total.subarray(0, len), 1e-9), cTop = Math.max(...c.total.subarray(0, len), 1e-9);
  // The first half second of the level (how the note starts and falls: struck, plucked, bowed or blown), each
  // frame's difference at most 20 dB (a tail under the room's sound is not read).
  const env: number[] = [];
  for (let j = 1; j < Math.min(len, Math.round(0.5 / dt) + 1); j++) env.push(Math.min(20, Math.abs(db(r.total[j]!, rTop) - db(c.total[j]!, cTop))));
  // After the note's end: a string that rings on, a bow or a breath that stops, an envelope's release.
  const after: number[] = [];
  for (let j = Math.round(dur / dt) + 1; j < len; j++) after.push(Math.min(20, Math.abs(db(r.total[j]!, rTop) - db(c.total[j]!, cTop))));
  return { start, later, envelope: mean(env), tail: after.length ? mean(after) : 0, floor: Math.abs(floorOf(rs, r, 2) - floorOf(cs, c, 2)) };
}

const weigh = (p: Screened["parts"]) => p.start + 0.5 * p.later + p.envelope + p.tail + 0.25 * p.floor;

/** The sampled notes played one after another by an instrument, read as the recording is read. */
function readingsOf(heard: Heard, samples: readonly Sample[], instrument: InstrumentSpec, strip: boolean, media?: Readonly<Record<string, Pcm>>, transpose = 0, velocity = 1): { voiced: Voiced[]; spectra: Pick<Heard, "mix" | "lowMix" | "dt"> } | null {
  const slots: number[] = [];
  let t = 0.1;
  const played = (event: NoteEvent, at: number, dur: number): NoteEvent => {
    const { params: _tone, ampCurve: _level, ...plain } = event;
    return { ...(strip ? plain : event), t: at, dur, pitch: event.pitch + transpose, vel: Math.min(1, event.vel * velocity) };
  };
  const events: NoteEvent[] = samples.flatMap((s) => {
    const dur = Math.min(s.note.dur, 1);
    const out: NoteEvent[] = [];
    if (s.before) {
      out.push(played(s.before.event, t, s.before.dur));
      t += s.before.ahead;
    }
    slots.push(t);
    out.push(played(s.event, t, dur));
    t += dur + 0.7;
    return out;
  });
  let pcm: Pcm;
  try {
    pcm = render({ duration: t, tuningHz: heard.tuningHz, seed: 1, parts: [{ id: "a", instrument, notes: events }] }, { sampleRate: heard.sampleRate, to: t, media });
  } catch {
    return null;
  }
  const mono: Pcm = { sampleRate: pcm.sampleRate, channels: [Float32Array.from(pcm.channels[0]!, (v, i) => (v + (pcm.channels[1]?.[i] ?? v)) / 2)] };
  const spectra = spectraOf(mono);
  const voiced = samples.map((s, i) => voiceOf(spectra, { ...s.note, t: slots[i]!, dur: Math.min(s.note.dur, 1) + (s.tail ?? 0), within: undefined }));
  return voiced.every((v) => v.level > 0) ? { voiced, spectra } : null;
}

/** Every candidate preset against the part's sampled notes, nearest first, and the part's own instrument (the
 *  fitted `additive` one) read the same way. */
export function screen(heard: Heard, samples: readonly Sample[], own: InstrumentSpec, candidates: readonly string[] = CANDIDATES, media?: Readonly<Record<string, Pcm>>, others: readonly HeardNote[] = []): { ranked: Screened[]; own: number | null } {
  if (samples.length === 0) return { ranked: [], own: null };
  // A harmonic that a note sounding with this one also has a partial on (within 3%) is read with that note's
  // energy in it: it is not held against the preset.
  const sharedOf = (note: HeardNote) => (h: number) => {
    const hz = note.hz * h;
    return others.some((n) => {
      if (n === note || n.t >= note.t + note.dur || n.t + n.dur <= note.t) return false;
      const multiple = Math.round(hz / n.hz);
      return multiple >= 1 && multiple <= 24 && Math.abs(hz / (multiple * n.hz) - 1) < 0.03;
    });
  };
  const recorded = samples.map((s) => voiceOf(heard, { ...s.note, dur: s.note.dur + (s.tail ?? 0) }));
  const scoreOf = (instrument: InstrumentSpec, strip: boolean, transpose = 0, velocity = 1) => {
    const read = readingsOf(heard, samples, instrument, strip, media, transpose, velocity);
    if (!read) return null;
    const each = recorded.map((r, i) => apart(r, read.voiced[i]!, r.note.within ?? heard, read.spectra, heard.dt, Math.min(samples[i]!.note.dur, 1), sharedOf(samples[i]!.note)));
    const parts = { start: middle(each.map((p) => p.start)), later: middle(each.map((p) => p.later)), envelope: middle(each.map((p) => p.envelope)), tail: middle(each.map((p) => p.tail)), floor: middle(each.map((p) => p.floor)) };
    return { score: middle(each.map(weigh)), parts };
  };
  const ranked: Screened[] = [];
  for (const name of candidates) {
    const transpose = writtenOffset(name);
    // The fit's velocities are the notes' levels against the loudest (which plays at 1): a preset whose tone
    // follows the stroke (a bow's force, a hammer's speed) is also heard at three quarters of them.
    const got = [1, 0.75].map((velocity) => scoreOf(specOf(name), true, transpose, velocity)).reduce((a, b) => (!a || (b && b.score < a.score) ? b : a), null);
    if (got) ranked.push({ preset: name, transpose, family: FAMILY[name] ?? "other", score: +got.score.toFixed(2), parts: { start: +got.parts.start.toFixed(2), later: +got.parts.later.toFixed(2), envelope: +got.parts.envelope.toFixed(2), tail: +got.parts.tail.toFixed(2), floor: +got.parts.floor.toFixed(2) } });
  }
  ranked.sort((a, b) => a.score - b.score);
  const mine = scoreOf(own, false);
  return { ranked, own: mine ? +mine.score.toFixed(2) : null };
}

/** The fields of a preset that `refine` tunes, in order: its tone (brightness, a filter's cutoff, hardness), its
 *  life (decay, damping, sustain), its start and end (attack, release), its voices (detune, noise). Each is a
 *  field of the preset's kind (describe.ts) with its range. */
const TUNED = ["brightness", "filter.cutoff", "hardness", "decay", "decayHigh", "damping", "sustain", "attack", "release", "position", "noise", "detune", "velocityCurve", "roundRobin"] as const;

export interface Knob {
  field: string;
  value: number;
  min: number;
  max: number;
}

export function knobsOf(name: string | InstrumentSpec, most = 5): Knob[] {
  // A sampled set has no partials to fit: what is tuned is what a mix asks of an instrument (its brightness, how
  // it rises, falls and rings, how its loudness follows the stroke, how often a neighbour's recording plays). A
  // song's own set is given as its instrument (own.ts): it has no name among the candidates.
  const sampled = typeof name === "string" ? isSampled(name) : name.kind === "sampled";
  const base = typeof name !== "string" ? { ...name, velocityCurve: sampleSet(name.set).velocityCurve } : sampled ? { ...specOf(name), velocityCurve: setOf(name).velocityCurve } : (presets as Record<string, InstrumentSpec>)[name];
  if (!base) return [];
  const fields = INSTRUMENT_FIELDS[base.kind] ?? [];
  const out: Knob[] = [];
  for (const field of TUNED) {
    if ((field === "velocityCurve" || field === "roundRobin") && !sampled) continue;
    if (field === "filter.cutoff") {
      const filter = base.filter as { cutoff?: number } | undefined;
      if (typeof filter?.cutoff === "number") out.push({ field, value: filter.cutoff, min: 40, max: 18000 });
      continue;
    }
    const described = fields.find((f) => f.name === field && f.type === "number");
    if (!described) continue;
    const value = typeof base[field] === "number" ? (base[field] as number) : typeof described.default === "number" ? described.default : null;
    if (value === null) continue;
    out.push({ field, value, min: described.min ?? 0, max: described.max ?? Math.max(1, value * 4) });
  }
  return out.slice(0, most);
}

/** A knob moved one step up (+1) or down (-1): a tenth of the range for a field of 0..1, an eighth of the range
 *  for one that goes under zero (dB about 0: a factor would never leave 0), else a factor of 1.5. */
export function stepped(knob: Knob, direction: 1 | -1, size = 1): number {
  const next = knob.max <= 1 ? knob.value + direction * 0.15 * size : knob.min < 0 ? knob.value + (direction * size * (knob.max - knob.min)) / 8 : knob.value * 1.5 ** (direction * size);
  return +Math.max(knob.min, Math.min(knob.max, next)).toPrecision(3);
}

/** The written instrument: the preset by name and the fields that were tuned away from its own. */
export function written(name: string, values: Readonly<Record<string, number>>): InstrumentSpec {
  if (isSampled(name)) return { ...specOf(name), ...values };
  const base = (presets as Record<string, InstrumentSpec>)[name]!;
  const out: Record<string, unknown> = { preset: name };
  for (const [field, value] of Object.entries(values)) {
    if (field === "filter.cutoff") out.filter = { ...(base.filter as object), cutoff: value };
    else out[field] = value;
  }
  return out as unknown as InstrumentSpec;
}

/** Seconds from the end of a note of 0.3 s at `pitch` until the instrument has fallen 60 dB under its peak (30 s
 *  at most), read in blocks of 10 ms. */
const rings = new Map<string, number>();
export function ringOf(spec: InstrumentSpec, pitch: number): number {
  // A sampled set says it: a held or damped one stops in its release, an undamped one rings as it was recorded.
  if (spec.kind === "sampled") {
    const set = sampleSet(spec.set);
    return set.held || set.damped ? set.release * (typeof spec.release === "number" ? spec.release : 1) : Math.max(...set.zones.map((z) => z.seconds));
  }
  const key = `${JSON.stringify(spec)}@${Math.round(pitch)}`;
  const known = rings.get(key);
  if (known !== undefined) return known;
  const sr = 11025, end = 0.3, most = 30;
  let ring = most;
  try {
    const out = render({ duration: end, seed: 1, parts: [{ id: "a", instrument: spec, notes: [{ t: 0, dur: end, pitch: Math.round(pitch), vel: 0.8 }] }] }, { sampleRate: sr, to: end + most });
    const x = out.channels[0]!, block = Math.round(0.01 * sr);
    const levels: number[] = [];
    for (let i = 0; i + block <= x.length; i += block) {
      let s = 0;
      for (let j = 0; j < block; j++) s += x[i + j]! ** 2;
      levels.push(s / block);
    }
    const peak = Math.max(...levels, 1e-20);
    let last = 0;
    levels.forEach((l, i) => {
      if (l > peak * 1e-6) last = i;
    });
    ring = Math.max(0, (last + 1) * 0.01 - end);
  } catch {
    ring = most;
  }
  rings.set(key, ring);
  return ring;
}

/** Whether an instrument holds a note while its key is down (a bow, a breath, an organ's pipe, a pad), or lets it
 *  fall (a hammer, a pluck): a note of 1.5 s at `pitch` falls by under 3 dB a second from its level at 0.3 to 0.6 s
 *  to its level at 1.1 to 1.4 s. (A plucked bass string rings for seconds and still falls.) */
const holds = new Map<string, boolean>();
export function sustains(spec: InstrumentSpec, pitch: number): boolean {
  if (spec.kind === "sampled") return sampleSet(spec.set).held;
  const key = `${JSON.stringify(spec)}@${Math.round(pitch)}`;
  const known = holds.get(key);
  if (known !== undefined) return known;
  let held = false;
  try {
    const sr = 11025;
    const out = render({ duration: 1.5, seed: 1, parts: [{ id: "a", instrument: spec, notes: [{ t: 0, dur: 1.5, pitch: Math.round(pitch), vel: 0.6 }] }] }, { sampleRate: sr, to: 1.5 });
    const power = (from: number, to: number) => {
      let sum = 0;
      for (let i = Math.round(from * sr); i < Math.round(to * sr); i++) sum += out.channels[0]![i]! ** 2;
      return sum;
    };
    const early = power(0.3, 0.6), late = power(1.1, 1.4);
    held = early > 0 && (10 * Math.log10(Math.max(late, 1e-20) / early)) / 0.8 >= -3;
  } catch {
    held = false;
  }
  holds.set(key, held);
  return held;
}

/** A tuned instrument may ring no longer than its preset does, or than the part's longest note and a second: a
 *  ring the recording does not show is not read by the distance (a render is cut at the recording's end, and a
 *  ring under the other parts costs little), so nothing else holds it. On 2026-11-12 a taiko tuned to decay 4.72
 *  rang 43 s past the end of a 30 s song. */
export function ringAllowed(name: string, values: Readonly<Record<string, number>>, pitch: number, longest: number): boolean {
  const base = ringOf(specOf(name), pitch);
  return ringOf(written(name, values), pitch) <= Math.max(base, longest + 1) + 0.05;
}
