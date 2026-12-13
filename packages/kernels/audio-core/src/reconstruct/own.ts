// A reconstruction played by the song's own instruments (harvest.ts; docs/music.md § the song's own instruments).
// After `refine` every part has an instrument of the library. Here the notes of each stem are grouped by how they
// sound, each group's cleanest notes are cut from the stem as a sample set, and each part plays the set of its
// notes' group: a part whose notes are two instruments becomes two parts. A set is then brought to the part's level
// and tuned as a library set is (its brightness, how it rises, falls and rings, how its loudness follows the
// stroke), against the part's own sound, and the whole mix may take the tuning back.
//
// The song's instrument is kept whatever the distances say: they are reported beside the library instrument's, on
// the same notes, and a listener judges (owner, 2026-11-14).
import type { InstrumentSpec, NoteEvent, Pcm } from "../performance";
import { compare } from "../analysis/compare";
import { round } from "../analysis/common";
import { render } from "../render";
import { sampleSets, zoneKey } from "../instruments/sampled";
import type { SampleSet } from "../instruments/sampled/types";
import { instrumentName, ownSound, type Group, type Working } from "./build";
import { earDistance, earTarget } from "./ear";
import { songInstruments, type FillMeasure, type Harvested, type LibrarySet, type Profile, type SongNote } from "./harvest";
import { hear } from "./hear";
import { finish } from "./index";
import { CHORDS_SHARE, chordShare, oneVoice, ringOf, SAMPLED, sustains } from "./match";
import { energyOf, play, quick } from "./measure";
import { musicOf } from "./music";
import type { HeardNote } from "./notes";
import { copy, distanceOf, levels, tuneOn, type Refined, type State } from "./refine";
import { sidesOf } from "./space";
import { traitDistance, traitsOf } from "./traits";

export interface OwnOptions {
  /** The folder of the sets' files, a ref from the song's file: a set's files are in `<folder>/<set>`. Default
   *  "instruments". */
  folder?: string;
  /** Where the sounds are from, said in each set. */
  source?: string;
  /** The most instruments of the stem that holds the parts over the bass (or of a recording with no stems).
   *  Default 3. */
  most?: number;
}

/** One instrument of the song, as a report holds it. */
export interface OwnInstrument {
  name: string;
  /** "bass", "other", or "mix" for a recording that was not separated. */
  stem: string;
  holds: boolean;
  notes: number;
  /** The parts that play it. */
  parts: string[];
  profile: Profile;
  harvested: Harvested[];
  /** How clean its harvested notes are (harvest.ts `clean`), and how many of its notes passed. */
  clean: { middle: number; best: number; passed: number; of: number; mispitched: number };
  nearest?: { set: string; family: string; distance: number; others: { set: string; distance: number }[] };
  filled: { file: string; pitch: number; from: string }[];
  measure: FillMeasure;
}

/** One part on the song's instrument, against the library instrument it had, each alone in its place and held to
 *  the part's own sound (its stem less the other parts): the comparison's distance and the traits' distance. */
export interface OwnPart {
  name: string;
  /** The part it was split from, when its notes were two instruments. */
  from?: string;
  instrument: string;
  notes: number;
  library: { instrument: string; distance: number | null; traits: number | null };
  own: { distance: number | null; traits: number | null };
  /** dB of the part on the song's instrument over the part on the library's, each alone in its place: the two are
   *  one level by their notes' energy before the level is fitted again, and a tuning keeps the energy. */
  levelDb: number;
  tuned: Record<string, number>;
  /** False: the whole mix took the tuning back. */
  tuningKept?: boolean;
}

export interface OwnReport {
  instruments: OwnInstrument[];
  parts: OwnPart[];
  /** Each stem's notes, how many groups were tried and what each measured. */
  stems: { stem: string; notes: number; groups: number; tried: { groups: number; silhouette: number; smallest: number; apart: number }[]; cleanMiddle: number }[];
  /** The notes alone against the recording, with the library's instruments and with the song's: the comparison's
   *  distance and the ear's. */
  notes: { library: { distance: number; ear: number }; own: { distance: number; ear: number } };
}

/** What a working state keeps of the song's own instruments: the sets, their recordings (also among
 *  `Working.samples`, under the same keys), the report, and the parts as they were on the library's instruments. */
export interface Own {
  sets: SampleSet[];
  files: Record<string, Pcm>;
  report: OwnReport;
  library: Working;
}

