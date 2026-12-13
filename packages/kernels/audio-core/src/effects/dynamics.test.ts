// The dynamics effects, measured on what they put out: the compressor's static curve against threshold, ratio and
// knee, its attack and release times, its lookahead, side-chain filter and parallel mix; the multiband's flat sum;
// the gate, the transient shaper and the de-esser.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/dynamics.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { compressionDb } from "../dsp/dynamics";
import "./index";
import { RATE, db, noise, peak, rms, sine, spectrum, through, tone } from "./test-signals";

/** A constant level (0 Hz): its peak level is exact, so a gain read from it is exact too. */
const level = (dbfs: number, seconds: number) => new Float32Array(Math.round(seconds * RATE)).fill(10 ** (dbfs / 20));
const concat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

test("the compressor's static curve: unity under the knee, 1/ratio above it, and the quadratic knee between", () => {
  const spec = { kind: "compressor", thresholdDb: -20, ratio: 4, kneeDb: 8, attack: 0.001, release: 0.05, programRelease: 0 };
  for (const input of [-60, -30, -24.5, -22, -20, -18, -16, -12, -6, 0]) {
    const x = level(input, 0.5);
    const [y] = through(spec, x);
    const got = db(y[y.length - 1]!) - input;
    const over = input + 20;
    const want = over <= -4 ? 0 : over >= 4 ? -0.75 * over : (-0.75 * (over + 4) ** 2) / 16;
    assert.ok(Math.abs(compressionDb(input, -20, 4, 8) - want) < 1e-9);
    assert.ok(Math.abs(got - want) < 0.02, `${input} dB in: gain ${got.toFixed(3)} dB, the curve gives ${want.toFixed(3)}`);
  }
  // A hard knee, a limiter's ratio: 12 dB over comes out 0.12 dB over.
  const [hard] = through({ kind: "compressor", thresholdDb: -12, ratio: 100, kneeDb: 0, programRelease: 0 }, level(0, 0.5));
  assert.ok(Math.abs(db(hard[hard.length - 1]!) + 11.88) < 0.02);
});

test("the RMS detector reads a sine 3 dB under its peak, and a ratio of 1 changes nothing", () => {
  // A −6 dB sine is −9 dB RMS: 9 dB over a −18 threshold, so 6.75 dB comes off at 4:1 with no knee.
  const x = sine(1000, 1, 0.5);
  const [y] = through({ kind: "compressor", detector: "rms", thresholdDb: -18, ratio: 4, kneeDb: 0, programRelease: 0 }, x);
  const got = db(tone(y, 1000, 24000, 48000) / 0.5);
  assert.ok(Math.abs(got + 6.77) < 0.1, `${got.toFixed(2)} dB`);
  const [same] = through({ kind: "compressor", ratio: 1 }, x);
  assert.deepEqual(same, x);
});

test("the compressor's attack and release are the seconds asked: 63% of the change in dB", () => {
  for (const [attack, release] of [[0.005, 0.1], [0.03, 0.4]] as const) {
    const x = concat(level(-30, 0.2), level(0, 1), level(-30, 2.5));
    const [y] = through({ kind: "compressor", thresholdDb: -20, ratio: 4, kneeDb: 0, attack, release, programRelease: 0 }, x);
    const gain = (i: number) => db(y[i]! / x[i]!);
    const full = -15;
    const on = 0.2 * RATE;
    let i = on;
    while (gain(i) > full * (1 - Math.exp(-1))) i++;
    const measuredAttack = (i - on) / RATE;
    const off = 1.2 * RATE;
    i = off;
    while (gain(i) < full * Math.exp(-1)) i++;
    const measuredRelease = (i - off) / RATE;
    assert.ok(Math.abs(measuredAttack / attack - 1) < 0.03, `attack ${measuredAttack.toFixed(4)} s, asked ${attack}`);
    assert.ok(Math.abs(measuredRelease / release - 1) < 0.03, `release ${measuredRelease.toFixed(4)} s, asked ${release}`);
  }
});

