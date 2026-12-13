// ---------------------------------------------------------------------------
// The video editor's core domain model
// ---------------------------------------------------------------------------
// Everything in the video editor is described by a serializable Project. The engine and UI
// are pure functions of this state (plus decoded media held in memory).
// ---------------------------------------------------------------------------

import {
  BLEND_MODES as W3C_BLEND_MODES,
  type BlendMode as W3CBlendMode,
} from "@commandagi/2d-core/color";
import type { Rect } from "@commandagi/2d-core/2d/geometry";
import type { RenderableRef } from "@commandagi/2d-core/2d/scene";

export type ID = string;

export type MediaKind = "video" | "audio" | "image";
export type TrackKind = "video" | "audio" | "midi";

/** A piece of source media imported by the user. Lives for the session. */
export interface MediaAsset {
  id: ID;
  kind: MediaKind;
  name: string;
  /** Object URL backing the underlying File/Blob. */
  url: string;
  /** The media file's path relative to the project document, when it is a file on disk. A saved
   *  project references this file rather than writing another copy of it. */
  path?: string;
  /** Source file, kept so we can re-decode for export. */
  file?: File;
  /** Intrinsic duration in seconds (0 for stills). */
  duration: number;
  /** Frames per second, as the file's container says it (`../frameRate.ts`); absent when it does not say. */
  fps?: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** Data URL thumbnail used in the media bin. */
  thumbnail?: string;
  /** Evenly-spaced small frames for the timeline filmstrip. */
  filmstrip?: { time: number; url: string }[];
  /** Average sample peaks (0..1) for audio waveform rendering. */
  waveform?: Float32Array;
}

/** 2D transform applied to a visual clip, in the project coordinate space. */
export interface Transform {
  /** Position offset of the anchor, in project pixels (0,0 = centered). */
  x: number;
  y: number;
  /** Uniform-ish scale factors (1 = native). @minimum 0.01 @maximum 10 */
  scaleX: number;
  /** @minimum 0.01 @maximum 10 */
  scaleY: number;
  /** Clockwise rotation in degrees. */
  rotation: number;
  /** Anchor point as fraction of clip size (0.5,0.5 = center). */
  anchorX: number;
  anchorY: number;
}

/** Color grade applied per clip in the compositor shader. */
export interface ColorAdjust {
  /** @minimum -1 @maximum 1 */
  exposure: number;
  /** @minimum -1 @maximum 1 */
  contrast: number;
  /** @minimum -1 @maximum 1 */
  saturation: number;
  /** Warm (positive) or cool. @minimum -1 @maximum 1 */
  temperature: number;
  /** @minimum -1 @maximum 1 */
  brightness: number;
  /** The hue turned, in degrees. @minimum -180 @maximum 180 */
  hue: number;
}

export type TransitionKind =
  | "none"
  | "cut"
  | "crossDissolve"
  | "fadeToBlack"
  | "fadeToWhite"
  | "dipToColor"
  | "wipeLeft"
  | "wipeRight"
  | "wipeUp"
  | "wipeDown"
  | "diagonalWipe"
  | "barnDoors"
  | "iris"
  | "diamond"
  | "clockWipe"
  | "pixelDissolve"
  | "pushLeft"
  | "pushRight"
  | "slideUp"
  | "slideDown"
  | "zoomIn"
  | "zoomBlur"
  | "glitch"
  | "kineticMatte"
  | "shapeWipe";

/** A transition that lives on a clip's leading edge (blends with the clip before it). */
export interface Transition {
  kind: TransitionKind;
  /** Duration in seconds. */
  duration: number;
  /**
   * Its settings: `align` ("start" at the cut, the default; "center" on it; "end" at it), `color` (a dip's colour,
   * "#000000" when absent) and `shape` (a shape wipe's shape, 0 when absent).
   */
  params?: Record<string, number | string>;
}

