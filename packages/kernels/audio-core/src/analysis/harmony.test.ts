import { test } from "node:test";
import assert from "node:assert/strict";
import { chords, key } from "./harmony";
import { add, pcmOf, silence, tone } from "./signals";

const PIANO = [1, 0.5, 0.35, 0.25, 0.15, 0.1, 0.06, 0.04];

/** Chords as additive tones: each `[bass, ...pitches]` for `seconds`. */
function progression(chordsOf: number[][], seconds: number): Float32Array {
  const x = silence(chordsOf.length * seconds + 0.5);
  chordsOf.forEach((pitches, i) => pitches.forEach((p, j) => add(x, tone({ pitch: p, dur: seconds - 0.03, amps: PIANO, gain: j === 0 ? 0.12 : 0.07, decayDb: 6 }), i * seconds)));
  return x;
}

// I vi IV V in major, i iv V i with a scale above it in minor: the cadences that state a key.
const major = (t: number) => [[36 + t, 60 + t, 64 + t, 67 + t], [33 + t, 57 + t, 60 + t, 64 + t], [41 + t, 60 + t, 65 + t, 69 + t], [43 + t, 59 + t, 62 + t, 67 + t], [36 + t, 60 + t, 64 + t, 67 + t]];
const minor = (t: number) => [[33 + t, 57 + t, 60 + t, 64 + t], [38 + t, 57 + t, 62 + t, 65 + t], [40 + t, 56 + t, 59 + t, 64 + t], [33 + t, 57 + t, 60 + t, 64 + t], [41 + t, 57 + t, 60 + t, 65 + t], [40 + t, 56 + t, 59 + t, 62 + t], [33 + t, 57 + t, 60 + t, 64 + t]];

test("key: the key of a cadence is found in all 12 major and all 12 minor keys, on both profiles", () => {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  for (const profile of ["krumhansl", "temperley"] as const) {
    for (let t = 0; t < 12; t++) {
      assert.equal(key(pcmOf(progression(major(t), 1)), { profile }).name, `${names[t]} major`);
      assert.equal(key(pcmOf(progression(minor(t), 1)), { profile }).name, `${names[(9 + t) % 12]} minor`);
    }
  }
});

test("key: a change from C major to F# major is found within 4 s of where it is", () => {
  const first = progression([...major(0), ...major(0), ...major(0), ...major(0), ...major(0), ...major(0)], 1);
  const second = progression([...major(6), ...major(6), ...major(6), ...major(6), ...major(6), ...major(6)], 1);
  const x = silence(first.length / 44100 + second.length / 44100);
  add(x, first, 0);
  add(x, second, 30);
  const k = key(pcmOf(x));
  assert.deepEqual(k.spans.map((s) => s.name), ["C major", "F# major"]);
  assert.ok(Math.abs(k.spans[0]!.to - 30) < 4, `change at ${k.spans[0]!.to}`);
});

test("chords: a sequence of triads and sevenths is read exactly, with the bass of each inversion", () => {
  const sequence: [string, number[]][] = [
    ["C", [36, 60, 64, 67]],
    ["Am", [45, 57, 60, 64]],
    ["F", [41, 60, 65, 69]],
    ["G7", [43, 59, 62, 65, 67]],
    ["C/E", [40, 60, 64, 67]],
    ["Dm7", [38, 57, 60, 62, 65]],
    ["Cmaj7", [36, 60, 64, 67, 71]],
    ["E", [40, 56, 59, 64]],
    ["Bdim", [47, 59, 62, 65]],
    ["F#m", [42, 57, 61, 66]],
    ["Gsus4", [43, 60, 62, 67]],
    ["D/F#", [42, 57, 62, 66]],
  ];
  const x = progression(sequence.map((s) => s[1]), 1.5);
  const got = chords(pcmOf(x)).filter((c) => c.name !== "N");
  assert.deepEqual(got.map((c) => c.name), sequence.map((s) => s[0]));
  got.forEach((c, i) => {
    assert.ok(Math.abs(c.from - i * 1.5) < 0.2, `${c.name} from ${c.from}`);
    assert.ok(c.confidence > 0.8, `${c.name} confidence ${c.confidence}`);
  });
  const onBeats = chords(pcmOf(x), { beats: Array.from({ length: 37 }, (_, i) => i * 0.5) }).filter((c) => c.name !== "N");
  assert.deepEqual(onBeats.map((c) => c.name), sequence.map((s) => s[0]));
  assert.deepEqual(onBeats.map((c) => c.from), sequence.map((_, i) => i * 1.5));
});
