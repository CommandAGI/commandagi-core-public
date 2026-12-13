// Chords from two grammars: chord symbols (`Dm7b5/Ab`, `G13#11`) and Roman numerals read in a key (`V7/V`, `iv6`,
// `bII6`, `viio7`, `I64`). A harmony line is bars of either, with key changes. The numerals follow Kostka & Payne,
// "Tonal Harmony": the case is the triad's quality, an upper-case numeral with 7 is a major-minor (dominant)
// seventh, `M7` is a major seventh, a lower-case numeral with 7 is a minor seventh, and the figures 6, 64, 65, 43
// and 42 are the inversions.

import { type Key, type Spelled, STEP_SEMIS, SCALES, makeKey, mod, nameOf, parseKey, parseSpelled, pcOf, transposeSpelled } from "./theory";

export interface Chord {
  /** As it was written. */
  symbol: string;
  root: Spelled;
  /** The notes in stack order: root, third, fifth, seventh, then the extensions. */
  tones: readonly Spelled[];
  /** The chord degree of each tone (1, 3, 5, 7, 9, 11, 13; 4 or 2 in a suspension; 6 in a sixth chord). */
  degrees: readonly number[];
  bass: Spelled;
  /** Which tone is in the bass (0 is root position). −1: the bass is not a note of the chord. */
  inversion: number;
  triad: "major" | "minor" | "diminished" | "augmented" | "suspended";
  /** The key the chord was read in: the local key of a secondary chord. None for a bare chord symbol. */
  key?: Key;
  /** True when it was written as a numeral. */
  roman: boolean;
}

const MAJOR = SCALES.major!;
const degreeInterval = (degree: number, alter: number) => ({ steps: degree - 1, semis: MAJOR[(degree - 1) % 7]! + 12 * Math.floor((degree - 1) / 7) + alter });

function build(symbol: string, root: Spelled, stack: Map<number, number>, bass: Spelled | number | undefined, key: Key | undefined, roman: boolean): Chord {
  const order = [1, 3, 2, 4, 5, 6, 7, 9, 11, 13];
  const degrees = order.filter((d) => stack.has(d));
  const tones = degrees.map((d) => transposeSpelled(root, degreeInterval(d, stack.get(d)!)));
  let bassTone = root;
  let inversion = 0;
  if (typeof bass === "number") {
    if (bass >= tones.length) throw new Error(`compose: "${symbol}": the chord has no tone for that inversion`);
    inversion = bass;
    bassTone = tones[bass]!;
  } else if (bass) {
    bassTone = bass;
    inversion = tones.findIndex((t) => pcOf(t) === pcOf(bass));
  }
  const third = stack.get(3);
  const fifth = stack.get(5);
  const triad = third === undefined ? "suspended" : third === -1 ? (fifth === -1 ? "diminished" : "minor") : fifth === 1 ? "augmented" : "major";
  return { symbol, root, tones, degrees, bass: bassTone, inversion, triad, key, roman };
}

/** The tone stack of a chord symbol's suffix (everything after the root, without a slash bass): degree → semitones
 *  of alteration against the major scale on the root. */
