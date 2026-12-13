// What the block renderer does while it sounds: a start anywhere, a cycle, an edited performance, a held key. Each
// case is checked against samples a plain render gives, so the studio's engine plays what the offline render writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK, SWAP, createRenderer, render, type Renderer } from "./render";
import type { InstrumentSpec, NoteEvent, Pcm, Performance } from "./performance";
import { preset, presets, resolveInstrument, type PresetName, type WrittenInstrument } from "./instruments/index";
import "./effects/index";
import { largestStep, rms, same } from "./instruments/measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);

function pull(renderer: Renderer, frames: number): [Float32Array, Float32Array] {
  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (let done = 0; done < frames; done += BLOCK) renderer.process(left.subarray(done, done + BLOCK), right.subarray(done, done + BLOCK), Math.min(BLOCK, frames - done));
  return [left, right];
}

const sine = (hz: number, seconds: number, amp = 0.5): Pcm => {
  const channel = new Float32Array(at(seconds));
  for (let i = 0; i < channel.length; i++) channel[i] = amp * Math.sin((2 * Math.PI * hz * i) / fs);
  return { sampleRate: fs, channels: [channel] };
};
const media = { tone: sine(220, 4) };

const guitar = (notes: NoteEvent[]): Performance["parts"][number] => ({ id: "guitar", instrument: { kind: "string", decay: 2 }, notes, pan: -0.3 });
const tape = { id: "tape", clips: [{ t: 0, src: "tone" }], gainDb: -6 };

test("a renderer that starts late gives the samples of the whole render from there, at no cost, when nothing sounded before", () => {
  const song: Performance = { duration: 2, seed: 5, parts: [guitar([1.0, 1.25, 1.5].map((t, i) => ({ t: t + 0.0101, dur: 0.2, pitch: 55 + i * 3, vel: 0.7 }))), tape] };
  const whole = render(song, { media });
  for (const start of [0.5, 0.7531, 1.0]) {
    const renderer = createRenderer(song, { media, start });
    assert.equal(renderer.frame, at(start));
    assert.equal(renderer.position, at(start));
    const [left, right] = pull(renderer, at(1.9) - at(start));
    same(left, whole.channels[0]!.slice(at(start), at(1.9)), `left from ${start} s`);
    same(right, whole.channels[1]!.slice(at(start), at(1.9)), `right from ${start} s`);
  }
});

test("a note that began before the start is not played; a clip is entered where it is", () => {
  const song: Performance = { duration: 2, parts: [guitar([{ t: 0.2, dur: 1.5, pitch: 50, vel: 0.9 }]), { ...tape, clips: [{ t: 1.0, src: "tone" }] }] };
  const [left] = pull(createRenderer(song, { media, start: 0.5 }), at(1));
  assert.equal(rms(left, 0, at(0.5)), 0, "the held note is silent");
  const whole = render({ ...song, parts: [song.parts[1]!] }, { media });
  same(left.slice(at(0.5)), whole.channels[0]!.slice(at(1.0), at(1.5)), "the clip");
});

test("a cycle gives the samples of the same notes written out again: the end's tails sound over the start", () => {
  const from = BLOCK * 150 + 37, to = BLOCK * 420 + 5;
  const length = to - from;
  const notes = [0.1, 0.5, 0.9, 1.0, 1.1].map((t, i) => ({ t: at(t) / fs, dur: 0.3, pitch: 52 + i * 2, vel: 0.6 + 0.05 * i }));
  // The clip is cut at the cycle's end and entered again at its start.
  const song: Performance = { duration: 2, seed: 9, parts: [guitar(notes), { id: "tape", clips: [{ t: 0.3, src: "tone", dur: 1 }], gainDb: -6 }] };
  const inside = notes.filter((note) => at(note.t) >= from && at(note.t) < to);
  assert.ok(inside.length >= 3 && rms(render(song, { media }).channels[0]!, to, to + at(0.2)) > 1e-3, "notes ring over the cycle's end");
  const again = (pass: number) => inside.map((note) => ({ ...note, t: (at(note.t) + pass * length) / fs }));
  const clipStart = at(0.3);
  const written: Performance = {
    ...song,
    duration: 4,
    parts: [
      guitar([...notes.filter((note) => at(note.t) < to), ...again(1), ...again(2)]),
      {
        id: "tape",
        gainDb: -6,
        clips: [
          { t: 0.3, src: "tone", dur: (to - clipStart) / fs },
          { t: to / fs, src: "tone", offset: (from - clipStart) / fs, dur: length / fs },
          { t: (to + length) / fs, src: "tone", offset: (from - clipStart) / fs, dur: length / fs },
        ],
      },
    ],
  };
  const renderer = createRenderer(song, { media });
  renderer.cycle({ at: to / fs, to: from / fs });
  const frames = BLOCK * Math.floor((to + 2 * length - 1000) / BLOCK);
  const [left, right] = pull(renderer, frames);
  const expected = render(written, { media });
  same(left, expected.channels[0]!.slice(0, frames), "left");
  same(right, expected.channels[1]!.slice(0, frames), "right");
  assert.equal(renderer.frame, frames);
  assert.equal(renderer.position, frames - 2 * length, "the position is inside the cycle");
});

