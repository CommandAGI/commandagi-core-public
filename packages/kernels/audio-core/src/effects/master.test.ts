// The limiter and the master chain, measured on what they put out. The limiter: the true peak of its output (read by
// the BS.1770 meter) never passes the ceiling, on signals whose peaks are between the samples; a signal under the
// ceiling passes as it was. The master: the result is within 0.2 LU of the loudness asked and under the ceiling,
// and it says so when the limiter had to work hard.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/master.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { prng } from "../registry";
import { createMaster, measureLoudness } from "./index";
import { Limiter } from "./limiter";
import { RATE, context, finite, noise, peak, run, same, sine } from "./test-signals";

const pcm = (left: Float32Array, right: Float32Array = left) => ({ sampleRate: RATE, channels: [left, right] });
const truePeak = (left: Float32Array, right: Float32Array = left) => measureLoudness(pcm(left, right)).truePeakDb;

/** Signals whose highest value is between two samples, and louder than the ceiling. */
function hardCases(): Record<string, Float32Array> {
  const seconds = 2;
  const n = seconds * RATE;
  const fade = (i: number) => Math.min(1, i / 480, (n - 1 - i) / 480);
  // A 12 kHz sine at 45°: its samples are 3 dB under its peaks.
  const between = Float32Array.from({ length: n }, (_, i) => 1.6 * fade(i) * Math.sin((2 * Math.PI * 12000 * i) / RATE + Math.PI / 4));
  // A clipped sine: the flat tops ring between the samples when a converter rebuilds them.
  const clipped = Float32Array.from({ length: n }, (_, i) => Math.max(-1, Math.min(1, 4 * Math.sin((2 * Math.PI * 5000.3 * i) / RATE))));
  // Single samples of alternating sign: the sharpest thing a file can hold.
  const clicks = new Float32Array(n);
  for (let i = 1000; i < n - 1000; i += 1777) {
    clicks[i] = 1;
    clicks[i + 1] = -1;
    clicks[i + 2] = 0.9;
  }
  const loudNoise = noise(seconds, 2, 3);
  // Music-like: a quiet bed with drum-like bursts 14 dB above it.
  const random = prng(11);
  const bursts = Float32Array.from({ length: n }, (_, i) => {
    const t = (i % 12000) / RATE;
    return 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE) + 1.5 * Math.exp(-t * 60) * (2 * random() - 1);
  });
  const sweep = Float32Array.from({ length: n }, (_, i) => 1.4 * fade(i) * Math.sin(2 * Math.PI * (20 * (i / RATE) + (11990 * (i / RATE) ** 2) / seconds)));
  return { between, clipped, clicks, loudNoise, bursts, sweep };
}

test("the limiter's output never passes the ceiling in true peak, and loud input comes out near the ceiling", () => {
  for (const ceilingDb of [-1, -0.1, -6]) {
    for (const [name, x] of Object.entries(hardCases())) {
      const left = x.slice();
      const right = Float32Array.from(x, (v, i) => (i % 2 ? v : -v * 0.8));
      const before = truePeak(left, right);
      run(new Limiter({ ceilingDb }, RATE), left, right);
      const after = truePeak(left, right);
      assert.ok(before > ceilingDb + 1, `${name} starts over the ceiling (${before.toFixed(2)} dBTP)`);
      assert.ok(after <= ceilingDb + 0.01, `${name} at ${ceilingDb}: ${after.toFixed(3)} dBTP passes the ceiling`);
      assert.ok(after > ceilingDb - 1.5, `${name} at ${ceilingDb}: ${after.toFixed(3)} dBTP is far under the ceiling`);
    }
  }
});

test("under the ceiling the limiter is a delay of its reported latency and nothing else", () => {
  const x = sine(440, 0.5, 0.5);
  const y = x.slice();
  const limiter = new Limiter({ ceilingDb: -1 }, RATE);
  run(limiter, y, y.slice());
  assert.equal(limiter.latency, 240 + 7);
  for (let i = limiter.latency; i < x.length; i++) assert.equal(y[i], x[i - limiter.latency]);
  assert.equal(limiter.maxReductionDb, 0);
});

test("the limiter's gain comes down before a peak and returns in its release time", () => {
  // One loud burst in a steady tone: the tone's level around the burst shows the gain.
  const n = RATE;
  const x = Float32Array.from({ length: n }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 1000 * i) / RATE) + (i >= 24000 && i < 24048 ? 2 : 0));
  const limiter = new Limiter({ ceilingDb: -1, release: 0.1 }, RATE);
  const y = x.slice();
  run(limiter, y, y.slice());
  const level = (at: number) => peak(y, at, at + 48) / 0.25;
  const burst = 24000 + limiter.latency;
  assert.ok(Math.abs(level(burst - 2400) - 1) < 0.01, "the tone is untouched 50 ms before the burst");
  assert.ok(level(burst - 100) < 0.75, "the gain is already coming down 2 ms before the burst");
  // 63% of the way back one release time after the burst ends (the averaging adds its 5 ms).
  const back = (level(burst + 48 + 4800 + 240) - 0.4) / (1 - 0.4);
  assert.ok(back > 0.5 && back < 0.8, `the gain is ${(back * 100).toFixed(0)}% back after one release time`);
});

/** A mix with a steady body and peaks: tones, noise and a beat. */
function mix(seconds: number, gain: number, crest = 1) {
  const random = prng(5);
  const n = seconds * RATE;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const beat = crest * Math.exp(-((i % 24000) / RATE) * 40) * Math.sin(2 * Math.PI * 60 * t);
    const body = 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 554 * t) + 0.1 * (2 * random() - 1);
    left[i] = gain * (body + beat);
    right[i] = gain * (0.9 * body + beat + 0.05 * Math.sin(2 * Math.PI * 3000 * t));
  }
  return pcm(left, right);
}

