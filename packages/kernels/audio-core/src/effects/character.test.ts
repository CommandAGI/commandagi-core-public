// The character and space effects, measured on the sound they make: a crushed sine's noise, a ring modulator's and
// a frequency shifter's sidebands, a drawn curve, a tape's falling pitch, a stutter's and a reverse's samples, a
// worn tape's wobble and band, a frozen cloud and a frozen spectrum, a Haas delay, a pan's law and a Leslie's
// Doppler.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/character.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffectSpec } from "../performance";
import { makeEffect, prng, type KernelContext } from "../registry";
import "./autopan";
import "./bitcrush";
import "./frequency-shift";
import "./granular";
import "./haas";
import "./lofi";
import "./reverse";
import "./ring-mod";
import "./rotary";
import "./spectral-freeze";
import "./stutter";
import "./tape-stop";
import "./waveshape";
import { transferCurve } from "./waveshape";
import { RATE, db, noise, octave, peak, rms, run, same, sine, tone } from "./test-signals";

const ctx = (beats?: number[]): KernelContext => ({ sampleRate: RATE, tuningHz: 440, media: {}, random: prng(9), ...(beats ? { beats } : {}) });
const through = (spec: EffectSpec, left: Float32Array, right: Float32Array = left, block = 500, beats?: number[]) => {
  const l = left.slice();
  const r = right.slice();
  const effect = makeEffect(spec, ctx(beats));
  run(effect, l, r, block);
  return { l, r, effect };
};
const cents = (ratio: number) => 1200 * Math.log2(ratio);

/** The frequencies of each period between rising zero crossings (interpolated), with the time of each. */
function periods(x: Float32Array, from: number, to: number): { t: number; hz: number }[] {
  const crossings: number[] = [];
  for (let i = from + 1; i < to; i++) if (x[i - 1]! < 0 && x[i]! >= 0) crossings.push(i - 1 + x[i - 1]! / (x[i - 1]! - x[i]!));
  const out: { t: number; hz: number }[] = [];
  for (let k = 1; k < crossings.length; k++) out.push({ t: (crossings[k]! + crossings[k - 1]!) / 2 / RATE, hz: RATE / (crossings[k]! - crossings[k - 1]!) });
  return out;
}
const hzOver = (x: Float32Array, from: number, to: number) => {
  const p = periods(x, from, to);
  return p.reduce((s, v) => s + v.hz, 0) / p.length;
};

test("bitcrush: 4 bits leave a full-scale sine 6.02 × 4 + 1.76 dB over its error; holding at 8 kHz folds 5 kHz to 3 kHz", () => {
  const x = sine(997, 1, 1);
  const { l } = through({ kind: "bitcrush", bits: 4, rateHz: RATE }, x);
  let error = 0;
  for (let i = 0; i < x.length; i++) error += (l[i]! - x[i]!) ** 2;
  const snr = db(rms(x) / Math.sqrt(error / x.length));
  assert.ok(Math.abs(snr - (6.02 * 4 + 1.76)) < 1, `SNR ${snr.toFixed(2)} dB`);
  const y = through({ kind: "bitcrush", bits: 24, rateHz: 8000 }, sine(5000, 1, 0.5)).l;
  const image = tone(y, 3000), original = tone(y, 5000);
  assert.ok(db(image / 0.5) > -12 && db(image / original) > -6, `3 kHz image ${db(image / 0.5).toFixed(1)} dB, 5 kHz ${db(original / 0.5).toFixed(1)} dB`);
});

test("ringMod: a 1 kHz sine times 300 Hz is 700 and 1300 Hz at half the level each, and no 1 kHz", () => {
  const { l } = through({ kind: "ringMod", hz: 300 }, sine(1000, 1, 1));
  assert.ok(Math.abs(tone(l, 700) - 0.5) < 0.002 && Math.abs(tone(l, 1300) - 0.5) < 0.002, `${tone(l, 700)} ${tone(l, 1300)}`);
  assert.ok(db(tone(l, 1000)) < -100);
});

test("frequencyShift: 1 kHz moves to 1 kHz + hz, the other sideband 40 dB under, up and down", () => {
  for (const hz of [200, -300, 37]) {
    const { l } = through({ kind: "frequencyShift", hz }, sine(1000, 1.2, 1));
    const from = RATE / 5;
    const want = tone(l, 1000 + hz, from), other = tone(l, 1000 - hz, from);
    assert.ok(Math.abs(db(want)) < 0.1, `${hz}: ${db(want).toFixed(2)} dB at ${1000 + hz}`);
    assert.ok(db(other / want) < -40, `${hz}: other sideband ${db(other / want).toFixed(1)} dB`);
  }
  // At 100 Hz and 10 kHz too.
  for (const f of [100, 10000]) {
    const { l } = through({ kind: "frequencyShift", hz: 50 }, sine(f, 1.2, 1));
    const other = tone(l, f - 50, RATE / 5) / tone(l, f + 50, RATE / 5);
    assert.ok(db(other) < -40, `${f} Hz: other sideband ${db(other).toFixed(1)} dB`);
  }
});

