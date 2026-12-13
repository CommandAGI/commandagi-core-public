// A SONG IN PYTHON AND IN RUST, EDITED WITH THE STUDIO'S OWN GESTURES — golden rewrites of the shipped `Loop.mus.py`
// and `Loop.mus.rs` (working/home+user-commandagi+examples/media/code) through the one write-back the TSX uses. Each case runs the file as the
// sandbox does (Pyodide; the local host's Rust compile), edits the graph with the studio's own operations (./project:
// the piano roll, the transport, a fader, add a strip, insert an effect, remove one), writes the edit back in the
// file's language, and checks the new text is the old one with the smallest change and that it runs to the edited
// song (the round trip). The refusals are the named cases: a note made by a loop, a computed start.
//
// Run:  cd packages/applets/music && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import {
  addAudioClip,
  addAudioTrack,
  addNote,
  addSamplerTrack,
  addTrack,
  insertEffect,
  listTracks,
  moveClipToTrack,
  removeNote,
  removeTrack,
  reorderTracks,
  setClipParams,
  setMasterParams,
  setSampleParams,
  setTrackParams,
  updateNote,
} from "./project";
import { emptySong, songMeaning, writeBackSong } from "./code-source";
import { performanceOf } from "./performance";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Loop.mus.py", skip: skipPython },
  { lang: "rs" as const, file: "Loop.mus.rs", skip: skipRust },
];

