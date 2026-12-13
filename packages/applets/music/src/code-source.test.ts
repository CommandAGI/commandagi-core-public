// A SONG IN CODE, EDITED WITH THE STUDIO'S OWN GESTURES — golden rewrites of the shipped `Loop.mus.tsx`
// (working/home+user-commandagi+examples/media/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits the
// graph with the studio's own operations (./project: the piano roll's addNote/updateNote/removeNote, a clip drag, the
// transport's tempo, add/remove a track, insert an effect), writes the edit back, and checks two things: the new text
// is the old text with the smallest change, and the new text runs to the edited song (the round trip). The refusals
// are the named cases: a note made by `.map`, an attribute that is an expression, what the vocabulary cannot say.
//
// Run:  cd packages/applets/music && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import {
  addNote,
  addAudioClip,
  addAudioTrack,
  addSamplerTrack,
  addTrack,
  insertEffect,
  moveClipToTrack,
  moveEffect,
  quantizeNotes,
  reorderTracks,
  setSampleParams,
  listTracks,
  removeNote,
  removeTrack,
  setClipParams,
  setMasterParams,
  setTrackParams,
  updateNote,
  masterParams,
} from "./project";
import { createMusicRegistry } from "./registry";
import { setEffectSpec, setInstrumentSpec } from "./project";
import { evaluateGraph } from "@commandagi/document/graph";
import { adoptSongIds, emptySong, songMeaning, writeBackSong } from "./code-source";

/** An audio track with one clip on it (where generated audio lands). */
function sampleTrack(g: OpGraph, opts: Parameters<typeof addAudioClip>[2]) {
  const t = addAudioTrack(g, { name: opts.name });
  const c = addAudioClip(t.graph, t.trackId, opts);
  return { graph: c.graph, trackId: t.trackId, sampleId: c.clipId };
}

const LOOP = readFileSync(new URL("../../../../working/home+user-commandagi+examples/media/code/Loop.mus.tsx", import.meta.url), "utf8");
const PATH = "Loop.mus.tsx";

const run = (text: string): OpGraph => (text.trim() ? runCodeSource({ path: PATH, source: text, inputs: {} }).graph : emptySong("Loop"));

