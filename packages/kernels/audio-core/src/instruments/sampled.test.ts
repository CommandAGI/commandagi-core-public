// The `sampled` kind on recordings made here (a set's own recordings are not in the repository): each recording of
// a set is a tone at the pitch the set says it sounds, so what the kind does with a set is heard in the render.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/instruments/sampled.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import "./index";
import { SAMPLES_ADDRESS, sampleKey, sampleSet, sampledMedia, type SampledSpec } from "./index";
import type { NoteEvent, Pcm } from "../performance";
import { createRenderer, render } from "../render";

const SR = 44100;
const hzOf = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
/** A tone of `seconds` at a recording's own pitch, with its third harmonic at `third`, falling by `fall` dB a second. */
const tone = (pitch: number, seconds: number, third = 0, fall = 0): Pcm => ({
  sampleRate: SR,
  channels: [Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => 0.5 * 10 ** ((fall * i) / SR / 20) * (Math.sin((2 * Math.PI * hzOf(pitch) * i) / SR) + third * Math.sin((2 * Math.PI * 3 * hzOf(pitch) * i) / SR)))],
});
/** A set's recordings: each a tone at its root; a harder layer has more of its third harmonic. */
const mediaOf = (name: string, only?: (file: string) => boolean): Record<string, Pcm> => {
  const set = sampleSet(name);
  return Object.fromEntries(set.zones.filter((z) => !only || only(z.file)).map((z) => [sampleKey(name, z.file), tone(z.root, z.seconds, set.layers.length > 1 ? z.layer / (set.layers.length - 1) : 0, set.held ? 0 : -6)]));
};
/** The level of one frequency over a span of a sound, as an amplitude. */
function level(x: Float32Array, hz: number, from: number, to: number): number {
  let re = 0, im = 0;
  const a = Math.round(from * SR), n = Math.round((to - from) * SR);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    re += (x[a + i] ?? 0) * w * Math.cos((2 * Math.PI * hz * i) / SR);
    im += (x[a + i] ?? 0) * w * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return (4 * Math.hypot(re, im)) / n;
}
const play = (spec: Partial<SampledSpec> & { set: string }, notes: NoteEvent[], media: Record<string, Pcm>, duration = 2) =>
  render({ duration, seed: 1, parts: [{ id: "a", instrument: { kind: "sampled", humanize: 0, ...spec }, notes }] }, { sampleRate: SR, media, to: duration }).channels[0]!;

test("a note is played by the recording nearest to it, at the note's own pitch, in the layer of its strength", () => {
  const media = mediaOf("grandPiano");
  // The piano is recorded every minor third: C#4 is played by C4's recording, a semitone up.
  const x = play({ set: "grandPiano" }, [{ t: 0, dur: 1, pitch: 61, vel: 0.9 }], media);
  assert.ok(level(x, hzOf(61), 0.1, 0.6) > 20 * level(x, hzOf(60), 0.1, 0.6) && level(x, hzOf(61), 0.1, 0.6) > 20 * level(x, hzOf(63), 0.1, 0.6));
  // A hard key plays the hardest layer (here: the one with a third harmonic), a soft key the softest, and is softer.
  const hard = play({ set: "grandPiano", velocityTone: 0 }, [{ t: 0, dur: 1, pitch: 60, vel: 0.95 }], media), soft = play({ set: "grandPiano", velocityTone: 0 }, [{ t: 0, dur: 1, pitch: 60, vel: 0.3 }], media);
  const third = (y: Float32Array) => level(y, 3 * hzOf(60), 0.1, 0.6) / level(y, hzOf(60), 0.1, 0.6);
  assert.ok(third(hard) > 0.5 && third(soft) < 0.05, `${third(hard)} ${third(soft)}`);
  assert.ok(level(hard, hzOf(60), 0.1, 0.6) > 3 * level(soft, hzOf(60), 0.1, 0.6));
  // A note's colour names the layer where it is given: a soft note with a hard colour is the hard recording, softly.
  const coloured = play({ set: "grandPiano", velocityTone: 0 }, [{ t: 0, dur: 1, pitch: 60, vel: 0.3, timbreCurve: [[0, 0.95]] }], media);
  assert.ok(third(coloured) > 0.5 && level(coloured, hzOf(60), 0.1, 0.6) < 0.5 * level(hard, hzOf(60), 0.1, 0.6));
});

