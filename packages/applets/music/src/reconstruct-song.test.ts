// A recording written as a song: the time the song declares. A recording whose first downbeat is late (a pickup,
// a breath, the cut of a longer file) must not declare that span as a whole bar: on 2026-11-12 a cut of a
// commercial song with its first downbeat at 0.26 s declared 934.94 bpm, the tempo of four beats in 0.26 s.
import { test } from "node:test";
import assert from "node:assert/strict";
import { record, referenceCase } from "../../../kernels/audio-core/src/reconstruct/reference";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import { reconstructSong, songBars } from "./reconstruct-song";
import { perform } from "./compose";
import { mediaOf, performanceOf } from "./performance";
import { renderSong, soundOf } from "./sound";

test("a song whose first downbeat is late declares the tempo of its bars, and its notes keep their beats", () => {
  // The band case plays at 110 bpm from 0.4 s: its first downbeat is 0.4 s into the recording.
  const c = referenceCase("band");
  const { answer, files } = reconstructSong(record(c), "Band", { passes: 0, residual: "none", instruments: "nearest" });
  const declared = answer.declared as { tempo: number; meter: string };
  assert.ok(Math.abs(declared.tempo / c.bpm - 1) < 0.03, `declared ${declared.tempo} bpm for ${c.bpm}`);
  // The first bass note, heard on the first downbeat, starts a bar.
  const text = new TextDecoder().decode(files[0]!.bytes);
  const starts = [...text.matchAll(/<note pitch=\{45\} start=\{([\d.]+)\}/g)].map((m) => Number(m[1]));
  assert.ok(starts.length > 0, "the bass's A2");
  const first = Math.min(...starts);
  const beats = Number(declared.meter.split("/")[0]);
  assert.ok(Math.abs(first / beats - Math.round(first / beats)) * beats < 0.15, `the first A2 at beat ${first}`);
});

// On 2026-11-13 the owner's song 4 declared 191 bpm, the tempo of its first heard bar (a short one), where the
// whole excerpt reads 166. The song declares the excerpt's tempo; a bar of another tempo says its own, so every bar
// still starts at the second it was heard.
test("a song whose first bar is short declares the excerpt's tempo, and its bars start where they were heard", () => {
  const bar = (60 * 4) / 166;
  const downbeats = [0.5, 0.5 + (60 * 4) / 191, ...Array.from({ length: 6 }, (_, i) => 0.5 + (60 * 4) / 191 + (i + 1) * bar)];
  const beats = downbeats.flatMap((d, i) => (i + 1 < downbeats.length ? [0, 1, 2, 3].map((k) => d + (k * (downbeats[i + 1]! - d)) / 4) : [d]));
  const { bars, offset, tempo } = songBars({ tempo: { bpm: 166 }, beats, downbeats }, downbeats.at(-1)! + bar, 4);
  assert.equal(tempo, 166);
  // The lead-in is a bar at the excerpt's tempo, not at the first heard bar's.
  assert.ok(Math.abs(bars[0]!.bpm - 166) < 0.01 && bars[0]!.heard === -1, JSON.stringify(bars[0]));
  assert.ok(Math.abs(bars[1]!.bpm - 191) < 0.01, JSON.stringify(bars[1]));
  // Declared as the song writes it (the tempo, and a <tempo> at each bar of another), each bar starts at its second.
  const tempoChanges = bars.flatMap((b, i) => (b.bpm !== (i > 0 ? bars[i - 1]!.bpm : tempo) ? [{ at: String(i + 1), to: b.bpm }] : []));
  const done = perform({ key: "C", meter: "4/4", tempo, rules: { phraseArch: 0, finalRitard: 0, timingVariation: 0 }, players: [{ name: "p", family: "keyboard" }], sections: [{ name: "A", bars: bars.length, tempoChanges, voices: [{ player: "p", content: [{ type: "notes", line: Array(bars.length).fill("1:1").join(" ") }] }] }] });
  const starts = done.parts[0]!.notes!.map((n) => n.t);
  for (let i = 1; i < bars.length - 1; i++) assert.ok(Math.abs(starts[i]! - offset - downbeats[i - 1]!) < 0.002, `bar ${i + 1} at ${starts[i]! - offset} s, heard at ${downbeats[i - 1]} s`);
});

