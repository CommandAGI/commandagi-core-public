// A part is split by how its notes fall (falls.ts): a piano's notes and an organ's held notes read in one sound
// are two parts, and a piano alone is one. A held note's own swell is read as its shape.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/reconstruct/falls.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { preset } from "../instruments/index";
import "../effects/index";
import type { NoteEvent, Pcm } from "../performance";
import { render } from "../render";
import { fallOf, fallsAsStruck, shapeOf, splitByFall } from "./falls";
import { hear } from "./hear";
import { notesAtOnsets } from "./notes";

const SR = 44100;
const struck: NoteEvent[] = [48, 52, 55, 50, 53, 57, 48, 52, 55, 50, 53, 57].map((pitch, i) => ({ t: 0.2 + i * 1.0, dur: 0.9, pitch, vel: 0.7 }));
const held: NoteEvent[] = [72, 76, 79, 74, 77, 81, 72, 76, 79, 74].map((pitch, i) => ({ t: 0.7 + i * 1.2, dur: 1.1, pitch, vel: 0.6 }));
const sound = (parts: { id: string; instrument: ReturnType<typeof preset>; notes: NoteEvent[] }[]): Pcm => {
  const out = render({ duration: 13, seed: 1, parts }, { sampleRate: SR, to: 13 });
  return { sampleRate: SR, channels: [out.channels[0]!, out.channels[1]!] };
};

test("a piano's notes and an organ's held notes in one sound are split in two; a piano alone is one part", () => {
  const both = hear(sound([{ id: "keys", instrument: preset("grandPiano"), notes: struck }, { id: "pipes", instrument: preset("pipeOrgan"), notes: held }]));
  const notes = notesAtOnsets(both);
  const two = splitByFall(both, notes);
  assert.ok(two, `the notes say both: ${notes.map((n) => `${Math.round(n.pitch)}:${fallOf(both, n)?.toFixed(0)}`).join(" ")}`);
  // The piano plays under C4 and the organ over it.
  const low = (list: typeof notes) => list.filter((n) => n.pitch < 66).length / Math.max(1, list.length);
  assert.ok(low(two.struck) >= 0.8, `the notes that fall are the piano's: ${low(two.struck)}`);
  assert.ok(low(two.held) <= 0.2, `the held notes are the organ's: ${low(two.held)}`);

  const alone = hear(sound([{ id: "keys", instrument: preset("grandPiano"), notes: struck }]));
  assert.equal(splitByFall(alone, notesAtOnsets(alone)), null);
});

test("a part of a marimba's strokes falls as struck notes do; an organ's part does not, and neither does the two together", () => {
  const strokes: NoteEvent[] = [60, 64, 67, 62, 65, 69, 60, 64, 67, 62, 65, 69].map((pitch, i) => ({ t: 0.2 + i * 1.0, dur: 0.9, pitch, vel: 0.7 }));
  const bars = hear(sound([{ id: "bars", instrument: preset("marimba"), notes: strokes }]));
  assert.equal(fallsAsStruck(bars, notesAtOnsets(bars)), true, notesAtOnsets(bars).map((n) => fallOf(bars, n)?.toFixed(0)).join(" "));
  const pipes = hear(sound([{ id: "pipes", instrument: preset("pipeOrgan"), notes: held }]));
  assert.equal(fallsAsStruck(pipes, notesAtOnsets(pipes)), false);
  const both = hear(sound([{ id: "bars", instrument: preset("marimba"), notes: strokes }, { id: "pipes", instrument: preset("pipeOrgan"), notes: held }]));
  assert.equal(fallsAsStruck(both, notesAtOnsets(both)), false);
});

test("a held note that swells has its swell as its shape, and a steady one has none", () => {
  const swell: NoteEvent[] = [{ t: 0.3, dur: 2.5, pitch: 69, vel: 0.4, ampCurve: [[0, 1], [0.3, 1], [2.2, 3]] }, { t: 3.5, dur: 2.5, pitch: 67, vel: 0.6 }];
  const heard = hear(sound([{ id: "pipes", instrument: preset("pipeOrgan"), notes: swell }]));
  const notes = notesAtOnsets(heard).filter((n) => n.dur > 1.5).sort((a, b) => a.t - b.t);
  assert.equal(notes.length, 2, JSON.stringify(notes.map((n) => [n.t, n.pitch, n.dur])));
  const shape = shapeOf(heard, notes[0]!);
  assert.ok(shape && shape.at(-1)![1] > 1.5 * shape[1]![1] && shape.at(-1)![0] < 2.5, JSON.stringify(shape));
  assert.equal(shapeOf(heard, notes[1]!), undefined, JSON.stringify(shapeOf(heard, notes[1]!)));
});
