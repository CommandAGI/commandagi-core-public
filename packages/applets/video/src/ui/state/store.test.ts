/**
 * The editor's store: one per pane (two panes never share a project), and the edits that are new to it — slip, ripple
 * trim, shuttle, re-timing on a speed change, titles going to a track where they show — through the store itself, with
 * undo.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  activateEditorStore,
  activeEditorStore,
  createEditorStore,
  type EditorStore,
} from "./store";
import { createProject, createTrack } from "../../project";
import { projectToGraph } from "../../graph";
import { removeClip, updateClip } from "../../clip-edit";
import type { MediaAsset } from "../../types";

const asset = (id: string, duration: number, kind: MediaAsset["kind"] = "video"): MediaAsset => ({
  id,
  kind,
  name: `${id}.mp4`,
  url: `blob:${id}`,
  duration,
  width: 640,
  height: 360,
  hasAudio: kind !== "image",
});

/** A store holding one 10 s video asset placed as a 10 s clip at 0 on the top video track, and a second asset after it. */
function withClips(): { store: EditorStore; first: string; second: string; track: string } {
  const store = createEditorStore();
  const a = asset("a", 10);
  const b = asset("b", 6);
  store.getState().loadProject(createProject("t"), { a, b });
  const track = store.getState().project.tracks[0]!.id;
  const first = store.getState().addClipFromAsset("a", track, 0)!;
  const second = store.getState().addClipFromAsset("b", track, 10)!;
  return { store, first, second, track };
}

const clipOf = (store: EditorStore, id: string) => {
  for (const t of store.getState().project.tracks) for (const c of t.clips) if (c.id === id) return c;
  throw new Error(`no clip ${id}`);
};

test("two stores never share a project: each pane has its own", () => {
  const one = createEditorStore();
  const two = createEditorStore();
  one.getState().loadProject(createProject("one"), { a: asset("a", 5) });
  two.getState().loadProject(createProject("two"), { b: asset("b", 5) });
  one.getState().addClipFromAsset("a", one.getState().project.tracks[0]!.id, 0);
  assert.equal(one.getState().project.tracks[0]!.clips.length, 1);
  assert.equal(two.getState().project.tracks[0]!.clips.length, 0, "the other pane's project is untouched");
  assert.deepEqual(Object.keys(two.getState().assets), ["b"]);
});

test("solo mutes every other track in the projection the exporter reads, MIDI included; the graph keeps the mutes", () => {
  const store = createEditorStore();
  const project = createProject("t");
  project.tracks.push(createTrack("midi", "M1"));
  store.getState().loadProject(project, {});
  const s = store.getState();
  const soloed = s.project.tracks.find((t) => t.kind === "audio")!;
  assert.ok(s.project.tracks.some((t) => t.kind === "midi"), "the MIDI track is in the project");

  store.getState().toggleSolo(soloed.id);
  const shown = store.getState().project;
  assert.equal(shown.tracks.find((t) => t.id === soloed.id)!.muted, false, "the soloed track is heard");
  for (const t of shown.tracks) if (t.id !== soloed.id) assert.equal(t.muted, true, `solo mutes ${t.kind} ${t.name}`);
  // The export renders this projection (`ExportPanel` passes `s.project`), so a soloed track's sound is the export's.
  // Solo is never written into the code: the saved graph keeps only the mutes the person set.
  for (const t of store.getState().projectForSave().tracks) assert.equal(t.muted, false, "saving drops the solo overlay");
});

test("code that is not a component acts on the pane last activated", () => {
  const one = createEditorStore();
  const two = createEditorStore();
  activateEditorStore(one);
  assert.equal(activeEditorStore(), one);
  activateEditorStore(two);
  assert.equal(activeEditorStore(), two);
});