/** Write `edit` back into `text`; the result must run to the edited song. → the new text. */
function written(text: string, edit: (g: OpGraph) => OpGraph, before = run(text)): string {
  const after = edit(before);
  const r = writeBackSong(text, before, after, "Loop");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(songMeaning(run(r.text)), songMeaning(after), "the written file declares the edited song");
  return r.text;
}
function refused(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const r = writeBackSong(text, before, edit(before), "Loop");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const track = (g: OpGraph, name: string) => listTracks(g).find((t) => t.track.name === name)!;
const clip = (g: OpGraph, track_: string, i = 0) => track(g, track_).clipIds[i]!;
const notes = (g: OpGraph, clipId: string) => g.nodes[clipId]!.inputs.notes as { id: string; pitch: number; start: number }[];

test("the shipped loop runs to the studio's graph and plays: two strips, seven notes on the master", () => {
  const g = run(LOOP);
  assert.deepEqual(listTracks(g).map((t) => [t.track.name, t.effectIds.length, t.clipIds.length]), [["Keys", 1, 1], ["Bass", 0, 1]]);
  assert.deepEqual(masterParams(g).tempo, [{ atBeat: 0, bpm: 96 }]);
  const reg = createMusicRegistry();
  const mix = evaluateGraph(g, reg, { registry: reg }).outputs.master!.audio as { inputs: { input: unknown }[] };
  assert.equal(mix.inputs.length, 2);
  assert.deepEqual(notes(g, clip(g, "Bass")).map((n) => n.pitch), [45, 48, 50, 52], "the arpeggio's pitches are computed");
});

test("a note drawn in the piano roll is a new <note> in its clip, after the others", () => {
  const text = written(LOOP, (g) => addNote(g, clip(g, "Keys"), { pitch: 72, start: 3, dur: 1, vel: 0.7 }).graph);
  assert.equal(text, replaced(LOOP, `velocity={0.75} />\n      </clip>`, `velocity={0.75} />\n        <note pitch="C5" start={3} duration={1} velocity={0.7} />\n      </clip>`));
});

test("moving a note rewrites its pitch (as a name, as written) and start; deleting one removes its line", () => {
  const moved = written(LOOP, (g) => updateNote(g, clip(g, "Keys"), notes(g, clip(g, "Keys"))[1]!.id, { pitch: 65, start: 1.5 }));
  assert.equal(moved, replaced(LOOP, `<note pitch="E4" start={1} duration`, `<note pitch="F4" start={1.5} duration`));
  const gone = written(LOOP, (g) => removeNote(g, clip(g, "Keys"), notes(g, clip(g, "Keys"))[0]!.id));
  assert.equal(gone, replaced(LOOP, `        <note pitch="C4" start={0} duration={1} velocity={0.8} />\n`, ""));
});

test("the transport's tempo rewrites the literal; a clip drag rewrites its start; a fader its volumeDb", () => {
  const faster = written(LOOP, (g) => setMasterParams(g, { tempo: [{ atBeat: 0, bpm: 128 }] }));
  assert.equal(faster, replaced(LOOP, "tempo={96}", "tempo={128}"));
  const dragged = written(LOOP, (g) => setClipParams(g, clip(g, "Keys"), { start: 8 }));
  assert.equal(dragged, replaced(LOOP, `<clip name="Keys 1" start={0}`, `<clip name="Keys 1" start={8}`));
  const louder = written(LOOP, (g) => setTrackParams(g, track(g, "Keys").trackId, { volumeDb: -6 }));
  assert.equal(louder, replaced(LOOP, `<track name="Keys">`, `<track name="Keys" volumeDb={-6}>`));
});

test("a new strip is a <track> with its instrument and clip; an inserted effect follows the chain; a removed strip loses its lines", () => {
  const strip = written(LOOP, (g) => addTrack(g, { name: "Pad", instrument: { preset: "synthPad" } }).graph);
  assert.equal(
    strip,
    replaced(LOOP, `    </track>\n  </song>`, `    </track>\n    <track name="Pad">\n      <instrument preset="synthPad" />\n      <clip name="Pad 1" start={0} length={4} />\n    </track>\n  </song>`),
  );
  const fx = written(LOOP, (g) => insertEffect(g, track(g, "Bass").trackId, "fx.delay").graph);
  assert.equal(fx, replaced(LOOP, `      <instrument preset="synthBass" />\n`, `      <instrument preset="synthBass" />\n      <delay />\n`));
  // A track made with no instrument named takes the studio's default: a preset of the kernel, written by name.
  assert.match(written(LOOP, (g) => addTrack(g, { name: "Pad" }).graph), /<track name="Pad">\n      <instrument preset="grandPiano" \/>\n/);
  const without = written(LOOP, (g) => removeTrack(g, track(g, "Keys").trackId));
  assert.ok(!without.includes("Keys") && without.includes(`<track name="Bass"`), without);
});

test("refused by name: one note of a .map, a computed start, a generated file with no path", () => {
  const arp = refused(LOOP, (g) => updateNote(g, clip(g, "Bass"), notes(g, clip(g, "Bass"))[2]!.id, { start: 2.5 }));
  assert.match(arp, /the note D3 at beat 2 of "Arp" comes from the <note> in line 23, which runs 4 times \(a loop\)/);
  const computed = replaced(LOOP, `<clip name="Arp" start={4}`, `<clip name="Arp" start={2 * 2}`);
  assert.match(refused(computed, (g) => setClipParams(g, clip(g, "Bass"), { start: 6 })), /the clip "Arp"'s start is computed by `2 \* 2` in line 21; change it in the code/);
  assert.match(refused(LOOP, (g) => sampleTrack(g, { name: "Tone", url: "tone.wav" }).graph), /the clip "Tone" is a generated file with no path beside the song, which is not written into code yet/);
  // A note added to the computed clip is a literal of its own: that is written.
  const more = written(LOOP, (g) => addNote(g, clip(g, "Bass"), { pitch: 57, start: 3.5, dur: 0.5, vel: 0.9 }).graph);
  assert.match(more, /\)\)}\n        <note pitch="A3" start=\{3.5\} duration=\{0.5\} velocity=\{0.9\} \/>\n      <\/clip>/);
});

