// Three-point editing through the store, as the source monitor drives it: insert splits and pushes every unlocked
// track, overwrite replaces the targeted range, the program's in and out set the length, a locked target refuses.
//
// Run:  cd packages/applets/video && node --import tsx --test src/threePoint.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditorStore } from "./ui/state/store";
import { createProject, clipFromAsset } from "./project";
import type { MediaAsset } from "./types";

const asset = (id: string, kind: MediaAsset["kind"], duration: number): MediaAsset => ({ id, kind, name: `${id}.${kind === "audio" ? "wav" : "mp4"}`, url: `blob:${id}`, path: `${id}.mp4`, duration, width: 640, height: 360, hasAudio: kind !== "image" });

function setup() {
  const p = createProject("T");
  const v1 = p.tracks.filter((t) => t.kind === "video").at(-1)!; // V1, the lowest
  const a1 = p.tracks.find((t) => t.kind === "audio")!;
  const shot = asset("shot", "video", 10), take = asset("take", "video", 8), tone = asset("tone", "audio", 6);
  v1.clips.push({ ...clipFromAsset(shot, v1.id, 0), duration: 4 });
  a1.clips.push({ ...clipFromAsset(tone, a1.id, 1), duration: 4 });
  const store = createEditorStore();
  store.getState().loadProject(p, { shot, take, tone });
  return { store, v1: v1.id, a1: a1.id };
}
const clipsOf = (store: ReturnType<typeof setup>["store"], track: string) =>
  store
    .getState()
    .project.tracks.find((t) => t.id === track)!
    .clips.map((c) => [c.assetId, +c.start.toFixed(3), +c.duration.toFixed(3), +c.inPoint.toFixed(3)])
    .sort((a, b) => (a[1] as number) - (b[1] as number));

test("insert at the playhead splits every unlocked track and pushes what follows by the source's in–out", () => {
  const { store, v1, a1 } = setup();
  const s = store.getState();
  s.openSource("take");
  s.markSourceIn(2);
  s.markSourceOut(3.5);
  s.setCurrentTime(2);
  assert.equal(store.getState().editSource("insert"), true);
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 2, 0], ["take", 2, 1.5, 2], ["shot", 3.5, 2, 2]]);
  // The take has sound and both halves are patched by default: its sound lands on A1 beside the picture.
  assert.deepEqual(clipsOf(store, a1), [["tone", 1, 1, 0], ["take", 2, 1.5, 2], ["tone", 3.5, 3, 1]]);
  assert.equal(store.getState().currentTime, 3.5, "the playhead goes to the end of the edit");
  store.getState().undo();
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 4, 0]], "one undo step");
});

test("overwrite replaces the targeted range only; the program in and out give the length", () => {
  const { store, v1, a1 } = setup();
  const s = store.getState();
  s.openSource("take");
  s.togglePatch("audio"); // the A cell off: the picture alone, its sound in the clip
  s.markSourceIn(1);
  s.setRangeIn(1);
  s.setRangeOut(2);
  store.getState().editSource("overwrite");
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 1, 0], ["take", 1, 1, 1], ["shot", 2, 2, 2]]);
  assert.deepEqual(clipsOf(store, a1), [["tone", 1, 4, 0]], "an untargeted track is not touched");
});

test("sound goes to the audio target; a locked target refuses", () => {
  const { store, a1 } = setup();
  const s = store.getState();
  s.openSource("tone");
  s.setTarget("audio", a1);
  s.setCurrentTime(0);
  s.editSource("overwrite");
  assert.deepEqual(clipsOf(store, a1), [["tone", 0, 6, 0]]);
  store.getState().setTrackProp(a1, { locked: true });
  assert.equal(store.getState().editSource("insert"), false);
});

test("fit to fill: the marked source fills the program range at the rate it needs", () => {
  const { store, v1 } = setup();
  const s = store.getState();
  s.openSource("take"); // 8 s of source
  s.markSourceIn(2);
  s.markSourceOut(8); // 6 s marked
  s.setRangeIn(1);
  s.setRangeOut(3); // 2 s of program
  assert.equal(store.getState().editSource("fit"), true);
  const clips = store.getState().project.tracks.find((t) => t.id === v1)!.clips;
  const take = clips.find((c) => c.assetId === "take")!;
  assert.deepEqual(
    [+take.start.toFixed(3), +take.duration.toFixed(3), +take.inPoint.toFixed(3), +take.speed.toFixed(3)],
    [1, 2, 2, 3],
    "6 s of source in 2 s of program: the clip plays at 3×, from the source's in point",
  );
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 1, 0], ["take", 1, 2, 2], ["shot", 3, 1, 3]], "an overwrite of the program range");
  store.getState().undo();
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 4, 0]], "one undo step");
});

test("fit to fill refuses without all four points, and a rate the media elements cannot play", () => {
  const { store, v1 } = setup();
  const s = store.getState();
  s.openSource("take");
  s.markSourceIn(0);
  s.markSourceOut(8);
  s.clearRange();
  s.setRangeIn(1); // in, no out: three points, nothing to fit into
  assert.equal(store.getState().editSource("fit"), false);
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 4, 0]], "a refused fit changes nothing");
  // 8 s of source into 0.4 s of program is 20×: past the element's limit, so it is refused rather than shown at 16×.
  store.getState().setRangeOut(1.4);
  assert.equal(store.getState().editSource("fit"), false);
  assert.deepEqual(clipsOf(store, v1), [["shot", 0, 4, 0]]);
});

test("match frame opens the clip's media in the source monitor at the frame the program shows", () => {
  const { store, v1 } = setup();
  const id = store.getState().project.tracks.find((t) => t.id === v1)!.clips[0]!.id;
  store.getState().editClip(id, (c) => void (c.inPoint = 3));
  store.getState().setCurrentTime(1.5);
  store.getState().matchFrame();
  const src = store.getState().source!;
  assert.equal(src.assetId, "shot");
  assert.equal(src.time, 4.5);
  assert.deepEqual([src.in, src.out], [3, 7]);
  assert.equal(store.getState().monitor, "source");
});
