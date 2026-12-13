// wavetable: the frames it reads, the position that moves through them, the mip-map that keeps every harmonic under
// the half rate (with a warp too), unison, a recorded table, and the filter section it shares with subtractive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent, type Pcm } from "../performance";
import "./index";
import type { WavetableSpec } from "./wavetable";
import { centroid, cents, finite, peakNear, rms, same, solo, spectrum, strongestStray } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const note = (more: Partial<NoteEvent> = {}): NoteEvent => ({ t: 0.05, dur: 1, pitch: 45, vel: 1, ...more });
const db = (ratio: number) => 20 * Math.log10(ratio);
const plain: WavetableSpec = { kind: "wavetable", sustain: 1, phase: 0 };
const play = (spec: WavetableSpec, more: Partial<NoteEvent> = {}, media: Record<string, Pcm> = {}, seconds = 1.3) => render(solo(spec, [note(more)], seconds), { media }).channels[0]!;
/** The level of harmonics 1 to `count`, in dB against the first, at 0.4 s. */
const harmonics = (x: Float32Array, pitch: number, count: number) => {
  const mags = spectrum(x, at(0.4), 32768, 2);
  const f = pitchToHz(pitch);
  const first = peakNear(mags, fs, f, 20).amp;
  return Array.from({ length: count }, (_, k) => db(peakNear(mags, fs, f * (k + 1), 20).amp / first));
};

test("the classic table is a sine, a triangle, a saw and a square at its four frames, each at the note's pitch", () => {
  const [sine, triangle, saw, square] = [0, 1 / 3, 2 / 3, 1].map((position) => harmonics(play({ ...plain, position }), 45, 8));
  assert.ok(sine!.slice(1).every((h) => h < -80), `sine: ${sine!.map((h) => h.toFixed(0))}`);
  assert.ok(Math.abs(triangle![2]! - db(1 / 9)) < 0.3 && triangle![1]! < -80, `triangle: ${triangle!.map((h) => h.toFixed(1))}`);
  for (let k = 2; k <= 8; k++) assert.ok(Math.abs(saw![k - 1]! - db(1 / k)) < 0.3, `saw harmonic ${k}: ${saw![k - 1]!.toFixed(2)}`);
  assert.ok(square![1]! < -80 && square![3]! < -80 && Math.abs(square![2]! - db(1 / 3)) < 0.3, `square: ${square!.map((h) => h.toFixed(1))}`);
  for (const pitch of [24, 45, 69, 96, 110]) {
    const x = play({ ...plain, position: 2 / 3 }, { pitch });
    const off = cents(peakNear(spectrum(x, at(0.3), 32768, 2), fs, pitchToHz(pitch), 50).hz, pitchToHz(pitch));
    assert.ok(Math.abs(off) < 1, `pitch ${pitch}: ${off.toFixed(2)} cents`);
  }
});

test("no harmonic folds: every built-in table at five positions, each warp, to pitch 113", () => {
  const worst: Record<string, number> = {};
  const tables = ["classic", "harmonics", "vowels", "pwm"] as const;
  const cases: [string, WavetableSpec][] = [
    ...tables.map((table): [string, WavetableSpec] => [table, { ...plain, table }]),
    ["sync", { ...plain, position: 2 / 3, warp: "sync", warpAmount: 0.7 }],
    ["bend", { ...plain, position: 1, warp: "bend", warpAmount: 1 }],
    ["fm", { ...plain, position: 0, warp: "fm", warpAmount: 1, fmRatio: 3 }],
  ];
  for (const [name, spec] of cases) {
    worst[name] = -Infinity;
    for (const position of name in { sync: 1, bend: 1, fm: 1 } ? [spec.position!] : [0, 0.25, 0.5, 0.75, 1]) {
      for (const pitch of [84, 96, 108, 113.37]) {
        const x = play({ ...spec, position }, { pitch });
        const stray = strongestStray(spectrum(x, at(0.4), 16384, 1), fs, pitchToHz(pitch), 60);
        worst[name] = Math.max(worst[name]!, stray);
      }
    }
  }
  for (const [name, stray] of Object.entries(worst)) assert.ok(stray < -80, `${name}: strongest stray component ${stray.toFixed(1)} dB`);
});

