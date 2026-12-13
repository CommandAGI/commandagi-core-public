// The music facts of a recording, kept for whoever writes the reconstruction as a song in bars: the tempo map,
// the beats and bars, the key, the chords and the sections, each with its time in seconds and in bars and beats.
import { barOf, beats, type Beats } from "../analysis/beats";
import { round } from "../analysis/common";
import { chords, key, type Chord } from "../analysis/harmony";
import { structure } from "../analysis/structure";
import type { Heard } from "./hear";

export interface MusicFacts {
  tuningHz: number;
  tempo: { bpm: number; confidence: number; curve?: [number, number][] };
  meter: { beatsPerBar: number; confidence: number; bars: number };
  /** Seconds of every beat, and of the first beat of every bar. Empty when the recording has no beat. */
  beats: number[];
  downbeats: number[];
  key: { name: string; tonic: number; mode: "major" | "minor"; confidence: number; changes?: { at: number; bar: number; name: string }[] };
  /** Each chord with its span in seconds and where it starts in bars and beats (both from 1). */
  chords: { name: string; root: number; quality: string; bass: number; from: number; to: number; bar: number; beat: number; confidence: number }[];
  /** One entry per bar: the chords that hold half a beat of it. */
  chordsByBar: string[];
  sections: { label: string; from: number; to: number; fromBar: number; bars: number }[];
}

export interface Position {
  /** The bar (from 1; 0 before the first bar) and the beat in it (from 1, fractions). */
  bar: number;
  beat: number;
}

/** Where a time is in the bars. Without beats, bar 0 and the seconds as the beat. */
export function positionOf(music: Pick<MusicFacts, "beats" | "downbeats">, t: number): Position {
  if (music.beats.length < 2 || music.downbeats.length === 0) return { bar: 0, beat: round(t, 3) };
  const [bar, beat] = barOf(music as Pick<Beats, "beats" | "downbeats">, t);
  return { bar, beat: round(beat, 3) };
}

export function musicOf(heard: Heard): { music: MusicFacts; grid: Beats; chords: Chord[] } {
  const grid = beats(heard.mono);
  const hasBeats = grid.beats.length >= 4;
  const k = key(heard.mono);
  const found = chords(heard.mono, { beats: hasBeats ? grid.beats : undefined });
  const form = structure(heard.mono, { beats: grid });
  const base = { beats: hasBeats ? grid.beats.map((t) => round(t, 4)) : [], downbeats: hasBeats ? grid.downbeats.map((t) => round(t, 4)) : [] };
  const beat = grid.tempo.bpm > 0 ? 60 / grid.tempo.bpm : 0.5;
  const chordsByBar = base.downbeats.map((from, i) => {
    const to = base.downbeats[i + 1] ?? from + grid.meter.beatsPerBar * beat;
    return found.filter((x) => x.name !== "N" && Math.min(x.to, to) - Math.max(x.from, from) > 0.5 * beat).map((x) => x.name).join(" ") || "N";
  });
  const music: MusicFacts = {
    tuningHz: round(heard.tuningHz, 2),
    tempo: grid.tempo,
    meter: { ...grid.meter, bars: base.downbeats.length },
    ...base,
    key: {
      name: k.name, tonic: k.tonic, mode: k.mode, confidence: k.confidence,
      ...(k.spans.length > 1 ? { changes: k.spans.slice(1).map((s) => ({ at: round(s.from, 3), bar: positionOf(base, s.from).bar, name: s.name })) } : {}),
    },
    chords: found.filter((x) => x.name !== "N").map((x) => ({ name: x.name, root: x.root, quality: x.quality, bass: x.bass, from: round(x.from, 3), to: round(x.to, 3), ...positionOf(base, x.from + 1e-3), confidence: round(x.confidence, 2) })),
    chordsByBar,
    sections: form.sections,
  };
  return { music, grid, chords: found };
}