test("slipping a clip changes what it shows, not where it is or how long", () => {
  const { store, first } = withClips();
  store.getState().slipClip(first, 2);
  const c = clipOf(store, first);
  assert.equal(c.inPoint, 0, "10 s clip of a 10 s source has nothing to slip into");
  store.getState().rippleTrimClip(first, "end", -4); // 6 s of the source now
  store.getState().slipClip(first, 3);
  const slipped = clipOf(store, first);
  assert.equal(slipped.inPoint, 3);
  assert.equal(slipped.start, 0);
  assert.equal(slipped.duration, 6);
  store.getState().undo();
  assert.equal(clipOf(store, first).inPoint, 0, "one undo step");
});

test("detaching a video clip's soundtrack makes a sound clip of the same stretch and silences the picture", () => {
  const { store, first } = withClips();
  store.getState().setClipProp(first, { volume: 0.6 });
  const soundId = store.getState().detachAudio(first)!;
  assert.ok(soundId, "the clip has sound, so a sound clip was made");
  const sound = clipOf(store, soundId);
  assert.equal(sound.kind, "audio");
  assert.equal(sound.assetId, "a");
  assert.equal(sound.start, 0);
  assert.equal(sound.duration, 10, "the same stretch of the timeline");
  assert.equal(sound.volume, 0.6, "at the level the picture had");
  const home = store.getState().project.tracks.find((t) => t.clips.some((c) => c.id === soundId))!;
  assert.equal(home.kind, "audio", "it plays on an audio track");
  assert.equal(clipOf(store, first).volume, 0, "the picture keeps no sound");
  store.getState().undo();
  assert.equal(clipOf(store, first).volume, 0.6, "one undo step puts the sound back");
  assert.ok(!store.getState().project.tracks.some((t) => t.clips.some((c) => c.id === soundId)));
});

test("a clip with no soundtrack has nothing to detach", () => {
  const store = createEditorStore();
  store.getState().loadProject(createProject("t"), { pic: asset("pic", 0, "image") });
  const track = store.getState().project.tracks[0]!.id;
  const id = store.getState().addClipFromAsset("pic", track, 0)!;
  assert.equal(store.getState().detachAudio(id), null);
});

test("a ripple trim of the end pulls the next clip left", () => {
  const { store, first, second } = withClips();
  store.getState().rippleTrimClip(first, "end", -3);
  assert.equal(clipOf(store, first).duration, 7);
  assert.equal(clipOf(store, second).start, 7);
  store.getState().undo();
  assert.equal(clipOf(store, first).duration, 10);
  assert.equal(clipOf(store, second).start, 10);
});

test("a ripple trim of the start keeps the head where it was and pulls the next clip left", () => {
  const { store, first, second } = withClips();
  store.getState().rippleTrimClip(first, "start", 2);
  const c = clipOf(store, first);
  assert.equal(c.start, 0);
  assert.equal(c.duration, 8);
  assert.equal(c.inPoint, 2);
  assert.equal(clipOf(store, second).start, 8);
});

test("Q and W trim the selected clip to the playhead and close the gap", () => {
  const { store, first, second } = withClips();
  store.getState().selectClip(first);
  store.getState().setCurrentTime(4);
  store.getState().rippleTrimToPlayhead("end");
  assert.equal(clipOf(store, first).duration, 4);
  assert.equal(clipOf(store, second).start, 4);
  store.getState().setCurrentTime(1);
  store.getState().rippleTrimToPlayhead("start");
  assert.equal(clipOf(store, first).inPoint, 1);
  assert.equal(clipOf(store, first).duration, 3);
  assert.equal(clipOf(store, second).start, 3);
});

test("the shuttle keys drive the rate and Space returns it to 1×", () => {
  const store = createEditorStore();
  const s = () => store.getState();
  s().shuttle(1);
  assert.deepEqual([s().playing, s().playRate], [true, 1]);
  s().shuttle(1);
  assert.equal(s().playRate, 2);
  s().shuttle(-1);
  assert.equal(s().playRate, 1);
  s().shuttle(-1);
  assert.equal(s().playing, false, "slowed to a stop");
  s().shuttle(-1);
  assert.deepEqual([s().playing, s().playRate], [true, -1]);
  s().stopShuttle();
  assert.deepEqual([s().playing, s().playRate], [false, 1]);
  s().shuttle(1);
  s().shuttle(1);
  s().togglePlay(); // pause
  s().togglePlay(); // play again: at normal speed
  assert.deepEqual([s().playing, s().playRate], [true, 1]);
});

