import type { Articulation, Curve, EffectSpec as KernelEffectSpec } from "@commandagi/audio-core/performance";
import type { TempoMap } from "@commandagi/time";
import type { InstanceResolver, OpRegistry } from "@commandagi/document/graph";

// MUSIC — the op-graph MUSIC model. Pure (no DOM, no AudioContext): the serializable node params + the
// value types that flow along the graph's typed ports ("midi" / "audio"), plus the RENDER-TREE the
// terminal `master` node evaluates to. The actual Web Audio graph is built from that render-tree by the
// web engine (deployments/platform/cloudflare/web-app-worker/src/editors/music/engine) — the same split Video uses (pure `render-plan` here,
// the WebGL/WebAudio engine in deployments/platform/cloudflare/web-app-worker). See ./MUSIC.md and ../graph/GRAPH.md.
//
// The invariant: the OpGraph is the source of truth. A DAW is a PROJECTION — the track list, the
// piano-roll, and the mixer are three VIEWS over the same nodes:
//   midiClip --midi--> instrument --audio--> [effect …] --audio--> track --audio--> master(mix, fan-in)
// Adding a note edits a midiClip node's `notes`; a fader sets a track node's `volume`; inserting an
// effect splices an effect node into a track's audio chain. Nothing authoritative lives outside the graph.

// ── node type ids (the keys into the music registry) ─────────────────────────────────────────────────
export const MUSIC_NODE = {
  midiClip: "midiClip",
  instrument: "instrument",
  track: "track",
  master: "master",
  /** A LIVE-LINKED sub-project: one node referencing another `.mus.tsx`, re-rendered when its source or its
   *  param overrides change. Its `audio` output is the referenced project's master sub-mix. */
  instance: "music.instance",
  /** An audio SAMPLE source — a generated/imported audio file (a Drive `url`), played back by the engine
   *  as a buffer source. The landing target for a `text→music`/`video→foley` GenNode. */
  sample: "sample",
  /** An audio track's player: its `sample` clips arrive on its `audio` channels; its `audio` output is their sum. It
   *  stands where a MIDI track's instrument stands (the chain runs player → effects → track). */
  player: "player",
  /**
   * A MEDIA node: one imported/generated audio FILE, described as a finished work — a name, a url, a mime,
   * an intrinsic duration. It has an extent of its own and no position in the song.
   *
   * This is the MEDIA half of the media→clip split. A `sample` node is the CLIP half — the same file
   * PLACED, with a start, a length and an offset into the source — and the two are separate node types
   * for the reason any split is worth making: two clips quoting one file are then two placements of ONE
   * work rather than two copies of a url that can drift apart. A `sample` may still carry its own `url`
   * (the self-contained one-shot, which is what an import creates); binding a `media` source AND naming a
   * url is refused outright, because a clip has exactly one source and two would be a document that can
   * disagree with itself.
   */
  audioSource: "audioSource",
} as const;

export type MusicNodeType = (typeof MUSIC_NODE)[keyof typeof MUSIC_NODE];

/** An effect node's type: `fx.<kind>` for each effect kind of the sound kernel (`fx.reverb`). */
export type EffectNodeType = `fx.${string}`;
export const effectNodeType = (kind: string): EffectNodeType => `fx.${kind}`;
/** The effect kind of an effect node's type. */
export const effectKindOf = (type: string): string => type.replace(/^fx\./, "");

// ── MIDI ─────────────────────────────────────────────────────────────────────────────────────────────

/** One note in a clip. Timing is in BEATS relative to the clip's start; pitch is a MIDI note number
 *  (60 = middle C; a note read from a recording may have a fraction); `vel` is 0..1. */
export interface Note {
  id: string;
  /** MIDI note number (0..127). */
  pitch: number;
  /** Onset, in beats, relative to the clip start. */
  start: number;
  /** Duration in beats. */
  dur: number;
  /** Velocity 0..1. */
  vel: number;
  // What a note may say beside its place, as the sound kernel reads it (a note read from a recording carries
  // these; a note drawn in the piano roll has none). A curve is `[seconds, value]` points over the note's own time.
  articulation?: Articulation;
  /** Cents from `pitch`. */
  pitchCurve?: Curve;
  /** A gain factor. */
  ampCurve?: Curve;
  /** 0..1: what the instrument's timbre follows. */
  timbreCurve?: Curve;
  /** The per-note values the instrument reads (an additive instrument's `tone`). */
  params?: Readonly<Record<string, number>>;
}

