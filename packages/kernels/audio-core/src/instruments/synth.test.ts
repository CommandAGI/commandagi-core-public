// fm, subtractive and sampler: the kinds that are not a model of one physical body.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent, type Pcm } from "../performance";
import "./index";
import type { FmSpec } from "./fm";
import type { SubtractiveSpec } from "./subtractive";
import type { SamplerSpec } from "./sampler";
import { attackRatio, centroid, cents, finite, largestStep, peakNear, rms, same, solo, spectrum, strongestStray } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const note = (more: Partial<NoteEvent> = {}): NoteEvent => ({ t: 0.05, dur: 1, pitch: 60, vel: 0.8, ...more });
const tine: FmSpec = { kind: "fm", operators: [{ level: 1, decay: 2, sustain: 0.5 }, { ratio: 1, level: 3, to: 0, decay: 1, sustain: 0.4 }] };

test("fm: the pitch is the note's, a harder note has more partials, and the depth is cut before a partial folds", () => {
  for (const pitch of [36, 60, 84, 100]) {
    const x = render(solo(tine, [note({ pitch })], 1.3)).channels[0]!;
    const off = cents(peakNear(spectrum(x, at(0.3), 16384, 2), fs, pitchToHz(pitch), 50).hz, pitchToHz(pitch));
    assert.ok(Math.abs(off) < 2, `pitch ${pitch}: ${off.toFixed(2)} cents`);
  }
  const bright = [0.2, 0.5, 0.9].map((vel) => centroid(spectrum(render(solo(tine, [note({ vel })], 1.3)).channels[0]!, at(0.2), 8192, 1), fs));
  assert.ok(bright[0]! * 1.1 < bright[1]! && bright[1]! * 1.1 < bright[2]!, `centroids ${bright.map((b) => b.toFixed(0))}`);
  for (const pitch of [96, 108, 115]) {
    const deep: FmSpec = { kind: "fm", operators: [{ level: 1 }, { ratio: 1, level: 12, to: 0 }] };
    const x = render(solo(deep, [note({ pitch, vel: 1 })], 1.3)).channels[0]!;
    const hz = peakNear(spectrum(x, at(0.3), 16384, 2), fs, pitchToHz(pitch), 50).hz;
    const stray = strongestStray(spectrum(x, at(0.3), 16384, 1), fs, hz, 60);
    assert.ok(stray < -60, `pitch ${pitch}, depth 12 asked: strongest stray component ${stray.toFixed(1)} dB`);
  }
});

test("fm: a modulator must come after its target, feedback adds partials, a legato note keeps the envelopes", () => {
  assert.throws(() => render(solo({ kind: "fm", operators: [{ level: 1, to: 1 }, { level: 1 }] }, [note()], 1)), /operator 0 modulates operator 1/);
  const plain = render(solo({ kind: "fm", operators: [{ level: 1 }] }, [note()], 1.2)).channels[0]!;
  const fed = render(solo({ kind: "fm", operators: [{ level: 1, feedback: 1.2 }] }, [note()], 1.2)).channels[0]!;
  assert.ok(centroid(spectrum(fed, at(0.3), 8192, 1), fs) > 1.5 * centroid(spectrum(plain, at(0.3), 8192, 1), fs));
  const pair = (articulation: NoteEvent["articulation"]) => render(solo(tine, [note({ t: 0, dur: 0.5 }), note({ t: 0.5, dur: 0.5, pitch: 64, articulation })], 1.2)).channels[0]!;
  assert.ok(attackRatio(pair("legato"), fs, 0.5) < 1.3 && attackRatio(pair("normal"), fs, 0.5) > 1.3, `joined ${attackRatio(pair("legato"), fs, 0.5).toFixed(2)}, struck ${attackRatio(pair("normal"), fs, 0.5).toFixed(2)}`);
  assert.ok(Math.abs(cents(peakNear(spectrum(pair("legato"), at(0.7), 8192, 2), fs, pitchToHz(64), 50).hz, pitchToHz(64))) < 3);
});

const open: SubtractiveSpec = { kind: "subtractive", drift: 0, filter: { cutoff: 22000, envelope: 0, keyTracking: 0, velocity: 0, resonance: 0, poles: 2 }, sustain: 1 };

