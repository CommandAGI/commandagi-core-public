import {
  Clip,
  ClipKind,
  DEFAULT_COLOR,
  DEFAULT_MIDI,
  DEFAULT_RENDERABLE,
  DEFAULT_STICKER,
  DEFAULT_TEXT,
  DEFAULT_TRANSFORM,
  MediaAsset,
  MidiClipData,
  NO_TRANSITION,
  Project,
  RenderableOptions,
  StickerOptions,
  Track,
  TrackKind,
} from "./types";
import { deepClone, uid } from "./utils";

export function createTrack(kind: TrackKind, name: string): Track {
  return {
    id: uid("trk"),
    kind,
    name,
    clips: [],
    muted: false,
    hidden: false,
    locked: false,
    height: kind === "video" ? 64 : kind === "midi" ? 56 : 48,
    volume: 1,
  };
}

/**
 * The track a new clip of this kind goes on (Premiere's habit): a picture on the lowest video track (V1, drawn under the
 * others), a sound on the first audio track (A1). An open, visible track first.
 */
export function homeTrack(tracks: Track[], kind: "video" | "audio"): Track | undefined {
  const own = tracks.filter((t) => t.kind === kind);
  const ordered = kind === "video" ? [...own].reverse() : own;
  return ordered.find((t) => !t.locked && !t.hidden) ?? ordered[0];
}

export function createProject(name = "Untitled Project"): Project {
  const now = Date.now();
  return {
    id: uid("proj"),
    name,
    settings: {
      width: 1920,
      height: 1080,
      fps: 30,
      sampleRate: 48000,
      background: "#000000",
    },
    tracks: [
      createTrack("video", "V2"),
      createTrack("video", "V1"),
      createTrack("audio", "A1"),
      createTrack("audio", "A2"),
    ],
    createdAt: now,
    updatedAt: now,
  };
}

/** Build a clip from an asset, sized to the asset's natural duration. */
export function clipFromAsset(asset: MediaAsset, trackId: ID, start: number): Clip {
  const kind: ClipKind = asset.kind;
  const duration = asset.kind === "image" ? 5 : asset.duration || 5;
  return {
    id: uid("clip"),
    trackId,
    kind,
    assetId: asset.id,
    name: asset.name,
    start,
    duration,
    inPoint: 0,
    speed: 1,
    opacity: 1,
    volume: 1,
    blendMode: "normal",
    transform: deepClone(DEFAULT_TRANSFORM),
    color: deepClone(DEFAULT_COLOR),
    effects: [],
    transitionIn: deepClone(NO_TRANSITION),
    trackers: [],
  };
}

function baseSynthetic(
  trackId: ID,
  kind: ClipKind,
  name: string,
  start: number,
  duration: number,
): Clip {
  return {
    id: uid("clip"),
    trackId,
    kind,
    name,
    start,
    duration,
    inPoint: 0,
    speed: 1,
    opacity: 1,
    volume: 1,
    blendMode: "normal",
    transform: deepClone(DEFAULT_TRANSFORM),
    color: deepClone(DEFAULT_COLOR),
    effects: [],
    transitionIn: deepClone(NO_TRANSITION),
    trackers: [],
  };
}

export function createTextClip(trackId: ID, start: number, duration = 5): Clip {
  const clip = baseSynthetic(trackId, "text", "Title", start, duration);
  clip.text = deepClone(DEFAULT_TEXT);
  return clip;
}

export function createShapeClip(
  trackId: ID,
  start: number,
  sticker?: Partial<StickerOptions>,
  duration = 5,
): Clip {
  const clip = baseSynthetic(trackId, "shape", "Sticker", start, duration);
  clip.sticker = { ...deepClone(DEFAULT_STICKER), ...sticker };
  return clip;
}

export function createMidiClip(
  trackId: ID,
  start: number,
  midi?: Partial<MidiClipData>,
  duration = 8,
): Clip {
  const clip = baseSynthetic(trackId, "midi", "MIDI", start, duration);
  clip.midi = { ...deepClone(DEFAULT_MIDI), ...midi };
  return clip;
}

/**
 * A clip that INSTANCES a live 2D document (a drawing artboard) on the timeline.
 *
 * The reference is stored and the source is not: no artboard content is read here and none is copied
 * into the project, at insertion time or ever. See {@link RenderableOptions}.
 */
export function createRenderableClip(
  trackId: ID,
  start: number,
  renderable?: Partial<RenderableOptions>,
  duration = 5,
): Clip {
  const clip = baseSynthetic(trackId, "renderable", "Artboard", start, duration);
  clip.renderable = { ...deepClone(DEFAULT_RENDERABLE), ...renderable };
  return clip;
}

export function createAdjustmentClip(trackId: ID, start: number, duration = 5): Clip {
  return baseSynthetic(trackId, "adjustment", "Adjustment", start, duration);
}

type ID = string;

/** Whether a clip kind may live on a track kind. */
export function clipFitsTrack(trackKind: TrackKind, clipKind: ClipKind): boolean {
  if (trackKind === "audio") return clipKind === "audio";
  if (trackKind === "midi") return clipKind === "midi";
  // video track
  return (
    clipKind === "video" ||
    clipKind === "image" ||
    clipKind === "text" ||
    clipKind === "shape" ||
    clipKind === "renderable" ||
    clipKind === "adjustment"
  );
}

/** Total timeline duration = end of the last clip across all tracks. */
export function projectDuration(project: Project): number {
  let max = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      max = Math.max(max, clip.start + clip.duration);
    }
  }
  return max;
}

/** The clip active at `time` on a given track (or null). */
export function clipAt(track: Track, time: number): Clip | null {
  for (const clip of track.clips) {
    if (time >= clip.start && time < clip.start + clip.duration) return clip;
  }
  return null;
}