/** The fields of a note's expression, in the order a song's code writes them. */
export const NOTE_EXPRESSION = ["articulation", "pitchCurve", "ampCurve", "timbreCurve", "params"] as const;

/** A midiClip node's params: a placed block of notes on the arrangement timeline. */
export interface MidiClipParams {
  name: string;
  /** Clip start on the arrangement, in beats. */
  start: number;
  /** Clip length, in beats (notes past this still play; the block is a visual/loop bound). */
  length: number;
  notes: Note[];
  /** Optional loop of the clip's content across `length` (arrangement view). */
  loop?: boolean;
}

/** The value flowing on a "midi" port — resolved notes with their clip offset already applied, in
 *  ABSOLUTE beats from the song start. */
export interface MidiSignal {
  notes: (Note & { at: number })[];
}

// ── instruments ────────────────────────────────────────────────────────────────────────────────────

/**
 * An instrument as a song writes it: the sound kernel's spec. It names a `kind` with that kind's fields, a `preset`,
 * or a preset with fields changed (docs/music.md § the render and the instruments). The kernel's `resolveInstrument`
 * makes it the spec the kernel plays.
 */
export interface InstrumentSpec {
  kind?: string;
  preset?: string;
  [field: string]: unknown;
}

/** An instrument node's params: the instrument spec + a display name. */
export interface InstrumentParams {
  name: string;
  spec: InstrumentSpec;
}

// ── effects ──────────────────────────────────────────────────────────────────────────────────────────

/** An effect as a song writes it: the sound kernel's spec, its `kind` and that kind's fields as written. */
export type EffectSpec = KernelEffectSpec;

/** An effect node's params: the effect spec + a display name + a bypass flag (separate from graph
 *  `disabled`, which drops the node from evaluation entirely). */
export interface EffectParams<S extends EffectSpec = EffectSpec> {
  name: string;
  spec: S;
}

// ── channel strip + master ─────────────────────────────────────────────────────────────────────────

/** A track (mixer channel strip) node's params. */
export interface TrackParams {
  name: string;
  /** Fader gain in dB (-60..+6); the engine converts to linear. */
  volumeDb: number;
  /** Stereo pan -1 (L) .. +1 (R). */
  pan: number;
  mute: boolean;
  solo: boolean;
  /** Neutral-gray swatch index (0..n) for the strip header — never a status color. */
  colorIndex: number;
}

export interface TimeSignature {
  /** Beats per bar. */
  num: number;
  /** Note value that is one beat (4 = quarter). */
  den: number;
}

/** The master/mixer bus node's params — also the SONG-LEVEL transport settings (tempo/time-sig live on
 *  the terminal node so they round-trip as graph state, not UI state). */
export interface MasterParams {
  name: string;
  /** Master output gain in dB. */
  volumeDb: number;
  /**
   * **THE TEMPO MAP** — every tempo in force, from the beat it takes effect.
   *
   * Was a single `number` of beats per minute, and that was wrong twice.
   *
   * It could not express a tempo CHANGE at all: a document literally had no way to say "the song
   * speeds up at bar 9", so every conversion from beats to seconds silently assumed the whole work ran
   * at one rate.
   *
   * And a bare bpm on the TERMINAL node meant a beat count anywhere in the graph was uninterpretable
   * from what arrived on the wire — a consumer holding a MIDI clip had to walk to the master bus,
   * several hops away, to learn what its numbers meant. That is the same hidden information numbered
   * ports removed from a layer stack, in the time dimension (docs/architecture/platform/TIME.md), and it is why a
   * `musical` clock never travels without its map.
   *
   * Sorted by `atBeat`, first entry at or before beat 0, every bpm positive — validated by
   * `assertTempoMap`. A constant-tempo song is the one-entry case and reads exactly as it did.
   */
  tempo: TempoMap;
  timeSig: TimeSignature;
  /** Arrangement length in bars (the render bound). */
  bars: number;
  /** The cycle range in beats (`end` after `start`): with cycle on, the transport plays it over and over. Absent: the
   *  cycle is the whole song. */
  cycle?: { start: number; end: number };
}

// ── the render-tree (what the graph EVALUATES to) ────────────────────────────────────────────────────
//
// Each node's "audio" output is a pure description of how to synthesize it. The web engine walks this
// tree to build real AudioNodes. Because the tree mirrors the graph's input bindings, it carries the
// full routing without the engine ever touching the OpGraph.

