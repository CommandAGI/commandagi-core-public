// The repair and utility effects, measured on processed sound: a denoiser, a declicker, a hum remover, a DC blocker,
// polarity, loudness match, a clipper, a dynamic equalizer, an upward compressor, an expander, and the
// width's bands.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/repair.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffectSpec } from "../performance";
import { makeEffect, prng, type SidechainKey } from "../registry";
import "./clipper";
import "./dc-block";
import "./declick";
import "./dehum";
import "./denoise";
import "./dynamic-eq";
import "./expander";
import "./loudness-match";
import "./polarity";
import "./upward-compressor";
import "./width";
import { measureLoudness } from "./loudness";
import { RATE, context, db, noise, rms, run, same, sine, through } from "./test-signals";

/** The amplitude of the sine at `hz` in a span, through a Hann window (a tone far off in frequency does not leak). */
function level(x: ArrayLike<number>, hz: number, from: number, to: number): number {
  let re = 0, im = 0, sum = 0;
  const n = to - from;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    const p = (2 * Math.PI * hz * i) / RATE;
    re += x[from + i]! * w * Math.cos(p);
    im += x[from + i]! * w * Math.sin(p);
    sum += w;
  }
  return (2 * Math.hypot(re, im)) / sum;
}

/** Pink noise (Kellet's filter on white). */
function pink(seconds: number, amplitude: number, seed: number): Float32Array {
  const white = noise(seconds, 1, seed);
  const out = new Float32Array(white.length);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < white.length; i++) {
    const w = white[i]!;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  const scale = amplitude / rms(out);
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * scale;
  return out;
}

const add = (...xs: Float32Array[]) => Float32Array.from(xs[0]!, (_, i) => xs.reduce((s, x) => s + x[i]!, 0));
/** dB of `clean` over the difference from it, with the output read `late` frames on, over clean[from..to). */
function snr(clean: Float32Array, out: Float32Array, late: number, from: number, to: number): number {
  let signal = 0, error = 0;
  for (let i = from; i < to; i++) {
    signal += clean[i]! ** 2;
    error += (out[i + late]! - clean[i]!) ** 2;
  }
  return 10 * Math.log10(signal / error);
}

/** A voice-like sound: a 220 Hz tone with eight harmonics, 0.35 s on and 0.25 s off, with 10 ms ramps. */
function phrases(seconds: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  const on = 0.35 * RATE, period = 0.6 * RATE, ramp = 0.01 * RATE;
  for (let i = 0; i < x.length; i++) {
    const t = i % period;
    if (t >= on) continue;
    const env = Math.min(1, t / ramp, (on - t) / ramp);
    let v = 0;
    for (let k = 1; k <= 8; k++) v += (0.15 / k) * Math.sin((2 * Math.PI * 220 * k * i) / RATE + k);
    x[i] = v * env;
  }
  return x;
}

const DENOISE_LATENCY = 2048;

test("denoise: the SNR rises on white and on pink noise under phrases, learned from the quiet between them", () => {
  const clean = phrases(6);
  const gains: string[] = [];
  for (const [name, n] of [["white", noise(6, 0.1, 3)], ["pink", pink(6, 0.06, 4)]] as const) {
    const input = add(clean, n);
    const padded = new Float32Array(input.length + DENOISE_LATENCY);
    padded.set(input);
    const [out] = through({ kind: "denoise" }, padded, padded);
    const from = 2 * RATE, to = 6 * RATE - 1;
    const before = snr(clean, padded, 0, from, to);
    const after = snr(clean, out, DENOISE_LATENCY, from, to);
    gains.push(`${name} ${before.toFixed(1)} → ${after.toFixed(1)} dB`);
    // Pink noise is loudest where the phrases' harmonics are, and a bin that holds both is cut less.
    assert.ok(after - before >= (name === "white" ? 10 : 6), `${name}: ${before.toFixed(1)} → ${after.toFixed(1)} dB`);
  }
  console.log(`denoise SNR: ${gains.join(", ")}`);
});

