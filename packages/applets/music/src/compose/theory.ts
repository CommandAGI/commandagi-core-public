// Pitches, intervals, scales and keys. A pitch keeps its spelling (letter and accidental), because a chord's notes
// are named by stacking letters: D minor seven flat five is D F Ab C, never D F G# C.

/** A pitch class with its spelling. `step` is the letter (0 = C … 6 = B); `alter` is semitones (−1 = flat). */
export interface Spelled {
  step: number;
  alter: number;
}

/** A spelled pitch. Octave 4 holds middle C (C4 = MIDI 60). */
export interface Pitch extends Spelled {
  octave: number;
}

/** `steps` counts letters (a third is 2); `semis` counts semitones (a minor third is 3). */
export interface Interval {
  steps: number;
  semis: number;
}

const LETTERS = "CDEFGAB";
export const STEP_SEMIS = [0, 2, 4, 5, 7, 9, 11] as const;

export const mod = (n: number, m: number) => ((n % m) + m) % m;

export const pcOf = (s: Spelled) => mod(STEP_SEMIS[s.step]! + s.alter, 12);
export const midiOf = (p: Pitch) => 12 * (p.octave + 1) + STEP_SEMIS[p.step]! + p.alter;

export function nameOf(s: Spelled): string {
  const acc = s.alter > 0 ? "#".repeat(s.alter) : "b".repeat(-s.alter);
  return LETTERS[s.step]! + acc;
}
export const pitchName = (p: Pitch) => nameOf(p) + p.octave;

