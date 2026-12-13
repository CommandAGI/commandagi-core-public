import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK, createRenderer, render } from "./render";
import type { Pcm, Performance } from "./performance";
import { registerEffect } from "./registry";
import "./instruments/index";
import { cents, peakNear, rms, same, spectrum } from "./instruments/measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);

// Two effects of the test's own: the renderer names no kind, so any registered effect shows what it does with one.
registerEffect("test.gain", (spec) => ({
  process(left, right, frames) {
    for (let i = 0; i < frames; i++) {
      left[i] = left[i]! * (spec.gain as number);
      right[i] = right[i]! * (spec.gain as number);
    }
  },
}));
registerEffect("test.late", (spec) => {
  const frames = spec.frames as number;
  const held = [new Float32Array(frames), new Float32Array(frames)];
  let index = 0;
  return {
    latency: frames,
    process(left, right, count) {
      for (let i = 0; i < count; i++) {
        const l = held[0]![index]!, r = held[1]![index]!;
        held[0]![index] = left[i]!;
        held[1]![index] = right[i]!;
        left[i] = l;
        right[i] = r;
        index = (index + 1) % frames;
      }
    },
  };
});

const sine = (hz: number, seconds: number, rate: number, amp = 1): Pcm => {
  const channel = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < channel.length; i++) channel[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate);
  return { sampleRate: rate, channels: [channel] };
};

const song: Performance = {
  duration: 2,
  seed: 3,
  parts: [
    { id: "guitar", instrument: { kind: "string", decay: 2 }, notes: [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5].map((t, i) => ({ t: t + 0.013, dur: 0.3, pitch: 52 + ((i * 5) % 12), vel: 0.5 + 0.06 * i })), pan: -0.4, sends: [{ bus: "echo", gainDb: -6 }] },
    { id: "cello", instrument: { kind: "string", excitation: "bow" }, notes: [{ t: 0.1, dur: 0.8, pitch: 48, vel: 0.6 }, { t: 0.9, dur: 0.9, pitch: 50, vel: 0.7, articulation: "legato" }], gainDb: -3, pan: 0.5, out: "strings" },
    { id: "piano", instrument: { kind: "string", excitation: "strike", strings: "piano", inharmonicity: 0.0004 }, notes: [{ t: 0.4, dur: 0.5, pitch: 60, vel: 0.8 }, { t: 0.4, dur: 0.5, pitch: 67, vel: 0.6 }], controls: { sustain: [[0, 1], [1.5, 1], [1.51, 0]] } },
  ],
  buses: [
    { id: "strings", effects: [{ kind: "test.gain", gain: 0.8 }], sends: [{ bus: "echo", gainDb: -12 }] },
    { id: "echo", effects: [{ kind: "test.gain", gain: 0.5 }] },
  ],
};

test("a span of the render is the same samples as that span cut from the whole render", () => {
  const whole = render(song, { stems: true });
  for (const [from, to] of [[0.5, 1.1], [1.237, 1.9], [0, 0.3]] as const) {
    const span = render(song, { from, to, stems: true });
    assert.equal(span.channels[0]!.length, at(to) - at(from));
    for (let c = 0; c < 2; c++) same(span.channels[c], whole.channels[c]!.slice(at(from), at(to)), `span ${from}..${to}, channel ${c}`);
    same(span.stems!.cello!.channels[0], whole.stems!.cello!.channels[0]!.slice(at(from), at(to)), "the cello's stem");
  }
  const tail = render(song, { from: 1.5 });
  same(tail.channels[0], whole.channels[0]!.slice(at(1.5)), "from 1.5 s to the end");
  assert.ok(rms(whole.channels[0]!, at(0.5), at(1.1)) > 0.01, "the span holds sound");
});

test("the same performance renders to the same samples, whatever block size pulls it", () => {
  const whole = render(song);
  same(render(song).channels[0], whole.channels[0]);
  same(render(song).channels[1], whole.channels[1]);
  const renderer = createRenderer(song);
  const left = new Float32Array(at(1)), right = new Float32Array(at(1));
  let done = 0;
  for (const size of [1, 7, 128, 300, 1024, 4096]) {
    while (done + size <= left.length && (size > 7 || done < 2000)) {
      renderer.process(left.subarray(done, done + size), right.subarray(done, done + size), size);
      done += size;
    }
  }
  assert.ok(done > at(0.9));
  assert.equal(renderer.frame, done);
  same(left.slice(0, done), whole.channels[0]!.slice(0, done));
  same(right.slice(0, done), whole.channels[1]!.slice(0, done));
});