// --------------------------------------------------------------------------
// Stackable GPU effects
// --------------------------------------------------------------------------

export type EffectType =
  | "brightnessContrast"
  | "saturation"
  | "hueRotate"
  | "gaussianBlur"
  | "sharpen"
  | "pixelate"
  | "chromaKey"
  | "twist"
  | "wave"
  | "mirror"
  | "vignette"
  | "glow"
  | "grayscale"
  | "sepia"
  | "invert"
  | "posterize"
  | "edges"
  | "chromaticAberration"
  | "bulge"
  | "duotone"
  | "colorWheels"
  | "mask"
  | "lut";

/** Parsed 3D color lookup table (from a .cube file). */
export interface LutData {
  /** Cube edge length (e.g. 17, 33). */
  size: number;
  /** size³ × 3 RGB samples in 0..1, ordered with red fastest then green then blue. */
  data: number[];
  /** Cache key (filename + size) so the GPU texture re-uploads on change. */
  key: string;
  title?: string;
}

// --------------------------------------------------------------------------
// Audio effects (Web Audio node chains)
// --------------------------------------------------------------------------

export type AudioEffectType =
  | "gain"
  | "eq"
  | "lowpass"
  | "highpass"
  | "bandpass"
  | "compressor"
  | "reverb"
  | "delay"
  | "distortion"
  | "denoise"
  | "loudness";

export interface AudioEffectInstance {
  id: ID;
  type: AudioEffectType;
  enabled: boolean;
  params: Record<string, number>;
}

/** An instance of an effect applied to a clip. Stacks render bottom→top. */
export interface EffectInstance {
  id: ID;
  type: EffectType;
  enabled: boolean;
  /** Numeric parameters keyed by name (see effect registry for schema). */
  params: Record<string, number>;
  /** Color parameters keyed by name (hex strings). */
  colors?: Record<string, string>;
  /** The 'lut' effect's `.cube` file, by its path relative to the video's code. */
  src?: string;
  /** The LUT read from {@link src} (only for the 'lut' effect); the editor reads it, the code names only the file. */
  lut?: LutData;
  /** What the effect is on each of the video's own artboards, by the artboard's name (`<override>` in the `<effect>`). */
  overrides?: Record<string, EffectOverride>;
}

/** An effect on one artboard: the params it names, whether it is on, and its own keys of a param. */
export interface EffectOverride {
  enabled?: boolean;
  params?: Record<string, number>;
  /** Its own keys of a param (`<keyframe param>` in the `<override>`; `effect.<id>.<param>`, as a clip holds them): on
   *  that artboard the param follows them. A track with no keys says "no keys here" (`noKeys`). */
  keyframes?: KeyframeTrack[];
}

/**
 * A clip on one of the video's own artboards (`<override artboard>` in the clip): each field it names replaces the
 * clip's own there. The picture is per artboard (with its own keys of a picture property); the sound and the timing are
 * the clip's on every one.
 */
export interface ClipOverride {
  opacity?: number;
  blendMode?: BlendMode;
  fitMode?: "fit" | "fill" | "stretch";
  transform?: Partial<Transform>;
  color?: Partial<ColorAdjust>;
  crop?: Partial<Crop>;
  /** A title's text fields. */
  text?: Partial<TextOptions>;
  /** Another media file of the clip's kind (a `<clip>`'s `src` on that artboard). */
  assetId?: ID;
  /** A shape's look on that artboard (`fill`, `stroke`, `strokeWidth` on the `<override>` in a `<shape>`). */
  sticker?: Partial<Pick<StickerOptions, "fill" | "stroke" | "strokeWidth">>;
  /** An artboard clip's drawing inputs on that artboard, over the clip's own (`inputs` on its `<override>`). */
  inputs?: Record<string, number | string | boolean>;
  /** Its own keys of a picture property (`<keyframe property>` in the `<override>`): on that artboard the property
   *  follows them, not the clip's. A track with no keys says "no keys here": the clip's do not show there (`noKeys`). */
  keyframes?: KeyframeTrack[];
}