test("the source monitor shuttles its own playhead: L and J climb 1×, 2×, 4×, 8× either way; K and Space stop at 1×", () => {
  const store = createEditorStore();
  const s = () => store.getState();
  s().loadProject(createProject("t"), { take: asset("take", 8), pic: asset("pic", 0, "image") });
  s().shuttle(1);
  s().openSource("take");
  assert.equal(s().playing, false, "opening a source stops the program");
  const at = () => [s().sourcePlaying, s().sourceRate];
  for (const rate of [1, 2, 4, 8, 8]) {
    s().shuttleSource(1);
    assert.deepEqual(at(), [true, rate]);
  }
  for (const rate of [4, 2, 1]) {
    s().shuttleSource(-1);
    assert.deepEqual(at(), [true, rate], "the opposite key slows the run down");
  }
  s().shuttleSource(-1);
  assert.deepEqual(at(), [false, 1], "through 1× to a stop");
  for (const rate of [-1, -2, -4, -8]) {
    s().shuttleSource(-1);
    assert.deepEqual(at(), [true, rate], "J runs backward");
  }
  assert.equal(s().playing, false, "the program stays still while the source shuttles");
  s().setSourcePlaying(false);
  assert.deepEqual(at(), [false, 1], "K stops and the next play is at 1×");
  s().shuttleSource(-1);
  s().setSourcePlaying(true);
  assert.deepEqual(at(), [true, 1], "Space plays at 1×");
  s().setMonitor("program");
  assert.deepEqual(at(), [false, 1], "showing the program stops the source");
  s().openSource("pic");
  s().shuttleSource(1);
  assert.deepEqual(at(), [false, 1], "a still has nothing to shuttle");
});

test("a video's picture and sound, patched to V1 and A1 by default, overwrite both tracks as two linked clips, in one undo step", () => {
  const store = createEditorStore();
  const s = () => store.getState();
  s().loadProject(createProject("t"), { a: asset("a", 10), b: asset("b", 6), tone: asset("tone", 10, "audio") });
  const v1 = s().project.tracks.filter((t) => t.kind === "video").at(-1)!.id;
  const a1 = s().project.tracks.find((t) => t.kind === "audio")!.id;
  const shot = s().addClipFromAsset("a", v1, 0)!;
  const bed = s().addClipFromAsset("tone", a1, 0)!;
  const before = s().graph;
  s().openSource("b");
  s().markSourceIn(1);
  s().markSourceOut(3);
  // Both cells are lit by default (Premiere's and Resolve's patching); A1 is the audio target.
  assert.deepEqual(s().patched, { video: true, audio: true });
  s().setCurrentTime(4);
  assert.equal(s().editSource("overwrite"), true);
  const on = (track: string) =>
    s().project.tracks.find((t) => t.id === track)!.clips.map((c) => [c.assetId, c.kind, c.start, c.duration, c.inPoint, c.volume, c.link ?? null]).sort((x, y) => (x[2] as number) - (y[2] as number));
  assert.deepEqual(on(v1), [["a", "video", 0, 4, 0, 1, null], ["b", "video", 4, 2, 1, 0, "L1"], ["a", "video", 6, 4, 6, 1, null]], "the picture is silent");
  assert.deepEqual(on(a1), [["tone", "audio", 0, 4, 0, 1, null], ["b", "audio", 4, 2, 1, 1, "L1"], ["tone", "audio", 6, 4, 6, 1, null]], "the sound cuts the same range");
  assert.equal(s().selectedClipIds.length, 2, "both halves are picked");
  assert.ok(clipOf(store, shot) && clipOf(store, bed));
  s().undo();
  assert.equal(s().graph, before, "one undo step");
  // The A cell turned off again: the picture alone, with its sound in the clip.
  s().togglePatch("audio");
  s().togglePatch("video");
  assert.deepEqual(s().patched, { video: true, audio: false }, "the last half on stays on");
  s().openSource("b");
  s().markSourceIn(1);
  s().markSourceOut(3);
  s().setCurrentTime(4);
  s().editSource("overwrite");
  assert.deepEqual(on(v1)[1], ["b", "video", 4, 2, 1, 1, null]);
  assert.deepEqual(on(a1).map((c) => c[0]), ["tone"], "the audio track is not touched");
});