test("a fader moved while a tone sounds is heard within one block, with no step", () => {
  const song = (gainDb: number, pan = 0): Performance => ({ duration: 2, parts: [{ ...tape, gainDb, pan }], buses: [] });
  const renderer = createRenderer(song(-6), { media });
  const [before] = pull(renderer, BLOCK * 100);
  assert.equal(renderer.update(song(-18, 0.5)), true);
  const [after, afterRight] = pull(renderer, BLOCK * 100);
  const fresh = render(song(-18, 0.5), { media });
  same(after.slice(BLOCK + SWAP), fresh.channels[0]!.slice(BLOCK * 101 + SWAP, BLOCK * 200), "the new level and side, after the block and the pan's crossfade");
  same(afterRight.slice(BLOCK + SWAP), fresh.channels[1]!.slice(BLOCK * 101 + SWAP, BLOCK * 200));
  const joined = Float32Array.from([...before.slice(-BLOCK), ...after.slice(0, BLOCK + SWAP)]);
  // A 220 Hz sine of amplitude 0.25 moves 0.0072 a sample: a jump of the level would be 30 times that.
  assert.ok(largestStep(joined) < 0.0085, `largest step ${largestStep(joined)}`);
  // The fader alone (no pan) has reached its level after one block.
  const plain = createRenderer(song(-6), { media });
  pull(plain, BLOCK * 10);
  plain.update(song(-30));
  const [moved] = pull(plain, BLOCK * 4);
  same(moved.slice(BLOCK), render(song(-30), { media }).channels[0]!.slice(BLOCK * 11, BLOCK * 14), "one block later");
});

test("a note changed ahead of the playhead is heard changed, and what sounds goes on", () => {
  const notes = (pitch: number) => [{ t: 0.05, dur: 1.2, pitch: 48, vel: 0.8 }, { t: 0.8, dur: 0.3, pitch, vel: 0.7 }];
  const song = (pitch: number): Performance => ({ duration: 2, seed: 2, parts: [guitar(notes(pitch))] });
  const renderer = createRenderer(song(60));
  const [head] = pull(renderer, BLOCK * 200);
  assert.equal(renderer.update(song(67)), true);
  const [tail] = pull(renderer, BLOCK * 300);
  const changed = render(song(67));
  same(head, changed.channels[0]!.slice(0, BLOCK * 200), "before the change");
  same(tail, changed.channels[0]!.slice(BLOCK * 200, BLOCK * 500), "after it: the held note went on and the next note is the new one");
});

test("a changed instrument is made again at the next block and crossfaded: no step, then the new instrument's own samples", () => {
  const notes = [0.02, 0.9, 1.3].map((t, i) => ({ t, dur: i === 0 ? 1.5 : 0.3, pitch: 57 + i * 4, vel: 0.8 }));
  const song = (decay: number): Performance => ({ duration: 2, seed: 4, parts: [{ id: "lead", instrument: preset("synthLead"), notes, effects: [{ kind: "gain", gainDb: decay }] }] });
  const other: Performance = { duration: 2, seed: 4, parts: [{ id: "lead", instrument: preset("nylonGuitar"), notes }] };
  const renderer = createRenderer(song(0));
  const change = BLOCK * 150;
  const [before] = pull(renderer, change);
  assert.ok(rms(before, change - 2000) > 0.01, "the held note sounds at the change");
  assert.equal(renderer.update(other), true);
  const [after] = pull(renderer, at(2) - change);
  const loudest = largestStep(before, change - 4000);
  assert.ok(largestStep(Float32Array.from([...before.slice(-BLOCK), ...after.slice(0, SWAP + BLOCK)])) <= loudest * 1.05, "the fade adds no step");
  const fresh = pull(createRenderer(other, { start: change / fs }), at(2) - change)[0];
  same(after.slice(SWAP), fresh.slice(SWAP), "after the crossfade: the new instrument from the change on");
  assert.ok(rms(after, at(0.95) - change, at(1.1) - change) > 0.005, "its next note sounds");
});

