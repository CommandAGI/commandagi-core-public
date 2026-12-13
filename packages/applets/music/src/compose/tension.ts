// Tension over a piece, from classical models, each term kept apart so a reader sees where a value comes from:
// - harmonic: the distance of each chord from its tonic in tonal pitch space (Lerdahl 2001, "Tonal Pitch Space",
//   ch. 2: region, chord-root and basic-space distances), plus his surface dissonance for an inversion and a seventh;
// - roughness: the sensory dissonance of the sounding pitches (Plomp & Levelt 1965, in the form Sethares fitted:
//   "Tuning, Timbre, Spectrum, Scale", 2005, appendix E), as the mean over the pairs of notes, against a semitone;
// - melodic: how unexpected each note of the leading line is (Narmour's implication–realization model, as the
//   two-factor model of Schellenberg 1997, "Simplifying the implication-realization model of melodic expectancy");
// - density and syncopation (Longuet-Higgins & Lee 1984, "The rhythmic interpretation of monophonic music");
// - register and loudness.
// The harmonic term here has no prolongational tree: each chord is measured against the tonic of its own key, and
// the key against the home key. Lerdahl's full model also inherits tension down the tree.

import { type Expanded, type XNote, levelAt } from "./expand";
import { type Key, fifthsBetween, mod, pcOf } from "./theory";
import type { Chord } from "./theory-chords";
import { type Meter, metricWeight } from "./theory-meter";

const DIATONIC_FIFTHS = [0, 4, 1, 5, 2, 6, 3];
const relativeMajor = (key: Key) => mod(pcOf(key.tonic) + (key.minor ? 3 : 0), 12);

/** The tension of a chord in its key, against a home key. V in its key is 5, as in Lerdahl's table; a tonic is 0. */
export function harmonicTension(chord: Chord, key: Key, home: Key = key): number {
  const tonic = pcOf(key.tonic);
  const scale = key.semis.map((s) => mod(tonic + s, 12));
  const third = mod(tonic + (key.minor ? 3 : 4), 12);
  const fifth = mod(tonic + 7, 12);
  const root = pcOf(chord.root);
  const tones = chord.tones.map(pcOf);
  const chordFifth = tones[chord.degrees.indexOf(5)] ?? mod(root + 7, 12);
  const triad = tones.slice(0, 3);
  // k: the pitch classes of the chord's basic space that the tonic's does not have, level by level.
  const fresh = (mine: number[], theirs: number[]) => mine.filter((pc) => !theirs.includes(pc)).length;
  const k = fresh([root], [tonic]) + fresh([root, chordFifth], [tonic, fifth]) + fresh(triad, [tonic, third, fifth]) + fresh(tones, scale);
  // j: steps between the roots on the circle of fifths of the key's scale; a chromatic root is counted on the
  // chromatic circle.
  const degree = scale.indexOf(root);
  const onCircle = DIATONIC_FIFTHS.indexOf(degree);
  const j = degree >= 0 && scale.length === 7 ? Math.min(onCircle, 7 - onCircle) : fifthsBetween(root, tonic);
  // i: the distance of the key from the home key.
  const i = 3 * fifthsBetween(relativeMajor(key), relativeMajor(home)) + (key.minor !== home.minor && fifthsBetween(relativeMajor(key), relativeMajor(home)) === 0 ? 2 : 0);
  const distance = root === tonic && fresh(triad, [tonic, third, fifth]) === 0 ? 0 : j + k;
  const surface = (chord.inversion !== 0 ? 2 : 0) + chord.degrees.filter((d) => d >= 7 || d === 6).length + chord.tones.filter((t, n) => n >= 3 && !scale.includes(pcOf(t))).length;
  return i + distance + surface;
}

/** The roughness of two partials (Sethares 2005). */
function partialRoughness(f1: number, a1: number, f2: number, a2: number): number {
  const low = Math.min(f1, f2);
  const s = 0.24 / (0.0207 * low + 18.96);
  const d = Math.abs(f2 - f1);
  return Math.min(a1, a2) * (Math.exp(-3.5 * s * d) - Math.exp(-5.75 * s * d));
}

/** The sensory dissonance of pitches sounding together: every pair of partials of different notes, six partials a
 *  note, each 0.88 of the one under it. */