/** Another frame of the video at another size (`<artboard name width height>` in the `<video>`; the video is the first). */
export interface VideoArtboard {
  name: string;
  width: number;
  height: number;
}

// --------------------------------------------------------------------------
// Motion tracking
// --------------------------------------------------------------------------

/**
 * A single tracked point.
 *
 * `at` is CLIP-LOCAL SECONDS — the same unit as {@link Keyframe.time} and {@link Clip.duration}, and
 * that sameness is the whole point of this field having changed.
 *
 * It used to be `frame`, a bare integer frame INDEX, sitting inside the same clip as second-valued
 * keyframes: TWO TIME BASES IN ONE OBJECT, neither convertible to the other without reaching three
 * hops out to `project.settings.fps`. A tracked point and a keyframe are both "a value at a moment in
 * this clip"; there was never a reason to count them differently, and every reason not to — a tracker
 * solved at one project frame rate silently meant something else the moment that rate was edited.
 */
export interface TrackSample {
  /** Clip-local seconds. */
  at: number;
  x: number; // normalized 0..1 in clip space
  y: number;
}

/** A motion tracker: an anchor point followed across frames via optical flow. */
export interface MotionTracker {
  id: ID;
  name: string;
  color: string;
  enabled: boolean;
  samples: TrackSample[];
  /** Whether the track has been computed. */
  solved: boolean;
}

// --------------------------------------------------------------------------
// Stickers / clip-art annotations
// --------------------------------------------------------------------------

export type StickerKind =
  | "emoji"
  | "rect"
  | "ellipse"
  | "triangle"
  | "star"
  | "arrow"
  | "heart"
  | "speech"
  | "svg";

export interface StickerOptions {
  kind: StickerKind;
  /** Emoji glyph or SVG path data depending on kind. */
  content: string;
  fill: string;
  stroke: string;
  strokeWidth: number;
}

// --------------------------------------------------------------------------
// MIDI
// --------------------------------------------------------------------------

export interface MidiNote {
  id: ID;
  /** MIDI pitch 0..127 (60 = middle C). */
  pitch: number;
  /** Start time in seconds, relative to the clip. */
  start: number;
  /** Duration in seconds. */
  duration: number;
  /** 0..1 velocity. */
  velocity: number;
}

export type InstrumentId =
  | "grandPiano"
  | "electricPiano"
  | "synthLead"
  | "synthPad"
  | "strings"
  | "organ"
  | "bass"
  | "pluck"
  | "bell"
  | "sawLead"
  | "squareLead"
  | "superSaw"
  | "reeseBass"
  | "subBass"
  | "fmBell"
  | "musicBox"
  | "marimba"
  | "vibraphone"
  | "kalimba"
  | "harp"
  | "clav"
  | "brass"
  | "flute"
  | "choir"
  | "glass"
  | "sineLead"
  | "pwmPad"
  | "pluckSynth"
  | "eightBit"
  | "drumKit";

export interface MidiClipData {
  notes: MidiNote[];
  instrument: InstrumentId;
  /** Per-clip gain. */
  gain: number;
}

/**
 * How a clip's pixels combine with the layers behind it.
 *
 * The NAMES are the W3C compositing set (`@commandagi/2d-core/color`), not a private spelling. Video
 * used to store `softLight`/`hardLight` while every other editor in the repo stored `soft-light`/
 * `hard-light` for the identical operation — one document format spelling a shared concept two ways,
 * which is how a video clip and a draw layer with "the same" blend end up composited by two different
 * formulas that nobody compared.
 *
 * `add` is the one genuine EXTRA: linear dodge is not a W3C blend mode, and video wants it.
 */
export type BlendMode = W3CBlendMode | "add";