test("a changed effect is heard through a crossfade of the two chains, and a changed bus effect too", () => {
  const song = (drive: number, time: number): Performance => ({
    duration: 2,
    parts: [{ ...tape, effects: [{ kind: "gain", gainDb: drive }], out: "room" }],
    buses: [{ id: "room", effects: [{ kind: "delay", time, mix: 0.3 }] }],
  });
  const renderer = createRenderer(song(-12, 0.1), { media });
  const [before] = pull(renderer, BLOCK * 200);
  assert.equal(renderer.update(song(0, 0.1)), true);
  const [during] = pull(renderer, BLOCK * 200);
  assert.ok(largestStep(Float32Array.from([...before.slice(-BLOCK), ...during.slice(0, SWAP + BLOCK)])) < 0.03, "no step while the chains cross");
  assert.ok(rms(during, BLOCK * 100) > rms(before, BLOCK * 100) * 3, "the new level is heard");
  assert.equal(renderer.update(song(0, 0.25)), true);
  const [bus] = pull(renderer, BLOCK * 200);
  assert.ok(largestStep(Float32Array.from([...during.slice(-BLOCK), ...bus.slice(0, SWAP + BLOCK)])) < 0.08, "no step when a bus's chain changes");
});

test("an update with a position moves the time and keeps the sound: a tempo change", () => {
  const song = (scale: number): Performance => ({ duration: 4 * scale, parts: [guitar([{ t: 0.1 * scale, dur: 0.2, pitch: 50, vel: 0.9 }, { t: 2 * scale, dur: 0.2, pitch: 62, vel: 0.9 }])] });
  const renderer = createRenderer(song(1));
  const change = BLOCK * 300;
  const [before] = pull(renderer, change);
  // Twice the tempo, at the same place in the music: half the seconds.
  assert.equal(renderer.update(song(0.5), { position: change / 2 / fs }), true);
  assert.equal(renderer.position, change / 2);
  const [after] = pull(renderer, at(1));
  same(Float32Array.from([...before, ...after]).slice(0, change + 1000), render(song(1)).channels[0]!.slice(0, change + 1000), "the first note's ring goes on over the change");
  const second = change + (at(1) - change / 2);
  const ring = render(song(1)).channels[0]!;
  const first = after.findIndex((v, i) => Math.abs(v - ring[change + i]!) > 1e-6);
  assert.equal(change + first, second, "the second note starts where the new tempo puts it");
});

test("a change to the wiring is refused with nothing changed, and so is a kind that does not exist", () => {
  const song: Performance = { duration: 2, seed: 1, parts: [guitar([{ t: 0.01, dur: 0.5, pitch: 52, vel: 0.8 }, { t: 0.6, dur: 0.5, pitch: 59, vel: 0.8 }])], buses: [{ id: "a" }] };
  const renderer = createRenderer(song);
  const twin = createRenderer(song);
  pull(renderer, BLOCK * 50);
  pull(twin, BLOCK * 50);
  assert.equal(renderer.update({ ...song, buses: [] }), false, "a bus removed");
  assert.equal(renderer.update({ ...song, room: { size: [5, 6, 3], rt60: { low: 0.5, mid: 0.4, high: 0.3 } } }), false, "a room added");
  assert.equal(renderer.update({ ...song, parts: [{ ...song.parts[0]!, out: "a" }] }), false, "a part sent to another bus");
  assert.equal(renderer.update({ ...song, parts: [{ ...song.parts[0]!, effects: [{ kind: "compressor", lookahead: 0.005 }] }] }), false, "a latency added");
  assert.throws(() => renderer.update({ ...song, parts: [{ ...song.parts[0]!, instrument: { kind: "kazoo" } }] }), /no instrument kind "kazoo"/);
  assert.throws(() => renderer.update({ ...song, parts: [song.parts[0]!, { id: "tape", clips: [{ t: 0, src: "missing" }] }] }), /clip "missing"/);
  same(pull(renderer, BLOCK * 400)[0], pull(twin, BLOCK * 400)[0], "the renderer plays on as if nothing was asked");
});

