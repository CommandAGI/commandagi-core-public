// A reconstruction's working state, and the performance made from it. `reconstruct` fills the state once;
// `refine` changes it (a note added, a part moved in time, a part's place) and makes the performance again.
import type { EffectSpec, NoteEvent, Part, Pcm, Performance } from "../performance";
import { compare, type CompareRow } from "../analysis/compare";
import { pitchName, round } from "../analysis/common";
import { f0 } from "../analysis/pitch";
import { measuredColour, type MeasuredSpec } from "../instruments/measured";
import { resolveInstrument } from "../instruments/presets";
import { sampledName } from "../instruments/sampled";
import { render } from "../render";
import type { DrumPart } from "./drums";
import { fitPart, voiceOf, type FittedPart } from "./fit";
import { coloursOf, shapeOf } from "./falls";
import { familyOf, sustains } from "./match";
import type { Heard } from "./hear";
import { isResidual, play, quick, type Measures } from "./measure";
import { positionOf, type MusicFacts, type Position } from "./music";
import type { HeardNote } from "./notes";
import { residualParts, subtract, subtractPower } from "./residual";
import { earDistance, earTarget, type EarTarget } from "./ear";
import { seat, SIDE_DEGREES, type Space } from "./seat";
import { panOf, type RoomEstimate, type Sides } from "./space";
import type { Own } from "./own";
import type { Traits } from "./traits";

/** One note part before its instrument is fitted. */
export interface Group {
  id: string;
  name: string;
  notes: HeardNote[];
  /** Seconds from 10% to 90% of a note's level, as the analysis read it. */
  attack: number;
  /** Seconds added to every onset (the fit's onset correction). */
  shift: number;
  /** The fit's correction of the part's spectrum: dB per octave band, by the band's centre. */
  eq: [number, number][];
  gainDb: number;
  /** A preset of the library in place of the fitted `additive` instrument (match.ts), at its own level, its
   *  notes written `transpose` semitones from the pitch they sound (a bass synthesizer sounds an octave under). */
  instrument?: { spec: Part["instrument"]; gainDb: number; transpose?: number };
  /** How the part's instrument was chosen: what was tried, and what was kept. */
  choice?: InstrumentChoice;
  /** The part's attack: a recorded transient that every note starts with (the hits that sit on its notes). */
  attackSound?: { key: string; sound: Pcm; gainDb: number };
  /** A part whose instrument and notes are made already (the leading line, voice.ts): no fit, no note trials.
   *  `notes` holds its notes as heard, for their level and for the doubts of the other parts' notes. */
  fixed?: { instrument: Part["instrument"]; notes: NoteEvent[] };
  /** The stem (index.ts `Stems`) the part's notes were read in, where the recording was separated. */
  stem?: "bass" | "other";
  /** A half of a part that was split by how its notes fall (falls.ts): its notes fall, or are held. Its
   *  instrument is then one that does the same (refine.ts). */
  falls?: "struck" | "held";
}

export interface InstrumentChoice {
  /** The instrument the part plays: a preset's name, or "additive" (the partials fitted to the recording). */
  kept: string;
  /** What a listener names the kept sound (match.ts FAMILY), or "fitted partials". */
  family: string;
  /** The preset nearest in the whole mix, after its fields were tuned, with the notes' distance it gives. */
  preset: string;
  presetFamily: string;
  presetDistance: number;
  /** The notes' distance with the fitted `additive` instrument. */
  additiveDistance: number;
  /** The fields of the preset that were tuned away from its own. */
  tuned: Record<string, number>;
  /** The fields as tuned against the part's own sound across its notes (refine.ts `ownSound`: its stem, or the
   *  recording less the other parts), the distance there before and after, and whether the whole mix kept them. */
  inPart?: { values: Record<string, number>; before: number; after: number; kept: boolean; from: string };
  /** Semitones the notes are written above the pitch they sound (the preset sounds an octave under its note). */
  transpose?: number;
  /** The presets nearest by their reading of the part's own notes (dB, lower is nearer), the few that were
   *  rendered in the whole mix first. */
  screened: { preset: string; family: string; score: number; reading?: number; traits?: number }[];
  /** How the part's own sound is made (traits.ts), and how far the kept preset's traits are from it when it
   *  plays the part alone. */
  traits?: { part: Partial<Traits>; distance: number };
  /** The presets that were rendered in the whole mix and tuned: the notes' distance with each, and its traits'
   *  distance. The kept one is the nearest by both, a synthesizer held back (refine.ts). */
  tried?: { preset: string; distance: number; traits: number }[];
  /** The model's three likeliest families for the part (recognise.ts), with their chances. */
  recognised: { family: string; p: number }[];
  /** The families whose presets were held to the part. */
  families: string[];
  /** The fitted `additive` instrument's reading on the same notes, dB. */
  additiveScreen: number | null;
  why: string;
}

