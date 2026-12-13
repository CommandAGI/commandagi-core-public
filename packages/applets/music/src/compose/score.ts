// The score: a song as its structure. It is a tree of plain objects, and each node is one element of a song's code
// (`catalogue.ts` lists them), so `<section name="A" bars={8}>` and `{ name: "A", bars: 8 }` are the same thing.
// Nothing here is in seconds: `perform` (perform.ts) turns a score into a performance.
//
// Three small grammars are text, because music already writes them as text:
// - a note line (`notes.ts`): `"1:8 2 3 5:4. r:8 b7,:8( 1:2)"`;
// - a harmony line (`theory-chords.ts`): `"i | iv6 | V7 | i"`;
// - a dynamics line (`dynamics.ts`): `"p < f > p"`.

import type { EffectSpec, InstrumentSpec, Master, Placement, Room, Send } from "@commandagi/audio-core/performance";
import type { Rules } from "./rules";
import { toMidi } from "./theory";

export type Family = "strings" | "woodwind" | "brass" | "voice" | "keyboard" | "plucked" | "percussion" | "drums" | "synth";

export interface Score {
  name?: string;
  /** `"D minor"`, `"Bb"`, `"F# dorian"`. */
  key: string;
  /** `"3/4"`, `"6/8"`, `"2+2+3/8"`. */
  meter: string;
  /** Pulses a minute. The pulse is the meter's: a quarter in 3/4, a dotted quarter in 6/8, an eighth in 2+2+3/8. */
  tempo: number;
  /** A style by name (`styles/`): it gives defaults that the score's own fields replace. */
  style?: string;
  /** Every random choice of the expansion and of the performance comes from this. */
  seed?: number;
  tuningHz?: number;
  /** The order the sections are played in, by name (`"A A B A"`). Default: each section once, as declared. */
  form?: string;
  rules?: Rules;
  groove?: Groove;
  players: Player[];
  motifs?: Motif[];
  sections: Section[];
  room?: Room;
  master?: Master;
}

export interface Player {
  name: string;
  family: Family;
  /** Passed to the sound kernel as it is: a preset of `@commandagi/audio-core` (`presets.violin`), or a spec of a kind. */
  instrument?: InstrumentSpec;
  /** Lowest and highest pitch (`["G3", "A7"]`). Default: a wide range for the family. */
  range?: readonly [number | string, number | string];
  place?: Placement;
  /** How many players play this part together (a section of violins). */
  desks?: number;
  rules?: Rules;
  gainDb?: number;
  effects?: readonly EffectSpec[];
  sends?: readonly Send[];
}

export interface Motif {
  name: string;
  /** A note line. */
  notes: string;
}

/** Where each subdivision sits against the grid, and how loud it is. */
export interface Groove {
  /** Long to short, of each pair of `unit`s: 1 is straight, 2 is triplet swing, 3 is a dotted feel. */
  swing?: number;
  /** The subdivision that swings, in pulses: 0.5 for eighths (the default), 0.25 for sixteenths. */
  unit?: number;
  /** True: the swing ratio falls toward 1 as the tempo rises above 120 (Friberg & Sundström 2002). */
  narrows?: boolean;
  /** Offsets of the equal steps of one cycle, each in fractions of a step (positive is late). */
  offsets?: readonly number[];
  /** dB added on the equal steps of one cycle. */
  accents?: readonly number[];
  /** The cycle of `offsets` and `accents`, in bars (a clave is 2). Default: one pulse. */
  bars?: number;
}

export interface Section {
  name: string;
  /** Another section's name: this one is that one, with the fields given here in place of its own. A voice given
   *  here replaces the voice of the same name; a voice with only a `transform` keeps the other's content and adds
   *  the transformation. */
  like?: string;
  bars?: number;
  key?: string;
  meter?: string;
  tempo?: number;
  /** A harmony line, one cell a bar. */
  harmony?: string;
  /** Quarter notes of upbeat before the first bar. The voices' content starts there. */
  pickup?: number;
  /** How many times it is played. Default 1. */
  repeat?: number;
  endings?: Ending[];
  tempoChanges?: TempoChange[];
  /** The tension the section intends, 0..1: values spread evenly over it, or placed (`"0.3 0.8@6 0.4"`). */
  tension?: string;
  /** A dynamics line over the whole section, for every player a phrase does not cover. */
  dynamics?: string;
  phrases?: Phrase[];
  voices?: Voice[];
  groove?: Groove;
}

/** Bars played after the section's body on the named passes of a repeat. */
export interface Ending {
  pass: number | readonly number[];
  bars: number;
  harmony?: string;
  voices?: Voice[];
}

export interface TempoChange {
  /** A place in the section: `"7"`, `"8.3"`. */
  at: string | number;
  /** The new tempo, pulses a minute. */
  to: number;
  /** Quarter notes the change takes. None: at once. */
  over?: number;
  /** How the tempo moves during `over`: a straight line, or the runner's curve of a ritardando. Default `linear`. */
  shape?: "linear" | "ritardando" | "accelerando";
}

