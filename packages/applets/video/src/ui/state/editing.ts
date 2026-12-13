// The editing rules the store applies, as plain functions of clips and times: what a shuttle key does to the rate, where
// a slip or a ripple trim lands, what a speed change does to a clip's length, where an overlay clip goes. Pure, so they
// are tested without a store or a page (state/editing.test.ts).
import type { OpGraph } from "@commandagi/document/graph";
import type { Clip, Project, Track } from "../../types";
import { createTrack, overlaps } from "../../project";
import { clamp } from "../../utils";
import { insertTrackNode } from "../../graph";

/**
 * Where an overlay clip (a title, a shape, an adjustment layer) goes: the track it was asked for when that stretch of
 * time is free there, else the nearest track ABOVE it with room (a lower track draws behind and would hide it), else
 * a new video track on top. Nothing overlaps on a track, so a title at 1 s over a clip on V2 lands on a new V3 at 1 s
 * instead of being pushed to the end of V2. Sets the clip's track; returns the graph (with the new track in it when
 * one was made). The clip keeps the start it was given.
 */
export function placeOverlay(s: { project: Project; graph: OpGraph }, asked: Track, clip: Clip): OpGraph {
  const video = s.project.tracks.filter((t) => t.kind === "video");
  const askedAt = video.findIndex((t) => t.id === asked.id);
  // Front to back, the first track is drawn on top: the asked one, then each one above it, nearest first.
  const candidates = askedAt < 0 ? [] : video.slice(0, askedAt + 1).reverse();
  const home = candidates.find((t) => !t.locked && !overlaps(t, { ...clip, trackId: t.id }));
  if (home) {
    clip.trackId = home.id;
    return s.graph;
  }
  const track = createTrack("video", `V${video.length + 1}`);
  clip.trackId = track.id;
  return insertTrackNode(s.graph, track, 0);
}

/**
 * The frame size a new sequence takes from the first picture put in it: the picture's own size (even numbers, the longer
 * side at most 3840), so a phone's vertical video is not letterboxed into a landscape frame. null when the picture has
 * no size (audio) or the sequence's size was already chosen (anything but the untouched 1920 × 1080 default).
 */
export function sizeFromFirstClip(
  settings: { width: number; height: number },
  picture: { width: number; height: number },
): { width: number; height: number } | null {
  if (settings.width !== 1920 || settings.height !== 1080) return null;
  if (!(picture.width > 0 && picture.height > 0)) return null;
  const scale = Math.min(1, 3840 / Math.max(picture.width, picture.height));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(picture.width), height: even(picture.height) };
}

/**
 * A clip's length after its speed becomes `speed`: the same stretch of source at the new rate (`duration * speed` stays),
 * shortened when the next clip on the track starts `room` seconds after this one does, and never below the minimum.
 */
export function retimedDuration(
  clip: { duration: number; speed: number },
  speed: number,
  room: number,
): number {
  const stretched = (clip.duration * clip.speed) / speed;
  return Math.max(0.05, Math.min(stretched, room));
}

/** What a press on the timeline does: V select (move, trim), B ripple, N roll, C razor, Y slip, H hand (pan), T type (a title where you click on the program monitor). */
export type EditTool = "select" | "ripple" | "roll" | "razor" | "slip" | "hand" | "type";

/** The shuttle ladder (J / K / L): backward and forward at 1×, 2×, 4×, 8×. From rest the key starts at 1×; a press in
 *  the running direction doubles the speed; the opposite direction halves it (through 1× to a stop). */
export function shuttleRate(current: number, dir: -1 | 1): number {
  if (current === 0) return dir;
  if (Math.sign(current) === dir) return dir * Math.min(8, Math.abs(current) * 2);
  const slower = Math.abs(current) / 2;
  return slower < 1 ? 0 : Math.sign(current) * slower;
}

/** Whether a shuttle at `rate` is heard: at 1× and 2× forward (2× with its pitch kept); reverse and faster runs are
 *  silent, like a scrub. */
export function shuttleHeard(rate: number): boolean {
  return rate === 1 || rate === 2;
}

/** A clip's new in point after slipping `delta` source seconds, held inside the source. */
export function slipInPoint(
  clip: { inPoint: number; duration: number; speed: number },
  delta: number,
  sourceDuration: number,
): number {
  const used = clip.duration * clip.speed;
  const max = Number.isFinite(sourceDuration) ? Math.max(0, sourceDuration - used) : Infinity;
  return clamp(clip.inPoint + delta, 0, max);
}

/**
 * A ripple trim of one edge by `delta` timeline seconds: the clip's new fields and how far the clips after it move.
 * Trimming the start keeps the clip's head in place (later clips shift by minus the length change); trimming the end
 * moves everything after it by the length change. null: nothing changes (it would take the clip below its minimum
 * or past the start of its source).
 */
export function rippleTrimPatch(
  clip: { start: number; duration: number; inPoint: number; speed: number },
  edge: "start" | "end",
  delta: number,
  sourceDuration: number,
): { clip: { start: number; duration: number; inPoint: number }; shift: number } | null {
  const minDur = 0.05;
  if (edge === "start") {
    const d = clamp(delta, -clip.inPoint / clip.speed, clip.duration - minDur);
    if (Math.abs(d) < 1e-9) return null;
    // The head stays at `start`; the source in point moves, the length shrinks by d, and later clips follow.
    return {
      clip: { start: clip.start, duration: clip.duration - d, inPoint: clip.inPoint + d * clip.speed },
      shift: -d,
    };
  }
  let newDuration = Math.max(minDur, clip.duration + delta);
  if (Number.isFinite(sourceDuration))
    newDuration = Math.min(newDuration, (sourceDuration - clip.inPoint) / clip.speed);
  const d = newDuration - clip.duration;
  if (Math.abs(d) < 1e-9) return null;
  return { clip: { start: clip.start, duration: newDuration, inPoint: clip.inPoint }, shift: d };
}


/** The clip on `clip`'s track that meets it at `edge` (ends where it starts, or starts where it ends): the other side
 *  of the cut a roll moves. null when a gap or the track's end is there. */
export function rollNeighbour<C extends { id: string; start: number; duration: number }>(clips: readonly C[], clip: C, edge: "start" | "end"): C | null {
  const at = edge === "start" ? clip.start : clip.start + clip.duration;
  return clips.find((c) => c.id !== clip.id && Math.abs((edge === "start" ? c.start + c.duration : c.start) - at) < 1e-4) ?? null;
}

/**
 * How far the cut between `left` and `right` (adjacent clips of one track) can roll toward `delta` timeline seconds: the
 * left clip grows by what the right one loses, so the program keeps its length. Each keeps the minimum length, the
 * left clip cannot show past the end of its source and the right one before its start.
 */
export function rollDelta(
  left: { duration: number; inPoint: number; speed: number },
  right: { duration: number; inPoint: number; speed: number },
  delta: number,
  leftSource: number,
): number {
  const minDur = 0.05;
  let hi = right.duration - minDur;
  if (Number.isFinite(leftSource)) hi = Math.min(hi, (leftSource - left.inPoint) / left.speed - left.duration);
  const lo = Math.max(minDur - left.duration, -right.inPoint / right.speed);
  return clamp(delta, Math.min(lo, 0), Math.max(hi, 0));
}
