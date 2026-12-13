import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { curveAt, pitchToHz, type Curve, type Pcm } from "../performance";
import "./index";
import type { AdditivePartial, AdditiveSpec } from "./additive";
import { attackRatio, centroid, cents, decayTime, peakNear, rms, same, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);

/** The tone the tracks describe, summed directly: every sample from the curves and the integral of the frequency. */
function direct(partials: readonly AdditivePartial[], hz: number, seconds: number, absolute = false): Float32Array {
  const out = new Float32Array(at(seconds));
  for (const [frequency, amplitude, deviation, phase] of partials) {
    let angle = phase ?? 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / fs;
      const a = typeof amplitude === "number" ? amplitude : curveAt(amplitude, t, 0);
      out[i] = out[i]! + a * Math.sin(angle);
      const f = (absolute ? frequency : frequency * hz) * 2 ** ((deviation ? curveAt(deviation, t + 0.5 / fs, 0) : 0) / 1200);
      angle += (2 * Math.PI * f) / fs;
    }
  }
  return out;
}

const errorDb = (x: Float32Array, y: Float32Array, n: number) => {
  let error = 0, power = 0;
  for (let i = 0; i < n; i++) {
    error += (x[i]! - y[i]!) ** 2;
    power += y[i]! ** 2;
  }
  return 10 * Math.log10(error / power + 1e-30);
};

test("tracks whose points fall on the control grid are reproduced to -100 dB; any tracks, vibrato too, under -55 dB", () => {
  const grid = (n: number) => (n * 32) / fs;
  const onGrid: AdditivePartial[] = [
    [1, [[0, 0], [grid(30), 0.4], [grid(600), 0.2], [grid(1500), 0]]],
    [2.01, [[0, 0], [grid(10), 0.3], [grid(900), 0]], null, 1.2],
    [3.3, [[0, 0.1], [grid(300), 0.25], [grid(1500), 0]]],
    [7, 0.05],
  ];
  const a = render(solo({ kind: "additive", partials: onGrid, release: 0.001 }, [{ t: 0, dur: 1, pitch: 57, vel: 1 }], 1)).channels[0]!;
  const exact = errorDb(a, direct(onGrid, 220, 1), at(1));
  assert.ok(exact < -100, `on the grid: ${exact.toFixed(1)} dB`);

  const wobble: [number, number][] = [];
  for (let t = 0; t <= 1; t += 0.0037) wobble.push([t, 35 * Math.sin(2 * Math.PI * 5.5 * t)]);
  const free: AdditivePartial[] = [
    [1, [[0, 0], [0.0131, 0.4], [0.47, 0.22], [0.9713, 0]], wobble],
    [2, [[0, 0], [0.0057, 0.3], [0.31, 0.1], [0.8, 0]], wobble, 0.4],
    [3, [[0.002, 0], [0.021, 0.2], [0.6111, 0]], [[0, -20], [0.3, 0]]],
    [4.07, [[0, 0], [0.004, 0.1], [0.2, 0]]],
  ];
  const b = render(solo({ kind: "additive", partials: free, release: 0.001 }, [{ t: 0, dur: 1, pitch: 57, vel: 1 }], 1)).channels[0]!;
  const loose = errorDb(b, direct(free, 220, 1), at(1));
  assert.ok(loose < -55, `off the grid, with vibrato: ${loose.toFixed(1)} dB`);
});

test("frequencies in hertz ignore the note's pitch, and a note picks its own tone by params.tone", () => {
  const spec: AdditiveSpec = {
    kind: "additive",
    frequencies: "hz",
    partials: [[300, 0.3], [777, 0.2]],
    tones: [{ partials: [[1234.5, [[0, 0.25], [0.5, 0]]]] }],
    release: 0.001,
  };
  const out = render(solo(spec, [{ t: 0, dur: 0.5, pitch: 30, vel: 1 }, { t: 0.6, dur: 0.4, pitch: 90, vel: 1, params: { tone: 1 } }], 1)).channels[0]!;
  assert.ok(errorDb(out, direct(spec.partials, 0, 0.5, true), at(0.5)) < -100);
  assert.ok(errorDb(out.slice(at(0.6)), direct(spec.tones![0]!.partials, 0, 0.4, true), at(0.4)) < -100);
});

