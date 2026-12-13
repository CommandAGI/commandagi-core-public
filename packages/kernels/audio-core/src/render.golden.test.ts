// The offline render's samples, held by a hash. The block renderer takes live changes (a start, a cycle, an update,
// live notes); none of that may move one sample of what `render` writes. The hash was taken on 2026-11-11 before
// those were added. A change that is meant to move the samples takes a new hash, and says so in its commit.
//
// One change moved samples, on 2026-11-11: an effect's curve is read at the performance's time. The reed sleeps
// until its note at 0.3 s, and its gain had counted only the frames it was given, so its curve was read 14336 frames
// (the block the note wakes it in) late. The hash from before that change is still held: it is the render of the
// piece with the reed's curve written 14336 frames later. So the reed's curve is the only thing that moved.
//
// A second change moved samples, on 2026-11-13: the acoustic kit's pieces were fitted to recorded hits
// (docs/music.md § the drum kits), and the piece plays `drumKit`. Both hashes were taken again then; the pad is
// held as the spec its preset had (the preset is fitted to a real synthesizer now), so the kit is all that moved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { render } from "./render";
import type { Pcm, Performance } from "./performance";
import { preset } from "./instruments/index";
import "./effects/index";

const tone = (hz: number, seconds: number, rate: number): Pcm => {
  const channel = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < channel.length; i++) channel[i] = 0.4 * Math.sin((2 * Math.PI * hz * i) / rate) * Math.exp((-3 * i) / channel.length);
  return { sampleRate: rate, channels: [channel] };
};

/** The synth pad as the kernel had it when the hash was taken. */
const PAD = {
  kind: "subtractive",
  oscillators: [{ shape: "saw", unison: 5, spread: 25 }, { shape: "saw", semitones: 12, unison: 3, spread: 18, level: 0.4 }],
  filter: { cutoff: 900, resonance: 0.1, envelope: 1.5, attack: 0.6, decay: 2, sustain: 0.7, release: 1.5, poles: 2 },
  attack: 0.4, decay: 1, sustain: 0.9, release: 1.2,
} as const;

/** A tine and its pickup on the fm kind: the electric piano as the kernel had it when the hash was taken (the
 *  preset of that name is measured tones now). The piece holds it as a spec, so the hash is the renderer's alone. */
const tine: Performance["parts"][number]["instrument"] = {
  kind: "fm",
  operators: [
    { ratio: 1, level: 0.8, decay: 3, sustain: 0, release: 0.2 },
    { ratio: 1, level: 1.3, to: 0, decay: 1, sustain: 0.15, velocity: 0.9 },
    { ratio: 1, detune: 5, level: 0.4, decay: 2, sustain: 0, release: 0.2 },
    { ratio: 14, level: 0.9, to: 2, decay: 0.12, sustain: 0, velocity: 1, keyTracking: 0.6 },
  ],
  spread: 0.4,
};

/** Every path of the renderer in one short piece: each instrument kind, a clip at another rate, part and bus
 *  effects with a latency and a curve, sends, a bus that feeds a bus, a control, a room and a mute. */
export const golden: Performance = {
  duration: 2,
  seed: 11,
  room: { size: [7, 9, 3.5], rt60: { low: 0.7, mid: 0.5, high: 0.35 } },
  parts: [
    { id: "guitar", instrument: { kind: "string", decay: 2 }, notes: [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5].map((t, i) => ({ t: t + 0.013, dur: 0.3, pitch: 52 + ((i * 5) % 12), vel: 0.5 + 0.06 * i })), pan: -0.4, sends: [{ bus: "echo", gainDb: -6 }] },
    { id: "cello", instrument: { kind: "string", excitation: "bow" }, notes: [{ t: 0.1, dur: 0.8, pitch: 48, vel: 0.6 }, { t: 0.9, dur: 0.9, pitch: 50, vel: 0.7, articulation: "legato" }], gainDb: -3, place: { azimuth: 30, distance: 3 }, out: "strings" },
    { id: "piano", instrument: { kind: "string", excitation: "strike", strings: "piano", inharmonicity: 0.0004 }, notes: [{ t: 0.4, dur: 0.5, pitch: 60, vel: 0.8 }, { t: 0.4, dur: 0.5, pitch: 67, vel: 0.6 }], controls: { sustain: [[0, 1], [1.5, 1], [1.51, 0]] }, effects: [{ kind: "saturate", driveDb: 6 }] },
    { id: "bars", instrument: { kind: "modal", modes: "tunedBar" }, notes: [{ t: 0.2, dur: 0.2, pitch: 72, vel: 0.7 }, { t: 1.1, dur: 0.2, pitch: 76, vel: 0.9 }], place: { azimuth: -50, distance: 2, width: 20 } },
    { id: "reed", instrument: { kind: "wind", bore: "reed" }, notes: [{ t: 0.3, dur: 0.6, pitch: 62, vel: 0.6 }], effects: [{ kind: "gain", gainCurve: [[0, -12], [1, 0]] }] },
    { id: "keys", instrument: tine, notes: [{ t: 0.6, dur: 0.4, pitch: 64, vel: 0.7 }] },
    { id: "pad", instrument: PAD, notes: [{ t: 0, dur: 1.2, pitch: 45, vel: 0.5 }, { t: 0, dur: 1.2, pitch: 52, vel: 0.5 }], effects: [{ kind: "chorus" }] },
    { id: "organ", instrument: { kind: "additive", partials: [[1, 1], [2, 0.5], [3, 0.25]] }, notes: [{ t: 1.2, dur: 0.5, pitch: 57, vel: 0.6 }] },
    { id: "kit", instrument: preset("drumKit"), notes: [36, 42, 38, 42, 36, 46, 38, 49].map((pitch, i) => ({ t: i * 0.25, dur: 0.1, pitch, vel: 0.8 })) },
    { id: "tape", clips: [{ t: 0.25, src: "tone", offset: 0.1, dur: 0.6, gainDb: -6, fadeIn: 0.05, fadeOut: 0.1 }], pan: 0.6 },
    { id: "silent", instrument: tine, notes: [{ t: 0, dur: 1, pitch: 60, vel: 1 }], mute: true },
  ],
  buses: [
    { id: "strings", effects: [{ kind: "compressor", lookahead: 0.002 }], sends: [{ bus: "echo", gainDb: -12 }] },
    { id: "echo", effects: [{ kind: "delay", time: 0.2 }], gainDb: -3, pan: 0.2 },
  ],
};

const hashOf = (performance: Performance): string => {
  const out = render(performance, { media: { tone: tone(700, 1, 44100) }, stems: true });
  const hash = createHash("sha256");
  for (const channel of out.channels) hash.update(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength));
  for (const id of Object.keys(out.stems!).sort()) for (const channel of out.stems![id]!.channels) hash.update(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength));
  return `${out.channels[0]!.length} ${hash.digest("hex")}`;
};

test("the offline render writes the samples it wrote before the block renderer took live changes", () => {
  assert.equal(hashOf(golden), "304896 8d32e49138aa6c6207430a54ef9b12060df909f67afc15947e8cf8f203dd03c1");
  const late = 14336 / 48000;
  const reedLate = golden.parts.map((part) => (part.id === "reed" ? { ...part, effects: [{ kind: "gain", gainCurve: [[late, -12], [1 + late, 0]] }] } : part));
  assert.equal(hashOf({ ...golden, parts: reedLate }), "304896 9afd21a3d1e3bf7c374b2ff205773f120eef3413ccbfe8cfbfcf7c06b5405995", "with the reed's curve written late: the samples before the curve's time was fixed");
});
