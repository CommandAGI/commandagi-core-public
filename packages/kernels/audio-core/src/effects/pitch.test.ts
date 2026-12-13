// Pitch and time: pitchShift, harmonizer, autotune, shimmer and the offline time stretch, measured on sound.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/pitch.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { biquadCoefficients, Biquad } from "../biquad";
import { fft, nextPowerOfTwo } from "../fft";
import type { EffectSpec } from "../performance";
import { makeEffect, type Effect } from "../registry";
import { timeStretch } from "../dsp/stretch";
import "./pitch-shift";
import "./harmonizer";
import "./autotune";
import "./shimmer";
import { RATE, context, db, decayTime, octave, peak, rms, run, sine, tone } from "./test-signals";

const cents = (a: number, b: number) => 1200 * Math.log2(a / b);

/** The frequency of the strongest sinusoid within ±4% of `near` in a span: a Hann window, eight times padded, and a
 *  parabola through the log magnitudes of the peak's three bins. */
function freqOf(x: ArrayLike<number>, near: number, from = 0, to = x.length): number {
  const n = to - from;
  const size = nextPowerOfTwo(n) * 8;
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let i = 0; i < n; i++) re[i] = x[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  fft(size).forward(re, im);
  const mag = (k: number) => Math.log(Math.hypot(re[k]!, im[k]!) + 1e-30);
  const lo = Math.floor((near * 0.96 * size) / RATE), hi = Math.ceil((near * 1.04 * size) / RATE);
  let best = lo;
  for (let k = lo; k <= hi; k++) if (mag(k) > mag(best)) best = k;
  const a = mag(best - 1), b = mag(best), c = mag(best + 1);
  return ((best + (0.5 * (a - c)) / (a - 2 * b + c)) * RATE) / size;
}

/** The lag (0..most) at which `y` best matches `x`. */
function lagOf(x: Float32Array, y: Float32Array, most: number, from: number, count: number): number {
  let best = 0, score = -Infinity;
  for (let lag = 0; lag <= most; lag++) {
    let s = 0;
    for (let i = from; i < from + count; i++) s += x[i]! * y[i + lag]!;
    if (s > score) (score = s), (best = lag);
  }
  return best;
}

const effectOf = (spec: EffectSpec) => makeEffect(spec, context(3));
const processed = (spec: EffectSpec, left: Float32Array, right: Float32Array = left, block = 500): [Float32Array, Float32Array, Effect] => {
  const effect = effectOf(spec);
  const l = left.slice(), r = right.slice();
  run(effect, l, r, block);
  return [l, r, effect];
};
const harmonic = (hz: number, seconds: number, partials: number) => {
  const x = new Float32Array(Math.round(seconds * RATE));
  for (let k = 1; k <= partials; k++) {
    const s = sine(hz * k, seconds, 0.4 / k);
    for (let i = 0; i < x.length; i++) x[i] = x[i]! + s[i]!;
  }
  return x;
};

test("pitchShift by +7 moves a sine and each partial of a tone by 7 semitones within 2 cents", () => {
  const fifth = 2 ** (7 / 12);
  const [out, , effect] = processed({ kind: "pitchShift", semitones: 7 }, sine(440, 2, 0.5));
  const at = effect.latency! + RATE / 2;
  const measured = freqOf(out, 440 * fifth, at, at + RATE);
  assert.ok(Math.abs(cents(measured, 440 * fifth)) < 2, `sine: ${cents(measured, 440 * fifth).toFixed(2)} cents`);
  const [tone7] = processed({ kind: "pitchShift", semitones: 7 }, harmonic(220, 2, 6));
  for (let k = 1; k <= 6; k++) {
    const f = freqOf(tone7, 220 * k * fifth, at, at + RATE);
    assert.ok(Math.abs(cents(f, 220 * k * fifth)) < 2, `partial ${k}: ${cents(f, 220 * k * fifth).toFixed(2)} cents`);
  }
  // And down an octave, and up two.
  for (const semitones of [-12, 24]) {
    const ratio = 2 ** (semitones / 12);
    const [o, , e] = processed({ kind: "pitchShift", semitones }, sine(500, 2.5, 0.5));
    const s = e.latency! + RATE / 2;
    const f = freqOf(o, 500 * ratio, s, s + RATE);
    assert.ok(Math.abs(cents(f, 500 * ratio)) < 2, `${semitones}: ${cents(f, 500 * ratio).toFixed(2)} cents`);
  }
});

