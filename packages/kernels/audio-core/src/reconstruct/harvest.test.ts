// A song's own instruments (harvest.ts): the notes found in a stem are described, grouped by how they sound, and
// the cleanest of each group are cut out as a sample set that the `sampled` kind plays. Every sound here is made
// in the test by the kernel's own instruments (tables read from recordings anyone may use): no recording of a
// song is in the repository.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/reconstruct/harvest.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import "../instruments/index";
import "../effects/index";
import { f0 } from "../analysis/pitch";
import { zoneKey } from "../instruments/sampled";
import type { SampleSet, SampleZone } from "../instruments/sampled/types";
import type { NoteEvent, Pcm } from "../performance";
import { createRenderer, render } from "../render";
import { CLEAN, describeNotes, describeTone, groupNotes, readingDistance, songInstruments, type LibrarySet, type SongNote } from "./harvest";

const SR = 44100;
const hz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
type Played = SongNote & { who: number };

/** A stem of several instruments, each playing its own line: the notes as a reconstruction would give them. */
function stem(lines: { preset: string; notes: { t: number; dur: number; pitch: number; vel?: number }[] }[], seconds: number): { pcm: Pcm; notes: Played[] } {
  const out = render({ duration: seconds, seed: 1, parts: lines.map((l, i) => ({ id: `p${i}`, instrument: { preset: l.preset } as never, notes: l.notes.map((n) => ({ vel: 0.8, ...n })) })) }, { sampleRate: SR, to: seconds });
  return { pcm: { sampleRate: SR, channels: out.channels }, notes: lines.flatMap((l, who) => l.notes.map((n) => ({ t: n.t, dur: n.dur, pitch: n.pitch, hz: hz(n.pitch), who }))) };
}

const SCALE = [48, 52, 55, 60, 64, 67, 72];
const line = (count: number, every: number, dur: number, from = 0.3, up = 0, step = 3) => Array.from({ length: count }, (_, i) => ({ t: from + i * every, dur, pitch: SCALE[(i * step) % SCALE.length]! + up, vel: 0.6 + (0.3 * ((i * 5) % 4)) / 4 }));

test("a piano and a string section in one stem are two instruments, and a piano alone is one", () => {
  const two = stem([{ preset: "grandPiano", notes: line(24, 0.5, 0.45) }, { preset: "stringSection", notes: line(24, 0.5, 0.9, 0.47, 12, 5) }], 14);
  const made = songInstruments(two.pcm, two.notes);
  assert.equal(made.instruments.length, 2, JSON.stringify(made.grouping.tried));
  // Each instrument holds the notes of one player, nine in ten.
  for (const inst of made.instruments) {
    const players = [0, 1].map((who) => inst.notes.filter((i) => two.notes[i]!.who === who).length);
    assert.ok(Math.max(...players) >= 0.9 * inst.notes.length, `${inst.name}: ${players.join(" and ")}`);
  }
  // The piano's notes fall and the strings' hold: one set plays its recordings as they are, the other repeats them.
  const struck = made.instruments.find((i) => !i.profile.holds)!, held = made.instruments.find((i) => i.profile.holds)!;
  assert.ok(struck && held, made.instruments.map((i) => `${i.name} falls ${i.profile.fall}`).join(", "));
  assert.ok(two.notes[struck.notes[0]!]!.who === 0 && two.notes[held.notes[0]!]!.who === 1);
  assert.ok(struck.set.zones.every((z) => z.fall !== undefined && z.loop === undefined) && !struck.set.held);
  assert.ok(held.set.held && held.set.zones.some((z) => z.loop !== undefined), JSON.stringify(held.set.zones));
  // A loop leaves the voice room to join its end to what is before its start: it starts a fifth of a second after
  // the note has risen where the recording holds for 0.6 s after that.
  for (const z of held.set.zones) if (z.loop && (z.tail ?? z.seconds) - z.attack >= 0.6) assert.ok(z.loop[0] - z.attack >= 0.2, JSON.stringify(z));
  for (const preset of ["grandPiano", "flute", "fingerBass"]) {
    const one = stem([{ preset, notes: line(24, 0.5, 0.45) }], 13);
    const alone = songInstruments(one.pcm, one.notes);
    assert.equal(alone.instruments.length, 1, `${preset}: ${JSON.stringify(alone.grouping.tried)}`);
  }
});