test("a note's params.p<k> is dB on the k-th partial of its tone, for that note alone", () => {
  const spec: AdditiveSpec = { kind: "additive", frequencies: "hz", partials: [[300, 0.3], [777, 0.2]], release: 0.001 };
  const out = render(solo(spec, [{ t: 0, dur: 0.5, pitch: 60, vel: 1, params: { p2: -6.0206 } }, { t: 0.6, dur: 0.4, pitch: 60, vel: 1 }], 1)).channels[0]!;
  assert.ok(errorDb(out, direct([[300, 0.3], [777, 0.1]], 0, 0.5, true), at(0.5)) < -90);
  assert.ok(errorDb(out.slice(at(0.6)), direct(spec.partials, 0, 0.4, true), at(0.4)) < -100);
});

test("a soft note is duller by the tilt, the formants colour by frequency, and stretched ratios are a stiff string's", () => {
  const partials: AdditivePartial[] = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, 0.1]);
  const level = (spec: AdditiveSpec, pitch: number, vel: number, hz: number) =>
    20 * Math.log10(peakNear(spectrum(render(solo(spec, [{ t: 0, dur: 1, pitch, vel }], 1)).channels[0]!, at(0.2), 16384, 2), fs, hz, 30).amp);
  const tilted: AdditiveSpec = { kind: "additive", partials, velocityTilt: 6 };
  const soft = level(tilted, 57, 0.5, 220 * 8) - level(tilted, 57, 0.5, 220);
  assert.ok(Math.abs(soft - -9) < 0.1, `at strength 0.5 the eighth partial is ${soft.toFixed(2)} dB under the first (6 dB an octave, halved, over 3 octaves)`);
  assert.ok(Math.abs(level(tilted, 57, 1, 220 * 8) - level(tilted, 57, 1, 220)) < 0.05);
  const formed: AdditiveSpec = { kind: "additive", partials, formants: [[880, 12, 4]] };
  assert.ok(Math.abs(level(formed, 57, 1, 880) - level(formed, 57, 1, 220) - 12) < 0.5, "the partial on the formant");
  assert.ok(Math.abs(level(formed, 45, 1, 880) - level(formed, 45, 1, 110) - 12) < 0.5, "an octave lower another partial sits on it");
  const stiff = render(solo({ kind: "additive", partials, inharmonicity: 0.001 }, [{ t: 0, dur: 1, pitch: 57, vel: 1 }], 1)).channels[0]!;
  const found = peakNear(spectrum(stiff, at(0.2), 16384, 2), fs, 220 * 8 * Math.sqrt(1 + 0.064), 30).hz;
  assert.ok(Math.abs(cents(found, 220 * 8 * Math.sqrt(1 + 0.064))) < 0.5);
  const bright: Curve = [[0, 0], [1, 1]];
  const opening = render(solo(tilted, [{ t: 0, dur: 1, pitch: 57, vel: 1, timbreCurve: bright }], 1)).channels[0]!;
  assert.ok(centroid(spectrum(opening, at(0.8), 4096, 1), fs) > 1.2 * centroid(spectrum(opening, at(0.05), 4096, 1), fs), "the timbre curve opens the tilt");
});

test("the noise band sits at its frequency, and the transient is at the note's start only", () => {
  const noisy = render(solo({ kind: "additive", partials: [], noise: { frequency: 4, q: 8, level: 0.5 } }, [{ t: 0, dur: 1, pitch: 69, vel: 1 }], 1)).channels[0]!;
  const mags = spectrum(noisy, at(0.2), 32768, 1);
  const band = (lo: number, hi: number) => {
    let sum = 0;
    for (let k = Math.round((lo / fs) * 2 * mags.length); k < (hi / fs) * 2 * mags.length; k++) sum += mags[k]! ** 2;
    return sum;
  };
  assert.ok(band(1500, 2100) > 20 * band(4000, 4600) && band(1500, 2100) > 20 * band(300, 900), "the energy is around 1760 Hz");
  const struck = render(solo({ kind: "additive", partials: [[1, 0.2]], transient: { seconds: 0.01, hz: 5000, level: 0.5 } }, [{ t: 0.1, dur: 0.6, pitch: 57, vel: 1 }], 0.8)).channels[0]!;
  const high = (from: number) => {
    const m = spectrum(struck, at(from), 512, 1);
    let sum = 0;
    for (let k = 40; k < m.length; k++) sum += m[k]! ** 2;
    return sum;
  };
  assert.ok(high(0.1) > 1000 * high(0.3), "the burst above 3.7 kHz is at the onset");
  const click: Pcm = { sampleRate: 24000, channels: [Float32Array.from({ length: 240 }, (_, i) => Math.sin(i * 0.9) * (1 - i / 240))] };
  const recorded = render(solo({ kind: "additive", partials: [], transient: { src: "click" } }, [{ t: 0, dur: 0.1, pitch: 57, vel: 1 }], 0.1), { media: { click } }).channels[0]!;
  for (const i of [20, 100, 300]) assert.ok(Math.abs(recorded[i]! - click.channels[0]![i / 2]!) < 2e-3, `the recorded transient at its own rate, sample ${i}`);
  assert.throws(() => render(solo({ kind: "additive", partials: [], transient: { src: "none" } }, [{ t: 0, dur: 0.1, pitch: 57, vel: 1 }], 0.1)), /transient "none"/);
});

