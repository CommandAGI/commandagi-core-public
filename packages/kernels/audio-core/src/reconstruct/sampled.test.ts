// A reconstruction's candidates where sample sets are at hand (match.ts): a set stands in the place of the preset
// of its name, a table is held back against a recording, and what is tuned on a sampled part is what a mix asks of
// an instrument. The recordings here are a second of silence under a set's addresses: the rule reads which are there.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/reconstruct/sampled.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleKey, sampleSet } from "../instruments/index";
import type { Pcm } from "../performance";
import { CANDIDATES, CHORDS_SHARE, FAMILY, SYNTH_DB, TABLE_DB, candidatesFor, candidatesWith, chordShare, classDb, familyOf, inRange, knobsOf, oneVoice, sampledCandidates, stepped, sustains, written } from "./match";

const silence: Pcm = { sampleRate: 44100, channels: [new Float32Array(44100)] };
const having = (...sets: string[]): Record<string, Pcm> => Object.fromEntries(sets.map((set) => [sampleKey(set, sampleSet(set).zones[0]!.file), silence]));

test("a sampled set stands in the place of the preset of its name, and a kit is no candidate of a part", () => {
  assert.deepEqual(candidatesWith(undefined), [...CANDIDATES]);
  assert.deepEqual(sampledCandidates({}), []);
  const media = having("grandPiano", "uprightBass", "drumKit");
  const all = candidatesWith(media);
  assert.ok(all.includes("sampled:grandPiano") && !all.includes("grandPiano"));
  // A table with no set of its name stays, and a set with no preset of its name is one more candidate.
  assert.ok(all.includes("pianoFelt") && all.includes("violin") && all.includes("sampled:uprightBass"));
  assert.ok(!all.includes("sampled:drumKit") && !all.includes("sampled:violin"));
  assert.deepEqual(candidatesFor(["keys"], media).sort(), ["electricPiano", "harpsichord", "pianoFelt", "sampled:grandPiano"]);
  assert.equal(FAMILY["sampled:uprightBass"], "bass");
  assert.equal(familyOf({ kind: "sampled", set: "grandPiano" }), "keys");
});

test("a preset is held back against a recording where the sets are at hand: a table by 3 dB, a synthesizer by 3 dB more than it was", () => {
  assert.equal(classDb("pianoFelt", [], true), TABLE_DB);
  assert.equal(classDb("sampled:grandPiano", [], true), 0);
  assert.equal(classDb("pianoFelt", [], false), 0);
  assert.equal(classDb("superSaw", [], true), SYNTH_DB + TABLE_DB);
  assert.equal(classDb("superSaw", [], false), SYNTH_DB);
  // Heard as a played instrument (keys 0.8 against a synthesizer's 0.1): the table still stands 3 dB behind.
  const heard = [{ family: "keys", p: 0.8 }, { family: "synth pad", p: 0.1 }] as never;
  assert.equal(classDb("pianoFelt", heard, true) - classDb("sampled:grandPiano", heard, true), TABLE_DB);
});

test("a sampled part is written as its set with its fields, and its fields are tuned, not its partials", () => {
  assert.deepEqual(written("sampled:grandPiano", { brightness: -3, release: 1.5 }), { kind: "sampled", set: "grandPiano", brightness: -3, release: 1.5 });
  assert.deepEqual(knobsOf("sampled:grandPiano").map((k) => k.field), ["brightness", "decay", "attack", "release", "velocityCurve"]);
  assert.deepEqual(knobsOf("sampled:grandPiano", 8).map((k) => k.field), ["brightness", "decay", "attack", "release", "velocityCurve", "roundRobin"]);
  // A brightness in dB about 0 moves by an eighth of its range (a factor would never leave 0).
  const brightness = knobsOf("sampled:grandPiano")[0]!;
  assert.deepEqual([stepped(brightness, 1), stepped(brightness, -1)], [3, -3]);
  assert.equal(knobsOf("sampled:grandPiano").find((k) => k.field === "velocityCurve")!.value, sampleSet("grandPiano").velocityCurve);
  // A preset is tuned as it was: neither of the two fields that are a sampled set's alone.
  assert.ok(!knobsOf("grandPiano", 12).some((k) => k.field === "velocityCurve" || k.field === "roundRobin"));
  // A held set holds its notes (a note's own swell is written on it), a struck one lets them fall.
  assert.equal(sustains({ kind: "sampled", set: "violin" }, 72), true);
  assert.equal(sustains({ kind: "sampled", set: "grandPiano" }, 60), false);
});

test("a part of chords is told from a line, and a trumpet, a bass and one violin sound one note at a time", () => {
  // Four chords of three notes, then a line of eight notes that touch end to start.
  const chords = [0, 1, 2, 3].flatMap((bar) => [60, 64, 67].map((pitch, i) => ({ t: bar + 0.01 * i, dur: 0.9, pitch })));
  const line = Array.from({ length: 8 }, (_, i) => ({ t: 4 + i * 0.5, dur: 0.52, pitch: 72 + i }));
  // Every note of a chord starts with its two others (within 30 ms); no note of the line does.
  assert.equal(chordShare(chords), 1);
  assert.equal(chordShare(line), 0);
  assert.equal(chordShare([...chords, ...line]), 0.6);
  // A line with one chord in it is a line still.
  assert.ok(chordShare([...chords.slice(0, 3), ...line, ...line.map((n) => ({ ...n, t: n.t + 4 }))]) < CHORDS_SHARE);
  for (const name of ["sampled:trumpet", "sampled:flute", "sampled:fingerBass", "sampled:violin", "saxophone", "cello", "synthBass"]) assert.equal(oneVoice(name), true, name);
  for (const name of ["sampled:grandPiano", "sampled:stringSection", "sampled:choirAah", "sampled:steelGuitar", "sampled:marimba", "pipeOrgan", "cinematicStrings", "superSaw"]) assert.equal(oneVoice(name), false, name);
});

test("a sampled instrument plays a part whose notes are in its range, and no part that is mostly out of it", () => {
  // A bass line from E1: the choir's singers start at F2, the string section's cellos at C2, the bass guitar at E1.
  const line = [28, 31, 34, 35, 36, 38, 40, 40, 43, 45];
  assert.equal(inRange("sampled:choirOoh", line), false);
  assert.equal(inRange("sampled:fingerBass", line), true);
  // Two notes of ten under the cellos' range by more than two semitones: the section still plays the line.
  assert.equal(inRange("sampled:stringSection", line), true);
  assert.equal(inRange("sampled:glockenspiel", [63, 67, 70, 75, 79, 82]), false);
  // A preset has no range written.
  assert.equal(inRange("cinematicStrings", line), true);
});