test("subtractive: a saw's harmonics fall as 1/n, a square has only the odd ones, and no harmonic folds at any pitch", () => {
  const saw = render(solo(open, [note({ pitch: 45 })], 1.3)).channels[0]!;
  const mags = spectrum(saw, at(0.4), 32768, 2);
  const first = peakNear(mags, fs, 110, 30).amp;
  for (const n of [2, 3, 5, 8, 13, 21, 34]) {
    const db = 20 * Math.log10(peakNear(mags, fs, 110 * n, 20).amp / first);
    assert.ok(Math.abs(db - 20 * Math.log10(1 / n)) < 0.5, `harmonic ${n}: ${db.toFixed(2)} dB against ${(20 * Math.log10(1 / n)).toFixed(2)}`);
  }
  const square = spectrum(render(solo({ ...open, oscillators: [{ shape: "square" }] }, [note({ pitch: 45 })], 1.3)).channels[0]!, at(0.4), 32768, 2);
  assert.ok(peakNear(square, fs, 220, 20).amp < 1e-4 * peakNear(square, fs, 330, 20).amp);
  for (const shape of ["saw", "square", "pulse", "triangle"] as const) {
    for (const pitch of [84, 96, 108, 113.37]) {
      const x = render(solo({ ...open, oscillators: [{ shape, width: 0.3 }] }, [note({ pitch })], 1.3)).channels[0]!;
      const stray = strongestStray(spectrum(x, at(0.4), 16384, 1), fs, pitchToHz(pitch), 60);
      assert.ok(stray < -80, `${shape} at pitch ${pitch}: strongest stray component ${stray.toFixed(1)} dB`);
    }
  }
});

test("subtractive: the filter cuts at its cut-off, follows the keys and the envelope, and a harder note opens it", () => {
  const closed: SubtractiveSpec = { kind: "subtractive", drift: 0, filter: { cutoff: 1000, envelope: 0, keyTracking: 0, velocity: 0, resonance: 0, poles: 4 }, sustain: 1 };
  const ratio = (spec: SubtractiveSpec, pitch: number, n: number) => {
    const mags = spectrum(render(solo(spec, [note({ pitch, vel: 1 })], 1.3)).channels[0]!, at(0.5), 32768, 2);
    return 20 * Math.log10(peakNear(mags, fs, pitchToHz(pitch) * n, 20).amp / peakNear(mags, fs, pitchToHz(pitch), 20).amp) - 20 * Math.log10(1 / n);
  };
  // Harmonic 16 of 250 Hz is two octaves above the cut-off: four poles take 48 dB from it.
  const twoOctaves = ratio(closed, 59.0, 16);
  assert.ok(Math.abs(twoOctaves - -48) < 4, `two octaves above the cut-off: ${twoOctaves.toFixed(1)} dB`);
  const tracked = ratio({ ...closed, filter: { ...closed.filter, keyTracking: 1 } }, 84, 4);
  assert.ok(tracked > ratio(closed, 84, 4) + 25, `with key tracking the filter is two octaves higher two octaves up: ${tracked.toFixed(1)} dB against ${ratio(closed, 84, 4).toFixed(1)}`);
  const swept = render(solo({ kind: "subtractive", filter: { cutoff: 300, envelope: 5, decay: 0.3, sustain: 0 } }, [note()], 1.3)).channels[0]!;
  const early = centroid(spectrum(swept, at(0.08), 2048, 1), fs), late = centroid(spectrum(swept, at(0.8), 2048, 1), fs);
  assert.ok(early > 1.5 * late, `the envelope opens the filter and lets it close: centroid ${early.toFixed(0)} → ${late.toFixed(0)} Hz`);
  const bright = [0.2, 0.9].map((vel) => centroid(spectrum(render(solo({ kind: "subtractive" }, [note({ vel })], 1.3)).channels[0]!, at(0.5), 8192, 1), fs));
  assert.ok(bright[1]! > 1.3 * bright[0]!, `centroid ${bright.map((b) => b.toFixed(0))}`);
});

