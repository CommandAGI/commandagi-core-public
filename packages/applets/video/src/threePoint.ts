// THREE-POINT EDITING (Premiere's insert and overwrite): a source's in and out, and where it lands in the sequence
// (the program's in point, else the playhead). With both program in and out set, the program range gives the length
// and the source's in starts it. The result is a list of clip edits the store applies as one undo step.
//
// Fit to fill (the fourth point): with all four points set, the marked source range is what the program range shows,
// so the clip plays at the rate that fills it (`speed = source length / program length`). A rate the media element
// cannot play is refused rather than silently shown at a different one (`RATE_MIN`/`RATE_MAX`, the clamp in
// ui/engine/playbackEngine.ts). It is an overwrite edit: the program range is replaced.
//
// Insert splits every unlocked track at the edit point and moves what follows later by the new clip's length
// (Premiere's sync lock, on for every track). Overwrite replaces what the targeted track holds in the range: clips
// inside go, a clip across the range is cut in two, a clip over an edge is trimmed.
//
// A video with sound patched to a video track and an audio track at once lands as two clips with one `link` name: the
// picture (its level 0, so the sound is not heard twice) and the sound, cut from the same in-out at the same rate.
// Patched to one track only, a video is one clip: on a video track it carries its sound; on an audio track it is its
// sound alone.
//
// PURE: a project and a source in, edits out.
import { clipFromAsset, linksOf, unusedLink } from "./project";
import { deepClone, uid } from "./utils";
import type { Clip, MediaAsset, Project, Track } from "./types";

export type ThreePointMode = "insert" | "overwrite" | "fit";

export type ClipEdit = { type: "edit"; id: string; patch: Partial<Clip> } | { type: "add"; clip: Clip } | { type: "remove"; id: string };

export interface ThreePointInput {
  mode: ThreePointMode;
  asset: MediaAsset;
  /** The source's in and out, in source seconds (null: its start and its end). */
  sourceIn: number | null;
  sourceOut: number | null;
  /** The program's in and out (the timeline's work area), and its playhead. */
  programIn: number | null;
  programOut: number | null;
  playhead: number;
  /** The targeted tracks (source patching): pictures go to `video`, sound to `audio`; null is a kind not patched. A
   *  video with sound goes to both when both are given. */
  video: string | null;
  audio: string | null;
}

export type ThreePointResult =
  /** `clip` is the picture (or the one clip); `clips` every clip the edit adds for the source, linked when two. */
  | { edits: ClipEdit[]; clip: Clip; clips: Clip[]; end: number }
  | { refused: "no-target" | "locked" | "empty" | "points" | "speed" };

const EPS = 1e-4;
/** A still has no length of its own: it lasts as long as a new still does. */
const STILL = 5;
/** The rate range the editor's media elements play (the clamp in ui/engine/playbackEngine.ts): a clip faster or
 *  slower than this would play at a rate it does not have, so a fit that needs one is refused. */
const RATE_MIN = 1 / 16;
const RATE_MAX = 16;

const trackOf = (project: Project, id: string | null, kind: "video" | "audio") => (id ? (project.tracks.find((t) => t.id === id && t.kind === kind) ?? null) : null);

/** The tracks the source goes to, by what it is: a sound to the audio target; a still to the video target; a video to
 *  the video target, and its sound to the audio target too when it has sound and that target is given. */
export function targetsFor(project: Project, asset: MediaAsset, video: string | null, audio: string | null): { picture: Track | null; sound: Track | null } {
  if (asset.kind === "audio") return { picture: null, sound: trackOf(project, audio, "audio") };
  if (asset.kind === "image") return { picture: trackOf(project, video, "video"), sound: null };
  return { picture: trackOf(project, video, "video"), sound: asset.hasAudio ? trackOf(project, audio, "audio") : null };
}

/** The first `L<n>` no clip of the project uses: the name a new picture and sound pair links by. */
export function nextLink(project: Project): string {
  return unusedLink(linksOf(project));
}

/** The part of `c` from `cut` (a timeline time inside it) to its end, as a clip of its own; keyframes follow it. */
function rightOf(c: Clip, cut: number): Clip {
  const left = cut - c.start;
  const r = deepClone(c);
  r.id = uid("clip");
  r.start = cut;
  r.duration = c.duration - left;
  r.inPoint = c.inPoint + left * c.speed;
  r.transitionIn = { kind: "none", duration: 0 };
  r.animIn = undefined;
  if (r.keyframes) r.keyframes = r.keyframes.map((k) => ({ ...k, keys: k.keys.filter((x) => x.time >= left - EPS).map((x) => ({ ...x, id: uid("kf"), time: Math.max(0, x.time - left) })) })).filter((k) => k.keys.length);
  return r;
}
/** `c` cut to end at `cut`: its keyframes after the cut go, and so does its outro. */
function leftPatch(c: Clip, cut: number): Partial<Clip> {
  const d = cut - c.start;
  const patch: Partial<Clip> = { duration: d, animOut: undefined };
  if (c.keyframes) patch.keyframes = c.keyframes.map((k) => ({ ...k, keys: k.keys.filter((x) => x.time <= d + EPS) })).filter((k) => k.keys.length);
  return patch;
}