test("waveshape: a slow ramp comes out as the drawn curve, through its points, monotone between them", () => {
  const points: [number, number][] = [[-1, -0.9], [-0.4, -0.2], [0, 0], [0.2, 0.5], [0.6, 0.65], [1, 1]];
  const curve = transferCurve(points);
  for (const [x, y] of points) assert.ok(Math.abs(curve(x) - y) < 1e-12);
  const ramp = Float32Array.from({ length: RATE }, (_, i) => -1 + (2 * i) / (RATE - 1));
  const plain = through({ kind: "waveshape", curve: points, oversample: 1 }, ramp).l;
  let rises = true;
  for (let i = 1; i < plain.length; i++) if (plain[i]! < plain[i - 1]! - 1e-7) rises = false;
  assert.ok(rises, "the shaped ramp never falls");
  for (let i = 0; i < ramp.length; i += 997) assert.ok(Math.abs(plain[i]! - curve(ramp[i]!)) < 1e-6);
  // At 4x the curve is the same, late by the filters' latency, within 0.1% of full scale on a ramp this slow.
  const over = through({ kind: "waveshape", curve: points }, ramp);
  const late = over.effect.latency!;
  let worst = 0;
  for (let i = 1000; i < ramp.length - 1000; i++) worst = Math.max(worst, Math.abs(over.l[i + late]! - curve(ramp[i]!)));
  assert.ok(worst < 1e-3, `4x: ${worst}`);
});

test("tapeStop: the pitch falls with the speed (750, 500, 250 Hz of 1 kHz), the level with it, and before `at` it is the sound itself", () => {
  const x = sine(1000, 2, 0.5);
  const { l } = through({ kind: "tapeStop", at: 0.5, time: 1, hold: 0.2 }, x);
  for (let i = 0; i < RATE / 2; i++) assert.equal(l[i], x[i]);
  for (const [u, want] of [[0.25, 750], [0.5, 500], [0.75, 250]] as const) {
    const centre = Math.round((0.5 + u) * RATE);
    const hz = hzOver(l, centre - 960, centre + 960);
    assert.ok(Math.abs(hz / want - 1) < 0.01, `at ${u}: ${hz.toFixed(1)} Hz`);
    const level = rms(l, centre - 960, centre + 960) / (0.5 / Math.SQRT2);
    assert.ok(Math.abs(level - (1 - u)) < 0.03, `at ${u}: level ${level.toFixed(3)}`);
  }
  assert.ok(peak(l, Math.round(1.5 * RATE), Math.round(1.7 * RATE)) === 0, "stopped for `hold`");
  // Then the sound comes back in 10 ms, as it is.
  for (let i = Math.round(1.71 * RATE); i < x.length; i++) assert.equal(l[i], x[i]);
});

test("stutter: on a 100 bpm grid the slice at beat 2 plays three times, sample for sample, then the live sound", () => {
  const beats = Array.from({ length: 20 }, (_, i) => i * 0.6);
  const x = noise(4, 0.5, 3);
  const { l } = through({ kind: "stutter", every: 2, length: 0.5, repeats: 3 }, x, x, 500, beats);
  const first = Math.round(1.2 * RATE), slice = Math.round(0.3 * RATE), fade = 48;
  for (let r = 0; r < 3; r++) for (let j = fade; j < slice - fade; j++) assert.equal(l[first + r * slice + j], x[first + j], `repeat ${r} at ${j}`);
  for (let i = first + 3 * slice; i < Math.round(2.4 * RATE); i++) assert.equal(l[i], x[i]);
  // The next stutter is at beat 4, 2.4 s.
  const next = Math.round(2.4 * RATE);
  assert.equal(l[next + slice + 100], x[next + 100]);
});

test("reverse: each span of a beat is the span before it, backward, sample for sample", () => {
  const x = noise(2, 0.5, 4);
  const { l } = through({ kind: "reverse" }, x);
  const span = RATE / 2, fade = 240;
  for (const s of [1, 2]) for (let j = fade; j < span - fade; j++) assert.equal(l[s * span + j], x[s * span - 1 - j]);
  assert.ok(peak(l, 0, span) === 0, "the first span has nothing before it");
});