test("subtractive: unison copies are wide and beat, oscillators run free so two notes differ, legato glides", () => {
  const wide = render(solo({ kind: "subtractive", oscillators: [{ shape: "saw", unison: 5, spread: 30 }] }, [note()], 1.3));
  let differ = 0;
  for (let i = at(0.2); i < at(1); i++) differ += (wide.channels[0]![i]! - wide.channels[1]![i]!) ** 2;
  assert.ok(Math.sqrt(differ / at(0.8)) > 0.3 * rms(wide.channels[0]!, at(0.2), at(1)), "left and right differ");
  const performance = solo({ kind: "subtractive" }, [note({ t: 0, dur: 0.3 }), note({ t: 0.5, dur: 0.3 })], 1);
  const a = render(performance).channels[0]!;
  same(a, render(performance).channels[0]);
  let apart = 0;
  for (let i = 0; i < at(0.3); i++) apart += (a[i]! - a[i + at(0.5)]!) ** 2;
  assert.ok(Math.sqrt(apart / at(0.3)) > 0.1 * rms(a, 0, at(0.3)));
  const glide = render(solo({ kind: "subtractive", glide: 0.1 }, [note({ t: 0, dur: 0.5 }), note({ t: 0.5, dur: 0.5, pitch: 72, articulation: "legato" })], 1.2)).channels[0]!;
  const mid = peakNear(spectrum(glide, at(0.5), 2048, 8), fs, pitchToHz(66), 700).hz;
  assert.ok(mid > pitchToHz(61) && mid < pitchToHz(71), `in the glide: ${mid.toFixed(0)} Hz`);
  assert.ok(Math.abs(cents(peakNear(spectrum(glide, at(0.8), 8192, 2), fs, pitchToHz(72), 50).hz, pitchToHz(72))) < 5);
  assert.ok(finite(a) && largestStep(a, a.length - 480) < 1e-4);
});

/** A recorded "note": a decaying tone with three harmonics, at the given pitch and rate. */
function recording(pitch: number, seconds: number, rate: number, bright = 1): Pcm {
  const hz = pitchToHz(pitch);
  const channel = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < channel.length; i++) {
    const t = i / rate;
    channel[i] = 0.4 * Math.exp(-t * 1.5) * (Math.sin(2 * Math.PI * hz * t) + 0.5 * bright * Math.sin(2 * Math.PI * 2 * hz * t) + 0.25 * bright * Math.sin(2 * Math.PI * 3 * hz * t));
  }
  return { sampleRate: rate, channels: [channel] };
}

test("sampler: a zone plays at the note's pitch from any source rate, and the zone is chosen by pitch and by strength", () => {
  const media = { low: recording(48, 1.5, 44100), high: recording(72, 1.5, 32000), soft: recording(60, 1.5, 48000, 0.2), hard: recording(60, 1.5, 48000, 2) };
  const keys: SamplerSpec = { kind: "sampler", humanize: 0, velocityTone: 0, zones: [{ src: "low", root: 48, high: 59 }, { src: "high", root: 72, low: 60 }] };
  for (const pitch of [41, 48, 55, 60, 72, 79.5]) {
    const x = render(solo(keys, [note({ pitch })], 1.2), { media }).channels[0]!;
    const off = cents(peakNear(spectrum(x, at(0.2), 16384, 2), fs, pitchToHz(pitch), 50).hz, pitchToHz(pitch));
    assert.ok(Math.abs(off) < 0.5, `pitch ${pitch}: ${off.toFixed(2)} cents`);
  }
  const layers: SamplerSpec = { kind: "sampler", humanize: 0, velocityTone: 0, zones: [{ src: "soft", highVelocity: 0.5 }, { src: "hard", lowVelocity: 0.5 }] };
  const second = (vel: number) => {
    const mags = spectrum(render(solo(layers, [note({ vel })], 1.2), { media }).channels[0]!, at(0.2), 16384, 2);
    return peakNear(mags, fs, pitchToHz(60) * 2, 30).amp / peakNear(mags, fs, pitchToHz(60), 30).amp;
  };
  assert.ok(Math.abs(second(0.3) - 0.1) < 0.01 && Math.abs(second(0.8) - 1) < 0.05, `second harmonic ${second(0.3).toFixed(3)} soft, ${second(0.8).toFixed(3)} hard`);
  assert.throws(() => render(solo({ kind: "sampler", zones: [{ src: "gone" }] }, [note()], 1), { media }), /zone plays "gone"/);
  const up = render(solo({ kind: "sampler", humanize: 0, velocityTone: 0, zones: [{ src: "hard", root: 60 }] }, [note({ pitch: 96, vel: 1 })], 1.2), { media }).channels[0]!;
  const stray = strongestStray(spectrum(up, at(0.06), 4096, 1), fs, pitchToHz(96), 150);
  assert.ok(stray < -70, `three octaves up: strongest stray component ${stray.toFixed(1)} dB`);
});

