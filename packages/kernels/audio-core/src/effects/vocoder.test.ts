// The vocoder: its output's level in each band follows the modulator's level there. Measured through its own band-passes,
// on the output against the modulator, band by band, for a flat carrier and a bright one.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/vocoder.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { Biquad, biquadCoefficients } from "../biquad";
import { makeEffect } from "../registry";
import type { EffectSpec } from "../performance";
import { butterworthBand } from "./vocoder";
import { RATE, context, noise } from "./test-signals";

const seconds = 2;
const n = seconds * RATE;

/** A voice-like modulator: noise through two formants (700 Hz and 2400 Hz) on a falling slope. */
function formants(): Float32Array {
  const x = noise(seconds, 0.3, 5);
  const low = new Biquad(biquadCoefficients("lowpass", RATE, 400, 0.7));
  const f1 = new Biquad(biquadCoefficients("peaking", RATE, 700, 1.5, 12));
  const f2 = new Biquad(biquadCoefficients("peaking", RATE, 2400, 2, 12));
  return Float32Array.from(x, (v) => f2.tick(f1.tick(0.2 * v + low.tick(v))));
}

/** A naive sawtooth: every harmonic, 6 dB an octave down. */
const saw = (hz: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * (((i * hz) / RATE) % 1) * 2 - 0.5);

function vocode(spec: EffectSpec, carrier: Float32Array, modulator: Float32Array): Float32Array {
  const effect = makeEffect(spec, context());
  const l = carrier.slice(), r = carrier.slice();
  for (let at = 0; at < n; at += 500) {
    const k = Math.min(500, n - at);
    effect.process(l.subarray(at, at + k), r.subarray(at, at + k), k, undefined, [modulator.subarray(at, at + k), modulator.subarray(at, at + k)]);
  }
  return l;
}

/** dB of the power in each of the vocoder's bands (through its own band-passes), over the last second. */
function bandsDb(x: Float32Array, count: number, low = 100, high = 8000): number[] {
  const r = (high / low) ** (1 / count);
  return Array.from({ length: count }, (_, k) => {
    const [a, b] = butterworthBand(RATE, low * r ** k, low * r ** (k + 1));
    const fa = new Biquad(a), fb = new Biquad(b);
    let sum = 0;
    for (let i = 0; i < x.length; i++) {
      const y = fb.tick(fa.tick(x[i]!));
      if (i >= RATE) sum += y * y;
    }
    return 10 * Math.log10(sum + 1e-30);
  });
}

/** How far the output's band levels are from the modulator's, once their mean difference is taken out: the RMS of
 *  the remaining differences in dB, over the bands from `first` on. */
function spread(out: number[], mod: number[], first = 0): number {
  const kept = mod.map((m, k) => out[k]! - m).slice(first);
  const mean = kept.reduce((s, d) => s + d, 0) / kept.length;
  return Math.sqrt(kept.reduce((s, d) => s + (d - mean) ** 2, 0) / kept.length);
}

test("with a flat carrier, each band of the output is at the modulator's level in that band", (t) => {
  const modulator = formants();
  for (const bands of [16, 32]) {
    const out = vocode({ kind: "vocoder", bands }, noise(seconds, 0.3, 9), modulator);
    const s = spread(bandsDb(out, bands), bandsDb(modulator, bands));
    t.diagnostic(`${bands} bands: ${s.toFixed(2)} dB RMS from the modulator's band levels`);
    assert.ok(s < 2, `${bands} bands: ${s.toFixed(2)} dB from the modulator's band levels`);
  }
});

test("flatten makes a bright carrier follow the modulator too; without it the carrier's slope is in the output", (t) => {
  const modulator = formants();
  const carrier = saw(110);
  const flat = vocode({ kind: "vocoder", bands: 16 }, carrier, modulator);
  const classic = vocode({ kind: "vocoder", bands: 16, flatten: false }, carrier, modulator);
  const mod = bandsDb(modulator, 16);
  // From 400 Hz up: under it a band of a 110 Hz saw may hold no harmonic, and has nothing to play.
  const sFlat = spread(bandsDb(flat, 16), mod, 6);
  const sClassic = spread(bandsDb(classic, 16), mod, 6);
  t.diagnostic(`a 110 Hz saw from 400 Hz: ${sFlat.toFixed(2)} dB flattened, ${sClassic.toFixed(2)} dB without`);
  assert.ok(sFlat < 2.5, `flattened: ${sFlat.toFixed(2)} dB`);
  assert.ok(sClassic > 1.5 * sFlat, `classic: ${sClassic.toFixed(2)} dB, flattened ${sFlat.toFixed(2)} (the saw's 6 dB an octave)`);
});

test("silence in the modulator is silence out, and the output follows the modulator's level in time", () => {
  const modulator = formants();
  // The modulator speaks for the first second only.
  modulator.fill(0, RATE);
  const out = vocode({ kind: "vocoder" }, noise(seconds, 0.3, 9), modulator);
  let late = 0;
  for (let i = Math.round(1.5 * RATE); i < n; i++) late = Math.max(late, Math.abs(out[i]!));
  assert.ok(late < 1e-4, `${late} after the modulator stopped`);
});
