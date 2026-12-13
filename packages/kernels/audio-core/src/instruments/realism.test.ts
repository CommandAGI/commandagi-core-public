// The measured presets against real notes that are in the repository: the Iowa recordings of fixtures/recordings
// (their README gives each file's source, licence and notes). Each note of a file is cut where the sound says (a
// silence, then the first frame over a tenth of the file's peak), read for the shape of its tone, and held to the
// preset's note of the same pitch, strength and length (analysis/tone.ts). The bound of each file is what was
// measured on 2026-11-13 and a quarter more (8.8, 8.6, 5.6 and 6.3; the physical models 14.7, 15.9, 18.7 and 15.7);
// the physical model each preset replaced is held to the same notes, and is farther.
//
// These notes are not all held out: the cello's C4 and D4, the trumpet's C4 and D4 and five of the marimba's eight
// are among the notes their tables were read from (a preset reads two semitones of every five). The flute's are
// held out whole: its table was read from the notes played with vibrato, and these are the notes without. The
// held-out figures over each instrument's range are in docs/music.md § the measured instruments.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render } from "../render";
import { decodeWav } from "../wav";
import { resample } from "../dsp/resample";
import { toneDistance, toneShape } from "../analysis/tone";
import type { InstrumentSpec } from "../performance";
import "./index";

const recording = (name: string) => {
  const pcm = decodeWav(readFileSync(new URL(`../../fixtures/recordings/${name}`, import.meta.url)));
  return { x: pcm.channels[0]!, sampleRate: pcm.sampleRate };
};

/** The notes of a file: each from 50 ms before its start to the next note's start (or the file's end). */
function notesIn(x: Float32Array, sampleRate: number): Float32Array[] {
  const hop = Math.round(0.01 * sampleRate);
  const level: number[] = [];
  for (let at = 0; at + hop <= x.length; at += hop) level.push(Math.sqrt(x.subarray(at, at + hop).reduce((sum, v) => sum + v * v, 0) / hop));
  const peak = Math.max(...level);
  const starts: number[] = [];
  let quiet = 10;
  for (let f = 0; f < level.length; f++) {
    if (level[f]! < 0.02 * peak) quiet++;
    else {
      if (quiet >= 10 && level[f]! > 0.1 * peak) starts.push(f);
      if (level[f]! > 0.1 * peak) quiet = 0;
    }
  }
  return starts.map((f, i) => x.slice(Math.max(0, (f - 5) * hop), ((starts[i + 1] ?? level.length) - 5) * hop));
}

/** The mean distance of an instrument's notes from the real notes of a file. */
function far(file: string, pitches: number[], vel: number, instrument: InstrumentSpec): number {
  const { x, sampleRate } = recording(file);
  const notes = notesIn(x, sampleRate);
  assert.equal(notes.length, pitches.length, `${file}: ${notes.length} notes found for ${pitches.length}`);
  let sum = 0;
  notes.forEach((note, i) => {
    const hz = 440 * 2 ** ((pitches[i]! - 69) / 12);
    const real = toneShape(note, sampleRate, { hz });
    const dur = Math.max(0.1, real.off - real.onset);
    const out = render({ duration: 0.05 + dur + 0.4, seed: 11, parts: [{ id: "a", instrument, notes: [{ t: 0.05, dur, pitch: pitches[i]!, vel }] }] }, { sampleRate: 48000, to: 0.05 + dur + 0.4 });
    const ours = resample(out.channels[0]!.map((v, j) => (v + out.channels[1]![j]!) / 2), 48000, sampleRate);
    sum += toneDistance(toneShape(ours, sampleRate, { hz, off: 0.05 + dur }), real).distance;
  });
  return sum / notes.length;
}

const CASES: { name: string; file: string; pitches: number[]; vel: number; preset: string; bound: number; model: InstrumentSpec }[] = [
  { name: "the cello", file: "iowa-cello-arco-c4-eb4.wav", pitches: [60, 61, 62, 63], vel: 0.6, preset: "cello", bound: 11, model: { kind: "string", excitation: "bow", position: 0.12, decay: 2.6, bow: { force: 0.6, noise: 0.06, attack: 0.07 } } },
  { name: "the flute", file: "iowa-flute-b3-db4.wav", pitches: [59, 60, 61], vel: 0.6, preset: "flute", bound: 10.7, model: { kind: "wind", bore: "jet", noise: 0.14, brightness: 0.45, attack: 0.05 } },
  { name: "the trumpet", file: "iowa-trumpet-c4-d4.wav", pitches: [60, 61, 62], vel: 0.6, preset: "trumpet", bound: 7.1, model: { kind: "wind", bore: "lip", noise: 0.03, brightness: 0.7, attack: 0.03 } },
  { name: "the marimba", file: "iowa-marimba-c4-g4.wav", pitches: [60, 61, 62, 63, 64, 65, 66, 67], vel: 0.9, preset: "marimba", bound: 7.9, model: { kind: "modal", modes: "tunedBar", count: 6, decay: 0.9, decayTracking: 0.65, damping: 1.3, hardness: 0.25, position: 0.35, resonator: 0.8 } },
];

for (const c of CASES) {
  test(`${c.name} is near the real notes of ${c.file}, and nearer than the physical model it replaced`, () => {
    const measured = far(c.file, c.pitches, c.vel, { preset: c.preset } as unknown as InstrumentSpec), model = far(c.file, c.pitches, c.vel, c.model);
    console.log(`${c.preset}: ${measured.toFixed(2)} (the physical model: ${model.toFixed(2)})`);
    assert.ok(measured < c.bound, `${c.preset}: the distance is ${measured.toFixed(2)}, over ${c.bound}`);
    assert.ok(measured < 0.8 * model, `${c.preset}: ${measured.toFixed(2)} against the physical model's ${model.toFixed(2)}`);
  });
}
