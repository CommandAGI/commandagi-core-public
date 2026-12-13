// The effects that add a space or echoes, measured on what they put out: the reverb's decay time per band (by
// Schroeder's backward integration of its impulse response), its echo density and the absence of a repeating echo;
// convolution against the plain sum it stands for; the delay's echo times and levels.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/space.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeEffect, prng, type KernelContext } from "../registry";
import { REVERB_PRESETS } from "./index";
import { RATE, context, db, decayTime, impulse, noise, octave, peak, rms, run, same, through } from "./test-signals";

/** The reverb's response to one unit sample in both channels, with nothing dry. */
function reverbResponse(spec: object, seconds: number, seed = 1): [Float32Array, Float32Array] {
  return through({ kind: "reverb", mix: 1, ...spec }, impulse(seconds), impulse(seconds), seed);
}

const energy = (x: ArrayLike<number>, from = 0, to = x.length) => rms(x, from, to) ** 2 * (to - from);

test("the reverb's measured decay is within 10% of the RT60 asked, in each band, for every preset and for times given", () => {
  const cases: [string, object, { low: number; mid: number; high: number }][] = [
    ["room", { preset: "room" }, REVERB_PRESETS.room.rt60],
    ["hall", { preset: "hall" }, REVERB_PRESETS.hall.rt60],
    ["plate", { preset: "plate" }, REVERB_PRESETS.plate.rt60],
    ["long and dark", { rt60: { low: 4, mid: 3, high: 1 } }, { low: 4, mid: 3, high: 1 }],
    ["short and bright", { preset: "room", rt60: { low: 0.3, mid: 0.4, high: 0.5 } }, { low: 0.3, mid: 0.4, high: 0.5 }],
    // One number keeps the preset's balance of bands: a hall of 1.1 s is half the hall in every band.
    ["hall at 1.1 s", { preset: "hall", rt60: 1.1 }, { low: 1.3, mid: 1.1, high: 0.6 }],
  ];
  for (const [name, spec, want] of cases) {
    const [left, right] = reverbResponse(spec, 1.6 * Math.max(want.low, want.mid, want.high) + 0.5);
    for (const [hz, asked] of [[125, want.low], [1000, want.mid], [8000, want.high]] as const) {
      const got = decayTime(octave(left, hz), octave(right, hz));
      assert.ok(Math.abs(got / asked - 1) < 0.1, `${name} at ${hz} Hz: ${got.toFixed(3)} s, asked ${asked} s`);
    }
  }
});

test("the reverb's echoes grow dense and never repeat: no lag of its response stands out", () => {
  const rt = 2;
  const [left] = reverbResponse({ preset: "hall", rt60: { low: rt, mid: rt, high: rt }, predelay: 0 }, 2.5);
  // Echo density (Abel and Huang): the share of samples outside one standard deviation in a 20 ms window, against
  // the share for noise (0.317). Single echoes read near 0, a dense field reads 1.
  const density = (at: number) => {
    const from = Math.round(at * RATE);
    const sigma = rms(left, from, from + 960);
    let outside = 0;
    for (let i = from; i < from + 960; i++) if (Math.abs(left[i]!) > sigma) outside++;
    return outside / 960 / 0.3173;
  };
  assert.ok(density(0.005) < 0.6, `at 5 ms: ${density(0.005).toFixed(2)}`);
  assert.ok(density(0.15) > 0.8 && density(0.5) > 0.85 && density(1.2) > 0.85, `at 150 ms: ${density(0.15).toFixed(2)}, 500 ms: ${density(0.5).toFixed(2)}, 1.2 s: ${density(1.2).toFixed(2)}`);
  // The tail with its decay taken out, correlated with itself at every lag from 1 ms to 250 ms. A repeating echo
  // (a flutter, a ring) would stand out as a lag near 1; noise stays near 0.
  const n = RATE;
  const flat = new Float64Array(n);
  for (let i = 0; i < n; i++) flat[i] = left[4800 + i]! * Math.exp((6.908 * i) / (rt * RATE));
  let zero = 0;
  for (let i = 0; i < n; i++) zero += flat[i]! * flat[i]!;
  let worst = 0;
  for (let lag = 48; lag <= 12000; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += flat[i]! * flat[i + lag]!;
    worst = Math.max(worst, Math.abs(sum / zero));
  }
  assert.ok(worst < 0.1, `the strongest repeat is ${worst.toFixed(3)} of the response's own energy`);
});