test("lofi: the wow moves the pitch ±20 cents at 0.5 Hz; the band is cut 20 dB an octave and a half out", () => {
  const x = sine(1000, 4.5, 0.5);
  const { l, effect } = through({ kind: "lofi", wow: 20, flutter: 0, noiseDb: -120, lowHz: 10, highHz: 20000 }, x);
  const p = periods(l, effect.latency! + RATE / 4, l.length);
  // Smoothed over 9 periods.
  const smooth = p.slice(4, -4).map((_, k) => p.slice(k, k + 9).reduce((s, v) => s + v.hz, 0) / 9);
  const high = cents(Math.max(...smooth) / 1000), low = cents(Math.min(...smooth) / 1000);
  assert.ok(Math.abs(high - 20) < 1.5 && Math.abs(low + 20) < 1.5, `wow ${low.toFixed(2)}..${high.toFixed(2)} cents`);
  const n = noise(2, 0.5, 6);
  const band = through({ kind: "lofi", wow: 0, flutter: 0, noiseDb: -120, lowHz: 300, highHz: 3000 }, n).l;
  const level = (hz: number) => tone(band, hz, RATE / 2) / Math.max(1e-12, tone(n, hz, RATE / 2));
  // Single-bin levels of noise are rough: an average of five bins near each frequency.
  const near = (hz: number) => [0.97, 0.985, 1, 1.015, 1.03].reduce((s, k) => s + level(hz * k), 0) / 5;
  const pass = near(1000);
  assert.ok(db(near(100) / pass) < -20 && db(near(9000) / pass) < -20 && Math.abs(db(pass)) < 1.5, `100 Hz ${db(near(100) / pass).toFixed(1)}, 9 kHz ${db(near(9000) / pass).toFixed(1)}, 1 kHz ${db(pass).toFixed(1)}`);
});

test("lofi: the hiss follows the sound's level, and there is none in silence", () => {
  const x = sine(1000, 1, 0.5);
  x.fill(0, RATE / 2);
  const { l } = through({ kind: "lofi", wow: 0, flutter: 0, noiseDb: -20, highHz: 20000, lowHz: 10 }, x);
  const hiss = rms(l, RATE / 2 + 2400, RATE / 2 + 2400 + 4800);
  assert.ok(hiss > 0 && db(hiss / (0.5 / Math.SQRT2)) < -20, `hiss after the sound: ${db(hiss / 0.35).toFixed(1)} dB`);
});

test("granular: frozen at 0.8 s, a tone that stops at 1 s is still heard at 2 to 2.5 s; without the freeze it is gone", () => {
  const x = sine(440, 3, 0.5);
  x.fill(0, RATE);
  const frozen = through({ kind: "granular", freeze: 0.8, mix: 1, density: 30 }, x).l;
  // Grains start at random places, so their tones add in power, not in phase: the level is an RMS, and it is all
  // in the octave around 440 Hz.
  const span = frozen.subarray(2 * RATE, 2.5 * RATE);
  const level = rms(span) / (0.5 / Math.SQRT2);
  assert.ok(db(level) > -4 && db(level) < 3, `frozen: ${db(level).toFixed(1)} dB`);
  assert.ok(db(rms(octave(span, 440)) / rms(span)) > -1, "at 440 Hz");
  const loose = through({ kind: "granular", mix: 1, density: 30 }, x).l;
  assert.ok(rms(loose, 2 * RATE, 2.5 * RATE) === 0, "unfrozen");
  // Pitch: the grains of `pitch: 12` play the tone an octave up.
  const up = through({ kind: "granular", pitch: 12, mix: 1, density: 40, positionSpread: 0 }, sine(440, 2, 0.5)).l;
  assert.ok(tone(up, 880, RATE / 2, 2 * RATE) > 8 * tone(up, 440, RATE / 2, 2 * RATE), "an octave up");
});