/**
 * A store with a 10 s take (picture and sound) patched by default to V1 and A1: its 4 s from source 2 overwritten at
 * 2 s, a linked pair L1 from 2 to 6. A still clip on V1 from 8 and a music bed on A1 from 8 stand beside it, unlinked.
 */
function withPair() {
  const store = createEditorStore();
  const s = () => store.getState();
  s().loadProject(createProject("t"), { take: asset("take", 10), pic: asset("pic", 0, "image"), bed: asset("bed", 20, "audio") });
  const v1 = s().project.tracks.filter((t) => t.kind === "video").at(-1)!.id;
  const a1 = s().project.tracks.find((t) => t.kind === "audio")!.id;
  assert.deepEqual(s().patched, { video: true, audio: true }, "a video's picture and sound are both patched by default");
  s().openSource("take");
  s().markSourceIn(2);
  s().markSourceOut(6);
  s().setCurrentTime(2);
  assert.equal(s().editSource("overwrite"), true);
  const [pic, snd] = s().selectedClipIds as [string, string];
  const still = s().addClipFromAsset("pic", v1, 8)!;
  const bed = s().addClipFromAsset("bed", a1, 8)!;
  s().selectClip(null);
  const at = (id: string) => {
    const c = clipOf(store, id);
    return [c.start, c.duration, c.inPoint, c.link ?? null];
  };
  return { store, s, v1, a1, pic, snd, still, bed, at };
}

test("a linked pair is picked as one: a click on either clip selects both, Shift+click takes both out again", () => {
  const { s, pic, snd, still } = withPair();
  s().selectClip(snd);
  assert.deepEqual(s().selectedClipIds, [snd, pic], "the clicked clip first, its partner with it");
  s().selectClip(still, true);
  assert.deepEqual(s().selectedClipIds, [snd, pic, still]);
  s().selectClip(pic, true);
  assert.deepEqual(s().selectedClipIds, [still], "a Shift+click on either takes the pair out");
});