export interface Working {
  groups: Group[];
  drums: DrumPart | null;
  room: RoomEstimate | null;
  /** The room and each part's place in it (seat.ts); null: no room was read, and the parts are panned. */
  space: Space | null;
  /** What the last reading of the room tried (seat.ts `Space.tried`), also when no room was kept. */
  roomsTried?: Space["tried"];
  /** dB on every part of the notes: the level that the notes and their room have in the recording. */
  levelDb: number;
  strays: number;
  /** The recording's stems by a trained model, where it was separated (index.ts `Stems`). */
  stems?: { drums?: Pcm; bass?: Pcm; other?: Pcm };
  /** The recordings of the sample sets that the place has, each under its address (index.ts `samples`): every
   *  render of the reconstruction is given them, so a part may be played by a sampled instrument. */
  samples?: Readonly<Record<string, Pcm>>;
  /** The song's own instruments, where they were made (own.ts): their recordings are among `samples`. */
  own?: Own;
}

export interface Built {
  performance: Performance;
  media: Record<string, Pcm>;
  fitted: Record<string, FittedPart>;
  /** The event that each found note became in its part. */
  events: Map<HeardNote, NoteEvent>;
}

/** A proposed note on a part's fitted instrument: the tone for its pitch, at the level of the proposal against
 *  that tone's fundamental. It is not read from the spectrum (it shares its partials with another note). */
export function placed(fit: FittedPart, n: HeardNote): NoteEvent {
  const { tone, fundamental } = fit.place(n.pitch);
  const level = n.from === "harmony" || n.gained[0]! <= 0 ? n.amp : n.gained[0]!;
  return { t: n.t, dur: round(n.dur, 4), pitch: Math.round(n.pitch), vel: round(Math.max(0.05, Math.min(1, Math.sqrt(level / Math.max(fundamental, 1e-9)))), 3), params: { tone } };
}