// A ballad of eight bars: a piano strikes each chord twice a bar and plays short notes over it. On 2026-11-14 its
// short notes read as another instrument than its chords (a note's fall was read through its let-go).
test("a dense piano part is one instrument whatever its notes' lengths, and a choir that holds chords under it is a second", () => {
  const chords = [[50, 57, 60, 65], [48, 55, 60, 64], [46, 53, 57, 62], [41, 53, 57, 60]];
  const piano = Array.from({ length: 8 }, (_, bar) => {
    const c = chords[bar % 4]!, at = 0.3 + bar * 2.4;
    return [...[0, 1.2].flatMap((half) => c.map((p, i) => ({ t: at + half + 0.012 * i, dur: 1.1, pitch: p + 12, vel: 0.7 }))), ...[0.6, 0.9, 1.8, 2.1].map((dt, i) => ({ t: at + dt, dur: 0.3, pitch: c[(i + 1) % 4]! + 24, vel: 0.6 }))];
  }).flat();
  const choir = Array.from({ length: 8 }, (_, bar) => {
    const c = chords[bar % 4]!;
    return [c[0]! + 7, c[1]! + 2, c[3]! + 14].map((pitch, i) => ({ t: 0.45 + bar * 2.4 + 0.02 * i, dur: 2.2, pitch, vel: 0.6 }));
  }).flat();
  const one = stem([{ preset: "grandPiano", notes: piano }], 20);
  assert.equal(songInstruments(one.pcm, one.notes).instruments.length, 1);
  const two = stem([{ preset: "grandPiano", notes: piano }, { preset: "choirAah", notes: choir }], 20);
  const made = songInstruments(two.pcm, two.notes);
  assert.equal(made.instruments.length, 2, JSON.stringify(made.grouping.tried));
  const held = made.instruments.find((i) => i.profile.holds)!, struck = made.instruments.find((i) => !i.profile.holds)!;
  assert.ok(held && struck);
  assert.ok(held.notes.filter((i) => two.notes[i]!.who === 1).length >= 0.8 * held.notes.length && struck.notes.every((i) => two.notes[i]!.who === 0), `${held.notes.length} held, ${struck.notes.length} struck`);
});

test("a note heard alone is cleaner than the same note under a chord, and only clean notes are harvested", () => {
  // Six piano notes alone, then six under a chord of the organ that holds their own pitch and its fifth.
  const alone = Array.from({ length: 6 }, (_, i) => ({ t: 0.3 + i * 0.8, dur: 0.6, pitch: 60 + i }));
  const under = Array.from({ length: 6 }, (_, i) => ({ t: 5.5 + i * 0.8, dur: 0.6, pitch: 60 + i }));
  const chords = under.flatMap((n) => [0, 7, 12].map((up) => ({ t: n.t - 0.05, dur: 0.7, pitch: n.pitch + up, vel: 1 })));
  const s = stem([{ preset: "grandPiano", notes: [...alone, ...under] }, { preset: "pipeOrgan", notes: chords }], 11);
  const readings = describeNotes(s.pcm, s.notes);
  const clean = (from: number, to: number) => readings.slice(from, to).map((r) => r.clean);
  assert.ok(Math.min(...clean(0, 6)) > 0.7, `alone: ${clean(0, 6).join(" ")}`);
  // Under the chord most are not clean enough to be recordings, and none is as clean as a note alone.
  assert.ok(clean(6, 12).sort((a, b) => a - b)[3]! < CLEAN && Math.max(...clean(6, 12)) < 0.6 * Math.min(...clean(0, 6)), `under a chord: ${clean(6, 12).join(" ")}`);
  // A note alone falls as a piano's does; under the organ its reading is not believed (`alone` under a half).
  assert.ok(readings.slice(0, 6).every((r) => r.fall < -12 && r.alone > 0.9), JSON.stringify(readings.slice(0, 6).map((r) => [r.fall, r.alone])));
  assert.ok(readings.slice(6, 12).every((r) => r.alone < 0.5), JSON.stringify(readings.slice(6, 12).map((r) => r.alone)));
  // The notes of both players are given: a note is clean against the notes that are known.
  const piano = songInstruments(s.pcm, s.notes).instruments.find((i) => !i.profile.holds)!;
  // The cleanest are taken first: the six notes alone, each the first recording of its pitch.
  assert.ok(piano.harvested.length >= 6 && piano.harvested.slice(0, 6).every((h) => h.note < 6 && h.file.endsWith("-1.wav")), JSON.stringify(piano.harvested.map((h) => [h.note, h.file])));
  // A note that sounds alone is cut out as the stem itself: its recording is the stem's samples from its start.
  const first = piano.harvested.find((h) => h.note === 0)!;
  const cut = piano.files[first.file]!.channels[0]!, from = s.pcm.channels[0]!;
  let best = 0;
  for (let lag = Math.round(0.28 * SR); lag < Math.round(0.31 * SR); lag += 8) {
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < Math.round(0.3 * SR); i++) {
      ab += cut[i]! * from[lag + i]!;
      aa += cut[i]! ** 2;
      bb += from[lag + i]! ** 2;
    }
    best = Math.max(best, ab / Math.sqrt(aa * bb));
  }
  assert.ok(best > 0.98, `the cut note is ${best.toFixed(3)} like the stem`);
});

