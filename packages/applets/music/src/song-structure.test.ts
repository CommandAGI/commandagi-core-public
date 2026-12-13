// A SONG'S STRUCTURE IN THE STUDIO AND BACK IN THE CODE — on the shipped `Lantern.mus.tsx` (working/home+user-commandagi+examples/media/code).
// The structure expands to tracks the studio shows (`expandSong`); what an edit writes back and what it refuses is
// pinned per element: a field of an element of the structure rewrites its attribute; a computed note, an element
// added or removed, and an attribute that is an expression are refused by name. The kernel's instruments and effect
// kinds on a track are written as the studio's own are.
//
// Run:  cd packages/applets/music && node --import tsx --test src/song-structure.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { songMeaning, writeBackSong } from "./code-source";
import { ELEMENTS } from "./compose";
import { performanceOf } from "./performance";
import { addTrack, listTracks, removeTrack, setInstrumentSpec, setTrackParams, updateNote } from "./project";
import { computedBy, expandSong, withoutExpansion } from "./song-expansion";
import type { InstrumentSpec } from "./types";

const LANTERN = readFileSync(new URL("../../../../working/home+user-commandagi+examples/media/code/Lantern.mus.tsx", import.meta.url), "utf8");
const run = (text: string): OpGraph => runCodeSource({ path: "Lantern.mus.tsx", source: text, inputs: {} }).graph;
const set = (g: OpGraph, id: string, patch: Record<string, unknown>): OpGraph => {
  assert.ok(g.nodes[id], `${id} is a node of the song`);
  return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, ...patch } } } };
};
function written(text: string, edit: (g: OpGraph) => OpGraph, before = run(text)): string {
  const after = edit(before);
  const r = writeBackSong(text, before, after, "Lantern");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(songMeaning(run(r.text)), songMeaning(after), "the written file declares the edited song");
  return r.text;
}
function refused(text: string, edit: (g: OpGraph) => OpGraph, before = run(text)): string {
  const r = writeBackSong(text, before, edit(before), "Lantern");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};

test("the SDK's structure table and the compose catalogue name the same elements and fields", async () => {
  const { SONG_STRUCTURE } = await import("../../../../sdk/typescript/src/design/media");
  for (const e of ELEMENTS) {
    if (e.element === "song") continue;
    const spec = SONG_STRUCTURE[e.element];
    assert.ok(spec, `<${e.element}> is a tag of the SDK`);
    // An instrument's fields are its kind's own: the SDK passes them as written.
    if (spec.fields) assert.deepEqual([...spec.fields].sort(), e.fields.map((f) => f.name).sort(), `<${e.element}>'s fields`);
    for (const parent of e.within) if (parent !== "track") assert.ok(SONG_STRUCTURE[parent]!.holds.includes(e.element), `<${parent}> holds <${e.element}>`);
  }
});

test("the structure expands to one track a player, a clip a section, and nothing of it is the song's meaning", () => {
  const g = run(LANTERN);
  assert.equal(listTracks(g).length, 0, "the code declares no track");
  const x = expandSong(g);
  const tracks = listTracks(x);
  assert.deepEqual(tracks.map((t) => [t.track.name, t.clipIds.length, computedBy(x.nodes[t.trackId])]), [["violin", 4, "violin"], ["cello", 4, "cello"], ["guitar", 4, "guitar"]]);
  const first = x.nodes[tracks[0]!.clipIds[0]!]!.inputs as { name: string; start: number; length: number; notes: { pitch: number; start: number; dur: number }[] };
  // The violin's first bar is the motif "call" in E minor from E4: B4 for a dotted quarter, C5, B4, G4.
  assert.deepEqual([first.name, first.start, first.length], ["violin A", 0, 16]);
  assert.deepEqual(first.notes.slice(0, 4).map((n) => [n.pitch, n.start, n.dur]), [[71, 0, 1.5], [72, 1.5, 0.5], [71, 2, 1], [67, 3, 1]]);
  assert.equal((x.nodes.master!.inputs as { bars: number }).bars, 16, "the song is as long as its sections");
  assert.equal(tracks[0]!.instrument!.spec.kind as string, "measured");
  assert.equal(songMeaning(x), songMeaning(g));
  assert.deepEqual(performanceOf(x), performanceOf(g), "the computed tracks are not played a second time");
  assert.deepEqual(expandSong(x), x, "expanding twice changes nothing");
  assert.equal(songMeaning(withoutExpansion(x)), songMeaning(g));
});