const BLEND_LABEL: Record<W3CBlendMode, string> = {
  normal: "Normal",
  multiply: "Multiply",
  screen: "Screen",
  overlay: "Overlay",
  darken: "Darken",
  lighten: "Lighten",
  "color-dodge": "Color Dodge",
  "color-burn": "Color Burn",
  "hard-light": "Hard Light",
  "soft-light": "Soft Light",
  difference: "Difference",
  exclusion: "Exclusion",
  hue: "Hue",
  saturation: "Saturation",
  color: "Color",
  luminosity: "Luminosity",
};

/** The blend modes a clip may use, with their display names. Derived — the membership is not ours. */
export const BLEND_MODES: { id: BlendMode; name: string }[] = [
  { id: "normal", name: "Normal" },
  { id: "add", name: "Add (Linear Dodge)" },
  ...W3C_BLEND_MODES.filter((m) => m !== "normal").map((m) => ({
    id: m as BlendMode,
    name: BLEND_LABEL[m],
  })),
];


export type TextAlign = "left" | "center" | "right";

/** Inline title/text clip parameters (only present on text clips). */
export interface TextOptions {
  text: string;
  fontFamily: string;
  /** @minimum 4 @maximum 1000 */
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
  background: string; // rgba or 'transparent'
  strokeColor: string;
  /** @minimum 0 @maximum 48 */
  strokeWidth: number;
  /** Typewriter reveal duration in seconds (0/undefined = show all at once). @minimum 0 */
  typewriter?: number;
}

// --------------------------------------------------------------------------
// A LIVE 2D DOCUMENT ON THE TIMELINE
// --------------------------------------------------------------------------

/**
 * A drawing artboard (or any other 2D document) INSTANCED on a video track.
 *
 * The clip stores a {@link RenderableRef} — a locator, the source's content digest, and which
 * artboard — and **never a copy of the source's content**. That is the entire point: the artboard
 * stays a live, editable document, and an edit to it changes every frame that references it without
 * one byte of this project being rewritten. Flattening on insertion is the failure mode this exists
 * to avoid (docs/architecture/platform/GRAPHICS_2D.md, "Cross-app composition").
 *
 * What is video's and stays video's: WHEN it is on screen, and how its placement/opacity move over
 * time. `transform`, `opacity` and the keyframe tracks on the owning {@link Clip} animate this exactly
 * as they animate a title — there is no second timeline here and no second easing.
 */
export interface RenderableOptions {
  /** The live reference. Never inlined content. */
  ref: RenderableRef;
  /** How the source artboard fills the clip's placement box. */
  fit: "fill" | "contain" | "cover" | "none";
  /** Sub-rectangle of the SOURCE to show, in the source's own scene units. */
  crop?: Rect;
}

// --------------------------------------------------------------------------
// Keyframe animation
// --------------------------------------------------------------------------

export type EasingKind = "linear" | "easeIn" | "easeOut" | "easeInOut" | "hold" | "bezier";

/** Animatable scalar properties (dotted paths into the clip). */
export type AnimatableProperty =
  | "opacity"
  | "volume"
  | "transform.x"
  | "transform.y"
  | "transform.scaleX"
  | "transform.scaleY"
  | "transform.rotation";

export interface Keyframe {
  id: ID;
  /** Position relative to the clip's start, in CLIP-LOCAL SECONDS — the same unit as
   *  {@link TrackSample.at}, {@link Clip.duration}, and every other time inside a clip. */
  time: number;
  value: number;
  /** Easing applied on the segment leaving this keyframe. */
  easing: EasingKind;
  /** The curve of a "bezier" easing, as CSS's cubic-bezier(x1, y1, x2, y2); x1 and x2 in 0..1. */
  bezier?: [number, number, number, number];
}

export interface KeyframeTrack {
  /** Animatable target: an AnimatableProperty, or `effect.<effectId>.<paramKey>`. */
  property: AnimatableProperty | string;
  keys: Keyframe[];
}