test("the position moves by its envelope, its LFO, the note's strength and the timbre curve, and the level holds", () => {
  const bright = (x: Float32Array, from: number) => centroid(spectrum(x, at(from), 4096, 1), fs);
  const swept = play({ ...plain, position: 0, positionEnvelope: { amount: 1, attack: 0.01, decay: 0.4, sustain: 0 } });
  assert.ok(bright(swept, 0.06) > 10 * bright(swept, 0.9), `centroid ${bright(swept, 0.06).toFixed(0)} → ${bright(swept, 0.9).toFixed(0)} Hz`);
  const level = [0.06, 0.9].map((t) => rms(swept, at(t), at(t + 0.05)));
  assert.ok(Math.abs(db(level[0]! / level[1]!)) < 3, `the frames are at one peak: ${db(level[0]! / level[1]!).toFixed(1)} dB between them`);
  const wobble = play({ ...plain, lfoRate: 2, lfoDepth: 1 }, { dur: 2 }, {}, 2.3);
  const readings = Array.from({ length: 16 }, (_, k) => bright(wobble, 0.2 + k * 0.1));
  assert.ok(Math.max(...readings) > 2 * Math.min(...readings), `the LFO moves it: centroids ${readings.map((r) => r.toFixed(0))}`);
  const byStrength = [0.2, 1].map((vel) => bright(play({ ...plain, positionVelocity: 0.8 }, { vel }), 0.4));
  assert.ok(byStrength[1]! > 1.5 * byStrength[0]!, `a harder note reads further on: ${byStrength.map((b) => b.toFixed(0))}`);
  const curve = play({ ...plain, position: 0 }, { timbreCurve: [[0, 0], [1, 1]] });
  assert.ok(bright(curve, 0.9) > 3 * bright(curve, 0.1), "the timbre curve is the position");
});

test("the vowels: each frame has its formants where an adult voice has them, at the pitch the table is made on", () => {
  // Harmonic levels of A3 (220 Hz), whose source falls 6 dB an octave: a formant is a harmonic louder than both its
  // neighbours. The a's are at harmonics 3, 5 and 11 (730, 1090 and 2440 Hz), the i's at 1 and 10 (270 and 2290 Hz),
  // the u's at 1 and 4 (300 and 870 Hz).
  const levels = [0, 0.5, 1].map((position) => harmonics(play({ ...plain, table: "vowels", position }, { pitch: 57 }), 57, 14));
  const [a, i, u] = levels as [number[], number[], number[]];
  const peak = (h: number[], k: number, by: number) => h[k - 1]! > h[k - 2]! + by && h[k - 1]! > h[k]! + by;
  assert.ok(peak(a, 3, 2) && peak(a, 5, 1.5) && peak(a, 11, 3), `a: ${a.map((h) => h.toFixed(1))}`);
  assert.ok(peak(i, 10, 3) && i[0]! > i[2]! + 25, `i: ${i.map((h) => h.toFixed(1))}`);
  assert.ok(peak(u, 4, 5) && u[0]! > u[2]! + 15, `u: ${u.map((h) => h.toFixed(1))}`);
});

test("a recorded table: its harmonics are played at any pitch, and its frames morph", () => {
  // Two cycles of 600 samples: harmonics 1 and 3 at 1 and 0.5, then 1 and 0.1 with a 2nd at 0.3.
  const cycle = 600;
  const x = new Float32Array(2 * cycle);
  for (let i = 0; i < cycle; i++) {
    const w = (2 * Math.PI * i) / cycle;
    x[i] = 0.5 * (Math.sin(w) + 0.5 * Math.sin(3 * w));
    x[cycle + i] = 0.5 * (Math.sin(w) + 0.3 * Math.sin(2 * w) + 0.1 * Math.sin(3 * w));
  }
  const media = { cycles: { sampleRate: 44100, channels: [x] } };
  const first = harmonics(play({ ...plain, src: "cycles", cycle, position: 0 }, { pitch: 52 }, media), 52, 3);
  const second = harmonics(play({ ...plain, src: "cycles", cycle, position: 1 }, { pitch: 64 }, media), 64, 3);
  assert.ok(first[1]! < -80 && Math.abs(first[2]! - db(0.5)) < 0.1, `first frame: ${first.map((h) => h.toFixed(2))}`);
  assert.ok(Math.abs(second[1]! - db(0.3)) < 0.1 && Math.abs(second[2]! - db(0.1)) < 0.1, `second frame: ${second.map((h) => h.toFixed(2))}`);
  assert.throws(() => play({ kind: "wavetable", src: "gone" }), /a wavetable reads "gone"/);
});