test("a part added, muted, opened and removed while the song sounds", () => {
  const lead = guitar([{ t: 0.01, dur: 0.5, pitch: 52, vel: 0.8 }]);
  const song = (parts: Performance["parts"]): Performance => ({ duration: 3, parts });
  const renderer = createRenderer(song([lead]), { media });
  pull(renderer, BLOCK * 20);
  assert.equal(renderer.update(song([lead, tape]), { media }), true);
  const [added] = pull(renderer, BLOCK * 40);
  const both = render(song([lead, tape]), { media }).channels[0]!;
  same(added.slice(BLOCK), both.slice(BLOCK * 21, BLOCK * 60), "the added part, one block later");
  renderer.update(song([lead, { ...tape, mute: true }]));
  const [muted] = pull(renderer, BLOCK * 40);
  same(muted.slice(BLOCK), render(song([lead]), { media }).channels[0]!.slice(BLOCK * 61, BLOCK * 100), "muted");
  renderer.update(song([lead, tape]));
  const [opened] = pull(renderer, BLOCK * 40);
  same(opened.slice(BLOCK), both.slice(BLOCK * 101, BLOCK * 140), "opened: it is where it would be");
  renderer.update(song([lead]));
  const [removed] = pull(renderer, BLOCK * 40);
  assert.ok(largestStep(Float32Array.from([...opened.slice(-BLOCK), ...removed.slice(0, BLOCK * 2)])) < 0.02, "it leaves under its fader");
  same(removed.slice(BLOCK), render(song([lead]), { media }).channels[0]!.slice(BLOCK * 141, BLOCK * 180), "removed");
});

const pitchOf = (name: string) => (name in presets && preset(name as PresetName).kind === "drums" ? 38 : name === "doubleBass" ? 43 : 60);

/** A designed sound (`fx`, or a stack with one) is shaped by its note's length: a key held has no length until it is
 *  let go, so its riser cannot know where to peak. These are left out of the two held-key cases below (and say so in
 *  docs/next/music.md). */
const shapedByLength = (spec: InstrumentSpec): boolean =>
  spec.kind === "fx" || (spec.kind === "stack" && (spec.layers as { instrument: WrittenInstrument }[]).some((layer) => shapedByLength(resolveInstrument(layer.instrument))));

test("a held key sounds from the next block at its velocity, on every kind of instrument", () => {
  for (const name of Object.keys(presets) as PresetName[]) {
    if (shapedByLength(preset(name))) continue;
    const level = (vel: number) => {
      const renderer = createRenderer({ duration: 0, parts: [{ id: "keys", instrument: preset(name) }] });
      pull(renderer, BLOCK * 3);
      assert.equal(renderer.noteOn("keys", { t: 0, dur: 60, pitch: pitchOf(name), vel }), true);
      return pull(renderer, at(0.6))[0];
    };
    const on = level(0.9);
    assert.ok(on.findIndex((v) => v !== 0) < BLOCK * 8, `${name}: it sounds within eight blocks of the key (${on.findIndex((v) => v !== 0)} frames)`);
    assert.ok(rms(on) > 1e-4, `${name}: it is heard`);
    // A harpsichord's quill plucks every key alike.
    if (name === "harpsichord") assert.equal(rms(on), rms(level(0.3)), `${name}: a harder key is the same pluck`);
    else assert.ok(rms(on) > rms(level(0.3)) * 1.3, `${name}: a harder key is louder`);
  }
  const renderer = createRenderer({ duration: 0, parts: [{ id: "tape" }] });
  assert.equal(renderer.noteOn("tape", { t: 0, dur: 1, pitch: 60, vel: 1 }), false, "a part with no instrument takes no key");
  assert.equal(renderer.noteOn("nobody", { t: 0, dur: 1, pitch: 60, vel: 1 }), false);
});

