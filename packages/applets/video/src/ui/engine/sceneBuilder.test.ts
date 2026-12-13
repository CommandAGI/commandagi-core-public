// A transition's alignment on the cut, in the frames the preview and the export draw (both through buildScene and
// framePlan): "start" plays after the cut, "center" across it, "end" before it. Before the cut the clip coming in shows
// its handle (the media before its in point) while it has one, else its first frame, over the clip still playing.
//
// Run:  cd packages/applets/video && node --import tsx --test src/ui/engine/sceneBuilder.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildScene, framePlan, transitionWindow, type SceneProvider } from "./sceneBuilder";
import { createProject, createTrack } from "../../project";
import { DEFAULT_COLOR, DEFAULT_TRANSFORM, type Clip, type Project } from "../../types";

function clip(id: string, start: number, inPoint: number, align?: string): Clip {
  return {
    id, trackId: "v", kind: "video", assetId: id, name: id, start, duration: 2, inPoint, speed: 1, opacity: 1, volume: 1,
    transform: { ...DEFAULT_TRANSFORM }, color: { ...DEFAULT_COLOR }, effects: [], trackers: [],
    transitionIn: id === "b" ? { kind: "crossDissolve", duration: 1, ...(align ? { params: { align } } : {}) } : { kind: "none", duration: 0 },
  };
}
function cut(align?: string, inPoint = 3): Project {
  const p = createProject("T");
  const v = { ...createTrack("video", "V1"), id: "v", clips: [clip("a", 0, 0), clip("b", 2, inPoint, align)] };
  return { ...p, tracks: [v] };
}
const provider: SceneProvider = { visual: (c) => ({ source: { id: c.id } as unknown as TexImageSource, width: 4, height: 4 }) };
const scene = (p: Project, time: number) =>
  buildScene(p, {}, time, provider).map((l) => ({ shows: (l.source as unknown as { id: string }).id, from: l.transition ? (l.transition.from.source as unknown as { id: string }).id : null, progress: l.transition?.progress ?? null }));

test("the window of each alignment", () => {
  assert.deepEqual(transitionWindow(cut().tracks[0]!.clips[1]!), { from: 2, to: 3 });
  assert.deepEqual(transitionWindow(cut("center").tracks[0]!.clips[1]!), { from: 1.5, to: 2.5 });
  assert.deepEqual(transitionWindow(cut("end").tracks[0]!.clips[1]!), { from: 1, to: 2 });
});

test("start: after the cut, the incoming clip over the outgoing one's last frame", () => {
  assert.deepEqual(scene(cut(), 1.5), [{ shows: "a", from: null, progress: null }]);
  assert.deepEqual(scene(cut(), 2.5), [{ shows: "b", from: "a", progress: 0.5 }]);
  assert.deepEqual(framePlan(cut(), 2.5).map((e) => [e.clip.id, e.sourceTime, e.frozen]), [["b", 3.5, false], ["a", 2 - 1e-3, true]]);
});

test("end: before the cut, the incoming clip's handle over the outgoing clip, which still plays", () => {
  assert.deepEqual(scene(cut("end"), 1.5), [{ shows: "b", from: "a", progress: 0.5 }]);
  assert.deepEqual(framePlan(cut("end"), 1.5).map((e) => [e.clip.id, e.sourceTime, e.frozen]), [["b", 2.5, true], ["a", 1.5, false]]);
  assert.deepEqual(scene(cut("end"), 2.2), [{ shows: "b", from: null, progress: null }], "after the cut it is over");
  // No handle (in point 0): the incoming clip holds its first frame.
  assert.deepEqual(framePlan(cut("end", 0), 1.5).map((e) => [e.clip.id, e.sourceTime]), [["b", 0], ["a", 1.5]]);
});

test("center: half before the cut, half after", () => {
  assert.deepEqual(scene(cut("center"), 1.75), [{ shows: "b", from: "a", progress: 0.25 }]);
  assert.deepEqual(scene(cut("center"), 2.25), [{ shows: "b", from: "a", progress: 0.75 }]);
});