test("the reverb's two sides are not copies, its level does not grow with its length, and its tail is as reported", () => {
  for (const preset of ["room", "hall", "plate"] as const) {
    const seconds = 1.5 * REVERB_PRESETS[preset].rt60.low + 0.5;
    const [left, right] = reverbResponse({ preset }, seconds);
    let lr = 0;
    for (let i = 0; i < left.length; i++) lr += left[i]! * right[i]!;
    const correlation = lr / Math.sqrt(energy(left) * energy(right));
    assert.ok(Math.abs(correlation) < 0.2, `${preset}: correlation ${correlation.toFixed(3)}`);
    // One unit of energy in each channel comes out as about one unit in each (within 3 dB), short or long.
    const level = 10 * Math.log10(energy(left));
    assert.ok(Math.abs(level) < 3, `${preset}: ${level.toFixed(1)} dB of the input's energy`);
    const effect = makeEffect({ kind: "reverb", preset }, context());
    const after = Math.round(effect.tail! * RATE);
    if (after + 2400 < left.length) assert.ok(db(rms(left, after, after + 2400) / peak(left)) < -60);
  }
  const x = noise(0.2, 0.5);
  assert.ok(same(through({ kind: "reverb", mix: 0 }, x)[0], x), "mix 0 is the dry sound");
  // Stopping the lines' movement changes the tail, and a seed changes where the movement starts.
  const [a] = reverbResponse({ preset: "hall" }, 0.5, 1);
  const [b] = reverbResponse({ preset: "hall" }, 0.5, 2);
  const [c] = reverbResponse({ preset: "hall" }, 0.5, 1);
  assert.ok(same(a, c) && !same(a, b));
});

/** The plain sum a convolution stands for. */
function directConvolution(x: Float32Array, h: ArrayLike<number>): Float64Array {
  const y = new Float64Array(x.length);
  for (let n = 0; n < x.length; n++) {
    let sum = 0;
    for (let k = Math.min(n, h.length - 1); k >= 0; k--) sum += h[k]! * x[n - k]!;
    y[n] = sum;
  }
  return y;
}

const withMedia = (media: KernelContext["media"]): KernelContext => ({ sampleRate: RATE, tuningHz: 440, media, random: prng(1) });

test("convolution gives the plain sum's samples, with no latency, for responses that cross each block size", () => {
  const random = prng(4);
  for (const length of [1, 40, 64, 65, 700, 1024, 1025, 2300, 5000]) {
    const h = Float32Array.from({ length }, (_, i) => (2 * random() - 1) * Math.exp(-i / 800));
    const x = noise(0.2, 0.5, 5);
    const want = directConvolution(x, h);
    const effect = makeEffect({ kind: "convolve", src: "ir", normalize: false }, withMedia({ ir: { sampleRate: RATE, channels: [h] } }));
    assert.equal(effect.latency, 0);
    const left = x.slice();
    const right = x.slice();
    run(effect, left, right, 333);
    let worst = 0;
    for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(left[i]! - want[i]!), Math.abs(right[i]! - want[i]!));
    assert.ok(worst < 2e-5, `${length} taps: off by ${worst}`);
  }
});

test("convolution: two channels are left and right, a response is scaled to unit energy, another rate is resampled", () => {
  const delayed = (frames: number, gain: number) => {
    const h = new Float32Array(frames + 1);
    h[frames] = gain;
    return h;
  };
  const x = impulse(0.1);
  const stereo = makeEffect({ kind: "convolve", src: "ir", normalize: false }, withMedia({ ir: { sampleRate: RATE, channels: [delayed(100, 0.5), delayed(1500, -0.25)] } }));
  const left = x.slice();
  const right = x.slice();
  run(stereo, left, right);
  assert.ok(Math.abs(left[100]! - 0.5) < 1e-6 && Math.abs(right[1500]! + 0.25) < 1e-6);
  assert.ok(Math.abs(left[1500]!) < 1e-6 && Math.abs(right[100]!) < 1e-6);
  assert.ok(Math.abs(stereo.tail! - 1501 / RATE) < 1e-9);
  // A loud recorded response, normalized: noise comes out as loud as it went in.
  const random = prng(8);
  const loud = Float32Array.from({ length: 4000 }, (_, i) => 7 * (2 * random() - 1) * Math.exp(-i / 500));
  const n = noise(0.5, 0.3);
  const out = n.slice();
  run(makeEffect({ kind: "convolve", src: "ir" }, withMedia({ ir: { sampleRate: RATE, channels: [loud] } })), out, n.slice());
  assert.ok(Math.abs(db(rms(out, 4000) / rms(n))) < 0.5, `${db(rms(out, 4000) / rms(n)).toFixed(2)} dB`);
  // A click 10 ms into a 44.1 kHz response is 480 frames into a 48 kHz render.
  const slow = makeEffect({ kind: "convolve", src: "ir", normalize: false }, withMedia({ ir: { sampleRate: 44100, channels: [delayed(441, 1)] } }));
  const y = x.slice();
  run(slow, y, x.slice());
  let at = 0;
  for (let i = 0; i < y.length; i++) if (Math.abs(y[i]!) > Math.abs(y[at]!)) at = i;
  assert.equal(at, 480);
  assert.throws(() => makeEffect({ kind: "convolve", src: "hall" }, withMedia({ plate: { sampleRate: RATE, channels: [delayed(1, 1)] } })), /impulse response "hall" is not in the render's media \(keys: plate\)/);
});

/** 5 ms of a 1 kHz tone. */
const burst = (seconds: number) => {
  const x = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < 240; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE) * Math.sin((Math.PI * i) / 240) ** 2;
  return x;
};

