// The studio's engine with the audio thread's code and the worker's code behind it, and no browser: the host below
// runs StudioProcessor and RenderJobs in this process and hands the test the samples a loudspeaker would get. What
// stands in for the browser is only its edge (an AudioContext's clock and pull, a decoder, a worker's thread).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK, decodeWav, encodeWav, preset, render, type Pcm, type Performance } from "@commandagi/audio-core";
import { constantTempo } from "../../audio";
import type { MasterParams } from "../../types";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { mediaOf, performanceOf } from "../../performance";
import { masterParams } from "../../project";
import { KernelEngine, METRONOME, withoutMissing, type EngineHost, type TransportState } from "./KernelEngine";
import { RenderJobs } from "./renderJobs";
import { StudioProcessor, type ToProcessor } from "./StudioProcessor";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const rms = (x: Float32Array, from = 0, to = x.length) => Math.sqrt(x.subarray(from, to).reduce((sum, v) => sum + v * v, 0) / Math.max(1, to - from));

function studio(options: { blockMs?: number } = {}) {
  let clock = 0;
  let processor: StudioProcessor | null = null;
  let tick: (() => void) | null = null;
  const timers: { at: number; run: () => void }[] = [];
  const posted: ToProcessor[] = [];
  let inside = 0;
  const host: EngineHost = {
    sampleRate: fs,
    async open(receive) {
      // The audio thread's own clock: each block takes `blockMs` on it (a block lasts 2.7 ms).
      processor ??= new StudioProcessor(fs, receive, () => (inside += options.blockMs ?? 0));
      return { post: (message) => (posted.push(message), processor!.receive(message)), resume: () => {}, outputLatency: () => 12, close: () => {} };
    },
    decode: async (bytes) => decodeWav(new Uint8Array(bytes)),
    worker(receive) {
      const jobs = new RenderJobs((message) => receive(message), () => Promise.resolve());
      return { post: (message) => void jobs.receive(message), end: () => {} };
    },
    frames(run) {
      tick = run;
      return () => (tick = null);
    },
    now: () => clock,
    later(run, ms) {
      const timer = { at: clock + ms, run };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer), 1);
    },
  };
  const engine = new KernelEngine(host);
  const states: TransportState[] = [];
  engine.subscribe((state) => states.push(state));
  /** Lets the engine's promises run (files read, the audio thread opened). */
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** The next `frames` frames a loudspeaker gets, with the clock, the page's frames and the timers running. */
  const pull = (frames: number) => {
    const left = new Float32Array(frames), right = new Float32Array(frames);
    for (let done = 0; done < frames; done += BLOCK) {
      processor?.process(left.subarray(done, done + BLOCK), right.subarray(done, done + BLOCK));
      clock += (BLOCK / fs) * 1000;
      for (const timer of timers.filter((t) => t.at <= clock)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
      if (done % (BLOCK * 6) === 0) tick?.();
    }
    return [left, right] as const;
  };
  return { engine, states, settle, pull, posted, last: () => states[states.length - 1]! };
}

