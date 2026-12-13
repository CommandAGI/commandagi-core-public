/**
 * The editing rules the store applies (state/editing.ts), tested without a store or a page: what the J/K/L keys do to the
 * rate, where a slip and a ripple trim land, what a speed change does to a clip's length, and where a title goes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  placeOverlay,
  retimedDuration,
  rippleTrimPatch,
  shuttleHeard,
  shuttleRate,
  sizeFromFirstClip,
  slipInPoint,
} from "./editing";
import { editPoints } from "../ui/useShortcuts";
import { ShuttleClock } from "../engine/playbackEngine";
import { createProject, createTextClip } from "../../project";
import { projectToGraph } from "../../graph";
import type { Clip } from "../../types";

test("L from rest plays forward; L again doubles to 2×, 4×, 8× and stays at 8×", () => {
  assert.equal(shuttleRate(0, 1), 1);
  assert.equal(shuttleRate(1, 1), 2);
  assert.equal(shuttleRate(2, 1), 4);
  assert.equal(shuttleRate(4, 1), 8);
  assert.equal(shuttleRate(8, 1), 8);
});

test("a shuttle is heard at 1× and 2× forward (2× with its pitch kept); reverse and 4× or more are silent", () => {
  assert.deepEqual([-2, -1, 1, 2, 4, 8].map(shuttleHeard), [false, false, true, true, false, false]);
});

test("J is the same ladder backward, and the opposite key slows the run down to a stop before reversing", () => {
  assert.equal(shuttleRate(0, -1), -1);
  assert.equal(shuttleRate(-1, -1), -2);
  assert.equal(shuttleRate(-8, -1), -8);
  // Playing forward at 4×: J halves to 2×, again to 1×, again stops (it does not jump straight to backward).
  assert.equal(shuttleRate(4, -1), 2);
  assert.equal(shuttleRate(2, -1), 1);
  assert.equal(shuttleRate(1, -1), 0);
  assert.equal(shuttleRate(-2, 1), -1);
  assert.equal(shuttleRate(-1, 1), 0);
});

test("a shuttle clock runs at its rate either way, carries on from where it is at a new rate, and follows a seek", () => {
  const clock = new ShuttleClock();
  assert.deepEqual(clock.tick(2, 1, 0), { time: 2, rebased: true }, "the first tick starts from the playhead");
  clock.emitted(2);
  assert.deepEqual(clock.tick(2, 1, 500), { time: 2.5, rebased: false });
  clock.emitted(2.5);
  assert.deepEqual(clock.tick(2.5, -4, 500), { time: 2.5, rebased: true }, "a new rate carries on from where it is");
  clock.emitted(2.5);
  assert.equal(clock.tick(2.5, -4, 750).time, 1.5, "backward at 4×: one second of footage in a quarter second");
  clock.emitted(1.5);
  assert.deepEqual(clock.tick(6, -4, 800), { time: 6, rebased: true }, "a seek from outside moves the base");
  clock.stop();
  assert.deepEqual(clock.tick(0, 8, 900), { time: 0, rebased: true }, "after a stop it starts again from the playhead");
});

test("a slip moves the in point by the source seconds asked and never outside the source", () => {
  const clip = { inPoint: 1, duration: 4, speed: 1 };
  assert.equal(slipInPoint(clip, 0.5, 10), 1.5);
  assert.equal(slipInPoint(clip, -5, 10), 0, "not before the start of the source");
  assert.equal(slipInPoint(clip, 9, 10), 6, "the clip must still have 4 s of source after its in point");
  // Faster clips use more source for the same length on the timeline.
  assert.equal(slipInPoint({ inPoint: 0, duration: 4, speed: 2 }, 9, 10), 2);
  assert.equal(slipInPoint({ inPoint: 3, duration: 4, speed: 1 }, 2, Infinity), 5, "a still or a generator has no end");
});

test("a ripple trim of the start keeps the head where it is and pulls the later clips left by the length removed", () => {
  const clip = { start: 10, duration: 6, inPoint: 2, speed: 1 };
  const p = rippleTrimPatch(clip, "start", 1.5, 30)!;
  assert.deepEqual(p.clip, { start: 10, duration: 4.5, inPoint: 3.5 });
  assert.equal(p.shift, -1.5);
});

test("a ripple trim of the start outward reveals earlier footage and pushes the later clips right", () => {
  const clip = { start: 10, duration: 6, inPoint: 2, speed: 1 };
  const p = rippleTrimPatch(clip, "start", -1, 30)!;
  assert.deepEqual(p.clip, { start: 10, duration: 7, inPoint: 1 });
  assert.equal(p.shift, 1);
  // ...but only as far back as the source goes.
  const q = rippleTrimPatch(clip, "start", -5, 30)!;
  assert.equal(q.clip.inPoint, 0);
  assert.equal(q.clip.duration, 8);
});

test("a ripple trim of the end moves what follows by the change in length; it stops at the end of the source", () => {
  const clip = { start: 0, duration: 4, inPoint: 1, speed: 1 };
  const shorter = rippleTrimPatch(clip, "end", -1, 20)!;
  assert.deepEqual(shorter.clip, { start: 0, duration: 3, inPoint: 1 });
  assert.equal(shorter.shift, -1);
  const longer = rippleTrimPatch(clip, "end", 100, 6)!;
  assert.equal(longer.clip.duration, 5, "1 s of source is used already: 5 s remain");
  assert.equal(longer.shift, 1);
  assert.equal(rippleTrimPatch({ ...clip, duration: 5 }, "end", 3, 6), null, "nothing left to reveal: no change");
});

test("a trim never takes a clip under its minimum length", () => {
  const clip = { start: 0, duration: 1, inPoint: 0, speed: 1 };
  assert.equal(rippleTrimPatch(clip, "end", -5, 10)!.clip.duration, 0.05);
  assert.ok(rippleTrimPatch(clip, "start", 5, 10)!.clip.duration >= 0.05 - 1e-9);
});

test("a speed change keeps showing the same stretch of source: faster is shorter, slower is longer", () => {
  assert.equal(retimedDuration({ duration: 6, speed: 1 }, 2, Infinity), 3);
  assert.equal(retimedDuration({ duration: 6, speed: 1 }, 0.5, Infinity), 12);
  assert.equal(retimedDuration({ duration: 3, speed: 2 }, 1, Infinity), 6);
  // The next clip on the track limits how long it can grow.
  assert.equal(retimedDuration({ duration: 6, speed: 1 }, 0.5, 8), 8);
  assert.equal(retimedDuration({ duration: 0.1, speed: 1 }, 100, Infinity), 0.05);
});

const twoVideoTracks = () => {
  const project = createProject("t");
  const [v2, v1] = project.tracks.filter((t) => t.kind === "video");
  const clip = (trackId: string, start: number, duration: number): Clip => ({
    ...createTextClip(trackId, start),
    id: `c-${trackId}-${start}`,
    start,
    duration,
  });
  return { project, v2: v2!, v1: v1!, clip };
};

test("a title goes on the track it was asked for when that time is free", () => {
  const { project, v2 } = twoVideoTracks();
  const graph = projectToGraph(project, {});
  const title = createTextClip(v2.id, 1);
  const g = placeOverlay({ project, graph }, v2, title);
  assert.equal(title.trackId, v2.id);
  assert.equal(title.start, 1);
  assert.equal(g, graph, "no track was added");
});

test("a title over a clip goes to a new track on top, not down to a lower one that would hide it", () => {
  const { project, v2, clip } = twoVideoTracks();
  v2.clips.push(clip(v2.id, 0, 6));
  const graph = projectToGraph(project, {});
  const title = createTextClip(v2.id, 1);
  const g = placeOverlay({ project, graph }, v2, title);
  assert.notEqual(title.trackId, v2.id);
  assert.equal(title.start, 1, "at the playhead, not pushed to the end of the clip");
  assert.notEqual(g, graph);
  assert.ok(g.nodes[title.trackId], "the new track is in the graph");
});

test("a title asked for a lower track uses a free track above it", () => {
  const { project, v2, v1, clip } = twoVideoTracks();
  v1.clips.push(clip(v1.id, 0, 6));
  const graph = projectToGraph(project, {});
  const title = createTextClip(v1.id, 1);
  placeOverlay({ project, graph }, v1, title);
  assert.equal(title.trackId, v2.id);
});

test("Up and Down jump between the edit points: every clip start and end, and zero", () => {
  const { project, v2, v1, clip } = twoVideoTracks();
  v2.clips.push(clip(v2.id, 2, 3));
  v1.clips.push(clip(v1.id, 0, 4));
  assert.deepEqual(editPoints(project), [0, 2, 4, 5]);
});

test("the first picture in an untouched sequence gives it its size, even numbers, at most 4K", () => {
  const def = { width: 1920, height: 1080 };
  assert.deepEqual(sizeFromFirstClip(def, { width: 640, height: 360 }), { width: 640, height: 360 });
  assert.deepEqual(sizeFromFirstClip(def, { width: 1080, height: 1920 }), { width: 1080, height: 1920 }, "vertical stays vertical");
  assert.deepEqual(sizeFromFirstClip(def, { width: 721, height: 405 }), { width: 722, height: 406 });
  assert.deepEqual(sizeFromFirstClip(def, { width: 7680, height: 4320 }), { width: 3840, height: 2160 });
  assert.equal(sizeFromFirstClip(def, { width: 0, height: 0 }), null, "audio has no size");
  assert.equal(sizeFromFirstClip({ width: 1280, height: 720 }, { width: 640, height: 360 }), null, "a size someone chose stays");
});