test("written back: a field of the song, a player, a motif, a section, a phrase, a voice's item, the room, a bus and the master", () => {
  assert.equal(written(LANTERN, (g) => set(g, "master", { key: "D minor", seed: 7 })), replaced(replaced(LANTERN, `key="E minor"`, `key="D minor"`), `seed={1911}`, `seed={7}`));
  assert.equal(written(LANTERN, (g) => set(g, "player_guitar", { gainDb: -6 })), replaced(LANTERN, `distance: 2.5 }} gainDb={-3}>`, `distance: 2.5 }} gainDb={-6}>`));
  assert.equal(written(LANTERN, (g) => set(g, "motif_climb", { notes: "1:8( 2 3 5) 6:2" })), replaced(LANTERN, `notes="1:8( 2 3 4) 5:2"`, `notes="1:8( 2 3 5) 6:2"`));
  assert.equal(written(LANTERN, (g) => set(g, "section_B", { harmony: "I | vi | IV | V7", key: "G major" })), replaced(LANTERN, `key="G" bars={4} harmony="I | vi | ii6 | V7"`, `key="G major" bars={4} harmony="I | vi | IV | V7"`));
  assert.equal(written(LANTERN, (g) => set(g, "phrase_2", { dynamics: "mp < ff" })), replaced(LANTERN, `dynamics="mf < f" />`, `dynamics="mp < ff" />`));
  assert.equal(written(LANTERN, (g) => set(g, "accompany", { pattern: "block" })), replaced(LANTERN, `      <voice player="guitar" role="comp" octave={3}>\n        <accompany pattern="arpeggio" />\n      </voice>\n    </section>\n\n    <section name="B"`, `      <voice player="guitar" role="comp" octave={3}>\n        <accompany pattern="block" />\n      </voice>\n    </section>\n\n    <section name="B"`));
  assert.equal(written(LANTERN, (g) => set(g, "tempo", { to: 54 })), replaced(LANTERN, `to={60} over={8}`, `to={54} over={8}`));
  assert.equal(written(LANTERN, (g) => set(g, "room", { level: 0.3 })), replaced(LANTERN, `level={0.5}`, `level={0.3}`));
  assert.equal(written(LANTERN, (g) => set(g, "bus_hall", { gainDb: -9 })), replaced(LANTERN, `<bus name="hall" gainDb={-6}>`, `<bus name="hall" gainDb={-9}>`));
  assert.equal(written(LANTERN, (g) => set(g, "master_2", { targetLufs: -16 })), replaced(LANTERN, `targetLufs={-18}`, `targetLufs={-16}`));
  // A player's instrument and an effect in a bus are elements of the structure: their fields are attributes too.
  assert.equal(written(LANTERN, (g) => set(g, "instrument_3", { preset: "steelGuitar" })), replaced(LANTERN, `preset="nylonGuitar"`, `preset="steelGuitar"`));
  assert.equal(written(LANTERN, (g) => set(g, "reverb", { mix: 0.8, predelay: 0.02 })), replaced(LANTERN, `<reverb preset="hall" mix={1} />`, `<reverb preset="hall" mix={0.8} predelay={0.02} />`));
});

