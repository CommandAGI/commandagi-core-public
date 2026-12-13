import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent } from "../performance";
import "./index";
import { modeRatios, type ModalSpec } from "./modal";
import { centroid, cents, decayTime, finite, largestStep, peakNear, rms, same, solo, spectrum, strongestStray } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const one = (spec: ModalSpec, note: Partial<NoteEvent> = {}, duration = 1.5) =>
  render(solo(spec, [{ t: 0.05, dur: 1, pitch: 60, vel: 0.8, ...note }], duration)).channels[0]!;

test("a bar's modes are at a free bar's ratios, a tuned bar's at 1 : 4 : 10, a list's where the list says", () => {
  const hz = pitchToHz(60);
  for (const [modes, ratios] of [
    ["bar", [1, 2.7565, 5.4039, 8.9330]],
    ["tunedBar", [1, 3.984, 10.668]],
    ["membrane", [1, 1.594, 2.136, 2.296, 2.653]],
    ["tube", [2, 121 / 40.5, 169 / 40.5]],
    [[[1, 1], [1.37, 0.5], [3.11, 0.5]], [1, 1.37, 3.11]],
  ] as const) {
    const x = one({ kind: "modal", modes: modes as ModalSpec["modes"], count: 10, decay: 4, damping: 0.2, hardness: 1, noise: 0 });
    const mags = spectrum(x, at(0.1), 32768, 2);
    for (const ratio of ratios) {
      const found = peakNear(mags, fs, hz * ratio, 25);
      assert.ok(Math.abs(cents(found.hz, hz * ratio)) < 1 && found.amp > 1e-4, `${typeof modes === "string" ? modes : "list"} mode at ${ratio}: ${cents(found.hz, hz * ratio).toFixed(2)} cents`);
    }
  }
  assert.ok(Math.abs(modeRatios("bar", 2)[1]![0] - (5 / 3.0112) ** 2) < 1e-9);
});

test("the first mode falls 60 dB in the spec's seconds, a higher mode sooner by the damping, a higher note by the tracking", () => {
  const spec: ModalSpec = { kind: "modal", modes: [[1, 1], [4, 1]], decay: 2, damping: 1, decayTracking: 0.5, hardness: 1 };
  const x = one(spec, { dur: 3 }, 3);
  const first = decayTime(x, fs, pitchToHz(60), 0.2, 1.4);
  const fourth = decayTime(x, fs, pitchToHz(60) * 4, 0.1, 0.4);
  assert.ok(Math.abs(first / 2 - 1) < 0.03, `first mode ${first.toFixed(3)} s`);
  assert.ok(Math.abs(fourth / 0.5 - 1) < 0.05, `the mode at 4 times: ${fourth.toFixed(3)} s`);
  const octave = decayTime(one(spec, { pitch: 72, dur: 3 }, 3), fs, pitchToHz(72), 0.2, 0.8);
  assert.ok(Math.abs(octave / 1 - 1) < 0.03, `an octave up ${octave.toFixed(3)} s`);
});

test("a harder stroke and a harder mallet are brighter; a soft stroke is not only a quieter copy", () => {
  const spec: ModalSpec = { kind: "modal", modes: "bar", count: 8, hardness: 0.4 };
  const bright = (extra: Partial<ModalSpec>, vel: number) => centroid(spectrum(one({ ...spec, ...extra }, { vel, pitch: 67 }), at(0.05), 4096, 1), fs);
  const levels = [0.2, 0.5, 0.9].map((vel) => bright({}, vel));
  assert.ok(levels[0]! * 1.07 < levels[1]! && levels[1]! * 1.07 < levels[2]! && levels[0]! * 1.2 < levels[2]!, `centroids by strength ${levels.map((v) => v.toFixed(0))}`);
  const mallets = [0, 0.5, 1].map((hardness) => bright({ hardness }, 0.7));
  assert.ok(mallets[0]! * 1.3 < mallets[1]! && mallets[1]! * 1.3 < mallets[2]!, `centroids by mallet ${mallets.map((v) => v.toFixed(0))}`);
  assert.ok(rms(one(spec, { vel: 0.9 })) > 4 * rms(one(spec, { vel: 0.3 })));
});

test("two equal strokes land at different places on the bar, and the same performance is the same samples", () => {
  const performance = solo({ kind: "modal", modes: "tunedBar", decay: 0.3 }, [{ t: 0, dur: 0.2, pitch: 60, vel: 0.7 }, { t: 0.5, dur: 0.2, pitch: 60, vel: 0.7 }], 1);
  const a = render(performance).channels[0]!;
  same(a, render(performance).channels[0]);
  let differ = 0;
  for (let i = 0; i < at(0.4); i++) differ += (a[i]! - a[i + at(0.5)]!) ** 2;
  assert.ok(Math.sqrt(differ / at(0.4)) / rms(a, 0, at(0.4)) > 0.02);
});