test("pitchShift is late by the latency it reports (vocoder and PSOLA, unshifted and shifted)", () => {
  // A tone with vibrato: no lag but the true one matches it.
  const input = new Float32Array(Math.round(1.5 * RATE));
  let phase = 0;
  for (let i = 0; i < input.length; i++) {
    phase += (2 * Math.PI * 180 * (1 + 0.03 * Math.sin((2 * Math.PI * 3 * i) / RATE))) / RATE;
    for (let k = 1; k <= 5; k++) input[i] = input[i]! + (0.3 / k) * Math.sin(k * phase);
  }
  for (const mode of ["vocoder", "psola"] as const) {
    const [out, , effect] = processed({ kind: "pitchShift", mode }, input);
    const lag = lagOf(input, out, effect.latency! + 300, RATE / 2, RATE / 4);
    assert.ok(Math.abs(lag - effect.latency!) <= 2, `${mode}: lag ${lag} for ${effect.latency}`);
  }
  // A shifted burst starts where the latency says: its envelope reaches half its level within 6 ms of the input's.
  const burst = new Float32Array(RATE);
  burst.set(harmonic(200, 0.6, 4), RATE / 4);
  const half = (x: Float32Array, level: number) => {
    let env = 0;
    for (let i = 0; i < x.length; i++) {
      env = Math.max(Math.abs(x[i]!), env * Math.exp(-1 / (0.003 * RATE)));
      if (env > level / 2) return i;
    }
    return -1;
  };
  for (const mode of ["vocoder", "psola"] as const) {
    const [out, , effect] = processed({ kind: "pitchShift", semitones: 7, mode }, burst);
    const late = half(out, peak(out)) - half(burst, peak(burst)) - effect.latency!;
    assert.ok(Math.abs(late) < 0.006 * RATE, `${mode} +7: onset ${(late / RATE * 1000).toFixed(1)} ms from its latency`);
  }
});

test("with formant preservation a pulse train through formants, shifted +7, keeps its envelope within 1.5 dB", () => {
  // A voice-like source: pulses at 150 Hz through three broad resonances.
  const period = RATE / 150;
  const pulses = new Float32Array(3 * RATE);
  for (let i = 0; i < pulses.length; i += period) pulses[Math.round(i)] = 1;
  const formants = [biquadCoefficients("bandpass", RATE, 700, 2.5), biquadCoefficients("bandpass", RATE, 1300, 3), biquadCoefficients("bandpass", RATE, 2600, 3.5)];
  const voice = new Float32Array(pulses.length);
  for (const c of formants) {
    const y = pulses.slice();
    new Biquad(c).process(y);
    for (let i = 0; i < y.length; i++) voice[i] = voice[i]! + y[i]!;
  }
  const harmonicsDb = (x: Float32Array, f0: number, from: number, to: number) => {
    const out: [number, number][] = [];
    for (let f = f0; f < 4000; f += f0) out.push([f, db(tone(x, f, from, to))]);
    return out;
  };
  const shift = 2 ** (7 / 12);
  const at = RATE;
  const input = harmonicsDb(voice, 150, at, at + RATE);
  /** The input's envelope at `hz`: linear in dB between its two harmonics around it. */
  const inputAt = (hz: number) => {
    const i = Math.min(input.length - 2, Math.max(0, Math.floor(hz / 150) - 1));
    const [f1, a1] = input[i]!, [f2, a2] = input[i + 1]!;
    return a1 + ((a2 - a1) * (hz - f1)) / (f2 - f1);
  };
  const gaps = (formant: boolean) => {
    const [out, , effect] = processed({ kind: "pitchShift", semitones: 7, formant }, voice);
    const s = at + effect.latency!;
    // The harmonics of the shifted voice nearest each formant's centre.
    return [700, 1300, 2600].map((centre) => {
      const k = Math.max(1, Math.round(centre / (150 * shift)));
      const f = 150 * shift * k;
      return db(tone(out, f, s, s + RATE)) - inputAt(f);
    });
  };
  const kept = gaps(true);
  const moved = gaps(false);
  for (const gap of kept) assert.ok(Math.abs(gap) < 1.5, `kept: ${kept.map((g) => g.toFixed(2)).join(", ")} dB`);
  // Without it the envelope moves up with the pitch: a large gap somewhere.
  assert.ok(Math.max(...moved.map(Math.abs)) > 3, `moved: ${moved.map((g) => g.toFixed(2)).join(", ")} dB`);
});