test("spectralFreeze: three partials held from `at` for `length` stay within 1 dB of their level, after the sound stops", () => {
  const partials = [[300.7, 0.5], [1234.5, 0.25], [4321, 0.125]] as const;
  const x = new Float32Array(3 * RATE);
  for (const [hz, a] of partials) for (let i = 0; i < RATE; i++) x[i] = x[i]! + a * Math.sin((2 * Math.PI * hz * i) / RATE);
  const { l, r, effect } = through({ kind: "spectralFreeze", at: 0.5, length: 2 }, x);
  const late = effect.latency!;
  assert.equal(late, 3072);
  for (let i = 0; i < RATE / 4; i++) assert.equal(l[i + late], x[i]);
  for (const [hz, a] of partials) {
    for (const [from, to] of [[1.2, 1.6], [2, 2.4]]) {
      const got = tone(l, hz, Math.round(from! * RATE) + late, Math.round(to! * RATE) + late);
      assert.ok(Math.abs(db(got / a)) < 1, `${hz} Hz at ${from} s: ${db(got / a).toFixed(2)} dB`);
    }
  }
  // Released after `length` and its fade.
  assert.ok(rms(r, Math.round(2.6 * RATE) + late, Math.round(2.9 * RATE) + late) < 1e-6);
});

test("haas: the late side is late by `time`, by cross-correlation", () => {
  const x = noise(1, 0.5, 8);
  const { l, r } = through({ kind: "haas", time: 0.012 }, x);
  let best = -1, lag = 0;
  for (let d = 0; d < 1000; d++) {
    let sum = 0;
    for (let i = 2000; i < 30000; i++) sum += l[i]! * r[i + d]!;
    if (sum > best) {
      best = sum;
      lag = d;
    }
  }
  assert.equal(lag, Math.round(0.012 * RATE));
  assert.ok(same(l, x));
});

test("autopan: the equal-power law at the rate in Hz, and once every `beats` of a tempo map", () => {
  const x = new Float32Array(2 * RATE).fill(0.5);
  const check = (l: Float32Array, r: Float32Array, period: number) => {
    // A quarter round: hard right; three quarters: hard left; half: the centre.
    const at = (turn: number) => Math.round(turn * period * RATE);
    assert.ok(Math.abs(l[at(0.25)]!) < 1e-6 && Math.abs(r[at(0.25)]! - 0.5 * Math.SQRT2) < 1e-6);
    assert.ok(Math.abs(r[at(0.75)]!) < 1e-6 && Math.abs(l[at(0.75)]! - 0.5 * Math.SQRT2) < 1e-6);
    assert.ok(Math.abs(l[at(1)]! - 0.5) < 1e-3 && Math.abs(r[at(1)]! - 0.5) < 1e-3);
    // Equal power everywhere.
    for (let i = 0; i < l.length; i += 1013) assert.ok(Math.abs(l[i]! ** 2 + r[i]! ** 2 - 0.5) < 1e-6);
  };
  const a = through({ kind: "autopan", rate: 2 }, x);
  check(a.l, a.r, 0.5);
  const beats = Array.from({ length: 10 }, (_, i) => i * 0.6);
  const b = through({ kind: "autopan", beats: 2 }, x, x, 500, beats);
  check(b.l, b.r, 1.2);
});

test("rotary: fast, the horn's Doppler swings a 2 kHz tone by ±31.6 cents, 6.7 times a second; slow, by ±3.9 cents", () => {
  for (const [speed, rate, depth] of [["fast", 6.7, 31.6], ["slow", 0.83, 3.9]] as const) {
    const seconds = speed === "fast" ? 2 : 4;
    const { l } = through({ kind: "rotary", speed, spread: 0 }, sine(2000, seconds + 0.2, 0.5));
    const p = periods(l, RATE / 5, l.length);
    const smooth = p.slice(2, -2).map((_, k) => ({ t: p[k + 2]!.t, hz: p.slice(k, k + 5).reduce((s, v) => s + v.hz, 0) / 5 }));
    const c = smooth.map((v) => cents(v.hz / 2000));
    const high = Math.max(...c), low = Math.min(...c);
    // r ω / c up and down, as cents: +31.4 and −31.9 at 6.7 Hz.
    assert.ok(Math.abs(high - depth) < 0.08 * depth + 0.5 && Math.abs(-low - depth) < 0.08 * depth + 0.5, `${speed}: ${low.toFixed(2)}..${high.toFixed(2)} cents`);
    // The rate: rising crossings of the pitch through its mean.
    const mean = c.reduce((s, v) => s + v, 0) / c.length;
    const ups: number[] = [];
    for (let k = 1; k < c.length; k++) if (c[k - 1]! < mean && c[k]! >= mean && (ups.length === 0 || smooth[k]!.t - ups[ups.length - 1]! > 0.5 / rate)) ups.push(smooth[k]!.t);
    const measured = (ups.length - 1) / (ups[ups.length - 1]! - ups[0]!);
    assert.ok(Math.abs(measured / rate - 1) < 0.03, `${speed}: ${measured.toFixed(3)} Hz`);
  }
});
