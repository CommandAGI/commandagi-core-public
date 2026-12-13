// Analysis by synthesis. A pass renders the notes, compares them with the recording and tries a row of changes;
// each change is kept only when the notes' distance to the recording falls. Then the residual is made again
// from what the notes leave, and both measures are taken.
//
// The distance that a pass must lower is the notes' own (`notesOnlyDistance`), not the whole render's. The
// whole render is the notes and a model of all they leave: it is near the recording whatever the notes are,
// and a little nearer when the notes are fewer (the model of the rest is then the plain sines + noise +
// transients model of the recording itself). Fitting on it would take notes away.
//
// The changes of a pass, in order: the level and the spectrum of each part (least squares on band energies,
// in closed form per band); each part's time (the lag of its onsets against the recording's); the notes that
// hide on another note's harmonics (the chord as a prior, the fitted instrument as the measure); a real
// instrument for each part (the presets of the families a small model recognises in the part, nearest by their
// reading of the part's own notes and by how the part's sound is made, rendered in the whole mix, their fields
// tuned: match.ts, recognise.ts, traits.ts); the room and each part's place in it, read again when a part was made
// or changed (seat.ts).
import { hzToPitch, type InstrumentSpec, type NoteEvent, type Pcm, type Performance } from "../performance";
import { compare } from "../analysis/compare";
import { octaveBands, round, sizeFor } from "../analysis/common";
import { onsetEnvelope } from "../analysis/onsets";
import { stft } from "../dsp/stft";
import { render } from "../render";
import { build, ownSound as ownSoundOf, placed, songScore, withSeats, type Built, type Group, type Working } from "./build";
import { earTarget, type EarTarget } from "./ear";
import { fallsAsStruck, STRUCK_UNDER } from "./falls";
import { levelGap, voiceOf } from "./fit";
import { hear, peakNear, spectraOf, type Heard } from "./hear";
import { finish, type Reconstruction } from "./index";
import { proposeHeld } from "./held";
import { cut, energyOf, play, playSpan, quick } from "./measure";
import { musicOf, type MusicFacts } from "./music";
import { HARMONICS, lengths, notesAtOnsets, type HeardNote } from "./notes";
import { subtractPower } from "./residual";
import { BASS_UNDER, candidatesFor, candidatesWith, chordShare, CHORDS_SHARE, inRange, oneVoice, sampledCandidates, CHANCE_DB, classDb, FAMILY, knobsOf, MIX_MARGIN, recognisePart, ringAllowed, sampleNotes, screen, stepped, sustains, TRAIT_DB, traitsWith, weighedReading, withCounterparts, written, writtenOffset, type Sample } from "./match";
import { familiesToTry, type Recognised } from "./recognise";
import { sidesOf, type Sides } from "./space";
import { traitsOf, type Traits } from "./traits";

export interface RefineOptions {
  /** The most passes after the instruments pass (pass 1, when it changed an instrument). Default 3. */
  maxPasses?: number;
  /** A pass that lowers the notes' distance by less than this is the last. Default 0.005. */
  threshold?: number;
  /** The whole render's distance may stand this much over the distance of the reconstruction that `refine` was
   *  given; a pass that takes it past that is taken back. Default 0.04. It is not 0: the whole render is the
   *  notes and a model of the recording less the notes sample by sample, and where the notes' phases are not
   *  the recording's that rest is as large as the two together, so the model's error grows with the notes. */
  soundTolerance?: number;
  /** How a part's instrument is chosen; default: the reconstruction's own option (ReconstructOptions). */
  instruments?: "nearest" | "presets";
}

export interface RefineStep {
  /** "notes": the note-by-note trials of a pass (doubtful notes taken out, hidden notes and notes read in the
   *  rest put in), with the count kept of each kind in `detail`. "held": the notes with no onset. */
  step: "levels" | "timing" | "hidden" | "notes" | "held" | "instrument" | "room";
  /** The notes' distance to the recording before the change and with it. */
  before: number;
  after: number;
  kept: boolean;
  detail?: string;
}

export interface RefinePass {
  /** 0 is the reconstruction as it was given. */
  pass: number;
  soundDistance: number;
  notesOnlyDistance: number;
  explained: number;
  notes: number;
  steps: RefineStep[];
  /** False for a pass that did not lower the notes' distance: its changes were taken back. */
  kept: boolean;
}

export interface Refined extends Reconstruction {
  history: RefinePass[];
  /** Passes until the notes' distance fell by less than the threshold (the count of kept passes). */
  passes: number;
}

type Spectra = Pick<Heard, "mix" | "lowMix" | "dt">;

export interface State {
  pcm: Pcm;
  heard: Heard;
  sides: Sides | null;
  music: MusicFacts;
  /** What a listener's distance reads of the recording (ear.ts): a room is kept by it. */
  ear: EarTarget;
}

/** The notes that were read from the recording (a proposed note's partials are another note's too). */
const read = (working: Working) => working.groups.flatMap((g) => g.notes.filter((n) => n.from !== "harmony"));
export const copy = (working: Working): Working => ({ ...working, groups: working.groups.map((g) => ({ ...g, notes: g.notes.slice(), eq: g.eq.map((b) => [...b] as [number, number]) })) });
const monoOf = (pcm: Pcm) => Float32Array.from(pcm.channels[0]!, (_, i) => pcm.channels.reduce((s, c) => s + c[i]!, 0) / pcm.channels.length);

export interface Measured {
  distance: number;
  built: Built;
  sound: Pcm;
}

export function distanceOf(state: State, working: Working): Measured {
  const built = build(state.heard, state.sides, working);
  const sound = play(built.performance, state.pcm, built.media);
  return { distance: compare(state.pcm, sound, quick).distance, built, sound };
}

/** Each part alone, before its fader: the basis that the levels are solved on. */
function stemsOf(state: State, built: Built): Record<string, Float32Array> {
  const dry = { ...built.performance, room: undefined, parts: built.performance.parts.map((p) => ({ ...p, place: undefined, pan: 0 })) };
  const out = render(dry, { sampleRate: state.heard.sampleRate, media: built.media, to: state.heard.duration, stems: true }).stems ?? {};
  return Object.fromEntries(Object.entries(out).map(([id, stem]) => [id, monoOf(stem)]));
}

/** Per part and octave band, the gain on the part's power that brings the parts' sum nearest to the
 *  recording's power in that band over time (blocks of 0.19 s): least squares with no gain under zero, solved
 *  one part at a time until it settles. A part's level change is the median over its bands; what is left per
 *  band is its equalizer. */