/** The note parts, the drum part and the room as a performance. No residual. */
export function build(heard: Heard, sides: Sides | null, working: Working): Built {
  const fitted: Record<string, FittedPart> = {};
  const media: Record<string, Pcm> = { ...working.samples };
  const parts: Part[] = [];
  const events = new Map<HeardNote, NoteEvent>();
  // A part with a seat is placed in the room, at the level that keeps what its fader was fitted to.
  const seated = (id: string, pan: number) => {
    const seat = working.space?.seats[id];
    return seat ? { place: seat.place, gainDb: seat.gainDb } : { ...(pan !== 0 ? { pan } : {}), gainDb: 0 };
  };
  // A partial that another note sounds on while this one sounds: what is read there over the tone's level may
  // be the other note's, so the note's own level gets no rise there.
  const every = working.groups.flatMap((g) => g.notes);
  const shared = (note: HeardNote, harmonic: number) => {
    const hz = note.hz * harmonic;
    return every.some((n) => {
      if (n === note || n.t >= note.t + note.dur || n.t + n.dur <= note.t) return false;
      const multiple = Math.round(hz / n.hz);
      return multiple >= 1 && multiple <= 24 && Math.abs(hz / (multiple * n.hz) - 1) < 0.03;
    });
  };
  for (const group of working.groups) {
    if (group.notes.length === 0) continue;
    if (group.fixed) {
      const effects: EffectSpec[] = group.eq.length ? [{ kind: "eq", bands: group.eq.map(([hz, gainDb]) => ({ type: "bell", hz, gainDb, q: 1.41 })) }] : [];
      parts.push({
        id: group.id,
        name: group.name,
        instrument: group.instrument?.spec ?? group.fixed.instrument,
        // A preset has no tones and no levels of the line's own to follow.
        notes: group.fixed.notes.map((n) => {
          const moved: NoteEvent = { ...n, t: round(Math.max(0, n.t + group.shift), 4), pitch: n.pitch + (group.instrument?.transpose ?? 0) };
          if (group.instrument) {
            delete (moved as { params?: unknown }).params;
            delete (moved as { ampCurve?: unknown }).ampCurve;
          }
          return moved;
        }),
        ...(effects.length ? { effects } : {}),
        ...(({ gainDb: _seatDb, ...where }) => where)(seated(group.id, 0)),
        gainDb: round(working.levelDb + group.gainDb + (group.instrument?.gainDb ?? 0) + seated(group.id, 0).gainDb, 2),
      });
      continue;
    }
    // A note proposed on another note's harmonic is not read from the spectrum (the two share that partial):
    // it plays the part's instrument as it is, at the level of what stood over the other note.
    const own = group.notes.filter((n) => n.from !== "harmony");
    if (own.length === 0) continue;
    const fit = fitPart(heard, own.map((n) => voiceOf(heard, n)), group.attack, group.attackSound && { src: group.attackSound.key, gainDb: group.attackSound.gainDb }, shared);
    if (group.attackSound && !group.instrument) media[group.attackSound.key] = group.attackSound.sound;
    fitted[group.id] = fit;
    const place = panOf(heard, sides, own);
    const harmony = group.notes.filter((n) => n.from === "harmony");
    const pairs: [HeardNote, NoteEvent][] = [...own.map((n, i) => [n, fit.notes[i]!] as [HeardNote, NoteEvent]), ...harmony.map((n) => [n, placed(fit, n)] as [HeardNote, NoteEvent])];
    // What a preset's notes keep of the player (falls.ts): on an instrument that holds its notes, each long
    // note's own swell or fade; on a measured instrument, each stroke's colour against its neighbours' (the
    // instrument reads the colour where it would read the strength: a fifth of the way from its softest tone to
    // its hardest at most, from where the note's strength puts it).
    const middle = Math.round(own.map((n) => n.pitch).sort((a, b) => a - b)[own.length >> 1]!) + (group.instrument?.transpose ?? 0);
    const holds = group.instrument ? sustains(group.instrument.spec!, middle) : false;
    const resolved = group.instrument ? resolveInstrument(group.instrument.spec!) : null;
    const measured = resolved?.kind === "measured" ? (resolved as MeasuredSpec) : null;
    const sampled = resolved?.kind === "sampled";
    const colours = measured || sampled ? coloursOf(own) : null;
    const notes: NoteEvent[] = pairs
      .map(([n, e]) => {
        const moved: NoteEvent = { ...e, t: round(Math.max(0, e.t + group.shift), 4), pitch: e.pitch + (group.instrument?.transpose ?? 0) };
        // A preset has no tones and no levels of the fitted partials to follow.
        if (group.instrument) {
          delete (moved as { params?: unknown }).params;
          delete (moved as { ampCurve?: unknown }).ampCurve;
          const shape = holds ? shapeOf(heard, n) : undefined;
          if (shape) moved.ampCurve = shape;
          const colour = colours?.get(n);
          // A sampled instrument reads the colour as the layer it plays: from the note's own strength.
          const usual = colour !== undefined && Math.abs(colour) >= 0.25 ? (measured ? measuredColour(measured, e.vel) : e.vel) : null;
          if (usual !== null) moved.timbreCurve = [[0, round(Math.max(0, Math.min(1, usual + 0.2 * colour!)), 3)]];
        }
        events.set(n, moved);
        return moved;
      })
      .sort((a, b) => a.t - b.t || a.pitch - b.pitch);
    const effects: EffectSpec[] = group.eq.length ? [{ kind: "eq", bands: group.eq.map(([hz, gainDb]) => ({ type: "bell", hz, gainDb, q: 1.41 })) }] : [];
    parts.push({
      id: group.id,
      name: group.name,
      instrument: group.instrument?.spec ?? fit.instrument,
      notes,
      ...(effects.length ? { effects } : {}),
      ...(({ gainDb: _seatDb, ...where }) => where)(seated(group.id, place.pan)),
      gainDb: round(place.gainDb + working.levelDb + group.gainDb + (group.instrument?.gainDb ?? 0) + seated(group.id, place.pan).gainDb, 2),
    });
  }
  if (working.drums) {
    const { pan, ...kit } = working.drums.part;
    parts.push({ ...kit, ...(({ gainDb: _seatDb, ...where }) => where)(seated(kit.id, pan ?? 0)), gainDb: round((kit.gainDb ?? 0) + working.levelDb + seated(kit.id, 0).gainDb, 2) });
    Object.assign(media, working.drums.media);
  }
  return {
    performance: { tuningHz: round(heard.tuningHz, 2), duration: round(heard.duration, 4), seed: 1, parts, ...(working.space ? { room: working.space.room } : {}) },
    media,
    fitted,
    events,
  };
}

