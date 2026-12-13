// An effect that listens to another part or bus (`sidechain`): the key is that part's sound for the same frames,
// whatever order the parts are declared in, and a cycle of listening and feeding is refused by name. Measured on the
// rendered stems: a pad ducked by a kick, compressed by it, gated by it, and de-essed by a voice's highs.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/sidechain.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRenderer, render } from "./render";
import type { EffectSpec, Pcm, Performance } from "./performance";
import "./effects/index";

const fs = 48000;
const KICKS = [0.5, 1.0, 1.5];
const kickHit = 0.08;

// A pad: a steady 220 Hz tone at −12 dBFS. A kick: 60 Hz hits of 80 ms at full scale.
const pad = Float32Array.from({ length: 2 * fs }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 220 * i) / fs));
const kick = new Float32Array(2 * fs);
for (const t of KICKS) for (let i = 0; i < kickHit * fs; i++) kick[Math.round(t * fs) + i] = Math.sin((2 * Math.PI * 60 * i) / fs) * Math.exp(-i / (0.03 * fs));
const media: Record<string, Pcm> = { pad: { sampleRate: fs, channels: [pad] }, kick: { sampleRate: fs, channels: [kick] } };

/** The pad listens to the kick; the kick is declared after it, so the renderer must make it first. */
const song = (effects: EffectSpec[], kickMuted = false): Performance => ({
  duration: 2,
  parts: [
    { id: "pad", clips: [{ t: 0, src: "pad" }], effects },
    { id: "kick", clips: [{ t: 0, src: "kick" }], mute: kickMuted },
  ],
});

/** The pad's level (dB against the dry pad) over the 220 Hz period that starts at `t`. */
function levelDb(out: Pcm, t: number): number {
  const from = Math.round(t * fs), n = Math.round(fs / 220) * 2;
  let wet = 0, dry = 0;
  for (let i = from; i < from + n; i++) {
    wet += out.channels[0]![i]! ** 2;
    dry += pad[i]! ** 2;
  }
  return 10 * Math.log10(wet / dry);
}

const stem = (performance: Performance) => render(performance, { media, stems: true }).stems!.pad!;

test("a duck lowers the pad by the asked dB within one attack time of each kick, and comes back after hold and release", () => {
  const attack = 0.01, hold = 0.03, release = 0.1;
  const out = stem(song([{ kind: "duck", sidechain: "kick", amountDb: 9, attack, hold, release, thresholdDb: -30 }]));
  for (const t of KICKS) {
    assert.ok(Math.abs(levelDb(out, t - 0.05)) < 0.01, `untouched before the kick at ${t}: ${levelDb(out, t - 0.05).toFixed(3)} dB`);
    // The gain falls in a straight line in dB from the kick's first sample: at one attack time it is all the way down.
    const down = levelDb(out, t + attack + 0.001);
    assert.ok(Math.abs(down + 9) < 0.1, `−9 dB one attack after the kick at ${t}: ${down.toFixed(3)}`);
    // Halfway through the attack it is halfway down (in dB): the key is the kick's own block, not the one before.
    const at = Math.round((t + attack / 2) * fs);
    const half = 20 * Math.log10(Math.abs(out.channels[0]![at]! / pad[at]!));
    assert.ok(Math.abs(half + 4.5) < 0.2, `−4.5 dB half an attack after the kick at ${t}: ${half.toFixed(3)}`);
    // After the hit (80 ms), the hold and the release: back to 0 dB.
    assert.ok(Math.abs(levelDb(out, t + kickHit + hold + release + 0.02)) < 0.05, `back after the kick at ${t}`);
  }
});

test("a compressor keyed by the kick pumps the pad, which alone it would not touch", () => {
  const spec: EffectSpec = { kind: "compressor", thresholdDb: -30, ratio: 8, attack: 0.002, release: 0.08 };
  const alone = stem(song([spec]));
  const keyed = stem(song([{ ...spec, sidechain: "kick" }]));
  // The pad itself is at −12 dBFS peak, over the threshold: compressed alone, steadily.
  const steady = levelDb(alone, 0.3);
  assert.ok(steady < -10, `the pad alone is compressed: ${steady.toFixed(2)}`);
  // Keyed, the pad is untouched between kicks and pumps down on each (the kick is 30 dB over the threshold).
  assert.ok(Math.abs(levelDb(keyed, 0.4)) < 0.01, `between kicks: ${levelDb(keyed, 0.4).toFixed(3)}`);
  for (const t of KICKS) assert.ok(levelDb(keyed, t + 0.02) < -15, `on the kick at ${t}: ${levelDb(keyed, t + 0.02).toFixed(2)}`);
});

test("a gate keyed by the kick opens the pad only on the hits", () => {
  const out = stem(song([{ kind: "gate", sidechain: "kick", thresholdDb: -20, rangeDb: 80, attack: 0.0005, hold: 0.02, release: 0.02 }]));
  assert.ok(levelDb(out, 0.3) < -70, `closed between hits: ${levelDb(out, 0.3).toFixed(1)}`);
  for (const t of KICKS) assert.ok(Math.abs(levelDb(out, t + 0.02)) < 0.1, `open on the hit at ${t}: ${levelDb(out, t + 0.02).toFixed(2)}`);
});