export function levels(state: State, working: Working, built: Built, only?: string): string {
  const sr = state.heard.sampleRate;
  const size = sizeFor(sr, 0.046), hop = size >> 1, block = 8;
  const bands = octaveBands(sr);
  const powers = (x: Float32Array) => {
    const s = stft({ sampleRate: sr, channels: [x] }, { size, hop });
    const rows: Float64Array[] = [];
    for (let f = 0; f < s.mag.length; f += block) {
      const row = new Float64Array(bands.length);
      for (let g = f; g < Math.min(s.mag.length, f + block); g++) {
        bands.forEach((band, b) => {
          for (let k = Math.max(1, Math.ceil((band.lo * size) / sr)); k <= Math.min(s.bins - 1, Math.ceil((band.hi * size) / sr) - 1); k++) row[b] = row[b]! + s.mag[g]![k]! ** 2;
        });
      }
      rows.push(row);
    }
    return rows;
  };
  const target = powers(state.heard.mono.channels[0]!);
  const stems = stemsOf(state, built);
  const groups = working.groups.filter((g) => stems[g.id]);
  const basis = groups.map((g) => {
    // The basis is each part with no room: its fader less what its seat added to it (seat.ts `gainDb`).
    const gain = 10 ** (((built.performance.parts.find((p) => p.id === g.id)?.gainDb ?? 0) - (working.space?.seats[g.id]?.gainDb ?? 0)) / 10);
    return powers(stems[g.id]!).map((row) => row.map((v) => v * gain));
  });
  const said: string[] = [];
  groups.forEach((group, p) => {
    if (only !== undefined && group.id !== only) return;
    const perBand: (number | null)[] = bands.map((_, b) => {
      let own = 0, all = 0;
      for (const row of basis[p]!) own += row[b]!;
      for (const row of target) all += row[b]!;
      // A band where the part is not heard has no say.
      if (own < 1e-3 * all || all <= 0) return null;
      const gains = groups.map(() => 1);
      for (let round = 0; round < 20; round++) {
        groups.forEach((_, q) => {
          let num = 0, den = 0;
          target.forEach((row, t) => {
            let others = 0;
            groups.forEach((_, r) => {
              if (r !== q) others += gains[r]! * (basis[r]![t]?.[b] ?? 0);
            });
            const mine = basis[q]![t]?.[b] ?? 0;
            num += mine * (row[b]! - others);
            den += mine * mine;
          });
          gains[q] = den > 0 ? Math.max(0, num / den) : 1;
        });
      }
      return Math.max(-9, Math.min(9, 10 * Math.log10(Math.max(gains[p]!, 1e-3))));
    });
    const heardIn = perBand.filter((v): v is number => v !== null).sort((a, b) => a - b);
    if (heardIn.length === 0) return;
    const overall = Math.max(-6, Math.min(6, heardIn[heardIn.length >> 1]!));
    group.gainDb = round(group.gainDb + overall, 2);
    bands.forEach((band, b) => {
      const rest = perBand[b] === null ? 0 : Math.max(-9, Math.min(9, perBand[b]! - overall));
      if (Math.abs(rest) < 1) return;
      const centre = Math.round(Math.sqrt(band.lo * band.hi));
      const had = group.eq.find((e) => e[0] === centre);
      if (had) had[1] = round(Math.max(-12, Math.min(12, had[1] + rest)), 1);
      else group.eq.push([centre, round(rest, 1)]);
    });
    said.push(`${group.id} ${overall >= 0 ? "+" : ""}${round(overall, 1)} dB`);
  });
  return said.join(", ");
}

/** Each part's onsets against the recording's: the lag (within 46 ms) at which the two onset envelopes agree
 *  best is added to the part's time. */
function timing(state: State, working: Working, built: Built): string {
  const stems = stemsOf(state, built);
  const target = onsetEnvelope(state.heard.mono);
  const said: string[] = [];
  for (const group of working.groups) {
    if (!stems[group.id]) continue;
    const own = onsetEnvelope({ sampleRate: state.heard.sampleRate, channels: [stems[group.id]!] });
    const score = (lag: number) => {
      let sum = 0;
      for (let f = Math.max(0, -lag); f < Math.min(target.values.length, own.values.length - lag); f++) sum += target.values[f]! * own.values[f + lag]!;
      return sum;
    };
    let best = 0;
    for (let lag = -4; lag <= 4; lag++) if (score(lag) > score(best)) best = lag;
    const a = score(best - 1), b = score(best), c = score(best + 1);
    const fine = best + (a - 2 * b + c < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * b + c))) : 0);
    // The part's envelope at lag `fine` meets the recording's: the part is that much late.
    const shift = (-fine * own.hop) / state.heard.sampleRate;
    if (Math.abs(shift) < 0.003) continue;
    group.shift = round(group.shift + shift, 4);
    said.push(`${group.id} ${round(shift * 1000, 1)} ms`);
  }
  return said.join(", ");
}

const TONES: Record<string, number[]> = { maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus4: [0, 5, 7], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10] };

/** Notes that hide on the harmonics of a note struck with them. A note's harmonic that stands over what the
 *  part's instrument gives it (three times, for a tone of the chord that sounds there; six times for any other
 *  pitch) is a note of that pitch, at the level of what stands over. It goes to the part whose notes are
 *  nearest in pitch. */
