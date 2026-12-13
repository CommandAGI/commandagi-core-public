// Reconstruction: a recording written as a performance. `reconstruct` finds the music facts, the notes, their
// parts, an `additive` instrument for each part, the drum voices with the kit nearest to them, the room and the
// residual; `refine` then renders, compares and refits (analysis by synthesis), and matches each part to the
// nearest real instrument of the library (match.ts). docs/music.md § reconstruction says the method.
import "../instruments/index";
import "../effects/index";
import type { Pcm, Performance } from "../performance";
import { median } from "../analysis/common";
import { render } from "../render";
import { timbreOf, partials } from "../analysis/partials";
import { build, reportOf, scoreOf, withResidual, withSeats, type Group, type Report, type ScorePart, type Working } from "./build";
import { findDrums, fitDrums, soundOf, type DrumVoices } from "./drums";
import { splitByFall } from "./falls";
import { levelGap, voiceOf } from "./fit";
import { hear, type Heard } from "./hear";
import { measure, play, quick, type Measures } from "./measure";
import { musicOf, type MusicFacts } from "./music";
import { notesAtOnsets, type HeardNote } from "./notes";
import { roomOf, sidesOf } from "./space";
import { inLine, voiceOf as lineOf, type Voice } from "./voice";

export interface ReconstructOptions {
  /** "full" (default): the residual parts make the whole render close to the recording. "none": the notes
   *  alone, so a caller hears what the music explains. */
  residual?: "full" | "none";
  /** The most note parts. Default 5. */
  maxParts?: number;
  /** How a part's instrument is chosen (match.ts). "presets" (default): the preset of the library nearest to the
   *  part always, so every part is played by a real instrument and the drums by a kit. "nearest": that preset
   *  where it is nearer to the recording than the partials fitted to the part; else those partials. */
  instruments?: "nearest" | "presets";
  /** "falls": a part of the rest stem that holds notes that fall and notes that are held is split in two, each
   *  half played by an instrument that does the same (falls.ts). Default "none": on the owner's four songs the
   *  split rebuilds measured no nearer (docs/music.md § a part split by how its notes fall), and no one has
   *  listened to them yet. */
  split?: "none" | "falls";
  /** The recording's stems by a trained model (separation/model.ts, Spleeter's four U-Nets), each the length of the
   *  recording: the drum hits are read and the kit is chosen in `drums`, the bass's notes are read in `bass` and the
   *  other parts' in `other`, each part's tone is fitted where its notes were read, and a part's instrument is tuned
   *  against its own stem (refine.ts). Absent: everything is read in the recording. */
  stems?: Stems;
  /** The recordings of the kernel's sample sets that the place has (instruments/sampled.ts), each under its address
   *  (`sampleKey`). With them a part may be played by a sampled instrument, and the drums by a sampled kit: the
   *  instrument rule holds them to the part beside the presets. Absent: the presets alone. */
  samples?: Readonly<Record<string, Pcm>>;
}

/** The stems a reconstruction reads its parts in. */
export interface Stems {
  drums?: Pcm;
  bass?: Pcm;
  other?: Pcm;
}

export interface Reconstruction {
  /** The recording as a performance: the note parts, the drum part, the residual parts, the room. */
  performance: Performance;
  /** The recorded sounds the performance plays (drum hits, the residual's transients): pass it to `render`, with
   *  the sample sets' recordings (`ReconstructOptions.samples`) where a part plays a sampled instrument. */
  media?: Record<string, Pcm>;
  measures: Measures;
  /** One screen of JSON for an agent. */
  report: Report;
  /** The note parts with every note's bar and beat: what a song in bars is written from. */
  score: ScorePart[];
  /** What `refine` goes on from. Not JSON. */
  working: Working;
  options: Settled;
}

/** The options a reconstruction keeps (the stems are in its working state). */
export type Settled = Required<Omit<ReconstructOptions, "stems" | "samples">>;

