// The effects that move a sound or its image, measured on what they put out: tremolo's level, vibrato's pitch,
// the flanger's comb and the phaser's notches where their delays and filters put them, the chorus's voices, the
// stereo width with its mono bass, the gain and the pan over time.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/motion.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeEffect } from "../registry";
import "./index";
import { RATE, context, db, impulse, noise, peak, rms, same, sine, spectrum, through, tone } from "./test-signals";

const constant = (seconds: number, value = 1) => new Float32Array(Math.round(seconds * RATE)).fill(value);

test("tremolo: the level falls by its depth at its rate; half a turn between the sides is an auto-pan", () => {
  const [y] = through({ kind: "tremolo", rate: 5, depth: 0.6 }, constant(1));
  const highest = peak(y);
  let lowest = 1;
  for (const v of y) lowest = Math.min(lowest, v);
  assert.ok(Math.abs(highest - 1) < 1e-4 && Math.abs(lowest - 0.4) < 1e-4, `between ${lowest} and ${highest}`);
  // One period is 9600 frames: the wave repeats there, and is at its other end half way.
  assert.ok(Math.abs(y[1000]! - y[1000 + 9600]!) < 1e-4 && Math.abs(y[2400]! + y[2400 + 4800]! - 1.4) < 1e-4);
  const [left, right] = through({ kind: "tremolo", rate: 2, depth: 1, stereoPhase: 180 }, constant(1));
  for (let i = 0; i < left.length; i += 97) assert.ok(Math.abs(left[i]! + right[i]! - 1) < 1e-5, "what leaves one side is on the other");
  const [square] = through({ kind: "tremolo", rate: 10, depth: 1, shape: "square" }, constant(0.5));
  assert.ok(square[100] === 1 && square[2400 + 100] === 0);
});

test("vibrato: the pitch moves by the cents asked at the rate asked, around the pitch it had", () => {
  const x = sine(1000, 2, 0.5);
  const effect = makeEffect({ kind: "vibrato", rate: 5, depthCents: 50 }, context());
  const [y] = through({ kind: "vibrato", rate: 5, depthCents: 50 }, x);
  // The frequency over each stretch of 16 rising zero crossings.
  const crossings: number[] = [];
  for (let i = 4800; i < y.length - 1; i++) if (y[i]! <= 0 && y[i + 1]! > 0) crossings.push(i + y[i]! / (y[i]! - y[i + 1]!));
  const frequencies: number[] = [];
  for (let k = 16; k < crossings.length; k++) frequencies.push((16 * RATE) / (crossings[k]! - crossings[k - 16]!));
  const highest = Math.max(...frequencies);
  const lowest = Math.min(...frequencies);
  const cents = (hz: number) => 1200 * Math.log2(hz / 1000);
  // 16 periods of 1 kHz average the wave over a fifth of a 5 Hz turn: its peak reads 3% low.
  assert.ok(Math.abs(cents(highest) - 50) < 4 && Math.abs(cents(lowest) + 50) < 4, `from ${cents(lowest).toFixed(1)} to ${cents(highest).toFixed(1)} cents`);
  const mean = frequencies.reduce((a, b) => a + b, 0) / frequencies.length;
  assert.ok(Math.abs(cents(mean)) < 1, `the mean pitch is ${cents(mean).toFixed(2)} cents off`);
  assert.ok(Math.abs(db(rms(y, 4800) / rms(x))) < 0.05, "the level is kept");
  // No depth is a delay of the latency reported.
  const still = makeEffect({ kind: "vibrato", depthCents: 0 }, context());
  const [z] = through({ kind: "vibrato", depthCents: 0 }, x);
  for (let i = 100; i < 2000; i++) assert.ok(Math.abs(z[i]! - x[i - still.latency!]!) < 1e-6);
  assert.ok(effect.latency! > 0 && effect.latency! < 0.01 * RATE);
});

