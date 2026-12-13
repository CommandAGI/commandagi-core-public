// The studio's audio thread, driven as the browser drives it: 128 frames at a time. What it gives is compared with
// the offline render's samples, so what a person hears in the studio is what the render writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK, createRenderer, measureLoudness, preset, render, type Pcm, type Performance } from "@commandagi/audio-core";
import { FADE, StudioProcessor, type EngineState, type FromProcessor, type ToProcessor } from "./StudioProcessor";
import { renderStem } from "./freeze";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);

const sine = (hz: number, seconds: number, amp: number): Pcm => {
  const channel = new Float32Array(at(seconds));
  for (let i = 0; i < channel.length; i++) channel[i] = amp * Math.sin((2 * Math.PI * hz * i) / fs);
  return { sampleRate: fs, channels: [channel] };
};
const media = { tone: sine(220, 4, 0.5), quiet: sine(997, 4, 0.1) };

/** A small song with every path: three kinds of instrument, a clip, effects, a send, a bus and a room. */
const song: Performance = {
  duration: 2,
  seed: 7,
  room: { size: [6, 8, 3], rt60: { low: 0.6, mid: 0.45, high: 0.3 } },
  parts: [
    { id: "guitar", instrument: preset("nylonGuitar"), notes: [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5].map((t, i) => ({ t: t + 0.011, dur: 0.3, pitch: 52 + ((i * 5) % 12), vel: 0.5 + 0.06 * i })), pan: -0.4, sends: [{ bus: "echo", gainDb: -9 }] },
    { id: "pad", instrument: preset("synthPad"), notes: [{ t: 0, dur: 1.8, pitch: 45, vel: 0.5 }, { t: 0, dur: 1.8, pitch: 52, vel: 0.5 }], effects: [{ kind: "chorus" }], gainDb: -6, place: { azimuth: 25, distance: 2.5 } },
    { id: "kit", instrument: preset("drumKit"), notes: [36, 42, 38, 42, 36, 42, 38, 46].map((pitch, i) => ({ t: i * 0.25, dur: 0.1, pitch, vel: 0.8 })) },
    { id: "tape", clips: [{ t: 0.5, src: "tone", dur: 1 }], gainDb: -12, pan: 0.5 },
  ],
  buses: [{ id: "echo", effects: [{ kind: "delay", time: 0.18 }], gainDb: -3 }],
};

function engine(now?: () => number) {
  const posted: FromProcessor[] = [];
  const processor = new StudioProcessor(fs, (message) => posted.push(message), now);
  const left: Float32Array[] = [], right: Float32Array[] = [];
  const run = (frames: number) => {
    const l = new Float32Array(frames), r = new Float32Array(frames);
    for (let done = 0; done < frames; done += BLOCK) processor.process(l.subarray(done, done + BLOCK), r.subarray(done, done + BLOCK));
    left.push(l);
    right.push(r);
    return [l, r] as const;
  };
  const send = (message: ToProcessor) => processor.receive(message);
  const states = () => posted.filter((m): m is EngineState => m.type === "state");
  const errors = () => posted.flatMap((m) => (m.type === "error" ? [m.message] : []));
  return { run, send, posted, states, errors };
}

function same(actual: Float32Array, expected: Float32Array, what: string) {
  assert.equal(actual.length, expected.length, `${what}: length`);
  for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) assert.fail(`${what}: sample ${i} is ${actual[i]} against ${expected[i]}`);
}
const largestStep = (x: Float32Array) => x.reduce((most, v, i) => (i === 0 ? 0 : Math.max(most, Math.abs(v - x[i - 1]!))), 0);
const rms = (x: Float32Array, from = 0, to = x.length) => Math.sqrt(x.subarray(from, to).reduce((sum, v) => sum + v * v, 0) / Math.max(1, to - from));
const blocks = (frames: number) => Math.ceil(frames / BLOCK) * BLOCK;