test("the delay's echoes come at its time, each quieter by its feedback and duller by its filter", () => {
  const x = burst(1.5);
  const [y] = through({ kind: "delay", time: 0.25, feedback: 0.5, mix: 1 }, x);
  const echo = (k: number) => rms(y, k * 12000, k * 12000 + 240);
  assert.ok(Math.abs(db(echo(1) / rms(x, 0, 240))) < 0.3, `the first echo, 0.25 s late: ${db(echo(1) / rms(x, 0, 240)).toFixed(2)} dB`);
  for (const k of [2, 3, 4]) assert.ok(Math.abs(db(echo(k) / echo(k - 1)) + 6.02) < 0.3, `echo ${k} against echo ${k - 1}: ${db(echo(k) / echo(k - 1)).toFixed(2)} dB`);
  assert.ok(rms(y, 6000, 6240) < 1e-4, "nothing between the echoes");
  // A click holds every frequency: each pass through the 6 kHz filter takes more off its highs.
  const [c] = through({ kind: "delay", time: 0.1, feedback: 0.7, mix: 1, highCutHz: 3000 }, impulse(0.5));
  const high = (k: number) => rms(octave(c.subarray(k * 4800 - 100, k * 4800 + 800), 8000));
  const low = (k: number) => rms(octave(c.subarray(k * 4800 - 100, k * 4800 + 800), 500));
  assert.ok(db(high(3) / high(1)) < db(low(3) / low(1)) - 20, `8 kHz falls ${db(high(3) / high(1)).toFixed(1)} dB in two echoes, 500 Hz ${db(low(3) / low(1)).toFixed(1)} dB`);
  const effect = makeEffect({ kind: "delay", time: 0.25, feedback: 0.5 }, context());
  assert.ok(effect.tail! >= 0.25 * 10 && effect.tail! < 0.25 * 11);
});

test("ping-pong sends the echoes left, right, left; a second time moves the right side's echoes", () => {
  const x = burst(1);
  const [left, right] = through({ kind: "delay", time: 0.2, feedback: 0.6, pingPong: true, mix: 1 }, x);
  const at = (y: Float32Array, k: number) => rms(y, k * 9600, k * 9600 + 240);
  assert.ok(at(left, 1) > 100 * at(right, 1), "the first echo is on the left");
  assert.ok(at(right, 2) > 100 * at(left, 2), "the second is on the right");
  assert.ok(at(left, 3) > 100 * at(right, 3), "the third is on the left");
  assert.ok(Math.abs(db(at(right, 2) / at(left, 1)) + 4.44) < 0.3 && Math.abs(db(at(left, 3) / at(right, 2)) + 4.44) < 0.3);
  const [l, r] = through({ kind: "delay", time: 0.2, timeRight: 0.3, feedback: 0, mix: 1 }, x);
  assert.ok(rms(l, 9600, 9840) > 0.1 && rms(r, 9600, 9840) < 1e-5 && rms(r, 14400, 14640) > 0.1);
  // Half mixed: the dry sound at half level, in time.
  const [half] = through({ kind: "delay", mix: 0.5 }, x);
  for (let i = 0; i < 240; i++) assert.ok(Math.abs(half[i]! - 0.5 * x[i]!) < 1e-7);
});