test("flanger: the comb's notches are where its delay puts them, and feedback makes its peaks sharper", () => {
  // A sweep too slow to move during the measure: the delay stays at its shortest plus half its depth.
  const spec = { kind: "flanger", rate: 0.01, delay: 0.0005, depth: 0.004, feedback: 0, mix: 0.5 };
  const [y] = through(spec, impulse(8192 / RATE));
  const bins = spectrum(y, 8192);
  const delay = 0.0005 * RATE + 2 + 0.004 * RATE * 0.5;
  const bin = (hz: number) => Math.round((hz * 8192) / RATE);
  // Dry plus the same sound `delay` frames late: nothing at the odd multiples of half the delay's frequency.
  for (const k of [1, 3, 5]) assert.ok(db(bins[bin((k * RATE) / (2 * delay))]!) < -20, `notch ${k} at ${((k * RATE) / (2 * delay)).toFixed(0)} Hz: ${db(bins[bin((k * RATE) / (2 * delay))]!).toFixed(1)} dB`);
  for (const k of [1, 2]) assert.ok(Math.abs(db(bins[bin((k * RATE) / delay)]!)) < 0.3, `peak ${k}: ${db(bins[bin((k * RATE) / delay)]!).toFixed(2)} dB`);
  // With feedback g the delayed sound at a peak is 1 / (1 − g) times as loud: half dry and half of 3.33 is 6.7 dB.
  // (No depth here: the delay stays at 26 frames, so the peak is one bin of the measure.)
  const [fed] = through({ ...spec, depth: 0, feedback: 0.7 }, impulse(8192 / RATE));
  const top = db(spectrum(fed, 8192)[Math.round(8192 / 26)]!);
  assert.ok(Math.abs(top - 6.7) < 0.3, `with feedback the comb's peak is at ${top.toFixed(2)} dB`);
  // The sweep moves the delay: a click at the start is copied about 122 frames later (the middle of the sweep, a
  // frame or two more because the delay grows while the click waits in it), and a click a quarter of a turn on
  // is copied 218 frames later (its top).
  const clicks = new Float32Array(RATE / 2);
  clicks[0] = 1;
  clicks[12000] = 1;
  const [moving] = through({ ...spec, rate: 1 }, clicks);
  const copy = (from: number) => {
    let at = from + 1;
    for (let i = from + 1; i < from + 400; i++) if (Math.abs(moving[i]!) > Math.abs(moving[at]!)) at = i;
    return at - from;
  };
  assert.ok(copy(0) >= 122 && copy(0) <= 125 && Math.abs(copy(12000) - 218) <= 1, `${copy(0)} and ${copy(12000)} frames`);
});

test("phaser: four all-pass stages make two notches, at the frequencies their phase gives", () => {
  const spec = { kind: "phaser", rate: 0.01, stages: 4, minHz: 300, maxHz: 3000, feedback: 0, mix: 0.5 };
  const size = 1 << 15;
  const [y] = through(spec, impulse(size / RATE));
  const bins = spectrum(y, size);
  // At the start of the sweep the stages sit at the middle (in ratio) of the range. Each turns the phase by
  // 2 atan(tan(π f / fs) / tan(π fc / fs)): four of them reach half a turn and one and a half turns at two places.
  const centre = Math.sqrt(300 * 3000);
  const where = (eighths: number) => (Math.atan(Math.tan((Math.PI * centre) / RATE) * Math.tan((eighths * Math.PI) / 8)) * RATE) / Math.PI;
  const depth = (hz: number) => {
    const k = Math.round((hz * size) / RATE);
    return db(Math.min(bins[k - 1]!, bins[k]!, bins[k + 1]!));
  };
  assert.ok(Math.abs(where(1) - 393) < 2 && Math.abs(where(3) - 2283) < 10);
  assert.ok(depth(where(1)) < -30 && depth(where(3)) < -30, `notches at ${where(1).toFixed(0)} Hz (${depth(where(1)).toFixed(1)} dB) and ${where(3).toFixed(0)} Hz (${depth(where(3)).toFixed(1)} dB)`);
  // And only two: between them and outside them the gain is near 1.
  let notches = 0;
  for (let k = 2; k < size / 2 - 1; k++) if (bins[k]! < 0.1 && bins[k]! <= bins[k - 1]! && bins[k]! < bins[k + 1]!) notches++;
  assert.equal(notches, 2);
  assert.ok(Math.abs(depth(centre)) < 0.5 && Math.abs(depth(50)) < 0.5 && Math.abs(depth(15000)) < 0.5);
});