export function parseSpelled(text: string): Spelled {
  const m = /^([A-Ga-g])([#b]*)$/.exec(text.trim());
  if (!m) throw new Error(`compose: "${text}" is not a note name (a letter A to G, then # or b)`);
  const acc = m[2]!;
  return { step: LETTERS.indexOf(m[1]!.toUpperCase()), alter: acc.startsWith("#") ? acc.length : -acc.length };
}

export function parsePitch(text: string): Pitch {
  const m = /^([A-Ga-g][#b]*)(-?\d+)$/.exec(text.trim());
  if (!m) throw new Error(`compose: "${text}" is not a pitch (a note name and its octave, as in "Bb3")`);
  return { ...parseSpelled(m[1]!), octave: Number(m[2]) };
}

/** A MIDI number from a number or a pitch name. */
export const toMidi = (p: number | string): number => (typeof p === "number" ? p : midiOf(parsePitch(p)));

const QUALITY_OF_PERFECT: Record<string, number> = { d: -1, P: 0, A: 1 };
const QUALITY_OF_MAJOR: Record<string, number> = { d: -2, m: -1, M: 0, A: 1 };

/** An interval by its name: `P5`, `m3`, `M9`, `A4`, `d7`. */
export function parseInterval(text: string): Interval {
  const m = /^([dmMPA])(\d+)$/.exec(text.trim());
  if (!m) throw new Error(`compose: "${text}" is not an interval (as in "m3", "P5", "A4")`);
  const steps = Number(m[2]) - 1;
  const simple = steps % 7;
  const perfect = simple === 0 || simple === 3 || simple === 4;
  const offset = (perfect ? QUALITY_OF_PERFECT : QUALITY_OF_MAJOR)[m[1]!];
  if (offset === undefined) throw new Error(`compose: "${text}": a ${perfect ? "perfect" : "major or minor"} interval cannot be "${m[1]}"`);
  return { steps, semis: STEP_SEMIS[simple]! + 12 * Math.floor(steps / 7) + offset };
}

export function transposeSpelled(s: Spelled, iv: Interval): Spelled {
  const total = s.step + iv.steps;
  const step = mod(total, 7);
  const natural = STEP_SEMIS[step]! + 12 * Math.floor(total / 7) - STEP_SEMIS[s.step]!;
  return { step, alter: s.alter + iv.semis - natural };
}

export function transposePitch(p: Pitch, iv: Interval): Pitch {
  const s = transposeSpelled(p, iv);
  return { ...s, octave: p.octave + Math.floor((p.step + iv.steps) / 7) };
}

export function intervalBetween(a: Pitch, b: Pitch): Interval {
  return { steps: b.step + 7 * b.octave - (a.step + 7 * a.octave), semis: midiOf(b) - midiOf(a) };
}

/** The lowest pitch with this spelling at or above `midi`. */
export function spelledAbove(s: Spelled, midi: number): number {
  return midi + mod(pcOf(s) - midi, 12);
}

// A scale is the semitones of each degree above the tonic. Seven-note scales are also spelled, one letter a degree.
export const SCALES: Readonly<Record<string, readonly number[]>> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  "harmonic minor": [0, 2, 3, 5, 7, 8, 11],
  "melodic minor": [0, 2, 3, 5, 7, 9, 11],
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  "lydian dominant": [0, 2, 4, 6, 7, 9, 10],
  altered: [0, 1, 3, 4, 6, 8, 10],
  "phrygian dominant": [0, 1, 4, 5, 7, 8, 10],
  "major pentatonic": [0, 2, 4, 7, 9],
  "minor pentatonic": [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
  "whole tone": [0, 2, 4, 6, 8, 10],
  "diminished whole-half": [0, 2, 3, 5, 6, 8, 9, 11],
  "diminished half-whole": [0, 1, 3, 4, 6, 7, 9, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

/** A scale from the steps between its notes (`[2, 2, 1, 2, 2, 2, 1]` is major). The steps must fill one octave. */
export function scaleFromSteps(steps: readonly number[]): number[] {
  const semis = [0];
  for (const s of steps.slice(0, -1)) semis.push(semis[semis.length - 1]! + s);
  if (steps.reduce((a, b) => a + b, 0) !== 12) throw new Error(`compose: the steps ${steps.join(" ")} do not add to an octave`);
  return semis;
}

export interface Key {
  tonic: Spelled;
  /** The scale's name, or `steps` when it was given as steps. */
  mode: string;
  /** Semitones of each degree above the tonic. */
  semis: readonly number[];
  /** The scale's notes by name. A scale that does not have seven notes is spelled from its semitones. */
  spelled: readonly Spelled[];
  /** True when the third degree is a minor third: chord numerals read against the natural minor scale. */
  minor: boolean;
}

const SHARP_SPELLING: readonly Spelled[] = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6].map((step, pc) => ({ step, alter: pc - STEP_SEMIS[step]! }));
const FLAT_SPELLING: readonly Spelled[] = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6].map((step, pc) => ({ step, alter: pc - STEP_SEMIS[step]! }));

export function makeKey(tonic: Spelled, mode: string, semis: readonly number[]): Key {
  const flat = tonic.alter < 0 || (tonic.alter === 0 && [3].includes(tonic.step)) || (semis.includes(3) && !semis.includes(4) && tonic.alter <= 0 && [0, 2, 3, 4].includes(tonic.step));
  const spelled =
    semis.length === 7
      ? semis.map((s, i) => {
          const step = mod(tonic.step + i, 7);
          const natural = STEP_SEMIS[step]! + (tonic.step + i >= 7 ? 12 : 0) - STEP_SEMIS[tonic.step]!;
          return { step, alter: tonic.alter + s - natural };
        })
      : semis.map((s) => (flat ? FLAT_SPELLING : SHARP_SPELLING)[mod(pcOf(tonic) + s, 12)]!);
  return { tonic, mode, semis, spelled, minor: semis.includes(3) && !semis.includes(4) };
}

/** A key by name: `"D minor"`, `"Bb"` (major), `"F# dorian"`, and the short form of a harmony line, where a
 *  lower-case tonic is minor (`"d"`). */
export function parseKey(text: string | { tonic: string; steps: readonly number[] }): Key {
  if (typeof text !== "string") return makeKey(parseSpelled(text.tonic), "steps", scaleFromSteps(text.steps));
  const m = /^([A-Ga-g][#b]*)(?:\s+(.+))?$/.exec(text.trim());
  if (!m) throw new Error(`compose: "${text}" is not a key (a tonic, then a scale, as in "D minor" or "F# dorian")`);
  const mode = (m[2] ?? (m[1]![0] === m[1]![0]!.toLowerCase() ? "minor" : "major")).toLowerCase();
  const semis = SCALES[mode];
  if (!semis) throw new Error(`compose: "${text}": no scale is named "${mode}" (${Object.keys(SCALES).join(", ")})`);
  return makeKey(parseSpelled(m[1]!), mode, semis);
}

export const keyName = (k: Key) => `${nameOf(k.tonic)} ${k.mode}`;

/** The MIDI number of the tonic in an octave (`tonicMidi(D minor, 4)` is D4 = 62). */
export const tonicMidi = (key: Key, octave: number) => 12 * (octave + 1) + pcOf(key.tonic);

/** A scale degree to a MIDI number. `degree` counts scale steps from the tonic of `octave` (0 is the tonic, 7 the
 *  tonic above in a seven-note scale, −1 the note under the tonic); `alter` is semitones added after. */
export function degreeToMidi(key: Key, degree: number, octave: number, alter = 0): number {
  const n = key.semis.length;
  return tonicMidi(key, octave) + 12 * Math.floor(degree / n) + key.semis[mod(degree, n)]! + alter;
}

/** The inverse of `degreeToMidi`. A pitch outside the scale is the degree under it, raised. */
export function midiToDegree(key: Key, midi: number, octave: number): { degree: number; alter: number } {
  const n = key.semis.length;
  const rel = midi - tonicMidi(key, octave);
  const oct = Math.floor(rel / 12);
  const within = mod(rel, 12);
  let index = 0;
  for (let i = 0; i < n; i++) if (key.semis[i]! <= within) index = i;
  return { degree: oct * n + index, alter: within - key.semis[index]! };
}

/** The spelling of a MIDI number in a key: the scale's own name for a scale note; outside the scale, a raised note
 *  in a sharp key and a lowered one in a flat key. */
export function spellMidi(key: Key, midi: number): Pitch {
  const pc = mod(midi, 12);
  const inScale = key.spelled.find((s) => pcOf(s) === pc);
  const flat = key.spelled.some((s) => s.alter < 0);
  const s = inScale ?? (flat ? FLAT_SPELLING : SHARP_SPELLING)[pc]!;
  return { ...s, octave: Math.floor((midi - STEP_SEMIS[s.step]! - s.alter) / 12) - 1 };
}

/** True when the pitch class is a note of the key's scale. */
export const inKey = (key: Key, midi: number) => key.semis.includes(mod(midi - pcOf(key.tonic), 12));

/** Steps on the circle of fifths between two pitch classes, 0 to 6. */
export function fifthsBetween(a: number, b: number): number {
  const steps = mod((b - a) * 7, 12);
  return Math.min(steps, 12 - steps);
}