test("the master lands within 0.2 LU of its target and under its ceiling, from a quiet mix and from a loud one", () => {
  for (const [gain, target, ceilingDb] of [[0.05, -14, -1], [1.5, -14, -1], [0.3, -23, -2], [0.3, -9, -1]] as const) {
    const input = mix(8, gain);
    const out = createMaster({ targetLufs: target, ceilingDb }, context()).process(input);
    const measured = measureLoudness(out.pcm);
    assert.equal(out.lufs, measured.lufs);
    assert.equal(out.truePeakDb, measured.truePeakDb);
    assert.ok(Math.abs(measured.lufs - target) <= 0.2, `gain ${gain} to ${target}: ${measured.lufs.toFixed(2)} LUFS`);
    assert.ok(measured.truePeakDb <= ceilingDb + 1e-6, `gain ${gain} to ${target}: ${measured.truePeakDb.toFixed(3)} dBTP over ${ceilingDb}`);
    assert.equal(out.pcm.channels[0]!.length, input.channels[0]!.length);
  }
});

test("when the limiter must take off more than 3 dB to reach the target, the master says so", () => {
  const gentle = createMaster({ targetLufs: -16 }, context()).process(mix(6, 0.3));
  assert.deepEqual(gentle.notes, []);
  // The same body with a beat 20 dB above it, asked to be loud.
  const crushed = createMaster({ targetLufs: -10 }, context()).process(mix(6, 0.1, 6));
  assert.equal(crushed.notes.length, 1);
  assert.match(crushed.notes[0]!, /the limiter takes off up to \d+\.\d dB to hold -1 dBTP at -10 LUFS/);
  assert.ok(Math.abs(crushed.lufs + 10) <= 0.2, `${crushed.lufs.toFixed(2)} LUFS`);
  assert.ok(crushed.truePeakDb <= -1 + 1e-6);
});

test("with no target the mix keeps its level, and only peaks over the ceiling are held", () => {
  const input = mix(4, 0.3);
  const before = measureLoudness(input);
  const out = createMaster(undefined, context()).process(input);
  assert.ok(Math.abs(out.lufs - before.lufs) < 0.01);
  assert.ok(same(out.pcm.channels[0]!, input.channels[0]!), "under the ceiling the samples are the input's");
  const hot = createMaster({ ceilingDb: -3 }, context()).process(mix(4, 2));
  assert.ok(hot.truePeakDb <= -3 + 1e-6, `${hot.truePeakDb.toFixed(3)} dBTP`);
});

test("the master's own effects run first, in order, with their latency taken off", () => {
  const input = mix(4, 0.3);
  // A limiter far under the mix as an effect: it has 247 frames of latency, and it brings the level down.
  const out = createMaster({ effects: [{ kind: "limiter", ceilingDb: -20 }, { kind: "pan", pan: 1 }] }, context()).process(input);
  assert.equal(out.pcm.channels[0]!.length, input.channels[0]!.length);
  assert.ok(peak(out.pcm.channels[0]!) < 1e-12, "panned right: the left channel is silent");
  assert.ok(out.truePeakDb <= -20 + 3.02, "the right channel is the limited sound, 3 dB up by the pan");
  // A click at frame 1000 is still at frame 1000.
  const click = new Float32Array(RATE);
  click[1000] = 0.5;
  const kept = createMaster({ effects: [{ kind: "limiter", ceilingDb: -1 }] }, context()).process(pcm(click, click.slice()));
  assert.equal(kept.pcm.channels[0]!.indexOf(0.5), 1000);
  const bypassed = createMaster({ effects: [{ kind: "limiter", ceilingDb: -20, bypass: true }] }, context()).process(input);
  assert.ok(same(bypassed.pcm.channels[1]!, input.channels[1]!));
});

test("the same input masters to the same samples twice; silence, full scale and a DC step give no NaN", () => {
  const a = createMaster({ targetLufs: -14 }, context()).process(mix(3, 0.2));
  const b = createMaster({ targetLufs: -14 }, context()).process(mix(3, 0.2));
  assert.ok(same(a.pcm.channels[0]!, b.pcm.channels[0]!) && same(a.pcm.channels[1]!, b.pcm.channels[1]!));
  const silence = createMaster({ targetLufs: -14 }, context()).process(pcm(new Float32Array(RATE), new Float32Array(RATE)));
  assert.ok(finite(...silence.pcm.channels));
  assert.equal(silence.lufs, -Infinity);
  assert.match(silence.notes[0]!, /too quiet or too short to measure/);
  const full = createMaster({ targetLufs: -14 }, context()).process(pcm(new Float32Array(RATE).fill(1), new Float32Array(RATE).fill(-1)));
  assert.ok(finite(...full.pcm.channels) && full.truePeakDb <= -1 + 1e-6);
  const step = new Float32Array(RATE);
  step.fill(0.8, RATE / 2);
  const stepped = createMaster({ targetLufs: -14 }, context()).process(pcm(step, step.slice()));
  assert.ok(finite(...stepped.pcm.channels) && stepped.truePeakDb <= -1 + 1e-6);
  const one = createMaster({ targetLufs: -14 }, context()).process({ sampleRate: RATE, channels: [mix(3, 0.2).channels[0]!] });
  assert.equal(one.pcm.channels.length, 1);
});