export function proposeHidden(heard: Heard, music: MusicFacts, working: Working, built: Built): { group: string; note: HeardNote; over: number }[] {
  const all = working.groups.flatMap((g) => g.notes);
  const out: { group: string; note: HeardNote; over: number }[] = [];
  const centres = working.groups.filter((g) => g.notes.length > 0 && !g.fixed).map((g) => ({ id: g.id, pitch: g.notes.map((n) => n.pitch).sort((a, b) => a - b)[g.notes.length >> 1]! }));
  for (const group of working.groups) {
    const profile = built.fitted[group.id]?.profile;
    if (!profile || group.notes.length < 4) continue;
    for (const note of group.notes) {
      if (note.from === "harmony") continue;
      const v = voiceOf(heard, note);
      const chord = music.chords.find((c) => note.t >= c.from - 0.05 && note.t < c.to - 0.05);
      const tones = chord ? (TONES[chord.quality] ?? []).map((i) => (chord.root + i) % 12) : [];
      for (let h = 2; h <= 12; h++) {
        const seen = Math.max(v.amps[h - 1]![2] ?? 0, v.amps[h - 1]![3] ?? 0);
        const given = profile[h - 1]! * v.level;
        const hz = note.hz * h * Math.sqrt((1 + note.stretch * h * h) / (1 + note.stretch));
        const pitch = hzToPitch(hz, heard.tuningHz);
        const inChord = tones.includes(((Math.round(pitch) % 12) + 12) % 12);
        if (Math.abs(pitch - Math.round(pitch)) > 0.3 || seen < (inChord ? 3 : 6) * Math.max(given, 0.01 * v.level) || seen < 0.2 * v.level) continue;
        if (all.some((n) => Math.abs(n.t - note.t) < 0.06 && Math.abs(n.pitch - pitch) < 0.5) || out.some((o) => Math.abs(o.note.t - note.t) < 0.06 && Math.abs(o.note.pitch - pitch) < 0.5)) continue;
        const over = Math.sqrt(Math.max(0, seen * seen - given * given));
        const gained = new Float32Array(HARMONICS);
        gained[0] = over;
        const target = centres.reduce((best, c) => (Math.abs(c.pitch - pitch) < Math.abs(best.pitch - pitch) ? c : best)).id;
        // A note shows its own harmonics: where its part's tone has a strong one (a third of the fundamental),
        // the recording must hold half of it there at least. A lone partial over the host's is not a note.
        const shape = built.fitted[target]?.shape(pitch) ?? [];
        const lacks = shape.some((level, g) => {
          if (g === 0 || g > 5 || level < 0.3) return false;
          const at = hz * (g + 1);
          const there = Math.max(peakNear(heard.mix, v.frame0 + 2, at, 35)?.amp ?? 0, peakNear(heard.mix, v.frame0 + 3, at, 35)?.amp ?? 0);
          return there < 0.5 * over * level;
        });
        if (lacks) continue;
        out.push({ group: target, over: over / Math.max(given, 1e-9), note: { t: note.t, dur: 0, pitch, hz, amp: over, gained, stretch: 0, from: "harmony" } });
      }
    }
  }
  // The lengths of the proposed notes alone: the found notes keep theirs.
  lengths(heard, out.map((o) => o.note));
  return out.sort((a, b) => b.over - a.over);
}

/** A part's families by the model, and its sampled notes held to every preset of those families (match.ts
 *  `screen`). */
function screenGroup(state: State, working: Working, now: Measured, id: string): (ReturnType<typeof screen> & { part: NonNullable<Built["performance"]["parts"][number]>; recognised: Recognised[]; families: string[]; heardAs: Recognised[]; traits: Traits }) | null {
  const group = working.groups.find((g) => g.id === id)!;
  const part = now.built.performance.parts.find((p) => p.id === id);
  if (!part?.instrument || group.notes.length === 0) return null;
  const samples: Sample[] = group.fixed
    ? group.notes.length === group.fixed.notes.length ? group.notes.map((note, i) => ({ note, event: group.fixed!.notes[i]! })) : []
    : group.notes.flatMap((note) => {
        const event = now.built.events.get(note);
        return event ? [{ note, event }] : [];
      });
  const every = working.groups.flatMap((g) => g.notes);
  const heardAs = recognisePart(state.heard, samples, every);
  const pitches = (part.notes ?? []).map((n) => n.pitch - (group.instrument?.transpose ?? 0)).sort((a, b) => a - b);
  const shared = withCounterparts(heardAs, familiesToTry(heardAs), pitches.length > 0 && pitches[pitches.length >> 1]! < BASS_UNDER);
  // A half of a part split by how its notes fall also tries the families that do as its notes do, at the
  // likeliest family's chance: the model hears a dense stem's notes as synthesizers, and their played
  // counterparts are held instruments for a lead and struck ones for a pluck, whatever the notes do.
  const kinds = group.falls ? FALLS_FAMILIES[group.falls] : [];
  const top = Math.max(0, ...shared.recognised.map((r) => r.p));
  const recognised = [...shared.recognised.filter((r) => !kinds.includes(r.family)), ...kinds.map((family) => ({ family, p: top }) as Recognised)].sort((a, b) => b.p - a.p);
  const families = [...new Set([...shared.families, ...kinds])];
  // A preset that sounds an octave under its note plays the part an octave up: a note it would put over MIDI 127
  // cannot be written (song 2 of 2026-11-13: a found note at 117 in a part played by `synthBass`).
  const highest = Math.max(...(part.notes ?? []).map((n) => n.pitch));
  const writable = (families.length ? candidatesFor(families, now.built.media) : candidatesWith(now.built.media)).filter((name) => highest + writtenOffset(name) <= 127);
  // A half of a part split by how its notes fall is played by an instrument that does the same: one that holds
  // its notes for the held half, one that lets them fall for the other (where the families have such a one).
  const middle = pitches.length ? Math.round(pitches[pitches.length >> 1]!) : 60;
  // A part that is not split and whose notes fall as struck ones do is played by no instrument that holds its
  // notes (falls.ts `fallsAsStruck`): on 2026-11-13 a part of plucked notes that die in a tenth of a second was
  // given a choir, whose many voices beat as the busy stem's partials do.
  // Where its notes are too short to say (a pluck of a tenth of a second gives no fall to read), the part's own
  // sound says it: its partials fall by 12 dB a second or faster (traits.ts `fall`).
  const holds = (name: string) => sustains(written(name, {}), middle + writtenOffset(name));
  const traits = traitsOf(ownSound(state, working, now.built, id) ?? state.pcm);
  const struck = !group.fixed && (fallsAsStruck(state.heard, group.notes) || traits.fall <= STRUCK_UNDER);
  const alike = group.falls ? writable.filter((name) => holds(name) === (group.falls === "held")) : struck ? writable.filter((name) => !holds(name)) : writable;
  // A part that plays chords of three notes and more is played by no instrument of one voice (match.ts `oneVoice`).
  const many = chordShare(group.notes) >= CHORDS_SHARE ? alike.filter((name) => !oneVoice(name)) : alike;
  // And by no sampled instrument whose range the part's notes are out of (match.ts `inRange`).
  const able = (many.length ? many : alike.length ? alike : writable).filter((name) => inRange(name, pitches));
  const candidates = able.length ? able : many.length ? many : alike.length ? alike : writable;
  const screened = screen(state.heard, sampleNotes(samples, every), part.instrument, candidates, now.built.media, every);
  if (screened.ranked.length === 0) return null;
  // How the part's sound is made (traits.ts), against each of the nearest presets playing the part alone: the
  // readings of sampled notes are within their noise of each other where the part is dense, and a synthesizer
  // comes near any spectrum.
  const sampledAtHand = sampledCandidates(now.built.media).length > 0;
  const plain = (part.notes ?? []).map(({ params: _tone, ampCurve: _level, ...n }) => n);
  // `score` becomes the weighed reading (match.ts `weighedReading`) and the traits' distance at `TRAIT_DB` a unit.
  const weighed = screened.ranked.map((r) => ({ ...r, reading: r.score, score: round(weighedReading(r.score, r.preset, screened.own, heardAs, sampledAtHand), 2) }));
  const held = byChance(weighed, recognised).slice(0, TRAIT_SCREEN).map((r) => {
    const sound = aloneInSong(state, now.built, id, written(r.preset, {}), plain, r.transpose);
    if (!sound) return r;
    const read = traitsWith(traits, sound);
    return { ...r, traits: round(read.distance, 3), score: round(r.score + TRAIT_DB * read.distance, 2) };
  });
  return { ...screened, ranked: byChance(held, recognised), part, recognised, families, heardAs, traits };
}

