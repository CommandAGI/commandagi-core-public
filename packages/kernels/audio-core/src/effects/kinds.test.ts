// What holds for every effect kind: the same input gives the same samples whatever the block size, no input makes
// a NaN, and after the tail an effect reports it is silent.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/kinds.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffectSpec } from "../performance";
import { effectKinds, makeEffect, prng, type KernelContext } from "../registry";
import "./index";
import { RATE, db, finite, noise, peak, rms, run, same } from "./test-signals";

const response = Float32Array.from({ length: 3000 }, (_, i) => Math.sin(i * 12.9898) * Math.exp(-i / 400));
const ctx = (): KernelContext => ({ sampleRate: RATE, tuningHz: 440, media: { ir: { sampleRate: RATE, channels: [response] } }, random: prng(9) });

// Each kind with its defaults, and with settings that use its other paths.
const SPECS: Record<string, EffectSpec[]> = {
  chorus: [{ kind: "chorus" }, { kind: "chorus", voices: 6, spread: 0.3 }],
  compressor: [{ kind: "compressor" }, { kind: "compressor", detector: "rms", lookahead: 0.005, sidechainHz: 120, mix: 0.5, programRelease: 1 }],
  convolve: [{ kind: "convolve", src: "ir" }, { kind: "convolve", src: "ir", mix: 0.4, from: 0.01, length: 0.02 }],
  deesser: [{ kind: "deesser" }, { kind: "deesser", wide: true, thresholdDb: -50 }],
  duck: [{ kind: "duck" }, { kind: "duck", amountDb: 30, attack: 0, hold: 0, release: 0.01, thresholdDb: -60 }],
  delay: [{ kind: "delay" }, { kind: "delay", time: 0.05, timeRight: 0.07, pingPong: true, feedback: 0.6 }],
  eq: [{ kind: "eq", bands: [{ type: "lowCut", hz: 80, slope: 18 }, { type: "bell", hz: 2500, gainDb: 4 }, { type: "highShelf", hz: 8000, gainDb: -3 }] }, { kind: "eq", phase: "linear", taps: 1024, bands: [{ type: "bell", hz: 1000, gainDb: 6 }] }],
  exciter: [{ kind: "exciter" }, { kind: "exciter", oversample: 2, amount: 1 }],
  filter: [{ kind: "filter" }, { kind: "filter", mode: "bandpass", q: 6, hzCurve: [[0, 200], [0.4, 5000]] }],
  flanger: [{ kind: "flanger" }, { kind: "flanger", feedback: -0.9, rate: 2 }],
  gain: [{ kind: "gain", gainDb: -3 }, { kind: "gain", gainCurve: [[0, -12], [0.3, 0]] }],
  gate: [{ kind: "gate" }, { kind: "gate", thresholdDb: -12, lookahead: 0.002, sidechainHz: 200 }],
  limiter: [{ kind: "limiter" }, { kind: "limiter", ceilingDb: -12, lookahead: 0.001, release: 0.02 }],
  multiband: [{ kind: "multiband" }, { kind: "multiband", crossovers: [100, 800, 5000], bands: [{ ratio: 8, thresholdDb: -40 }, {}, { detector: "rms" }, { ratio: 1 }] }],
  pan: [{ kind: "pan", pan: 0.3 }, { kind: "pan", panCurve: [[0, -1], [0.5, 1]] }],
  phaser: [{ kind: "phaser" }, { kind: "phaser", stages: 12, feedback: 0.9 }],
  reverb: [{ kind: "reverb", preset: "room" }, { kind: "reverb", preset: "plate", rt60: 0.4, modDepth: 0 }],
  saturate: [{ kind: "saturate" }, { kind: "saturate", curve: "tube", driveDb: 24, oversample: 2, mix: 0.5 }],
  transient: [{ kind: "transient", attackDb: 6 }, { kind: "transient", sustainDb: -12 }],
  tremolo: [{ kind: "tremolo" }, { kind: "tremolo", shape: "square", stereoPhase: 180 }],
  vibrato: [{ kind: "vibrato" }, { kind: "vibrato", depthCents: 100, rate: 8 }],
  vocoder: [{ kind: "vocoder" }, { kind: "vocoder", bands: 32, lowHz: 60, highHz: 12000, flatten: false, attack: 0, release: 0.2, mix: 0.6 }],
  width: [{ kind: "width", width: 1.5 }, { kind: "width", monoBelowHz: 150, sideDb: 3 }, { kind: "width", bands: [{ hz: 150, width: 0 }, { hz: 4000, width: 1.5 }], width: 2 }],
  pitchShift: [{ kind: "pitchShift" }, { kind: "pitchShift", semitones: -12, cents: 30, formant: true, mix: 0.5 }, { kind: "pitchShift", mode: "psola", semitones: 5 }],
  harmonizer: [{ kind: "harmonizer" }, { kind: "harmonizer", voices: [3, 5, -4], key: "A", scale: "minor", mix: 1 }],
  autotune: [{ kind: "autotune" }, { kind: "autotune", speed: 0, humanize: 0.5, scale: "major", key: "D" }],
  shimmer: [{ kind: "shimmer" }, { kind: "shimmer", shift: -12, amount: 0.9, rt60: 1, highHz: 3000, mix: 1 }],
  bitcrush: [{ kind: "bitcrush" }, { kind: "bitcrush", bits: 3, rateHz: 4000, mix: 0.5 }],
  ringMod: [{ kind: "ringMod" }, { kind: "ringMod", hz: 30, sweepHz: 20, sweepRate: 2, mix: 0.5 }],
  frequencyShift: [{ kind: "frequencyShift" }, { kind: "frequencyShift", hz: -350, mix: 0.5 }],
  waveshape: [{ kind: "waveshape" }, { kind: "waveshape", curve: [[-1, -1], [-0.2, 0.1], [0.5, 0.6], [1, 0.7]], driveDb: 12, oversample: 1, mix: 0.7 }],
  tapeStop: [{ kind: "tapeStop", at: 0.1 }, { kind: "tapeStop", at: 0.05, time: 0.1, shape: 3, hold: 0.05, spinUp: 0.1 }],
  stutter: [{ kind: "stutter" }, { kind: "stutter", every: 0.5, length: 0.125, repeats: 3, gate: 0.5 }],
  // The default reverse is silent for its first span (one beat): the check of its tail needs sound before 0.3 s.
  reverse: [{ kind: "reverse", length: 0.125 }, { kind: "reverse", length: 0.25, fade: 0.02, mix: 0.5 }],
  lofi: [{ kind: "lofi" }, { kind: "lofi", wow: 60, flutter: 20, noiseDb: -12, lowHz: 400, highHz: 2500, mix: 0.6 }],
  granular: [{ kind: "granular" }, { kind: "granular", grainSize: 0.02, density: 80, pitch: 7, pitchSpread: 3, feedback: 0.6, spread: 1, mix: 1 }],
  spectralFreeze: [{ kind: "spectralFreeze" }, { kind: "spectralFreeze", at: 0.1, length: 0.3, fade: 0.01, mix: 0.6 }],
  haas: [{ kind: "haas" }, { kind: "haas", time: 0.03, side: "left", mix: 0.6 }],
  autopan: [{ kind: "autopan" }, { kind: "autopan", beats: 0.5, depth: 0.6, shape: "square" }],
  rotary: [{ kind: "rotary" }, { kind: "rotary", speed: "fast", switchAt: 0.1, spread: 0.2, mix: 0.7 }],
  denoise: [{ kind: "denoise" }, { kind: "denoise", learnFrom: 0, learnTo: 0.1, amount: 4, floorDb: -40 }],
  declick: [{ kind: "declick" }, { kind: "declick", sensitivity: 1 }],
  dehum: [{ kind: "dehum" }, { kind: "dehum", hz: 60, harmonics: 20, width: 4 }],
  dcBlock: [{ kind: "dcBlock" }, { kind: "dcBlock", hz: 30 }],
  polarity: [{ kind: "polarity" }, { kind: "polarity", right: false }],
  loudnessMatch: [{ kind: "loudnessMatch" }, { kind: "loudnessMatch", target: -9, window: 0.4, smooth: 0.05 }],
  clipper: [{ kind: "clipper" }, { kind: "clipper", mode: "hard", ceilingDb: -6, driveDb: 12, oversample: 1 }],
  dynamicEq: [{ kind: "dynamicEq" }, { kind: "dynamicEq", bands: [{ type: "lowShelf", hz: 200, gainDb: 6 }, { hz: 3000, q: 4, thresholdDb: -50, ratio: 100 }] }],
  upwardCompressor: [{ kind: "upwardCompressor" }, { kind: "upwardCompressor", detector: "peak", maxGainDb: 30, ratio: 10 }],
  expander: [{ kind: "expander" }, { kind: "expander", detector: "peak", ratio: 10, rangeDb: 80 }],
  voiceIsolate: [{ kind: "voiceIsolate" }, { kind: "voiceIsolate", method: "melody", latency: "low", amount: 0.5 }],
  voiceRemove: [{ kind: "voiceRemove" }, { kind: "voiceRemove", method: "repet", percussion: false, history: 2, lowHz: 300, highHz: 4000 }],
};