test("denoise: with a learned span of noise, a clean sine after it keeps its level within 0.1 dB", () => {
  const n = noise(1, 0.01, 8);
  const x = new Float32Array(3 * RATE + DENOISE_LATENCY);
  x.set(n);
  x.set(sine(1000, 2, 0.5), RATE);
  const [out] = through({ kind: "denoise", learnFrom: 0, learnTo: 0.9 }, x, x);
  const from = Math.round(1.5 * RATE) + DENOISE_LATENCY, to = Math.round(2.8 * RATE) + DENOISE_LATENCY;
  const change = db(level(out, 1000, from, to) / 0.5);
  console.log(`denoise clean sine: ${change.toFixed(4)} dB`);
  assert.ok(Math.abs(change) < 0.1, `${change.toFixed(3)} dB`);
  // And the noise of the learned span is taken down.
  const quieter = db(rms(out, DENOISE_LATENCY + RATE / 2, DENOISE_LATENCY + 0.9 * RATE) / rms(n, RATE / 2, 0.9 * RATE));
  console.log(`denoise: the learned span's noise ${quieter.toFixed(1)} dB`);
  assert.ok(quieter < -12, `${quieter.toFixed(1)} dB`);
});

test("declick: injected clicks are taken out, and a clean sound passes unchanged", () => {
  const random = prng(5);
  const tones = add(sine(330, 2, 0.2), sine(523, 2, 0.1, 1), sine(1250, 2, 0.05, 2), noise(2, 0.001, 9));
  const clicked = tones.slice();
  for (let c = 0; c < 20; c++) {
    const at = Math.floor((0.1 + 0.85 * random()) * clicked.length);
    const width = 1 + Math.floor(random() * 30);
    for (let i = 0; i < width; i++) clicked[at + i] = clicked[at + i]! + (random() - 0.5) * 0.8;
  }
  const latency = makeEffect({ kind: "declick" }, context()).latency!;
  const pad = (x: Float32Array) => {
    const y = new Float32Array(x.length + latency);
    y.set(x);
    return y;
  };
  const [out] = through({ kind: "declick" }, pad(clicked), pad(clicked));
  const errorIn = rms(Float32Array.from(tones, (v, i) => clicked[i]! - v));
  const errorOut = rms(Float32Array.from(tones, (v, i) => out[i + latency]! - v));
  const [plain] = through({ kind: "declick" }, pad(tones), pad(tones));
  const changed = rms(Float32Array.from(tones, (v, i) => plain[i + latency]! - v));
  console.log(`declick: clicks ${db(errorOut / errorIn).toFixed(1)} dB, a clean sound changed by ${db(changed / rms(tones)).toFixed(1)} dB`);
  assert.ok(db(errorOut / errorIn) < -30,`the clicks' error falls ${db(errorOut / errorIn).toFixed(1)} dB`);
  assert.ok(db(changed / rms(tones)) < -100, `a clean sound changes by ${db(changed / rms(tones)).toFixed(1)} dB`);
});

test("dehum: a 50.3 Hz hum and its harmonics fall 30 dB, and a 440 Hz tone stays within 0.5 dB", () => {
  const seconds = 6;
  const hum = new Float32Array(seconds * RATE);
  for (let i = 0; i < hum.length; i++) for (let k = 1; k <= 8; k++) hum[i] = hum[i]! + (0.1 / k) * Math.sin((2 * Math.PI * 50.3 * k * i) / RATE + 0.7 * k);
  const x = add(hum, sine(440, seconds, 0.3));
  const [out] = through({ kind: "dehum" }, x, x);
  const from = 3 * RATE, to = 6 * RATE;
  const falls = Array.from({ length: 8 }, (_, k) => db(level(out, 50.3 * (k + 1), from, to) / (0.1 / (k + 1))));
  const kept = db(level(out, 440, from, to) / 0.3);
  console.log(`dehum: harmonics ${falls.map((v) => v.toFixed(1)).join(" ")} dB; 440 Hz ${kept.toFixed(3)} dB`);
  for (const [k, fall] of falls.entries()) assert.ok(fall < -30, `harmonic ${k + 1}: ${fall.toFixed(1)} dB`);
  assert.ok(Math.abs(kept) < 0.5, `440 Hz: ${kept.toFixed(2)} dB`);
  // Mains at 60 Hz, a little low.
  const hum60 = Float32Array.from({ length: seconds * RATE }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 59.8 * i) / RATE));
  const [out60] = through({ kind: "dehum", hz: 60 }, hum60, hum60);
  assert.ok(db(level(out60, 59.8, from, to) / 0.1) < -30);
});