test("a held note sounds as long as its key is down, past its recording's length, and ends with the recording's let-go", () => {
  const set = sampleSet("violin");
  const zone = set.zones.find((z) => z.loop && z.tail !== undefined) ?? set.zones.find((z) => z.loop)!;
  const media = mediaOf("violin");
  const x = play({ set: "violin" }, [{ t: 0, dur: 9, pitch: Math.round(zone.root), vel: zone.layer === 0 ? 0.3 : 0.9 }], media, 11);
  const hz = hzOf(Math.round(zone.root));
  // The recording is under 6 s: at 8 s the note still sounds, within 3 dB of its level at 2 s, and it has stopped a second and a half after the key.
  assert.ok(zone.seconds < 6);
  const early = level(x, hz, 1.8, 2.2), late = level(x, hz, 7.8, 8.2);
  assert.ok(late > 0.7 * early && late < 1.4 * early, `${early} ${late}`);
  assert.ok(level(x, hz, 10.5, 10.9) < 0.02 * early);
  // The loop's join is no click: no sample steps by more than the tone itself does.
  let step = 0;
  for (let i = Math.round(1 * SR); i < Math.round(8.5 * SR); i++) step = Math.max(step, Math.abs(x[i]! - x[i - 1]!));
  const top = x.subarray(SR, 8 * SR).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(step < 2.2 * top * 2 * Math.PI * hz / SR + 1e-4, `${step} against ${top}`);
});

test("a struck note is damped when its key comes up, rings under the sustain control, and its fields change it", () => {
  const media = mediaOf("grandPiano");
  const hz = hzOf(60);
  const note: NoteEvent = { t: 0, dur: 0.3, pitch: 60, vel: 0.9 };
  const damped = play({ set: "grandPiano" }, [note], media, 2);
  assert.ok(level(damped, hz, 1, 1.4) < 0.01 * level(damped, hz, 0.05, 0.25));
  const pedal = render({ duration: 2, seed: 1, parts: [{ id: "a", instrument: { kind: "sampled", set: "grandPiano", humanize: 0 }, notes: [note], controls: { sustain: [[0, 1]] } }] }, { sampleRate: SR, media, to: 2 }).channels[0]!;
  assert.ok(level(pedal, hz, 1, 1.4) > 0.3 * level(pedal, hz, 0.05, 0.25));
  // decay 0.5: the note falls twice as fast as it was recorded (the recording here falls 6 dB a second, as its zone says).
  const held: NoteEvent = { ...note, dur: 1.8 };
  const asRecorded = play({ set: "grandPiano" }, [held], media, 2), shorter = play({ set: "grandPiano", decay: 0.5 }, [held], media, 2);
  const fall = (y: Float32Array) => 20 * Math.log10(level(y, hz, 1.2, 1.6) / level(y, hz, 0.2, 0.6));
  const recorded = sampleSet("grandPiano").zones.find((z) => Math.round(z.root) === 60 && z.layer === 2)!.fall!;
  assert.ok(Math.abs(fall(shorter) - fall(asRecorded) - recorded) < 1.5, `${fall(asRecorded)} ${fall(shorter)} ${recorded}`);
  // brightness: dB on what is over 1.5 kHz, and none under it.
  const high: NoteEvent = { t: 0, dur: 1, pitch: 96, vel: 0.9 };
  const plain = play({ set: "grandPiano" }, [high], media), bright = play({ set: "grandPiano", brightness: 6 }, [high], media);
  assert.ok(Math.abs(20 * Math.log10(level(bright, hzOf(96), 0.1, 0.5) / level(plain, hzOf(96), 0.1, 0.5)) - 5) < 1.5);
  const low = play({ set: "grandPiano", brightness: 6 }, [note], media);
  assert.ok(Math.abs(20 * Math.log10(level(low, hz, 0.05, 0.25) / level(damped, hz, 0.05, 0.25))) < 1);
});

