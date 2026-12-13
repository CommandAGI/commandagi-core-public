// Freezing must not be heard: a song with a frozen part renders to the samples of the song with the part live.
import { test } from "node:test";
import assert from "node:assert/strict";
import { preset, render, type Performance } from "@commandagi/audio-core";
import { StemJob, chooseFrozen, partLoad, polyphony, renderStem, stemKey, withFrozen, type Frozen } from "./freeze";

const fs = 48000;

// The strings fall silent for a bar (the part sleeps and wakes), have an effect with a latency and one that moves by
// itself (the chorus), and feed a reverb; the bass goes through a bus that is late too.
const song: Performance = {
  duration: 4,
  seed: 21,
  parts: [
    { id: "strings", instrument: preset("violin"), notes: [0, 0.5, 3, 3.5].flatMap((t) => [55, 62, 67].map((pitch) => ({ t: t + 0.02, dur: 0.45, pitch, vel: 0.6 }))), effects: [{ kind: "compressor", lookahead: 0.002 }, { kind: "chorus" }], gainDb: -4, pan: -0.3, sends: [{ bus: "hall", gainDb: -10 }] },
    { id: "bass", instrument: preset("electricBass"), notes: [0, 0.5, 1, 1.5, 3].map((t) => ({ t, dur: 0.4, pitch: 31, vel: 0.8 })), out: "low" },
    { id: "kit", instrument: preset("drumKit"), notes: [36, 42, 38, 42, 36, 42, 38, 42].map((pitch, i) => ({ t: i * 0.25, dur: 0.1, pitch, vel: 0.8 })) },
  ],
  buses: [{ id: "hall", effects: [{ kind: "reverb", mix: 1 }] }, { id: "low", effects: [{ kind: "compressor", lookahead: 0.001 }] }],
};

function same(actual: Float32Array, expected: Float32Array, what: string) {
  assert.equal(actual.length, expected.length, `${what}: length`);
  for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) assert.fail(`${what}: sample ${i} is ${actual[i]} against ${expected[i]}`);
}

function freeze(performance: Performance, ids: string[]) {
  const frozen: Record<string, Frozen[string]> = {};
  const media: Record<string, ReturnType<typeof renderStem>["pcm"]> = {};
  for (const id of ids) {
    const stem = renderStem(performance, id, { sampleRate: fs, media: {} });
    frozen[id] = { src: `freeze:${id}`, ...stem.part };
    media[`freeze:${id}`] = stem.pcm;
  }
  return render(withFrozen(performance, frozen, fs), { media });
}

test("a song with frozen parts renders to the samples of the song with the parts live: through a latency, a sleep, a send and two buses", () => {
  const live = render(song);
  assert.ok(live.channels[0]!.length > fs * 4);
  for (const ids of [["strings"], ["bass"], ["strings", "bass", "kit"]]) {
    const frozen = freeze(song, ids);
    same(frozen.channels[0]!, live.channels[0]!, `${ids.join(" + ")} frozen, left`);
    same(frozen.channels[1]!, live.channels[1]!, `${ids.join(" + ")} frozen, right`);
  }
});

test("in a room too: the frozen part wakes the room's late field at the blocks where the live part does, and its chorus keeps its time through a sleep", () => {
  const room = { size: [7, 9, 3.5] as const, rt60: { low: 0.7, mid: 0.5, high: 0.35 } };
  const placed: Performance = { ...song, room, parts: song.parts.map((part, i) => ({ ...part, place: { azimuth: -40 + 40 * i, distance: 2 + i } })) };
  const live = render(placed);
  for (const ids of [["strings"], ["strings", "kit"]]) {
    const frozen = freeze(placed, ids);
    same(frozen.channels[0]!, live.channels[0]!, `${ids.join(" + ")} frozen, left`);
    same(frozen.channels[1]!, live.channels[1]!, `${ids.join(" + ")} frozen, right`);
  }
});

test("a stem made in steps is the stem made at once, and its key changes only with what the stem holds", () => {
  const job = new StemJob(song, "strings", { sampleRate: fs, media: {} });
  let steps = 0;
  while (!job.step(4800)) {
    steps++;
    assert.ok(job.progress >= 0 && job.progress <= 1);
  }
  assert.ok(steps > 20);
  const whole = renderStem(song, "strings", { sampleRate: fs, media: {} });
  same(job.result().pcm.channels[0]!, whole.pcm.channels[0]!, "left");
  assert.equal(whole.part.latency, 96, "the stem is as late as its compressor looks ahead");
  assert.equal(whole.part.spans.length, 2, "the strings sound in two spans");
  assert.throws(() => new StemJob(song, "nobody", { sampleRate: fs, media: {} }), /no part "nobody"/);

  const strings = song.parts[0]!;
  const key = stemKey(song, strings);
  assert.equal(stemKey(song, { ...strings, gainDb: 3, pan: 1, mute: true, sends: [] }), key, "the mix is not in the stem");
  assert.notEqual(stemKey(song, { ...strings, notes: strings.notes!.slice(1) }), key, "a note is");
  assert.notEqual(stemKey(song, { ...strings, effects: [] }), key, "an effect is");
  assert.notEqual(stemKey({ ...song, seed: 22 }, strings), key, "the seed is");
});

test("the parts chosen to freeze are the heaviest, and only as many as the budget needs", () => {
  const strings = song.parts[0]!;
  const flutes = { ...strings, instrument: preset("flute"), notes: strings.notes!.map((note) => ({ ...note, dur: 0.2 })) };
  assert.equal(polyphony(flutes), 3, "three notes at once, and each has ended before the next chord");
  assert.equal(polyphony({ ...flutes, notes: flutes.notes.map((note) => ({ ...note, dur: 4 })) }), 12);
  assert.equal(partLoad({ id: "tape", clips: [{ t: 0, src: "x" }] }), 0, "a recording with no effects costs nothing to freeze away");
  assert.equal(partLoad({ ...strings, mute: true }), 0);
  assert.deepEqual(chooseFrozen(song), [], "a small song plays live");
  const order = [...song.parts].sort((a, b) => partLoad(b) - partLoad(a)).map((part) => part.id);
  const total = song.parts.reduce((sum, part) => sum + partLoad(part), 0);
  assert.deepEqual(chooseFrozen(song, total - 1e-6), [order[0]], "one part over the budget: the heaviest goes");
  assert.deepEqual(chooseFrozen(song, 0), order, "no budget: every part that costs");
  assert.deepEqual(chooseFrozen(song, total / 2, 0.4), [], "a faster computer (a measured scale) freezes less");
});