/** A part's own sound, what its instrument and its place are held to as it plays in the song: its stem (the
 *  recording separated by a trained model, where it was) less the other parts read in that stem, else the recording
 *  less every other part; the parts are taken out by power (`subtractPower`: their phases are not the recording's).
 *  None for the one part of a recording with no stems: its own sound is the whole mix. */
export function ownSound(pcm: Pcm, working: Working, built: Built, id: string): Pcm | null {
  const stemOf = (part: string) => (working.drums?.part.id === part ? "drums" : working.groups.find((g) => g.id === part)?.stem);
  const name = stemOf(id);
  const stem = name ? working.stems?.[name] : undefined;
  const others = built.performance.parts.filter((p) => p.id !== id && !isResidual(p) && (!stem || stemOf(p.id) === name));
  if (others.length === 0) return stem ?? null;
  return subtractPower(stem ?? pcm, play({ ...built.performance, parts: others }, pcm, built.media));
}

/** How far a whole song is from its recording, for the choice of its room: the ear's distance (ear.ts), which
 *  holds the song's width. Not the comparison's distance alone: a room blurs a render, and a blurred
 *  render is nearer cell by cell whatever the recording is. Song 2 of the owner's four, a dry recording whose
 *  notes fall at 27 dB a second, came nearer in a hall of 1.1 s by the comparison (0.71 to 0.64) and farther by
 *  the ear's distance (1.27 to 1.63: its traits from 0.56 to 0.99). */
export function songScore(target: EarTarget, sound: Pcm): number {
  return earDistance(target, sound, quick).distance;
}

/** Where a recording is still: its 23 ms frames (of one channel's sound) more than 30 dB under its loud ones,
 *  with the recording's energy in them. None when under a fiftieth of its frames
 *  are (a mix that never stops says nothing of its room this way). */
function silencesOf(mono: Pcm): { frames: number[]; size: number; energy: number } | null {
  const x = mono.channels[0]!;
  const size = Math.max(64, Math.round(mono.sampleRate * 0.023));
  const levels: number[] = [];
  for (let i = 0; i + size <= x.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += x[j]! * x[j]!;
    levels.push(sum);
  }
  // Loud is what 19 in 20 of the frames that sound are under (a frame sounds within 40 dB of the loudest): three
  // beeps in five seconds are loud where they sound.
  const top = Math.max(0, ...levels);
  const sounding = levels.filter((level) => level > top * 1e-4).sort((a, b) => a - b);
  const loud = sounding[Math.floor(0.95 * (sounding.length - 1))] ?? 0;
  const frames = levels.flatMap((level, f) => (level < loud * 1e-3 ? [f] : []));
  if (!(loud > 0) || frames.length < 0.02 * levels.length) return null;
  return { frames, size, energy: frames.reduce((s, f) => s + levels[f]!, 0) };
}

