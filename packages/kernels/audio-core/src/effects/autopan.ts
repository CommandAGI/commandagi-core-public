// The auto-pan: the sound moves between the speakers by the equal-power law (the centre passes both channels as
// they are, a side rises 3 dB), at `rate` Hz or once every `beats` of the song. The wave's phase is read from the
// performance's time, so a synced pan is at the left on the same beat in every render and from every start.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { beatClock, choice, frameCounter, num } from "./spec";
import type { LfoShape } from "./modulation";

export interface AutopanSpec extends EffectSpec {
  kind: "autopan";
  /** Hz of the movement. Default 1. */
  rate?: number;
  /** Beats of the song for one round, in place of `rate`. */
  beats?: number;
  /** 0 still .. 1 from one side to the other. Default 1. */
  depth?: number;
  /** Default "sine". */
  shape?: LfoShape;
}

/** The wave at `turn` (any number of turns), between −1 and 1, starting at 0 and rising. */
export function wave(shape: LfoShape, turn: number): number {
  const t = turn - Math.floor(turn);
  if (shape === "sine") return Math.sin(2 * Math.PI * t);
  if (shape === "triangle") return t < 0.25 ? 4 * t : t < 0.75 ? 2 - 4 * t : 4 * t - 4;
  return t < 0.5 ? 1 : -1;
}

registerEffect("autopan", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const rate = num(spec.rate, 1, 0.01, 40);
  const beats = typeof spec.beats === "number" && Number.isFinite(spec.beats) ? num(spec.beats, 1, 1 / 16, 64) : 0;
  const clock = beatClock(ctx.beats);
  const depth = num(spec.depth, 1, 0, 1);
  const shape = choice(spec.shape, ["sine", "triangle", "square"] as const, "sine");
  const count = frameCounter();
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const seconds = count.at(at, i) / fs;
        const turn = beats > 0 ? clock.beatAt(seconds) / beats : seconds * rate;
        const angle = ((depth * wave(shape, turn) + 1) * Math.PI) / 4;
        left[i] = left[i]! * Math.cos(angle) * Math.SQRT2;
        right[i] = right[i]! * Math.sin(angle) * Math.SQRT2;
      }
      count.advance(frames);
    },
  };
});
