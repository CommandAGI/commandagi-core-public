// fx: each designed sound is shaped by its note's duration, and does what its name says, measured.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent } from "../performance";
import "./index";
import { FX_SOUNDS, type FxSpec } from "./fx";
import { centroid, cents, finite, peakNear, rms, same, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const db = (ratio: number) => 20 * Math.log10(ratio);
const T0 = 0.1;
const play = (spec: Partial<FxSpec>, more: Partial<NoteEvent> = {}, seconds = 5, seed = 7) => render({ ...solo({ kind: "fx", ...spec }, [{ t: T0, dur: 2, pitch: 48, vel: 1, ...more }], seconds), seed });
/** The last sample louder than `floor` dB under the peak, in seconds. */
const lastSound = (x: Float32Array, floor = -80) => {
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const limit = peak * 10 ** (floor / 20);
  for (let i = x.length - 1; i >= 0; i--) if (Math.abs(x[i]!) > limit) return i / fs;
  return 0;
};
/** RMS in dB over a span of the note, in fractions of its length `dur`. */
const level = (x: Float32Array, dur: number, from: number, to: number) => db(rms(x, at(T0 + from * dur), at(T0 + to * dur)) + 1e-12);

test("every sound lasts its note: it ends at the note's end, at 1 s and at 4 s (a braam's release after it)", () => {
  for (const sound of FX_SOUNDS) {
    for (const dur of [1, 4]) {
      const x = play({ sound }, { dur, pitch: sound === "tick" ? 96 : 48 }, dur + 1.5).channels[0]!;
      assert.ok(finite(x));
      const end = lastSound(x);
      const expected = sound === "tick" ? Math.min(dur, 0.12) : sound === "pulse" ? Math.min(dur, 0.45) : dur + (sound === "braam" ? 0.4 : 0);
      assert.ok(end <= T0 + expected + 0.001 && end > T0 + expected - (sound === "braam" ? 0.25 : sound === "tick" ? 0.1 : 0.15), `${sound}, ${dur} s: the last sound at ${(end - T0).toFixed(3)} s of the note`);
    }
  }
});

test("a riser grows over its note: louder, brighter, faster and higher, and peaks at its end; a downlifter is its mirror", () => {
  const dur = 4;
  const x = play({ sound: "riser", tone: 1 }, { dur }, 5).channels[0]!;
  const levels = [0.1, 0.3, 0.5, 0.7, 0.9].map((u) => level(x, dur, u - 0.05, u + 0.05));
  assert.ok(levels.every((v, k) => k === 0 || v > levels[k - 1]! + 2), `levels ${levels.map((v) => v.toFixed(1))} dB`);
  // The tone's pitch at three quarters is the note raised by 12·0.75² semitones (the curve is 2).
  const hz = peakNear(spectrum(x, at(T0 + 0.75 * dur - 0.04), 4096, 8), fs, pitchToHz(48 + 12 * 0.5625), 150).hz;
  assert.ok(Math.abs(cents(hz, pitchToHz(48 + 12 * 0.5625))) < 40, `at 3/4 the tone is ${hz.toFixed(1)} Hz, ${cents(hz, pitchToHz(48 + 12 * 0.5625)).toFixed(0)} cents from the curve`);
  const noise = play({ sound: "riser", tone: 0 }, { dur }, 5).channels[0]!;
  const bright = [0.2, 0.5, 0.95].map((u) => centroid(spectrum(noise, at(T0 + u * dur - 0.04), 4096, 1), fs));
  assert.ok(bright[0]! * 1.5 < bright[1]! && bright[1]! * 1.5 < bright[2]!, `the filter opens: centroids ${bright.map((b) => b.toFixed(0))} Hz`);
  const down = play({ sound: "downlifter", tone: 1 }, { dur }, 5).channels[0]!;
  const falling = [0.1, 0.3, 0.5, 0.7, 0.9].map((u) => level(down, dur, u - 0.05, u + 0.05));
  assert.ok(falling.every((v, k) => k === 0 || v < falling[k - 1]! - 2), `downlifter levels ${falling.map((v) => v.toFixed(1))} dB`);
  const start = peakNear(spectrum(down, at(T0 + 0.02), 4096, 8), fs, pitchToHz(60), 200).hz;
  assert.ok(Math.abs(cents(start, pitchToHz(48 + 12 * 0.98 ** 2))) < 60, `the downlifter starts an octave up: ${start.toFixed(1)} Hz`);
});

test("an impact is a sub at the note's pitch, a bright transient and a tail; a sub drop dives two octaves to its note", () => {
  const x = play({ sound: "impact" }, { dur: 2, pitch: 36 }, 3).channels[0]!;
  const sub = cents(peakNear(spectrum(x, at(T0 + 0.15), 16384, 2), fs, pitchToHz(36), 100).hz, pitchToHz(36));
  assert.ok(Math.abs(sub) < 10, `the sub: ${sub.toFixed(1)} cents`);
  const high = (from: number) => {
    const mags = spectrum(x, at(from), 1024, 4);
    let above = 0, all = 0;
    mags.forEach((m, k) => {
      all += m * m;
      if ((k * fs) / (2 * mags.length) > 2000) above += m * m;
    });
    return above / all;
  };
  assert.ok(high(T0) > 0.05 && high(T0) > 10 * high(T0 + 0.3), `the transient: ${(100 * high(T0)).toFixed(1)}% of the energy above 2 kHz in the first 21 ms, ${(100 * high(T0 + 0.3)).toFixed(2)}% at 0.3 s`);
  const drop = play({ sound: "subDrop" }, { dur: 2, pitch: 28 }, 3).channels[0]!;
  const early = peakNear(spectrum(drop, at(T0), 1024, 32), fs, pitchToHz(52), 300).hz;
  const late = cents(peakNear(spectrum(drop, at(T0 + 1.25), 16384, 2), fs, pitchToHz(28), 100).hz, pitchToHz(28));
  assert.ok(Math.abs(cents(early, pitchToHz(52))) < 100 && Math.abs(late) < 5, `in its first 21 ms ${early.toFixed(1)} Hz (E3 is ${pitchToHz(52).toFixed(1)}), at the end ${late.toFixed(1)} cents from E1`);
});

test("a whoosh passes: its band rises and falls, it is loudest near its middle, its pitch falls and it crosses the stereo field", () => {
  const dur = 2;
  const out = play({ sound: "whoosh", tone: 0 }, { dur }, 3);
  const [l, r] = [out.channels[0]!, out.channels[1]!];
  const mono = l.map((v, i) => v + r[i]!);
  const bright = [0.1, 0.55, 0.95].map((u) => centroid(spectrum(mono, at(T0 + u * dur - 0.02), 2048, 1), fs));
  assert.ok(bright[1]! > 2 * bright[0]! && bright[1]! > 2 * bright[2]!, `centroids ${bright.map((b) => b.toFixed(0))} Hz`);
  const levels = [0.15, 0.55, 0.9].map((u) => level(mono, dur, u - 0.05, u + 0.05));
  assert.ok(levels[1]! > levels[0]! + 6 && levels[1]! > levels[2]! + 6, `levels ${levels.map((v) => v.toFixed(1))} dB`);
  const side = (u: number) => db(rms(l, at(T0 + (u - 0.05) * dur), at(T0 + (u + 0.05) * dur)) / rms(r, at(T0 + (u - 0.05) * dur), at(T0 + (u + 0.05) * dur)));
  assert.ok(side(0.2) > 6 && side(0.85) < -6, `left over right: ${side(0.2).toFixed(1)} dB early, ${side(0.85).toFixed(1)} dB late`);
  const tone = play({ sound: "whoosh", tone: 1 }, { dur, pitch: 69 }, 3).channels[0]!;
  const [coming, going] = [0.15, 0.95].map((u) => peakNear(spectrum(tone, at(T0 + u * dur - 0.04), 4096, 8), fs, 440, 600).hz);
  assert.ok(coming! > 440 * 1.1 && going! < 440 / 1.1, `the Doppler pitch: ${coming!.toFixed(0)} Hz coming, ${going!.toFixed(0)} Hz going`);
});

test("a reverse swell rises from -60 dB to its loudest in its last 50 ms and is silent after its note's end", () => {
  for (const dur of [1.5, 3]) {
    const x = play({ sound: "reverseSwell" }, { dur }, dur + 1).channels[0]!;
    const windows = Array.from({ length: Math.floor(dur / 0.05) }, (_, k) => rms(x, at(T0 + k * 0.05), at(T0 + (k + 1) * 0.05)));
    const loudest = windows.indexOf(Math.max(...windows));
    assert.equal(loudest, windows.length - 1, `the loudest 50 ms of ${dur} s is window ${loudest} of ${windows.length}`);
    assert.ok(db(windows[2]! / windows[windows.length - 1]!) < -45, `its start is ${db(windows[2]! / windows[windows.length - 1]!).toFixed(1)} dB under its end`);
    const after = x.subarray(at(T0 + dur) + 1);
    assert.ok(after.every((v) => v === 0), "nothing after the note's end");
  }
});

test("a braam is a wide low cluster under its root; a drone fades in and out; a tick is short and high; a pulse is a low thump", () => {
  const out = play({ sound: "braam" }, { dur: 2, pitch: 40 }, 3);
  const [l, r] = [out.channels[0]!, out.channels[1]!];
  let lr = 0, ll = 0, rr = 0;
  for (let i = at(T0 + 0.5); i < at(T0 + 1.5); i++) {
    lr += l[i]! * r[i]!;
    ll += l[i]! * l[i]!;
    rr += r[i]! * r[i]!;
  }
  assert.ok(lr / Math.sqrt(ll * rr) < 0.7, `the two sides correlate ${(lr / Math.sqrt(ll * rr)).toFixed(2)}`);
  const mags = spectrum(l, at(T0 + 0.6), 16384, 2);
  const below = peakNear(mags, fs, pitchToHz(28), 40).amp, root = peakNear(mags, fs, pitchToHz(40), 40).amp, fifth = peakNear(mags, fs, pitchToHz(47), 40).amp;
  assert.ok(below > 0.1 * root && fifth > 0.05 * root, `the octave below ${db(below / root).toFixed(1)} dB and the fifth ${db(fifth / root).toFixed(1)} dB against the root`);
  const drone = play({ sound: "drone" }, { dur: 4 }, 5).channels[0]!;
  const levels = [0.05, 0.5, 0.95].map((u) => level(drone, 4, u - 0.04, u + 0.04));
  assert.ok(levels[1]! > levels[0]! + 6 && levels[1]! > levels[2]! + 6, `drone levels ${levels.map((v) => v.toFixed(1))} dB`);
  const tick = play({ sound: "tick" }, { dur: 1, pitch: 96 }, 1.5).channels[0]!;
  assert.ok(lastSound(tick, -60) - T0 < 0.12 && centroid(spectrum(tick, at(T0), 2048, 1), fs) > 1500, "the tick is short and high");
  const pulse = play({ sound: "pulse" }, { dur: 1, pitch: 33 }, 1.5).channels[0]!;
  const thump = cents(peakNear(spectrum(pulse, at(T0 + 0.06), 8192, 4), fs, pitchToHz(33), 200).hz, pitchToHz(33));
  assert.ok(Math.abs(thump) < 50, `the pulse's pitch: ${thump.toFixed(1)} cents`);
});

test("a designed sound is the same samples for the same seed, another for another seed, and louder for a harder note", () => {
  for (const sound of ["riser", "impact", "whoosh"] as const) {
    same(play({ sound }, {}, 3).channels[0], play({ sound }, {}, 3).channels[0], sound);
    const other = play({ sound }, {}, 3, 8).channels[0]!, one = play({ sound }, {}, 3).channels[0]!;
    assert.ok(one.some((v, i) => v !== other[i]), `${sound}: another seed`);
    const soft = rms(play({ sound }, { vel: 0.3 }, 3).channels[0]!), hard = rms(one);
    assert.ok(db(hard / soft) > 6, `${sound}: ${db(hard / soft).toFixed(1)} dB between a soft and a hard note`);
  }
});