/** dB by which a sound stands over the recording where the recording is still (the channels' mean). */
function overIn(silences: { frames: number[]; size: number; energy: number }, sound: Pcm): number {
  let energy = 0;
  for (const f of silences.frames) {
    for (let j = f * silences.size; j < (f + 1) * silences.size; j++) {
      let v = 0;
      for (const c of sound.channels) v += c[j] ?? 0;
      energy += (v / sound.channels.length) ** 2;
    }
  }
  return 10 * Math.log10((energy + 1e-12) / (silences.energy + 1e-12));
}

/** The working state with the room and every part's place read again (seat.ts): each part as it plays now, with
 *  no room, against its own sound. */
export function withSeats(heard: Heard, sides: Sides | null, working: Working): Working {
  const bare: Working = { ...working, space: null };
  const built = build(heard, sides, bare);
  const inputs = built.performance.parts.map((part) => ({ part, own: ownSound(heard.pcm, bare, built, part.id) ?? heard.pcm }));
  // The whole song with no room, or in one, is judged as a listener would (`songScore`). A recording's silences
  // also show its room: a room that fills them where the recording is still (6 dB over it there, and 3 dB over
  // what the notes do with no room) is not the recording's. A flute in an anechoic chamber stops, and its notes in
  // a hall do not.
  const target = earTarget(heard.pcm);
  const silences = silencesOf(heard.mono);
  const sounding = (space: Space | null) => {
    const tried = build(heard, sides, { ...bare, space });
    return play(tried.performance, heard.pcm, tried.media);
  };
  const dryOver = silences ? overIn(silences, sounding(null)) : 0;
  const judge = (space: Space | null) => {
    const sound = sounding(space);
    if (space && silences && overIn(silences, sound) > Math.max(6, dryOver + 3)) return Infinity;
    return songScore(target, sound);
  };
  const { space, tried } = seat(built.performance, inputs, heard.pcm, built.media, judge, working.room?.from.mid === "tail" ? working.room.rt60 : undefined);
  // No level of the whole is read again here: a seated part keeps the level of its loud moments (seat.ts
  // `gainDb`). Read again at the notes' partials (`levelGap`), a broad part's phases, scrambled between its two
  // ends, read 3 dB low in the channels' mean, and every part was turned up by that: the notes of a ballad then
  // held 0.54 of its energy for 0.28, its drums more than the whole recording, and the whole render stood at 0.55
  // from the recording for 0.38.
  return { ...working, space, roomsTried: tried };
}

/** The performance with the residual parts made from what its notes leave of the recording. */
export function withResidual(heard: Heard, built: Built, notes: Pcm): Built {
  const made = [subtract(heard.pcm, notes), subtractPower(heard.pcm, notes)].map((rest) => {
    const residual = residualParts(rest);
    const whole: Built = { ...built, performance: { ...built.performance, parts: [...built.performance.parts.filter((p) => !isResidual(p)), ...residual.parts] }, media: { ...built.media, ...residual.media } };
    return { whole, distance: compare(heard.pcm, play(whole.performance, heard.pcm, whole.media), quick).distance };
  });
  return made[0]!.distance <= made[1]!.distance ? made[0]!.whole : made[1]!.whole;
}

/** A part's notes with their places in the bars: what a song in bars is written from. */
export interface ScorePart {
  id: string;
  name: string;
  /** The instrument's preset, or its kind when it names none. */
  kind: string;
  role: "notes" | "drums";
  notes: (NoteEvent & Position & { /** The note's length in beats. */ beats: number })[];
}

export function scoreOf(performance: Performance, music: MusicFacts): ScorePart[] {
  const beat = music.tempo.bpm > 0 ? 60 / music.tempo.bpm : 1;
  return performance.parts.filter((p) => !isResidual(p)).map((part) => ({
    id: part.id,
    name: part.name ?? part.id,
    kind: instrumentName(part.instrument),
    role: part.name === "drums" ? "drums" : "notes",
    notes: (part.notes ?? []).map((n) => ({ ...n, ...positionOf(music, n.t + 1e-3), beats: round(n.dur / beat, 3) })),
  }));
}

