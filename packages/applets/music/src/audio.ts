// MUSIC AUDIO MATH — the pure, DOM-free half of the engine. Everything here is deterministic and
// testable in node: beats⇄seconds under a tempo, beats-per-bar under a time-signature, dB⇄linear,
// and the song's length. The studio's engine (ui/engine/KernelEngine.ts) and `performanceOf` import these so the
// timing maths are proven by unit tests, not just by "it sounded fine". The mix itself (solo, mute, faders, pan) is
// `performanceOf`'s and the sound kernel's. See ./MUSIC.md.

import {
  assertTempoMap,
  beatsToSeconds as coreBeatsToSeconds,
  type TempoMap,
} from "@commandagi/time";
import type { MasterParams, TimeSignature } from "./types";

/** Beats per bar in QUARTER-NOTE beats (a "beat" here is a quarter note). 4/4 → 4, 6/8 → 3, 3/4 → 3. */
export function beatsPerBar(timeSig: TimeSignature | undefined): number {
  const num = timeSig?.num ?? 4;
  const den = timeSig?.den ?? 4;
  return num * (4 / den);
}

/**
 * Seconds per beat AT a given beat, under a tempo map.
 *
 * Takes the beat as well as the map because "how long is a beat" stopped being a constant the moment
 * a document could change tempo. Callers that want a duration should use {@link beatSpanSeconds}, which
 * integrates the map across the span instead of sampling one point of it.
 */
export function secondsPerBeat(tempo: TempoMap, atBeat = 0): number {
  assertTempoMap(tempo);
  let bpm = tempo[0]!.bpm;
  for (const c of tempo) {
    if (c.atBeat <= atBeat) bpm = c.bpm;
    else break;
  }
  return 60 / bpm;
}

/**
 * Convert a beat POSITION (from the song's zero) to seconds, integrating the tempo map.
 *
 * Delegates to `@commandagi/time` so the music editor, the video editor and the platform plane all
 * do this arithmetic identically — piecewise-constant integration, exact within each segment. The old
 * `beats * (60 / bpm)` was correct only for a song that never changes tempo, which was the only song
 * the type could describe.
 */
export function beatsToSeconds(beats: number, tempo: TempoMap): number {
  return coreBeatsToSeconds(beats, assertTempoMap(tempo) as TempoMap);
}

/** The DURATION in seconds of a beat span `[fromBeat, fromBeat + beats)`, across any tempo changes in it. */
export function beatSpanSeconds(fromBeat: number, beats: number, tempo: TempoMap): number {
  return beatsToSeconds(fromBeat + beats, tempo) - beatsToSeconds(fromBeat, tempo);
}

/** A constant-tempo map — the one-entry case, for a document that never changes speed. */
export function constantTempo(bpm: number): TempoMap {
  return assertTempoMap([{ atBeat: 0, bpm }]) as TempoMap;
}

/** The tempo in force at the song's start — what a bpm readout shows. */
export function tempoAt(tempo: TempoMap, atBeat = 0): number {
  return 60 / secondsPerBeat(tempo, atBeat);
}

/** Total song length in beats (the loop / render bound). */
export function songBeats(master: MasterParams): number {
  return Math.max(0, master.bars) * beatsPerBar(master.timeSig);
}

/** Linear amplitude for a dB value. `-Infinity`/very-low dB → 0 (silence). */
export function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= -100) return 0;
  return Math.pow(10, db / 20);
}

/** Clamp a value to a range. */
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Set the tempo in force from beat 0, KEEPING every later change the document declares.
 *
 * The transport's BPM field and the inspector's slider both edit "the song's tempo", which before a map
 * existed was the whole story. It is now the FIRST entry of one, and a widget that replaced the map
 * with a single value would silently delete every tempo change in the work the moment someone nudged
 * the readout. Editing a summary must never destroy what it summarizes.
 */
export function setTempoAtStart(tempo: TempoMap, bpm: number): TempoMap {
  const rest = assertTempoMap(tempo).filter((c) => c.atBeat > 0);
  return assertTempoMap([{ atBeat: 0, bpm }, ...rest]) as TempoMap;
}