const NAMES = ["bass", "low", "middle", "high"];
const nameOf = (pitches: number[]) => NAMES[Math.max(0, Math.min(3, Math.floor((median(pitches) - 36) / 12)))]!;

/** The found notes sorted into parts by timbre: k-means (Lloyd, 1982) from farthest-first seeds on what each
 *  note gained at its onset in its first eight harmonics, how fast it falls, how much of it is left after a
 *  quarter of a second, and its register; the number of parts is the one with the best mean silhouette
 *  (Rousseeuw, 1987), and one part when no split reaches 0.4. */
function groupNotes(heard: Heard, notes: HeardNote[], maxParts: number, used = new Map<string, number>(), stem?: Group["stem"], split: Settled["split"] = "none"): { groups: Group[]; strays: number } {
  if (notes.length === 0) return { groups: [], strays: 0 };
  const model = partials(heard.mono, { onsets: heard.onsets });
  const frames = Math.round(0.25 / heard.dt);
  const features = notes.map((n) => {
    const v = voiceOf(heard, n);
    const top = Math.max(...n.gained, 1e-12);
    const shape = Array.from(n.gained.subarray(0, 8), (g) => Math.max(-40, 20 * Math.log10(Math.max(g, 1e-12) / top)) / 80);
    let peak = 0;
    for (let j = 1; j < v.amps[0]!.length; j++) if (v.amps[0]![j]! > v.amps[0]![peak]!) peak = j;
    const later = v.amps[0]![Math.min(v.amps[0]!.length - 1, peak + frames)]!;
    const held = v.amps[0]![peak]! > 0 ? Math.min(1, later / v.amps[0]![peak]!) : 0;
    return [...shape, v.amps[0]!.length > peak + frames ? held : 0, Math.min(1, n.dur), (n.pitch - 60) / 18];
  });
  const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]!) ** 2, 0));
  const cluster = (k: number): number[] => {
    const centres = [features[0]!.slice()];
    while (centres.length < k) centres.push(features.reduce((far, f) => (Math.min(...centres.map((c) => dist(f, c))) > Math.min(...centres.map((c) => dist(far, c))) ? f : far)).slice());
    let assign = features.map(() => 0);
    for (let round = 0; round < 30; round++) {
      assign = features.map((f) => centres.reduce((best, c, i) => (dist(f, c) < dist(f, centres[best]!) ? i : best), 0));
      centres.forEach((_, c) => {
        const members = features.filter((_, i) => assign[i] === c);
        if (members.length) centres[c] = members[0]!.map((_, d) => members.reduce((s, m) => s + m[d]!, 0) / members.length);
      });
    }
    return assign;
  };
  const silhouette = (assign: number[], k: number) => {
    let total = 0;
    features.forEach((f, i) => {
      const sums = new Array<number>(k).fill(0), counts = new Array<number>(k).fill(0);
      features.forEach((g, j) => {
        if (i === j) return;
        sums[assign[j]!] = sums[assign[j]!]! + dist(f, g);
        counts[assign[j]!] = counts[assign[j]!]! + 1;
      });
      const own = counts[assign[i]!]! > 0 ? sums[assign[i]!]! / counts[assign[i]!]! : 0;
      const other = Math.min(...sums.map((s, c) => (c !== assign[i] && counts[c]! > 0 ? s / counts[c]! : Infinity)));
      if (Number.isFinite(other)) total += (other - own) / Math.max(other, own, 1e-12);
    });
    return total / features.length;
  };
  let assign = features.map(() => 0), parts = 1, best = 0.4;
  for (let k = 2; k <= Math.min(maxParts, notes.length - 1); k++) {
    const tried = cluster(k);
    // A part of one or two notes is a mismeasured note, not an instrument.
    if (Array.from({ length: k }, (_, c) => tried.filter((a) => a === c).length).some((n) => n < Math.max(3, 0.06 * notes.length))) continue;
    const score = silhouette(tried, k);
    if (score > best) {
      best = score;
      assign = tried;
      parts = k;
    }
  }
  const centre = (s: { notes: HeardNote[] }) => (s.notes.length ? median(s.notes.map((n) => n.pitch)) : 60);
  const sets = Array.from({ length: parts }, (_, c) => {
    const own = notes.filter((_, i) => assign[i] === c);
    return { notes: own, attack: timbreOf(own.map((n) => ({ t: n.t, dur: n.dur, pitch: n.pitch, vel: 0.8, levelDb: 0 })), model, { tuningHz: heard.tuningHz }).attack || 0.05 };
  });
  // A note 12 dB under its part's median level is a stray partial that passed for a note.
  let strays = 0;
  for (const s of sets) {
    if (s.notes.length < 6) continue;
    const mid = median(s.notes.map((n) => n.amp));
    const kept = s.notes.filter((n) => n.amp >= 0.25 * mid);
    strays += s.notes.length - kept.length;
    s.notes = kept;
  }
  // Where asked (`split: "falls"`), a part of the rest stem that holds notes that fall and notes that are held is
  // two instruments (falls.ts): a piano's chords over held strings. Only there: a bass stem is one line, and with
  // no stems the parts are told apart by their timbre alone (a flute's harmonics speak late and are read as notes
  // of their own: split by their falls, one flute was three parts, a viola's among them).
  const attackOf = (own: HeardNote[]) => timbreOf(own.map((n) => ({ t: n.t, dur: n.dur, pitch: n.pitch, vel: 0.8, levelDb: 0 })), model, { tuningHz: heard.tuningHz }).attack || 0.05;
  let room = split === "falls" && stem === "other" ? maxParts - sets.filter((s) => s.notes.length > 0).length : 0;
  const byFall = sets.flatMap((s) => {
    const two = room > 0 ? splitByFall(heard, s.notes) : null;
    if (!two) return [s];
    room--;
    return [{ notes: two.struck, attack: attackOf(two.struck), falls: "struck" as const }, { notes: two.held, attack: attackOf(two.held), falls: "held" as const }];
  });
  const order: { notes: HeardNote[]; attack: number; falls?: "struck" | "held" }[] = byFall.filter((s) => s.notes.length > 0).sort((a, b) => centre(a) - centre(b));
  const groups = order.map((s) => {
    const base = stem === "bass" ? "bass" : nameOf(s.notes.map((n) => n.pitch));
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const id = count > 1 ? `${base}-${count}` : base;
    return { id, name: id, notes: s.notes.sort((a, b) => a.t - b.t || a.pitch - b.pitch), attack: s.attack, shift: 0, eq: [], gainDb: 0, ...(stem ? { stem } : {}), ...(s.falls ? { falls: s.falls } : {}) } satisfies Group;
  });
  return { groups, strays };
}