test("with a programme-dependent release, a short peak lets go fast and a long loud passage lets go slowly", () => {
  const recover = (loudSeconds: number) => {
    const x = concat(level(-30, 0.1), level(0, loudSeconds), level(-30, 4));
    const [y] = through({ kind: "compressor", thresholdDb: -20, ratio: 4, kneeDb: 0, attack: 0.001, release: 0.1, programRelease: 0.5 }, x);
    const off = Math.round((0.1 + loudSeconds) * RATE);
    const start = db(y[off - 1]! / x[off - 1]!);
    let i = off;
    while (db(y[i]! / x[i]!) < start * 0.1) i++;
    return (i - off) / RATE;
  };
  const short = recover(0.02);
  const long = recover(3);
  // 90% back: 0.23 s at a fixed release of 0.1 s.
  assert.ok(short < 0.3, `after 20 ms of peak: ${short.toFixed(2)} s`);
  assert.ok(long > 3 * short, `after 3 s of loud: ${long.toFixed(2)} s, after 20 ms: ${short.toFixed(2)} s`);
});

test("lookahead: the output is late by the frames reported, and the gain is down when the peak arrives", () => {
  const x = concat(level(-30, 0.1), level(0, 0.2));
  const run = (lookahead: number) => through({ kind: "compressor", thresholdDb: -20, ratio: 100, kneeDb: 0, attack: 0.002, release: 0.1, lookahead }, x)[0];
  const direct = run(0);
  const ahead = run(0.005);
  const on = 0.1 * RATE;
  // With no lookahead the first loud sample passes at full level; with 5 ms the gain is already close to its end.
  assert.ok(Math.abs(direct[on]! - 1) < 0.05);
  assert.ok(ahead[on + 240]! < 0.2, `the peak's first sample comes out at ${ahead[on + 240]!.toFixed(3)}`);
  assert.ok(Math.abs(ahead[on + 239]! - 10 ** (-30 / 20)) < 0.03 * 10 ** (-30 / 20) || ahead[on + 239]! < 10 ** (-30 / 20), "the frame before it is still the quiet level, turned down");
});

test("a side-chain high-pass stops the bass from driving the gain; a parallel mix keeps the dry sound beside it", () => {
  // A loud 50 Hz tone with a quiet 2 kHz tone on it.
  const x = Float32Array.from({ length: RATE }, (_, i) => 0.8 * Math.sin((2 * Math.PI * 50 * i) / RATE) + 0.02 * Math.sin((2 * Math.PI * 2000 * i) / RATE));
  const base = { kind: "compressor", thresholdDb: -30, ratio: 8, kneeDb: 0, attack: 0.005, release: 0.2 };
  const high = (y: Float32Array) => db(tone(y, 2000, 24000, 48000) / 0.02);
  const pumped = high(through(base, x)[0]);
  const kept = high(through({ ...base, sidechainHz: 400 }, x)[0]);
  assert.ok(pumped < -15, `with no side-chain filter the 2 kHz tone is ${pumped.toFixed(1)} dB down`);
  assert.ok(kept > -1, `with a 400 Hz side-chain filter it is ${kept.toFixed(1)} dB down`);
  const half = high(through({ ...base, mix: 0.5 }, x)[0]);
  const want = db(0.5 + 0.5 * 10 ** (pumped / 20));
  assert.ok(Math.abs(half - want) < 0.3, `half dry: ${half.toFixed(2)} dB, the sum gives ${want.toFixed(2)}`);
});