test("dcBlock takes off a constant and passes 100 Hz within 0.01 dB; polarity turns a channel over exactly", () => {
  const x = Float32Array.from(sine(100, 3, 0.3), (v) => v + 0.5);
  const [out] = through({ kind: "dcBlock" }, x, x);
  let mean = 0;
  for (let i = 2 * RATE; i < 3 * RATE; i++) mean += out[i]!;
  mean /= RATE;
  assert.ok(Math.abs(mean) < 1e-4, `the mean is ${mean}`);
  assert.ok(Math.abs(db(level(out, 100, 2 * RATE, 3 * RATE) / 0.3)) < 0.01);
  const a = noise(0.1, 0.5, 1), b = noise(0.1, 0.5, 2);
  const [l, r] = through({ kind: "polarity" }, a, b);
  assert.ok(same(l, a.map((v) => -v)) && same(r, b.map((v) => -v)));
  const [l2, r2] = through({ kind: "polarity", left: false }, a, b);
  assert.ok(same(l2, a) && same(r2, b.map((v) => -v)));
});

test("loudnessMatch brings −30 and −10 LUFS to −16 within 1 LU after its window", () => {
  const results: string[] = [];
  for (const wanted of [-30, -10]) {
    let x = pink(10, 0.1, 6);
    const scale = 10 ** ((wanted - measureLoudness({ sampleRate: RATE, channels: [x, x] }).lufs) / 20);
    x = x.map((v) => v * scale);
    const [l, r] = through({ kind: "loudnessMatch" }, x, x);
    const end = measureLoudness({ sampleRate: RATE, channels: [l.subarray(6 * RATE), r.subarray(6 * RATE)] }).lufs;
    results.push(`${wanted} → ${end.toFixed(2)}`);
    assert.ok(Math.abs(end + 16) < 1, `${wanted} LUFS in: ${end.toFixed(2)} out`);
  }
  console.log(`loudnessMatch: ${results.join(", ")} LUFS`);
});

test("clipper: no value at or between the samples passes the ceiling", () => {
  const n = RATE;
  const signals: [string, Float32Array][] = [
    ["a full-scale square", Float32Array.from({ length: n }, (_, i) => (i % 96 < 48 ? 1 : -1))],
    ["a full-scale sine at 0.9 × fs/4", sine(0.9 * RATE / 4, 1, 1, 0.3)],
    ["noise 20 dB over full scale", noise(1, 10, 4)],
  ];
  const peaks: string[] = [];
  for (const mode of ["soft", "hard"] as const) {
    for (const ceilingDb of [-1, -6]) {
      for (const [name, x] of signals) {
        const [l, r] = through({ kind: "clipper", mode, ceilingDb }, x, x.map((v) => -v * 0.7));
        const tp = measureLoudness({ sampleRate: RATE, channels: [l, r] }).truePeakDb;
        peaks.push(`${mode} ${ceilingDb} ${name.split(" ")[2]}: ${tp.toFixed(3)}`);
        assert.ok(tp <= ceilingDb, `${mode}, ${ceilingDb} dBTP, ${name}: ${tp.toFixed(4)} dBTP`);
      }
    }
  }
  console.log(`clipper true peaks: ${peaks.join("; ")}`);
  // Under the knee a soft clipper passes the sound (late by its latency).
  const effect = makeEffect({ kind: "clipper" }, context());
  const quiet = sine(1000, 0.5, 0.2);
  const l = quiet.slice(), r = quiet.slice();
  run(effect, l, r);
  assert.ok(Math.abs(db(level(l, 1000, RATE / 4, RATE / 2) / 0.2)) < 0.01);
});