// A key let go is the end of a note: the voice does what it does when a written note's `dur` has passed.
const ON = BLOCK * 3, HELD = BLOCK * 188, AFTER = BLOCK * 300;
const kinds: Record<string, InstrumentSpec> = {
  ...(presets as Record<string, InstrumentSpec>),
  "an undamped string": { kind: "string", decay: 2, damped: false },
  "a sampler": { kind: "sampler", zones: [{ src: "tone", root: 57 }] },
  "a sampler that loops": { kind: "sampler", zones: [{ src: "tone", root: 57, loop: [0.5, 1] }], release: 0.4 },
};
type Controls = Performance["parts"][number]["controls"];

/** A key pressed at ON and let go HELD frames later (`letGo` false: never), from ON on. */
function key(instrument: InstrumentSpec, pitch: number, controls?: Controls, letGo = true): Float32Array {
  const renderer = createRenderer({ duration: 0, parts: [{ id: "keys", instrument, controls }] }, { media });
  pull(renderer, ON);
  const note: NoteEvent = { t: 0, dur: 60, pitch, vel: 0.8 };
  renderer.noteOn("keys", note);
  const [on] = pull(renderer, HELD);
  if (letGo) renderer.noteOff("keys", note);
  const [off] = pull(renderer, AFTER);
  return Float32Array.from([...on, ...off]);
}

/** The same note written down, with the duration the key was held. */
function written(instrument: InstrumentSpec, pitch: number, controls?: Controls): Float32Array {
  const renderer = createRenderer({ duration: 3, parts: [{ id: "keys", instrument, controls, notes: [{ t: ON / fs, dur: HELD / fs, pitch, vel: 0.8 }] }] }, { media });
  pull(renderer, ON);
  return pull(renderer, HELD + AFTER)[0];
}

const dbOf = (ratio: number) => 20 * Math.log10(Math.max(ratio, 1e-12));

test("a key held and let go is the samples of the note written with that duration, on every preset and kind", () => {
  for (const [name, instrument] of Object.entries(kinds)) if (!shapedByLength(instrument)) same(key(instrument, pitchOf(name)), written(instrument, pitchOf(name)), name);
});

test("the sustain pedal holds a key that was let go, until the pedal comes up: a piano and a vibraphone", () => {
  // The pedal is down until 0.75 s; the key is let go at 0.5 s.
  const controls = { sustain: [[0, 1], [0.75, 1], [0.76, 0]] } satisfies Controls;
  for (const name of ["grandPiano", "vibraphone"] as const) {
    const pedalled = key(preset(name), 60, controls), dry = key(preset(name), 60), ringing = key(preset(name), 60, undefined, false);
    same(pedalled, written(preset(name), 60, controls), `${name} with the pedal`);
    same(pedalled.slice(0, at(0.7)), ringing.slice(0, at(0.7)), `${name}: under the pedal the let-go key is the key still held`);
    const window = (x: Float32Array, from: number) => rms(x, at(from), at(from + 0.05));
    assert.ok(window(dry, 0.65) < window(pedalled, 0.65) * 0.1, `${name}: with no pedal it is damped (${dbOf(window(dry, 0.65) / window(pedalled, 0.65)).toFixed(1)} dB)`);
    assert.ok(window(pedalled, 1.1) < window(ringing, 1.1) * 0.1, `${name}: the pedal comes up and it is damped (${dbOf(window(pedalled, 1.1) / window(ringing, 1.1)).toFixed(1)} dB)`);
  }
});

/** dB of a let-go key under the same key still held, 50 to 100 ms and 250 to 300 ms after it was let go (-120:
 *  silence). Measured 2026-11-11, and the measured presets 2026-11-13. One fade for every kind would read the same
 *  on every line; it does not: a damper (a guitar, a piano, a vibraphone's bar) is 17 to 33 dB down at once, and
 *  what is left of a piano is its hammer's knock in the soundboard; a bowed string rings as its plucked string
 *  does, longer on a longer string; a wind stops in a tenth of a second; an organ's release is its church; fm,
 *  subtractive and the sampler follow their `release`; a harp, a bar and a drum ring on. */
