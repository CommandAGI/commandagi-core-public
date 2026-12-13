import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent } from "../performance";
import "./index";
import type { WindSpec } from "./wind";
import { centroid, cents, finite, largestStep, peakNear, rms, same, solo, spectrum, strongestStray } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const bores = ["reed", "lip", "jet"] as const;
const one = (spec: WindSpec, note: Partial<NoteEvent> = {}, duration = 1.5) =>
  render(solo(spec, [{ t: 0.05, dur: duration - 0.3, pitch: 67, vel: 0.7, ...note }], duration)).channels[0]!;
const pitchOf = (x: Float32Array, from: number, pitch: number) => cents(peakNear(spectrum(x, at(from), 16384, 2), fs, pitchToHz(pitch), 120).hz, pitchToHz(pitch));

test("a reed, the lips and a jet sound the note within 8 cents, soft and loud, over four octaves", () => {
  for (const bore of bores) {
    // The jet overblows at the hardest breath under pitch 54 (a flute's lowest note is 59).
    for (const pitch of bore === "jet" ? [55, 60, 72, 84, 96] : [40, 48, 60, 72, 84, 90]) {
      for (const vel of [0.15, 0.55, 0.95]) {
        const off = pitchOf(one({ kind: "wind", bore, noise: 0 }, { pitch, vel }), 0.5, pitch);
        assert.ok(Math.abs(off) < 8, `${bore} pitch ${pitch} strength ${vel}: ${off.toFixed(1)} cents`);
      }
    }
  }
});

test("more breath is louder and brighter", () => {
  for (const bore of bores) {
    for (const pitch of [60, 72]) {
      const [soft, loud] = [0.2, 0.95].map((vel) => {
        const x = one({ kind: "wind", bore, noise: 0 }, { vel, pitch });
        return { level: rms(x, at(0.5), at(1)), centroid: centroid(spectrum(x, at(0.5), 16384, 1), fs) };
      });
      assert.ok(loud!.level > 2.5 * soft!.level, `${bore} ${pitch}: level ${soft!.level.toFixed(4)} → ${loud!.level.toFixed(4)}`);
      assert.ok(loud!.centroid > 1.1 * soft!.centroid, `${bore} ${pitch}: centroid ${soft!.centroid.toFixed(0)} → ${loud!.centroid.toFixed(0)} Hz`);
    }
  }
});

test("a legato note keeps the breath: the level does not dip, and the new pitch is reached; tongued, it dips", () => {
  for (const bore of bores) {
    const pair = (articulation: NoteEvent["articulation"]) =>
      render(solo({ kind: "wind", bore, noise: 0 }, [{ t: 0, dur: 0.6, pitch: 65, vel: 0.7 }, { t: 0.6, dur: 0.6, pitch: 69, vel: 0.7, articulation }], 1.4)).channels[0]!;
    const dip = (x: Float32Array) => {
      let least = Infinity;
      for (let t = 0.58; t < 0.75; t += 0.01) least = Math.min(least, rms(x, at(t), at(t + 0.015)));
      return least / rms(x, at(0.35), at(0.55));
    };
    const joined = pair("legato"), tongued = pair("normal");
    assert.ok(dip(joined) > 0.6, `${bore} joined: ${dip(joined).toFixed(2)}`);
    assert.ok(dip(tongued) < 0.75 * dip(joined), `${bore} tongued: ${dip(tongued).toFixed(2)} against ${dip(joined).toFixed(2)}`);
    assert.ok(Math.abs(pitchOf(joined, 0.8, 69)) < 8, `${bore}: ${pitchOf(joined, 0.8, 69).toFixed(1)} cents`);
  }
});

test("a bend moves the pitch by its cents, a swell raises the level, a flutter beats 25 times a second", () => {
  for (const bore of bores) {
    const bent = one({ kind: "wind", bore, noise: 0 }, { pitch: 70, pitchCurve: [[0.2, 0], [0.4, 100]] }, 2);
    assert.ok(Math.abs(pitchOf(bent, 0.8, 71)) < 8, `${bore} bent: ${pitchOf(bent, 0.8, 71).toFixed(1)} cents`);
    const swell = one({ kind: "wind", bore, noise: 0 }, { vel: 0.9, ampCurve: [[0, 0.2], [1.5, 1]] }, 2);
    assert.ok(rms(swell, at(1.4), at(1.6)) > 2 * rms(swell, at(0.3), at(0.5)), `${bore} swell`);
    const flutter = one({ kind: "wind", bore, noise: 0 }, { articulation: "tremolo" }, 1.5);
    let crossings = 0;
    const mean = rms(flutter, at(0.4), at(1));
    let above = false;
    for (let t = 0.4; t < 1; t += 0.002) {
      const now = rms(flutter, at(t), at(t + 0.01)) > mean;
      if (now && !above) crossings++;
      above = now;
    }
    assert.ok(Math.abs(crossings - 15) <= 2, `${bore}: ${crossings} beats in 0.6 s`);
  }
});

test("the breath's noise is in the sound, and each note's is its own; the same performance is the same samples", () => {
  for (const bore of bores) {
    const clean = one({ kind: "wind", bore, noise: 0 });
    const breathy = one({ kind: "wind", bore, noise: 0.3 });
    const hz = peakNear(spectrum(clean, at(0.5), 16384, 2), fs, pitchToHz(67), 100).hz;
    const between = (x: Float32Array) => strongestStray(spectrum(x, at(0.5), 16384, 1), fs, hz, hz * 0.2, 200);
    assert.ok(between(breathy) > between(clean) + 15, `${bore}: between the partials ${between(clean).toFixed(0)} dB clean, ${between(breathy).toFixed(0)} dB breathy`);
    const performance = solo({ kind: "wind", bore }, [{ t: 0, dur: 0.4, pitch: 67, vel: 0.7 }, { t: 0.6, dur: 0.4, pitch: 67, vel: 0.7 }], 1.2);
    const a = render(performance).channels[0]!;
    same(a, render(performance).channels[0]);
    let differ = 0;
    for (let i = 0; i < at(0.4); i++) differ += (a[i]! - a[i + at(0.6)]!) ** 2;
    assert.ok(Math.sqrt(differ / at(0.4)) / rms(a, 0, at(0.4)) > 0.02, `${bore}: two equal notes differ`);
  }
});

test("no NaN, a note ends in silence without a click, and a high note has nothing off its partials above -50 dB (-40 dB for the jet)", () => {
  for (const bore of bores) {
    const out = render(solo({ kind: "wind", bore }, [{ t: 0, dur: 0.3, pitch: 60, vel: 1, articulation: "staccato" }], 0.3));
    const x = out.channels[0]!;
    assert.ok(finite(x));
    assert.ok(x.length < at(1.2), `${bore} ended after ${(x.length / fs).toFixed(2)} s`);
    assert.ok(largestStep(x, at(0.3)) <= 1.25 * largestStep(x, at(0.1), at(0.3)), `${bore}: a step at the end`);
    assert.ok(largestStep(x, x.length - 480) < 1e-4);
    const high = one({ kind: "wind", bore, noise: 0 }, { pitch: 91, vel: 1 }, 1);
    const hz = peakNear(spectrum(high, at(0.4), 16384, 2), fs, pitchToHz(91), 100).hz;
    const stray = strongestStray(spectrum(high, at(0.4), 16384, 1), fs, hz, 80);
    // The jet's pipe is one and a half periods long: its own resonances at thirds of the note show under the tone.
    assert.ok(stray < (bore === "jet" ? -40 : -50), `${bore}: strongest stray component ${stray.toFixed(1)} dB`);
  }
});