test("the release falls 60 dB in its seconds, a legato note glides with no transient, and a voice ends when its tracks do", () => {
  const spec: AdditiveSpec = { kind: "additive", partials: [[1, 0.3], [2, 0.1]], release: 0.5, transient: { level: 1, seconds: 0.01 } };
  const x = render(solo(spec, [{ t: 0, dur: 0.3, pitch: 69, vel: 1 }], 0.3)).channels[0]!;
  const measured = decayTime(x, fs, 440, 0.3, 0.7);
  assert.ok(Math.abs(measured - 0.5) < 0.02, `release ${measured.toFixed(3)} s`);
  assert.ok(Math.abs(x.length / fs - (0.3 + 0.5 * (100 / 60))) < 0.05, `it ends at -100 dB: ${(x.length / fs).toFixed(2)} s`);
  const pair = (articulation: "legato" | "normal") => render(solo(spec, [{ t: 0, dur: 0.5, pitch: 69, vel: 1 }, { t: 0.5, dur: 0.5, pitch: 72, vel: 1, articulation }], 1)).channels[0]!;
  assert.ok(attackRatio(pair("legato"), fs, 0.5) < 1.2 && attackRatio(pair("normal"), fs, 0.5) > 1.5, `joined ${attackRatio(pair("legato"), fs, 0.5).toFixed(2)}, detached ${attackRatio(pair("normal"), fs, 0.5).toFixed(2)}`);
  assert.ok(Math.abs(cents(peakNear(spectrum(pair("legato"), at(0.6), 8192, 2), fs, pitchToHz(72), 50).hz, pitchToHz(72))) < 1);
  const short = render(solo({ kind: "additive", partials: [[1, [[0, 0.3], [0.2, 0]]]] }, [{ t: 0, dur: 5, pitch: 69, vel: 1 }], 0.1));
  assert.ok(short.channels[0]!.length < at(0.3), "the voice ended with its tracks, long before the note");
});

test("nothing sounds above the half rate, equal notes are equal samples, and `variation` makes them differ", () => {
  const high = render(solo({ kind: "additive", partials: [[1, 0.2], [9, 0.5]] }, [{ t: 0, dur: 0.5, pitch: 108, vel: 1 }], 0.5)).channels[0]!;
  const only = render(solo({ kind: "additive", partials: [[1, 0.2]] }, [{ t: 0, dur: 0.5, pitch: 108, vel: 1 }], 0.5)).channels[0]!;
  same(high, only, "a partial at 37 kHz is left out, not folded");
  const notes = [{ t: 0, dur: 0.25, pitch: 60, vel: 0.8 }, { t: 0.5, dur: 0.25, pitch: 60, vel: 0.8 }];
  const plain = render(solo({ kind: "additive", partials: [[1, 0.2], [2, 0.1], [3, 0.1]], release: 0.01 }, notes, 1)).channels[0]!;
  same(plain.slice(0, at(0.4)), plain.slice(at(0.5), at(0.9)), "with no variation a tone is exact");
  const varied = render(solo({ kind: "additive", partials: [[1, 0.2], [2, 0.1], [3, 0.1]], release: 0.01, variation: 0.2 }, notes, 1)).channels[0]!;
  assert.ok(Math.abs(rms(varied, 0, at(0.25)) / rms(varied, at(0.5), at(0.75)) - 1) > 0.005);
});
