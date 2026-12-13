import { test } from "node:test";
import assert from "node:assert/strict";
import { istft, stft } from "../dsp/stft";
import { cqt, cqtBinHz } from "../dsp/cqt";
import { pitchToHz } from "../performance";
import { chroma, melSpectrogram, spectralFeatures, tuning } from "./spectra";
import { add, noise, pcmOf, silence, SR, tone } from "./signals";
import { db } from "./common";

test("stft: a sine reads its amplitude at its bin, and the inverse gives the sound back under -90 dB", () => {
  const x = silence(1);
  add(x, tone({ hz: (100 * SR) / 2048, dur: 1, amps: [1], gain: 0.5, attack: 0.001, release: 0.001 }), 0);
  add(x, noise(1, 3, { gain: 0.2 }), 0);
  const clean = stft(pcmOf(tone({ hz: (100 * SR) / 2048, dur: 1, amps: [1], gain: 0.5 })), { size: 2048 });
  assert.ok(Math.abs(clean.mag[40]![100]! - 0.5) < 1e-3);
  for (const [size, hop, window] of [[2048, 512, "hann"], [1024, 128, "blackman"], [1000, 250, "hamming"]] as const) {
    const back = istft(stft(pcmOf(x), { size, hop, window, phase: true })).channels[0]!;
    let worst = 0;
    for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(back[i]! - x[i]!));
    assert.ok(db(worst) < -90, `${size}/${hop} ${window}: ${db(worst).toFixed(1)} dB`);
  }
});

test("cqt: A1 to A7 each reads its amplitude within 0.5 dB at its own bin, 30 dB over the bins a semitone away and 55 dB over those a minor third away", () => {
  for (let octave = 1; octave <= 7; octave++) {
    const pitch = 21 + 12 * octave;
    const c = cqt(pcmOf(tone({ pitch, dur: 3, amps: [1], gain: 0.25 })), { binsPerOctave: 36 });
    assert.equal(c.bins, 288);
    const row = c.mag[Math.floor(c.mag.length / 2)]!;
    let best = 0;
    for (let k = 0; k < c.bins; k++) if (row[k]! > row[best]!) best = k;
    assert.ok(Math.abs(cqtBinHz(c, best) - pitchToHz(pitch)) < 0.01 * pitchToHz(pitch), `A${octave} at bin ${best}`);
    assert.ok(Math.abs(db(row[best]!) - db(0.25)) < 0.5, `A${octave} reads ${db(row[best]!).toFixed(2)} dB`);
    assert.ok(db(row[best]!) - db(Math.max(row[best - 3]!, row[best + 3]!)) > 30, `A${octave} leaks a semitone`);
    assert.ok(db(row[best]!) - db(Math.max(row[best - 9]!, row[best + 9]!)) > 55, `A${octave} leaks a minor third`);
  }
});

test("tuning: a chord 23 cents sharp, and one 31 cents flat, are found within 2 cents; chroma is then on the pitch classes", () => {
  for (const cents of [23, -31, 0]) {
    const x = silence(3);
    for (const p of [60, 64, 67]) add(x, tone({ pitch: p + cents / 100, dur: 3 }), 0);
    const t = tuning(pcmOf(x));
    assert.ok(Math.abs(t.cents - cents) < 2, `${cents}: ${t.cents.toFixed(2)}`);
    assert.ok(t.confidence > 0.9);
    const c = chroma(pcmOf(x));
    const frame = c.frames[Math.floor(c.frames.length / 2)]!;
    const order = [...frame].map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 3).map((e) => e[1]).sort((a, b) => a - b);
    assert.deepEqual(order, [0, 4, 7]);
  }
  assert.ok(tuning(pcmOf(noise(2, 1))).confidence < 0.1);
});

test("spectral features: a sine's centroid is its frequency, noise is flat, a tone is not; mel bands hold a sine's power", () => {
  const sine = spectralFeatures(pcmOf(tone({ hz: 1000, dur: 1, amps: [1] })));
  const mid = Math.floor(sine.centroid.length / 2);
  assert.ok(Math.abs(sine.centroid[mid]! - 1000) < 5);
  assert.ok(sine.spread[mid]! < 60);
  assert.ok(sine.flatness[mid]! < 0.01);
  const white = spectralFeatures(pcmOf(noise(1, 7)));
  assert.ok(white.flatness[mid]! > 0.4);
  assert.ok(Math.abs(white.centroid[mid]! - SR / 4) < 1500);
  assert.ok(Math.abs(white.rolloff[mid]! - 0.85 * (SR / 2)) < 1500);
  const mel = melSpectrogram(pcmOf(tone({ hz: 1000, dur: 1, amps: [1], gain: 0.5 })), { bands: 64 });
  const frame = mel.power[mid]!;
  let best = 0;
  for (let b = 0; b < 64; b++) if (frame[b]! > frame[best]!) best = b;
  assert.ok(Math.abs(mel.centres[best]! - 1000) < 80);
});
