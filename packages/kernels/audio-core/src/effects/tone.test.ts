// The effects that change a sound's spectrum, measured on what they put out: the equalizer's bands and slopes in
// both of its phases, the state-variable filter fixed and swept, the saturator's harmonics and how little of them
// folds back, and the exciter's new highs.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/tone.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeEffect } from "../registry";
import { eqResponseDb, type EqBand } from "./index";
import { RATE, context, db, finite, impulse, noise, peak, rms, run, sine, spectrum, through, tone } from "./test-signals";

const SIZE = 1 << 16;
/** The gain in dB at `hz` of an effect, from its response to one unit sample. */
function responseDb(spec: Parameters<typeof through>[0], seconds = SIZE / RATE): (hz: number) => number {
  const [y] = through(spec, impulse(seconds));
  const bins = spectrum(y, SIZE);
  return (hz) => db(bins[Math.round((hz * SIZE) / RATE)]!);
}

test("the equalizer's bands: a bell, the shelves, a notch, and cuts at 6 to 48 dB per octave", () => {
  const bell = responseDb({ kind: "eq", bands: [{ type: "bell", hz: 1000, gainDb: 6, q: 2 }] });
  assert.ok(Math.abs(bell(1000) - 6) < 0.02 && Math.abs(bell(100)) < 0.1 && Math.abs(bell(10000)) < 0.1, `${bell(1000)} ${bell(100)} ${bell(10000)}`);
  // A bell of q 2 is 3 dB down from its top half a bandwidth away: 1000 / 2 / 2 = 250 Hz to each side, about.
  assert.ok(bell(800) > 2 && bell(800) < 4 && bell(1250) > 2 && bell(1250) < 4);
  const shelves = responseDb({ kind: "eq", bands: [{ type: "lowShelf", hz: 200, gainDb: -4 }, { type: "highShelf", hz: 6000, gainDb: 3 }] });
  assert.ok(Math.abs(shelves(20) + 4) < 0.1 && Math.abs(shelves(1100)) < 0.2 && Math.abs(shelves(20000) - 3) < 0.1);
  assert.ok(Math.abs(shelves(200) + 2) < 0.1 && Math.abs(shelves(6000) - 1.5) < 0.1, "a shelf is at half its gain at its frequency");
  const notch = responseDb({ kind: "eq", bands: [{ type: "notch", hz: 750, q: 8 }] });
  assert.ok(notch(750) < -60 && Math.abs(notch(1500)) < 0.3, `${notch(750)} dB at 750 Hz, ${notch(1500)} dB at 1500 Hz`);
  for (const slope of [6, 12, 18, 24, 36, 48]) {
    const high = responseDb({ kind: "eq", bands: [{ type: "highCut", hz: 1000, slope }] });
    const low = responseDb({ kind: "eq", bands: [{ type: "lowCut", hz: 1000, slope }] });
    assert.ok(Math.abs(high(1000) + 3.01) < 0.05 && Math.abs(low(1000) + 3.01) < 0.05, `${slope} dB/oct: −3 dB at the corner`);
    // From one octave past the corner to two: the slope asked (a 6 dB slope is still bending there).
    const measuredHigh = high(2000) - high(4000);
    const measuredLow = low(500) - low(250);
    assert.ok(Math.abs(measuredHigh / slope - 1) < 0.12, `high cut ${slope}: ${measuredHigh.toFixed(1)} dB per octave`);
    assert.ok(Math.abs(measuredLow / slope - 1) < 0.12, `low cut ${slope}: ${measuredLow.toFixed(1)} dB per octave`);
    // Two octaves inside the pass band (the gentlest slope is still 0.26 dB down there).
    assert.ok(Math.abs(high(250)) < (slope === 6 ? 0.3 : 0.1) && Math.abs(low(4000)) < (slope === 6 ? 0.3 : 0.1), "flat in the pass band");
  }
});