/** A part alone as the song plays it, by another instrument: its notes, its place and its send to the song's room
 *  (the part's own sound has the room in it). None when the instrument cannot be rendered. */
function aloneInSong(state: State, built: Built, id: string, instrument: InstrumentSpec, notes: readonly NoteEvent[], transpose: number): Pcm | null {
  const part = built.performance.parts.find((p) => p.id === id);
  if (!part) return null;
  try {
    return render({ ...built.performance, parts: [{ ...part, instrument, notes: notes.map((n) => ({ ...n, pitch: n.pitch + transpose })) }] }, { sampleRate: state.heard.sampleRate, media: built.media, to: state.heard.duration });
  } catch {
    return null;
  }
}

/** The families of instruments whose notes fall, and of those that hold them: what a half of a split part tries. */
const FALLS_FAMILIES: Readonly<Record<"struck" | "held", readonly string[]>> = { struck: ["keys", "guitar", "mallets"], held: ["strings", "organ", "voice", "flute", "reed", "brass"] };

/** How many of the presets nearest by the reading are also held to the part's traits: each plays the part alone. */
const TRAIT_SCREEN = 14;
/** The mix's distance that one unit of the traits' distance counts as, where the two are weighed together. */
export const TRAIT_MIX = 0.08;


/** The screened presets ranked by their reading and their family's chance together. */
export function byChance<T extends { family: string; score: number }>(ranked: readonly T[], recognised: readonly Recognised[]): T[] {
  const top = recognised[0]?.p ?? 0;
  const chance = (family: string) => recognised.find((r) => r.family === family)?.p ?? 0;
  const held = (r: T) => r.score + (top > 0 ? CHANCE_DB * Math.max(0, Math.log2(top / Math.max(chance(r.family), 1e-3))) : 0);
  return ranked.slice().sort((a, b) => held(a) - held(b));
}

/** A real instrument for one part (match.ts): the presets of its recognised families nearest by their reading of
 *  the part's own notes are each rendered in the whole mix, at the level of the part's fitted instrument, with the
 *  part's spectrum fitted again for the preset (`levels`); the nearest two have their fields tuned a step at a
 *  time while the notes' distance falls (and the tuned instrument rings no longer than `ringAllowed` lets it);
 *  the nearest of them is kept when it is nearer than the fitted partials, or always (`presets`). The choice and its figures go on the group. */