export function roughness(pitches: readonly number[]): number {
  const partials = pitches.map((p) => {
    const f = 440 * 2 ** ((p - 69) / 12);
    return Array.from({ length: 6 }, (_, h) => [f * (h + 1), 0.88 ** h] as const);
  });
  let sum = 0;
  for (let a = 0; a < partials.length; a++) for (let b = a + 1; b < partials.length; b++) for (const [f1, a1] of partials[a]!) for (const [f2, a2] of partials[b]!) sum += partialRoughness(f1, a1, f2, a2);
  return sum;
}
const ROUGH_REFERENCE = roughness([60, 61]);

/** How unexpected the third of three notes is, 0..1: far from the second (proximity), and not the turn back that a
 *  leap implies (pitch reversal), by Schellenberg's two factors. */
export function melodicSurprise(a: number, b: number, c: number): number {
  const implied = b - a;
  const realized = c - b;
  let reversal = 0;
  const turns = realized !== 0 && Math.sign(realized) !== Math.sign(implied) && implied !== 0;
  if (Math.abs(implied) > 6) reversal = turns ? 1 : -1;
  if (turns && Math.abs(c - a) <= 2) reversal += 1.5;
  return 0.6 * Math.min(1, Math.abs(realized) / 12) + 0.4 * ((2.5 - reversal) / 3.5);
}

/** The syncopation of one line in a bar: for each note, how much heavier the heaviest place it sounds through is
 *  than the place it starts on (Longuet-Higgins & Lee). `onsets` are places in the bar, in quarter notes. */
export function syncopation(onsets: readonly number[], meter: Meter): number {
  const sorted = [...onsets].sort((x, y) => x - y);
  const grid = Math.min(...meter.pulseBeats) / 4;
  let sum = 0;
  sorted.forEach((at, i) => {
    const until = sorted[i + 1] ?? meter.barBeats;
    const own = metricWeight(meter, at);
    let heaviest = -Infinity;
    for (let p = Math.floor(at / grid + 1e-6) * grid + grid; p < until - 1e-6; p += grid) heaviest = Math.max(heaviest, metricWeight(meter, p));
    if (heaviest > own) sum += heaviest - own;
  });
  return sum;
}

export interface TensionWeights {
  harmonic: number;
  roughness: number;
  melodic: number;
  density: number;
  syncopation: number;
  register: number;
  loudness: number;
}
export const TENSION_WEIGHTS: TensionWeights = { harmonic: 0.35, roughness: 0.15, melodic: 0.15, density: 0.1, syncopation: 0.05, register: 0.1, loudness: 0.1 };

export interface TensionPoint {
  /** The bar's number, from 1. */
  bar: number;
  section: string;
  /** Each term 0..1. */
  harmonic: number;
  roughness: number;
  melodic: number;
  density: number;
  syncopation: number;
  register: number;
  loudness: number;
  /** The weighted sum, 0..1. */
  total: number;
  /** What the section declares for this bar. */
  intended?: number;
}

/** A section's declared tension as points `[bar of the section from 0, value]`: `"0.3 0.8@6 0.4"`. A value with no
 *  bar is spread evenly with the others over the section. */