test("multiband with every band at ratio 1 has a flat sum: its gain is 1 within −60 dB at every frequency", () => {
  for (const crossovers of [[1000], [120, 2000], [80, 400, 2500, 9000]]) {
    const x = new Float32Array(1 << 15);
    x[0] = 1;
    const [y] = through({ kind: "multiband", crossovers, bands: crossovers.concat(0).map(() => ({ ratio: 1 })) }, x);
    const bins = spectrum(y);
    let worst = 0;
    for (let k = 1; k < bins.length - 1; k++) worst = Math.max(worst, Math.abs(bins[k]! - 1));
    assert.ok(worst < 1e-3, `${crossovers.length + 1} bands: the gain is off by ${db(worst).toFixed(1)} dB at worst`);
    // And noise comes out with the level it went in with.
    const n = noise(0.5, 0.5);
    assert.ok(Math.abs(db(rms(through({ kind: "multiband", crossovers, bands: crossovers.concat(0).map(() => ({ ratio: 1 })) }, n)[0]) / rms(n))) < 0.01);
  }
});

test("multiband compresses a band alone: a loud bass is held, and the tone above the crossover keeps its level", () => {
  const x = Float32Array.from({ length: RATE }, (_, i) => 0.7 * Math.sin((2 * Math.PI * 60 * i) / RATE) + 0.05 * Math.sin((2 * Math.PI * 3000 * i) / RATE));
  const [y] = through({ kind: "multiband", crossovers: [200, 2000], bands: [{ thresholdDb: -20, ratio: 8, kneeDb: 0 }, { ratio: 1 }, { ratio: 1 }] }, x);
  const bass = db(tone(y, 60, 24000, 48000) / 0.7);
  const high = db(tone(y, 3000, 24000, 48000) / 0.05);
  assert.ok(bass < -10, `the 60 Hz tone is ${bass.toFixed(1)} dB down`);
  assert.ok(Math.abs(high) < 0.1, `the 3 kHz tone is ${high.toFixed(2)} dB off`);
});

test("the gate: closed it takes off its range, it opens within its attack, holds, and closes over its release", () => {
  const quiet = sine(1000, 0.3, 10 ** (-50 / 20));
  const loud = sine(1000, 0.3, 0.5);
  const x = concat(quiet, loud, quiet, quiet, quiet);
  const [y] = through({ kind: "gate", thresholdDb: -30, rangeDb: 40, attack: 0.001, hold: 0.05, release: 0.05 }, x);
  const gain = (from: number, to: number) => db(peak(y, from * RATE, to * RATE) / peak(x, from * RATE, to * RATE));
  assert.ok(Math.abs(gain(0.1, 0.3) + 40) < 0.5, `closed: ${gain(0.1, 0.3).toFixed(1)} dB`);
  assert.ok(Math.abs(gain(0.31, 0.6)) < 0.05, `open 10 ms after the sound starts: ${gain(0.31, 0.6).toFixed(2)} dB`);
  assert.ok(Math.abs(gain(0.61, 0.64)) < 0.5, "still open during the hold");
  // 0.12 s after the sound stops (the hold, then more than one release time) the gate is part of the way down.
  assert.ok(gain(0.72, 0.74) < -6 && gain(0.72, 0.74) > -25, `closing: ${gain(0.72, 0.74).toFixed(1)} dB`);
  assert.ok(gain(1.2, 1.5) < -39.5, `closed again: ${gain(1.2, 1.5).toFixed(1)} dB`);
  // A sound that stays just under the opening level, after opening, does not close the gate (hysteresis).
  const hover = concat(sine(1000, 0.2, 0.1), sine(1000, 0.5, 10 ** (-32 / 20)));
  const [h] = through({ kind: "gate", thresholdDb: -30, hysteresisDb: 4, rangeDb: 40, hold: 0.01 }, hover);
  assert.ok(Math.abs(db(peak(h, 0.5 * RATE, 0.7 * RATE) / 10 ** (-32 / 20))) < 0.1);
});