test("a linked pair moves, trims, ripple-trims and rolls as one, each edit one undo step", () => {
  const { s, pic, snd, still, bed, at } = withPair();
  const pairAt = () => [at(pic), at(snd)];
  // Move: the sound follows the picture on its own track.
  let before = s().graph;
  s().moveClip(pic, s().project.tracks.find((t) => t.clips.some((c) => c.id === pic))!.id, 1);
  assert.deepEqual(pairAt(), [[1, 4, 2, "L1"], [1, 4, 2, "L1"]]);
  s().undo();
  assert.equal(s().graph, before, "one undo step");
  // A move that would lay the sound over the bed does not happen: the pair stays in sync.
  s().moveClip(pic, s().project.tracks.find((t) => t.clips.some((c) => c.id === pic))!.id, 5);
  assert.deepEqual(pairAt(), [[2, 4, 2, "L1"], [2, 4, 2, "L1"]], "the still stops the picture at 6 and the bed the sound");
  // Trim: either edge, from either clip; the shorter reach wins.
  s().trimClip(snd, "end", 1);
  assert.deepEqual(pairAt(), [[2, 5, 2, "L1"], [2, 5, 2, "L1"]]);
  before = s().graph;
  s().trimClip(pic, "start", -5);
  assert.deepEqual(pairAt(), [[0, 7, 0, "L1"], [0, 7, 0, "L1"]], "held at the source's start for both");
  s().undo();
  assert.equal(s().graph, before);
  // Ripple trim: both shorten, and each track closes up behind its own clip.
  before = s().graph;
  s().rippleTrimClip(pic, "end", -2);
  assert.deepEqual(pairAt(), [[2, 3, 2, "L1"], [2, 3, 2, "L1"]]);
  assert.deepEqual([at(still)[0], at(bed)[0]], [6, 6], "the still and the bed both move up by 2");
  s().undo();
  assert.equal(s().graph, before);
  // Roll: the cut between the pair and the clips after it moves on both tracks; nothing else moves.
  s().trimClip(pic, "end", 1); // the pair now meets the still and the bed at 8
  assert.deepEqual([at(pic)[0], at(pic)[1], at(still)[0], at(bed)[0]], [2, 6, 8, 8]);
  before = s().graph;
  s().rollEdit(snd, "end", 1);
  assert.deepEqual(pairAt(), [[2, 7, 2, "L1"], [2, 7, 2, "L1"]]);
  assert.deepEqual([at(still).slice(0, 2), at(bed).slice(0, 3)], [[9, 4], [9, 19, 1]], "the clips across the cut start a second later, a second into their source");
  s().undo();
  assert.equal(s().graph, before, "one undo step");
  // The clips across the cut start at their sources' start: a roll back from there has nothing to show.
  s().rollEdit(snd, "end", -1);
  assert.equal(s().graph, before);
  // A roll later than the take's end is held there on both tracks (2 + 6 s of source = the take's 10 s, a further 1 s
  // is all there is).
  s().rollEdit(pic, "end", 5);
  assert.deepEqual(pairAt(), [[2, 8, 2, "L1"], [2, 8, 2, "L1"]]);
  assert.deepEqual([at(still)[0], at(bed)[0], at(bed)[2]], [10, 10, 2]);
});

test("a razor cut of a linked pair cuts both: the left parts keep L1, the right parts are a pair of their own", () => {
  const { s, pic, snd, at, still } = withPair();
  const before = s().graph;
  // The razor: a click on the sound selects the pair, then cuts at the click.
  s().selectClip(snd);
  s().splitAt(3);
  assert.deepEqual([at(pic), at(snd)], [[2, 1, 2, "L1"], [2, 1, 2, "L1"]]);
  const rights = s().project.tracks.flatMap((t) => t.clips).filter((c) => c.start === 3);
  assert.deepEqual(rights.map((c) => [c.kind, c.duration, c.inPoint, c.link]).sort(), [["audio", 3, 3, "L2"], ["video", 3, 3, "L2"]]);
  s().undo();
  assert.equal(s().graph, before, "one undo step");
  s().selectClip(null);
  // S with nothing selected cuts every clip under the playhead; each pair's right parts get their own name.
  s().splitAt(3);
  s().splitAt(4);
  const links = s().project.tracks.flatMap((t) => t.clips).filter((c) => c.assetId === "take").map((c) => `${c.kind}@${c.start}:${c.link}`).sort();
  assert.deepEqual(links, ["audio@2:L1", "audio@3:L2", "audio@4:L3", "video@2:L1", "video@3:L2", "video@4:L3"]);
  assert.equal(at(still)[3], null, "an unlinked clip stays unlinked");
});