const CURVE: EqBand[] = [
  { type: "lowCut", hz: 300, slope: 24 },
  { type: "bell", hz: 1000, gainDb: -5, q: 1.5 },
  { type: "bell", hz: 3500, gainDb: 4, q: 3 },
  { type: "highShelf", hz: 9000, gainDb: 3 },
];

test("the curve an editor draws (eqResponseDb) is the gain the sound gets, with any number of bands", () => {
  const measured = responseDb({ kind: "eq", bands: CURVE });
  for (const asked of [100, 300, 700, 1000, 2000, 3500, 6000, 12000, 18000]) {
    // The measure is of a bin of the transform: the drawn curve is read at that bin's frequency.
    const hz = (Math.round((asked * SIZE) / RATE) * RATE) / SIZE;
    assert.ok(Math.abs(measured(hz) - eqResponseDb(CURVE, RATE, hz)) < 0.01, `${hz} Hz: ${measured(hz).toFixed(3)} dB, drawn ${eqResponseDb(CURVE, RATE, hz).toFixed(3)}`);
  }
  assert.deepEqual(through({ kind: "eq" }, noise(0.1))[0], noise(0.1));
});

test("the linear-phase equalizer has the same gains, a symmetric response, and the latency it reports", () => {
  const effect = makeEffect({ kind: "eq", phase: "linear", bands: CURVE }, context());
  assert.equal(effect.latency, 2048);
  const y = impulse(0.2);
  run(effect, y, y.slice());
  // Symmetric around the latency: every frequency is late by the same time, so a wave's shape is kept.
  let asymmetry = 0;
  for (let i = 1; i < 2048; i++) asymmetry = Math.max(asymmetry, Math.abs(y[2048 + i]! - y[2048 - i]!));
  assert.ok(asymmetry < 1e-7, `asymmetry ${asymmetry}`);
  const bins = spectrum(y, SIZE);
  for (const hz of [300, 500, 1000, 2000, 3500, 6000, 12000, 18000]) {
    const got = db(bins[Math.round((hz * SIZE) / RATE)]!);
    assert.ok(Math.abs(got - eqResponseDb(CURVE, RATE, hz)) < 0.25, `${hz} Hz: ${got.toFixed(2)} dB, drawn ${eqResponseDb(CURVE, RATE, hz).toFixed(2)}`);
  }
  // The minimum-phase form of the same curve is not symmetric, and has no latency.
  const minimum = makeEffect({ kind: "eq", bands: CURVE }, context());
  assert.equal(minimum.latency, 0);
  // With no band the linear form is a delay of its latency.
  const [flat] = through({ kind: "eq", phase: "linear", taps: 1024 }, sine(440, 0.1, 0.5));
  const dry = sine(440, 0.1, 0.5);
  for (let i = 512 + 600; i < flat.length; i++) assert.ok(Math.abs(flat[i]! - dry[i - 512]!) < 1e-5);
});

test("the filter's four modes at a fixed frequency", () => {
  const low = responseDb({ kind: "filter", mode: "lowpass", hz: 1000 });
  assert.ok(Math.abs(low(1000) + 3.01) < 0.05 && Math.abs(low(100)) < 0.01 && Math.abs(low(4000) + 24.1) < 0.6, `${low(1000)} ${low(4000)}`);
  const high = responseDb({ kind: "filter", mode: "highpass", hz: 1000 });
  assert.ok(Math.abs(high(1000) + 3.01) < 0.05 && Math.abs(high(250) + 24.1) < 0.3 && Math.abs(high(10000)) < 0.1);
  const band = responseDb({ kind: "filter", mode: "bandpass", hz: 1000, q: 4 });
  assert.ok(Math.abs(band(1000)) < 0.05 && band(500) < -14 && band(2000) < -14, `${band(1000)} ${band(500)}`);
  const notch = responseDb({ kind: "filter", mode: "notch", hz: 1000, q: 4 });
  assert.ok(notch(1000) < -50 && Math.abs(notch(250)) < 0.3);
  // Resonance: a q of 8 lifts the corner by 20 log 8 = 18 dB.
  assert.ok(Math.abs(responseDb({ kind: "filter", hz: 1000, q: 8 })(1000) - 18.06) < 0.1);
});

