// The room and the master chain inside a render: a performance with a `room` and a `master`, through `render` and
// `createRenderer`, measured on the PCM that comes out.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/mix.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pcm, Performance } from "../performance";
import { createRenderer, render } from "../render";
import "../instruments/index";
import { measureLoudness, SPEED_OF_SOUND } from "./index";
import { RATE, db, decayTime, octave, peak, rms, same } from "./test-signals";

const click: Pcm = { sampleRate: RATE, channels: [Float32Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0))] };
const media = { click };
const room = { size: [8, 10, 3], rt60: { low: 0.8, mid: 0.6, high: 0.4 } } as const;

const song: Performance = {
  duration: 2,
  seed: 3,
  room,
  parts: [
    { id: "guitar", instrument: { kind: "string", decay: 2 }, notes: [0, 0.5, 1, 1.5].map((t, i) => ({ t, dur: 0.4, pitch: 52 + i * 3, vel: 0.7 })), place: { azimuth: -40, distance: 2 } },
    { id: "cello", instrument: { kind: "string", excitation: "bow" }, notes: [{ t: 0.2, dur: 1.5, pitch: 45, vel: 0.6 }], place: { azimuth: 35, distance: 4, width: 20 }, gainDb: 3 },
    { id: "dry", instrument: { kind: "string" }, notes: [{ t: 1, dur: 0.3, pitch: 64, vel: 0.5 }], pan: 0.3 },
  ],
};

test("a click placed at +60° and 3 m: the right ear first, at the path's time, and the room rings after it at its RT60", () => {
  const out = render({ duration: 0.1, room, parts: [{ id: "a", clips: [{ t: 0, src: "click" }], place: { azimuth: 60, distance: 3 } }] }, { media });
  const [left, right] = out.channels as [Float32Array, Float32Array];
  const first = (x: Float32Array) => x.findIndex((v) => Math.abs(v) > 0.05);
  const path = Math.round((3 / SPEED_OF_SOUND) * RATE);
  assert.ok(Math.abs(first(right) - path) <= 1, `the right ear at frame ${first(right)}, the path is ${path}`);
  assert.ok(first(left) - first(right) >= 20 && first(left) - first(right) <= 31, `the left ear is ${first(left) - first(right)} frames later`);
  assert.ok(peak(right, 0, path + 60) > 1.5 * peak(left, 0, path + 60), "the right ear is louder");
  // The render did not stop at the performance's 0.1 s: it lasts as long as the room sounds.
  assert.ok(left.length > 0.6 * RATE, `${(left.length / RATE).toFixed(2)} s`);
  const got = decayTime(octave(left.subarray(4800), 1000), octave(right.subarray(4800), 1000));
  assert.ok(Math.abs(got / 0.6 - 1) < 0.15, `the tail decays in ${got.toFixed(2)} s at 1 kHz, the room's RT60 is 0.6 s`);
});

test("a part with no place in a room keeps its pan and feeds no late field", () => {
  const out = render({ duration: 0.1, room, parts: [{ id: "a", clips: [{ t: 0, src: "click" }], pan: 1 }] }, { media });
  assert.equal(out.channels[0]!.length, 0.1 * RATE);
  assert.ok(peak(out.channels[0]!) < 1e-12);
  assert.ok(Math.abs(out.channels[1]![0]! - Math.SQRT2) < 1e-6);
  assert.equal(rms(out.channels[1]!, 1, 4800), 0);
});

test("with a room, a span is still the same samples as that span of the whole, at any block size", () => {
  const whole = render(song);
  const span = render(song, { from: 0.7, to: 1.9 });
  const a = Math.round(0.7 * RATE);
  for (const c of [0, 1]) assert.ok(same(span.channels[c]!, whole.channels[c]!.subarray(a, a + span.channels[c]!.length)), `channel ${c}`);
  const renderer = createRenderer(song);
  const left = new Float32Array(RATE);
  const right = new Float32Array(RATE);
  for (let at = 0, size = 1; at < RATE; at += size, size = (size * 7) % 501 || 1) {
    const n = Math.min(size, RATE - at);
    renderer.process(left.subarray(at, at + n), right.subarray(at, at + n), n);
  }
  assert.ok(same(left, whole.channels[0]!.subarray(0, RATE)) && same(right, whole.channels[1]!.subarray(0, RATE)));
  const again = render(song);
  assert.ok(same(again.channels[0]!, whole.channels[0]!) && same(again.channels[1]!, whole.channels[1]!));
});

test("a far part is wetter than a near one in the mix", () => {
  // The same clicks at 1 m and at 8 m: the level after the direct sound against the direct sound.
  const wet = (distance: number) => {
    const out = render({ duration: 0.05, room, parts: [{ id: "a", clips: [{ t: 0, src: "click" }], place: { azimuth: 0, distance } }] }, { media });
    const x = out.channels[0]!;
    const arrival = Math.round((distance / SPEED_OF_SOUND) * RATE);
    return db(rms(x, arrival + 2400, arrival + 12000) / peak(x, 0, arrival + 30));
  };
  assert.ok(wet(8) - wet(1) > 15, `1 m: ${wet(1).toFixed(1)} dB, 8 m: ${wet(8).toFixed(1)} dB`);
});

test("a performance with a master lands on its loudness under its ceiling, and reports what the meter reads", () => {
  const plain = render(song);
  assert.equal(plain.notes, undefined);
  assert.deepEqual([plain.lufs, plain.truePeakDb], [measureLoudness(plain).lufs, measureLoudness(plain).truePeakDb]);
  const out = render({ ...song, master: { targetLufs: -16, ceilingDb: -1 } });
  const measured = measureLoudness(out);
  assert.ok(Math.abs(measured.lufs + 16) <= 0.2, `${measured.lufs.toFixed(2)} LUFS from a mix at ${plain.lufs.toFixed(2)}`);
  assert.ok(measured.truePeakDb <= -1 + 1e-6, `${measured.truePeakDb.toFixed(2)} dBTP`);
  assert.deepEqual([out.lufs, out.truePeakDb], [measured.lufs, measured.truePeakDb]);
  assert.ok(Array.isArray(out.notes));
  // The master's own effects are the registered kinds, and stems stay as they were before the master.
  const limited = render({ ...song, master: { effects: [{ kind: "limiter", ceilingDb: -12 }], ceilingDb: -6 } }, { stems: true });
  assert.ok(limited.truePeakDb <= -12 + 0.01, `${limited.truePeakDb.toFixed(2)} dBTP`);
  assert.ok(same(limited.stems!.guitar!.channels[0]!, render(song, { stems: true }).stems!.guitar!.channels[0]!));
  // A target a plucked mix cannot reach without hard limiting is said, not hidden.
  const loud = render({ ...song, master: { targetLufs: -6 } });
  assert.ok(loud.notes!.some((note) => /the limiter takes off up to/.test(note)), JSON.stringify(loud.notes));
});