test("what the audio thread plays is the offline render, sample for sample, to the end of its tails", () => {
  const offline = render(song, { media });
  const e = engine();
  e.send({ type: "song", performance: song, media });
  e.send({ type: "play", from: 0, end: song.duration, cycle: null });
  const frames = blocks(offline.channels[0]!.length) - BLOCK;
  const [left, right] = e.run(frames);
  same(left, offline.channels[0]!.slice(0, frames), "left");
  same(right, offline.channels[1]!.slice(0, frames), "right");
  assert.ok(frames > at(2.3), "the tails after the song's end are in it");
  const states = e.states();
  assert.ok(states.some((s) => s.playing && s.position > 1.9 && s.position < 2), "the position is reported while it plays");
  assert.ok(states.some((s) => s.ended && !s.playing), "the transport stops at the song's end");
  assert.ok((states.find((s) => s.position > 0.6)?.parts.tape ?? 0) > 0.1, "the tape's meter moves");
  assert.deepEqual(e.errors(), []);
});

test("a part's latency does not move the music: the output is the offline render, late by the latency", () => {
  const late: Performance = { ...song, room: undefined, parts: [{ ...song.parts[0]!, sends: undefined, effects: [{ kind: "compressor", lookahead: 0.002 }] }, song.parts[3]!], buses: [] };
  const offline = render(late, { media });
  const latency = createRenderer(late, { media }).latency;
  assert.equal(latency, 96);
  const e = engine();
  e.send({ type: "song", performance: late, media });
  e.send({ type: "play", from: 0, end: late.duration, cycle: null });
  const [left] = e.run(at(1.5));
  same(left.slice(latency), offline.channels[0]!.slice(0, at(1.5) - latency), "left");
});

test("a fader moved while the song plays is heard within one block with no step, and the transport does not restart", () => {
  const tape = (gainDb: number): Performance => ({ duration: 3, parts: [{ id: "tape", clips: [{ t: 0, src: "tone" }], gainDb }] });
  const e = engine();
  e.send({ type: "song", performance: tape(-6), media });
  e.send({ type: "play", from: 0, end: 3, cycle: null });
  const [before] = e.run(BLOCK * 100);
  e.send({ type: "song", performance: tape(-20) });
  const [after] = e.run(BLOCK * 100);
  same(after.slice(BLOCK), render(tape(-20), { media }).channels[0]!.slice(BLOCK * 101, BLOCK * 200), "one block later it is the new level, at the same place in the song");
  // The tone moves 0.0072 a sample at -6 dB; the level's jump would be 0.2.
  assert.ok(largestStep(Float32Array.from([...before.slice(-BLOCK), ...after.slice(0, BLOCK * 2)])) < 0.0085);
  assert.ok(e.states().every((s) => s.playing));
});

test("a seek while it plays: a short fade, then the samples of a renderer that starts there", () => {
  const e = engine();
  e.send({ type: "song", performance: song, media });
  e.send({ type: "play", from: 0, end: 2, cycle: null });
  const [before] = e.run(BLOCK * 120);
  e.send({ type: "play", from: 1.1, end: 2, cycle: null });
  const [after] = e.run(BLOCK * 200);
  const fresh = createRenderer(song, { media, start: 1.1 });
  const l = new Float32Array(BLOCK * 200), r = new Float32Array(BLOCK * 200);
  for (let done = 0; done < l.length; done += BLOCK) fresh.process(l.subarray(done, done + BLOCK), r.subarray(done, done + BLOCK), BLOCK);
  same(after.slice(FADE), l.slice(FADE), "after the fade");
  // Each of the two sounds moves no faster than it does alone, and the fade adds their levels over its length.
  const bound = largestStep(before) + largestStep(l.slice(0, FADE + BLOCK)) + (2 * 0.5) / FADE;
  const step = largestStep(Float32Array.from([...before.slice(-BLOCK), ...after.slice(0, FADE + BLOCK)]));
  assert.ok(step < bound, `the jump is faded (largest step ${step}, bound ${bound})`);
  assert.ok(Math.abs(e.states().at(-1)!.position - (1.1 + (BLOCK * 200) / fs)) < 0.03, "the position follows the seek");
});

test("stop is silence after 11 ms, and play again starts clean", () => {
  const e = engine();
  e.send({ type: "song", performance: song, media });
  e.send({ type: "play", from: 0, end: 2, cycle: null });
  e.run(BLOCK * 150);
  e.send({ type: "stop" });
  const [after] = e.run(BLOCK * 40);
  assert.ok(rms(after, 0, FADE) > 0, "it fades");
  assert.equal(rms(after, FADE), 0, "then nothing sounds");
  assert.equal(e.states().at(-1)!.playing, false);
  e.send({ type: "play", from: 0, end: 2, cycle: null });
  same(e.run(BLOCK * 100)[0], render(song, { media }).channels[0]!.slice(0, BLOCK * 100), "the same samples from the start again");
});