test("from an empty file: the first strip writes the song, four notes and a tempo follow, and ids are kept", () => {
  let text = "";
  let shown = emptySong("Loop");
  const step = (edit: (g: OpGraph) => OpGraph) => {
    const before = run(text);
    const next = edit(shown);
    const r = writeBackSong(text, text.trim() ? adoptSongIds(before, shown) : before, next, "Loop");
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    const evaluated = run(text);
    assert.equal(songMeaning(evaluated), songMeaning(next));
    shown = adoptSongIds(evaluated, next);
    assert.deepEqual(Object.keys(shown.nodes).sort(), Object.keys(next.nodes).sort(), "the studio's ids survive the run");
  };
  step((g) => addTrack(g, { name: "Keys" }).graph);
  assert.match(text, /^\/\/ Loop: a song in code\./);
  for (const [pitch, start] of [[60, 0], [64, 1], [67, 2], [72, 3]] as const)
    step((g) => addNote(g, listTracks(g)[0]!.clipIds[0]!, { pitch, start, dur: 1, vel: 0.8 }).graph);
  step((g) => setMasterParams(g, { tempo: [{ atBeat: 0, bpm: 140 }] }));
  assert.equal(
    text,
    [
      "// Loop: a song in code. The music studio writes each edit to this file; edit it here as well.",
      "export default () => (",
      `  <song name="Loop" tempo={140} meter="4/4" bars={8}>`,
      `    <track name="Keys">`,
      `      <instrument preset="grandPiano" />`,
      `      <clip name="Keys 1" start={0} length={4}>`,
      `        <note pitch="C4" start={0} duration={1} velocity={0.8} />`,
      `        <note pitch="E4" start={1} duration={1} velocity={0.8} />`,
      `        <note pitch="G4" start={2} duration={1} velocity={0.8} />`,
      `        <note pitch="C5" start={3} duration={1} velocity={0.8} />`,
      `      </clip>`,
      `    </track>`,
      `  </song>`,
      `);`,
      ``,
    ].join("\n"),
  );
});

const audio = (g: OpGraph, name: string) => track(g, name).audioClipIds[0]!;

test("an imported sound is an audio track of <clip src>; a trim, a volume and a loop rewrite its literals", () => {
  const imported = written(LOOP, (g) => {
    const t = addAudioTrack(g, { name: "Tone" });
    return addAudioClip(t.graph, t.trackId, { name: "tone", src: "media/tone.wav", start: 4, length: 2 }).graph;
  });
  assert.equal(imported, replaced(LOOP, `    </track>\n  </song>`, `    </track>\n    <track name="Tone">\n      <clip src="media/tone.wav" start={4} length={2} />\n    </track>\n  </song>`));
  // The left edge dragged right by a beat at 96 bpm: the clip starts later, a beat shorter, 0.625 s into its file.
  const trimmed = written(imported, (g) => setSampleParams(g, audio(g, "Tone"), { start: 5, length: 1, offsetSeconds: 0.625, gain: 0.5, loop: true }));
  assert.equal(trimmed, replaced(imported, `<clip src="media/tone.wav" start={4} length={2} />`, `<clip src="media/tone.wav" start={5} length={1} in={0.625} volume={0.5} loop />`));
  const second = written(trimmed, (g) => addAudioClip(g, track(g, "Tone").trackId, { name: "Again", src: "media/tone.wav", start: 8, length: 1 }).graph);
  assert.match(second, /loop \/>\n      <clip src="media\/tone.wav" name="Again" start=\{8\} length=\{1\} \/>\n    <\/track>/);
  const fx = written(second, (g) => insertEffect(g, track(g, "Tone").trackId, "fx.filter").graph);
  assert.match(fx, /<track name="Tone">\n      <filter \/>\n      <clip src/, "an audio track's effect is written before its clips");
});