const master = (more: Partial<MasterParams> = {}): MasterParams => ({ name: "Master", volumeDb: 0, tempo: constantTempo(120), timeSig: { num: 4, den: 4 }, bars: 2, ...more });
// Two bars at 120 bpm are 4 s.
const song: Performance = {
  duration: 4,
  seed: 5,
  parts: [
    { id: "keys", instrument: preset("electricPiano"), notes: [0, 1, 2, 3].map((t, i) => ({ t: t + 0.01, dur: 0.4, pitch: 60 + i * 2, vel: 0.7 })), gainDb: -3 },
    { id: "bass", instrument: preset("synthBass"), notes: [0, 2].map((t) => ({ t, dur: 0.8, pitch: 36, vel: 0.8 })), pan: -0.2 },
  ],
};
const tone = (hz: number, seconds: number): Pcm => ({ sampleRate: fs, channels: [Float32Array.from({ length: at(seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / fs))] });
const wav = (pcm: Pcm) => encodeWav(pcm, "float32");

test("what the studio plays is the offline render's samples, and the transport reads in beats", async () => {
  const s = studio();
  s.engine.setSong(song, master());
  s.engine.play();
  assert.equal(s.last().playing, true);
  await s.settle();
  const [left, right] = s.pull(at(1.5));
  const offline = render(song);
  assert.deepEqual(left, offline.channels[0]!.slice(0, left.length));
  assert.deepEqual(right, offline.channels[1]!.slice(0, right.length));
  assert.ok(Math.abs(s.last().positionBeats - 3) < 0.1, `1.5 s at 120 bpm is beat 3 (${s.last().positionBeats})`);
  assert.ok(s.engine.levels().tracks.keys! > 0.001 && s.engine.levels().master > 0.001, "the meters move");

});

// A song as its code declares it: the example's two tracks of typed notes, four bars at 96 bpm.
const loop = runCodeSource({ path: "Loop.mus.tsx", source: readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/media/code/Loop.mus.tsx", import.meta.url), "utf8"), inputs: {} }).graph;

test("a song's code plays in the studio as the samples its render writes, and the metronome is in no render", async () => {
  const s = studio();
  const performance = performanceOf(loop);
  assert.equal(performance.master, undefined, "the example declares no master: the render is the mix");
  s.engine.setSong(performance, masterParams(loop));
  s.engine.setMetronome(true);
  s.engine.play();
  await s.settle();
  assert.ok(s.posted.filter((m) => m.type === "song").at(-1)!.performance.parts.some((part) => part.id === METRONOME));
  s.engine.stop();
  s.engine.setMetronome(false);
  await s.settle();
  s.pull(at(0.1));
  s.engine.play();
  await s.settle();
  const [left, right] = s.pull(at(3));
  assert.ok(rms(left) > 0.005, "it sounds");

  const seen: number[] = [];
  const { files, facts } = await s.engine.renderAudio(loop, { bitDepth: 32 }, "Loop", (done) => seen.push(done));
  assert.deepEqual(files.map((file) => file.name), ["Loop.wav"]);
  const file = decodeWav(files[0]!.bytes);
  assert.equal(file.sampleRate, fs);
  assert.deepEqual(file.channels[0]!.slice(0, left.length), left, "the file's samples are the ones that played");
  assert.deepEqual(file.channels[1]!.slice(0, right.length), right);
  assert.ok(seen.length >= 3 && seen.at(-1)! === 1 && seen.every((v, i) => i === 0 || v >= seen[i - 1]!), `progress ${seen}`);
  assert.ok(typeof facts.lufs === "number" && (facts.seconds as number) >= 10, "with its loudness and its length");
  await assert.rejects(s.engine.renderAudio({ ...loop, nodes: {} }, {}, "Nothing"), /not a song/);
});

test("pause holds the beat, stop goes to the start, a seek is heard, and the song's end stops the transport", async () => {
  const s = studio();
  s.engine.setSong(song, master());
  s.engine.play(2);
  await s.settle();
  s.pull(at(0.5));
  assert.ok(Math.abs(s.last().positionBeats - 3) < 0.1, "from beat 2, half a second on");
  s.engine.pause();
  const held = s.last().positionBeats;
  assert.ok(!s.last().playing && Math.abs(held - 3) < 0.1);
  assert.equal(rms(s.pull(at(0.2))[0], at(0.05)), 0, "nothing sounds while it is paused");
  s.engine.play();
  await s.settle();
  s.pull(at(0.25));
  assert.ok(Math.abs(s.last().positionBeats - (held + 0.5)) < 0.1, "play goes on from there");
  s.engine.seek(6);
  await s.settle();
  s.pull(at(0.25));
  assert.ok(Math.abs(s.last().positionBeats - 6.5) < 0.1 && s.last().playing, "a seek while it plays");
  s.engine.setLoop(false);
  s.pull(at(1));
  assert.ok(!s.last().playing && s.last().positionBeats === 0, "at the song's end the transport stops at the start");
  s.engine.stop();
  assert.equal(s.last().positionBeats, 0);
});

test("the cycle range goes round, and the metronome comes and goes without a restart", async () => {
  const s = studio();
  s.engine.setSong({ ...song, parts: [] }, master({ cycle: { start: 2, end: 4 } }));
  s.engine.play();
  await s.settle();
  const [quiet] = s.pull(at(1.75));
  assert.equal(rms(quiet), 0);
  assert.ok(Math.abs(s.last().positionBeats - 3.5) < 0.1);
  s.engine.setMetronome(true);
  await s.settle();
  // Beats 4, 5 are beats 2, 3 again: the playhead turns at beat 4 (2 s) to beat 2.
  const [clicks] = s.pull(at(1.5));
  assert.ok(Math.abs(s.last().positionBeats - 2.5) < 0.1, `the playhead is in the range (${s.last().positionBeats})`);
  const beat = (n: number) => rms(clicks, at(0.25 + n * 0.5), at(0.25 + n * 0.5) + 2000);
  const between = rms(clicks, at(0.25 + 0.3), at(0.25 + 0.45));
  assert.ok(beat(0) > between * 5 && beat(1) > between * 5, `a click on each beat (${beat(0)}, ${beat(1)}, between ${between})`);
  assert.ok(s.last().metronome && s.states.every((state, i) => i < 2 || state.playing), "the transport did not stop for it");
  assert.ok(s.posted.filter((m) => m.type === "play").length === 1, "one play was asked of the audio thread");
  s.engine.setMetronome(false);
  await s.settle();
  s.pull(at(0.3));
  assert.equal(rms(s.pull(at(1))[0], at(0.5)), 0, "and off again");
});

test("a tempo change while it plays keeps the beat", async () => {
  const s = studio();
  const notes = (spb: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((beat) => ({ t: beat * spb, dur: 0.1, pitch: 72, vel: 0.9 }));
  const at120: Performance = { duration: 4, parts: [{ id: "bell", instrument: preset("glockenspiel"), notes: notes(0.5) }] };
  const at60: Performance = { duration: 8, parts: [{ id: "bell", instrument: preset("glockenspiel"), notes: notes(1) }] };
  s.engine.setSong(at120, master());
  s.engine.play();
  await s.settle();
  s.pull(at(1.25));
  const before = s.last().positionBeats;
  assert.ok(Math.abs(before - 2.5) < 0.1);
  s.engine.setSong(at60, master({ tempo: constantTempo(60) }));
  await s.settle();
  const [after] = s.pull(at(1));
  assert.ok(Math.abs(s.last().positionBeats - 3.5) < 0.1, `one second at 60 bpm is one beat more (${s.last().positionBeats})`);
  assert.equal(s.last().tempo, 60);
  // Beat 3 is half a beat after the change: half a second at the new tempo, where the old tempo had it after a
  // quarter of a second. A struck bar is louder just after its note than just before.
  const rise = (seconds: number) => rms(after, at(seconds), at(seconds + 0.02)) / rms(after, at(seconds - 0.05), at(seconds - 0.01));
  assert.ok(rise(0.5) > 1.3, `the next beat's note is where the new tempo puts it (a rise of ${rise(0.5)})`);
  assert.ok(rise(0.25) < 1.1, `and not where the tempo before had it (${rise(0.25)})`);
});

test("a played key is heard at its velocity until it is let go, and a click in the piano roll sounds a short note", async () => {
  const s = studio();
  s.engine.setSong({ ...song, parts: [{ id: "lead", instrument: preset("synthLead") }] }, master());
  const loud = s.engine.noteOn({ part: "lead" }, 64, 1);
  await s.settle();
  const [on] = s.pull(at(0.5));
  assert.ok(on.findIndex((v) => v !== 0) < BLOCK * 2, "the key sounds in the block after it");
  s.engine.noteOff(loud);
  await s.settle();
  const [off] = s.pull(at(0.5));
  assert.ok(rms(off, at(0.3)) < rms(on, at(0.3)) * 0.02, "it ends when the key is let go");
  const soft = s.engine.noteOn({ part: "lead" }, 64, 0.2);
  await s.settle();
  const [quiet] = s.pull(at(0.5));
  s.engine.noteOff(soft);
  assert.ok(rms(quiet, at(0.3)) < rms(on, at(0.3)) * 0.7, "a note played at 0.2 is quieter than one played at 1");
  assert.equal(s.last().playing, false);

  await s.settle();
  s.pull(at(1));
  s.engine.audition({ instrument: preset("pluck") }, 60);
  await s.settle();
  const [click] = s.pull(at(1));
  assert.ok(rms(click, 0, at(0.2)) > 0.001 && rms(click, at(0.8)) < rms(click, 0, at(0.2)) * 0.05, "a preview is a short note");
  const { block, output } = s.engine.latency();
  assert.ok(Math.abs(block - 2.667) < 0.01 && output === 12);
});

test("a clip plays its file from its offset; a file that is not there is named, and the rest of the song plays", async () => {
  const s = studio();
  const files: Record<string, Uint8Array> = { "take.wav": wav(tone(330, 2)) };
  s.engine.setLoader(async (src) => files[src] ?? null);
  const withClips: Performance = { duration: 4, parts: [{ id: "tape", clips: [{ t: 0.5, src: "take.wav", offset: 0.25, dur: 1 }] }, { id: "lost", clips: [{ t: 0, src: "gone.wav" }] }, { id: "keys", instrument: { kind: "sampler", zones: [{ src: "gone.wav", root: 60 }] }, notes: [{ t: 0, dur: 1, pitch: 60, vel: 1 }] }] };
  assert.deepEqual(mediaOf(withClips).sort(), ["gone.wav", "take.wav"]);
  s.engine.setSong(withClips, master());
  s.engine.play();
  await s.settle();
  const [left] = s.pull(at(2));
  assert.deepEqual(s.last().problem, { missing: ["gone.wav"] });
  assert.equal(rms(left, 0, at(0.5)), 0, "the clip starts at its place");
  const source = tone(330, 2).channels[0]!;
  for (const i of [0, 100, 20000, at(1) - 1]) assert.ok(Math.abs(left[at(0.5) + i]! - source[at(0.25) + i]!) < 1e-6, `frame ${i} of the clip is frame ${i} after its offset in the file`);
  assert.equal(rms(left, at(1.5) + 1), 0, "and ends after its length");
  const shape = await s.engine.soundFile("take.wav", 100);
  assert.ok(Math.abs(shape.duration - 2) < 1e-6 && Math.abs(shape.peaks[1]! - 0.5) < 0.01 && Math.abs(shape.peaks[0]! + 0.5) < 0.01, "the arrangement gets the file's shape");
  await assert.rejects(s.engine.soundFile("gone.wav"));
  const stripped = withoutMissing(withClips, new Set(["gone.wav"]));
  assert.ok(stripped.parts[1]!.clips!.length === 0 && stripped.parts[2]!.instrument === undefined && stripped.parts[0]!.clips!.length === 1);
});

/** A song the expected load says is too heavy: forty drum voices at once on one part. */
const heavy: Performance = {
  duration: 2,
  seed: 8,
  parts: [
    { id: "kit", instrument: preset("drumKit"), notes: [0, 0.5, 1, 1.5].flatMap((t) => Array.from({ length: 40 }, (_, i) => ({ t: t + i * 0.001, dur: 0.1, pitch: 36 + (i % 14), vel: 0.6 }))), gainDb: -18 },
    { id: "keys", instrument: preset("electricPiano"), notes: [{ t: 0.2, dur: 0.5, pitch: 64, vel: 0.7 }] },
  ],
};

test("a part too heavy to play live is frozen without a word, and the song is the same samples", async () => {
  const s = studio();
  s.engine.setSong(heavy, master({ bars: 1 }));
  s.engine.play();
  await s.settle();
  const songs = s.posted.filter((m) => m.type === "song");
  assert.ok(Object.keys(songs.at(-1)!.frozen ?? {}).join() === "kit", "the audio thread plays the kit from its stem");
  const [left] = s.pull(at(1.9));
  // The stem came while the song played: the part crossed to it (21 ms), which is a sum of two equal sounds.
  const offline = render(heavy).channels[0]!;
  const worst = left.reduce((most, v, i) => Math.max(most, Math.abs(v - offline[i]!)), 0);
  assert.ok(worst < 1e-6 && rms(left) > 0.01, `largest difference ${worst}`);
  assert.ok(s.states.every((state) => !state.overloaded && !state.problem), "the transport says nothing about it");
  // An edit of the frozen part makes its stem again; an edit of its fader does not.
  s.engine.setSong({ ...heavy, parts: [{ ...heavy.parts[0]!, gainDb: -12 }, heavy.parts[1]!] }, master({ bars: 1 }));
  await s.settle();
  assert.equal(s.posted.filter((m) => m.type === "forget").length, 0);
  s.engine.setSong({ ...heavy, parts: [{ ...heavy.parts[0]!, notes: heavy.parts[0]!.notes!.slice(1) }, heavy.parts[1]!] }, master({ bars: 1 }));
  await s.settle();
  assert.equal(s.posted.filter((m) => m.type === "forget").length, 1);
  assert.ok(Object.keys(s.posted.filter((m) => m.type === "song").at(-1)!.frozen ?? {}).join() === "kit", "and the new stem plays");
});

test("when the audio thread cannot keep up and nothing is left to freeze, the transport says so, and stops saying it when it can", async () => {
  // Every block takes 4 ms on the audio thread's clock: one and a half times real time.
  const s = studio({ blockMs: 4 });
  s.engine.setSong({ duration: 8, parts: [{ id: "tape", clips: [] }] }, master({ bars: 4 }));
  s.engine.play();
  await s.settle();
  s.pull(at(0.5));
  assert.ok(!s.last().overloaded, "not at once");
  s.pull(at(1));
  assert.equal(s.last().overloaded, true);
  s.engine.stop();
  assert.ok(!s.last().overloaded);
});