test("a cycle range plays over and over as the notes written out again would sound", () => {
  const from = at(0.5), to = at(1.5);
  const length = to - from;
  const notes = [0.1, 0.6, 0.9, 1.2, 1.45].map((t, i) => ({ t, dur: 0.25, pitch: 50 + i * 3, vel: 0.7 }));
  const part = (list: typeof notes): Performance["parts"][number] => ({ id: "guitar", instrument: preset("steelGuitar"), notes: list });
  const one: Performance = { duration: 2, seed: 3, parts: [part(notes)] };
  const inside = notes.filter((n) => at(n.t) >= from && at(n.t) < to);
  const written: Performance = { duration: 5, seed: 3, parts: [part([...notes.filter((n) => at(n.t) < to), ...[1, 2].flatMap((pass) => inside.map((n) => ({ ...n, t: (at(n.t) + pass * length) / fs })))])] };
  const e = engine();
  e.send({ type: "song", performance: one });
  e.send({ type: "play", from: 0, end: 2, cycle: { from: from / fs, to: to / fs } });
  const frames = blocks(to + 2 * length - 2000);
  const [left] = e.run(frames);
  same(left, render(written).channels[0]!.slice(0, frames), "two turns");
  const last = e.states().at(-1)!;
  assert.ok(last.playing && last.position >= 0.5 && last.position < 1.5, `the playhead is inside the range (${last.position})`);
});

test("a held key sounds the track's instrument while the transport is stopped, and a preview sounds an instrument of no track", () => {
  const e = engine();
  e.send({ type: "song", performance: { ...song, parts: [{ id: "lead", instrument: preset("synthLead"), gainDb: -6 }] } });
  e.run(BLOCK * 4);
  e.send({ type: "noteOn", id: 1, part: "lead", pitch: 64, vel: 0.9 });
  const [on] = e.run(at(0.5));
  assert.ok(on.findIndex((v) => v !== 0) < BLOCK * 2, `it sounds in the block after the key (${on.findIndex((v) => v !== 0)} frames)`);
  assert.ok(rms(on, at(0.3)) > 0.003, "it is held");
  e.send({ type: "noteOff", id: 1 });
  const [off] = e.run(at(1.5));
  assert.ok(rms(off, at(1.2)) < rms(on, at(0.3)) * 0.01, "it ends when the key is let go, with the room's tail");
  assert.ok(e.states().every((s) => !s.playing && s.position === 0), "the transport did not move");
  const soft = engine();
  soft.send({ type: "song", performance: { ...song, parts: [{ id: "lead", instrument: preset("synthLead"), gainDb: -6 }] } });
  soft.send({ type: "noteOn", id: 1, part: "lead", pitch: 64, vel: 0.3 });
  assert.ok(rms(soft.run(at(0.5))[0], at(0.3)) < rms(on, at(0.3)) * 0.8, "a softer key is quieter");

  e.send({ type: "noteOn", id: 2, instrument: preset("marimba"), pitch: 72, vel: 0.8 });
  assert.ok(rms(e.run(at(0.2))[0]) > 0.001, "the preview sounds");
  e.send({ type: "noteOff", id: 2 });
  e.send({ type: "noteOn", id: 3, part: "nobody", pitch: 60, vel: 1 });
  assert.deepEqual(e.errors(), []);
});

test("a frozen part is the same samples as the live part", () => {
  const dry: Performance = { ...song, room: undefined, parts: [song.parts[0]!, { ...song.parts[1]!, place: undefined, pan: 0.3, sends: [{ bus: "echo", gainDb: -12 }] }, song.parts[2]!, song.parts[3]!] };
  const stem = renderStem(dry, "pad", { sampleRate: fs, media });
  const live = engine();
  live.send({ type: "song", performance: dry, media });
  live.send({ type: "play", from: 0, end: 2, cycle: null });
  const frozen = engine();
  frozen.send({ type: "song", performance: dry, media: { ...media, "freeze:pad": stem.pcm }, frozen: { pad: { src: "freeze:pad", ...stem.part } } });
  frozen.send({ type: "play", from: 0, end: 2, cycle: null });
  const [a, ar] = live.run(at(2.2)), [b, br] = frozen.run(at(2.2));
  same(b, a, "left");
  same(br, ar, "right");
  assert.ok(rms(stem.pcm.channels[0]!) > 0.01, "the stem holds the pad");
  // A part frozen while it plays comes in under the crossfade of its instrument, and is the same again after it.
  const late = engine();
  late.send({ type: "song", performance: dry, media });
  late.send({ type: "play", from: 0, end: 2, cycle: null });
  late.run(BLOCK * 100);
  late.send({ type: "song", performance: dry, media: { "freeze:pad": stem.pcm }, frozen: { pad: { src: "freeze:pad", ...stem.part } } });
  const [c] = late.run(BLOCK * 200);
  const worst = c.reduce((most, v, i) => Math.max(most, Math.abs(v - a[BLOCK * 100 + i]!)), 0);
  assert.ok(worst < 1e-5, `frozen while it plays, the sound does not change (largest difference ${worst})`);
});