export type ClipKind =
  | "video"
  | "audio"
  | "image"
  | "text"
  | "shape"
  | "midi"
  | "adjustment"
  /** A live 2D document instanced on the timeline — see {@link RenderableOptions}. */
  | "renderable";

/** A single clip placed on a track. */
/** Built-in intro/outro animation presets for any visual clip. */
export type AnimPreset =
  | "none"
  | "fade"
  | "slideL"
  | "slideR"
  | "slideU"
  | "slideD"
  | "pop"
  | "rise"
  | "spin";

export interface ClipAnim {
  preset: AnimPreset;
  /** Length of the animation in seconds. @minimum 0.1 */
  duration: number;
}

export const ANIM_PRESETS: { id: AnimPreset; name: string }[] = [
  { id: "none", name: "None" },
  { id: "fade", name: "Fade" },
  { id: "slideL", name: "Slide ← (from left)" },
  { id: "slideR", name: "Slide → (from right)" },
  { id: "slideU", name: "Slide ↑ (from top)" },
  { id: "slideD", name: "Slide ↓ (from bottom)" },
  { id: "pop", name: "Pop (scale)" },
  { id: "rise", name: "Rise (lift + fade)" },
  { id: "spin", name: "Spin (rotate + fade)" },
];

/** Edge crop fractions (0 = no crop, up to ~0.49 per side). */
/** The fraction hidden at each edge. */
export interface Crop {
  /** @minimum 0 @maximum 0.49 */
  top: number;
  /** @minimum 0 @maximum 0.49 */
  right: number;
  /** @minimum 0 @maximum 0.49 */
  bottom: number;
  /** @minimum 0 @maximum 0.49 */
  left: number;
}

export interface Clip {
  id: ID;
  trackId: ID;
  kind: ClipKind;
  /** Asset reference (undefined for pure text/shape/midi clips). */
  assetId?: ID;
  name: string;
  /** Start position on the timeline, in seconds. */
  start: number;
  /** Visible duration on the timeline, in seconds. */
  duration: number;
  /** Offset into the source media where playback begins, in seconds. */
  inPoint: number;
  /** Playback speed multiplier (1 = normal). Affects source consumption. */
  speed: number;
  opacity: number; // 0..1
  volume: number; // 0..1+ linear gain
  /** Compositing blend mode against lower layers (defaults to 'normal'). */
  blendMode?: BlendMode;
  transform: Transform;
  color: ColorAdjust;
  /** Intro animation preset played over the clip's leading edge. */
  animIn?: ClipAnim;
  /** Outro animation preset played over the clip's trailing edge. */
  animOut?: ClipAnim;
  /** How visual content fills the frame; defaults to letterbox 'fit' (text/shape 'stretch'). */
  fitMode?: "fit" | "fill" | "stretch";
  /** Per-edge crop as fractions (0..0.49) of the source, hiding the outer edges. */
  crop?: Crop;
  /** Stackable GPU effects, applied in order. */
  effects: EffectInstance[];
  /** Web Audio effects applied to the clip's sound, in chain order. */
  audioEffects?: AudioEffectInstance[];
  /** Transition on the clip's leading (left) edge. */
  transitionIn: Transition;
  /** Motion trackers painted on this clip. */
  trackers: MotionTracker[];
  /** Per-property keyframe animation (clip-local time). */
  keyframes?: KeyframeTrack[];
  /** If set, the clip's transform follows this tracker id. */
  followTrackerId?: ID;
  text?: TextOptions;
  sticker?: StickerOptions;
  midi?: MidiClipData;
  /** The live 2D document this clip instances (only present on `renderable` clips). */
  renderable?: RenderableOptions;
  /** One take's picture and sound, patched to two tracks at once: both clips carry the same name (`link` in code). */
  link?: string;
  /** What the clip is on each of the video's own artboards, by the artboard's name. */
  overrides?: Record<string, ClipOverride>;
  /** A clip a speaker track made from one turn (who said it, and the words); the turns, not the clip, are its code. */
  turn?: { who: string; says: string };
}