test("refused by name: a computed note, clip and track; an element added or removed; an attribute that is an expression", () => {
  const x = expandSong(run(LANTERN));
  const violin = listTracks(x)[0]!;
  const clip = violin.clipIds[0]!;
  const note = (x.nodes[clip]!.inputs.notes as { id: string }[])[0]!.id;
  assert.match(refused(LANTERN, (g) => updateNote(g, clip, note, { pitch: 72 }), x), /the clip "violin A" is computed from the song's structure \(the voices of the player "violin"\); change the voice in the code/);
  assert.match(refused(LANTERN, (g) => setTrackParams(g, violin.trackId, { volumeDb: -6 }), x), /the track "violin" is computed from the song's structure/);
  assert.match(refused(LANTERN, (g) => removeTrack(g, violin.trackId), x), /is computed from the song's structure \(the voices of the player "violin"\)/);

  const without = (g: OpGraph, id: string): OpGraph => {
    const { [id]: _gone, ...nodes } = g.nodes;
    return { ...g, nodes };
  };
  assert.match(refused(LANTERN, (g) => without(g, "motif_climb")), /removing the <motif> "motif_climb" is not written into the song's structure; write it in the code/);
  assert.match(refused(LANTERN, (g) => set({ ...g, nodes: { ...g.nodes, motif_new: { id: "motif_new", type: "score.motif", inputs: { name: "new", notes: "1:4" } } } }, "master", { score: [...(g.nodes.master!.inputs.score as string[]), "motif_new"] })), /a new <motif> is not written into the song's structure/);
  assert.match(refused(LANTERN, (g) => set(g, "voice_violin", { children: [] })), /a change to what the <voice> "voice_violin" holds is not written/);
  // The third section's transformation is a constant of the file.
  assert.match(refused(LANTERN, (g) => set(g, "voice_violin_3", { transform: [{ op: "ornament", figure: "turn" }] })), /the <voice> "violin"'s transform is computed by `passing` in line \d+; change it in the code/);
});

const BELL = `export default () => (
  <song name="Bell" tempo={100} meter="4/4" bars={2}>
    <track name="Bell" place={{ azimuth: 20, distance: 3 }}>
      <instrument kind="measured" preset="glockenspiel" brightness={-1} />
      <compressor thresholdDb={-18} ratio={3} />
      <reverb mix={0.2} preset="plate" />
      <clip name="Bell 1" start={0} length={4}>
        <note pitch="D6" start={0} duration={1} velocity={0.6} />
      </clip>
    </track>
  </song>
);
`;

test("an instrument and the effects on a track: a changed field of the kernel's is written to its attribute", () => {
  const bell = (g: OpGraph) => listTracks(g)[0]!;
  assert.deepEqual(bell(run(BELL)).effectIds, ["fx_Bell_compressor", "fx_Bell_reverb"], "a chain holds the kernel's kinds");
  assert.equal(written(BELL, (g) => set(g, "fx_Bell_compressor", { spec: { kind: "compressor", thresholdDb: -24, ratio: 3 } })), replaced(BELL, `thresholdDb={-18}`, `thresholdDb={-24}`));
  assert.equal(written(BELL, (g) => set(g, "fx_Bell_reverb", { spec: { kind: "reverb", mix: 0.2, preset: "hall" } })), replaced(BELL, `preset="plate"`, `preset="hall"`));
  const brighter = written(BELL, (g) => setInstrumentSpec(g, bell(g).instrumentId!, { kind: "measured", preset: "glockenspiel", brightness: 2 }));
  assert.equal(brighter, replaced(BELL, `brightness={-1}`, `brightness={2}`));
  assert.equal(written(BELL, (g) => set(g, "track_Bell", { place: { azimuth: -20, distance: 3 } })), replaced(BELL, `azimuth: 20`, `azimuth: -20`));
  // A new track's instrument is an <instrument> element with its fields.
  const added = written(BELL, (g) => addTrack(g, { name: "Harp", instrument: { kind: "measured", preset: "harp" } }).graph);
  assert.ok(added.includes(`<track name="Harp">\n      <instrument kind="measured" preset="harp" />\n      <clip name="Harp 1" start={0} length={4} />\n    </track>`), added);
});