export interface ReportCode {
  /** `inner_voices_unresolved`: a chord tone of the bar that no note plays. `voiced_non_instrument`: a pitched
   *  sound in the residual that the note models did not fit (a sung voice is likely). `low_explained`: a
   *  section whose notes hold under 30% of its energy. `no_beat`: no beat was found, so no bars.
   *  `strays_dropped`: notes left out as stray partials. `dry`: no room was read. */
  code: "inner_voices_unresolved" | "voiced_non_instrument" | "low_explained" | "no_beat" | "strays_dropped" | "dry";
  from?: number;
  to?: number;
  bar?: number;
  detail?: string;
}

export interface Report {
  duration: number;
  sampleRate: number;
  channels: number;
  music: MusicFacts;
  parts: {
    id: string;
    name: string;
    kind: string;
    notes: number;
    /** Lowest and highest note. */
    range: [string, string];
    /** The part's energy over the recording's (parts overlap in the spectrum: the shares are not a sum). */
    energy: number;
    pan?: number;
    attack?: number;
    decayDbPerSecond?: number;
    inharmonicity?: number;
    /** The instrument's family (match.ts FAMILY), or "fitted partials" for the `additive` one. */
    family?: string;
    /** A drum part: its voices as kit pieces, and the distance of each form tried. */
    voices?: { piece: number; hits: number; centroid: number }[];
    tried?: Record<string, number | string>;
    /** A drum part: its pieces as tuned to the drums as they play. */
    pieces?: { tuned: Record<number, { tune?: number; decay?: number }>; before: number; after: number };
    /** The stem the part's notes were read in, where the recording was separated. */
    stem?: "bass" | "other";
    /** The drum part: each kit's recognition (drums.ts), the kit the nearest. */
    kits?: Record<string, number>;
    /** A note part: how its instrument was chosen. */
    instrument?: InstrumentChoice;
  }[];
  room: RoomEstimate | null;
  /** The room the parts are placed in and each part's place (seat.ts), with what was read. */
  space?: Space;
  /** With no room kept: what was tried (each room's score by the parts and by the whole song). */
  roomsTried?: Space["tried"];
  measures: Measures;
  /** The worst rows of the comparison of the whole render with the recording. */
  worst: CompareRow[];
  codes: ReportCode[];
}

/** An instrument as a name: its preset's, or its kind's. */
export const instrumentName = (spec: Part["instrument"]): string => (spec && typeof spec.preset === "string" ? spec.preset : spec?.kind === "sampled" ? sampledName(spec.set) : (spec?.kind ?? ""));

const energyOf = (pcm: Pcm) => pcm.channels.reduce((s, c) => s + c.reduce((x, v) => x + v * v, 0), 0) / pcm.channels.length;

