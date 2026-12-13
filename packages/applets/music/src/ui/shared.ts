// Selection, scales and note names of the studio's surfaces. The op-graph is the document (@commandagi/app-music);
// nothing here is document state.

import type { OpGraph, TrackView } from "@commandagi/app-music";

/** What the inspector and the surfaces act on. A clip or a note selection shows its clip in the piano roll. */
export type Selection =
  | { kind: "track"; id: string }
  | { kind: "clip"; id: string }
  | { kind: "note"; clipId: string; id: string }
  | { kind: "effect"; id: string }
  | { kind: "master" }
  | null;

export type Mutate = (fn: (g: OpGraph) => OpGraph) => void;

// ── layout ──
/** Arrangement pixels per beat at 100 % zoom. */
export const PX_PER_BEAT = 40;
export const ARRANGE_ROW_H = 56;
export const RULER_H = 24;
export const HEADER_W = 208;
export const PIANO_KEY_H = 16; // one semitone
export const PIANO_PX_PER_BEAT = 64;
export const PITCH_MIN = 24; // C1
export const PITCH_MAX = 96; // C7

// ── music theory ──
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function noteName(pitch: number): string {
  return `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}
export function isBlackKey(pitch: number): boolean {
  return [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);
}

/** A track's colour: its `colorIndex` names one of the shell's hues (tokens per theme, scripts/workbench/app-styles.mjs). */
export const TRACK_HUES = ["blue", "teal", "green", "orange", "pink", "violet", "red"] as const;
export function hueOf(index: number): string {
  const n = TRACK_HUES.length;
  return `var(--hue-${TRACK_HUES[((index % n) + n) % n]})`;
}
/** A CSS colour of a track's hue at `alpha`. */
export function trackColor(index: number, alpha = 1): string {
  return `hsl(${hueOf(index)} / ${alpha})`;
}

/** Alt puts a note or a clip off the grid: a 1/64 note. */
export const OFF_GRID = 0.0625;

/** Snap a beat to a grid of `grid` beats (a tool's grid option). */
export function snap(beat: number, grid: number): number {
  return Math.round(beat / grid) * grid;
}

/**
 * Where a take lands on the arrangement: the note tool's grid, as a drawn note does. `from` and `to` are the beats
 * the key went down and came up at; a key still held when the song ends wraps to its start. A take is at least one
 * grid step long, so a tap leaves a note that can be seen and dragged.
 */
export function takeSpan(from: number, to: number, grid: number, songEnd: number): { start: number; length: number } {
  const span = to >= from ? to - from : songEnd - from + to;
  return { start: snap(from, grid), length: Math.max(grid, snap(span, grid)) };
}

/** Beats in one bar of the song's time signature. */
export function beatsPerBar(timeSig: { num: number; den: number }): number {
  return timeSig.num * (4 / timeSig.den);
}

/** The track a selection belongs to. */
export function trackOf(tracks: TrackView[], sel: Selection): TrackView | undefined {
  if (!sel || sel.kind === "master") return undefined;
  if (sel.kind === "track") return tracks.find((t) => t.trackId === sel.id);
  if (sel.kind === "clip") return tracks.find((t) => t.clipIds.includes(sel.id) || t.audioClipIds.includes(sel.id));
  if (sel.kind === "note") return tracks.find((t) => t.clipIds.includes(sel.clipId));
  return tracks.find((t) => t.effectIds.includes(sel.id));
}

/** The clip a selection is in (a MIDI clip or an audio clip). */
export function clipOfSelection(sel: Selection): string | null {
  return sel?.kind === "clip" ? sel.id : sel?.kind === "note" ? sel.clipId : null;
}

/** Whether a node is an audio clip (a sound file placed on an audio track). */
export const isAudioClip = (graph: OpGraph, id: string | null | undefined) => !!id && graph.nodes[id]?.type === "sample";

/** The sound files the studio reads: a song's audio clips and a sampler's zones name them by path. */
export const SOUND_FILE = /\.(wav|mp3|ogg|oga|m4a|flac|aac|opus)$/i;
/** A file's name without its folder and extension ("Song.assets/tone.wav" → "tone"). */
export const stemOf = (path: string) => path.replace(/^.*\//, "").replace(/\.[^.]+$/, "");

/** A sound file as the arrangement draws it: its length and the min/max of each of its columns. */
export interface SoundShape {
  duration: number;
  peaks: Float32Array;
}


/** "1.1.1": bar, beat and sixteenth, counted from one. */
export function position(beats: number, beatsInBar: number): string {
  const b = Math.max(0, beats);
  const bar = Math.floor(b / beatsInBar) + 1;
  const beat = Math.floor(b % beatsInBar) + 1;
  const six = Math.floor((b % 1) * 4) + 1;
  return `${bar}.${beat}.${six}`;
}

/** A gain in dB as a mixer shows it: "-6.0", "+1.5", "-inf". */
export function formatDb(db: number): string {
  if (db <= -60) return "-inf";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
}

/** A quiet range input: a hairline track and a small round thumb (track headers, mixer pan). */
export const MINI_RANGE =
  "h-3 cursor-pointer appearance-none bg-transparent disabled:cursor-default disabled:opacity-50 [&::-webkit-slider-runnable-track]:h-[3px] [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[var(--line-strong)] [&::-webkit-slider-thumb]:-mt-[3px] [&::-webkit-slider-thumb]:h-[9px] [&::-webkit-slider-thumb]:w-[9px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--text-soft)] [&::-moz-range-track]:h-[3px] [&::-moz-range-track]:bg-[var(--line-strong)] [&::-moz-range-thumb]:h-[9px] [&::-moz-range-thumb]:w-[9px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[var(--text-soft)]";