/** Drum-like hits: a sharp attack and a decay of 80 ms, twice a second. */
const hits = (seconds: number) => {
  const x = noise(seconds, 1, 17);
  for (let i = 0; i < x.length; i++) {
    const t = (i % 24000) / RATE;
    x[i] = x[i]! * 0.5 * Math.exp(-t / 0.08) * Math.min(1, t / 0.0005);
  }
  return x;
};

test("the transient shaper: attack moves the first milliseconds of a hit, sustain moves what follows", () => {
  const x = hits(3);
  // Of the third hit: its first 5 ms, and its body from 100 to 250 ms.
  const head = (y: Float32Array) => rms(y, 48000, 48000 + 240);
  const body = (y: Float32Array) => rms(y, 48000 + 4800, 48000 + 12000);
  const measure = (spec: object) => {
    const [y] = through({ kind: "transient", ...spec }, x);
    return [db(head(y) / head(x)), db(body(y) / body(x))] as const;
  };
  const [moreHead, sameBody] = measure({ attackDb: 6 });
  assert.ok(moreHead > 4.5 && moreHead < 6.1, `attack +6: the head is ${moreHead.toFixed(1)} dB up`);
  assert.ok(Math.abs(sameBody) < 0.5, `attack +6: the body is ${sameBody.toFixed(2)} dB off`);
  const [lessHead] = measure({ attackDb: -6 });
  assert.ok(lessHead < -4.5, `attack −6: the head is ${lessHead.toFixed(1)} dB`);
  const [sameHead, moreBody] = measure({ sustainDb: 6 });
  assert.ok(moreBody > 3, `sustain +6: the body is ${moreBody.toFixed(1)} dB up`);
  // The lift on the hit before is still fading in the first millisecond or two of this one.
  assert.ok(Math.abs(sameHead) < 2.5, `sustain +6: the head is ${sameHead.toFixed(2)} dB off`);
  const [, lessBody] = measure({ sustainDb: -9 });
  assert.ok(lessBody < -4, `sustain −9: the body is ${lessBody.toFixed(1)} dB`);
  assert.deepEqual(through({ kind: "transient" }, x)[0], x);
});

test("the de-esser turns a loud 10 kHz burst down and leaves the voice's 200 Hz as it was", () => {
  const n = RATE;
  const x = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 200 * i) / RATE) + (i >= 24000 && i < 36000 ? 0.3 * Math.sin((2 * Math.PI * 10000 * i) / RATE) : 0));
  const [y] = through({ kind: "deesser", hz: 4000, thresholdDb: -30, ratio: 6, rangeDb: 12 }, x);
  const ess = db(tone(y, 10000, 28000, 35000) / 0.3);
  const voiceDuring = db(tone(y, 200, 26400, 36000) / 0.3);
  const voiceBefore = db(tone(y, 200, 4800, 24000) / 0.3);
  // 19.5 dB over the threshold at 6:1 asks for 16 dB: the range holds it at 12. The crossover leaves 2.5% of a
  // 10 kHz tone in the low band, which is not turned down: 0.025 + 0.975 × 0.25 is −11.4 dB.
  assert.ok(Math.abs(ess + 11.4) < 0.4, `the 10 kHz burst is ${ess.toFixed(1)} dB down (the range is 12)`);
  assert.ok(Math.abs(voiceDuring) < 0.1 && Math.abs(voiceBefore) < 0.1, `200 Hz: ${voiceBefore.toFixed(2)} dB before, ${voiceDuring.toFixed(2)} dB during`);
  // "wide" turns the whole sound down while the burst lasts.
  const [w] = through({ kind: "deesser", hz: 4000, thresholdDb: -30, ratio: 6, rangeDb: 12, wide: true }, x);
  assert.ok(db(tone(w, 200, 26400, 36000) / 0.3) < -9);
  // A sound with nothing above the threshold in the band passes with a flat gain.
  const quiet = noise(0.5, 0.005);
  assert.ok(Math.abs(db(rms(through({ kind: "deesser" }, quiet)[0]) / rms(quiet))) < 0.01);
});