test("Delete and ripple delete of either clip take the pair; unlink frees each clip, link joins a picture and a sound", () => {
  const { s, pic, snd, still, bed, at } = withPair();
  let before = s().graph;
  s().selectClip(pic);
  s().deleteSelected();
  assert.throws(() => at(snd), /no clip/, "the sound went with the picture");
  s().undo();
  assert.equal(s().graph, before, "one undo step");
  s().selectClip(snd);
  s().rippleDeleteSelected();
  assert.deepEqual([at(still)[0], at(bed)[0]], [4, 4], "both tracks close up by the pair's length");
  s().undo();
  // Unlink, one undo step: then each clip moves and is picked on its own.
  before = s().graph;
  s().selectClip(pic);
  s().unlinkSelected();
  assert.deepEqual([at(pic)[3], at(snd)[3]], [null, null]);
  s().selectClip(snd);
  assert.deepEqual(s().selectedClipIds, [snd]);
  s().trimClip(snd, "end", -1);
  assert.deepEqual([at(pic)[1], at(snd)[1]], [4, 3], "the picture does not follow");
  s().undo();
  s().undo();
  assert.equal(s().graph, before);
  // Link: a picture and a sound picked together become a pair under the first free name.
  s().selectClip(pic);
  s().unlinkSelected();
  s().selectClip(still);
  s().selectClip(bed, true);
  s().linkSelected();
  assert.deepEqual([at(still)[3], at(bed)[3]], ["L1", "L1"]);
  s().selectClip(pic);
  s().selectClip(snd, true);
  s().linkSelected();
  assert.deepEqual([at(pic)[3], at(snd)[3]], ["L2", "L2"]);
  // Two pictures, or a pair and one more clip, are not linked.
  s().selectClip(pic);
  s().selectClip(still, true);
  const g = s().graph;
  s().linkSelected();
  assert.equal(s().graph, g);
});

test("a copy of a pair is a pair of its own", () => {
  const { store, s, pic, still, bed } = withPair();
  s().selectClip(pic);
  s().duplicateSelected();
  // The still and the bed are in the way at 8, by different lengths: the copies land apart, each a clip on its own.
  const apart = s().selectedClipIds.map((id) => clipOf(store, id));
  assert.deepEqual(apart.map((c) => [c.start, c.link ?? null]).sort(), [[13, null], [28, null]]);
  s().undo();
  s().selectClip(still);
  s().selectClip(bed, true);
  s().deleteSelected();
  s().selectClip(pic);
  s().duplicateSelected();
  const dups = s().selectedClipIds.map((id) => clipOf(store, id));
  assert.deepEqual(dups.map((c) => [c.start, c.link]), [[6, "L2"], [6, "L2"]]);
  s().copySelected();
  s().setCurrentTime(12);
  s().paste();
  assert.deepEqual(s().selectedClipIds.map((id) => [clipOf(store, id).start, clipOf(store, id).link]), [[12, "L3"], [12, "L3"]]);
});

test("changing a clip's speed re-times it; the next clip limits how long it can grow; a run of changes is one undo step", () => {
  const { store, first } = withClips();
  store.getState().rippleTrimClip(first, "end", -4); // 6 s at 1×; the second clip now starts at 6
  store.getState().setClipProp(first, { speed: 2 });
  assert.equal(clipOf(store, first).duration, 3, "twice as fast: half as long");
  store.getState().setClipProp(first, { speed: 0.25 });
  assert.equal(clipOf(store, first).duration, 6, "12 s at 0.25× would run into the next clip at 6 s");
  // A run of speed changes on one clip (a slider drag) is one undo step.
  store.getState().undo();
  assert.equal(clipOf(store, first).speed, 1);
  assert.equal(clipOf(store, first).duration, 6);
});

test("an inspector's edit and Delete are the updateClip and removeClip operations' edits: one graph from either", () => {
  const { store, first, second } = withClips();
  const before = store.getState();
  const byOperation = updateClip(before.graph, before.project, { clipId: first, patch: { speed: 2, opacity: 0.5, transform: { x: 40 } } });
  before.setClipProp(first, { speed: 2, opacity: 0.5 });
  store.getState().setClipTransform(first, { x: 40 });
  assert.deepEqual(store.getState().graph.nodes[first], byOperation.nodes[first]);
  assert.equal(clipOf(store, first).duration, 5, "re-timed by the operation too");
  // A title's text is no field of a video clip, and an unknown clip is named.
  assert.throws(() => updateClip(before.graph, before.project, { clipId: first, patch: { text: { text: "x" } } }), /is not a title/);
  assert.throws(() => removeClip(before.graph, { clipId: "nope" }), /no clip with id nope/);
  const mid = store.getState();
  mid.selectClip(second);
  mid.deleteSelected();
  assert.deepEqual(Object.keys(store.getState().graph.nodes).sort(), Object.keys(removeClip(mid.graph, { clipId: second }).nodes).sort());
});

