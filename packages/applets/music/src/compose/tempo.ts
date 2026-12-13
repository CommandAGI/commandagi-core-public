// Score time to seconds. The tempo is a function of the beat: the declared map (steps and ramps) multiplied by the
// factors that rules give (the phrase arch, the final ritard, a fermata). `@commandagi/time`'s TempoMap is a list of
// constant tempos and has no ramp, so the map here integrates its own function: 1 / tempo is summed over a fine
// grid (1/48 of a quarter note, so every binary and triplet subdivision down to a 32nd-note triplet is a grid line),
// which is exact where the tempo is constant and within a millionth on a ramp.

import type { XTempo } from "./expand";

export interface TimeMap {
  /** Seconds from the start to a score time in quarter notes. */
  secondsAt(beat: number): number;
  /** Quarter notes a minute at a score time, with every factor applied. */
  qpmAt(beat: number): number;
  /** Seconds of the whole piece. */
  duration: number;
}

/** The declared tempo at a beat: steps, straight ramps, and the runner's curve for a ritardando or an accelerando
 *  (the tempo's cube moves in a straight line: Friberg & Sundberg 1999). */
export function declaredTempo(marks: readonly XTempo[]): (beat: number) => number {
  const sorted = [...marks].sort((a, b) => a.at - b.at);
  if (sorted.length === 0) throw new Error(`compose: a score has no tempo`);
  const at = (beat: number, upTo: number): number => {
    let tempo = sorted[0]!.qpm;
    for (let i = 0; i < upTo; i++) {
      const mark = sorted[i]!;
      if (mark.at > beat) break;
      if (!mark.over || beat >= mark.at + mark.over) {
        tempo = mark.qpm;
        continue;
      }
      const from = i === 0 ? mark.qpm : at(mark.at - 1e-9, i);
      const x = (beat - mark.at) / mark.over;
      tempo = mark.shape === "ritardando" || mark.shape === "accelerando" ? Math.cbrt(from ** 3 + (mark.qpm ** 3 - from ** 3) * x) : from + (mark.qpm - from) * x;
    }
    return tempo;
  };
  return (beat) => at(beat, sorted.length);
}

const STEPS_PER_BEAT = 48;

export function buildTimeMap(tempo: (beat: number) => number, length: number, factors: readonly ((beat: number) => number)[] = []): TimeMap {
  const cells = Math.max(1, Math.ceil(length * STEPS_PER_BEAT - 1e-9));
  const h = 1 / STEPS_PER_BEAT;
  const qpmAt = (beat: number) => factors.reduce((v, f) => v * f(beat), tempo(beat));
  const seconds = new Float64Array(cells + 1);
  for (let i = 0; i < cells; i++) seconds[i + 1] = seconds[i]! + (60 * h) / qpmAt((i + 0.5) * h);
  const secondsAt = (beat: number) => {
    if (beat <= 0) return (beat * 60) / qpmAt(0);
    const p = beat * STEPS_PER_BEAT;
    if (p >= cells) return seconds[cells]! + ((beat - cells * h) * 60) / qpmAt(cells * h - h / 2);
    const i = Math.floor(p);
    return seconds[i]! + (seconds[i + 1]! - seconds[i]!) * (p - i);
  };
  return { secondsAt, qpmAt, duration: secondsAt(length) };
}