const track = (g: OpGraph, name: string) => listTracks(g).find((t) => t.track.name === name)!;
const clip = (g: OpGraph, track_: string) => track(g, track_).clipIds[0]!;
const notes = (g: OpGraph, clipId: string) => g.nodes[clipId]!.inputs.notes as { id: string; pitch: number; start: number }[];

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/media/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const LOOP = skip ? "" : readFileSync(path, "utf8");
  const run = async (text: string): Promise<OpGraph> => (text.trim() ? (await runCode(file, text)).graph : emptySong("Loop"));
  const write = async (text: string, edit: (g: OpGraph) => OpGraph) => {
    const before = await run(text);
    const next = edit(before);
    return { next, r: writeBackSong(text, before, next, "Loop", { language: lang }) };
  };
  const written = async (text: string, edit: (g: OpGraph) => OpGraph): Promise<string> => {
    const { next, r } = await write(text, edit);
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(songMeaning(await run(r.text)), songMeaning(next), "the written file declares the edited song");
    return r.text;
  };
  const refused = async (text: string, edit: (g: OpGraph) => OpGraph): Promise<string> => {
    const { r } = await write(text, edit);
    assert.equal(r.kind, "refused");
    return r.kind === "refused" ? r.reason : "";
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const at = (k: string, v: string | number) => (lang === "py" ? `${k}=${v}` : `.${k}(${v})`);
  const sep = lang === "py" ? ", " : "";
  const attrs = (...kv: [string, string | number][]) => kv.map(([k, v]) => at(k, v)).join(sep);
  /** Attributes of a call written over several lines: rustfmt puts each chained method on a line of its own. */
  const chain = (...kv: [string, string | number][]) => (lang === "py" ? attrs(...kv) : kv.map(([k, v]) => at(k, v)).join("\n            "));
  /** A new call; a Rust container takes its children list even when empty (`clip([])`). */
  const call = (tag: string, ...kv: [string, string | number][]) =>
    lang === "py" ? `${tag}(${kv.map(([k, v]) => at(k, v)).join(", ")})` : `${tag}(${tag === "clip" || tag === "track" ? "[]" : ""})${attrs(...kv)}`;

  test(`${file}: a note drawn in the piano roll is a new note after the others; moving one rewrites its pitch (a name) and start`, { skip }, async () => {
    const drawn = await written(LOOP, (g) => addNote(g, clip(g, "Keys"), { pitch: 72, start: 3, dur: 1, vel: 0.7 }).graph);
    const note = call("note", ["pitch", `"C5"`], ["start", 3], ["duration", 1], ["velocity", 0.7]);
    assert.ok(drawn.includes(note) && drawn.indexOf(note) > drawn.indexOf(`"G4"`) && drawn.indexOf(note) < drawn.indexOf(`"Keys 1"`), drawn);
    assert.equal(drawn.split("\n").length, LOOP.split("\n").length + 1, "on a line of its own");
    const moved = await written(LOOP, (g) => updateNote(g, clip(g, "Keys"), notes(g, clip(g, "Keys"))[1]!.id, { pitch: 65, start: 1.5 }));
    assert.equal(moved, replaced(LOOP, attrs(["pitch", `"E4"`], ["start", 1]), attrs(["pitch", `"F4"`], ["start", 1.5])));
    const gone = await written(LOOP, (g) => removeNote(g, clip(g, "Keys"), notes(g, clip(g, "Keys"))[0]!.id));
    assert.ok(!gone.includes(at("pitch", `"C4"`)) && gone.split("\n").length === LOOP.split("\n").length - 1, gone);
  });

  test(`${file}: the tempo, a clip drag and a fader rewrite their literals (or add one)`, { skip }, async () => {
    assert.equal(await written(LOOP, (g) => setMasterParams(g, { tempo: [{ atBeat: 0, bpm: 128 }] })), replaced(LOOP, at("tempo", 96), at("tempo", 128)));
    const dragged = await written(LOOP, (g) => setClipParams(g, clip(g, "Keys"), { start: 8 }));
    assert.equal(dragged, replaced(LOOP, chain(["name", `"Keys 1"`], ["start", 0]), chain(["name", `"Keys 1"`], ["start", 8])));
    const louder = await written(LOOP, (g) => setTrackParams(g, track(g, "Keys").trackId, { volumeDb: -6 }));
    // A new attribute on a line of its own where the call writes one per line (Python's arguments, Rust's chain).
    if (lang === "py") assert.equal(louder, replaced(LOOP, `name="Keys",\n`, `name="Keys",\n        volume_db=-6,\n`));
    else assert.equal(louder, replaced(LOOP, `.name("Keys"),\n`, `.name("Keys")\n        .volume_db(-6),\n`));
  });

  test(`${file}: a new strip is a track with its instrument and clip; an inserted effect is imported; a removed strip goes`, { skip }, async () => {
    const strip = await written(LOOP, (g) => addTrack(g, { name: "Pad", instrument: { preset: "synthPad" } }).graph);
    assert.ok(strip.includes(call("instrument", ["preset", `"synthPad"`])) && strip.includes(call("clip", ["name", `"Pad 1"`], ["start", 0], ["length", 4])), strip);
    const fx = await written(LOOP, (g) => insertEffect(g, track(g, "Bass").trackId, "fx.delay").graph);
    assert.ok(fx.indexOf("delay()") > fx.indexOf(`"synthBass"`), fx);
    assert.match(fx, lang === "py" ? /^from commandagi\.design\.media import .*\bdelay\b/m : /^use commandagi::design::media::.*(\bdelay\b|\*)/m);
    const without = await written(LOOP, (g) => removeTrack(g, track(g, "Keys").trackId));
    assert.ok(!without.includes(`"Keys"`) && without.includes(`"Bass"`), without);
  });

  test(`${file}: refused by name: one note of a loop, a computed start`, { skip }, async () => {
    const arp = await refused(LOOP, (g) => updateNote(g, clip(g, "Bass"), notes(g, clip(g, "Bass"))[2]!.id, { start: 2.5 }));
    assert.match(arp, /the note D3 at beat 2 of "Arp" comes from the note\(…\) in line \d+, which runs 4 times \(a loop\)/);
    const computed = replaced(LOOP, chain(["name", `"Arp"`], ["start", 4]), chain(["name", `"Arp"`], ["start", "2 * 2"]));
    assert.match(await refused(computed, (g) => setClipParams(g, clip(g, "Bass"), { start: 6 })), /the clip "Arp"'s start is computed by `2 \* 2` in line \d+; change it in the code/);
  });

  test(`${file}: an imported sound is an audio track; its trim is written; a sampler track and a cycle follow`, { skip }, async () => {
    const imported = await written(LOOP, (g) => {
      const t = addAudioTrack(g, { name: "Tone" });
      return addAudioClip(t.graph, t.trackId, { name: "tone", src: "media/tone.wav", start: 4, length: 2 }).graph;
    });
    // `src` is no method the file shows, so the engine sets it by name; `start` and `length` are methods it has.
    assert.ok(
      imported.includes(
        lang === "py" ? 'clip(src="media/tone.wav", start=4, length=2)' : 'clip([]).attr("src", "media/tone.wav").start(4).length(2)',
      ),
      imported,
    );
    const trimmed = await written(imported, (g) => setSampleParams(g, listTracks(g)[2]!.audioClipIds[0]!, { start: 5, length: 1, offsetSeconds: 0.625, gain: 0.5 }));
    assert.ok(
      trimmed.includes(lang === "py" ? "in_=0.625" : '.attr("in", 0.625)') && trimmed.includes(lang === "py" ? "volume=0.5" : '.attr("volume", 0.5)'),
      trimmed,
    );
    const bells = await written(trimmed, (g) => addSamplerTrack(g, { name: "Bells", src: "media/tone.wav", root: 72 }).graph);
    assert.ok(bells.replace(/\s+/g, "").includes(lang === "py" ? 'instrument(kind="sampler",zones=[{"src":"media/tone.wav","root":72}])' : 'instrument().kind("sampler").attr("zones",json(r#"[{"src":"media/tone.wav","root":72}]"#))'), bells);
    const cycled = await written(bells, (g) => setMasterParams(g, { cycle: { start: 4, end: 12 } }));
    assert.ok(
      cycled.includes(lang === "py" ? "cycle_start=4" : '.attr("cycleStart", 4)') && cycled.includes(lang === "py" ? "cycle_end=12" : '.attr("cycleEnd", 12)'),
      cycled,
    );
  });

  test(`${file}: a clip moved to another track and tracks reordered are their calls moved`, { skip }, async () => {
    const moved = await written(LOOP, (g) => moveClipToTrack(g, clip(g, "Keys"), track(g, "Bass").trackId));
    assert.ok(moved.indexOf(`"Keys 1"`) > moved.indexOf(`"Arp"`), moved);
    const swapped = await written(LOOP, (g) => reorderTracks(g, [track(g, "Bass").trackId, track(g, "Keys").trackId]));
    assert.ok(swapped.indexOf(`"Bass"`) < swapped.indexOf(`"Keys"`), swapped);
  });

  test(`${file}: from an empty file, the first strip writes the whole song`, { skip }, async () => {
    const first = await written("", (g) => addTrack(g, { name: "Keys" }).graph);
    assert.match(first, lang === "py" ? /^# Loop: a song in code\./ : /^\/\/ Loop: a song in code\./);
    const noted = await written(first, (g) => addNote(g, listTracks(g)[0]!.clipIds[0]!, { pitch: 60, start: 0, dur: 1, vel: 0.8 }).graph);
    // The first file has no attribute of the song to learn a method from: the engine writes each one by name.
    assert.ok(
      noted
        .replace(/\s+/g, " ")
        .includes(lang === "py" ? 'note(pitch="C4", start=0, duration=1, velocity=0.8)' : 'note() .attr("pitch", "C4") .attr("start", 0) .attr("duration", 1) .attr("velocity", 0.8)'),
      noted,
    );
  });
}

// ── One song in three languages ─────────────────────────────────────────────────────────────────────────────────
// The shipped examples say the same document in TSX, Python and Rust: each runs to the same song (`songMeaning`) and
// to the same performance for the sound kernel (`performanceOf`), structure and typed notes alike.
for (const name of ["Loop", "Lantern", "Invention", "Quartet", "Blues", "LaunchModern"]) {
  const tsx = readFileSync(repo(`working/home+user-commandagi+examples/media/code/${name}.mus.tsx`), "utf8");
  for (const { lang, skip } of [{ lang: "py", skip: skipPython }, { lang: "rs", skip: skipRust }]) {
    test(`${name}.mus.${lang} declares the song ${name}.mus.tsx declares, and the same performance`, { skip }, async () => {
      const want = (await runCode(`${name}.mus.tsx`, tsx)).graph;
      const got = (await runCode(`${name}.mus.${lang}`, readFileSync(repo(`working/home+user-commandagi+examples/media/code/${name}.mus.${lang}`), "utf8"))).graph;
      assert.equal(songMeaning(got), songMeaning(want));
      assert.deepEqual(performanceOf(got), performanceOf(want));
      if (name === "Lantern") assert.deepEqual(performanceOf(want).parts.map((p) => p.id), ["violin", "cello", "guitar"]);
    });
  }
}