test("a curve sweeps the filter: a tone comes up as the corner passes it, and a fast sweep stays stable", () => {
  // A 2 kHz tone through a low-pass that opens from 200 Hz to 6400 Hz in one second.
  const x = sine(2000, 1, 0.5);
  const [y] = through({ kind: "filter", hzCurve: [[0, 200], [1, 6400]] }, x);
  const at = (seconds: number) => db(peak(y, Math.round(seconds * RATE), Math.round(seconds * RATE) + 480) / 0.5);
  // The corner is at 2 kHz at (2000 − 200) / 6200 s.
  const crossing = 1800 / 6200;
  assert.ok(at(0.02) < -25, `at the start: ${at(0.02).toFixed(1)} dB`);
  assert.ok(Math.abs(at(crossing) + 3) < 0.5, `as the corner passes the tone: ${at(crossing).toFixed(2)} dB`);
  assert.ok(Math.abs(at(0.95)) < 0.2, `open: ${at(0.95).toFixed(2)} dB`);
  // The corner jumping between 100 Hz and 10 kHz every millisecond, with a strong resonance, on noise.
  const jumps = Array.from({ length: 500 }, (_, i) => [i / 1000, i % 2 ? 10000 : 100] as const);
  const n = noise(0.5, 0.5);
  const [wild] = through({ kind: "filter", q: 10, hzCurve: jumps }, n);
  assert.ok(finite(wild) && peak(wild) < 20, `peak ${peak(wild)}`);
});

/** A sine that is exactly bin `bin` of SIZE frames, so every tone in the result is one line of the spectrum. */
const onBin = (bin: number, amplitude: number, frames: number) => Float32Array.from({ length: frames }, (_, i) => amplitude * Math.sin((2 * Math.PI * bin * i) / SIZE));

test("saturation: a quiet sound passes at its own level, tape adds odd harmonics, a tube adds even ones too", () => {
  for (const curve of ["tape", "tube", "soft", "hard"] as const) {
    const quiet = sine(1000, 0.5, 0.001);
    const [y] = through({ kind: "saturate", curve, driveDb: 12 }, quiet);
    assert.ok(Math.abs(db(tone(y, 1000, 12000, 24000) / 0.001)) < 0.01, `${curve}: ${db(tone(y, 1000, 12000, 24000) / 0.001)} dB`);
  }
  const bin = 1365; // 1 kHz
  const harmonic = (curve: string, n: number) => {
    const [y] = through({ kind: "saturate", curve, driveDb: 12 }, onBin(bin, 0.5, SIZE + 8192));
    const bins = spectrum(y.subarray(8192), SIZE);
    return db(bins[n * bin]! / bins[bin]!);
  };
  assert.ok(harmonic("tape", 3) > -25 && harmonic("tape", 2) < -90, `tape: 3rd ${harmonic("tape", 3).toFixed(1)} dB, 2nd ${harmonic("tape", 2).toFixed(1)} dB`);
  assert.ok(harmonic("tube", 2) > -30 && harmonic("tube", 3) > -30, `tube: 2nd ${harmonic("tube", 2).toFixed(1)} dB, 3rd ${harmonic("tube", 3).toFixed(1)} dB`);
  // A loud sound comes out with rounder peaks: the same loudness under a lower peak.
  const loud = sine(220, 0.5, 0.9);
  const [bent] = through({ kind: "saturate", driveDb: 12 }, loud);
  assert.ok(peak(bent) / rms(bent) < 0.8 * (peak(loud) / rms(loud)));
});