test("dynamicEq: a band cuts by its gain only when it passes the threshold, and listens to a key", () => {
  const spec: EffectSpec = { kind: "dynamicEq", hz: 1000, thresholdDb: -30, ratio: 100, gainDb: -12 };
  const loud = sine(1000, 1, 0.3), quiet = sine(1000, 1, 0.01);
  const cut = db(level(through(spec, loud)[0], 1000, RATE / 2, RATE) / 0.3);
  const left = db(level(through(spec, quiet)[0], 1000, RATE / 2, RATE) / 0.01);
  // The quiet sine through the band, while a loud key at its frequency sounds.
  const effect = makeEffect({ ...spec, sidechain: "key" }, context());
  const l = quiet.slice(), r = quiet.slice();
  const key: SidechainKey = [loud, loud];
  for (let at = 0; at < l.length; at += 500) {
    const n = Math.min(500, l.length - at);
    effect.process(l.subarray(at, at + n), r.subarray(at, at + n), n, undefined, [key[0].subarray(at, at + n), key[1].subarray(at, at + n)]);
  }
  const keyed = db(level(l, 1000, RATE / 2, RATE) / 0.01);
  console.log(`dynamicEq: loud ${cut.toFixed(3)} dB, quiet ${left.toFixed(4)} dB, quiet with a loud key ${keyed.toFixed(3)} dB`);
  assert.ok(Math.abs(cut + 12) < 0.2, `loud: ${cut.toFixed(2)} dB`);
  assert.ok(Math.abs(left) < 0.05, `quiet: ${left.toFixed(3)} dB`);
  assert.ok(Math.abs(keyed + 12) < 0.2, `keyed: ${keyed.toFixed(2)} dB`);
  // A boost band: over the threshold it rises.
  const boosted = db(level(through({ ...spec, gainDb: 6 }, loud)[0], 1000, RATE / 2, RATE) / 0.3);
  assert.ok(Math.abs(boosted - 6) < 0.2, `boost: ${boosted.toFixed(2)} dB`);
});

test("upwardCompressor lifts a −50 dB sound by (threshold − level)(1 − 1/ratio); expander lowers by (ratio − 1)", () => {
  const at = (rmsDb: number) => sine(1000, 2, Math.SQRT2 * 10 ** (rmsDb / 20));
  const gain = (spec: EffectSpec, rmsDb: number) => {
    const x = at(rmsDb);
    return db(level(through(spec, x)[0], 1000, RATE, 2 * RATE) / level(x, 1000, RATE, 2 * RATE));
  };
  const lift = gain({ kind: "upwardCompressor", thresholdDb: -30, ratio: 2, maxGainDb: 20 }, -50);
  const capped = gain({ kind: "upwardCompressor", thresholdDb: -30, ratio: 2, maxGainDb: 6 }, -50);
  const over = gain({ kind: "upwardCompressor", thresholdDb: -30, ratio: 2 }, -20);
  const down10 = gain({ kind: "expander", thresholdDb: -40, ratio: 2 }, -50);
  const down15 = gain({ kind: "expander", thresholdDb: -40, ratio: 4 }, -45);
  const passed = gain({ kind: "expander", thresholdDb: -40, ratio: 2 }, -30);
  console.log(`upward: ${lift.toFixed(3)} (10), capped ${capped.toFixed(3)} (6), over ${over.toFixed(3)} (0); expander ${down10.toFixed(3)} (−10), ${down15.toFixed(3)} (−15), over ${passed.toFixed(3)} (0) dB`);
  assert.ok(Math.abs(lift - 10) < 0.1 && Math.abs(capped - 6) < 0.05 && Math.abs(over) < 0.01);
  assert.ok(Math.abs(down10 + 10) < 0.1 && Math.abs(down15 + 15) < 0.1 && Math.abs(passed) < 0.01);
});

test("width bands: a band at width 0 has no side, the band over it keeps its side", () => {
  const silent = new Float32Array(2 * RATE);
  const spec: EffectSpec = { kind: "width", bands: [{ hz: 200, width: 0 }] };
  const sideOf = (x: Float32Array, hz: number) => {
    const [l, r] = through(spec, x, silent);
    return db(level(Float32Array.from(l, (v, i) => 0.5 * (v - r[i]!)), hz, RATE, 2 * RATE) / 0.25);
  };
  const low = sideOf(sine(50, 2, 0.5), 50);
  const high = sideOf(sine(3000, 2, 0.5), 3000);
  console.log(`width bands: the side at 50 Hz ${low.toFixed(1)} dB, at 3 kHz ${high.toFixed(3)} dB`);
  assert.ok(low < -40 && Math.abs(high) < 0.05);
});