/** The leading line as a part, at the level at which its partials read as the recording's do. */
function lineGroup(heard: Heard, line: Voice): Group {
  const group: Group = { id: line.name, name: line.name, notes: line.heard, attack: 0.03, shift: 0, eq: [], gainDb: 0, fixed: { instrument: line.instrument, notes: line.notes } };
  const built = build(heard, null, { groups: [group], drums: null, room: null, space: null, levelDb: 0, strays: 0 });
  group.gainDb = +(levelGap(heard, play(built.performance, heard.pcm, built.media), line.heard) ?? 0).toFixed(2);
  return group;
}

/** A drum's own tone is no note. A kick or a tom sounds one pitch at every stroke: a pitch under 130 Hz that
 *  is read three times at least, each time short (under 0.4 s) and as one partial (no third or fourth harmonic,
 *  a second under half of the first), is a drum's head. A bass has harmonics, or holds its notes. (A sub-bass
 *  of one sine that plays one short pitch is read as a drum by this rule, and goes to the residual.) */
function drumTones(notes: HeardNote[]): HeardNote[] {
  const thump = (n: HeardNote) => n.hz < 130 && n.dur < 0.4 && n.gained[1]! <= 0.5 * n.gained[0]! && n.gained.subarray(2, 4).every((g) => g <= 0.1 * n.gained[0]!);
  const out = new Set<HeardNote>();
  for (const pitch of new Set(notes.filter(thump).map((n) => Math.round(n.pitch)))) {
    const same = notes.filter((n) => Math.abs(n.pitch - pitch) <= 0.6);
    if (same.length >= 3 && same.every(thump)) for (const n of same) out.add(n);
  }
  return notes.filter((n) => !out.has(n));
}

