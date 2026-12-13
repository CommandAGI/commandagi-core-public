// granular: grains of a recording or of another instrument's note, at the note's pitch, at the density asked, frozen
// or scanning, spread in pitch and place, the same for the same seed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent, type Pcm } from "../performance";
import "./index";
import type { GranularInstrumentSpec } from "./granular";
import { centroid, cents, finite, peakNear, rms, same, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const db = (ratio: number) => 20 * Math.log10(ratio);
const tone = (hz: number, seconds = 2, rate = 44100): Pcm => ({ sampleRate: rate, channels: [Float32Array.from({ length: seconds * rate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate))] });
/** A sine that rises from 200 Hz to 3200 Hz over 4 s: where a grain reads, it says by its pitch. */
const sweep: Pcm = (() => {
  const rate = 48000, x = new Float32Array(4 * rate);
  let phase = 0;
  for (let i = 0; i < x.length; i++) {
    phase += (2 * Math.PI * 200 * 16 ** (i / x.length)) / rate;
    x[i] = 0.5 * Math.sin(phase);
  }
  return { sampleRate: rate, channels: [x] };
})();
const media = { a440: tone(440), sweep };
const base: GranularInstrumentSpec = { kind: "granular", src: "a440", root: 69, pitchSpread: 0, attack: 0.01, sustain: 1 };
/** The power-weighted mean frequency within 60 cents of `hz`: grains at random phases make a partial a band, and
 *  this is its middle. */
const middle = (x: Float32Array, hz: number) => {
  const mags = spectrum(x, at(0.3), 65536, 1);
  const perBin = fs / (2 * mags.length);
  let sum = 0, weight = 0;
  for (let k = Math.floor((hz * 2 ** (-60 / 1200)) / perBin); k <= Math.ceil((hz * 2 ** (60 / 1200)) / perBin); k++) {
    sum += k * perBin * mags[k]! ** 2;
    weight += mags[k]! ** 2;
  }
  return sum / weight;
};
const play = (spec: GranularInstrumentSpec, more: Partial<NoteEvent> = {}, seconds = 2.5, seed = 7) => render({ ...solo(spec, [{ t: 0.05, dur: 2, pitch: 69, vel: 1, ...more }], seconds), seed }, { media });

test("the grains sound at the note's pitch, from any source rate, and at the root they are the source's pitch", () => {
  for (const pitch of [57, 69, 76, 88]) {
    const x = play(base, { pitch }).channels[0]!;
    const off = cents(middle(x, pitchToHz(pitch)), pitchToHz(pitch));
    assert.ok(Math.abs(off) < 5, `pitch ${pitch}: ${off.toFixed(2)} cents`);
  }
  assert.throws(() => play({ kind: "granular", src: "gone" }), /a granular instrument reads "gone"/);
  assert.throws(() => play({ kind: "granular" }), /needs a source/);
});

test("grains start `density` times a second, at seeded times, and the level holds from 10 to 160 grains a second", () => {
  // Short grains of a steady tone: each grain is one bump of the level.
  for (const density of [10, 40]) {
    const x = play({ ...base, density, size: 0.006, shape: "triangle", jitter: 0 }, {}, 2.5).channels[0]!;
    const hop = at(0.001);
    let bumps = 0, was = false;
    let peak = 0;
    for (let i = at(0.1); i < at(2); i++) peak = Math.max(peak, Math.abs(x[i]!));
    for (let i = at(0.1); i < at(2); i += hop) {
      const on = rms(x, i, i + hop) > 0.15 * peak;
      if (on && !was) bumps++;
      was = on;
    }
    const rate = bumps / 1.9;
    assert.ok(Math.abs(rate / density - 1) < 0.25, `${density} asked: ${rate.toFixed(1)} grains a second`);
  }
  const levels = [10, 40, 160].map((density) => rms(play({ ...base, density, size: 0.08 }).channels[0]!, at(0.5), at(1.9)));
  assert.ok(Math.abs(db(levels[2]! / levels[0]!)) < 3, `the level from 10 to 160 grains a second: ${levels.map((l) => db(l).toFixed(1))} dB`);
});

test("frozen, the grains read one place; scanning, they move through the source; reversed grains read backward", () => {
  const bright = (x: Float32Array, t: number) => centroid(spectrum(x, at(t), 8192, 1), fs);
  const frozen = play({ ...base, src: "sweep", root: 69, position: 0.25, freeze: true, scan: 1 }, {}, 2.5).channels[0]!;
  assert.ok(Math.abs(bright(frozen, 1.5) / bright(frozen, 0.3) - 1) < 0.1, `frozen: ${bright(frozen, 0.3).toFixed(0)} and ${bright(frozen, 1.5).toFixed(0)} Hz`);
  const scanning = play({ ...base, src: "sweep", root: 69, position: 0.1, scan: 1 }, {}, 2.5).channels[0]!;
  // The sweep doubles each second: a second of scan reads an octave higher.
  const ratio = bright(scanning, 1.5) / bright(scanning, 0.5);
  assert.ok(ratio > 1.7 && ratio < 2.3, `scanning: ${bright(scanning, 0.5).toFixed(0)} → ${bright(scanning, 1.5).toFixed(0)} Hz`);
  const forward = play({ ...base, src: "sweep", position: 0.5, size: 0.2, freeze: true }).channels[0]!;
  const backward = play({ ...base, src: "sweep", position: 0.5, size: 0.2, freeze: true, reverse: 1 }).channels[0]!;
  assert.ok(forward.some((v, i) => v !== backward[i]), "a reversed grain is another sound");
});

test("the pitch spread widens each partial, the pan spread widens the image, and the same seed is the same grains", () => {
  const width = (x: Float32Array) => {
    const mags = spectrum(x, at(0.5), 32768, 2);
    const peak = peakNear(mags, fs, 440, 100).amp;
    const perBin = fs / (2 * mags.length);
    let bins = 0;
    for (let k = Math.round(400 / perBin); k < Math.round(480 / perBin); k++) if (mags[k]! > 0.1 * peak) bins++;
    return bins * perBin;
  };
  const narrow = width(play({ ...base, size: 0.25 }).channels[0]!), wide = width(play({ ...base, size: 0.25, pitchSpread: 100 }).channels[0]!);
  assert.ok(wide > 2 * narrow, `the partial at 440 Hz is ${narrow.toFixed(1)} Hz wide, ${wide.toFixed(1)} Hz with 100 cents of spread`);
  const middle = play({ ...base, panSpread: 0 });
  same(middle.channels[0], middle.channels[1], "no spread: a mono source stays in the middle");
  const spread = play({ ...base, panSpread: 1 });
  let lr = 0, ll = 0, rr = 0;
  for (let i = at(0.3); i < at(1.8); i++) {
    lr += spread.channels[0]![i]! * spread.channels[1]![i]!;
    ll += spread.channels[0]![i]! ** 2;
    rr += spread.channels[1]![i]! ** 2;
  }
  assert.ok(lr / Math.sqrt(ll * rr) < 0.8, `full spread: the two sides correlate ${(lr / Math.sqrt(ll * rr)).toFixed(2)}`);
  same(play(base).channels[0], play(base).channels[0], "twice");
  const other = play(base, {}, 2.5, 8).channels[0]!;
  assert.ok(play(base).channels[0]!.some((v, i) => v !== other[i]), "another seed");
});

test("the source may be another instrument's note: a marimba's bar played as a pad at the note's pitch", () => {
  const pad: GranularInstrumentSpec = { kind: "granular", source: { preset: "marimba", pitch: 60, seconds: 1 }, position: 0.05, scan: 0.02, pitchSpread: 0, attack: 0.2 };
  const x = play(pad, { pitch: 67 }).channels[0]!;
  assert.ok(finite(x) && rms(x, at(1), at(1.8)) > 0.01, "it sounds the whole note, past the bar's own ring");
  const off = cents(middle(x, pitchToHz(67)), pitchToHz(67));
  assert.ok(Math.abs(off) < 8, `the bar's pitch moved to the note's: ${off.toFixed(2)} cents`);
  assert.throws(() => play({ kind: "granular", source: { preset: "theremin" } }), /a granular instrument's source: "theremin" is not a preset/);
});