test("the master's chain runs on the audio thread: its limiter holds the ceiling, and the meters read the result", () => {
  const loud = (master: Performance["master"]): Performance => ({ duration: 3, parts: [{ id: "tape", clips: [{ t: 0, src: "tone" }], gainDb: 9 }, { id: "low", clips: [{ t: 0, src: "quiet" }], mute: true }], master });
  const e = engine();
  e.send({ type: "song", performance: loud({ ceilingDb: -6 }), media });
  e.send({ type: "play", from: 0, end: 3, cycle: null });
  const [left, right] = e.run(at(1));
  const peak = measureLoudness({ sampleRate: fs, channels: [left.slice(at(0.2)), right.slice(at(0.2))] }).truePeakDb;
  assert.ok(peak < -5.9 && peak > -7, `true peak ${peak.toFixed(2)} dBTP under a ceiling of -6`);
  const state = e.states().at(-1)!;
  assert.ok(state.master > 0.4 && state.master <= 0.51, `the master's meter reads after the limiter (${state.master})`);
  assert.ok(Math.abs(state.parts.tape! - 0.5 * 10 ** (9 / 20)) < 0.01 && (state.parts.low ?? 0) === 0, "a part's meter reads after its fader, and a muted part reads nothing");

  const q = engine();
  q.send({ type: "song", performance: { duration: 3, parts: [{ id: "low", clips: [{ t: 0, src: "quiet" }] }] }, media });
  q.send({ type: "play", from: 0, end: 3, cycle: null });
  q.run(at(1));
  const loudness = q.states().filter((s) => s.loudness).at(-1)!.loudness!;
  // A 997 Hz sine of amplitude 0.1 in both channels is -20 LUFS (BS.1770).
  assert.ok(Math.abs(loudness.momentary - -20) < 0.2, `momentary ${loudness.momentary} LUFS`);
  assert.ok(Math.abs(loudness.truePeak - -20) < 0.2, `true peak ${loudness.truePeak} dBTP`);
});

test("a song that cannot sound is said, and the song before it plays on", () => {
  const e = engine();
  e.send({ type: "song", performance: song, media });
  e.send({ type: "play", from: 0, end: 2, cycle: null });
  const [first] = e.run(BLOCK * 50);
  e.send({ type: "song", performance: { ...song, parts: [...song.parts, { id: "x", instrument: { kind: "kazoo" } }] } });
  e.send({ type: "song", performance: { ...song, parts: [...song.parts, { id: "y", clips: [{ t: 0, src: "lost.wav" }] }] } });
  assert.match(e.errors()[0]!, /no instrument kind "kazoo"/);
  assert.match(e.errors()[1]!, /clip "lost.wav"/);
  const [second] = e.run(BLOCK * 50);
  same(Float32Array.from([...first, ...second]), render(song, { media }).channels[0]!.slice(0, BLOCK * 100), "the song before the two that were refused");
});

test("the audio thread counts the spans that took longer to make than they last", () => {
  let clock = 0;
  // Every block takes 4 ms on this clock; a block lasts 2.7 ms.
  const e = engine(() => (clock += 4));
  e.send({ type: "song", performance: song, media });
  e.send({ type: "play", from: 0, end: 2, cycle: null });
  e.run(at(0.5));
  const state = e.states().at(-1)!;
  assert.ok(state.load > 1.4 && state.load < 1.6, `load ${state.load}`);
  assert.ok(state.underruns >= 4, `${state.underruns} spans`);
});