test("unison is wide and beats, the same performance is the same samples, and the filter section is subtractive's", () => {
  const wide = render(solo({ ...plain, position: 2 / 3, unison: 7, detune: 30, spread: 1, phase: undefined }, [note({ pitch: 57 })], 1.3));
  let differ = 0;
  for (let i = at(0.2); i < at(1); i++) differ += (wide.channels[0]![i]! - wide.channels[1]![i]!) ** 2;
  assert.ok(Math.sqrt(differ / at(0.8)) > 0.3 * rms(wide.channels[0]!, at(0.2), at(1)), "left and right differ");
  const mono = render(solo({ ...plain, position: 2 / 3, unison: 7, detune: 30, spread: 0 }, [note({ pitch: 57 })], 1.3));
  same(mono.channels[0], mono.channels[1], "with no spread the copies are in the middle");
  same(wide.channels[0], render(solo({ ...plain, position: 2 / 3, unison: 7, detune: 30, spread: 1, phase: undefined }, [note({ pitch: 57 })], 1.3)).channels[0], "twice");
  // Harmonic 16 of 250 Hz is two octaves above a cut-off of 1000 Hz: four poles take 48 dB from it (synth.test.ts
  // measures subtractive the same way).
  const closed: WavetableSpec = { ...plain, position: 2 / 3, filter: { cutoff: 1000, envelope: 0, keyTracking: 0, velocity: 0, resonance: 0, poles: 4 } };
  const level = harmonics(play(closed, { pitch: 59 }), 59, 16)[15]! - db(1 / 16);
  assert.ok(Math.abs(level - -48) < 4, `two octaves above the cut-off: ${level.toFixed(1)} dB`);
});

test("warps add harmonics as their amount grows; a pitch envelope falls to the note; drive adds odd harmonics", () => {
  const bright = (spec: WavetableSpec) => centroid(spectrum(play(spec, { pitch: 45 }), at(0.4), 8192, 1), fs);
  // On a sine (110 Hz): a bend and a phase modulation grow brighter with their amount; a sync is a wave cut off at
  // the end of each period, bright at every amount.
  for (const warp of ["bend", "fm"] as const) {
    const centroids = [0, 0.2, 0.5, 0.9].map((warpAmount) => bright({ ...plain, position: 0, warp, warpAmount }));
    assert.ok(centroids.every((c, k) => k === 0 || c > 1.15 * centroids[k - 1]!), `${warp}: centroids ${centroids.map((c) => c.toFixed(0))} Hz`);
  }
  const sync = [0, 0.2, 0.5, 0.9].map((warpAmount) => bright({ ...plain, position: 0, warp: "sync", warpAmount }));
  assert.ok(sync.slice(1).every((c) => c > 5 * sync[0]!), `sync: centroids ${sync.map((c) => c.toFixed(0))} Hz`);
  const fm = harmonics(play({ ...plain, position: 0, warp: "fm", warpAmount: 0.5, fmRatio: 2 }), 45, 5);
  assert.ok(fm[2]! > -40 && fm[1]! < -80, `phase modulation at ratio 2 of a sine gives odd harmonics: ${fm.map((h) => h.toFixed(1))}`);
  const kick: WavetableSpec = { ...plain, pitchEnvelope: 12, pitchDecay: 0.03 };
  const x = play(kick, { pitch: 33 });
  const early = peakNear(spectrum(x, at(0.05), 2048, 8), fs, pitchToHz(41), 900).hz;
  const late = cents(peakNear(spectrum(x, at(0.5), 32768, 2), fs, pitchToHz(33), 50).hz, pitchToHz(33));
  assert.ok(early > pitchToHz(36) && Math.abs(late) < 1, `the pitch starts high (${early.toFixed(1)} Hz) and settles (${late.toFixed(2)} cents)`);
  const driven = harmonics(play({ ...plain, drive: 18 }, { pitch: 33 }), 33, 5);
  assert.ok(driven[2]! > -25 && driven[1]! < -60, `drive: ${driven.map((h) => h.toFixed(1))}`);
  const strays = strongestStray(spectrum(play({ ...plain, drive: 18 }, { pitch: 69 }), at(0.4), 16384, 1), fs, pitchToHz(69), 60);
  assert.ok(strays < -70, `the driven A4's strongest stray component: ${strays.toFixed(1)} dB`);
  assert.ok(finite(x));
});
