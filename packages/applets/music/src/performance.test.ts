// A SONG TO A PERFORMANCE — `performanceOf` on songs as their code declares them (the sandbox's runner reads the
// JSX). Typed notes are played as typed, on the song's time; the structure goes through `perform`; the mixer, the
// buses, the room and the master arrive as the kernel takes them; and the kernel renders the result to sound.
//
// Run:  cd packages/applets/music && node --import tsx --test src/performance.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { presets, render } from "@commandagi/audio-core";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { mediaOf, performanceOf } from "./performance";
import { setTrackParams, listTracks } from "./project";
import { scoreOf } from "./song-score";
import { separateSound } from "./sound";

const run = (source: string, path = "Song.mus.tsx"): OpGraph => runCodeSource({ path, source, inputs: {} }).graph;
const LOOP = readFileSync(new URL("../../../../working/home+user-commandagi+examples/media/code/Loop.mus.tsx", import.meta.url), "utf8");
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is ${b}`);

test("a song of typed notes: each track is a part, each note at its seconds, as typed", () => {
  const g = run(LOOP, "Loop.mus.tsx");
  assert.equal(scoreOf(g), null, "a song of tracks alone has no score");
  const p = performanceOf(g);
  assert.deepEqual(p.parts.map((x) => [x.id, x.name]), [["track_Keys", "Keys"], ["track_Bass", "Bass"]]);
  // 96 beats a minute: a beat is 0.625 s, and the four bars last 10 s.
  near(p.duration, 10);
  const [keys, bass] = p.parts as [(typeof p.parts)[0], (typeof p.parts)[0]];
  assert.deepEqual(keys.notes, [
    { t: 0, dur: 0.625, pitch: 60, vel: 0.8 },
    { t: 0.625, dur: 0.625, pitch: 64, vel: 0.75 },
    { t: 1.25, dur: 1.25, pitch: 67, vel: 0.75 },
  ]);
  assert.deepEqual(bass.notes!.map((n) => [n.t, n.pitch]), [[2.5, 45], [3.125, 48], [3.75, 50], [4.375, 52]]);
  // An instrument and an effect are the kernel's specs as the code writes them; a preset's name becomes its fields.
  assert.deepEqual(keys.instrument, { kind: "subtractive", oscillators: [{ shape: "triangle" }], release: 0.4 });
  assert.deepEqual(bass.instrument, presets.synthBass);
  assert.deepEqual(keys.effects, [{ kind: "reverb", mix: 0.25 }]);
  assert.equal(bass.gainDb, -3);
  assert.equal(p.master, undefined);
  assert.deepEqual(mediaOf(p), []);

  // The mixer: a solo mutes the other parts.
  const solo = performanceOf(setTrackParams(g, listTracks(g)[1]!.trackId, { solo: true }));
  assert.deepEqual(solo.parts.map((x) => !!x.mute), [true, false]);

  const pcm = render(p, { to: 1.5 });
  assert.ok(pcm.lufs > -40 && pcm.lufs < 0, `the first bar sounds (${pcm.lufs} LUFS)`);
});

test("a recording's voice taken out and kept on two tracks: <voiceRemove> and <voiceIsolate> are the kernel's, and the two add up to the recording", () => {
  const source = `