/** The library's melodic sets whose recordings are among `samples`. */
function libraryOf(samples: Readonly<Record<string, Pcm>> | undefined): LibrarySet[] {
  if (!samples) return [];
  return sampleSets()
    .filter((set) => set.role === "melodic" && set.zones.some((z) => samples[zoneKey(set, z)]))
    .map((set) => ({ set, sound: (zone) => samples[zoneKey(set, zone)] }));
}

const db = (ratio: number) => 10 * Math.log10(Math.max(ratio, 1e-12));

/** The reconstruction with each part on an instrument made from the song's own notes. Its working state holds
 *  the sets and their recordings (`working.own`); `media` does not (they are files of their own). A reconstruction
 *  whose parts have no library instrument (`instruments: "nearest"` kept the fitted partials) keeps those parts. */
export function withSongInstruments(refined: Refined, pcm: Pcm, options: OwnOptions = {}): Refined {
  const heard = hear(pcm);
  const state: State = { pcm, heard, sides: sidesOf(heard), music: musicOf(heard).music, ear: earTarget(pcm) };
  const start = copy(refined.working);
  const library = libraryOf(start.samples);
  // A part that was read in what the notes leave of the recording (a held note with no start, held.ts) is of the
  // rest stem where the recording was separated: its notes are cut from that stem, among the stem's other notes.
  const stemOf = (g: Group) => g.stem ?? (start.stems?.other ? "other" : "mix");
  const eligible = (g: Group) => !g.fixed && g.notes.length > 0 && !!g.instrument;
  const sets: SampleSet[] = [];
  const files: Record<string, Pcm> = {};
  const instruments: OwnInstrument[] = [];
  const stems: OwnReport["stems"] = [];
  // The group of notes each note is in: the set it will play.
  const setOf = new Map<HeardNote, SampleSet>();
  for (const stem of [...new Set(start.groups.filter(eligible).map(stemOf))]) {
    const groups = start.groups.filter((g) => eligible(g) && stemOf(g) === stem);
    const flat = groups.flatMap((g) => g.notes.map((n) => ({ g, n })));
    const holds = new Map(groups.map((g) => [g, sustains(g.instrument!.spec!, Math.round(g.notes[g.notes.length >> 1]!.pitch) + (g.instrument!.transpose ?? 0))]));
    const notes: SongNote[] = flat.map(({ g, n }) => ({ t: Math.max(0, n.t + g.shift), dur: n.dur, pitch: n.pitch, hz: n.hz, stretch: n.stretch, part: g.id, held: holds.get(g)! }));
    const sound = stem === "mix" ? pcm : (start.stems?.[stem as "bass" | "other"] ?? pcm);
    // A stem that plays chords is not filled from an instrument that sounds one note at a time (match.ts: a
    // trumpet's recordings came nearest to a ballad's piano and strings).
    const chords = chordShare(notes) >= CHORDS_SHARE;
    const made = songInstruments(sound, notes, {
      ...(sound !== pcm ? { mix: pcm } : {}),
      // A bass line is filled from a bass (a choir's low note came nearest to a held bass's profile).
      library: stem === "bass" ? library.filter((lib) => lib.set.family === "bass") : chords ? library.filter((lib) => !oneVoice(`${SAMPLED}${lib.set.name}`)) : library,
      // A bass stem is one line, and one instrument.
      most: stem === "bass" ? 1 : (options.most ?? 3),
      name: stem === "mix" ? "song" : stem === "other" ? "rest" : stem,
      ...(options.folder !== undefined ? { folder: options.folder } : {}),
      ...(options.source !== undefined ? { source: options.source } : {}),
    });
    const cleans = made.readings.map((r) => r.clean).sort((a, b) => a - b);
    stems.push({ stem, notes: notes.length, groups: made.instruments.length, tried: made.grouping.tried, cleanMiddle: cleans.length ? cleans[cleans.length >> 1]! : 0 });
    for (const inst of made.instruments) {
      sets.push(inst.set);
      for (const zone of inst.set.zones) files[zoneKey(inst.set, zone)] = inst.files[zone.file]!;
      for (const i of inst.notes) setOf.set(flat[i]!.n, inst.set);
      instruments.push({ name: inst.name, stem, holds: inst.profile.holds, notes: inst.notes.length, parts: [], profile: inst.profile, harvested: inst.harvested, clean: inst.clean, ...(inst.nearest ? { nearest: inst.nearest } : {}), filled: inst.filled, measure: inst.measure });
    }
  }
  if (sets.length === 0) return refined;

  // Each part by the instruments of its notes. An instrument with under three of a part's notes, or under a tenth
  // of them, is a few misread notes: they stay with the part's main instrument.
  const taken = new Set(start.groups.map((g) => g.id));
  const split: { group: Group; set: SampleSet; from?: string }[] = [];
  const groups: Group[] = [];
  for (const g of start.groups) {
    if (!eligible(g) || !g.notes.some((n) => setOf.has(n))) {
      groups.push(g);
      continue;
    }
    const counts = new Map<SampleSet, number>();
    for (const n of g.notes) if (setOf.has(n)) counts.set(setOf.get(n)!, (counts.get(setOf.get(n)!) ?? 0) + 1);
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    // A part with half of its notes found with no start (held.ts: a pad, a bowed swell) holds its notes: it keeps its
    // instrument where the group of its notes is one whose notes die away.
    const foundHeld = g.notes.filter((n) => n.from === "held").length >= g.notes.length / 2;
    const kept = ranked.filter(([set, count], i) => (i === 0 || count >= Math.max(3, 0.1 * g.notes.length)) && !(foundHeld && !set.held)).map(([set]) => set);
    if (kept.length === 0) {
      groups.push(g);
      continue;
    }
    kept.forEach((set, i) => {
      let id = g.id;
      if (i > 0) for (let n = 2; taken.has(id); n++) id = `${g.id}-${n}`;
      taken.add(id);
      const own = g.notes.filter((n) => (kept.includes(setOf.get(n)!) ? setOf.get(n) === set : i === 0));
      const part: Group = { ...g, id, name: i === 0 ? g.name : id, notes: own };
      groups.push(part);
      split.push({ group: part, set, ...(i > 0 ? { from: g.name } : {}) });
    });
  }
  const seats = start.space ? { ...start.space.seats } : null;
  if (seats) for (const { group, from } of split) if (from !== undefined) {
    const parent = start.groups.find((g) => g.name === from);
    if (parent && seats[parent.id]) seats[group.id] = seats[parent.id]!;
  }
  // The parts as they are split, still on the library's instruments: what the song's instruments are held against.
  const before: Working = { ...start, groups, ...(start.space && seats ? { space: { ...start.space, seats } } : {}), samples: { ...start.samples, ...files } };
  let working = copy(before);
  let now = distanceOf(state, working);
  const libraryNotes = { distance: round(now.distance, 4), ear: round(earDistance(state.ear, now.sound, quick).distance, 3) };
  const sr = heard.sampleRate, duration = heard.duration;
  const alone = (instrument: InstrumentSpec, notes: readonly NoteEvent[]) =>
    energyOf(render({ duration, tuningHz: now.built.performance.tuningHz, parts: [{ id: "a", instrument, notes: [...notes] }] }, { sampleRate: sr, media: now.built.media, to: duration }));
  // A part alone in its place, held to its own sound.
  const inPlace = (at: typeof now, id: string, own: Pcm | null): { distance: number | null; traits: number | null; energy: number } => {
    const one = { ...at.built.performance, parts: at.built.performance.parts.filter((p) => p.id === id) };
    if (!one.parts.length) return { distance: null, traits: null, energy: 0 };
    const sound = play(one, own ?? pcm, at.built.media);
    if (!own) return { distance: null, traits: null, energy: energyOf(sound) };
    return { distance: round(compare(own, sound, quick).distance, 4), traits: round(traitDistance(traitsOf(own), traitsOf(sound)).distance, 3), energy: energyOf(sound) };
  };
  const parts: OwnPart[] = [];
  for (const { group, set, from } of split) {
    const id = group.id;
    const target = working.groups.find((g) => g.id === id)!;
    const had = target.instrument!;
    const part = now.built.performance.parts.find((p) => p.id === id);
    if (!part?.notes?.length) continue;
    const ownPcm = ownSound(state.pcm, working, now.built, id);
    const libraryRead = inPlace(now, id, ownPcm);
    // The set at the level the library's instrument had on these notes.
    const spec: InstrumentSpec = { kind: "sampled", set };
    const sounding = part.notes.map(({ params: _tone, ampCurve: _level, timbreCurve: _colour, ...n }) => ({ ...n, pitch: n.pitch - (had.transpose ?? 0) }));
    const was = alone(part.instrument!, part.notes), is = alone(spec, sounding);
    if (!(was > 0) || !(is > 0)) continue;
    const put = (from: Working, instrument: InstrumentSpec, gainDb: number): Working => {
      const next = copy(from);
      const g = next.groups.find((x) => x.id === id)!;
      g.instrument = { spec: instrument, gainDb };
      // The library instrument's spectrum correction was its own.
      g.eq = [];
      return next;
    };
    let next = put(working, spec, round(had.gainDb + db(was / is), 2));
    let at = distanceOf(state, next);
    const levelled = copy(next);
    levels(state, levelled, at.built, id);
    const again = distanceOf(state, levelled);
    if (again.distance < at.distance) {
      next = levelled;
      at = again;
    }
    // Tuned against the part's own sound across its notes; the whole mix takes the tuning back when it is farther.
    let tuned: Record<string, number> = {};
    let tuningKept: boolean | undefined;
    if (ownPcm) {
      const lowest = Math.min(...sounding.map((n) => n.pitch)), longest = Math.max(0, ...sounding.map((n) => n.dur));
      const base = ringOf(spec, lowest);
      const measure = (values: Record<string, number>) => {
        const one = { ...at.built.performance, parts: at.built.performance.parts.filter((p) => p.id === id).map((p) => ({ ...p, instrument: { ...spec, ...values } })) };
        return compare(ownPcm, play(one, ownPcm, at.built.media), quick).distance;
      };
      const found = tuneOn(spec, {}, measure, (values) => ringOf({ ...spec, ...values }, lowest) <= Math.max(base, longest + 1) + 0.05);
      if (Object.keys(found.values).length && found.after < found.before) {
        const g = next.groups.find((x) => x.id === id)!;
        // The tuned set at the energy the set had on these notes. The comparison brings two sounds to one loudness,
        // so it does not hold a field that makes every note louder (how loudness follows the stroke: at 0.32 for
        // 1.4, a ballad's middle part came out 12 dB over the level it was fitted to, 2026-11-14).
        const tunedEnergy = alone({ ...spec, ...found.values }, sounding);
        const withTuning = put(next, { ...spec, ...found.values }, round(g.instrument!.gainDb + (tunedEnergy > 0 ? db(is / tunedEnergy) : 0), 2));
        withTuning.groups.find((x) => x.id === id)!.eq = g.eq;
        const there = distanceOf(state, withTuning);
        tuningKept = there.distance <= at.distance + 0.002;
        if (tuningKept) {
          tuned = found.values;
          next = withTuning;
          at = there;
        }
      }
    }
    const kept = next.groups.find((g) => g.id === id)!;
    if (kept.choice) kept.choice = { ...kept.choice, kept: instrumentName(kept.instrument!.spec), family: set.family, tuned, why: `the song's own instrument ${set.name}, made from the notes of its stem (${set.title}), played as asked: the library's ${instrumentName(had.spec)} read ${libraryRead.distance ?? "-"} from the part's own sound` };
    working = next;
    now = at;
    const ownRead = inPlace(now, id, ownSound(state.pcm, working, now.built, id));
    const { energy: libraryEnergy, ...libraryMeasures } = libraryRead, { energy: ownEnergy, ...ownMeasures } = ownRead;
    parts.push({ name: group.name, ...(from !== undefined ? { from } : {}), instrument: set.name, notes: group.notes.length, library: { instrument: instrumentName(had.spec), ...libraryMeasures }, own: ownMeasures, levelDb: libraryEnergy > 0 && ownEnergy > 0 ? round(db(ownEnergy / libraryEnergy), 1) : 0, tuned, ...(tuningKept !== undefined ? { tuningKept } : {}) });
    instruments.find((i) => i.name === set.name)?.parts.push(group.name);
  }
  if (parts.length === 0) return refined;
  // The room and each part's place stay as they were read: a place is the part's own (its width and its distance
  // in its stem), and a set's recordings are one channel, as a library instrument's voice. (Read again for the
  // song's instruments, a ballad lost its room and every place: the judge of a room is the whole mix's ear's
  // distance, which moves by more between two instruments than between two rooms.)
  // An instrument that no part plays in the end (its notes were too few in every part) is not written.
  const played = new Set(parts.map((p) => p.instrument));
  for (const set of sets.filter((x) => !played.has(x.name))) for (const zone of set.zones) delete files[zoneKey(set, zone)];
  sets.splice(0, sets.length, ...sets.filter((x) => played.has(x.name)));
  instruments.splice(0, instruments.length, ...instruments.filter((x) => played.has(x.name)));
  const report: OwnReport = { instruments, parts, stems, notes: { library: libraryNotes, own: { distance: round(now.distance, 4), ear: round(earDistance(state.ear, now.sound, quick).distance, 3) } } };
  const own: Own = { sets, files, report, library: before };
  const done = finish(pcm, heard, state.music, { ...working, own }, refined.options);
  return { ...done, history: refined.history, passes: refined.passes };
}