test("a note starts at its exact sample, not at a block's edge", () => {
  for (const t of [0, 0.01, 0.123456]) {
    const x = render({ duration: 0.3, parts: [{ id: "a", instrument: { kind: "string", noise: 0 }, notes: [{ t, dur: 0.1, pitch: 60, vel: 1 }] }] }).channels[0]!;
    const first = x.findIndex((v) => v !== 0);
    assert.equal(first, Math.round(t * fs));
    assert.equal(first % BLOCK === 0, t === 0);
  }
});

test("the render lasts until the tails end: a ringing string outlives the performance's duration", () => {
  const out = render({ duration: 0.5, parts: [{ id: "harp", instrument: { kind: "string", decay: 3, damped: false }, notes: [{ t: 0, dur: 0.2, pitch: 60, vel: 0.8 }] }] });
  const seconds = out.channels[0]!.length / fs;
  assert.ok(seconds > 2 && seconds < 12, `rendered ${seconds.toFixed(2)} s`);
  assert.ok(Math.abs(out.channels[0]![out.channels[0]!.length - 1]!) < 1e-4);
});

test("stems are the parts after their effects, and with no buses and unit faders they sum to the mix", () => {
  const plain: Performance = { ...song, buses: [], parts: song.parts.map((part) => ({ ...part, sends: undefined, out: undefined, pan: 0, gainDb: 0, effects: [{ kind: "test.gain", gain: 0.5 }] })) };
  const out = render(plain, { stems: true });
  const sum = new Float32Array(out.channels[0]!.length);
  for (const id of ["guitar", "cello", "piano"]) for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + out.stems![id]!.channels[0]![i]!;
  let worst = 0;
  for (let i = 0; i < sum.length; i++) worst = Math.max(worst, Math.abs(sum[i]! - out.channels[0]![i]!));
  assert.ok(worst < 1e-6, `largest difference ${worst}`);
  const without = render({ ...plain, parts: plain.parts.map((part) => ({ ...part, effects: [] })) }, { stems: true });
  assert.ok(Math.abs(rms(out.stems!.guitar!.channels[0]!) / rms(without.stems!.guitar!.channels[0]!) - 0.5) < 1e-6, "the stem is after the part's effect");
});

test("a pan is equal power, a fader is its decibels, a mute is silence", () => {
  const part = { id: "a", instrument: { kind: "string" }, notes: [{ t: 0, dur: 0.5, pitch: 57, vel: 0.8 }] };
  const centre = render({ duration: 0.6, parts: [part] });
  const level = rms(centre.channels[0]!);
  same(centre.channels[0], centre.channels[1]);
  const right = render({ duration: 0.6, parts: [{ ...part, pan: 1 }] });
  assert.ok(rms(right.channels[0]!) < 1e-7 && Math.abs(rms(right.channels[1]!) / level - Math.SQRT2) < 1e-4);
  const half = render({ duration: 0.6, parts: [{ ...part, pan: 0.5 }] });
  const power = (rms(half.channels[0]!) ** 2 + rms(half.channels[1]!) ** 2) / (2 * level ** 2);
  assert.ok(Math.abs(power - 1) < 1e-4, `power at half right ${power}`);
  assert.ok(Math.abs(rms(render({ duration: 0.6, parts: [{ ...part, gainDb: -6 }] }).channels[0]!) / level - 10 ** (-6 / 20)) < 1e-5);
  assert.equal(rms(render({ duration: 0.6, parts: [{ ...part, mute: true }] }).channels[0]!), 0);
});

test("a send reaches its bus through the bus's effects, and a bus feeds a bus", () => {
  const part = { id: "a", instrument: { kind: "string" }, notes: [{ t: 0, dur: 0.5, pitch: 57, vel: 0.8 }] };
  const dry = rms(render({ duration: 0.6, parts: [part] }).channels[0]!);
  const sent = render({ duration: 0.6, parts: [{ ...part, sends: [{ bus: "b", gainDb: 0 }] }], buses: [{ id: "b", effects: [{ kind: "test.gain", gain: 0.5 }] }] });
  assert.ok(Math.abs(rms(sent.channels[0]!) / dry - 1.5) < 1e-5);
  const through = render({
    duration: 0.6,
    parts: [{ ...part, out: "first" }],
    buses: [{ id: "second", gainDb: -6 }, { id: "first", effects: [{ kind: "test.gain", gain: 0.5 }], out: "second" }],
  });
  assert.ok(Math.abs(rms(through.channels[0]!) / dry - 0.5 * 10 ** (-6 / 20)) < 1e-5, "the buses run in the order they feed, not the order they are declared");
});