/** A bass stem plays one line in a bass's register. Of the notes that start together (within 60 ms), a higher one
 *  that a lower one is as loud as is a partial of it that the harmonic series did not explain (a string's partials
 *  stretch; a pluck's noise), and a note over G4 (MIDI 67, the top of a bass guitar's neck) is no bass note. Measured
 *  on the band's electric bass rendered alone: 51 notes read for its 16, 35 of them from MIDI 53 to 102 at the
 *  bass's onsets. */
const BASS_TOP = 67;
function lowestAtOnset(notes: HeardNote[]): HeardNote[] {
  return notes.filter((n) => n.pitch <= BASS_TOP + 0.5 && !notes.some((m) => m !== n && m.pitch < n.pitch - 0.5 && Math.abs(m.t - n.t) < 0.06 && m.amp >= n.amp));
}

/** A part whose render holds under a two-hundredth of the recording's energy (23 dB under it) is not heard as
 *  a part: its notes are noise that passed for notes (the breath of a quiet flute, a floor that a gain brought
 *  up). They are counted as strays. The loudest part always stays. */
function quietParts(heard: Heard, groups: Group[], strays: number): { groups: Group[]; strays: number } {
  if (groups.length < 2) return { groups, strays };
  const built = build(heard, null, { groups, drums: null, room: null, space: null, levelDb: 0, strays: 0 });
  const stems = render(built.performance, { sampleRate: heard.sampleRate, media: built.media, to: heard.duration, stems: true }).stems ?? {};
  const energy = (pcm: Pcm) => pcm.channels.reduce((sum, c) => sum + c.reduce((x, v) => x + v * v, 0), 0) / pcm.channels.length;
  const whole = energy(heard.mono);
  const shares = groups.map((g) => (stems[g.id] ? energy(stems[g.id]!) / Math.max(whole, 1e-12) : 0));
  const loudest = Math.max(...shares);
  const kept = groups.filter((_, i) => shares[i]! >= 0.005 || shares[i] === loudest);
  return { groups: kept, strays: strays + groups.filter((g) => !kept.includes(g)).reduce((sum, g) => sum + g.notes.length, 0) };
}

/** A drum voice whose hits sit on one part's notes (four in five of them, on a quarter of the notes at least)
 *  and are weak beside those notes (under half their level: a drum on the beat is not) is that part's attack
 *  (a pick, a hammer, a tongue): it becomes the transient that the part's notes start with, and its hits are
 *  no drum's. Under four hits left: no drums. */
function attacks(found: DrumVoices, groups: Group[]): DrumVoices | null {
  for (let v = 0; v < found.voices; v++) {
    const hits = found.hits.filter((h) => h.voice === v);
    if (hits.length === 0) continue;
    for (const group of groups) {
      if (group.attackSound || group.fixed || group.notes.length < 3) continue;
      const pairs = group.notes.map((n) => ({ note: n, hit: hits.find((h) => Math.abs(h.t - n.t) < 0.04) })).filter((p) => p.hit);
      if (pairs.length < 0.8 * hits.length || pairs.length < 0.25 * group.notes.length || median(pairs.map((p) => p.hit!.level / p.note.amp)) > 0.5) continue;
      const { sound, level } = soundOf(found, v);
      const top = Math.max(...group.notes.map((n) => n.amp));
      // A note at full level starts with the transient at the level its hits have against the notes' level.
      const gain = median(pairs.map((p) => p.hit!.level / level / (p.note.amp / top)));
      group.attackSound = { key: `${group.id}:attack`, sound: { sampleRate: found.percussive.sampleRate, channels: [sound] }, gainDb: +(20 * Math.log10(gain)).toFixed(2) };
      found = { ...found, hits: found.hits.filter((h) => h.voice !== v) };
      break;
    }
  }
  return found.hits.length >= 4 ? found : null;
}

