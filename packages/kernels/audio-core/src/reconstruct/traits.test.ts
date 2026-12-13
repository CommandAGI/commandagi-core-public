// The traits (traits.ts) on real recordings and on the kernel's presets playing one line: what must hold for a
// synthesizer of detuned voices not to pass for a played instrument, and a struck tone not for a held one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InstrumentSpec, NoteEvent, Pcm } from "../performance";
import "../instruments/index";
import { render } from "../render";
import { decodeWav } from "../wav";
import { classDb, isSynth, SYNTH_DB, weighedReading, withCounterparts } from "./match";
import { traitDistance, traitsOf } from "./traits";

const recording = (name: string): Pcm => decodeWav(new Uint8Array(readFileSync(join(import.meta.dirname, "../../fixtures/recordings", `${name}.wav`))));

// Chords and a line over them, eight seconds: the same notes for every preset.
const LINE: NoteEvent[] = [
  ...[0, 2, 4, 6].flatMap((t, i) => [48, 55, 60, 64].map((p) => ({ t, dur: 1.9, pitch: p + [0, 5, -3, 2][i]!, vel: 0.7 }))),
  ...[67, 69, 72, 71, 69, 67, 64, 67].map((pitch, i) => ({ t: i, dur: 0.9, pitch, vel: 0.8 })),
];
const played = (preset: string): Pcm => render({ duration: 8, seed: 1, parts: [{ id: "a", instrument: { preset } as unknown as InstrumentSpec, notes: LINE }] }, { sampleRate: 44100, to: 8 });

test("a real piano falls and does not beat; a real trumpet holds and does not beat", () => {
  const piano = traitsOf(recording("iowa-piano-arpeggio-chord")), trumpet = traitsOf(recording("iowa-trumpet-c4-d4"));
  assert.ok(piano.fall < -10 && piano.wobble < 1, JSON.stringify(piano));
  assert.ok(trumpet.fall > -3 && trumpet.wobble < 1 && trumpet.flutter < 0.3, JSON.stringify(trumpet));
  // The piano's hammer is in its sound; the trumpet has nothing like it.
  assert.ok(piano.hits > trumpet.hits + 6, `${piano.hits} against ${trumpet.hits}`);
});

test("on one line, the detuned synthesizers beat and the played instruments do not", () => {
  const traits = Object.fromEntries(["grandPiano", "trumpet", "fingerBass", "stringSection", "superSaw", "reeseBass"].map((name) => [name, traitsOf(played(name))]));
  for (const steady of ["grandPiano", "trumpet", "fingerBass"]) {
    for (const detuned of ["superSaw", "reeseBass"]) assert.ok(traits[detuned]!.wobble > traits[steady]!.wobble + 0.8, `${detuned} ${traits[detuned]!.wobble.toFixed(2)} against ${steady} ${traits[steady]!.wobble.toFixed(2)}`);
  }
  // A struck string falls; a blown or a bowed tone holds.
  assert.ok(traits.grandPiano!.fall < traits.trumpet!.fall - 6 && traits.grandPiano!.fall < traits.stringSection!.fall - 6, `${traits.grandPiano!.fall} ${traits.trumpet!.fall} ${traits.stringSection!.fall}`);
  // The distance: a real piano's recording is nearer to the piano's line than to the supersaw's, though the notes
  // are not its own.
  const real = traitsOf(recording("iowa-piano-arpeggio-chord"));
  assert.ok(traitDistance(real, traits.grandPiano!).distance + 0.3 < traitDistance(real, traits.superSaw!).distance);
});

test("a distance is zero to itself, and a trait one sound lacks counts for nothing", () => {
  const bass = traitsOf(played("fingerBass"));
  assert.equal(traitDistance(bass, bass).distance, 0);
  const low = traitsOf(render({ duration: 2, seed: 1, parts: [{ id: "a", instrument: { preset: "fingerBass" } as unknown as InstrumentSpec, notes: [{ t: 0, dur: 1.8, pitch: 31, vel: 0.8 }] }] }, { sampleRate: 44100, to: 2 }));
  assert.ok(Number.isNaN(low.fallHigh), "a low bass note has no fall over 1 kHz");
  assert.equal(traitDistance(low, { ...low, fallHigh: -30 }).parts.fallHigh, 0);
  const silence = traitsOf({ sampleRate: 44100, channels: [new Float32Array(44100)] });
  assert.equal(silence.flutter, 0);
});

test("a synthesizer's family is tried with the played families of its role, at its chance; a bass line with both basses", () => {
  const heard = [{ family: "synth bass", p: 0.5 }, { family: "keys", p: 0.2 }, { family: "bass", p: 0.07 }] as never;
  const { recognised, families } = withCounterparts(heard, ["synth bass", "keys"]);
  assert.deepEqual(families, ["synth bass", "keys", "bass"]);
  assert.equal(recognised.find((r) => r.family === "bass")!.p, 0.5);
  // A played family does not bring a synthesizer in.
  assert.deepEqual(withCounterparts([{ family: "reed", p: 0.4 }, { family: "synth lead", p: 0.09 }] as never, ["reed"]).families, ["reed"]);
  // A line under C3: a bass and a synthesizer's bass at the likeliest family's chance.
  const low = withCounterparts([{ family: "synth pad", p: 0.53 }, { family: "organ", p: 0.33 }] as never, ["synth pad", "organ"], true);
  assert.deepEqual(low.families, ["synth pad", "organ", "strings", "voice", "bass", "synth bass"]);
  assert.equal(low.recognised.find((r) => r.family === "synth bass")!.p, 0.53);
});

test("a reading counts for less where the part's own partials read far from its notes; a class is held back by the model's chances, a synthesizer by 2 dB more", () => {
  assert.ok(isSynth("superSaw") && !isSynth("grandPiano") && !isSynth("fingerBass"));
  assert.equal(weighedReading(12, "grandPiano", 8), 12);
  assert.equal(weighedReading(12, "superSaw", 8), 12 + SYNTH_DB);
  assert.equal(weighedReading(24, "grandPiano", 20), 12);
  assert.equal(weighedReading(12, "grandPiano", null), 12);
  // The model sure of a synthesizer: a played instrument is 7.5 dB back and the synthesizer 2. Sure of a played
  // instrument: the synthesizer 2 + 7.5. Unsure: the two classes are 2 dB apart.
  const sure = [{ family: "synth lead", p: 0.6 }, { family: "synth bass", p: 0.37 }, { family: "guitar", p: 0.03 }] as never;
  assert.ok(Math.abs(classDb("grandPiano", sure) - 7.5) < 0.3 && classDb("superSaw", sure) === SYNTH_DB);
  const played = [{ family: "reed", p: 0.6 }, { family: "guitar", p: 0.37 }, { family: "synth lead", p: 0.03 }] as never;
  assert.ok(classDb("grandPiano", played) === 0 && Math.abs(classDb("superSaw", played) - SYNTH_DB - 7.5) < 0.3);
  const unsure = [{ family: "synth lead", p: 0.5 }, { family: "strings", p: 0.5 }] as never;
  assert.ok(classDb("grandPiano", unsure) === 0 && classDb("superSaw", unsure) === SYNTH_DB);
});