export interface Phrase {
  /** `"1-4"`, bars of the section from 1. */
  bars: string;
  /** A dynamics line over the phrase. */
  dynamics?: string;
  /** The players it is for. Default: all. */
  players?: readonly string[];
}

export interface Voice {
  player: string;
  /** Default: the player's name. A player with two voices (a keyboard's hands) names them. */
  name?: string;
  /** The octave of the key's tonic that degree 1 means. Default: the tonic nearest the middle of the player's range. */
  octave?: number;
  /** The part of the player's range this voice keeps to (a keyboard's left hand). Default: the player's range. */
  range?: readonly [number | string, number | string];
  /** `melody` leads in time and is the top line of the texture; `bass` and `drums` are the rhythm section. */
  role?: "melody" | "bass" | "inner" | "comp" | "drums";
  /** A chain applied to every `use` and `notes` of the voice. */
  transform?: readonly Transform[];
  content?: VoiceItem[];
}

export type VoiceItem = NotesItem | UseItem | RestItem | HarmonizeItem | AccompanyItem | CounterpointItem | DrumsItem;

interface Placed {
  /** A place in the section. Default: where the item before it ends. */
  at?: string | number;
}

export interface NotesItem extends Placed {
  type: "notes";
  /** A note line. */
  line: string;
  transform?: readonly Transform[];
}

export interface UseItem extends Placed {
  type: "use";
  motif: string;
  transform?: readonly Transform[];
  /** Played this many times in a row. */
  times?: number;
}

export interface RestItem extends Placed {
  type: "rest";
  bars?: number;
  beats?: number;
}

/** One line of the section's harmony realized for `of` voices by the voice-leading search (`voicing.ts`). The
 *  voices of a section that name the same `of` are one realization. */
export interface HarmonizeItem extends Placed {
  type: "harmonize";
  /** 1 is the lowest line (the bass). */
  part: number;
  of: number;
  /** A voice that is already written and lies over these lines (the melody): the search leads them under it and
   *  counts it in every rule. */
  under?: string;
  bars?: number;
}

/** The section's harmony played as a named pattern (`patterns.ts`): `block`, `alberti`, `arpeggio`, `walking`,
 *  `roots`, `swing-comp`, `bossa-comp`, `bossa-bass`, `stride`. */
export interface AccompanyItem extends Placed {
  type: "accompany";
  pattern: string;
  /** Notes in each chord. Default 3 (4 for `drop2` and `rootless`). */
  voices?: number;
  voicing?: "close" | "open" | "drop2" | "rootless";
  bars?: number;
}

/** A line written against another voice under the rules of counterpoint (`counterpoint.ts`). */
export interface CounterpointItem extends Placed {
  type: "counterpoint";
  /** The name of the voice it is written against. */
  against: string;
  species: 1 | 2 | 3 | 4 | 5 | "free";
  /** Above the other voice (the default) or below it. */
  above?: boolean;
  bars?: number;
}

/** A drum pattern. Each voice of the kit is a string of equal steps over `per` bars: `x` a hit, `X` an accent, `g`
 *  a ghost note, `f` a flam, `o` an open hat, `.` nothing. Spaces and `|` are for the eye. */
export interface DrumsItem extends Placed {
  type: "drums";
  /** A pattern of the style by name, or the kit's voices here. */
  pattern?: string;
  kit?: Readonly<Record<string, string>>;
  /** Bars one pass of the pattern covers. Default 1. */
  per?: number;
  /** A fill in the last bar of the item: the style's (`true`), or the kit's voices for that bar. */
  fill?: boolean | Readonly<Record<string, string>>;
  bars?: number;
}

/** One step of a motif's development. A use's `transform` is a chain of these, applied in order. */
export type Transform =
  | { op: "transpose"; steps?: number; semitones?: number }
  | { op: "invert"; around?: number }
  | { op: "retrograde" }
  | { op: "augment"; factor?: number }
  | { op: "diminish"; factor?: number }
  | { op: "displace"; beats: number }
  | { op: "fragment"; from?: number; count: number }
  | { op: "sequence"; times: number; step: number }
  | { op: "ornament"; figure: "neighbour" | "passing" | "turn" | "trill" | "mordent"; at?: number | readonly number[]; lower?: boolean }
  | { op: "fit" }
  | { op: "expand"; factor: number };

const FAMILY_RANGE: Record<Family, readonly [number, number]> = {
  strings: [36, 96],
  woodwind: [48, 96],
  brass: [40, 84],
  voice: [48, 81],
  keyboard: [21, 108],
  plucked: [40, 88],
  percussion: [48, 96],
  drums: [35, 81],
  synth: [24, 108],
};

export function playerRange(player: Player): [number, number] {
  if (player.range) return [toMidi(player.range[0]), toMidi(player.range[1])];
  const [lo, hi] = FAMILY_RANGE[player.family];
  return [lo, hi];
}