function stackOf(suffix: string, whole: string): Map<number, number> {
  const stack = new Map<number, number>([[1, 0], [3, 0], [5, 0]]);
  let s = suffix.replace(/[()\s,]/g, "");
  const take = (re: RegExp) => {
    const m = re.exec(s);
    if (m) s = s.slice(m[0].length);
    return m;
  };
  let majorSeventh = false;
  let diminished = false;
  // A triangle alone is a major seventh chord; "maj" or "M" alone is the plain major triad.
  if (take(/^Δ/)) {
    majorSeventh = true;
    if (!/^\d/.test(s)) stack.set(7, 0);
  } else if (take(/^(maj|Maj|ma|M)(?=\d|$)/)) majorSeventh = true;
  else if (take(/^(min|mi|m|-)(?!aj)/)) stack.set(3, -1);
  else if (take(/^(dim|o|°)/)) {
    stack.set(3, -1).set(5, -1);
    diminished = true;
  } else if (take(/^ø/)) stack.set(3, -1).set(5, -1).set(7, -1);
  else if (take(/^(aug|\+)/)) stack.set(5, 1);
  if (take(/^(maj|Maj|ma|M|Δ)(?=\d)/)) majorSeventh = true;
  const ext = take(/^(69|6|7|9|11|13|5)/);
  if (ext) {
    const n = ext[1]!;
    if (n === "5") stack.delete(3);
    else if (n === "6" || n === "69") {
      stack.set(6, 0);
      if (n === "69") stack.set(9, 0);
    } else {
      stack.set(7, diminished ? -2 : majorSeventh ? 0 : -1);
      if (n !== "7") stack.set(9, 0);
      // A natural eleventh over a major third is left out of a 13 chord, as jazz texts spell it; an 11 chord states it.
      if (n === "11" || (n === "13" && stack.get(3) === -1)) stack.set(11, 0);
      if (n === "13") stack.set(13, 0);
    }
  }
  while (s.length > 0) {
    let m: RegExpExecArray | null;
    if ((m = take(/^sus(2|4)?/))) {
      stack.delete(3);
      stack.set(m[1] === "2" ? 2 : 4, 0);
    } else if ((m = take(/^add(\d+)/))) stack.set(Number(m[1]), 0);
    else if ((m = take(/^no(\d+)/))) stack.delete(Number(m[1]));
    else if (take(/^alt/)) {
      stack.delete(5);
      stack.set(7, -1).set(9, -1).set(11, 1).set(13, -1);
    } else if ((m = take(/^([b#])(\d+)/))) {
      const d = Number(m[2]);
      if (![5, 9, 11, 13, 6].includes(d)) throw new Error(`compose: "${whole}": "${m[0]}" is not an alteration of a chord tone`);
      if (d !== 5 && d !== 6 && !stack.has(7)) stack.set(7, majorSeventh ? 0 : -1);
      stack.set(d, m[1] === "#" ? 1 : -1);
    } else if (take(/^(maj|M)7/)) stack.set(7, 0);
    else if (take(/^7/)) stack.set(7, diminished ? -2 : -1);
    else throw new Error(`compose: "${whole}": "${s}" is not part of a chord symbol`);
  }
  return stack;
}

/** A chord symbol: a root, a quality, extensions and alterations, and a bass after a slash. */
export function parseChordSymbol(text: string, key?: Key): Chord {
  const m = /^([A-G][#b]*)([^/]*)(?:\/([A-G][#b]*))?$/.exec(text.trim());
  if (!m) throw new Error(`compose: "${text}" is not a chord symbol`);
  return build(text.trim(), parseSpelled(m[1]!), stackOf(m[2]!, text), m[3] ? parseSpelled(m[3]) : undefined, key, false);
}

const NUMERALS = ["i", "ii", "iii", "iv", "v", "vi", "vii"];
const ROMAN = /^([b#]*)(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)(o|°|ø|\+)?(M7|maj7)?(\d*)((?:[b#]\d+|add\d+|sus\d?)*)(?:\/(.+))?$/;
const INVERSION: Record<string, [number, string]> = { "": [0, ""], "6": [1, ""], "64": [2, ""], "7": [0, "7"], "65": [1, "7"], "43": [2, "7"], "42": [3, "7"], "2": [3, "7"], "9": [0, "9"], "11": [0, "11"], "13": [0, "13"] };

/** The scale a numeral's root is read from: the key's own seven notes; natural minor for a minor key. */
function degreeRoot(key: Key, index: number): Spelled {
  if (key.spelled.length === 7 && !["harmonic minor", "melodic minor"].includes(key.mode)) return key.spelled[index]!;
  return makeKey(key.tonic, "x", key.minor ? SCALES.minor! : SCALES.major!).spelled[index]!;
}

/** The key a numeral tonicizes: major on an upper-case numeral, minor on a lower-case one. */
function keyOfNumeral(text: string, key: Key): Key {
  const m = ROMAN.exec(text);
  if (!m) throw new Error(`compose: "${text}" is not a Roman numeral`);
  const local = m[7] ? keyOfNumeral(m[7], key) : key;
  const upper = m[2] === m[2]!.toUpperCase();
  const root = alterRoot(local, m[1]!, m[2]!, m[3]);
  return makeKey(root, upper ? "major" : "minor", upper ? SCALES.major! : SCALES.minor!);
}

function alterRoot(key: Key, accidentals: string, numeral: string, mark: string | undefined): Spelled {
  const index = NUMERALS.indexOf(numeral.toLowerCase());
  const base = degreeRoot(key, index);
  let alter = accidentals.startsWith("#") ? accidentals.length : -accidentals.length;
  // In a minor key the diminished chord on seven stands on the leading tone, not on the subtonic.
  if (key.minor && index === 6 && (mark === "o" || mark === "°" || mark === "ø") && accidentals === "" && mod(pcOf(base) - pcOf(key.tonic), 12) === 10) alter = 1;
  return { step: base.step, alter: base.alter + alter };
}

const AUGMENTED_SIXTHS: Record<string, readonly [number, number][]> = {
  // [scale degree from 0, semitones above the tonic]: flat six, the tonic, (two or flat three), sharp four.
  It6: [[5, 8], [0, 0], [3, 6]],
  Fr6: [[5, 8], [0, 0], [1, 2], [3, 6]],
  Ger6: [[5, 8], [0, 0], [2, 3], [3, 6]],
};

/** A Roman numeral in a key. Also `N` and `N6` (the Neapolitan), `It6`, `Fr6`, `Ger6` (the augmented sixths) and
 *  `Cad64` (the cadential six-four). */
export function parseRoman(text: string, key: Key): Chord {
  const t = text.trim();
  if (t === "N" || t === "N6") return { ...parseRoman(t === "N" ? "bII" : "bII6", key), symbol: t };
  if (t === "Cad64") return { ...parseRoman(key.minor ? "i64" : "I64", key), symbol: t };
  const sixth = AUGMENTED_SIXTHS[t];
  if (sixth) {
    const tones = sixth.map(([degree, semis]) => {
      const step = mod(key.tonic.step + degree, 7);
      const natural = STEP_SEMIS[step]! + (key.tonic.step + degree >= 7 ? 12 : 0) - STEP_SEMIS[key.tonic.step]!;
      return { step, alter: key.tonic.alter + semis - natural };
    });
    return { symbol: t, root: tones[0]!, tones, degrees: tones.map((_, i) => [1, 3, 5, 6][i]!), bass: tones[0]!, inversion: 0, triad: "major", key, roman: true };
  }
  const m = ROMAN.exec(t);
  if (!m) throw new Error(`compose: "${text}" is not a Roman numeral (as in "V7", "iv6", "bII6", "viio7", "V7/V")`);
  const local = m[7] ? keyOfNumeral(m[7], key) : key;
  const [, accidentals, numeral, mark, major7, figure, alterations] = m;
  const figured = INVERSION[figure!];
  if (!figured) throw new Error(`compose: "${text}": "${figure}" is not a figure (6, 64, 7, 65, 43, 42, 9, 11, 13)`);
  const [inversion, extension] = figured;
  const upper = numeral === numeral!.toUpperCase();
  let suffix: string;
  if (mark === "ø") suffix = "m7b5";
  else if (mark === "o" || mark === "°") suffix = extension ? "dim7" : "dim";
  else {
    const seventh = major7 ? `maj${extension || "7"}` : extension;
    suffix = (mark === "+" ? "aug" : upper ? "" : "m") + seventh;
  }
  if ((mark === "o" || mark === "°" || mark === "ø") && extension && extension !== "7") throw new Error(`compose: "${text}": write a diminished chord's extensions as alterations`);
  const root = alterRoot(local, accidentals!, numeral!, mark);
  return build(t, root, stackOf(suffix + alterations, text), inversion, local, true);
}

/** A chord in either grammar. A chord symbol starts with an upper-case note letter; anything else is a numeral. */
export function parseChord(text: string, key: Key): Chord {
  const t = text.trim();
  if (/^(N6?|It6|Fr6|Ger6|Cad64)$/.test(t) || !/^[A-G]/.test(t)) return parseRoman(t, key);
  return parseChordSymbol(t, key);
}

export const chordPcs = (chord: Chord): number[] => chord.tones.map(pcOf);
export const chordNames = (chord: Chord): string[] => chord.tones.map(nameOf);
const toneAlter = (chord: Chord, degree: number): number | undefined => {
  const i = chord.degrees.indexOf(degree);
  if (i < 0) return undefined;
  return mod(pcOf(chord.tones[i]!) - pcOf(chord.root), 12) - MAJOR[(degree - 1) % 7]!;
};

/** The scale a line plays over a chord: the key's own scale when the chord lies in it, else the scale jazz theory
 *  pairs with the chord's quality (Levine, "The Jazz Theory Book", ch. 3). Pitch classes, from the chord's root. */
export function chordScale(chord: Chord, key?: Key): { name: string; pcs: number[] } {
  const pcs = chordPcs(chord);
  if (key && pcs.every((pc) => key.semis.includes(mod(pc - pcOf(key.tonic), 12)))) {
    return { name: `${nameOf(key.tonic)} ${key.mode}`, pcs: key.semis.map((s) => mod(pcOf(key.tonic) + s, 12)) };
  }
  const seventh = toneAlter(chord, 7);
  const altered = (d: number) => {
    const a = toneAlter(chord, d);
    return a !== undefined && a !== 0;
  };
  let name: string;
  if (chord.triad === "diminished") name = seventh === -1 ? "locrian" : "diminished whole-half";
  else if (chord.triad === "augmented") name = seventh === 0 ? "lydian" : "whole tone";
  else if (chord.triad === "minor") name = seventh === 0 ? "melodic minor" : "dorian";
  else if (seventh === -1) {
    const b9 = toneAlter(chord, 9) === -1;
    const s9 = toneAlter(chord, 9) === 1;
    if ((b9 || s9) && (altered(5) || toneAlter(chord, 13) === -1)) name = "altered";
    else if (b9 || s9) name = "diminished half-whole";
    else if (toneAlter(chord, 11) === 1) name = "lydian dominant";
    else name = "mixolydian";
  } else name = toneAlter(chord, 11) === 1 ? "lydian" : "major";
  return { name: `${nameOf(chord.root)} ${name}`, pcs: SCALES[name]!.map((s) => mod(pcOf(chord.root) + s, 12)) };
}

/** One chord of a harmony line: where it sounds in its bar, as fractions of the bar. */
export interface HarmonySlot {
  chord: Chord;
  /** The key in force (after a key change or a pivot in the line). */
  key: Key;
  from: number;
  to: number;
  /** A pivot chord's name in the key it leaves (`vi` in `vi=G:ii`). */
  pivotFrom?: string;
  /** The chord goes on from the bar before (a `.` at the start of a bar): it is not struck again. */
  held?: true;
}

/** A harmony line: bars between `|`, chords in a bar share it equally, `.` holds the chord before it for one more
 *  share, `%` repeats the bar before. `G:` changes the key (lower case is minor: `d:`). `vi=G:ii` is a pivot: the
 *  chord is vi in the key it leaves and ii in G, and both names must be the same notes. */
export function parseHarmony(line: string, key: Key): { bars: HarmonySlot[][]; endKey: Key } {
  const bars: HarmonySlot[][] = [];
  let current = key;
  let last: HarmonySlot | undefined;
  const cells = line.trim().replace(/^\|/, "").replace(/\|\s*$/, "").split("|");
  for (const cell of cells) {
    const tokens = cell.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 1 && tokens[0] === "%") {
      const before = bars[bars.length - 1];
      if (!before) throw new Error(`compose: harmony "${line}": "%" has no bar before it to repeat`);
      bars.push(before.map((s) => ({ ...s, held: undefined })));
      continue;
    }
    const sounding = tokens.filter((t) => !/^[A-Ga-g][#b]*:$/.test(t));
    if (sounding.length === 0) throw new Error(`compose: harmony "${line}": a bar has no chord`);
    const share = 1 / sounding.length;
    const bar: HarmonySlot[] = [];
    let index = 0;
    for (const token of tokens) {
      if (/^[A-Ga-g][#b]*:$/.test(token)) {
        current = parseKey(token.slice(0, -1));
        continue;
      }
      if (token === ".") {
        if (!last) throw new Error(`compose: harmony "${line}": "." has no chord before it to hold`);
        const held = bar[bar.length - 1];
        if (held) held.to += share;
        else bar.push({ ...last, from: 0, to: share, pivotFrom: undefined, held: true });
      } else {
        const pivot = /^([^=]+)=([A-Ga-g][#b]*):(.+)$/.exec(token);
        let slot: HarmonySlot;
        if (pivot) {
          const leaving = parseChord(pivot[1]!, current);
          current = parseKey(pivot[2]!);
          const chord = parseChord(pivot[3]!, current);
          const same = (a: number[], b: number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
          if (!same(chordPcs(leaving), chordPcs(chord))) {
            throw new Error(`compose: pivot "${token}": ${pivot[1]} is ${chordNames(leaving).join(" ")} and ${pivot[3]} in ${pivot[2]} is ${chordNames(chord).join(" ")}; a pivot chord is the same notes in both keys`);
          }
          slot = { chord, key: current, from: index * share, to: (index + 1) * share, pivotFrom: pivot[1] };
        } else slot = { chord: parseChord(token, current), key: current, from: index * share, to: (index + 1) * share };
        bar.push(slot);
        last = slot;
      }
      index++;
    }
    bars.push(bar);
  }
  return { bars, endKey: current };
}