export function parseTension(text: string, bars: number): [number, number][] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  return tokens.map((token, i) => {
    const m = /^(\d*\.?\d+)(?:@(\d+))?$/.exec(token);
    if (!m || Number(m[1]) > 1) throw new Error(`compose: tension "${text}": "${token}" is not a value from 0 to 1, or a value at a bar ("0.8@6")`);
    const at = m[2] ? Number(m[2]) - 1 : tokens.length === 1 ? 0 : (i / (tokens.length - 1)) * (bars - 1);
    return [at, Number(m[1])] as [number, number];
  });
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** The tension of each bar, term by term. */
export function tensionCurve(x: Expanded, weights: TensionWeights = TENSION_WEIGHTS): TensionPoint[] {
  const drumVoices = new Set(x.voices.filter((v) => v.role === "drums").map((v) => v.name));
  const pitchedNotes = x.notes.filter((n) => !drumVoices.has(n.voice));
  const lines = new Map<string, XNote[]>();
  for (const n of pitchedNotes) lines.set(n.voice, [...(lines.get(n.voice) ?? []), n]);
  // The leading line: the declared melody, else the voice that lies highest.
  const mean = (notes: XNote[]) => notes.reduce((s, n) => s + n.pitch, 0) / Math.max(1, notes.length);
  const declared = x.voices.find((v) => v.role === "melody")?.name;
  const lead = declared ?? [...lines.entries()].sort((a, b) => mean(b[1]) - mean(a[1]))[0]?.[0];
  const leadNotes = lead ? (lines.get(lead) ?? []) : [];

  const points: TensionPoint[] = [];
  for (const bar of x.bars) {
    if (bar.pickup) continue;
    const end = bar.start + bar.beats;
    const inBar = (n: { start: number }) => n.start >= bar.start - 1e-6 && n.start < end - 1e-6;
    // Harmony, weighted by how long each chord sounds in the bar.
    let harmonic = 0;
    let covered = 0;
    for (const c of x.chords) {
      const overlap = Math.min(end, c.start + c.dur) - Math.max(bar.start, c.start);
      if (overlap <= 1e-6) continue;
      harmonic += overlap * harmonicTension(c.chord, c.key, x.key);
      covered += overlap;
    }
    harmonic = covered > 0 ? clamp01(harmonic / covered / 16) : 0;
    // Roughness, sampled at each pulse.
    let rough = 0;
    for (const p of bar.meter.pulses) {
      const t = bar.start + p + 1e-3;
      const sounding = [...new Set(pitchedNotes.filter((n) => n.start <= t && t < n.start + n.dur).map((n) => n.pitch))];
      // The mean over the pairs of notes: a chord of four notes is not rougher than one of three for having more.
      rough += roughness(sounding) / Math.max(1, (sounding.length * (sounding.length - 1)) / 2);
    }
    rough = clamp01(rough / bar.meter.pulses.length / ROUGH_REFERENCE);
    const led = leadNotes.filter(inBar);
    let melodic = 0;
    for (const n of led) {
      const i = leadNotes.indexOf(n);
      if (i >= 2) melodic += melodicSurprise(leadNotes[i - 2]!.pitch, leadNotes[i - 1]!.pitch, n.pitch);
    }
    melodic = led.length > 0 ? clamp01(melodic / led.length) : 0;
    const onsets = x.notes.filter(inBar);
    const density = clamp01(new Set(onsets.map((n) => `${n.voice}@${Math.round(n.start * 960)}`)).size / bar.beats / 6);
    let sync = 0;
    for (const [, notes] of lines) sync += syncopation([...new Set(notes.filter(inBar).map((n) => n.start - bar.start))], bar.meter);
    const register = led.length > 0 ? clamp01((mean(led) - 48) / 36) : 0;
    const playing = [...new Set(onsets.map((n) => n.player))];
    const loudness = playing.length > 0 ? playing.reduce((s, p) => s + levelAt(x, p, bar.start), 0) / playing.length : 0;
    const terms = { harmonic, roughness: rough, melodic, density, syncopation: clamp01(sync / Math.max(1, lines.size) / 4), register, loudness };
    const total = (Object.keys(weights) as (keyof TensionWeights)[]).reduce((s, key) => s + weights[key] * terms[key], 0);
    const round = (v: number) => Math.round(v * 1000) / 1000;
    points.push({ bar: bar.number, section: bar.section, harmonic: round(harmonic), roughness: round(rough), melodic: round(melodic), density: round(density), syncopation: round(terms.syncopation), register: round(register), loudness: round(loudness), total: round(total) });
  }
  for (const section of x.sections) {
    if (!section.tension) continue;
    const curve = parseTension(section.tension, section.bars);
    for (const point of points) {
      const at = point.bar - section.firstBar;
      if (at < 0 || at >= section.bars) continue;
      let value = curve[0]![1];
      for (let i = 1; i < curve.length; i++) {
        const a = curve[i - 1]!;
        const b = curve[i]!;
        if (at >= a[0]) value = at >= b[0] ? b[1] : a[1] + ((b[1] - a[1]) * (at - a[0])) / (b[0] - a[0]);
      }
      point.intended = Math.round(value * 1000) / 1000;
    }
  }
  return points;
}