export function reportOf(heard: Heard, music: MusicFacts, working: Working, built: Built, measures: Measures, worst: CompareRow[], notes: Pcm): Report {
  const stems = render({ ...built.performance, parts: built.performance.parts.filter((p) => !isResidual(p)).map((p) => ({ ...p, place: undefined })), room: undefined }, { sampleRate: heard.sampleRate, media: built.media, to: heard.duration, stems: true }).stems ?? {};
  const whole = energyOf(heard.pcm);
  const parts: Report["parts"] = built.performance.parts.filter((p) => !isResidual(p)).map((part) => {
    const pitches = (part.notes ?? []).map((n) => n.pitch);
    const fit = built.fitted[part.id];
    const group = working.groups.find((g) => g.id === part.id);
    const isDrums = working.drums?.part.id === part.id;
    return {
      id: part.id,
      name: part.name ?? part.id,
      kind: instrumentName(part.instrument),
      family: isDrums ? (working.drums!.family ?? "drums") : familyOf(part.instrument),
      notes: pitches.length,
      range: pitches.length ? [pitchName(Math.min(...pitches)), pitchName(Math.max(...pitches))] : ["", ""],
      // The part with no room, at its fader less what its seat added to it.
      energy: round(stems[part.id] && whole > 0 ? (energyOf(stems[part.id]!) * 10 ** (((part.gainDb ?? 0) - (working.space?.seats[part.id]?.gainDb ?? 0)) / 10)) / whole : 0, 3),
      // A seated part's side is its place's angle: the report gives it as the pan it was read as.
      ...(part.pan ? { pan: part.pan } : part.place?.azimuth ? { pan: round(part.place.azimuth / SIDE_DEGREES, 2) } : {}),
      ...(fit ? { attack: fit.attack, decayDbPerSecond: fit.decayDbPerSecond, inharmonicity: fit.inharmonicity } : {}),
      ...(isDrums ? { voices: working.drums!.voices, tried: working.drums!.tried, kits: working.drums!.recognised, ...(working.drums!.pieces ? { pieces: working.drums!.pieces } : {}) } : {}),
      ...(group?.stem ? { stem: group.stem } : {}),
      ...(group?.choice ? { instrument: group.choice } : {}),
    };
  });
  const codes: ReportCode[] = [];
  if (music.beats.length === 0) codes.push({ code: "no_beat" });
  if (!working.room) codes.push({ code: "dry" });
  if (working.strays > 0) codes.push({ code: "strays_dropped", detail: `${working.strays} notes` });
  for (const s of measures.explained.sections) if (s.share < 0.3) codes.push({ code: "low_explained", from: s.from, to: s.to, detail: `${s.label}: ${s.share}` });
  // A chord tone that no note plays in the chord's span: a voice inside the harmony that was not found.
  const played = built.performance.parts.filter((p) => !isResidual(p) && p.name !== "drums").flatMap((p) => p.notes ?? []);
  const tones: Record<string, number[]> = { maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus4: [0, 5, 7], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10] };
  for (const chord of music.chords) {
    const missing = (tones[chord.quality] ?? []).map((i) => (chord.root + i) % 12).filter((pc) => !played.some((n) => n.t < chord.to && n.t + n.dur > chord.from && ((Math.round(n.pitch) % 12) + 12) % 12 === pc));
    if (missing.length) codes.push({ code: "inner_voices_unresolved", from: chord.from, to: chord.to, bar: chord.bar, detail: `${chord.name}: no ${missing.map((pc) => pitchName(60 + pc).slice(0, -1)).join(", ")}` });
  }
  // A pitched sound that is left after the notes: one voice with a clear pitch for 0.4 s, in a stretch where
  // the notes hold under half of the energy.
  const rest = subtract(heard.pcm, notes);
  const restMono: Pcm = { sampleRate: rest.sampleRate, channels: [Float32Array.from(rest.channels[0]!, (v, i) => rest.channels.reduce((s, c) => s + c[i]!, 0) / rest.channels.length)] };
  if (energyOf(restMono) > 0.05 * whole) {
    const track = f0(restMono);
    const dt = track.hop / track.sampleRate;
    const x = heard.mono.channels[0]!, y = restMono.channels[0]!;
    let start = -1;
    for (let f = 0; f <= track.pitch.length; f++) {
      const voiced = f < track.pitch.length && track.pitch[f]! > 0 && track.confidence[f]! > 0.6;
      if (voiced && start < 0) start = f;
      if (!voiced && start >= 0) {
        const from = start * dt, to = f * dt;
        if (to - from >= 0.4) {
          let all = 0, left = 0;
          for (let i = Math.round(from * heard.sampleRate); i < Math.min(x.length, Math.round(to * heard.sampleRate)); i++) {
            all += x[i]! * x[i]!;
            left += y[i]! * y[i]!;
          }
          if (left > 0.5 * all) codes.push({ code: "voiced_non_instrument", from: round(from, 2), to: round(to, 2), bar: positionOf(music, from).bar, detail: `near ${pitchName(track.pitch[(start + f) >> 1]!)}` });
        }
        start = -1;
      }
    }
  }
  return { duration: round(heard.duration, 3), sampleRate: heard.sampleRate, channels: heard.pcm.channels.length, music, parts, room: working.room, ...(working.space ? { space: working.space } : working.roomsTried?.length ? { roomsTried: working.roomsTried } : {}), measures, worst, codes: codes.slice(0, 40) };
}