test("a cycle of buses is refused by the names in it, and so is a bus that does not exist", () => {
  const part = { id: "a", instrument: { kind: "string" }, notes: [] };
  assert.throws(() => render({ duration: 1, parts: [part], buses: [{ id: "x", out: "y" }, { id: "y", sends: [{ bus: "z", gainDb: 0 }] }, { id: "z", out: "x" }] }), /cycle: x → y → z → x/);
  assert.throws(() => render({ duration: 1, parts: [part], buses: [{ id: "x", out: "x" }] }), /cycle: x → x/);
  assert.throws(() => render({ duration: 1, parts: [{ ...part, out: "nowhere" }] }), /part "a" feeds the bus "nowhere"/);
  assert.throws(() => render({ duration: 1, parts: [{ ...part, instrument: { kind: "kazoo" } }] }), /no instrument kind "kazoo"/);
  assert.throws(() => render({ duration: 1, parts: [{ id: "c", clips: [{ t: 0, src: "missing" }] }] }), /clip "missing"/);
});

test("a clip recorded at 44.1 kHz plays at its pitch and level in a 48 kHz render, from its offset, with its fades", () => {
  const media = { tone: sine(1000, 1, 44100, 0.5) };
  const out = render({ duration: 1.5, parts: [{ id: "tape", clips: [{ t: 0.25, src: "tone", offset: 0.1, dur: 0.6, gainDb: -6, fadeIn: 0.05, fadeOut: 0.1 }] }] }, { media });
  const x = out.channels[0]!;
  assert.equal(x.length, at(1.5));
  assert.equal(rms(x, 0, at(0.25)), 0);
  assert.equal(rms(x, at(0.85) + 1), 0);
  const peak = peakNear(spectrum(x, at(0.4), 8192, 4), fs, 1000, 50);
  assert.ok(Math.abs(cents(peak.hz, 1000)) < 0.5, `${peak.hz} Hz`);
  assert.ok(Math.abs(peak.amp / (0.5 * 10 ** (-6 / 20)) - 1) < 0.002, `amplitude ${peak.amp}`);
  assert.ok(rms(x, at(0.25), at(0.26)) < 0.2 * rms(x, at(0.4), at(0.5)), "it fades in");
  assert.ok(rms(x, at(0.84), at(0.85)) < 0.2 * rms(x, at(0.4), at(0.5)), "it fades out");
  // The phase is the source's own at the offset: the resampling moves nothing in time.
  const expected = 0.5 * 10 ** (-6 / 20) * Math.sin(2 * Math.PI * 1000 * (0.1 + 0.2));
  assert.ok(Math.abs(x[at(0.45)]! - expected) < 2e-3, `sample ${x[at(0.45)]} against ${expected}`);
});

test("a 22 kHz tone in a 96 kHz clip stays; a 30 kHz tone does not fold into a 48 kHz render", () => {
  const media = { high: sine(30000, 0.5, 96000, 0.5), kept: sine(10000, 0.5, 96000, 0.5) };
  const folded = render({ duration: 0.5, parts: [{ id: "a", clips: [{ t: 0, src: "high" }] }] }, { media });
  assert.ok(rms(folded.channels[0]!, at(0.1), at(0.4)) < 0.5 * 10 ** (-80 / 20), `residue ${rms(folded.channels[0]!, at(0.1), at(0.4))}`);
  const kept = render({ duration: 0.5, parts: [{ id: "a", clips: [{ t: 0, src: "kept" }] }] }, { media });
  assert.ok(Math.abs(rms(kept.channels[0]!, at(0.1), at(0.4)) / (0.5 * Math.SQRT1_2) - 1) < 1e-3);
});

test("an effect's latency is taken out: the part beside it stays in time, and the result starts at the music's start", () => {
  const media = { click: { sampleRate: fs, channels: [Float32Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0))] } };
  const late = render({ duration: 0.1, parts: [{ id: "a", clips: [{ t: 0.01, src: "click" }], effects: [{ kind: "test.late", frames: 300 }] }, { id: "b", clips: [{ t: 0.02, src: "click" }] }] }, { media, stems: true });
  assert.equal(late.channels[0]!.findIndex((v) => v !== 0), at(0.01));
  assert.equal(late.stems!.b!.channels[0]!.findIndex((v) => v !== 0), at(0.02));
  assert.equal(late.channels[0]!.length, at(0.1));
});

test("the loudness of a full-scale 1 kHz sine in both channels is 0 LUFS, and 20 dB less reads 20 less", () => {
  for (const [amp, lufs] of [[1, 0], [0.1, -20]] as const) {
    const out = render({ duration: 3, parts: [{ id: "a", clips: [{ t: 0, src: "tone" }] }] }, { media: { tone: sine(1000, 3, fs, amp) } });
    assert.ok(Math.abs(out.lufs - lufs) < 0.1, `${out.lufs} LUFS`);
    assert.ok(Math.abs(out.truePeakDb - 20 * Math.log10(amp)) < 0.1, `${out.truePeakDb} dBTP`);
  }
});
