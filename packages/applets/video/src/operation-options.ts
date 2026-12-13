/**
 * What the video editor's operations take, declared once as TypeScript types (docs/operations-and-tools.md § the
 * source of truth). `scripts/workbench/schemas.mjs` writes their JSON Schema beside this file
 * (`operation-options.schemas.json`); the op panel's form, the agent tools (`video_<id>`) and the Worker's handlers read
 * that schema. Edit a type here, then run the script.
 */
import type { BlendMode, ClipAnim, ColorAdjust, Crop, EffectType, TextOptions, TrackKind, Transform } from "./types";

/** How the video is written to a file. */
export interface RenderOptions {
  /** MP4 (H.264), WebM (VP9 or VP8), or an animated GIF with no sound. @default "mp4" */
  format: "mp4" | "webm" | "gif";
  /** The picture's bitrate: high, medium or low. A GIF has none. @default "high" @showIf {"format": ["mp4", "webm"]} */
  quality: "high" | "medium" | "low";
  /** Where the written part starts on the timeline (absent: the video's start). In the editor, the In mark. @unit s @minimum 0 */
  start?: number;
  /** Where the written part ends on the timeline (absent: the video's end). In the editor, the Out mark. @unit s @exclusiveMinimum 0 */
  end?: number;
  /** Which of the video's own artboards is written, by name (`<artboard name>` in the `<video>`; absent: the video's own frame). In the editor, a menu of them; absent: the one the program monitor shows. @pick artboard */
  artboard?: string;
}

/** A new, empty track. */
export interface AddTrackOptions {
  /** What the track holds. */
  kind: TrackKind;
}

/** A title clip. */
export interface AddTextClipOptions {
  /** The words of the title. */
  text: string;
  /** Where it starts on the timeline, in seconds. @unit s @minimum 0 */
  start: number;
  /** How long it shows. @unit s @exclusiveMinimum 0 @default 5 */
  duration: number;
  /** The video track it goes on (default: the first video track; one is made when there is none). @pick track */
  trackId?: string;
  /** Its style (fontFamily, fontSize, color, bold, italic, align, background, strokeColor, strokeWidth, typewriter). */
  options?: Partial<Omit<TextOptions, "text">>;
}

/** A clip of media the video's code already names. */
export interface AddClipFromAssetOptions {
  /** The media, by its id in the video (see video_summary). */
  assetId: string;
  /** The track it goes on; its kind fits the media's. @pick track */
  trackId: string;
  /** Where it starts on the timeline, in seconds (moved on past a clip it would overlap). @unit s @minimum 0 */
  start: number;
}

/** A GPU effect stacked on a clip. */
export interface AddEffectOptions {
  /** The clip (see video_list_clips). @pick clip */
  clipId: string;
  /** Which effect. */
  effectType: EffectType;
  /** Its numeric parameters by name (default: the effect's own). */
  params?: Record<string, number>;
}

/** The fields of a clip that an edit may set. A field left out keeps its value. */
export interface ClipPatch {
  /** Its name on the timeline. */
  name?: string;
  /** Where it starts on the timeline. @unit s @minimum 0 */
  start?: number;
  /** How long it shows. @unit s @exclusiveMinimum 0 */
  duration?: number;
  /** Where in its media it starts. @unit s @minimum 0 */
  inPoint?: number;
  /** Playback speed (1: normal). A video or audio clip keeps the same stretch of media, so it gets shorter when faster, unless `duration` is set too. @minimum 0.25 @maximum 4 */
  speed?: number;
  /** How opaque it is (1: solid). @minimum 0 @maximum 1 */
  opacity?: number;
  /** Linear gain (1: as recorded). @minimum 0 @maximum 2 */
  volume?: number;
  /** How it blends with the layers under it. */
  blendMode?: BlendMode;
  /** Its place in the frame; the fields left out keep their values. */
  transform?: Partial<Transform>;
  /** Its colour grade; the fields left out keep their values. */
  color?: Partial<ColorAdjust>;
  /** The fraction hidden at each edge (0 to 0.49); the edges left out keep their values. */
  crop?: Partial<Crop>;
  /** How the picture fills the frame. */
  fitMode?: "fit" | "fill" | "stretch";
  /** A title's words and style; the fields left out keep their values. */
  text?: Partial<TextOptions>;
  /** The animation over its first seconds. */
  animIn?: ClipAnim;
  /** The animation over its last seconds. */
  animOut?: ClipAnim;
}

/** A change to one clip. */
export interface UpdateClipOptions {
  /** The clip (see video_list_clips). @pick clip */
  clipId: string;
  /** The fields to set. */
  patch: ClipPatch;
}

/** One clip taken off the timeline. The clips after it stay where they are. */
export interface RemoveClipOptions {
  /** The clip (see video_list_clips). @pick clip */
  clipId: string;
}