test("sampler: a loop holds a note longer than its recording, recordings take turns, a soft note is duller, a one-shot ignores the note's end", () => {
  const steady: Pcm = { sampleRate: fs, channels: [Float32Array.from({ length: fs / 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 240 * i) / fs))] };
  const media = { steady, a: recording(60, 0.5, fs, 0.2), b: recording(60, 0.5, fs, 2) };
  const looped = render(solo({ kind: "sampler", humanize: 0, velocityTone: 0, zones: [{ src: "steady", root: 59, loop: [0.1, 0.4] }] }, [note({ t: 0, dur: 2, pitch: 59, vel: 1 })], 2), { media }).channels[0]!;
  assert.ok(Math.abs(rms(looped, at(1.5), at(1.9)) / (0.3 * Math.SQRT1_2 * Math.SQRT1_2) - 1) < 0.01, "the loop still sounds at 1.5 s, at its level");
  assert.ok(largestStep(looped, at(0.3), at(1.9)) < 0.3 * 2 * Math.PI * 240 / fs * 0.75, "no step at the loop's seam (240 Hz fits the loop a whole number of times)");
  const turns: SamplerSpec = { kind: "sampler", humanize: 0, velocityTone: 0, zones: [{ src: "a" }, { src: "b" }] };
  const three = render(solo(turns, [0, 0.6, 1.2].map((t) => note({ t, dur: 0.4 })), 1.8), { media }).channels[0]!;
  const tone = (from: number) => {
    const mags = spectrum(three, at(from), 8192, 2);
    return peakNear(mags, fs, pitchToHz(60) * 2, 30).amp / peakNear(mags, fs, pitchToHz(60), 30).amp;
  };
  assert.ok(Math.abs(tone(0.05) - tone(1.25)) < 0.02 && Math.abs(tone(0.05) - tone(0.65)) > 0.5, `turns ${[0.05, 0.65, 1.25].map((t) => tone(t).toFixed(2))}`);
  const dull = [0.05, 1].map((vel) => centroid(spectrum(render(solo({ kind: "sampler", humanize: 0, velocityTone: 1, zones: [{ src: "b" }] }, [note({ vel, dur: 0.1, pitch: 84 })], 0.2), { media }).channels[0]!, at(0.06), 2048, 1), fs));
  assert.ok(dull[1]! > 1.1 * dull[0]!, `centroid ${dull.map((d) => d.toFixed(0))}`);
  const shot = render(solo({ kind: "sampler", oneShot: true, zones: [{ src: "a" }] }, [note({ t: 0, dur: 0.01 })], 0.1), { media }).channels[0]!;
  assert.ok(rms(shot, at(0.3), at(0.4)) > 0.01 && shot.length >= at(0.5));
  const human = render(solo({ kind: "sampler", zones: [{ src: "a" }] }, [note({ t: 0, dur: 0.3 }), note({ t: 0.6, dur: 0.3 })], 1), { media }).channels[0]!;
  let apart = 0;
  for (let i = 0; i < at(0.3); i++) apart += (human[i]! - human[i + at(0.6)]!) ** 2;
  assert.ok(Math.sqrt(apart / at(0.3)) > 0.01 * rms(human, 0, at(0.3)), "two notes of one recording differ by the seeded detune and level");
});

// A synthesizer's vibrato is read back from its sound by the tone reading the presets are fitted with (2026-11-13:
// NSynth's synthesizers have one in about a third of their notes).
test("subtractive and wavetable: a vibrato has the rate and depth asked, and none is there unless asked", async () => {
  const { toneShape } = await import("../analysis/tone");
  for (const spec of [{ kind: "subtractive", oscillators: [{ shape: "saw" }], filter: { cutoff: 3000, envelope: 0 } }, { kind: "wavetable", position: 2 / 3 }] as const) {
    const read = (more: object) => {
      const x = render({ duration: 2.2, seed: 2, parts: [{ id: "a", instrument: { ...spec, ...more } as never, notes: [note({ dur: 2 })] }] }, { sampleRate: fs }).channels[0]!;
      return toneShape(x, fs, { hz: pitchToHz(60), off: 2.05 }).vibrato;
    };
    const asked = read({ vibratoCents: 15, vibratoRate: 5 });
    assert.ok(Math.abs(asked.hz - 5) < 0.3 && Math.abs(asked.cents - 15) < 3, `${spec.kind}: ${JSON.stringify(asked)}`);
    assert.ok(read({}).cents < 3, `${spec.kind}: a vibrato where none was asked`);
  }
});
