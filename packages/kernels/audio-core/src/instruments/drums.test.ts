import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { instrumentKinds } from "../registry";
import { pitchToHz, type InstrumentSpec, type NoteEvent } from "../performance";
import { drumNotes, presets } from "./index";
import { ACOUSTIC_PIECES } from "./drums";
import { centroid, cents, finite, largestStep, peakNear, rms, same, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const kit: InstrumentSpec = { kind: "drums" };
const hit = (pitch: number, more: Partial<NoteEvent> = {}, spec = kit) => render(solo(spec, [{ t: 0, dur: 0.1, pitch, vel: 0.8, ...more }], 0.2));
const bright = (x: Float32Array, from = 0) => centroid(spectrum(x, at(from), 4096, 1), fs);

test("every piece of the General MIDI kit sounds, ends in silence, and holds no NaN; another note number is silent", () => {
  assert.deepEqual(drumNotes().filter((n) => n >= 35 && n <= 57).length, 23, "35 to 57 without a gap");
  for (const pitch of drumNotes()) {
    const out = hit(pitch);
    const x = out.channels[0]!, y = out.channels[1]!;
    assert.ok(finite(x) && finite(y), `piece ${pitch}`);
    assert.ok(Math.max(rms(x, 0, at(0.1)), rms(y, 0, at(0.1))) > 0.003, `piece ${pitch} sounds`);
    assert.ok(x.length < at(12), `piece ${pitch} ends (${(x.length / fs).toFixed(1)} s)`);
    assert.ok(largestStep(x, x.length - 480) < 1e-4, `piece ${pitch} ends in silence`);
    assert.ok(out.truePeakDb < 0, `piece ${pitch} peaks at ${out.truePeakDb.toFixed(1)} dBTP`);
  }
  assert.equal(rms(hit(90).channels[0]!), 0);
});

test("a kick's pitch falls after the blow, further for a harder blow, and a harder blow is brighter", () => {
  const pitchAt = (x: Float32Array, from: number, span = from < 0.1 ? 0.04 : 0.1) => {
    // The time between rising zero crossings: the head's pitch moves too fast for a spectrum.
    let first = -1, last = -1, count = 0;
    for (let i = at(from) + 1; i < at(from + span); i++) {
      if (x[i - 1]! < 0 && x[i]! >= 0) {
        if (first < 0) first = i;
        else count++;
        last = i;
      }
    }
    return (count * fs) / (last - first);
  };
  const smooth = (x: Float32Array) => {
    const out = new Float32Array(x.length);
    let low = 0;
    for (let i = 0; i < x.length; i++) out[i] = low += 0.03 * (x[i]! - low);
    return out;
  };
  const hard = smooth(hit(36, { vel: 1 }).channels[0]!), soft = smooth(hit(36, { vel: 0.3 }).channels[0]!);
  assert.ok(pitchAt(hard, 0.002) > 1.3 * pitchAt(hard, 0.15), `hard: ${pitchAt(hard, 0.002).toFixed(0)} Hz then ${pitchAt(hard, 0.15).toFixed(0)} Hz`);
  // The head's lowest mode (its table, fitted to recorded kicks: scripts/music/tones.mts hits).
  const { hz, modes } = ACOUSTIC_PIECES[36]!.head!;
  const settles = hz * Math.min(...modes.map(([ratio]) => ratio));
  assert.ok(Math.abs(pitchAt(hard, 0.15) / settles - 1) < 0.1, `it settles near ${settles.toFixed(1)} Hz: ${pitchAt(hard, 0.15).toFixed(1)}`);
  assert.ok(pitchAt(hard, 0.002) > 1.15 * pitchAt(soft, 0.002), `soft starts lower: ${pitchAt(soft, 0.002).toFixed(0)} Hz`);
  assert.ok(bright(hit(36, { vel: 1 }).channels[0]!) > 1.3 * bright(hit(36, { vel: 0.3 }).channels[0]!));
});

test("a snare is a head and its wires; hats and cymbals are bright and inharmonic; each piece's stroke is brighter when harder", () => {
  const snare = hit(38).channels[0]!;
  const mags = spectrum(snare, 0, 8192, 2);
  const head = ACOUSTIC_PIECES[38]!.head!.hz;
  assert.ok(peakNear(mags, fs, head, 150).amp > 0.01, `the head's first mode, ${head} Hz`);
  let wires = 0, total = 0;
  for (let k = 0; k < mags.length; k++) {
    total += mags[k]! ** 2;
    if ((k * fs) / (2 * mags.length) > 2500) wires += mags[k]! ** 2;
  }
  // VCSL's snare (CC0), which the kit's snare is fitted to, holds 15% of its energy above 2.5 kHz; with its wires
  // off, 0%.
  assert.ok(wires / total > 0.04, `${(100 * wires / total).toFixed(0)}% of a snare's energy is above 2.5 kHz`);
  assert.ok(bright(hit(42).channels[0]!) > 4000 && bright(hit(49).channels[0]!, 0.05) > 3000 && bright(hit(36).channels[0]!) < 600);
  for (const pitch of [38, 42, 45, 49, 51]) {
    const soft = bright(hit(pitch, { vel: 0.25 }).channels[0]!), hard = bright(hit(pitch, { vel: 1 }).channels[0]!);
    assert.ok(hard > 1.1 * soft, `piece ${pitch}: centroid ${soft.toFixed(0)} → ${hard.toFixed(0)} Hz`);
  }
});

test("a closed hat is short, an open hat rings, and closing the hat stops the open one", () => {
  const closed = hit(42).channels[0]!, open = hit(46).channels[0]!;
  assert.ok(rms(open, at(0.12), at(0.18)) > 20 * rms(closed, at(0.12), at(0.18)), `at 0.12 s the open hat is at ${rms(open, at(0.12), at(0.18)).toFixed(5)}, the closed one at ${rms(closed, at(0.12), at(0.18)).toFixed(5)}`);
  const choked = render(solo(kit, [{ t: 0, dur: 0.1, pitch: 46, vel: 0.8 }, { t: 0.2, dur: 0.1, pitch: 44, vel: 0.1 }], 0.5)).channels[0]!;
  assert.ok(rms(choked, at(0.32), at(0.37)) < 0.15 * rms(open, at(0.32), at(0.37)), "the pedal chokes the open hat");
  const crash = hit(49).channels[0]!;
  assert.ok(rms(crash, at(1), at(1.1)) > 0.01 * rms(crash, 0, at(0.1)) && crash.length > at(1.5), "a crash rings for seconds");
});

test("two equal strokes are not copies, the same performance is the same samples, and the kit is laid out left to right", () => {
  for (const pitch of [36, 38, 42, 49]) {
    const performance = solo(kit, [{ t: 0, dur: 0.1, pitch, vel: 0.8 }, { t: 1, dur: 0.1, pitch, vel: 0.8 }], 1.3);
    const a = render(performance).channels[0]!;
    same(a, render(performance).channels[0]);
    let differ = 0;
    for (let i = 0; i < at(0.2); i++) differ += (a[i]! - a[i + at(1)]!) ** 2;
    assert.ok(Math.sqrt(differ / at(0.2)) > 0.05 * rms(a, at(1), at(1.2)), `piece ${pitch}`);
  }
  const hat = hit(42), ride = hit(51), kick = hit(36);
  assert.ok(rms(hat.channels[0]!) > 1.2 * rms(hat.channels[1]!) && rms(ride.channels[1]!) > 1.2 * rms(ride.channels[0]!));
  assert.ok(Math.abs(rms(kick.channels[0]!) / rms(kick.channels[1]!) - 1) < 1e-6);
  const tuned = hit(45, {}, { kind: "drums", pieces: { 45: { tune: 12, pan: -1 } } });
  assert.ok(rms(tuned.channels[1]!) < 1e-6 && Math.abs(peakNear(spectrum(tuned.channels[0]!, at(0.15), 8192, 2), fs, 246, 200).hz - 246) < 8, "a piece is tuned and placed by the spec");
});

/** The power-weighted mean frequency within 60 cents of `hz`. */
function middle(mags: Float64Array, hz: number): number {
  const perBin = fs / (2 * mags.length);
  let sum = 0, weight = 0;
  for (let k = Math.floor((hz * 2 ** (-60 / 1200)) / perBin); k <= Math.ceil((hz * 2 ** (60 / 1200)) / perBin); k++) {
    sum += k * perBin * mags[k]! ** 2;
    weight += mags[k]! ** 2;
  }
  return sum / weight;
}

test("every kind is registered, and every preset renders its note at its pitch with a peak under full scale", () => {
  assert.deepEqual(instrumentKinds(), ["additive", "drums", "fm", "fx", "granular", "measured", "modal", "sampler", "stack", "string", "subtractive", "wavetable", "wind"]);
  const home: Record<string, number> = { electricBass: 40, doubleBass: 43, cello: 50, viola: 60, violin: 69, glockenspiel: 84, flute: 74, trumpet: 67, synthBass: 36, tubularBell: 60, marimba: 55, reeseBass: 36, "808bass": 33, taiko: 36, epicHit: 36, cinematicStrings: 67 };
  for (const [name, spec] of Object.entries(presets) as [string, InstrumentSpec][]) {
    // A kit's every note is measured in drum-machine.test.ts; a designed sound, shaped by its note, in fx.test.ts.
    if (spec.kind === "drums") continue;
    const designed = spec.kind === "fx";
    const pitch = designed ? 48 : home[name] ?? 60;
    for (const vel of [0.3, 1]) {
      const out = render(solo(spec, [{ t: 0.02, dur: 0.8, pitch, vel }], 1));
      const x = out.channels[0]!;
      assert.ok(finite(x) && out.truePeakDb < 0, `${name} at strength ${vel}: ${out.truePeakDb.toFixed(1)} dBTP`);
      // A soft tick is a click of 0.1 s: its loudness over the whole render is low.
      assert.ok(out.lufs > (name === "tick" ? -60 : -50) && out.lufs < -8, `${name} at strength ${vel}: ${out.lufs.toFixed(1)} LUFS`);
      assert.ok(x.length < at(40), `${name} ends`);
      if (designed) continue;
      // A tubular bell has no mode at its pitch: the ear makes the pitch of the modes at 2, 3 and 4.2 times it.
      const target = name === "tubularBell" ? 2 * pitchToHz(pitch) : pitchToHz(pitch);
      // Copies detuned around the note (unison, desks, grains) are several peaks, and each side holds the copies placed
      // there: the pitch is the power-weighted middle of both sides.
      const spread = spec.kind === "wavetable" || spec.kind === "stack" || spec.kind === "granular";
      const mags = spectrum(spread ? x.map((v, i) => v + out.channels[1]![i]!) : x, at(0.3), 16384, 2);
      const off = cents(spread ? middle(mags, target) : peakNear(mags, fs, target, 60).hz, target);
      assert.ok(Math.abs(off) < 12, `${name} at strength ${vel}: ${off.toFixed(1)} cents`);
    }
  }
});