test("saturation's harmonics do not fold back: at 4×, under 20 kHz, tones that are not harmonics are below −110 dB", () => {
  // A 5.1 kHz tone driven hard into each curve's bend. Its harmonics above 24 kHz fold to bins that are no
  // harmonic: without oversampling they are loud, with it they are not.
  const bin = 7001;
  const worstFold = (curve: string, driveDb: number, oversample: number) => {
    const [y] = through({ kind: "saturate", curve, driveDb, oversample }, onBin(bin, 0.5, SIZE + 8192));
    const bins = spectrum(y.subarray(8192), SIZE);
    let worst = 0;
    for (let k = 20; k <= (20000 * SIZE) / RATE; k++) {
      const nearest = Math.round(k / bin) * bin;
      if (Math.abs(k - nearest) > 4) worst = Math.max(worst, bins[k]!);
    }
    return db(worst / bins[bin]!);
  };
  for (const curve of ["tape", "tube", "soft"]) {
    const plain = worstFold(curve, 12, 1);
    const four = worstFold(curve, 12, 4);
    assert.ok(plain > -45, `${curve} with no oversampling folds at ${plain.toFixed(1)} dB`);
    assert.ok(four < -110, `${curve} at 4× and 12 dB of drive: ${four.toFixed(1)} dB`);
    // Driven 18 dB the wave is almost square: 4× holds −80 dB, 8× −110 dB.
    assert.ok(worstFold(curve, 18, 4) < -80, `${curve} at 4× and 18 dB: ${worstFold(curve, 18, 4).toFixed(1)} dB`);
    assert.ok(worstFold(curve, 18, 8) < -110, `${curve} at 8× and 18 dB: ${worstFold(curve, 18, 8).toFixed(1)} dB`);
  }
  // A hard clip's corner makes harmonics that fall off as 1/n: oversampling helps it less.
  const hard = [1, 4, 8].map((oversample) => worstFold("hard", 12, oversample));
  assert.ok(hard[0]! > -40 && hard[1]! < -55 && hard[2]! < -65, `hard: ${hard.map((v) => v.toFixed(1)).join(", ")} dB at 1×, 4×, 8×`);
});

test("saturation reports its latency, and its dry mix is in time with it", () => {
  for (const [oversample, latency] of [[1, 0], [2, 64], [4, 64], [8, 64]] as const) {
    const effect = makeEffect({ kind: "saturate", oversample }, context());
    assert.equal(effect.latency, latency);
    const y = new Float32Array(1000);
    y[100] = 0.001;
    run(effect, y, y.slice());
    let at = 0;
    for (let i = 0; i < y.length; i++) if (Math.abs(y[i]!) > Math.abs(y[at]!)) at = i;
    assert.equal(at, 100 + latency);
  }
  const x = sine(300, 0.1, 0.2);
  const [dry] = through({ kind: "saturate", mix: 0 }, x);
  for (let i = 64; i < x.length; i++) assert.ok(Math.abs(dry[i]! - x[i - 64]!) < 1e-7);
});

test("the exciter adds harmonics above its frequency to a high tone, and leaves a low tone alone", () => {
  const bin = 5461; // 4 kHz
  const [y] = through({ kind: "exciter", hz: 3000, driveDb: 12, amount: 0.3 }, onBin(bin, 0.3, SIZE + 8192));
  const bins = spectrum(y.subarray(8192), SIZE);
  const second = db(bins[2 * bin]! / bins[bin]!);
  const third = db(bins[3 * bin]! / bins[bin]!);
  assert.ok(second > -40 && third > -45, `8 kHz at ${second.toFixed(1)} dB and 12 kHz at ${third.toFixed(1)} dB of the 4 kHz tone`);
  const low = 683; // 500 Hz
  const [z] = through({ kind: "exciter", hz: 3000, driveDb: 12, amount: 0.3 }, onBin(low, 0.3, SIZE + 8192));
  const lowBins = spectrum(z.subarray(8192), SIZE);
  assert.ok(Math.abs(db(lowBins[low]! / (0.3 * SIZE / 2))) < 0.05, "the 500 Hz tone keeps its level");
  for (const n of [2, 3, 4, 5]) assert.ok(db(lowBins[n * low]! / lowBins[low]!) < -80, `harmonic ${n} of 500 Hz: ${db(lowBins[n * low]! / lowBins[low]!).toFixed(1)} dB`);
  assert.equal(makeEffect({ kind: "exciter" }, context()).latency, 64);
});