test("a de-esser keyed by a voice's highs turns the pad's highs down while the voice hisses", () => {
  // The pad has highs of its own at 7 kHz (−20 dBFS, under the threshold); the voice hisses at 8 kHz for 0.3 s.
  const hiss = Float32Array.from({ length: 2 * fs }, (_, i) => (i > 0.8 * fs && i < 1.1 * fs ? 0.5 * Math.sin((2 * Math.PI * 8000 * i) / fs) : 0));
  const highs = Float32Array.from({ length: 2 * fs }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 7000 * i) / fs));
  const local = { ...media, hiss: { sampleRate: fs, channels: [hiss] }, highs: { sampleRate: fs, channels: [highs] } };
  const performance: Performance = {
    duration: 2,
    parts: [
      { id: "verb", clips: [{ t: 0, src: "highs" }], effects: [{ kind: "deesser", sidechain: "voice", hz: 3000, thresholdDb: -20, ratio: 20, rangeDb: 12 }] },
      { id: "voice", clips: [{ t: 0, src: "hiss" }] },
    ],
  };
  const out = render(performance, { media: local, stems: true }).stems!.verb!.channels[0]!;
  const level = (t: number) => {
    let sum = 0, ref = 0;
    for (let i = Math.round(t * fs); i < Math.round((t + 0.05) * fs); i++) {
      sum += out[i]! ** 2;
      ref += highs[i]! ** 2;
    }
    return 10 * Math.log10(sum / ref);
  };
  assert.ok(Math.abs(level(0.5)) < 0.2, `untouched before the hiss: ${level(0.5).toFixed(2)}`);
  assert.ok(level(0.95) < -10, `down while the voice hisses: ${level(0.95).toFixed(2)}`);
});

test("a key from a bus: the pad ducks under the drums bus that the kick feeds", () => {
  const performance: Performance = {
    duration: 2,
    parts: [
      { id: "pad", clips: [{ t: 0, src: "pad" }], effects: [{ kind: "duck", sidechain: "drums", amountDb: 6 }] },
      { id: "kick", clips: [{ t: 0, src: "kick" }], out: "drums" },
    ],
    buses: [{ id: "drums", gainDb: -60 }],
  };
  const out = render(performance, { media, stems: true }).stems!.pad!;
  // The key is the bus before its fader: a bus turned down still keys.
  assert.ok(Math.abs(levelDb(out, 0.5 + 0.006) + 6) < 0.1, `${levelDb(out, 0.506).toFixed(3)}`);
});

test("a muted key is silence, and a performance without the sidechain's name is refused with the names it has", () => {
  const out = stem(song([{ kind: "duck", sidechain: "kick" }], true));
  assert.ok(Math.abs(levelDb(out, 0.52)) < 0.01);
  assert.throws(() => render(song([{ kind: "duck", sidechain: "kik" }]), { media }), /the part "pad" listens to "kik", which the performance does not have \(parts: pad, kick; buses: none\)/);
});

test("a cycle of listening and feeding is refused by name", () => {
  const twoWay: Performance = {
    duration: 1,
    parts: [
      { id: "pad", clips: [{ t: 0, src: "pad" }], effects: [{ kind: "duck", sidechain: "kick" }] },
      { id: "kick", clips: [{ t: 0, src: "kick" }], effects: [{ kind: "compressor", sidechain: "pad" }] },
    ],
  };
  assert.throws(() => render(twoWay, { media }), /the sidechains and the buses make a cycle: (pad → kick → pad|kick → pad → kick)/);
  const throughBus: Performance = {
    duration: 1,
    parts: [{ id: "pad", clips: [{ t: 0, src: "pad" }], out: "fx", effects: [{ kind: "duck", sidechain: "fx" }] }],
    buses: [{ id: "fx" }],
  };
  assert.throws(() => render(throughBus, { media }), /make a cycle: (pad → fx → pad|fx → pad → fx)/);
  assert.throws(() => render({ duration: 1, parts: [{ id: "pad", clips: [{ t: 0, src: "pad" }], effects: [{ kind: "duck", sidechain: "pad" }] }] }, { media }), /make a cycle: pad → pad/);
});

test("the block renderer gives the same samples in blocks of 37 frames, and a live change of a sidechain asks for a new renderer", () => {
  const performance = song([{ kind: "duck", sidechain: "kick", amountDb: 9 }]);
  const whole = render(performance, { media });
  const renderer = createRenderer(performance, { media });
  const left = new Float32Array(whole.channels[0]!.length);
  for (let at = 0; at < left.length; at += 37) {
    const n = Math.min(37, left.length - at);
    renderer.process(left.subarray(at, at + n), new Float32Array(n), n);
  }
  assert.ok(left.every((v, i) => v === whole.channels[0]![i]));
  assert.equal(renderer.update(song([{ kind: "duck", sidechain: "kick", amountDb: 3 }])), true, "a changed field is a live change");
  assert.equal(renderer.update(song([{ kind: "duck" }])), false, "a sidechain removed changes the order");
});