export interface Track {
  id: ID;
  kind: TrackKind;
  name: string;
  clips: Clip[];
  muted: boolean;
  hidden: boolean;
  locked: boolean;
  /** UI row height in pixels. */
  height: number;
  /** Linear gain applied to all clips on the track. */
  volume: number;
  /** Track-bus audio effects (applied to the whole track's sound). */
  audioEffects?: AudioEffectInstance[];
  /** The speaker whose turns this track holds (`<track speaker turns src>`): its `volume` is that speaker's fader. */
  speaker?: string;
  /** The pass of a take the speaker's turns come from (a `passes.json` pass, made by speaker segmentation). */
  turns?: SpeakerTurns;
}

/** Where a speaker track's clips come from: one pass of a take, cut into turns by a script (`by`). */
export interface SpeakerTurns {
  take?: string;
  /** The pass's first and last second in the take. */
  in: number;
  out: number;
  /** The sound the turns are cut from, relative to the code. */
  src: string;
  /** How many turns of this speaker the pass holds. */
  count: number;
  /** The script and model that found who speaks when (scripts/media/voices.py turns writes it). */
  by?: string;
  note?: string;
}

export interface ProjectSettings {
  width: number;
  height: number;
  /**
   * The output frame rate, and — through `rationalizeFps` in `./timebase.ts` — **the unit every
   * authored number in this document counts in**. An integer rate is itself over one; the NTSC family
   * (23.976 / 29.97 / 59.94 / …) maps to its exact SMPTE ratio; anything else is refused rather than
   * given an invented denominator. See `projectTimebase`.
   */
  fps: number;
  sampleRate: number;
  /** Background color behind all video tracks. */
  background: string;
}

/** A named point on the timeline (chapter / cue). */
export interface Marker {
  id: ID;
  time: number;
  name: string;
  color: string;
}

export interface Project {
  id: ID;
  name: string;
  settings: ProjectSettings;
  /** Tracks ordered top (front-most video) to bottom. */
  tracks: Track[];
  /** The video's other frames (its own is the first): each a size, and the clips' overrides name it. */
  artboards?: VideoArtboard[];
  /** Timeline markers / chapters. */
  markers?: Marker[];
  /** Master-bus audio effects applied to the whole mix. */
  masterEffects?: AudioEffectInstance[];
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  anchorX: 0.5,
  anchorY: 0.5,
};

export const DEFAULT_COLOR: ColorAdjust = {
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  brightness: 0,
  hue: 0,
};

export const NO_TRANSITION: Transition = { kind: "none", duration: 0 };

export const DEFAULT_TEXT: TextOptions = {
  text: "Title",
  fontFamily: "Inter, system-ui, sans-serif",
  fontSize: 96,
  color: "#ffffff",
  bold: true,
  italic: false,
  align: "center",
  background: "transparent",
  strokeColor: "#000000",
  strokeWidth: 0,
};

export const DEFAULT_STICKER: StickerOptions = {
  kind: "star",
  content: "⭐",
  fill: "#ffd166",
  stroke: "#00000000",
  strokeWidth: 0,
};

/**
 * A renderable clip before anything has been picked.
 *
 * The locator is EMPTY rather than pointing somewhere plausible: an unset reference is a broken
 * reference, and a broken reference is reported (`renderable-locator-missing` from the compiler,
 * `renderable-unresolved` from the backend) rather than quietly drawing nothing.
 */
export const DEFAULT_RENDERABLE: RenderableOptions = {
  ref: { locator: "", fileKind: "drawing", representation: "auto" },
  fit: "contain",
};

export const DEFAULT_MIDI: MidiClipData = {
  notes: [],
  instrument: "grandPiano",
  gain: 0.8,
};