test("the recordings come by their addresses: the ones the notes need, a set that is still arriving plays, and a set with none is refused", () => {
  const notes: NoteEvent[] = [{ t: 0, dur: 0.5, pitch: 61, vel: 0.9 }, { t: 0.6, dur: 0.5, pitch: 61, vel: 0.9 }];
  const needed = sampledMedia({ kind: "sampled", set: "grandPiano" }, notes);
  // The hard layer's C4 (the note's own) and its D#4 (what a repeated note may borrow), by address.
  assert.equal(needed.length, 2);
  assert.ok(needed.every((key) => key.startsWith(`${SAMPLES_ADDRESS}/grandPiano/`)));
  assert.equal(sampledMedia({ kind: "sampled", set: "grandPiano" }).length, sampleSet("grandPiano").zones.length);
  // With every second time on the neighbour (roundRobin 1) the two notes are two recordings; with 0 they are one.
  const all = mediaOf("grandPiano");
  // The neighbour's recording is marked: it alone has no third harmonic.
  const beside = sampleSet("grandPiano").zones.find((z) => z.file === "63-3.wav")!;
  const marked = { ...all, [sampleKey("grandPiano", beside.file)]: tone(beside.root, 2, 0, -6) };
  const third = (y: Float32Array, from: number) => level(y, 3 * hzOf(61), from + 0.1, from + 0.4) / level(y, hzOf(61), from + 0.1, from + 0.4);
  const borrowed = play({ set: "grandPiano", roundRobin: 1, velocityTone: 0 }, notes, marked), own = play({ set: "grandPiano", roundRobin: 0, velocityTone: 0 }, notes, marked);
  assert.ok(Math.abs(third(own, 0.6) - third(own, 0)) < 0.05 && third(borrowed, 0.6) < third(borrowed, 0) - 0.5, `${third(own, 0)} ${third(own, 0.6)} ${third(borrowed, 0)} ${third(borrowed, 0.6)}`);
  // One recording of the set: every note is played by it, at the note's pitch.
  const one = mediaOf("grandPiano", (file) => file === "60-3.wav");
  const far = play({ set: "grandPiano" }, [{ t: 0, dur: 1, pitch: 72, vel: 0.5 }], one);
  assert.ok(level(far, hzOf(72), 0.1, 0.5) > 0.01);
  assert.throws(() => play({ set: "grandPiano" }, notes, {}), /the sampled instrument "grandPiano" plays recordings, and the render's media has none of them/);
  assert.throws(() => play({ set: "theremin" as never }, notes, {}), /"theremin" is not a sample set \(/);
});

test("a kit plays each piece at its own pitch, a closed hi-hat stops the open one, and a choir sings a note with three voices", () => {
  const kit = mediaOf("drumKit");
  const open = sampleSet("drumKit").zones.find((z) => z.root === 46)!;
  kit[sampleKey("drumKit", open.file)] = tone(46, 3);
  for (const z of sampleSet("drumKit").zones) if (z.root === 46) kit[sampleKey("drumKit", z.file)] = tone(46, 3);
  const ring = play({ set: "drumKit" }, [{ t: 0, dur: 0.1, pitch: 46, vel: 0.9 }], kit, 2);
  const choked = play({ set: "drumKit" }, [{ t: 0, dur: 0.1, pitch: 46, vel: 0.9 }, { t: 0.5, dur: 0.1, pitch: 42, vel: 0.9 }], kit, 2);
  assert.ok(level(ring, hzOf(46), 1, 1.5) > 0.01 && level(choked, hzOf(46), 1, 1.5) < 0.02 * level(ring, hzOf(46), 1, 1.5));
  // A note the kit has no piece for is played by its alias (35, the second kick, by 36), and one it has nothing for is silent.
  assert.ok(play({ set: "drumKit" }, [{ t: 0, dur: 0.1, pitch: 35, vel: 0.9 }], kit, 1).some((v) => v !== 0));
  assert.ok(play({ set: "drumKit" }, [{ t: 0, dur: 0.1, pitch: 80, vel: 0.9 }], kit, 1).every((v) => v === 0));
  const choir = sampleSet("choirAah");
  assert.equal(choir.unison, 3);
  const voices = mediaOf("choirAah");
  const out = render({ duration: 1.5, seed: 1, parts: [{ id: "a", instrument: { kind: "sampled", set: "choirAah" }, notes: [{ t: 0, dur: 1, pitch: 60, vel: 0.9 }] }] }, { sampleRate: SR, media: voices, to: 1.5 });
  // Three recordings at three places: the two channels are not the same sound.
  assert.ok(out.channels[0]!.some((v, i) => Math.abs(v - out.channels[1]![i]!) > 1e-3));
});

test("sixty-four notes of the sampled piano at once render faster than they sound, block by block", () => {
  const media = mediaOf("grandPiano");
  const notes: NoteEvent[] = Array.from({ length: 64 }, (_, i) => ({ t: 0, dur: 4, pitch: 36 + i, vel: 0.5 + 0.4 * ((i * 7) % 10) / 10 }));
  const renderer = createRenderer({ duration: 4, seed: 1, parts: [{ id: "a", instrument: { kind: "sampled", set: "grandPiano" }, notes }] }, { sampleRate: 48000, media });
  const left = new Float32Array(128), right = new Float32Array(128);
  const started = performance.now();
  const blocks = Math.round((3 * 48000) / 128);
  for (let b = 0; b < blocks; b++) renderer.process(left, right, 128);
  const seconds = (performance.now() - started) / 1000;
  assert.ok(seconds < 3, `3 s of 64 voices took ${seconds.toFixed(2)} s`);
});

test("a set written in a song plays its own files, and is refused by what it lacks", () => {
  const own = { name: "rest-struck", role: "melodic", held: false, layers: [1], folder: "Song.instruments/rest-struck", zones: [{ file: "own-060-1.wav", root: 60, layer: 0, gainDb: 0, seconds: 1, attack: 0.01, fall: -6 }] };
  const media = { "Song.instruments/rest-struck/own-060-1.wav": tone(60, 1, 0, -6) };
  assert.deepEqual(sampledMedia({ kind: "sampled", set: own }), Object.keys(media));
  const out = render({ duration: 1, seed: 1, parts: [{ id: "a", instrument: { kind: "sampled", set: own, humanize: 0 } as never, notes: [{ t: 0, dur: 0.8, pitch: 62, vel: 0.9 }] }] }, { sampleRate: SR, media, to: 1 }).channels[0]!;
  // The one recording plays D4, two semitones up.
  assert.ok(level(out, hzOf(62), 0.1, 0.5) > 20 * level(out, hzOf(60), 0.1, 0.5));
  // What a set says of itself where it says nothing: struck, damped, one family among "other".
  assert.deepEqual([sampleSet(own).damped, sampleSet(own).family, sampleSet(own).velocityCurve], [true, "other", 1.3]);
  const { folder: _folder, ...nowhere } = own;
  assert.throws(() => sampleSet(nowhere), /"rest-struck" is a sample set written in the song, and it names no folder of its files/);
  assert.throws(() => sampleSet({ ...own, zones: [] }), /it has no recordings/);
  assert.throws(() => sampleSet({ ...own, zones: [{ file: "a.wav" }] }), /lacks its file, its root or its seconds/);
  // Its recordings are not in the render's media: refused by the folder it names.
  assert.throws(() => render({ duration: 1, seed: 1, parts: [{ id: "a", instrument: { kind: "sampled", set: own } as never, notes: [{ t: 0, dur: 0.5, pitch: 60, vel: 0.9 }] }] }, { sampleRate: SR, media: {}, to: 1 }), /has none of them \(Song.instruments\/rest-struck\/\)/);
});