test("PSOLA on a monophonic tone moves its pitch within 5 cents", () => {
  for (const semitones of [7, -5, 12]) {
    const ratio = 2 ** (semitones / 12);
    const [out, , effect] = processed({ kind: "pitchShift", mode: "psola", semitones }, harmonic(196, 2, 5));
    const at = effect.latency! + RATE / 2;
    const f = freqOf(out, 196 * ratio, at, at + RATE);
    assert.ok(Math.abs(cents(f, 196 * ratio)) < 5, `${semitones}: ${cents(f, 196 * ratio).toFixed(2)} cents`);
  }
});

test("the harmonizer's copies land on the scale's notes: E4 in C major, a third above is G4 and a fifth is B4", () => {
  const e4 = 440 * 2 ** (-5 / 12);
  for (const [interval, semitones] of [[3, 3], [5, 7], [-3, -4]] as const) {
    const [out, , effect] = processed({ kind: "harmonizer", key: "C", scale: "major", interval, mix: 1 }, harmonic(e4, 2, 4));
    const at = effect.latency! + RATE / 2;
    const target = e4 * 2 ** (semitones / 12);
    const f = freqOf(out, target, at, at + RATE);
    assert.ok(Math.abs(cents(f, target)) < 5, `interval ${interval}: ${cents(f, target).toFixed(2)} cents from ${target.toFixed(2)} Hz`);
  }
  // In A minor the third above E is G too, and above A it is C (a minor third).
  const a4 = 440;
  const [out, , effect] = processed({ kind: "harmonizer", key: "A", scale: "minor", voices: [3], mix: 1 }, harmonic(a4, 2, 4));
  const at = effect.latency! + RATE / 2;
  const f = freqOf(out, a4 * 2 ** (3 / 12), at, at + RATE);
  assert.ok(Math.abs(cents(f, a4 * 2 ** (3 / 12))) < 5, `A minor: ${cents(f, a4 * 2 ** (3 / 12)).toFixed(2)} cents`);
});