const RELEASES: Record<string, [number, number]> = {
  nylonGuitar: [-31, -68],
  steelGuitar: [-33, -120],
  electricBass: [-33, -120],
  fingerBass: [-33, -120],
  stringSection: [-23, -91],
  harp: [0, 0],
  harpsichord: [-54, -120],
  grandPiano: [-25, -72],
  violin: [-18, -73],
  viola: [-16, -59],
  cello: [-11, -43],
  doubleBass: [-3, -11],
  marimba: [0, 0],
  vibraphone: [-17, -61],
  glockenspiel: [0, 0],
  tubularBell: [0, 0],
  flute: [-23, -90],
  clarinet: [-25, -101],
  saxophone: [-28, -120],
  trumpet: [-39, -120],
  electricPiano: [-21, -82],
  synthBass: [-33, -120],
  synthPad: [-4, -14],
  synthLead: [-21, -80],
  pipeOrgan: [-24, -93],
  drumKit: [0, 0],
  superSaw: [-12, -47],
  glassPad: [-3, -10],
  warmPad: [-4, -13],
  shimmerPad: [-3, -9],
  pluck: [-9, -120],
  reeseBass: [-28, -120],
  "808bass": [-31, -120],
  bellPluck: [-8, -32],
  pianoFelt: [-25, -70],
  taiko: [0, 0],
  cinematicStrings: [-18, -69],
  choirAah: [-7, -26],
  choirOoh: [-7, -26],
  "808kit": [0, 0],
  "909kit": [0, 0],
  grainPad: [-3, -12],
  "an undamped string": [0, 0],
  "a sampler": [-27, -120],
  "a sampler that loops": [-11, -41],
};

/** dB of a let-go key under the same key still held, in the 50 ms from `seconds` after it was let go. */
function drop(name: string, seconds: number): number {
  const from = HELD + at(seconds), to = from + at(0.05);
  const held = rms(key(kinds[name]!, pitchOf(name), undefined, false), from, to);
  // Under -120 dB is silence; a key that has ended by itself has nothing to fall from.
  return held === 0 ? 0 : Math.max(-120, dbOf(rms(key(kinds[name]!, pitchOf(name)), from, to) / held));
}

test("each kind ends a let-go key in its own way: what rings on rings on, a damper falls fast, a release takes its time", () => {
  // Nothing damps these: the let-go key is the samples of the key still held.
  for (const name of ["harp", "an undamped string", "marimba", "glockenspiel", "tubularBell", "drumKit", "taiko", "808kit", "909kit"]) same(key(kinds[name]!, pitchOf(name)), key(kinds[name]!, pitchOf(name), undefined, false), name);
  assert.deepEqual(Object.keys(RELEASES).sort(), Object.keys(kinds).filter((name) => !shapedByLength(kinds[name]!)).sort(), "every preset and kind has its figures");
  for (const [name, [soon, later]] of Object.entries(RELEASES)) {
    const measured = [drop(name, 0.05), drop(name, 0.25)];
    assert.ok(Math.abs(measured[0]! - soon) <= 1 && Math.abs(measured[1]! - later) <= 1, `${name}: ${measured.map((v) => v.toFixed(1)).join(" and ")} dB against ${soon} and ${later}`);
  }
});

test("a legato key joins the held key's voice: letting go of the first key does not end the second", () => {
  const renderer = createRenderer({ duration: 0, parts: [{ id: "keys", instrument: preset("violin") }] });
  const first: NoteEvent = { t: 0, dur: 60, pitch: 60, vel: 0.8 }, second: NoteEvent = { t: 0, dur: 60, pitch: 64, vel: 0.8, articulation: "legato" };
  renderer.noteOn("keys", first);
  pull(renderer, at(0.3));
  renderer.noteOn("keys", second);
  pull(renderer, BLOCK * 8);
  renderer.noteOff("keys", first);
  const [on] = pull(renderer, at(0.4));
  const held = rms(on, at(0.3));
  assert.ok(held > 1e-3, `the second key sounds on (${held})`);
  renderer.noteOff("keys", second);
  const [off] = pull(renderer, at(0.5));
  assert.ok(rms(off, at(0.4)) < held * 0.05, `and ends when it is let go (${rms(off, at(0.4))})`);
});
