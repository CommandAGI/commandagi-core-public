import { test } from "node:test";
import assert from "node:assert/strict";
import { fft, window } from "./fft";
import { biquadCoefficients, biquadMagnitude, Biquad } from "./biquad";
import { decodeWav, encodeWav } from "./wav";
import { curveAt, pitchToHz } from "./performance";
import { prng, seedOf } from "./registry";

test("a sine of bin 37 transforms to that bin alone, and back to itself", () => {
  const n = 1024;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 37 * i) / n);
  const original = re.slice();
  fft(n).forward(re, im);
  for (let k = 0; k < n / 2; k++) assert.ok(Math.abs(Math.hypot(re[k]!, im[k]!) - (k === 37 ? n / 2 : 0)) < 1e-6, `bin ${k}`);
  fft(n).inverse(re, im);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(re[i]! - original[i]!) < 1e-9);
});

test("hann windows at half overlap sum to one", () => {
  const w = window("hann", 512);
  for (let i = 0; i < 256; i++) assert.ok(Math.abs(w[i]! + w[i + 256]! - 1) < 1e-12);
});

test("a low-pass is -3 dB at its corner, and the measured gain of a filtered sine agrees with the formula", () => {
  const c = biquadCoefficients("lowpass", 48000, 1000);
  assert.ok(Math.abs(20 * Math.log10(biquadMagnitude(c, 48000, 1000)) + 3.0103) < 0.01);
  const f = new Biquad(c);
  const x = new Float32Array(48000);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 4000 * i) / 48000);
  f.process(x);
  let peak = 0;
  for (let i = 24000; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]!));
  assert.ok(Math.abs(peak - biquadMagnitude(c, 48000, 4000)) < 1e-3);
});

test("a WAV written at 24 bits and as float reads back as it was written", () => {
  const pcm = { sampleRate: 44100, channels: [new Float32Array([0, 0.5, -0.5, 0.999]), new Float32Array([-1, 0.25, 0, 0.125])] };
  for (const format of ["pcm24", "float32"] as const) {
    const back = decodeWav(encodeWav(pcm, format));
    assert.equal(back.sampleRate, 44100);
    assert.equal(back.channels.length, 2);
    for (let c = 0; c < 2; c++) for (let i = 0; i < 4; i++) assert.ok(Math.abs(back.channels[c]![i]! - pcm.channels[c]![i]!) < 2 / 8388608);
  }
  const sixteen = decodeWav(encodeWav(pcm, "pcm16"));
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(sixteen.channels[0]![i]! - pcm.channels[0]![i]!) < 3 / 32768);
});

test("a curve is linear between its points and held outside them; A4 is the tuning", () => {
  const c = [[1, 0], [2, 10]] as const;
  assert.equal(curveAt(c, 0), 0);
  assert.equal(curveAt(c, 1.5), 5);
  assert.equal(curveAt(c, 9), 10);
  assert.equal(curveAt(undefined, 1, 7), 7);
  assert.equal(pitchToHz(69), 440);
  assert.ok(Math.abs(pitchToHz(60) - 261.6256) < 1e-3);
});

test("a seed gives the same numbers again, and another name gives others", () => {
  const a = prng(seedOf(1, "violin"));
  const b = prng(seedOf(1, "violin"));
  const c = prng(seedOf(1, "cello"));
  const first = a();
  assert.equal(first, b());
  assert.notEqual(first, c());
});