// On 2026-11-12 a reconstruction gave its drums a recorded attack in a tone of `tones`; the song named the attack by
// the reconstruction's key ("drums:0") and not by its file, so the song did not render.
test("every sound a written song plays is one of the files written beside it", () => {
  const { files } = reconstructSong(record(referenceCase("band")), "Band", { passes: 0, residual: "none", instruments: "nearest" });
  const text = new TextDecoder().decode(files[0]!.bytes);
  const written = new Set(files.slice(1).map((f) => f.name));
  const named = [...text.matchAll(/src: "([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(named.length > 0, "the band's attacks are recorded");
  for (const src of named) assert.ok(written.has(src), `the song plays "${src}", which is not one of ${[...written].join(", ")}`);
});

test("the media of a performance include the attack of each tone", () => {
  const part = { id: "drums", instrument: { kind: "additive", partials: [], tones: [{ partials: [], transient: { src: "Song.drums_0.wav" } }] }, notes: [] };
  assert.deepEqual(mediaOf({ parts: [part] } as unknown as Parameters<typeof mediaOf>[0]), ["Song.drums_0.wav"]);
});

// A song is played by real instruments: each track's instrument is a preset of the library by name, with the fields
// tuned to the recording, and the song as written renders.
test("a song written with real instruments names a preset on every track, and renders", async () => {
  const { files, answer } = reconstructSong(record(referenceCase("duo")), "Duo", { passes: 0, residual: "none" });
  const source = new TextDecoder().decode(files[0]!.bytes);
  const tracks = answer.tracks as { name: string; instrument: string; family: string }[];
  assert.ok(tracks.length >= 2, JSON.stringify(tracks));
  for (const t of tracks) assert.ok(t.instrument && t.instrument !== "additive" && t.family, JSON.stringify(t));
  const presets = [...source.matchAll(/^  preset: "([^"]+)",$/gm)].map((m) => m[1]!);
  assert.deepEqual(presets.sort(), tracks.map((t) => t.instrument).sort());
  const graph = runCodeSource({ path: "Duo.mus.tsx", source, inputs: {} }).graph as OpGraph;
  // The song's tracks are the reconstruction's parts by id: a preset's noise is drawn from its part's id, so the
  // song plays the samples that were measured.
  const reported = (answer.report as { parts: { id: string }[] }).parts.map((p) => p.id);
  assert.deepEqual(performanceOf(graph).parts.map((p) => p.id).filter((id) => reported.includes(id)).sort(), reported.slice().sort());
  const bytes = new Map(files.map((f) => [f.name, f.bytes]));
  const { rendered } = await renderSong(graph, { to: 3 }, { name: () => "Duo", sound: async (path) => soundOf(path, bytes.get(path) ?? null) });
  const x = rendered.channels[0]!;
  assert.ok(Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length) > 1e-3, "the song sounds");
});

// Owner, 2026-11-14: "we need the ability to create instruments from a single song." Each part is played by a sample
// set cut from the recording's own notes; the set is written in the song's code and its recordings beside the song.
test("a song written with its own instruments names a set of its own on every track, with its recordings beside it, and renders", async () => {
  const { files, answer } = reconstructSong(record(referenceCase("duo")), "Duo", { passes: 0, residual: "none", instruments: "song" });
  const source = new TextDecoder().decode(files[0]!.bytes);
  const own = answer.own as { instruments: { name: string; harvested: { file: string; clean: number }[]; parts: string[] }[]; parts: { name: string; instrument: string; levelDb: number; library: { instrument: string } }[] };
  assert.ok(own.instruments.length >= 1 && own.parts.length >= 2, JSON.stringify(own));
  for (const part of own.parts) assert.ok(own.instruments.some((i) => i.name === part.instrument && i.parts.includes(part.name)) && part.library.instrument, JSON.stringify(part));
  for (const inst of own.instruments) assert.ok(inst.harvested.length >= 1, `${inst.name} has no note of the recording`);
  // A part keeps about the level it had on the library's instrument. On 2026-11-14 a tuned field that makes every
  // note louder put a part 12 dB over it, and the comparison (which brings two sounds to one loudness) did not say.
  for (const part of own.parts) assert.ok(Math.abs(part.levelDb) <= 6, `${part.name} is ${part.levelDb} dB from its level on ${part.library.instrument}`);
  const graph = runCodeSource({ path: "Duo.mus.tsx", source, inputs: {} }).graph as OpGraph;
  const performance = performanceOf(graph);
  const sampled = performance.parts.filter((p) => p.instrument?.kind === "sampled");
  assert.equal(sampled.length, own.parts.length);
  const written = new Set(files.slice(1).map((f) => f.name));
  for (const p of sampled) {
    const set = p.instrument!.set as { name: string; folder: string; zones: { file: string }[] };
    assert.equal(set.folder, `Duo.instruments/${set.name}`);
    for (const zone of set.zones) assert.ok(written.has(`${set.folder}/${zone.file}`), `${set.folder}/${zone.file} is not written`);
  }
  // What the song asks for is among the files written, and nothing is asked of the library's address.
  const media = mediaOf(performance);
  assert.ok(media.length > 0);
  for (const src of media) assert.ok(written.has(src), `the song plays "${src}", which is not written beside it`);
  const bytes = new Map(files.map((f) => [f.name, f.bytes]));
  const { rendered } = await renderSong(graph, { to: 3 }, { name: () => "Duo", sound: async (path) => soundOf(path, bytes.get(path) ?? null) });
  const x = rendered.channels[0]!;
  assert.ok(Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length) > 1e-3, "the song sounds");
});