test("a title over footage goes on a new track on top, where it shows", () => {
  const { store, track } = withClips();
  const id = store.getState().addTextClip(track, 2)!;
  const title = clipOf(store, id);
  assert.equal(title.start, 2, "at the time asked");
  assert.notEqual(title.trackId, track);
  const tracks = store.getState().project.tracks;
  assert.equal(tracks[0]!.id, title.trackId, "the first track draws in front");
});

test("a new video track goes on top; a new audio track at the bottom", () => {
  const store = createEditorStore();
  store.getState().loadProject(createProject("t"), {});
  const before = store.getState().project.tracks.map((t) => t.name);
  store.getState().addTrack("video");
  store.getState().addTrack("audio");
  const after = store.getState().project.tracks;
  assert.equal(after.length, before.length + 2);
  assert.equal(after[0]!.kind, "video");
  assert.equal(after[0]!.name, "V3");
  assert.equal(after[after.length - 1]!.kind, "audio");
  assert.equal(after[after.length - 1]!.name, "A3");
});

test("zoom to fit fills the timeline with the sequence, and asks the view to scroll back to the start", () => {
  const { store } = withClips(); // 16 s
  store.getState().setViewWidth(832);
  const before = store.getState().fitCount;
  store.getState().zoomToFit();
  assert.equal(store.getState().pixelsPerSecond, (832 - 32) / 16);
  assert.equal(store.getState().fitCount, before + 1);
});

test("the first video put in a new sequence gives it its size; the second does not change it; undo puts both back", () => {
  const store = createEditorStore();
  store.getState().loadProject(createProject("t"), { a: asset("a", 4), b: { ...asset("b", 4), width: 1280, height: 720 } });
  const track = store.getState().project.tracks[0]!.id;
  store.getState().addClipFromAsset("a", track, 0);
  assert.deepEqual([store.getState().project.settings.width, store.getState().project.settings.height], [640, 360]);
  store.getState().addClipFromAsset("b", track, 4);
  assert.equal(store.getState().project.settings.width, 640, "the first clip decided");
  store.getState().undo();
  store.getState().undo();
  assert.deepEqual([store.getState().project.settings.width, store.getState().project.settings.height], [1920, 1080]);
});

test("a rearrange (Ctrl+drag) puts the clip in at the nearest cut and closes the gap it left", () => {
  const { store, first, second, track } = withClips();
  const third = store.getState().addClipFromAsset("b", track, 16)!;
  // The 6 s clip at 16 s, dropped 3 s into the 10 s clip: the nearer cut is the clip's start.
  store.getState().rearrangeClip(third, track, 3);
  assert.deepEqual([first, second, third].map((id) => clipOf(store, id).start), [6, 16, 0]);
  // The second clip dropped past the middle of the first goes in at the first's end; nothing else moves.
  store.getState().rearrangeClip(second, track, 14);
  assert.deepEqual([first, second, third].map((id) => clipOf(store, id).start), [6, 16, 0]);
  // Dropped 1 s into the clip at the start: it goes in before it, and both clips after it move on by its length.
  store.getState().rearrangeClip(second, track, 1);
  assert.deepEqual([first, second, third].map((id) => clipOf(store, id).start), [12, 0, 6]);
  store.getState().undo();
  assert.deepEqual([first, second, third].map((id) => clipOf(store, id).start), [6, 16, 0], "one undo step");
});