test("autotune pulls a sine 30 cents sharp to A4 within 3 cents, and reaches the note in about its speed", () => {
  const sharp = 440 * 2 ** (30 / 1200);
  const [out, , effect] = processed({ kind: "autotune", speed: 0 }, sine(sharp, 2, 0.5));
  const at = effect.latency! + RATE / 2;
  const f = freqOf(out, 440, at, at + RATE);
  assert.ok(Math.abs(cents(f, 440)) < 3, `hard tune: ${cents(f, 440).toFixed(2)} cents`);
  // A held A4 that jumps 40 cents sharp at 1 s: the correction covers 95% of the way in `speed` (0.2 s).
  const step = new Float32Array(3 * RATE);
  let phase = 0;
  for (let i = 0; i < step.length; i++) {
    phase += (2 * Math.PI * (i < RATE ? 440 : 440 * 2 ** (40 / 1200))) / RATE;
    step[i] = 0.5 * Math.sin(phase);
  }
  const [glide, , e] = processed({ kind: "autotune", speed: 0.2 }, step);
  const off = (seconds: number) => {
    const c = Math.round(seconds * RATE) + e.latency!;
    return cents(freqOf(glide, 440, c - 1536, c + 1536), 440);
  };
  const early = off(1.04), late = off(1.35), held = off(2.2);
  assert.ok(early > 15, `40 ms after the jump it is still ${early.toFixed(1)} cents sharp`);
  assert.ok(Math.abs(late) < 4, `350 ms after: ${late.toFixed(2)} cents`);
  assert.ok(Math.abs(held) < 3, `held: ${held.toFixed(2)} cents`);
});

test("shimmer: the tail rises an octave, and with no feedback it decays at its rt60", () => {
  const input = new Float32Array(4 * RATE);
  input.set(sine(440, 0.5, 0.5));
  const [withShimmer] = processed({ kind: "shimmer", amount: 0.6, rt60: 2, mix: 1 }, input);
  const [plain] = processed({ kind: "shimmer", amount: 0, rt60: 2, mix: 1 }, input);
  const from = Math.round(1.2 * RATE), to = Math.round(2.2 * RATE);
  const up = db(tone(withShimmer, 880, from, to) / tone(withShimmer, 440, from, to));
  const none = db(tone(plain, 880, from, to) / tone(plain, 440, from, to));
  assert.ok(up > -10, `the octave in the tail: ${up.toFixed(1)} dB against the note`);
  assert.ok(none < -40, `no feedback, no octave: ${none.toFixed(1)} dB`);
  const impulse = new Float32Array(4 * RATE);
  impulse[0] = 1;
  const [l, r] = processed({ kind: "shimmer", amount: 0, rt60: 2, mix: 1 }, impulse);
  const t = decayTime(octave(l, 1000), octave(r, 1000));
  assert.ok(Math.abs(t / 2 - 1) < 0.15, `decay ${t.toFixed(2)} s for 2 asked`);
});

test("timeStretch: a sine 1.5 times as long keeps its pitch within 2 cents and sounds to its end; WSOLA keeps a pulse's period", () => {
  for (const mode of ["vocoder", "wsola"] as const) {
    for (const ratio of [1.5, 0.7]) {
      const x = sine(440, 1, 0.5);
      const y = timeStretch(x, ratio, RATE, mode);
      assert.equal(y.length, Math.round(x.length * ratio));
      const mid = Math.round(y.length / 2);
      const f = freqOf(y, 440, mid - RATE / 4, mid + RATE / 4);
      assert.ok(Math.abs(cents(f, 440)) < 2, `${mode} ×${ratio}: ${cents(f, 440).toFixed(2)} cents`);
      const end = rms(y, y.length - 2400, y.length - 1200), body = rms(y, mid - 2400, mid + 2400);
      assert.ok(db(end / body) > -3, `${mode} ×${ratio}: the end is ${db(end / body).toFixed(1)} dB under the middle`);
    }
  }
  const pulses = new Float32Array(RATE);
  for (let i = 0; i < pulses.length; i += 240) pulses[i] = 1;
  for (const ratio of [1.5, 0.7]) {
    const y = timeStretch(pulses, ratio, RATE, "wsola");
    const from = Math.round(y.length / 4);
    let best = 0, score = -Infinity;
    for (let lag = 150; lag < 400; lag++) {
      let s = 0;
      for (let i = from; i < from + 9600; i++) s += y[i]! * y[i + lag]!;
      if (s > score) (score = s), (best = lag);
    }
    assert.ok(Math.abs(best - 240) <= 1, `wsola ×${ratio}: period ${best} for 240`);
  }
});
