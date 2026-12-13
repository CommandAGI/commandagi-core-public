// Theory against textbook facts: the spelled notes of chords and of Roman numerals in several keys (Kostka & Payne,
// "Tonal Harmony"; Levine, "The Jazz Theory Book"), intervals, scales, meters, and the degree arithmetic motifs use.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/theory.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { degreeToMidi, midiToDegree, nameOf, parseInterval, parseKey, parsePitch, parseSpelled, pitchName, scaleFromSteps, spellMidi, transposeSpelled, midiOf } from "./theory";
import { chordNames, chordScale, parseChord, parseChordSymbol, parseHarmony, parseRoman } from "./theory-chords";
import { metricWeight, parseMeter, parsePlace } from "./theory-meter";

const spell = (text: string, key = "C") => chordNames(parseChord(text, parseKey(key))).join(" ");
const bass = (text: string, key = "C") => nameOf(parseChord(text, parseKey(key)).bass);

test("intervals keep the letter: a minor third above D is F, an augmented fourth above F# is B#, a diminished seventh above C is Bbb", () => {
  const up = (note: string, iv: string) => nameOf(transposeSpelled(parseSpelled(note), parseInterval(iv)));
  assert.equal(up("D", "m3"), "F");
  assert.equal(up("F#", "A4"), "B#");
  assert.equal(up("C", "d7"), "Bbb");
  assert.equal(up("Bb", "M9"), "C");
  assert.equal(midiOf(parsePitch("C4")), 60);
  assert.equal(midiOf(parsePitch("A4")), 69);
});

test("scales are spelled one letter a degree, and a scale can be given as steps", () => {
  const names = (key: string) => parseKey(key).spelled.map(nameOf).join(" ");
  assert.equal(names("D minor"), "D E F G A Bb C");
  assert.equal(names("F# major"), "F# G# A# B C# D# E#");
  assert.equal(names("Eb dorian"), "Eb F Gb Ab Bb C Db");
  assert.equal(names("A harmonic minor"), "A B C D E F G#");
  assert.deepEqual(scaleFromSteps([2, 1, 2, 2, 2, 1, 2]), [0, 2, 3, 5, 7, 9, 10]);
  assert.deepEqual(parseKey({ tonic: "D", steps: [2, 1, 2, 2, 2, 1, 2] }).semis, parseKey("D dorian").semis);
  assert.throws(() => scaleFromSteps([2, 2, 2]), /octave/);
});

test("chord symbols spell their notes", () => {
  assert.equal(spell("Dm7b5/Ab"), "D F Ab C");
  assert.equal(bass("Dm7b5/Ab"), "Ab");
  assert.equal(spell("G13#11"), "G B D F A C# E");
  assert.equal(spell("Cmaj7"), "C E G B");
  assert.equal(spell("CΔ"), "C E G B");
  assert.equal(spell("F#dim7"), "F# A C Eb");
  assert.equal(spell("Ebm6"), "Eb Gb Bb C");
  assert.equal(spell("Bb7b9"), "Bb D F Ab Cb");
  assert.equal(spell("Asus4"), "A D E");
  assert.equal(spell("E7#9"), "E G# B D F##");
  assert.equal(spell("Am(maj7)"), "A C E G#");
  assert.equal(spell("C69"), "C E G A D");
  assert.equal(spell("Db+"), "Db F A");
  assert.throws(() => parseChordSymbol("Cq7"), /not part of a chord symbol/);
});

test("Roman numerals in a major key: diatonic, inverted, secondary and borrowed chords", () => {
  assert.equal(spell("V7"), "G B D F");
  assert.equal(spell("ii65", "Eb"), "F Ab C Eb");
  assert.equal(bass("ii65", "Eb"), "Ab");
  assert.equal(spell("V43", "Eb"), "Bb D F Ab");
  assert.equal(bass("V43", "Eb"), "F");
  assert.equal(spell("I64"), "C E G");
  assert.equal(bass("I64"), "G");
  assert.equal(spell("V7/V"), "D F# A C");
  assert.equal(spell("V7/ii", "A"), "F# A# C# E");
  assert.equal(spell("viio7/V", "F"), "B D F Ab");
  assert.equal(spell("viio7"), "B D F Ab");
  assert.equal(spell("viiø7"), "B D F A");
  assert.equal(spell("IVM7"), "F A C E");
  assert.equal(spell("iv"), "F Ab C");
  assert.equal(spell("bVI"), "Ab C Eb");
  assert.equal(spell("bVII"), "Bb D F");
  assert.equal(spell("bII6"), "Db F Ab");
  assert.equal(bass("bII6"), "F");
  assert.equal(spell("bII7"), "Db F Ab Cb");
  assert.equal(spell("It6"), "Ab C F#");
});