test("a new title is the same part of the frame's height in any frame: 96 px at 1080 lines, 16 px at 180", () => {
  const store = createEditorStore();
  store.getState().loadProject(createProject("t"), {});
  const track = store.getState().project.tracks[0]!.id;
  const big = store.getState().addTextClip(track, 0)!;
  store.getState().setProjectSettings({ width: 320, height: 180 });
  const small = store.getState().addTextClip(track, 10)!;
  assert.deepEqual([clipOf(store, big).text!.fontSize, clipOf(store, small).text!.fontSize], [96, 16]);
});

test("an outside edit keeps the selected clip by its id, and a blank graph drops nothing", () => {
  const { store, first, second } = withClips();
  store.getState().selectClip(first);
  const g = store.getState().graph;
  store.getState().adoptGraph(g, { clear: true });
  assert.deepEqual(store.getState().selectedClipIds, [first]);
  store.getState().adoptGraph(projectToGraph(createProject(), {}), { clear: true });
  assert.deepEqual(store.getState().selectedClipIds, [first], "the empty moment of a file keeps the selection");
  store.getState().adoptGraph(g, { clear: true });
  store.getState().selectClip(second);
  assert.deepEqual(store.getState().selectedClipIds, [second]);
});

/** A clip with keys at 1, 2, 4 and 6 s on opacity. */
function withKeys() {
  const { store, first } = withClips();
  const s = store.getState();
  for (const [t, v] of [[1, 0], [2, 1], [4, 0.5], [6, 1]] as const) s.addKeyframeAt(first, "opacity", t, v);
  s.selectClip(first);
  const keys = () => clipOf(store, first).keyframes!.find((k) => k.property === "opacity")!.keys;
  return { store, first, keys };
}

test("a marquee in the key lane picks the keys it crosses, Shift adds, and the picked keys move and go together", () => {
  const { store, first, keys } = withKeys();
  const ids = keys().map((k) => k.id);
  store.getState().marqueeKeys(first, ["opacity"], 4.5, 1.5); // dragged right to left
  assert.deepEqual(store.getState().selectedKeyIds, [ids[1], ids[2]]);
  store.getState().marqueeKeys(first, ["opacity"], 5.5, 6.5, true);
  assert.deepEqual(store.getState().selectedKeyIds, [ids[1], ids[2], ids[3]], "Shift keeps the first marquee");
  store.getState().marqueeKeys(first, ["opacity"], 8, 9);
  assert.deepEqual(store.getState().selectedKeyIds, [], "a marquee over nothing picks nothing");
  store.getState().marqueeKeys(first, ["opacity"], 1.5, 4.5);
  const base = structuredClone(clipOf(store, first).keyframes!);
  store.getState().liveMoveKeys(first, base, store.getState().selectedKeyIds, 1);
  assert.deepEqual(keys().map((k) => k.time), [1, 3, 5, 6]);
  assert.equal(store.getState().deleteSelectedKeys(), true);
  assert.deepEqual(keys().map((k) => k.time), [1, 6], "both picked keys are deleted in one step");
  store.getState().undo();
  assert.equal(keys().length, 4);
});

test("dragging a Bezier handle writes the curve into the key, as fractions of its segment", () => {
  const { store, first, keys } = withKeys();
  const id = keys()[1]!.id;
  store.getState().selectKeys([id]);
  store.getState().setKeysEasing("bezier", [0.25, 0.1, 0.25, 1]);
  store.getState().liveSetBezierHandle(first, "opacity", id, 0, 0.5, -0.5);
  store.getState().liveSetBezierHandle(first, "opacity", id, 1, 1.7, 1.2);
  assert.deepEqual(keys()[1]!.bezier, [0.5, -0.5, 1, 1.2], "x is held in 0..1, y may overshoot");
  assert.equal(keys()[0]!.bezier, undefined, "the other keys are untouched");
  store.getState().liveSetBezierHandle(first, "opacity", keys()[3]!.id, 0, 0.5, 0.5);
  assert.equal(keys()[3]!.bezier, undefined, "a key that is not a Bezier ignores a handle");
});
