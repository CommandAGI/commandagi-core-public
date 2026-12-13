// The tension terms rank known cases as their sources do, and `describe` puts the measured curve beside the one a
// section intends.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/tension.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { describe } from "./describe";
import { expand } from "./expand";
import { invention } from "./fixtures/invention";
import { quartet } from "./fixtures/quartet";
import type { Score } from "./score";
import { harmonicTension, melodicSurprise, parseTension, roughness, syncopation, tensionCurve } from "./tension";
import { parseKey } from "./theory";
import { parseChord } from "./theory-chords";
import { parseMeter } from "./theory-meter";

const C = parseKey("C");
const tension = (chord: string, key = C, home = C) => harmonicTension(parseChord(chord, key), key, home);

test("harmonic tension: Lerdahl's distances from the tonic, the dominant seventh above the tonic, the tritone substitute above the dominant", () => {
  // Tonal Pitch Space, ch. 2: from I, the distance to V and to IV is 5, to vi is 7, to ii is 8.
  assert.deepEqual(["I", "V", "IV", "vi", "ii"].map((c) => tension(c)), [0, 5, 5, 7, 8]);
  assert.ok(tension("V7") > tension("V"));
  assert.ok(tension("V7") > tension("I"));
  assert.ok(tension("bII7") > tension("V7"), "the tritone substitute is further from the tonic than the dominant it stands for");
  assert.ok(tension("V6") > tension("V"), "an inversion is less stable than root position");
  assert.ok(tension("viio7") > tension("V7"));
  // The same chord is further away when its key is: V of G against the home key C.
  const G = parseKey("G");
  assert.ok(tension("V", G, C) > tension("V", C, C));
  assert.equal(tension("i", parseKey("A minor"), parseKey("A minor")), 0);
});

test("roughness: a semitone is rougher than a third, a third than a fifth, a fifth than an octave; low is rougher than high", () => {
  const dyad = (semitones: number, low = 60) => roughness([low, low + semitones]);
  assert.ok(dyad(1) > dyad(4) && dyad(4) > dyad(7) && dyad(7) > dyad(12));
  assert.ok(dyad(6) > dyad(7), "a tritone is rougher than a fifth");
  assert.ok(dyad(4, 36) > dyad(4, 60), "the same third is rougher two octaves lower");
  assert.ok(roughness([55, 59, 62, 65]) > roughness([55, 59, 62]), "a dominant seventh is rougher than its triad");
  assert.equal(roughness([60]), 0);
});

test("melodic expectation: after a leap, going on by leap is less expected than turning back by step; a step is expected", () => {
  assert.ok(melodicSurprise(60, 69, 74) > melodicSurprise(60, 69, 67));
  assert.ok(melodicSurprise(60, 62, 74) > melodicSurprise(60, 62, 64));
  assert.ok(melodicSurprise(60, 64, 60) < melodicSurprise(60, 64, 55), "a return to the first note is expected");
});

test("syncopation: none on the beats, some off them, and the tresillo more than two halves", () => {
  const four = parseMeter("4/4");
  assert.equal(syncopation([0, 1, 2, 3], four), 0);
  assert.ok(syncopation([0.5, 1.5, 2.5, 3.5], four) > 0);
  assert.ok(syncopation([0, 1.5, 3], four) > syncopation([0, 2], four));
  assert.equal(syncopation([0, 1.5], parseMeter("6/8")), 0);
});

const cadence: Score = {
  key: "C",
  meter: "4/4",
  tempo: 100,
  players: [{ name: "piano", family: "keyboard" }],
  sections: [
    {
      name: "A",
      bars: 4,
      harmony: "I | IV | V7 | I",
      tension: "0.1 0.6@3 0.1",
      phrases: [{ bars: "1-4", dynamics: "p < f > p" }],
      voices: [
        { player: "piano", name: "right", role: "melody", octave: 4, content: [{ type: "notes", line: "3:2 5:2 | 6:4 5:8 6 1':2 | 7:8 2' 4' 2' 7:8 5 4 2 | 1:1" }] },
        { player: "piano", name: "left", role: "comp", content: [{ type: "accompany", pattern: "block" }] },
      ],
    },
  ],
};

test("the curve of a cadence: the harmony's tension rises to the dominant and resolves; each term is reported", () => {
  const curve = tensionCurve(expand(cadence));
  assert.deepEqual(curve.map((t) => t.bar), [1, 2, 3, 4]);
  assert.equal(curve[0]!.harmonic, 0);
  assert.ok(curve[2]!.harmonic > curve[1]!.harmonic && curve[2]!.harmonic > curve[3]!.harmonic);
  assert.equal(curve[3]!.harmonic, 0, "the cadence resolves");
  assert.ok(curve[2]!.density > curve[0]!.density, "the bar of eighths is denser than the bar of halves");
  assert.ok(curve[2]!.roughness > curve[3]!.roughness, "the dominant seventh with the melody on its seventh is rougher than the tonic");
  assert.ok(curve[2]!.loudness > curve[0]!.loudness && curve[2]!.loudness > curve[3]!.loudness, "the hairpin");
  assert.ok(curve[2]!.total > curve[0]!.total && curve[2]!.total > curve[3]!.total);
  for (const t of curve) for (const term of [t.harmonic, t.roughness, t.melodic, t.density, t.syncopation, t.register, t.loudness, t.total]) assert.ok(term >= 0 && term <= 1);
});

test("a section's intended tension is a small curve, and `describe` says how the measured one follows it and where they part", () => {
  assert.deepEqual(parseTension("0.3 0.8@6 0.4", 8), [[0, 0.3], [5, 0.8], [7, 0.4]]);
  assert.deepEqual(parseTension("0.5", 8), [[0, 0.5]]);
  assert.throws(() => parseTension("rising", 8), /not a value from 0 to 1/);
  const followed = describe(cadence);
  assert.deepEqual(followed.tension.map((t) => t.intended), [0.1, 0.35, 0.6, 0.1]);
  assert.ok(followed.intention!.agreement > 0.6, `the cadence follows its intention: r = ${followed.intention!.agreement}`);
  // The same music with the opposite intention: the agreement is negative and the bars that part are named.
  const opposed = describe({ ...cadence, sections: [{ ...cadence.sections[0]!, tension: "0.9 0.0@3 0.9" }] });
  assert.ok(opposed.intention!.agreement < -0.6);
  assert.deepEqual(opposed.intention!.parts.map((p) => p.bar), [1, 3, 4]);
  assert.equal(opposed.intention!.parts[0]!.intended, 0.9);
});

test("the fixtures follow the tension they declare", () => {
  for (const fixture of [invention, quartet]) {
    const d = describe(fixture);
    assert.equal(d.tension.length, d.bars);
    assert.ok(d.intention!.agreement > 0.7, `${fixture.name}: r = ${d.intention!.agreement}`);
    assert.ok(d.intention!.parts.length <= 1, `${fixture.name}: parts at bars ${d.intention!.parts.map((p) => p.bar).join(", ")}`);
  }
});