test("Roman numerals in a minor key read against natural minor, with the leading-tone chord on the raised seventh", () => {
  assert.equal(spell("iv6", "D minor"), "G Bb D");
  assert.equal(bass("iv6", "D minor"), "Bb");
  assert.equal(spell("V7", "D minor"), "A C# E G");
  assert.equal(spell("viio7", "D minor"), "C# E G Bb");
  assert.equal(spell("VII", "D minor"), "C E G");
  assert.equal(spell("VI", "D minor"), "Bb D F");
  assert.equal(spell("iiø65", "D minor"), "E G Bb D");
  assert.equal(bass("iiø65", "D minor"), "G");
  assert.equal(spell("N6", "D minor"), "Eb G Bb");
  assert.equal(bass("N6", "D minor"), "G");
  assert.equal(spell("Ger6", "C minor"), "Ab C Eb F#");
  assert.equal(spell("Fr6", "A minor"), "F A B D#");
  assert.equal(bass("Cad64", "A minor"), "E");
  assert.throws(() => parseRoman("VIII", parseKey("C")), /not a Roman numeral/);
});

test("a harmony line shares each bar among its chords, holds with a dot, and changes key by a pivot", () => {
  const { bars, endKey } = parseHarmony("I . IV V | vi=G:ii | V7 | I | %", parseKey("C"));
  assert.equal(bars.length, 5);
  assert.deepEqual(bars[0]!.map((s) => [s.chord.symbol, s.from, s.to]), [["I", 0, 0.5], ["IV", 0.5, 0.75], ["V", 0.75, 1]]);
  assert.equal(chordNames(bars[1]![0]!.chord).join(" "), "A C E");
  assert.equal(bars[1]![0]!.pivotFrom, "vi");
  assert.equal(chordNames(bars[2]![0]!.chord).join(" "), "D F# A C");
  assert.equal(chordNames(bars[4]![0]!.chord).join(" "), "G B D");
  assert.equal(nameOf(endKey.tonic), "G");
  assert.throws(() => parseHarmony("I | IV=G:ii", parseKey("C")), /same notes in both keys/);
  const minor = parseHarmony("d: i | V7", parseKey("C"));
  assert.equal(chordNames(minor.bars[1]![0]!.chord).join(" "), "A C# E G");
});

test("the scale over a chord: the key's own when the chord lies in it, else the scale of the chord's quality", () => {
  const key = parseKey("C");
  assert.equal(chordScale(parseChord("G7", key), key).name, "C major");
  assert.equal(chordScale(parseChord("D7", key), key).name, "D mixolydian");
  assert.equal(chordScale(parseChord("Db7#11", key), key).name, "Db lydian dominant");
  assert.equal(chordScale(parseChord("F#m7b5", key), key).name, "F# locrian");
  assert.equal(chordScale(parseChord("G7b9", key), key).name, "G diminished half-whole");
  assert.deepEqual(chordScale(parseChord("D7", key), key).pcs, [2, 4, 6, 7, 9, 11, 0]);
});

test("meters: simple, compound and additive bars, and the weight of each place", () => {
  const six = parseMeter("6/8");
  assert.equal(six.barBeats, 3);
  assert.deepEqual(six.pulses, [0, 1.5]);
  assert.equal(six.division, 3);
  const seven = parseMeter("2+2+3/8");
  assert.equal(seven.barBeats, 3.5);
  assert.deepEqual(seven.pulses, [0, 1, 2]);
  const four = parseMeter("4/4");
  assert.deepEqual([0, 2, 1, 3, 0.5, 0.25].map((p) => metricWeight(four, p)), [0, -1, -2, -2, -3, -4]);
  const three = parseMeter("3/4");
  assert.deepEqual([0, 1, 2, 1.5].map((p) => metricWeight(three, p)), [0, -1, -1, -2]);
  assert.deepEqual([0, 1.5, 0.5, 1].map((p) => metricWeight(six, p)), [0, -1, -2, -2]);
  assert.deepEqual(parsePlace("8.3", three), { bar: 7, beat: 2 });
  assert.deepEqual(parsePlace("2.2+0.5", six), { bar: 1, beat: 2.25 });
});

test("scale degrees and pitches convert both ways, and a pitch is spelled as the key spells it", () => {
  const d = parseKey("D minor");
  assert.equal(degreeToMidi(d, 0, 4), 62);
  assert.equal(degreeToMidi(d, 2, 4), 65);
  assert.equal(degreeToMidi(d, -1, 4), 60);
  assert.equal(degreeToMidi(d, 6, 4, 1), 73);
  for (let midi = 40; midi < 90; midi++) {
    const { degree, alter } = midiToDegree(d, midi, 4);
    assert.equal(degreeToMidi(d, degree, 4, alter), midi);
  }
  assert.equal(pitchName(spellMidi(d, 70)), "Bb4");
  assert.equal(pitchName(spellMidi(parseKey("E"), 68)), "G#4");
  assert.equal(pitchName(spellMidi(parseKey("C"), 59)), "B3");
});