export function threePointEdit(project: Project, input: ThreePointInput): ThreePointResult {
  const { asset, mode } = input;
  const { picture, sound } = targetsFor(project, asset, input.video, input.audio);
  const tracks = [picture, sound].filter((t): t is Track => !!t);
  if (!tracks.length) return { refused: "no-target" };
  if (tracks.some((t) => t.locked)) return { refused: "locked" };
  const still = asset.kind === "image";
  // A fit needs all four points: without them there is no ratio to fit. A still has no rate to fit with.
  const fit = mode === "fit" && !still;
  if (fit && (input.sourceIn == null || input.sourceOut == null || input.programIn == null || input.programOut == null))
    return { refused: "points" };
  const srcIn = still ? 0 : Math.max(0, input.sourceIn ?? 0);
  const srcEnd = still ? Infinity : asset.duration || Infinity;
  const at = Math.max(0, input.programIn ?? input.playhead);
  let length: number;
  if (input.programIn != null && input.programOut != null && input.programOut > input.programIn + EPS) length = input.programOut - input.programIn;
  else if (still) length = input.sourceOut != null && input.sourceIn != null ? input.sourceOut - input.sourceIn : STILL;
  else length = (input.sourceOut ?? srcEnd) - srcIn;
  length = Math.min(length, srcEnd - srcIn);
  if (!(length > EPS) || !Number.isFinite(length)) return { refused: "empty" };
  let speed = 1;
  if (fit) {
    const marked = input.sourceOut! - Math.max(0, input.sourceIn!);
    if (!(marked > EPS)) return { refused: "empty" };
    speed = marked / length;
    if (!(speed >= RATE_MIN && speed <= RATE_MAX)) return { refused: "speed" };
  }
  const end = at + length;

  const link = picture && sound ? nextLink(project) : undefined;
  const clips = tracks.map((track) => {
    const clip = clipFromAsset(asset, track.id, at);
    clip.inPoint = srcIn;
    clip.duration = length;
    if (speed !== 1) clip.speed = speed;
    if (track.kind === "audio") clip.kind = "audio";
    if (link) clip.link = link;
    // The picture of a pair is silent: its sound is the other clip.
    if (link && track === picture) clip.volume = 0;
    return clip;
  });
  const edits: ClipEdit[] = [];

  if (mode === "insert") {
    for (const t of project.tracks) {
      if (t.locked) continue;
      for (const c of t.clips) {
        const cEnd = c.start + c.duration;
        if (c.start >= at - EPS) edits.push({ type: "edit", id: c.id, patch: { start: c.start + length } });
        else if (cEnd > at + EPS) {
          edits.push({ type: "edit", id: c.id, patch: leftPatch(c, at) });
          const r = rightOf(c, at);
          r.start = end;
          edits.push({ type: "add", clip: { ...r, trackId: t.id } });
        }
      }
    }
  } else {
    for (const track of tracks) for (const c of track.clips) {
      const cEnd = c.start + c.duration;
      if (cEnd <= at + EPS || c.start >= end - EPS) continue;
      const before = c.start < at - EPS, after = cEnd > end + EPS;
      if (before && after) {
        edits.push({ type: "edit", id: c.id, patch: leftPatch(c, at) });
        edits.push({ type: "add", clip: { ...rightOf(c, end), trackId: track.id } });
      } else if (before) edits.push({ type: "edit", id: c.id, patch: leftPatch(c, at) });
      else if (after) {
        const r = rightOf(c, end);
        edits.push({ type: "edit", id: c.id, patch: { start: r.start, duration: r.duration, inPoint: r.inPoint, transitionIn: r.transitionIn, animIn: undefined, ...(r.keyframes || c.keyframes ? { keyframes: r.keyframes ?? [] } : {}) } });
      } else edits.push({ type: "remove", id: c.id });
    }
  }
  // The parts after a cut of a linked pair are a pair of their own: the same new name for the parts of one pair.
  const used = linksOf(project).add(link);
  const fresh = new Map<string, string>();
  for (const e of edits) {
    if (e.type !== "add" || !e.clip.link) continue;
    let name = fresh.get(e.clip.link);
    if (!name) fresh.set(e.clip.link, (name = unusedLink(used)));
    e.clip.link = name;
  }
  for (const clip of clips) edits.push({ type: "add", clip });
  return { edits, clip: clips[0]!, clips, end };
}

/** Match frame (F): the source frame the program shows at `time` in `clip`, and the clip's source in and out. */
export function matchFrame(clip: Clip, time: number): { time: number; in: number; out: number } {
  const local = Math.min(Math.max(time - clip.start, 0), clip.duration);
  return { time: clip.inPoint + local * clip.speed, in: clip.inPoint, out: clip.inPoint + clip.duration * clip.speed };
}