/** A library set made in the test: three notes of a preset, as a set's recordings. */
function librarySet(name: string, preset: string, held: boolean, roots: number[]): LibrarySet {
  const sounds = new Map<string, Pcm>();
  const zones: SampleZone[] = roots.map((root) => {
    const out = render({ duration: 2, seed: 1, parts: [{ id: "a", instrument: { preset } as never, notes: [{ t: 0.005, dur: 1.6, pitch: root, vel: 0.9 }] }] }, { sampleRate: SR, to: 2.4 });
    sounds.set(`${root}.wav`, { sampleRate: SR, channels: out.channels });
    return { file: `${root}.wav`, root, layer: 0, gainDb: 0, seconds: 2.4, attack: 0.02, ...(held ? { loop: [0.8, 1.4] as const, tail: 1.6 } : { fall: -10 }) };
  });
  const set: SampleSet = { name, title: name, family: held ? "organ" : "keys", sound: "acoustic", role: "melodic", held, damped: !held, release: 0.3, layers: [1], velocityCurve: 1.2, low: 36, high: 96, zones, source: { name: `the test's ${preset}`, url: "", licence: "made in the test" }, bytes: 0 };
  return { set, sound: (zone) => sounds.get(zone.file) };
}

test("a pitch the song never plays clean is filled from the nearest library set of its kind, and the fill is measured", () => {
  // A piano plays about middle C; two octaves up it plays only three notes.
  const low = Array.from({ length: 10 }, (_, i) => ({ t: 0.3 + i * 0.7, dur: 0.6, pitch: 58 + (i % 5) }));
  const high = [84, 86, 88].map((pitch, i) => ({ t: 7.6 + i * 0.3, dur: 0.1, pitch }));
  const s = stem([{ preset: "grandPiano", notes: [...low, ...high] }], 9.5);
  const library = [librarySet("testHarp", "harp", false, [48, 60, 72, 84]), librarySet("testOrgan", "pipeOrgan", true, [48, 60, 72, 84])];
  const made = songInstruments(s.pcm, s.notes, { library, folder: "Song.instruments", name: "rest" });
  const inst = made.instruments[0]!;
  assert.equal(made.instruments.length, 1);
  // A struck group is filled from a struck set: the organ holds its notes.
  assert.equal(inst.nearest?.set, "testHarp");
  assert.equal(inst.set.folder, "Song.instruments/rest-struck");
  assert.equal(inst.set.family, "keys");
  // The high notes are too short to be recordings (0.1 s): what plays them is the library's note about them.
  assert.ok(inst.harvested.every((h) => h.pitch < 70), JSON.stringify(inst.harvested.map((h) => h.pitch)));
  assert.ok(inst.filled.some((f) => f.pitch === 84 && f.from === "testHarp/84.wav"), JSON.stringify(inst.filled));
  assert.ok(inst.set.zones.some((z) => z.file === "fill-084.wav" && z.root === 84));
  // No fill takes the place of a harvested note: none is within the reach of one.
  for (const f of inst.filled) assert.ok(inst.harvested.every((h) => Math.abs(h.pitch - f.pitch) > inst.measure.reach / 2), JSON.stringify([f, inst.measure]));
  // The measure says how far a neighbour reaches and whether the reshaped note is nearer than the set's own.
  assert.ok(inst.measure.library && inst.measure.library.notes >= 5 && inst.measure.own.length >= 1, JSON.stringify(inst.measure));
  assert.equal(inst.measure.reshaped, inst.measure.library!.reshaped <= inst.measure.library!.raw);
  // The set says where its sounds are from: the recording, and the library's source for the fills.
  assert.match(inst.set.source.name, /notes cut from it; fills from the test's harp/);
  // Reshaped toward the group, the harp's note is nearer to the group's profile than the harp's own note.
  const raw = describeTone(library[0]!.sound(library[0]!.set.zones[3]!)!, hz(84));
  const filled = describeTone(inst.files["fill-084.wav"]!, hz(84));
  if (inst.measure.reshaped) assert.ok(readingDistance(filled, inst.profile) < readingDistance(raw, inst.profile), `${readingDistance(filled, inst.profile)} against ${readingDistance(raw, inst.profile)}`);
});

test("the song's own set plays: a note between two harvested notes sounds its pitch, and 48 notes render faster than they sound", () => {
  const s = stem([{ preset: "grandPiano", notes: Array.from({ length: 8 }, (_, i) => ({ t: 0.3 + i * 0.9, dur: 0.8, pitch: 55 + 3 * i })) }], 8);
  const inst = songInstruments(s.pcm, s.notes, { folder: "Song.instruments" }).instruments[0]!;
  const media = Object.fromEntries(inst.set.zones.map((z) => [zoneKey(inst.set, z), inst.files[z.file]!]));
  assert.ok(Object.keys(media).every((key) => key.startsWith("Song.instruments/song-struck/own-")), Object.keys(media).join(" "));
  const spec = { kind: "sampled", set: inst.set, humanize: 0 } as never;
  // 62 is between the harvested 61 and 64.
  const out = render({ duration: 1, seed: 1, parts: [{ id: "a", instrument: spec, notes: [{ t: 0, dur: 0.8, pitch: 62, vel: 0.8 }] }] }, { sampleRate: SR, media, to: 1 });
  const track = f0({ sampleRate: SR, channels: [out.channels[0]!.subarray(Math.round(0.1 * SR), Math.round(0.5 * SR))] });
  const voiced = Array.from(track.pitch).filter((p) => p > 0).sort((a, b) => a - b);
  assert.ok(voiced.length > 0 && Math.abs(voiced[voiced.length >> 1]! - 62) < 0.35, `read ${voiced[voiced.length >> 1]}`);
  const notes: NoteEvent[] = Array.from({ length: 48 }, (_, i) => ({ t: 0, dur: 2, pitch: 48 + (i % 30), vel: 0.6 }));
  const renderer = createRenderer({ duration: 2, seed: 1, parts: [{ id: "a", instrument: spec, notes }] }, { sampleRate: 48000, media });
  const left = new Float32Array(128), right = new Float32Array(128);
  const started = performance.now();
  for (let b = 0; b < Math.round((1.5 * 48000) / 128); b++) renderer.process(left, right, 128);
  const seconds = (performance.now() - started) / 1000;
  assert.ok(seconds < 1.5, `1.5 s of 48 voices took ${seconds.toFixed(2)} s`);
});

test("notes that say nothing of how they sound are one group", () => {
  const s = stem([{ preset: "grandPiano", notes: line(5, 0.5, 0.45) }], 4);
  const readings = describeNotes(s.pcm, s.notes);
  assert.deepEqual(groupNotes(readings, s.notes), { assign: [0, 0, 0, 0, 0], groups: 1, tried: [] });
});