/** The measures and the report of a working state, with or without the residual parts. */
export function finish(pcm: Pcm, heard: Heard, music: MusicFacts, working: Working, options: Settled): Reconstruction {
  const sides = sidesOf(heard);
  let built = build(heard, sides, working);
  if (options.residual === "full") built = withResidual(heard, built, play(built.performance, pcm, built.media));
  const measured = measure(pcm, built.performance, built.media, music.sections, { table: true });
  const report = reportOf(heard, music, working, built, measured.measures, measured.comparison.table.slice(0, 8), measured.notes);
  // The sample sets' recordings are the library's, read by their addresses: they are not the reconstruction's own.
  const own = Object.fromEntries(Object.entries(built.media).filter(([key]) => !working.samples || !(key in working.samples)));
  return {
    performance: built.performance,
    ...(Object.keys(own).length ? { media: own } : {}),
    measures: measured.measures,
    report,
    score: scoreOf(built.performance, music),
    working,
    options,
  };
}

/** The reconstruction with its note parts and its drum part under other ids, its residual made again against
 *  them and its measures taken again. A part's noise and variation (a bow's, a breath's, a kit's stroke) are drawn
 *  from its id (render.ts), so a song that names its parts otherwise plays other samples than the ones the
 *  residual was made against, and is farther from the recording than the reconstruction measured. */
export function withPartIds(r: Reconstruction, pcm: Pcm, idOf: (id: string) => string): Reconstruction {
  const heard = hear(pcm);
  const working: Working = {
    ...r.working,
    groups: r.working.groups.map((g) => ({ ...g, id: idOf(g.id) })),
    drums: r.working.drums && { ...r.working.drums, part: { ...r.working.drums.part, id: idOf(r.working.drums.part.id) } },
    space: r.working.space && { ...r.working.space, seats: Object.fromEntries(Object.entries(r.working.space.seats).map(([id, seat]) => [idOf(id), seat])) },
  };
  return finish(pcm, heard, musicOf(heard).music, working, r.options);
}

/** A recording as a performance, with its two measures and a report. Deterministic: the same samples give the
 *  same reconstruction. */