test("a damped bar stops at the note's end unless the pedal holds it; the discs of a vibraphone swing the level", () => {
  const spec: ModalSpec = { kind: "modal", modes: "tunedBar", decay: 6, damped: true, release: 0.1 };
  const notes = [{ t: 0, dur: 0.3, pitch: 65, vel: 0.8 }];
  const stopped = render(solo(spec, notes, 1.2)).channels[0]!;
  const held = render({ duration: 1.2, parts: [{ id: "solo", instrument: spec, notes, controls: { sustain: [[0, 1]] } }] }).channels[0]!;
  assert.ok(rms(held, at(0.8), at(0.9)) > 30 * rms(stopped, at(0.8), at(0.9)));
  const ringing = render(solo({ ...spec, damped: false }, notes, 1.2)).channels[0]!;
  assert.ok(rms(ringing, at(0.8), at(0.9)) > 30 * rms(stopped, at(0.8), at(0.9)), "an undamped bar rings on");
  const swung = one({ kind: "modal", modes: [[1, 1]], decay: 600, tremolo: { hz: 5, depth: 0.5 } }, { dur: 2 }, 2);
  const levels: number[] = [];
  for (let t = 0.5; t < 1.5; t += 0.01) levels.push(rms(swung, at(t), at(t + 0.01)));
  assert.ok(Math.abs(Math.min(...levels) / Math.max(...levels) - 0.5) < 0.06, `trough over crest ${(Math.min(...levels) / Math.max(...levels)).toFixed(2)}`);
});

test("a roll is many strokes, a dead stroke is short, and a pitch curve bends the modes", () => {
  const spec: ModalSpec = { kind: "modal", modes: "tunedBar", decay: 0.25 };
  const roll = one(spec, { articulation: "tremolo", dur: 1 });
  let strokes = 0, low = true;
  for (let t = 0.05; t < 1.05; t += 0.004) {
    const loud = rms(roll, at(t), at(t + 0.004)) > 0.6 * rms(roll, at(0.05), at(0.06));
    if (loud && low) strokes++;
    low = !loud;
  }
  assert.ok(strokes >= 8 && strokes <= 14, `${strokes} strokes in a second`);
  assert.ok(rms(one(spec, { articulation: "muted" }), at(0.15), at(0.2)) < 0.05 * rms(one(spec), at(0.15), at(0.2)));
  const bent = one({ kind: "modal", modes: "membrane", decay: 3 }, { pitchCurve: [[0, 0], [0.3, 200]] });
  assert.ok(Math.abs(cents(peakNear(spectrum(bent, at(0.5), 16384, 2), fs, pitchToHz(62), 60).hz, pitchToHz(62))) < 3);
});

test("no NaN, no mode above 0.45 of the sample rate, nothing that is not a mode above -90 dB, and a silent end", () => {
  const x = one({ kind: "modal", modes: "bar", count: 12, hardness: 1, noise: 0, decay: 3, damping: 0 }, { pitch: 100, vel: 1 });
  assert.ok(finite(x));
  const mags = spectrum(x, at(0.1), 16384, 1);
  const hz = pitchToHz(100);
  const modes = modeRatios("bar", 12).map(([ratio]) => ratio * hz).filter((f) => f < 0.45 * fs);
  assert.equal(modes.length, 3, "of twelve modes three are under 21.6 kHz at this pitch");
  let stray = 0, strongest = 0;
  for (let k = 8; k < mags.length; k++) {
    const f = (k * fs) / (2 * mags.length);
    if (modes.some((mode) => Math.abs(f - mode) < 60)) strongest = Math.max(strongest, mags[k]!);
    else stray = Math.max(stray, mags[k]!);
  }
  assert.ok(20 * Math.log10(stray / strongest) < -90, `stray ${(20 * Math.log10(stray / strongest)).toFixed(1)} dB`);
  assert.ok(strongestStray(mags, fs, hz, 60) > -200);
  const ended = render(solo({ kind: "modal", decay: 0.2 }, [{ t: 0, dur: 0.1, pitch: 72, vel: 1 }], 0.1)).channels[0]!;
  assert.ok(largestStep(ended, ended.length - 480) < 1e-5 && ended.length < at(1.2), `${ended.length} samples`);
});