function matchInstrument(state: State, working: Working, now: Measured, id: string, instruments: "nearest" | "presets", screened = screenGroup(state, working, now, id)): { working: Working; now: Measured; step: RefineStep } | null {
  if (!screened) return null;
  const { own, part } = screened;
  const ranked = screened.ranked;
  const lowest = Math.min(...(part.notes ?? []).map((n) => n.pitch));
  const longest = Math.max(0, ...(part.notes ?? []).map((n) => n.dur));
  const sr = state.heard.sampleRate, duration = state.heard.duration;
  const stripped = (part.notes ?? []).map(({ params: _tone, ampCurve: _level, ...n }) => n);
  const alone = (instrument: InstrumentSpec, notes: readonly NoteEvent[], transpose = 0) => energyOf(render({ duration, tuningHz: now.built.performance.tuningHz, parts: [{ id: "a", instrument, notes: notes.map((n) => ({ ...n, pitch: n.pitch + transpose })) }] }, { sampleRate: sr, media: now.built.media, to: duration }));
  const ownEnergy = alone(part.instrument!, part.notes ?? []);
  const withSpec = (from: Working, spec: InstrumentSpec, gainDb: number, transpose: number) => {
    const next = copy(from);
    const g = next.groups.find((x) => x.id === id)!;
    g.instrument = { spec, gainDb, ...(transpose ? { transpose } : {}) };
    return next;
  };
  const traitOf = (name: string, values: Record<string, number>, transpose: number) => {
    const sound = aloneInSong(state, now.built, id, written(name, values), stripped, transpose);
    return sound ? traitsWith(screened.traits, sound).distance : 0;
  };
  // A dB a preset is held back by for its class (match.ts `classDb`) counts in the mix as a halving of a family's chance does.
  const sampledAtHand = sampledCandidates(now.built.media).length > 0;
  const classMix = (name: string) => (classDb(name, screened.heardAs, sampledAtHand) * MIX_MARGIN) / CHANCE_DB;
  const tried: { name: string; transpose: number; values: Record<string, number>; working: Working; now: Measured; traits: number }[] = [];
  for (const candidate of ranked.slice(0, 3)) {
    const spec = written(candidate.preset, {});
    const energy = alone(spec, stripped, candidate.transpose);
    if (!(energy > 0) || !(ownEnergy > 0)) continue;
    const next = withSpec(working, spec, round(10 * Math.log10(ownEnergy / energy), 2), candidate.transpose);
    // The fitted partials' spectrum correction is theirs: the preset's is fitted afresh.
    next.groups.find((x) => x.id === id)!.eq = [];
    let at = distanceOf(state, next);
    const fitted = copy(next);
    levels(state, fitted, at.built, id);
    const again = distanceOf(state, fitted);
    const traits = candidate.traits ?? traitOf(candidate.preset, {}, candidate.transpose);
    tried.push(again.distance < at.distance ? { name: candidate.preset, transpose: candidate.transpose, values: {}, working: fitted, now: again, traits } : { name: candidate.preset, transpose: candidate.transpose, values: {}, working: next, now: at, traits });
  }
  // Nearest in the mix and in the traits together: the mix's distance reads the spectra, which a synthesizer's
  // filter and voices can be tuned to whatever the instrument was (so a preset is held back for its class).
  const both = (t: (typeof tried)[number]) => t.now.distance + TRAIT_MIX * t.traits + classMix(t.name);
  tried.sort((a, b) => both(a) - both(b));
  // First the part as it plays in the song: each of the nearest two is tuned against the part's own sound (its
  // stem less the other parts read in it, or the recording less every other part, by power), across all its
  // notes. The whole mix then has the last word on those fields: they stay when the mix is not farther with them.
  const ownPcm = ownSound(state, working, now.built, id);
  const stemTuned: Record<string, { values: Record<string, number>; before: number; after: number; kept: boolean }> = {};
  for (const t of ownPcm ? tried.slice(0, 2) : []) {
    const g = t.working.groups.find((x) => x.id === id)!;
    const alone = (values: Record<string, number>) => {
      const spec = written(t.name, values);
      // The part alone in its place: its own sound has the room in it.
      const one = { ...t.now.built.performance, parts: t.now.built.performance.parts.filter((p) => p.id === id).map((p) => ({ ...p, instrument: spec })) };
      return compare(ownPcm!, play(one, ownPcm!, t.now.built.media), quick).distance;
    };
    const tunedHere = tuneOn(t.name, t.values, alone, (values) => ringAllowed(t.name, values, lowest + t.transpose, longest));
    if (Object.keys(tunedHere.values).length === 0 || tunedHere.after >= tunedHere.before) continue;
    const next = withSpec(t.working, written(t.name, tunedHere.values), g.instrument!.gainDb, t.transpose);
    const at = distanceOf(state, next);
    // The fields stay when the mix is not farther with them and the traits are not: a detune raised until the
    // voices beat as a dense stem does brings the spectra nearer and the traits farther.
    const traits = traitOf(t.name, tunedHere.values, t.transpose);
    const kept = at.distance + TRAIT_MIX * traits <= t.now.distance + TRAIT_MIX * t.traits + 0.002;
    stemTuned[t.name] = { values: tunedHere.values, before: round(tunedHere.before, 4), after: round(tunedHere.after, 4), kept };
    if (!kept) continue;
    t.values = tunedHere.values;
    t.working = next;
    t.now = at;
    t.traits = traits;
  }
  // Each field a step at a time: the first direction that comes nearer is followed while it does (three steps
  // at most), so a ring time can fall to a third.
  for (const t of tried.slice(0, 2)) {
    for (const knob of knobsOf(t.name)) {
      for (const direction of [1, -1] as const) {
        let moved = false;
        for (let step = 0; step < 3; step++) {
          const value = stepped({ ...knob, value: t.values[knob.field] ?? knob.value }, direction);
          if (value === (t.values[knob.field] ?? knob.value)) break;
          const values = { ...t.values, [knob.field]: value };
          if (!ringAllowed(t.name, values, lowest + t.transpose, longest)) break;
          const g = t.working.groups.find((x) => x.id === id)!;
          const next = withSpec(t.working, written(t.name, values), g.instrument!.gainDb, t.transpose);
          const at = distanceOf(state, next);
          if (at.distance >= t.now.distance) break;
          // A field that brings the spectra nearer and the traits farther is not moved (a detune raised until
          // the voices beat as the whole mix does, a decay that makes a held tone of a struck one).
          const traits = traitOf(t.name, values, t.transpose);
          if (at.distance + TRAIT_MIX * traits >= both(t)) break;
          t.values = values;
          t.working = next;
          t.now = at;
          t.traits = traits;
          moved = true;
        }
        if (moved) break;
      }
    }
  }
  // The first by the reading and the family's chance stays unless another is nearer in the whole mix by more than
  // a trial's noise (0.01) and, when it is of a less likely family, by 0.04 more for each halving of that family's
  // chance against the first's: the whole mix holds every note's error, and it is not a judge of the family (a
  // piano's notes played by a harp came nearer in the mix by 0.02; the reference solo's plucked string, heard as
  // reed 0.42, guitar 0.10, synth lead 0.09, came nearer by a synth lead than by the saxophone, 0.479 against 0.561).
  const first = tried.find((t) => t.name === ranked[0]!.preset);
  tried.sort((a, b) => both(a) - both(b));
  const chanceOf = (name: string) => screened.recognised.find((r) => r.family === FAMILY[name])?.p ?? 1e-3;
  const margin = (t: (typeof tried)[number]) => (first ? 0.01 + MIX_MARGIN * Math.max(0, Math.log2(chanceOf(first.name) / chanceOf(t.name))) : 0.01);
  const best = first && tried[0] && both(tried[0]) > both(first) - margin(tried[0]) ? first : tried[0];
  if (!best) return null;
  const nearer = best.now.distance < now.distance;
  const keep = nearer || instruments === "presets";
  const result = keep ? best : { working, now };
  const target = result.working.groups.find((g) => g.id === id)!;
  target.choice = {
    kept: keep ? best.name : "additive",
    family: keep ? (FAMILY[best.name] ?? "other") : "fitted partials",
    preset: best.name,
    presetFamily: FAMILY[best.name] ?? "other",
    presetDistance: round(best.now.distance, 4),
    additiveDistance: round(now.distance, 4),
    tuned: best.values,
    ...(stemTuned[best.name] ? { inPart: { ...stemTuned[best.name]!, from: ownFrom(working, id) } } : {}),
    ...(best.transpose ? { transpose: best.transpose } : {}),
    screened: ranked.slice(0, 8).map((r) => ({ preset: r.preset, family: r.family, score: r.score, ...(r.reading !== undefined ? { reading: r.reading } : {}), ...(r.traits !== undefined ? { traits: r.traits } : {}) })),
    traits: { part: roundTraits(screened.traits), distance: round(best.traits, 3) },
    tried: tried.map((t) => ({ preset: t.name, distance: round(t.now.distance, 4), traits: round(t.traits, 3) })),
    recognised: screened.heardAs.slice(0, 3).map((r) => ({ family: r.family, p: round(r.p, 3) })),
    families: screened.families,
    additiveScreen: own,
    why: nearer
      ? `${best.name} (${FAMILY[best.name]}) is nearer to the recording than the fitted partials: ${round(best.now.distance, 4)} against ${round(now.distance, 4)}`
      : keep
        ? `the nearest preset, ${best.name} (${FAMILY[best.name]}), played as asked: the fitted partials were nearer, ${round(now.distance, 4)} against ${round(best.now.distance, 4)}`
        : `the fitted partials are nearer to the recording than the nearest preset, ${best.name} (${FAMILY[best.name]}): ${round(now.distance, 4)} against ${round(best.now.distance, 4)}`,
  };
  return { working: result.working, now: result.now, step: { step: "instrument", before: round(now.distance, 4), after: round(best.now.distance, 4), kept: keep, detail: `${id} as ${best.name}${Object.keys(best.values).length ? ` (${Object.entries(best.values).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}` } };
}

const ownSound = (state: State, working: Working, built: Built, id: string): Pcm | null => ownSoundOf(state.pcm, working, built, id);

/** The room and the places, in words. */
const seatsSaid = (working: Working): string | null =>
  working.space ? `rt60 ${working.space.room.rt60.mid} s; ${Object.entries(working.space.seats).map(([id, s]) => `${id} ${s.place.width ?? 0}° wide at ${s.place.distance} m`).join(", ")}` : null;

/** What `ownSound` read a part in, said in words. */
function ownFrom(working: Working, id: string): string {
  const stem = working.groups.find((g) => g.id === id)?.stem;
  const others = working.groups.filter((g) => g.id !== id && (!stem || g.stem === stem)).length + (stem ? 0 : working.drums ? 1 : 0);
  const where = stem && working.stems?.[stem] ? `the ${stem} stem` : "the recording";
  return others ? `${where} less the other parts in it` : where;
}

/** A preset's fields tuned against one measure, a step at a time: for each field (match.ts `knobsOf`, eight at
 *  most; what names a preset is never among them), the first direction that comes nearer followed for four steps
 *  at most, kept only when the measure falls by a thousandth. */
export function tuneOn(name: string | InstrumentSpec, start: Record<string, number>, measure: (values: Record<string, number>) => number, allowed: (values: Record<string, number>) => boolean): { values: Record<string, number>; before: number; after: number } {
  let values = { ...start };
  const before = measure(values);
  let at = before;
  for (const knob of knobsOf(name, 8)) {
    for (const direction of [1, -1] as const) {
      let moved = false;
      for (let step = 0; step < 4; step++) {
        const value = stepped({ ...knob, value: values[knob.field] ?? knob.value }, direction);
        if (value === (values[knob.field] ?? knob.value)) break;
        const next = { ...values, [knob.field]: value };
        if (!allowed(next)) break;
        const d = measure(next);
        if (d >= at - 1e-3) break;
        values = next;
        at = d;
        moved = true;
      }
      if (moved) break;
    }
  }
  return { values, before, after: at };
}
/** The traits as a report holds them: a trait the sound does not have is left out (a report is JSON). */
const roundTraits = (t: Traits): Partial<Traits> => ({ flutter: round(t.flutter, 2), wobble: round(t.wobble, 2), fall: round(t.fall, 1), ...(Number.isNaN(t.fallHigh) ? {} : { fallHigh: round(t.fallHigh, 1) }), hits: round(t.hits, 1), floor: round(t.floor, 1) });

/** Stretches of about 2.5 s that a note trial is judged in: a trial then costs a stretch, not the song. */
function spansOf(state: State): { from: number; to: number }[] {
  const count = Math.max(1, Math.round(state.heard.duration / 2.5));
  return Array.from({ length: count }, (_, i) => ({ from: (i * state.heard.duration) / count, to: ((i + 1) * state.heard.duration) / count }));
}

/** Why a found note may be no note. "harmonic": its pitch is a multiple of a lower note that starts with it or
 *  sounds through its start (the lower note's partial, risen). "split": its pitch sounds already (one note read
 *  twice). "drum": it starts on a drum's hit and has two partials at most. "weak": 10 dB under its part. */
type Doubt = "harmonic" | "split" | "drum" | "weak";

function doubts(working: Working): Map<HeardNote, Doubt> {
  const all = working.groups.flatMap((g) => g.notes);
  const hits = (working.drums?.part.notes ?? []).map((n) => n.t);
  const out = new Map<HeardNote, Doubt>();
  for (const group of working.groups) {
    if (group.fixed) continue;
    const levels = group.notes.map((n) => n.amp).sort((a, b) => a - b);
    const mid = levels[levels.length >> 1] ?? 0;
    for (const n of group.notes) {
      const lower = all.some((m) => {
        if (m === n || m.hz > n.hz * 0.97 || m.t > n.t + 0.06 || m.t + m.dur < n.t) return false;
        const multiple = Math.round(n.hz / m.hz);
        return multiple >= 2 && multiple <= 8 && Math.abs(n.hz / (multiple * m.hz) - 1) < 0.03;
      });
      if (lower) out.set(n, "harmonic");
      else if (all.some((m) => m !== n && Math.abs(m.pitch - n.pitch) < 0.5 && m.t < n.t - 0.08 && m.t + m.dur > n.t + 0.05)) out.set(n, "split");
      else if (hits.some((t) => Math.abs(t - n.t) < 0.04) && n.gained.filter((g) => g > 0).length <= 2) out.set(n, "drum");
      else if (group.notes.length >= 6 && n.amp < 0.32 * mid) out.set(n, "weak");
    }
  }
  return out;
}

/** The share of the energy at a note's harmonics that the found notes do not hold: what `rest` (the recording
 *  less the notes' render) has there, over that and what the notes' render has there, from 46 ms after the
 *  note's start for 0.25 s (a held note: its whole life). A note read in the rest must own its energy: where
 *  the found notes already hold most of it, what is left is their model's error, not a note. */
function ownShare(rest: Spectra, notes: Spectra, note: HeardNote): number {
  const first = Math.round(note.t / rest.dt) + 2;
  const last = Math.min(rest.mix.mag.length - 1, first + Math.round((note.from === "held" ? note.dur : Math.min(note.dur, 0.25)) / rest.dt));
  let own = 0, held = 0;
  for (let f = first; f <= last; f++) {
    for (let h = 1; h <= 8; h++) {
      if (note.gained[h - 1]! <= 0) continue;
      const hz = note.hz * h;
      const a = peakNear(hz < 180 ? rest.lowMix : rest.mix, f, hz, 35)?.amp ?? 0;
      const spec = hz < 180 ? notes.lowMix : notes.mix;
      const k = Math.round((hz * spec.fftSize) / spec.sampleRate);
      const m = spec.mag[f];
      const b = m ? Math.max(m[k - 1] ?? 0, m[k] ?? 0, m[k + 1] ?? 0) : 0;
      own += a * a;
      held += b * b;
    }
  }
  return own + held > 0 ? own / (own + held) : 0;
}

/** A proposed note as an event of a part whose instrument is fitted already: the part's tone for its pitch, at
 *  the level of the proposal against that tone's fundamental. */
function eventOf(built: Built, group: Group, note: HeardNote): NoteEvent | null {
  const fit = built.fitted[group.id];
  if (!fit) return null;
  const event = placed(fit, note);
  return { ...event, t: round(Math.max(0, note.t + group.shift), 4), pitch: event.pitch + (group.instrument?.transpose ?? 0) };
}

/** The room and the places read again for the parts as they play now (seat.ts), kept when the song is not
 *  farther with them than with the ones it has, by what chose them (build.ts `songScore`: the ear's distance). The places it has were read for other instruments, and an instrument was tuned in them:
 *  a piano tuned in a room and then put in none was at 0.53 for 0.45. */
function reseat(state: State, working: Working, now: Measured, steps: RefineStep[]): { working: Working; now: Measured } {
  const next = withSeats(state.heard, state.sides, working);
  const said = seatsSaid(next);
  if (said === null && !working.space) return { working, now };
  const tried = distanceOf(state, next);
  const kept = songScore(state.ear, tried.sound) <= songScore(state.ear, now.sound);
  steps.push({ step: "room", before: round(now.distance, 4), after: round(tried.distance, 4), kept, detail: said ?? "no room" });
  return kept ? { working: next, now: tried } : { working, now };
}

/** The instruments pass: each part matched to a real instrument in turn (`matchInstrument`). */
function instrumentsOf(state: State, start: Working, instruments: "nearest" | "presets"): { working: Working; steps: RefineStep[] } {
  let working = copy(start);
  let now = distanceOf(state, working);
  const steps: RefineStep[] = [];
  for (const id of working.groups.map((g) => g.id)) {
    const matched = matchInstrument(state, working, now, id, instruments);
    if (!matched) continue;
    steps.push(matched.step);
    working = matched.working;
    now = matched.now;
  }
  if (steps.some((x) => x.kept)) ({ working, now } = reseat(state, working, now, steps));
  return { working, steps };
}

/** One pass over a working state: every change that lowers the notes' distance is in the state returned. */
function pass(state: State, start: Working, instruments: "nearest" | "presets"): { working: Working; steps: RefineStep[] } {
  let working = copy(start);
  let now = distanceOf(state, working);
  const steps: RefineStep[] = [];
  const attempt = (step: RefineStep["step"], change: (next: Working) => string | null) => {
    const next = copy(working);
    const detail = change(next);
    if (detail === null || detail === "") return;
    const tried = distanceOf(state, next);
    const kept = tried.distance < now.distance;
    steps.push({ step, before: round(now.distance, 4), after: round(tried.distance, 4), kept, detail });
    if (kept) {
      working = next;
      now = tried;
    }
  };
  attempt("levels", (next) => levels(state, next, now.built));
  attempt("timing", (next) => timing(state, next, now.built));

  // What the notes leave of the recording (estimate and cancel): the notes that are read there are the ones
  // that the found notes covered. The comparison is nearer with any sound added where the recording has sound,
  // so a note read in the rest must also own its energy there (`ownShare`).
  const rest = hear(subtractPower(state.pcm, now.sound));
  const explained = spectraOf(now.sound);
  const sounding = () => working.groups.flatMap((g) => g.notes);
  // Held notes: a part of their own, kept when the notes' distance falls; else its stronger half.
  const held = proposeHeld(rest, state.heard.tuningHz, sounding());
  const owned = held.notes.filter((n) => ownShare(rest, explained, n) >= 0.5);
  for (const share of owned.length ? [1, 0.5] : []) {
    if (steps.some((s) => s.step === "held" && s.kept)) break;
    const some = owned.slice(0, Math.ceil(owned.length * share));
    attempt("held", (next) => {
      const had = next.groups.find((g) => g.id === "held");
      if (had) had.notes = [...had.notes, ...some].sort((a, b) => a.t - b.t || a.pitch - b.pitch);
      else next.groups.push({ id: "held", name: "held", notes: some.slice().sort((a, b) => a.t - b.t || a.pitch - b.pitch), attack: Math.max(0.05, held.attack), shift: 0, eq: [], gainDb: 0 });
      return `${some.length} notes`;
    });
  }

  // Note by note, a stretch at a time, on the instruments as they are fitted now (so a trial changes its
  // stretch alone): the doubtful notes are taken out when the stretch is not farther without them; the notes
  // hidden on another note's harmonics and the notes read in the rest are put in when the stretch is nearer
  // with them by more than a trial's noise.
  const frozen = now.built;
  const hits = (working.drums?.part.notes ?? []).map((n) => n.t);
  const centres = working.groups.filter((g) => g.notes.length > 0).map((g) => ({ id: g.id, pitch: g.notes.map((n) => n.pitch).sort((a, b) => a - b)[g.notes.length >> 1]! }));
  const nearest = (pitch: number) => centres.reduce((best, c) => (Math.abs(c.pitch - pitch) < Math.abs(best.pitch - pitch) ? c : best)).id;
  const hidden = proposeHidden(state.heard, state.music, working, frozen).map((h) => ({ group: h.group, note: h.note }));
  const again = centres.length === 0 ? [] : notesAtOnsets(rest)
    .filter((n) => !sounding().some((m) => Math.abs(m.t - n.t) < 0.08 && Math.abs(m.pitch - n.pitch) < 0.5))
    .map((n) => ({ ...n, within: rest }))
    .filter((n) => ownShare(rest, explained, n) >= 0.67)
    // What a drum's hit leaves is not a tone: at a hit, a note has four partials at least.
    .filter((n) => !(hits.some((t) => Math.abs(t - n.t) < 0.04) && n.gained.filter((g) => g > 0).length < 4))
    .sort((a, b) => b.amp - a.amp)
    .map((note) => ({ group: nearest(note.pitch), note }));
  const doubted = doubts(working);
  const removed = new Set<HeardNote>();
  const added: { group: string; note: HeardNote; event: NoteEvent }[] = [];
  const performanceWith = (out: ReadonlySet<HeardNote>, more: readonly { group: string; event: NoteEvent }[]): Performance => {
    const gone = new Set([...out].map((n) => frozen.events.get(n)));
    return { ...frozen.performance, parts: frozen.performance.parts.map((part) => ({ ...part, notes: [...(part.notes ?? []).filter((e) => !gone.has(e)), ...more.filter((m) => m.group === part.id).map((m) => m.event)] })) };
  };
  const counts: Record<string, [number, number]> = {};
  const count = (kind: string, kept: number, of: number) => {
    const c = (counts[kind] ??= [0, 0]);
    c[0] += kept;
    c[1] += of;
  };
  for (const span of spansOf(state)) {
    const to = Math.min(state.heard.duration, span.to + 0.5);
    const target = cut(state.pcm, span.from, to);
    const distance = (out: ReadonlySet<HeardNote>, more: readonly { group: string; event: NoteEvent }[]) => compare(target, playSpan(performanceWith(out, more), state.pcm, frozen.media, span.from, to), quick).distance;
    const inSpan = (n: { t: number }) => n.t >= span.from && n.t < span.to;
    let base = distance(removed, added);
    // All of a kind; when that is refused, one at a time (five at most).
    const each = <T,>(kind: string, items: T[], trial: (some: T[]) => boolean) => {
      if (items.length === 0) return;
      if (trial(items)) return count(kind, items.length, items.length);
      let kept = 0;
      if (items.length > 1) for (const item of items.slice(0, 5)) if (trial([item])) kept++;
      count(kind, kept, items.length);
    };
    for (const kind of ["harmonic", "split", "drum", "weak"] as const) {
      const some = [...doubted].filter(([n, k]) => k === kind && inSpan(n)).map(([n]) => n).sort((a, b) => a.amp - b.amp);
      each(kind, some, (out) => {
        const d = distance(new Set([...removed, ...out]), added);
        if (d > base + 5e-4) return false;
        for (const n of out) removed.add(n);
        base = d;
        return true;
      });
    }
    for (const [kind, proposals] of [["hidden", hidden], ["read again", again]] as const) {
      const some = proposals.filter((p) => inSpan(p.note)).flatMap((p) => {
        const group = working.groups.find((g) => g.id === p.group);
        const event = group && eventOf(frozen, group, p.note);
        return event ? [{ ...p, event }] : [];
      });
      each(kind, some, (more) => {
        const d = distance(removed, [...added, ...more]);
        if (d >= base - 2e-3 * more.length) return false;
        added.push(...more);
        base = d;
        return true;
      });
    }
  }
  const said = Object.entries(counts).filter(([, c]) => c[1] > 0).map(([kind, c]) => `${kind} ${c[0]} of ${c[1]}`).join(", ");
  if (removed.size + added.length > 0) {
    const next = copy(working);
    for (const g of next.groups) g.notes = g.notes.filter((n) => !removed.has(n));
    for (const { group, note } of added) next.groups.find((g) => g.id === group)?.notes.push(note);
    for (const g of next.groups) g.notes.sort((a, b) => a.t - b.t || a.pitch - b.pitch);
    next.groups = next.groups.filter((g) => g.notes.some((n) => n.from !== "harmony"));
    // The stretches were judged one at a time on the instruments as they were; the whole, fitted again, must
    // agree.
    const tried = distanceOf(state, next);
    const kept = tried.distance < now.distance;
    steps.push({ step: "notes", before: round(now.distance, 4), after: round(tried.distance, 4), kept, detail: said });
    if (kept) {
      working = next;
      now = tried;
    }
  } else if (said) steps.push({ step: "notes", before: round(now.distance, 4), after: round(now.distance, 4), kept: false, detail: said });

  // A part this pass made (the held notes) is given its instrument as the first pass gave the others theirs.
  for (const id of working.groups.filter((g) => !g.choice).map((g) => g.id)) {
    const matched = matchInstrument(state, working, now, id, instruments);
    if (!matched) continue;
    steps.push(matched.step);
    working = matched.working;
    now = matched.now;
  }
  // A part this pass made or gave another instrument is not in its place yet: the places are read again.
  if (steps.some((x) => x.kept && (x.step === "held" || x.step === "instrument"))) ({ working, now } = reseat(state, working, now, steps));
  // The comparison matches loudness, so no step above says the level of the whole: it is the one at which the
  // notes' partials read as the recording's do.
  const gap = levelGap(state.heard, now.sound, read(working));
  if (gap !== null && Math.abs(gap) >= 0.1) working.levelDb = round(working.levelDb + gap, 2);
  return { working, steps };
}

/** The reconstruction with its notes brought nearer to the recording, and the history of the passes. Stops
 *  when a pass lowers the notes' distance by less than the threshold, when a pass does not lower it (that pass
 *  is taken back), or at `maxPasses`. */
export function refine(reconstruction: Reconstruction, pcm: Pcm, options: RefineOptions = {}): Refined {
  const heard = hear(pcm);
  const state: State = { pcm, heard, sides: sidesOf(heard), music: musicOf(heard).music, ear: earTarget(pcm) };
  const entry = (r: Reconstruction, n: number, steps: RefineStep[], kept: boolean): RefinePass => ({
    pass: n,
    soundDistance: r.measures.soundDistance.total,
    notesOnlyDistance: r.measures.notesOnlyDistance,
    explained: r.measures.explained.overall,
    notes: r.score.filter((p) => p.role === "notes").reduce((s, p) => s + p.notes.length, 0),
    steps,
    kept,
  });
  const history: RefinePass[] = [entry(reconstruction, 0, [], true)];
  // Pass 1 gives each part its real instrument; the passes after it refine the notes on those instruments.
  // Every change of a "nearest" choice lowered the notes' distance; a "presets" choice is kept as asked.
  const instruments = options.instruments ?? reconstruction.options.instruments ?? "presets";
  const matched = instrumentsOf(state, reconstruction.working, instruments);
  let best = reconstruction;
  let passes = 0;
  if (matched.steps.length) {
    // Measured again even when no instrument changed: the report says what was tried.
    const changed = matched.steps.some((s) => s.kept);
    best = finish(pcm, heard, state.music, matched.working, reconstruction.options);
    history.push(entry(best, 1, matched.steps, changed));
    passes = changed ? 1 : 0;
  }
  const first = matched.steps.length ? 2 : 1;
  const given = best;
  const last = (options.maxPasses ?? 3) + first - 1;
  for (let n = first; n <= last; n++) {
    const { working, steps } = pass(state, best.working, instruments);
    if (!steps.some((s) => s.kept)) break;
    const next = finish(pcm, heard, state.music, working, best.options);
    const gain = best.measures.notesOnlyDistance - next.measures.notesOnlyDistance;
    // Both measures: the notes come nearer, and the whole render does not go farther.
    const kept = gain > 0 && next.measures.soundDistance.total <= given.measures.soundDistance.total + (options.soundTolerance ?? 0.04);
    history.push(entry(next, n, steps, kept));
    if (!kept) break;
    best = next;
    passes = n;
    if (gain < (options.threshold ?? 0.005)) break;
  }
  return { ...best, history, passes };
}