export default () => (
  <song name="Take" tempo={120} meter="4/4" bars={2}>
    <track name="Instrumental">
      <voiceRemove lowHz={150} />
      <clip name="take" src="media/take.wav" start={0} length={4} />
    </track>
    <track name="Voice">
      <voiceIsolate lowHz={150} />
      <clip name="take" src="media/take.wav" start={0} length={4} />
    </track>
  </song>
);`;
  const p = performanceOf(run(source, "Take.mus.tsx"));
  assert.deepEqual(p.parts.map((x) => x.effects), [[{ kind: "voiceRemove", lowHz: 150 }], [{ kind: "voiceIsolate", lowHz: 150 }]]);
  // A centred tone that slides (a voice's place and movement) over a noise in one channel.
  const fs = 48000, n = 2 * fs;
  let phase = 0, seed = 3;
  const left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    phase += (2 * Math.PI * (330 + 20 * Math.sin((2 * Math.PI * 5.5 * i) / fs))) / fs;
    const tone = 0.2 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase));
    left[i] = tone + 0.1 * (((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1);
    right[i] = tone;
  }
  const media = { "media/take.wav": { sampleRate: fs, channels: [left, right] } };
  const both = render({ ...p, duration: 2 }, { media });
  let worst = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(both.channels[c]![i]! - [left, right][c]![i]!));
  assert.ok(worst < 1e-4, `the instrumental and the voice add up to the take, on time, within ${worst}`);
  const voice = render({ ...p, duration: 2, parts: [p.parts[1]!] }, { media });
  const energy = (x: Float32Array, from: number) => x.subarray(from).reduce((s, v) => s + v * v, 0);
  // The voice track holds most of the centred tone, and little of the noise that is in one channel only.
  const diff = Float32Array.from(voice.channels[0]!.subarray(0, n), (v, i) => v - voice.channels[1]![i]!);
  assert.ok(energy(diff, fs / 2) < 0.2 * energy(Float32Array.from(left, (v, i) => v - right[i]!), fs / 2), "the one-channel noise is mostly not the voice");
});

test("a separation where a call must answer soon is bounded by the recording's seconds, and refused past them with the command", async () => {
  const silence = (seconds: number) => ({ sampleRate: 8000, channels: [new Float32Array(seconds * 8000), new Float32Array(seconds * 8000)] });
  const place = (seconds: number, renderSeconds?: number) => ({ name: () => "Song", sound: async () => silence(seconds), ...(renderSeconds ? { renderSeconds } : {}) });
  await assert.rejects(separateSound({ sound: "take.wav" }, place(31, 30)), /take\.wav is 31 s of sound, and one separation here is at most 30 s\. Separate it on a computer, in a process of its own: commandagi music separate take\.wav/);
  await assert.rejects(separateSound({ sound: "take.wav" }, place(61)), /at most 60 s/);
  const { files, facts } = await separateSound({ sound: "media/take.wav", stems: ["voice", "other"] }, { ...place(61), ownProcess: true });
  assert.deepEqual(files.map((f) => f.name), ["take.voice.wav", "take.other.wav"]);
  assert.deepEqual((facts.stems as { levelDb: number | null }[]).map((s) => s.levelDb), [null, null], "silence has no level");
});

const AIR = `
export default () => (
  <song name="Air" key="D minor" meter="3/4" tempo={90} seed={3} volumeDb={-2}>
    <player name="violin" family="strings" place={{ azimuth: -25, distance: 3 }} gainDb={-4}>
      <instrument kind="measured" preset="violin" />
      <send bus="hall" gainDb={-10} />
    </player>
    <player name="cello" family="strings">
      <instrument preset="cello" />
      <eq bands={[{ type: "lowShelf", hz: 250, gainDb: 2 }]} />
    </player>
    <motif name="head" notes="1:4 2:8 3 5:4" />
    <section name="A" bars={4} harmony="i | iv | V7 | i" dynamics="mp">
      <tempo at="4" to={60} over={3} shape="ritardando" />
      <phrase bars="1-4" dynamics="p < f > p" />
      <voice player="violin" role="melody" octave={5}>
        <use motif="head" />
        <use motif="head" transform={[{ op: "transpose", steps: 1 }]} />
        <notes line="5:4 4 #7,:4" />
        <notes line="1:2." />
      </voice>
      <voice player="cello" role="bass" octave={3}>
        <accompany pattern="roots" />
      </voice>
    </section>
    <bus name="hall" gainDb={-3}>
      <reverb preset="hall" mix={1} />
    </bus>
    <room size={[9, 14, 6]} rt60={{ low: 1.4, mid: 1.1, high: 0.7 }} />
    <master targetLufs={-18}>
      <compressor thresholdDb={-20} ratio={2} />
    </master>
    <track name="Bell" pan={0.3} out="hall">
      <instrument kind="measured" preset="glockenspiel" />
      <delay time={0.5} mix={0.2} />
      <clip name="Bell 1" start={0} length={12}>
        <note pitch="D6" start={0} duration={1} velocity={0.5} />
        <note pitch="A5" start={9} duration={1} velocity={0.5} />
        <note pitch="D6" start={11} duration={1} velocity={0.5} />
      </clip>
    </track>
  </song>
);`;

test("a song with structure: players are parts through perform, typed notes follow the score's time, the mix is the kernel's", () => {
  const g = run(AIR, "Air.mus.tsx");
  const score = scoreOf(g)!;
  assert.deepEqual([score.key, score.meter, score.tempo, score.seed], ["D minor", "3/4", 90, 3]);
  assert.deepEqual(score.players.map((x) => [x.name, x.instrument!.kind, x.instrument!.table]), [["violin", "measured", "violin"], ["cello", "measured", "cello"]]);
  assert.deepEqual(score.sections[0]!.voices![0]!.content!.map((c) => c.type), ["use", "use", "notes", "notes"]);

  const p = performanceOf(g);
  assert.deepEqual(p.parts.map((x) => x.id), ["violin", "cello", "track_Bell"]);
  const [violin, cello, bell] = p.parts as [(typeof p.parts)[0], (typeof p.parts)[0], (typeof p.parts)[0]];
  assert.ok(violin.notes!.length >= 11 && cello.notes!.length >= 4);
  assert.deepEqual([violin.place, violin.gainDb, violin.sends], [{ azimuth: -25, distance: 3 }, -4, [{ bus: "hall", gainDb: -10 }]]);
  assert.deepEqual(cello.effects, [{ kind: "eq", bands: [{ type: "lowShelf", hz: 250, gainDb: 2 }] }]);
  // A player's notes are performed: no two of the violin's quarter notes last the same.
  const quarters = violin.notes!.filter((n) => n.dur > 0.4 && n.dur < 0.9).map((n) => n.dur);
  assert.ok(new Set(quarters.map((d) => d.toFixed(4))).size > 1, "the phrase arch and the rules move the lengths");

  // 12 quarter notes at 90 are 8 s; the ritardando in bar 4 makes the song longer, and the typed bell follows it.
  assert.ok(p.duration > 8.2 && p.duration < 10, `${p.duration} s`);
  const plain = (beat: number) => (beat * 60) / 90;
  assert.ok(Math.abs(bell.notes![0]!.t - plain(0)) < 0.05);
  assert.ok(bell.notes![2]!.t > plain(11) + 0.1, "beat 11 is inside the ritardando: later than at a steady 90");
  assert.ok(bell.notes![2]!.dur > bell.notes![0]!.dur + 0.05, "and a beat lasts longer there");
  // Typed notes are as typed: the pitch and the velocity, with no rule applied.
  assert.deepEqual(bell.notes!.map((n) => [n.pitch, n.vel]), [[86, 0.5], [81, 0.5], [86, 0.5]]);
  assert.equal(bell.instrument!.kind, "measured");
  assert.deepEqual([bell.pan, bell.out], [0.3, "hall"]);
  // An effect's fields are as written: a delay's time is seconds, and the kernel has the default of what is not said.
  assert.deepEqual(bell.effects, [{ kind: "delay", time: 0.5, mix: 0.2 }]);
  assert.deepEqual(bell.instrument, presets.glockenspiel);

  assert.deepEqual(p.buses, [{ id: "hall", effects: [{ kind: "reverb", preset: "hall", mix: 1 }], gainDb: -3 }]);
  assert.deepEqual(p.room, { size: [9, 14, 6], rt60: { low: 1.4, mid: 1.1, high: 0.7 } });
  // The master fader is a gain at the head of the master chain.
  assert.deepEqual(p.master, { targetLufs: -18, effects: [{ kind: "gain", gainDb: -2 }, { kind: "compressor", thresholdDb: -20, ratio: 2 }] });
  assert.equal(p.seed, 3);
  assert.deepEqual(performanceOf(g), p, "the same song is the same performance");

  const pcm = render(p, { to: 2 });
  assert.ok(Math.abs(pcm.lufs - -18) < 0.5, `the master brings the span to its target (${pcm.lufs} LUFS)`);
});

test("what a song cannot mean is refused by the element's name", () => {
  const song = (attrs: string, body: string) => () => performanceOf(run(`export default () => (<song ${attrs}>${body}</song>);`));
  const section = `<section name="A" bars={1} harmony="i"><voice player="v"><notes line="1:1" /></voice></section>`;
  assert.throws(song(`meter="4/4"`, `<player name="v" family="strings" />${section}`), /a song with sections names its key/);
  assert.throws(song(`key="C"`, `<player name="v" family="strings"><instrument preset="theremin" /></player>${section}`), /"theremin" is not a preset \(nylonGuitar, /);
  assert.throws(song(`key="C"`, `<player name="v" family="voice" />${section}`), /names no instrument, and the family voice has none/);
  assert.throws(song(`key="C"`, `<player name="v" />${section}`), /<player name="v"> names its family/);
  assert.throws(song(`key="C"`, `<player name="v" family="strings" />`), /no <section> uses it/);
  assert.throws(song(``, `<track name="T" out="hall"><instrument preset="harp" /></track>`), /the track "T" feeds the bus "hall", which the song does not declare/);
  assert.throws(song(``, `<track name="T"><instrument kind="string" preset="marimba" /></track>`), /the track "T"'s instrument: the preset marimba is a measured, not a string/);
  assert.throws(song(``, `<track name="T"><instrument preset="theremin" /></track>`), /the track "T"'s instrument: "theremin" is not a preset \(nylonGuitar, /);
  // The two tags the kernel's kinds replaced, and the fields the five effects had beside the kernel's, are not read.
  assert.throws(song(``, `<track name="T"><synth wave="triangle" /></track>`), /<synth> is not read on a <track>/);
  assert.throws(song(``, `<track name="T"><sampler src="a.wav" /></track>`), /<sampler> is not read on a <track>/);
  assert.throws(song(`key="C" tempo={[{ atBeat: 0, bpm: 90 }, { atBeat: 8, bpm: 60 }]}`, `<player name="v" family="strings" />${section}`), /a section changes it/);
});

test("an effect's sidechain names a track by its name: the kernel hears that part, and the pad ducks under the kick", () => {
  const code = (key: string) =>
    run(`export default () => (
  <song name="Pump" tempo={120} bars={1}>
    <track name="Pad">
      <instrument kind="subtractive" />
      <duck sidechain="${key}" amountDb={9} />
      <clip name="Pad 1" start={0} length={4}><note pitch={57} start={0} duration={4} velocity={0.8} /></clip>
    </track>
    <track name="Kick">
      <instrument preset="drumKit" />
      <clip name="Kick 1" start={0} length={4}><note pitch={36} start={1} duration={0.25} velocity={1} /></clip>
    </track>
  </song>
);`);
  const p = performanceOf(code("Kick"));
  const [pad, kick] = p.parts as [(typeof p.parts)[0], (typeof p.parts)[0]];
  assert.deepEqual(pad.effects, [{ kind: "duck", sidechain: kick.id, amountDb: 9 }]);
  const stem = render(p, { stems: true }).stems![pad.id]!.channels[0]!;
  const level = (t: number) => {
    let sum = 0;
    for (let i = Math.round(t * 48000); i < Math.round((t + 0.02) * 48000); i++) sum += stem[i]! ** 2;
    return 10 * Math.log10(sum);
  };
  // The kick is on beat 1 (0.5 s): the pad is 9 dB down just after it, against just before it.
  assert.ok(Math.abs(level(0.51) - level(0.47) + 9) < 1, `${(level(0.51) - level(0.47)).toFixed(2)} dB`);
  assert.throws(() => performanceOf(code("Kik")), /the part "Pad"'s duck listens to "Kik", which the song does not have \(tracks and players: Pad, Kick; buses: none\)/);
});

test("an audio clip's stretch and reverse are the kernel's, and a loop's pass is the stretched file", () => {
  const g = run(`export default () => (
  <song name="Swell" tempo={120} bars={2}>
    <track name="Swell"><clip src="media/hit.wav" start={0} length={8} stretch={2} stretchMode="wsola" reverse loop /></track>
    <track name="Dry"><clip src="media/hit.wav" start={0} length={1} /></track>
  </song>
);`);
  const p = performanceOf(g, { mediaSeconds: { "media/hit.wav": 1.5 } });
  // 8 beats at 120 are 4 s; the 1.5 s file stretched twice is a pass of 3 s: two clips.
  assert.deepEqual(p.parts[0]!.clips, [
    { t: 0, src: "media/hit.wav", dur: 3, stretch: 2, stretchMode: "wsola", reverse: true },
    { t: 3, src: "media/hit.wav", dur: 1, stretch: 2, stretchMode: "wsola", reverse: true },
  ]);
  assert.deepEqual(p.parts[1]!.clips, [{ t: 0, src: "media/hit.wav", dur: 0.5 }]);
  assert.throws(() => run(`export default () => (<song name="S"><track name="T"><clip src="media/hit.wav" stretch={9} /></track></song>);`), /stretch is at most 4/);
});

test("a track of a sampled instrument: the song names the set, and the song's sound files are the recordings its notes play, by address", () => {
  const g = run(`export default () => (
  <song name="Keys" tempo={120} bars={1}>
    <track name="Keys">
      <instrument kind="sampled" set="grandPiano" brightness={-2} />
      <clip name="Keys 1" start={0} length={4}>
        <note pitch={60} start={0} duration={1} velocity={0.9} />
        <note pitch={72} start={1} duration={1} velocity={0.3} />
      </clip>
    </track>
  </song>
);`);
  const p = performanceOf(g);
  assert.deepEqual(p.parts[0]!.instrument, { kind: "sampled", set: "grandPiano", brightness: -2 });
  // The hard C4 and the soft C5, each with the recording beside it that a repeated note may borrow: four of the set's 90.
  const files = mediaOf(p);
  assert.equal(files.length, 4);
  assert.ok(files.every((src) => src.startsWith("cloud://home/user-commandagi/assets/instruments/grandPiano/") && src.endsWith(".wav")), files.join(" "));
  assert.ok(files.includes("cloud://home/user-commandagi/assets/instruments/grandPiano/60-3.wav") && files.includes("cloud://home/user-commandagi/assets/instruments/grandPiano/72-1.wav"), files.join(" "));
});

test("a track of a set written in the song: the set is a constant of the code, and its recordings are files beside the song", () => {
  const g = run(`const keys = {
  name: "rest-struck",
  role: "melodic",
  held: false,
  layers: [1],
  folder: "Song.instruments/rest-struck",
  zones: [
    { file: "own-060-1.wav", root: 60.02, layer: 0, gainDb: 3, seconds: 1.2, attack: 0.01, fall: -20 },
    { file: "own-064-1.wav", root: 64, layer: 0, gainDb: 2, seconds: 1.1, attack: 0.01, fall: -22 },
    { file: "fill-072.wav", root: 72, layer: 0, gainDb: 0, seconds: 4, attack: 0.01, fall: -8 },
  ],
};
const trackKeys = { kind: "sampled", set: keys, brightness: -3 };
export default () => (
  <song name="Song" tempo={120} bars={1}>
    <track name="Keys">
      <instrument {...trackKeys} />
      <clip name="Keys 1" start={0} length={4}>
        <note pitch={61} start={0} duration={1} velocity={0.9} />
      </clip>
    </track>
  </song>
);`);
  const p = performanceOf(g);
  const spec = p.parts[0]!.instrument as { kind: string; set: { name: string; zones: unknown[] }; brightness: number };
  assert.equal(spec.kind, "sampled");
  assert.equal(spec.set.name, "rest-struck");
  assert.equal(spec.set.zones.length, 3);
  assert.equal(spec.brightness, -3);
  // The note's recording (C4's, a semitone up) and the one beside it that a repeated note may borrow: refs from
  // the song's file, and nothing of the library's address.
  assert.deepEqual(mediaOf(p), ["Song.instruments/rest-struck/own-060-1.wav", "Song.instruments/rest-struck/own-064-1.wav"]);
});

test("a song with an effect that counts in beats carries the song's beats; a song without one does not", () => {
  const song = (effect: string) =>
    performanceOf(
      run(`export default () => (
  <song name="Beats" tempo={100} bars={1}>
    <track name="Keys"><instrument preset="electricPiano" />${effect}<clip name="K" start={0} length={4}><note pitch={60} start={0} duration={4} velocity={0.8} /></clip></track>
  </song>
);`),
    );
  const beats = song(`<stutter every={2} />`).beats!;
  near(beats[1]!, 0.6);
  near(beats[4]!, 2.4);
  assert.equal(song(`<reverb />`).beats, undefined);
});