export function reconstruct(pcm: Pcm, options: ReconstructOptions = {}): Reconstruction {
  const settled: Settled = { residual: options.residual ?? "full", maxParts: options.maxParts ?? 5, instruments: options.instruments ?? "presets", split: options.split ?? "none" };
  const heard = hear(pcm);
  const { music } = musicOf(heard);
  const stems = options.stems;
  // The drums are read in the drum stem where there is one: the other parts' onsets are not hits there.
  const drumsHeard = stems?.drums ? hear(stems.drums) : heard;
  const drums = findDrums(drumsHeard, 5, !!stems?.drums);
  // A drum's head is a low partial with no multiples, at a hit: it is the drum's, not a note.
  const notesIn = (h: Heard) => drumTones(notesAtOnsets(h).filter((n) => !(drums && n.hz < 130 && n.gained.subarray(1).every((g) => g === 0) && drums.hits.some((x) => Math.abs(x.t - n.t) < 0.05))));
  // The leading line first: a found note that is the line's own (its pitch or a harmonic of it, while it sounds)
  // is the line's, and the other parts are grouped from what is left.
  // A sung line is a part of its own. An instrument's line is not: the onset reader finds it note for note, and
  // a line traced across instruments (the highest pitch of a piano, then of a flute) played on one part was
  // measured farther from the recording than the parts it came from (three instruments put together: explained
  // 0.83 to 0.72).
  const traced = lineOf(heard);
  const line = traced?.name === "voice" ? traced : null;
  const notLine = (notes: HeardNote[]) => (line ? notes.filter((n) => !inLine(n, line.heard)) : notes);
  let notes: HeardNote[];
  let grouped: { groups: Group[]; strays: number };
  if (stems?.bass && stems.other) {
    // Each stem's notes are found and grouped in that stem, and fitted there (`within`): a bass and the parts over
    // it are two stems before they are two parts. The bass stem is one part (the band's bass, read in its own stem,
    // was split in two by its timbre: 19 and 32 notes of one line); the rest has the others.
    const used = new Map<string, number>();
    grouped = { groups: [], strays: 0 };
    notes = [];
    for (const [stem, pcmOf, most] of [["bass", stems.bass, 1], ["other", stems.other, Math.max(1, settled.maxParts - 1)]] as const) {
      const within = hear(pcmOf);
      const read = notLine(notesIn(within));
      const found = (stem === "bass" ? lowestAtOnset(read) : read).map((n) => ({ ...n, within, inStem: true }));
      notes.push(...found);
      const g = groupNotes(within, found, most, used, stem, settled.split);
      grouped.groups.push(...g.groups);
      grouped.strays += g.strays;
    }
  } else {
    notes = notesIn(heard);
    grouped = groupNotes(heard, notLine(notes), settled.maxParts);
  }
  const { groups, strays } = quietParts(heard, grouped.groups, grouped.strays);
  if (line) groups.push(lineGroup(heard, line));
  const kit = drums && attacks(drums, groups);
  const read: Working = { groups, drums: kit ? fitDrums(drumsHeard, kit, "drums", settled.instruments, options.samples) : null, room: roomOf(heard.mono, notes.reduce((t, n) => Math.max(t, n.t + n.dur), 0)), space: null, levelDb: 0, strays, ...(stems ? { stems } : {}), ...(options.samples ? { samples: options.samples } : {}) };
  // The room and each part's place in it, read from the part's own sound (seat.ts).
  const working = groups.length ? withSeats(heard, sidesOf(heard), read) : read;
  return finish(pcm, heard, music, working, settled);
}

export { type Settled as ReconstructSettled };
export { refine, type RefineOptions, type RefinePass, type Refined } from "./refine";
export { withSongInstruments, type Own, type OwnInstrument, type OwnOptions, type OwnPart, type OwnReport } from "./own";
export { APART, CLEAN, ENVELOPE_BANDS, FALLS_UNDER, HOLDS_OVER, SPLIT_AT, describeNotes, describeTone, groupNotes, loopOf, profileOf, reshape, songInstruments, readingDistance, type FillMeasure, type Grouping, type Harvested, type HarvestOptions, type LibrarySet, type NoteSound, type Profile, type SongInstrument, type SongInstruments, type SongNote } from "./harvest";
export { build, ownSound } from "./build";
export { sidesOf } from "./space";
export { hear, type Heard } from "./hear";
export { notesAtOnsets, type HeardNote } from "./notes";
export { musicOf, positionOf, type MusicFacts, type Position } from "./music";
export { measure, explainedBy, play, isResidual, type Measures } from "./measure";
export { subtract, residualParts } from "./residual";
export type { Report, ReportCode, ScorePart, Working, Group, InstrumentChoice } from "./build";
export { earDistance, earOf, earTarget, EAR_EDGES, EAR_TRAITS, type EarDistance, type EarTarget } from "./ear";
export { traitDistance, traitsOf, type Traits } from "./traits";
export { coloursOf, fallOf, fallsAsStruck, shapeOf, splitByFall } from "./falls";
export { seat, widthOf, widthDistance, ROOMS, type Seat, type Space, type Width } from "./seat";
export { CANDIDATES, FAMILY, SYNTH_FAMILIES, candidatesFor, familyOf, recognisePart, ringAllowed, ringOf, screen, type Screened } from "./match";
export { FAMILIES, familiesToTry, featuresOf, logChances, readNote, recognise, type Family, type NoteReading, type Recognised } from "./recognise";