const through = (spec: EffectSpec, left: Float32Array, right: Float32Array, block: number) => {
  const l = left.slice();
  const r = right.slice();
  run(makeEffect(spec, ctx()), l, r, block);
  return [l, r] as const;
};

test("every registered kind is in this test, and names its own kind", () => {
  assert.deepEqual(effectKinds().filter((kind) => !kind.startsWith("test.")), Object.keys(SPECS).sort());
  assert.throws(() => makeEffect({ kind: "wah" }, ctx()), /no effect kind "wah" \(kinds: autopan, autotune, bitcrush, chorus, /);
});

test("the same input gives bit-identical output twice, in blocks of 64 frames or of 1000", () => {
  const left = noise(0.6, 0.4, 31);
  const right = noise(0.6, 0.4, 32);
  for (const specs of Object.values(SPECS)) {
    for (const spec of specs) {
      const a = through(spec, left, right, 64);
      const b = through(spec, left, right, 1000);
      const c = through(spec, left, right, 1000);
      assert.ok(same(b[0], c[0]) && same(b[1], c[1]), `${JSON.stringify(spec)}: twice`);
      assert.ok(same(a[0], b[0]) && same(a[1], b[1]), `${JSON.stringify(spec)}: block size`);
    }
  }
});

test("no NaN and no runaway on silence, on full scale, on a DC step, and on a sound far over full scale", () => {
  const n = RATE / 2;
  const step = new Float32Array(n);
  step.fill(1, n / 3);
  const square = Float32Array.from({ length: n }, (_, i) => (i % 96 < 48 ? 1 : -1));
  const inputs: [string, Float32Array, number][] = [
    ["silence", new Float32Array(n), 0],
    ["full scale", new Float32Array(n).fill(1), 1],
    ["a DC step", step, 1],
    ["a full-scale square", square, 1],
    ["30 dB over full scale", noise(0.5, 31.6, 5), 31.6],
  ];
  for (const specs of Object.values(SPECS)) {
    for (const spec of specs) {
      for (const [name, input, size] of inputs) {
        const [l, r] = through(spec, input, Float32Array.from(input, (v) => -v), 500);
        assert.ok(finite(l, r), `${JSON.stringify(spec)} on ${name}`);
        // The loudest any setting here may make a sound: a resonant filter or a fed-back comb, 40 dB up.
        assert.ok(peak(l) <= size * 100 && peak(r) <= size * 100, `${JSON.stringify(spec)} on ${name}: peak ${peak(l)}`);
        if (size === 0) assert.ok(peak(l) === 0 && peak(r) === 0, `${JSON.stringify(spec)} makes sound from silence`);
      }
    }
  }
});

test("after its latency and the tail it reports, an effect is 60 dB under what it put out", () => {
  const sounding = Math.round(0.3 * RATE);
  for (const specs of Object.values(SPECS)) {
    for (const spec of specs) {
      const effect = makeEffect(spec, ctx());
      assert.ok(Number.isFinite(effect.tail) && effect.tail! >= 0 && Number.isInteger(effect.latency) && effect.latency! >= 0, `${JSON.stringify(spec)} reports a tail and a latency`);
      const after = sounding + effect.latency! + Math.ceil(effect.tail! * RATE);
      const left = new Float32Array(after + 4800);
      left.set(noise(0.3, 0.5, 41));
      const right = left.slice();
      run(effect, left, right, 512);
      const during = rms(left, effect.latency! + 2400, sounding);
      const then = Math.max(rms(left, after, after + 4800), rms(right, after, after + 4800));
      assert.ok(then === 0 || db(then / during) < -60, `${JSON.stringify(spec)}: ${db(then / during).toFixed(1)} dB after its tail of ${effect.tail!.toFixed(3)} s`);
    }
  }
});
