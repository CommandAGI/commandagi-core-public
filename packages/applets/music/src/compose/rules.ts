// The rules of a performance, as data. Each rule has one quantity: 0 turns it off, and the default is the value its
// source gives for a neutral performance. A score, a style and a player set them (`rules={{ phraseArch: 1.2 }}`);
// the more specific wins. The docs' table of rules is written from this list.

import type { Family } from "./score";

export interface RuleSpec {
  name: string;
  unit: string;
  default: number;
  meaning: string;
  source: string;
}

/** Friberg, Bresin & Sundberg 2006, "Overview of the KTH rule system for musical performance". */
const KTH = "KTH";

export const RULES = [
  { name: "phraseArch", unit: "k", default: 1, meaning: "A phrase starts slower and softer, is fastest and loudest near its middle, and slows and softens to its end. Tempo and loudness move together.", source: "Todd 1992, The dynamics of dynamics; KTH phrase arch" },
  { name: "finalRitard", unit: "k", default: 1, meaning: "The last bars slow down as a runner stops: the tempo follows the cube root of a line falling to the end tempo.", source: "Friberg & Sundberg 1999, Does music performance allude to locomotion?" },
  { name: "fermata", unit: "×", default: 2, meaning: "How many times its written length a note under a fermata is held. Everybody waits.", source: "convention" },
  { name: "timingVariation", unit: "ms", default: 6, meaning: "Standard deviation of a player's timing error. The error drifts (1/f noise): it is not independent from note to note.", source: "Hennig et al. 2011, The nature and perception of fluctuations in human musical rhythms" },
  { name: "melodyLead", unit: "ms", default: 8, meaning: "The melody sounds this much before the other voices.", source: "Rasch 1979, Synchronization in performed ensemble music; Goebl 2001, Melody lead in piano performance" },
  { name: "tightness", unit: "0..1", default: 0, meaning: "The share of a player's timing error that is the rhythm section's common error, not its own. Bass and drums lock near 1.", source: "KTH ensemble swing; Friberg & Sundström 2002" },
  { name: "layBack", unit: "ms", default: 0, meaning: "The player sits this far behind the beat (negative: ahead of it).", source: "Friberg & Sundström 2002, Swing ratios and ensemble timing in jazz performance" },
  { name: "metricalAccent", unit: "k", default: 1, meaning: "Notes on stronger places of the bar are louder.", source: "Sloboda 1983; Drake & Palmer 1993" },
  { name: "highLoud", unit: "k", default: 1, meaning: "Higher notes are louder: 3 dB an octave at k = 1.", source: `${KTH} (high-loud)` },
  { name: "melodicCharge", unit: "k", default: 1, meaning: "Notes far from the chord's root on the circle of fifths are louder and a little longer.", source: `${KTH} (melodic charge)` },
  { name: "durationContrast", unit: "k", default: 1, meaning: "Short notes are played shorter and softer, so long and short differ more.", source: `${KTH} (duration contrast)` },
  { name: "accent", unit: "dB", default: 4, meaning: "What an accent mark adds. Marcato adds half as much again; sforzando twice.", source: "convention" },
  { name: "legato", unit: "0..1", default: 0.9, meaning: "The share of its written length a plain note is held.", source: "Bresin & Battel 2000, Articulation strategies in expressive piano performance" },
  { name: "staccato", unit: "0..1", default: 0.5, meaning: "The share of its written length a staccato note is held, never longer than a fifth of a second.", source: "Bresin & Battel 2000" },
  { name: "overlap", unit: "ms", default: 30, meaning: "A slurred note on a keyboard or plucked instrument is held this long into the next note.", source: "Repp 1997, Acoustics, perception and production of legato articulation on a computer-controlled grand piano" },
  { name: "repetitionGap", unit: "ms", default: 35, meaning: "The silence before a repeated pitch.", source: `${KTH} (repetition articulation)` },
  { name: "breath", unit: "s", default: 0.25, meaning: "The time a wind player or a singer takes at the end of a phrase, cut from its last note. A bowed player takes a fifth of it to change the bow.", source: "convention" },
  { name: "vibrato", unit: "k", default: 1, meaning: "Vibrato on notes longer than 0.35 s: it starts after a delay, and louder notes have a faster and wider one.", source: "Prame 1997, Vibrato extent and intonation in professional Western lyric singing; Mellody & Wakefield 2000" },
  { name: "portamento", unit: "k", default: 0, meaning: "A slurred leap of a third or more slides into the new pitch.", source: "Leech-Wilkinson 2006, Portamento and musical meaning" },
  { name: "leadingTone", unit: "cents", default: 0, meaning: "Leading tones are played this much sharp, as string players do.", source: `${KTH} (melodic intonation); Sundberg, Friberg & Frydén 1989` },
  { name: "swell", unit: "k", default: 1, meaning: "A long bowed, blown or sung note grows and falls inside itself.", source: "convention (messa di voce)" },
  { name: "pedal", unit: "0..1", default: 1, meaning: "A keyboard player changes the sustain pedal just after each change of harmony.", source: "Repp 1996, Pedal timing and tempo in expressive piano performance" },
  { name: "melodyVoicing", unit: "dB", default: 3, meaning: "On a keyboard the top note of several played together is this much louder than the others.", source: "Goebl 2001; Palmer 1996" },
  { name: "detune", unit: "cents", default: 6, meaning: "The spread of pitch among the players of a section.", source: "convention (the chorus of a section)" },
  { name: "async", unit: "ms", default: 12, meaning: "The spread of onsets among the players of a section.", source: "Rasch 1979" },
] as const satisfies readonly RuleSpec[];