test("a sampler track plays the sound file at each note's pitch: the kernel's sampler with one zone; a changed field is its attribute", () => {
  const sampler = written(LOOP, (g) => addSamplerTrack(g, { name: "Bells", src: "media/tone.wav", root: 72 }).graph);
  assert.equal(
    sampler,
    replaced(LOOP, `    </track>\n  </song>`, `    </track>\n    <track name="Bells">\n      <instrument kind="sampler" zones={[{ src: "media/tone.wav", root: 72 }]} />\n      <clip name="Bells 1" start={0} length={4} />\n    </track>\n  </song>`),
  );
  const lower = written(sampler, (g) => {
    const t = track(g, "Bells");
    return setInstrumentSpec(g, t.instrumentId!, { ...t.instrument!.spec, zones: [{ src: "media/tone.wav", root: 69 }], gainDb: -6 });
  });
  assert.equal(lower, replaced(sampler, `zones={[{ src: "media/tone.wav", root: 72 }]} />`, `zones={[{ src: "media/tone.wav", root: 69 }]} gainDb={-6} />`));
  // One form of instrument: another kind, or a preset, is a change of attributes on the same element.
  const preset = written(LOOP, (g) => setInstrumentSpec(g, track(g, "Bass").instrumentId!, { preset: "electricBass" }));
  assert.equal(preset, replaced(LOOP, `<instrument preset="synthBass" />`, `<instrument preset="electricBass" />`));
  const field = written(LOOP, (g) => setInstrumentSpec(g, track(g, "Keys").instrumentId!, { ...track(g, "Keys").instrument!.spec, release: 0.6, attack: 0.02 }));
  assert.equal(field, replaced(LOOP, `release={0.4} />`, `release={0.6} attack={0.02} />`));
  // An effect's fields are the kernel's: a changed one is its attribute, and a field the code does not say is added.
  const wetter = written(LOOP, (g) => setEffectSpec(g, track(g, "Keys").effectIds[0]!, { kind: "reverb", mix: 0.4, rt60: 2.5 }));
  assert.equal(wetter, replaced(LOOP, `<reverb mix={0.25} />`, `<reverb mix={0.4} rt60={2.5} />`));
});

test("a cycle range is cycleStart and cycleEnd on the song; turning it off removes both", () => {
  const cycled = written(LOOP, (g) => setMasterParams(g, { cycle: { start: 4, end: 12 } }));
  assert.equal(cycled, replaced(LOOP, `bars={4}>`, `bars={4} cycleStart={4} cycleEnd={12}>`));
  assert.equal(written(cycled, (g) => setMasterParams(g, { cycle: undefined })), LOOP);
});

test("a clip moved to another track is cut from its track and written into the other, comments and all", () => {
  const moved = written(LOOP, (g) => moveClipToTrack(g, clip(g, "Keys"), track(g, "Bass").trackId));
  const keys = LOOP.slice(LOOP.indexOf(`      <clip name="Keys 1"`), LOOP.indexOf(`      </clip>`) + `      </clip>\n`.length);
  assert.ok(!moved.slice(0, moved.indexOf(`<track name="Bass"`)).includes("Keys 1"), moved);
  assert.ok(moved.includes(`      </clip>\n${keys}    </track>\n  </song>`), moved);
});

test("tracks and effects reordered by a drag are their elements moved, nothing rewritten", () => {
  const swapped = written(LOOP, (g) => reorderTracks(g, [track(g, "Bass").trackId, track(g, "Keys").trackId]));
  const keysEl = LOOP.slice(LOOP.indexOf(`    <track name="Keys">`), LOOP.indexOf(`    <track name="Bass"`));
  // A track without colorIndex takes its place's colour: each keeps its own in writing.
  assert.ok(swapped.includes(`<track name="Bass" volumeDb={-3} colorIndex={1}>`) && swapped.includes(`<track name="Keys" colorIndex={0}>`), swapped);
  assert.ok(swapped.indexOf(`<track name="Bass"`) < swapped.indexOf(`<track name="Keys"`), swapped);
  assert.equal(swapped.split(keysEl.replace(`<track name="Keys">`, `<track name="Keys" colorIndex={0}>`)).length, 2, "the Keys track moved whole");
  const two = written(LOOP, (g) => insertEffect(g, track(g, "Keys").trackId, "fx.delay").graph);
  const reordered = written(two, (g) => moveEffect(g, track(g, "Keys").trackId, track(g, "Keys").effectIds[1]!, 0));
  assert.equal(reordered, replaced(two, `      <reverb mix={0.25} />\n      <delay />\n`, `      <delay />\n      <reverb mix={0.25} />\n`));
});

test("quantize moves the clip's note starts to the grid", () => {
  const loose = written(LOOP, (g) => updateNote(g, clip(g, "Keys"), notes(g, clip(g, "Keys"))[1]!.id, { start: 1.1 }));
  assert.equal(written(loose, (g) => quantizeNotes(g, clip(g, "Keys"), 0.25)), LOOP);
});