export interface InstrumentAudio {
  kind: "instrument";
  nodeId: string;
  instrument: InstrumentSpec;
  /** All notes routed into this instrument, in absolute beats. */
  notes: (Note & { at: number })[];
}
/** A one-shot audio-file source: the engine fetches `url`, decodes it, and plays it from the transport
 *  start via a buffer source. `gain` scales it. */
export interface SampleAudio {
  kind: "sample";
  nodeId: string;
  /** The sound file by a path relative to the song: the studio reads it beside the file. */
  src?: string;
  /** Fetchable audio URL (a Drive `/platform/v1/app/drive/:id/content`) — the engine decodes + plays it. */
  url?: string;
  gain?: number;
  /** Placement on the arrangement timeline, in beats. */
  start: number;
  /** Arrangement region length, in beats. Playback is clipped to this region. */
  length: number;
  /** Repeat the source buffer to fill `length`; otherwise it is a one-shot. */
  loop: boolean;
  /** Offset into the source file, in seconds. */
  offsetSeconds: number;
  /** The clip's own operations, the sound kernel's (`AudioClip`): its span this many times as long at the same pitch,
   *  how, and played backward. */
  stretch?: number;
  stretchMode?: "vocoder" | "wsola";
  reverse?: boolean;
}
export interface EffectAudio {
  kind: "effect";
  nodeId: string;
  effect: EffectSpec;
  input: AudioSignal | null;
}
export interface TrackAudio {
  kind: "track";
  nodeId: string;
  track: TrackParams;
  input: AudioSignal | null;
}
/** An audio track's player: the sum of its audio clips. */
export interface PlayerAudio {
  kind: "player";
  nodeId: string;
  inputs: SampleAudio[];
}
export interface MixAudio {
  kind: "mix";
  nodeId: string;
  master: MasterParams;
  inputs: AudioSignal[];
}

/** The value flowing on any "audio" port — a node of the render-tree. */
export type AudioSignal = InstrumentAudio | EffectAudio | TrackAudio | MixAudio | SampleAudio | PlayerAudio;

/** An `audioSource` node's params: a finished audio work this document quotes. */
export interface AudioSourceParams {
  name: string;
  /** Fetchable audio URL (a Drive `/platform/v1/app/drive/:id/content`). */
  url?: string;
  /** Provenance: the source Drive fileId. */
  fileId?: string;
  /** Original media type, when known. */
  mime?: string;
  /** The file's OWN length in seconds — an intrinsic fact about the work, not a placement. */
  durationSeconds?: number;
}

/** The value on a `"media"` port: a file, described as itself. Carries no position in the song. */
export interface AudioMedia {
  kind: "media";
  nodeId: string;
  name: string;
  url?: string;
  mime?: string;
  durationSeconds?: number;
}

/** Params of a `sample` node. */
export interface SampleParams {
  name: string;
  /** The sound file by a path relative to the song (what a song in code names). */
  src?: string;
  /** A generated Drive file's fetchable URL. */
  url?: string;
  /** Provenance: the source Drive fileId. */
  fileId?: string;
  gain?: number;
  /** Placement on the arrangement timeline, in beats. */
  start: number;
  /** Arrangement region length, in beats. */
  length: number;
  /** Repeat the source buffer to fill `length`. */
  loop?: boolean;
  /** Offset into the source file, in seconds (`in` in code: where the clip starts in its file). */
  offsetSeconds?: number;
  /** `stretch`, `stretchMode` and `reverse` in code: the sound kernel's operations on the clip (`AudioClip`). */
  stretch?: number;
  stretchMode?: "vocoder" | "wsola";
  reverse?: boolean;
  /** Original decoded duration, used to size imported clips in the UI. */
  durationSeconds?: number;
  /** Original media type, when known. */
  mime?: string;
}

/** The context passed to `evaluate` (pure; carries only song-level constants the ops need). */
export interface MusicEvalCtx {
  /** Ticks are beats here; kept for future sub-beat resolution. */
  ppq?: number;
  /** Pre-loaded nested `.mus.tsx` sub-projects, keyed by ref — populated async by `prepareInstances` before
   *  eval. A live `instance` node resolves + evaluates its sub-project through this. Absent ⇒ silent (a
   *  bare `evaluateGraph` with no preloaded resolver renders instance nodes empty rather than crashing). */
  resolver?: InstanceResolver<MusicEvalCtx>;
  /** The music op registry — the SAME one evaluating this graph — so an instance node can evaluate its
   *  referenced sub-project (and any nested instances) with the same vocabulary. */
  registry?: OpRegistry<MusicEvalCtx>;
}