export type RuleName = (typeof RULES)[number]["name"];
export type Rules = Partial<Record<RuleName, number>>;

const BASE: Record<RuleName, number> = Object.fromEntries(RULES.map((r) => [r.name, r.default])) as Record<RuleName, number>;

/** A family's own touch, which a style or a score may change. */
export const FAMILY_RULES: Record<Family, Rules> = {
  strings: { legato: 0.95 },
  woodwind: { legato: 0.93, vibrato: 0.6 },
  brass: { legato: 0.9, vibrato: 0.3 },
  voice: { legato: 0.95, vibrato: 1.2 },
  keyboard: { legato: 0.88 },
  plucked: { legato: 1 },
  percussion: { legato: 1 },
  drums: { legato: 1 },
  synth: {},
};

/** What a family cannot do, whatever a style or a score says: a struck or plucked string has no vibrato and no
 *  swell, and a drum has no pitch to shape. Only the player's own rules can turn one back on. */
export const FAMILY_NEVER: Record<Family, readonly RuleName[]> = {
  strings: ["pedal", "melodyVoicing"],
  woodwind: ["pedal", "melodyVoicing"],
  brass: ["pedal", "melodyVoicing"],
  voice: ["pedal", "melodyVoicing"],
  keyboard: ["vibrato", "swell", "portamento", "leadingTone"],
  plucked: ["vibrato", "swell", "portamento", "leadingTone", "pedal"],
  percussion: ["vibrato", "swell", "portamento", "leadingTone", "melodicCharge", "pedal"],
  drums: ["vibrato", "swell", "portamento", "leadingTone", "phraseArch", "highLoud", "melodicCharge", "durationContrast", "melodyLead", "pedal", "melodyVoicing"],
  synth: ["swell", "pedal"],
};

/** The rules for the whole ensemble (the tempo's rules must be one for everybody): the base, the style, the score. */
export function ensembleRules(...layers: (Rules | undefined)[]): Record<RuleName, number> {
  return Object.assign({}, BASE, ...layers.filter(Boolean));
}

/** The rules in force for a player: the base, the family's touch, the style, the score, what the family cannot
 *  do, then the player's own. */
export function rulesFor(family: Family, shared: readonly (Rules | undefined)[], own?: Rules): Record<RuleName, number> {
  const never = Object.fromEntries(FAMILY_NEVER[family].map((name) => [name, 0]));
  return Object.assign({}, BASE, FAMILY_RULES[family], ...shared.filter(Boolean), never, own);
}
