// The leading line as a voice. A sung line is built here as a voice is heard: a source of harmonics through
// formants, each note scooped into from under its pitch, with a vibrato, over piano chords and a bass. The
// reconstruction must hear it as a `voice` part, note for note, and keep the instruments' lines out of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NoteEvent, Performance } from "../performance";
import { preset } from "../instruments/index";
import { render } from "../render";
import { reconstruct } from "./index";
import { matchNotes, record, referenceCase } from "./reference";
import { voiceOf } from "./voice";
import { hear } from "./hear";

const bpm = 90;
const beat = 60 / bpm;
/** A vowel "a": partials 1 to 24 at a source's -12 dB an octave, through formants at 700, 1200 and 2600 Hz. */
const voice = { kind: "additive", partials: Array.from({ length: 24 }, (_, h) => [h + 1, 0.3 / (h + 1) ** 2] as const), formants: [[700, 12, 2], [1200, 9, 3], [2600, 6, 4]], release: 0.08 };
const sung = (t: number, beats: number, pitch: number): NoteEvent => ({
  t,
  dur: beats * beat * 0.95,
  pitch,
  vel: 0.9,
  // A scoop from 60 cents under, then a vibrato of 5.5 Hz and ±35 cents.
  pitchCurve: [[0, -60], [0.08, -10], [0.12, 0], ...Array.from({ length: 30 }, (_, i) => [0.15 + i * 0.045, 35 * Math.sin(2 * Math.PI * 5.5 * i * 0.045)] as [number, number])],
});
const tune: [number, number, number][] = [[0, 1, 69], [1, 1, 72], [2, 2, 71], [4, 1, 69], [5, 1, 67], [6, 2, 69], [8, 1, 72], [9, 1, 74], [10, 2, 76], [12, 1, 74], [13, 1, 72], [14, 2, 69]];
const melody = tune.map(([at, beats, pitch]) => sung(0.4 + at * beat, beats, pitch));
const chords = [[57, 60, 64], [53, 57, 60], [55, 59, 62], [57, 60, 64]];
const song: Performance = {
  duration: 0.4 + 16 * beat + 0.8,
  seed: 21,
  parts: [
    { id: "voice", instrument: voice, notes: melody, gainDb: -2 },
    { id: "keys", instrument: preset("electricPiano", { spread: 0 }), notes: chords.flatMap((c, b) => c.map((pitch) => ({ t: 0.4 + b * 4 * beat, dur: 4 * beat * 0.95, pitch, vel: 0.55 }))), gainDb: -12, pan: -0.3 },
    { id: "bass", instrument: preset("electricBass"), notes: [45, 41, 43, 45].flatMap((pitch, b) => [0, 2].map((i) => ({ t: 0.4 + (b * 4 + i) * beat, dur: 2 * beat * 0.9, pitch, vel: 0.8 }))), gainDb: -8 },
  ],
};

test("a sung line over chords and a bass is a voice part, note for note", () => {
  const out = render(song, { sampleRate: 44100, to: song.duration });
  const pcm = { sampleRate: out.sampleRate, channels: out.channels };
  const r = reconstruct(pcm);
  const part = r.score.find((p) => p.id === "voice");
  assert.ok(part, JSON.stringify(r.report.parts.map((p) => p.id)));
  const m = matchNotes(part.notes, melody, 0.12);
  console.log(JSON.stringify({ voice: part.notes.length, precision: +m.precision.toFixed(2), recall: +m.recall.toFixed(2), parts: r.report.parts.map((p) => `${p.id}:${p.notes}`), explained: r.measures.explained.overall, sound: r.measures.soundDistance.total }));
  assert.ok(m.recall >= 0.8 && m.precision >= 0.7, `recall ${m.recall}, precision ${m.precision}`);
  // The sung pitch moves inside a note, and the note says so.
  assert.ok(part.notes.every((n) => (n.pitchCurve?.length ?? 0) >= 2));
});

test("an instrument's line is not a voice: the reference cases and their leading lines", () => {
  for (const name of ["duo", "dense"] as const) {
    const line = voiceOf(hear(record(referenceCase(name))));
    assert.ok(!line || line.name === "melody", `${name}: ${line?.name} (${line?.wander} cents)`);
  }
});