export function findClip(project: Project, clipId: ID): { track: Track; clip: Clip } | null {
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}

// A LINKED PAIR (one take's picture and sound, `link` in code) is edited as one thing: a selection of either clip is a
// selection of both, and a move, trim, roll, split or delete acts on every clip of the link.

/** `ids` and every clip that shares a `link` name with one of them, `ids` first and in their order. */
export function withLinked(project: Project, ids: readonly ID[]): ID[] {
  const links = new Set<string>();
  for (const id of ids) {
    const link = findClip(project, id)?.clip.link;
    if (link) links.add(link);
  }
  const out = [...ids];
  if (!links.size) return out;
  for (const t of project.tracks) for (const c of t.clips) if (c.link && links.has(c.link) && !out.includes(c.id)) out.push(c.id);
  return out;
}

/** The other clips of `clipId`'s link, with their tracks. */
export function partnersOf(project: Project, clipId: ID): { track: Track; clip: Clip }[] {
  const link = findClip(project, clipId)?.clip.link;
  if (!link) return [];
  return project.tracks.flatMap((track) => track.clips.filter((c) => c.link === link && c.id !== clipId).map((clip) => ({ track, clip })));
}

/** The first `L<n>` not in `used`; it is added to `used`, so a run of calls names a run of pairs. */
export function unusedLink(used: Set<string | undefined>): string {
  let n = 1;
  while (used.has(`L${n}`)) n++;
  used.add(`L${n}`);
  return `L${n}`;
}

/** Every link name the project uses. */
export function linksOf(project: Project): Set<string | undefined> {
  return new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.link)));
}

/** Source-media time for a given timeline time within a clip. */
export function clipSourceTime(clip: Clip, timelineTime: number): number {
  return clip.inPoint + (timelineTime - clip.start) * clip.speed;
}

/**
 * When a clip ENDS on the timeline. Derived, never stored: `start` + `duration` is the one representation
 * of a clip's span this model has, and a second `end` field would be a number that could disagree with it.
 * Named because "a clip carries its own start and end" is the property that makes a timeline's fan-in
 * order-agnostic, and a property worth relying on is worth being able to call by name.
 */
export function clipEnd(clip: Clip): number {
  return clip.start + clip.duration;
}

/** The clip's window into its SOURCE, in source seconds — the in/out `inPoint` + `speed` already imply. */
export function clipSourceSpan(clip: Clip): { in: number; out: number } {
  return { in: clip.inPoint, out: clip.inPoint + clip.duration * (clip.speed || 1) };
}

/** Does adding/moving `candidate` overlap any existing clip on the track? */
export function overlaps(track: Track, candidate: Clip, ignoreId?: ID): boolean {
  const aStart = candidate.start;
  const aEnd = candidate.start + candidate.duration;
  for (const c of track.clips) {
    if (c.id === ignoreId || c.id === candidate.id) continue;
    const bStart = c.start;
    const bEnd = c.start + c.duration;
    if (aStart < bEnd - 1e-6 && bStart < aEnd - 1e-6) return true;
  }
  return false;
}

/** Find the nearest non-overlapping start >= desiredStart on a track. */
export function resolvePlacement(track: Track, candidate: Clip, ignoreId?: ID): number {
  if (!overlaps(track, candidate, ignoreId)) return candidate.start;
  // Snap to the end of the clip we collide with, scanning forward.
  const sorted = [...track.clips]
    .filter((c) => c.id !== ignoreId && c.id !== candidate.id)
    .sort((a, b) => a.start - b.start);
  let start = candidate.start;
  for (const c of sorted) {
    const cEnd = c.start + c.duration;
    if (start < cEnd && c.start < start + candidate.duration) {
      start = cEnd;
    }
  }
  return start;
}

/**
 * A rearrange (a Ctrl+drag of a clip): the clip leaves its place and the gap it leaves closes; it goes in at the cut
 * nearest `time` on the target track (a time inside a clip goes to that clip's nearer end, a time in a gap stays), and
 * every clip from there on moves later by its length. → the new start of each clip that moves, by id (the moved clip
 * included); null when the clip is not on `tracks`.
 */
export function rearrange(tracks: Track[], clipId: ID, targetTrackId: ID, time: number): Map<ID, number> | null {
  const source = tracks.find((t) => t.clips.some((c) => c.id === clipId));
  const target = tracks.find((t) => t.id === targetTrackId);
  const clip = source?.clips.find((c) => c.id === clipId);
  if (!source || !target || !clip) return null;
  const starts = new Map<ID, number>();
  const startOf = (c: Clip) => starts.get(c.id) ?? c.start;
  // The gap closes: what followed the clip on its own track moves back by its length.
  for (const c of source.clips)
    if (c.id !== clipId && c.start >= clip.start + clip.duration - 1e-6) starts.set(c.id, c.start - clip.duration);
  const others = target.clips.filter((c) => c.id !== clipId);
  let at = Math.max(0, time);
  const under = others.find((c) => at > startOf(c) + 1e-6 && at < startOf(c) + c.duration - 1e-6);
  if (under) at = at - startOf(under) < under.duration / 2 ? startOf(under) : startOf(under) + under.duration;
  for (const c of others) if (startOf(c) >= at - 1e-6) starts.set(c.id, startOf(c) + clip.duration);
  starts.set(clipId, at);
  return starts;
}

/** Whether a clip makes sound of its own (a sound file, or a video with a soundtrack): what audio effects act on. */
export function clipHasSound(clip: Clip, assets: Record<string, MediaAsset>): boolean {
  if (clip.kind === "audio") return true;
  return clip.kind === "video" && !!(clip.assetId && assets[clip.assetId]?.hasAudio);
}
