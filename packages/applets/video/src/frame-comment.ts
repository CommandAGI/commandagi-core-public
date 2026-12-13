/**
 * A COMMENT ON A VIDEO FRAME, AS AN EDIT REQUEST (docs/media.md § comments on a frame).
 *
 * A person pins a note to a frame of the video: a moment, a region of the picture, a drawing and words. That is the
 * ordinary annotation record of a run (`domain/world/annotations.js`), with `region` and `strokes` beside `at`. This
 * module reads such a record against the video's settings and makes the request the pane's agent receives: the frame
 * time, the region in frame pixels, the strokes in frame pixels, the words and a still of the frame. The words are not
 * read here. The agent is a model; it calls the video tools (`video_clips_at`, `video_update_clip`,
 * `video_add_text_clip` …) and each edit is written back into the video's code.
 *
 * Pure: no React, no network.
 */
import type { Annotation } from "@commandagi/world/annotations.js";
import { clipAt } from "./project";
import type { Project } from "./types";

export interface FrameSettings {
  width: number;
  height: number;
  fps: number;
}

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FrameStroke {
  points: { x: number; y: number }[];
  color?: string;
  width?: number;
}

/** What the pane's agent gets. Coordinates are the video's own pixels, origin at the frame's top left. */
export interface FrameEditRequest {
  kind: "video-frame-edit";
  /** The video document (its address, as the Drive names it). */
  file: string;
  /** The annotation this came from. */
  annotation: string;
  frame: { time: number; index: number; width: number; height: number; fps: number };
  /** The pinned region; the pinned point when the person pinned a point only (a region of 0 × 0 is not made up). */
  region: FrameRect | null;
  point: { x: number; y: number } | null;
  strokes: FrameStroke[];
  comment: string;
  /** A picture of the frame: a ref to the image file. */
  still: string | null;
}

export interface FrameCommentInput {
  annotation: Annotation;
  /** The video document the comment is about. */
  file: string;
  /** When the review run began (ISO); the annotation's moment is measured from it. */
  runStart: string;
  settings: FrameSettings;
  still?: string | null;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The seconds from the run's start to the annotation's moment, snapped to the video's frame. */
export function frameTimeOf(moment: string, runStart: string, fps: number): { time: number; index: number } {
  const seconds = (Date.parse(moment) - Date.parse(runStart)) / 1000;
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("the comment's moment is before the review began");
  const index = Math.round(seconds * fps);
  return { time: round(index / fps), index };
}

/** The request a pinned comment makes. Refuses a comment with no place on the frame: the agent cannot edit "somewhere". */
export function frameEditRequest({ annotation: a, file, runStart, settings, still = null }: FrameCommentInput): FrameEditRequest {
  const frameAnchor = a.anchor?.kind === "frame" ? a.anchor : null;
  const reg = a.region ?? frameAnchor?.region ?? null;
  const pt = a.at ?? frameAnchor?.point ?? null;
  const drawn = a.strokes ?? frameAnchor?.strokes ?? null;
  if (!reg && !pt && !drawn) throw new Error("a comment on a frame needs a place on it: a point, a region or a drawing");
  const { width, height, fps } = settings;
  const px = (p: { x: number; y: number }) => ({ x: round(p.x * width), y: round(p.y * height) });
  const frame = frameAnchor
    ? { time: round(frameAnchor.time), index: frameAnchor.frameIndex ?? Math.round(frameAnchor.time * (frameAnchor.fps ?? fps)) }
    : frameTimeOf(a.moment, runStart, fps);
  return {
    kind: "video-frame-edit",
    file,
    annotation: a.id,
    frame: { ...frame, width, height, fps: frameAnchor?.fps ?? fps },
    region: reg ? { x: round(reg.x * width), y: round(reg.y * height), w: round(reg.w * width), h: round(reg.h * height) } : null,
    point: pt ? px(pt) : null,
    strokes: (drawn ?? []).map((s) => ({ points: s.points.map(px), ...(s.color ? { color: s.color } : {}), ...(s.width ? { width: s.width } : {}) })),
    comment: a.text,
    still,
  };
}

/**
 * The message the agent reads: a sentence that says what is asked, and the request as data. Nothing in the comment is
 * parsed by a program. The agent reads the still, finds the clips with `video_clips_at`, edits with the video tools and
 * answers in words.
 */
export function frameEditMessage(r: FrameEditRequest): string {
  return [
    `A person commented on frame ${r.frame.index} (${r.frame.time} s) of ${r.file} and wants an edit.`,
    "Look at the still, find the clips on that frame with video_clips_at, make the edit with the video tools (they write it into the video's code), then say what you changed.",
    "```json",
    JSON.stringify(r, null, 2),
    "```",
  ].join("\n");
}

/** Clips on the timeline at a time, topmost track first: what `video_clips_at` answers. */
export function clipsAt(project: Project, time: number) {
  const out = [];
  for (const track of project.tracks) {
    const clip = clipAt(track, time);
    if (!clip) continue;
    out.push({
      id: clip.id,
      trackId: track.id,
      track: track.name,
      kind: clip.kind,
      name: clip.name,
      start: clip.start,
      duration: clip.duration,
      ...(clip.text ? { text: clip.text.text } : {}),
      ...(clip.transform ? { transform: clip.transform } : {}),
      ...(clip.opacity !== undefined ? { opacity: clip.opacity } : {}),
    });
  }
  return out;
}