test("chorus: its voices are off pitch from the sound and from each other, the two sides differ, a seed sets it", () => {
  const x = sine(440, 2, 0.5);
  const [left, right] = through({ kind: "chorus", mix: 1, voices: 3, depth: 0.004, rate: 1 }, x);
  // A steady tone has one line. Three voices on moving delays spread it: energy beside 440 Hz, within ±15 Hz.
  const size = 1 << 16;
  const bins = spectrum(left.subarray(4800, 4800 + size), size);
  const k = Math.round((440 * size) / RATE);
  let beside = 0;
  for (let j = k - 20; j <= k + 20; j++) if (Math.abs(j - k) > 2) beside += bins[j]! ** 2;
  assert.ok(db(Math.sqrt(beside) / bins[k]!) > -20, `the spread beside the tone: ${db(Math.sqrt(beside) / bins[k]!).toFixed(1)} dB`);
  assert.ok(Math.abs(db(rms(left) / rms(x))) < 3, `the voices together are ${db(rms(left) / rms(x)).toFixed(1)} dB of the dry level`);
  assert.ok(!same(left, right), "the two sides move differently");
  const [narrow, narrowRight] = through({ kind: "chorus", mix: 1, spread: 0 }, x);
  assert.ok(same(narrow, narrowRight), "with no spread they move together");
  assert.ok(same(through({ kind: "chorus" }, x, x, 3)[0], through({ kind: "chorus" }, x, x, 3)[0]));
  assert.ok(!same(through({ kind: "chorus" }, x, x, 3)[0], through({ kind: "chorus" }, x, x, 4)[0]));
  assert.ok(same(through({ kind: "chorus", mix: 0 }, x)[0], x));
});

test("width: 0 is mono, 2 doubles the difference of the sides, and the bass is kept in the middle", () => {
  const left = noise(0.5, 0.4, 1);
  const right = noise(0.5, 0.4, 2);
  const [monoLeft, monoRight] = through({ kind: "width", width: 0 }, left, right);
  for (let i = 0; i < left.length; i += 31) assert.ok(Math.abs(monoLeft[i]! - 0.5 * (left[i]! + right[i]!)) < 1e-7 && monoLeft[i] === monoRight[i]);
  const [wideLeft, wideRight] = through({ kind: "width", width: 2 }, left, right);
  for (let i = 0; i < left.length; i += 31) {
    assert.ok(Math.abs(wideLeft[i]! - wideRight[i]! - 2 * (left[i]! - right[i]!)) < 1e-6);
    assert.ok(Math.abs(wideLeft[i]! + wideRight[i]! - (left[i]! + right[i]!)) < 1e-6);
  }
  assert.ok(same(through({ kind: "width" }, left, right)[0], left));
  // A 50 Hz tone on the left only, with the bass made mono below 200 Hz: it comes out of both sides alike.
  const silent = new Float32Array(RATE);
  const [bassLeft, bassRight] = through({ kind: "width", monoBelowHz: 200 }, sine(50, 1, 0.5), silent);
  assert.ok(Math.abs(db(tone(bassLeft, 50, 24000) / tone(bassRight, 50, 24000))) < 1.2, `50 Hz: ${db(tone(bassLeft, 50, 24000) / tone(bassRight, 50, 24000)).toFixed(2)} dB between the sides`);
  // A 2 kHz tone on the left only stays there.
  const [highLeft, highRight] = through({ kind: "width", monoBelowHz: 200 }, sine(2000, 1, 0.5), silent);
  assert.ok(db(tone(highRight, 2000, 24000) / tone(highLeft, 2000, 24000)) < -20, `2 kHz: the other side is ${db(tone(highRight, 2000, 24000) / tone(highLeft, 2000, 24000)).toFixed(1)} dB`);
});

test("gain and pan: fixed, and over the performance's time by a curve", () => {
  const x = constant(1, 0.5);
  assert.ok(Math.abs(through({ kind: "gain", gainDb: -6 }, x)[0][100]! - 0.5 * 10 ** (-6 / 20)) < 1e-7);
  const [fade] = through({ kind: "gain", gainCurve: [[0, 0], [1, -60]] }, x);
  assert.ok(Math.abs(db(fade[24000]! / 0.5) + 30) < 0.01 && Math.abs(db(fade[0]! / 0.5)) < 0.01);
  const [left, right] = through({ kind: "pan", panCurve: [[0, -1], [1, 1]] }, x);
  assert.ok(Math.abs(left[0]! - 0.5 * Math.SQRT2) < 1e-6 && Math.abs(right[0]!) < 1e-6, "hard left at the start");
  assert.ok(Math.abs(left[24000]! - 0.5) < 1e-4 && Math.abs(right[24000]! - 0.5) < 1e-4, "the centre half way");
  for (const i of [0, 7000, 24000, 40000]) assert.ok(Math.abs(left[i]! ** 2 + right[i]! ** 2 - 0.5) < 1e-6, "the power is the same all the way");
  // The renderer gives the performance's frame: a block at 0.5 s reads the curve there, whatever came before it.
  const late = makeEffect({ kind: "gain", gainCurve: [[0, 0], [1, -60]] }, context());
  const y = x.slice();
  late.process(y, y.slice(), 100, (i) => 24000 + i);
  assert.ok(Math.abs(db(y[0]! / 0.5) + 30) < 0.01);
});
