// Tremolo: the level moves with a slow wave. With the two channels half a turn apart it is an auto-pan.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Lfo, type LfoShape } from "./modulation";
import { choice, num } from "./spec";

export interface TremoloSpec extends EffectSpec {
  kind: "tremolo";
  /** Hz. Default 5. */
  rate?: number;
  /** 0..1: how far the level falls at the wave's lowest point (1 is to silence). Default 0.5. */
  depth?: number;
  /** Default "sine". */
  shape?: LfoShape;
  /** Degrees the right channel's wave is ahead of the left's. Default 0; 180 is an auto-pan. */
  stereoPhase?: number;
}

registerEffect("tremolo", (spec, ctx): Effect => {
  const rate = num(spec.rate, 5, 0.01, 40);
  const depth = num(spec.depth, 0.5, 0, 1);
  const shape = choice(spec.shape, ["sine", "triangle", "square"] as const, "sine");
  const lfoLeft = new Lfo(rate, ctx.sampleRate, 0, shape);
  const lfoRight = new Lfo(rate, ctx.sampleRate, num(spec.stereoPhase, 0, -360, 360) / 360, shape);
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        left[i] = left[i]! * (1 - depth * (0.5 - 0.5 * lfoLeft.tick()));
        right[i] = right[i]! * (1 - depth * (0.5 - 0.5 * lfoRight.tick()));
      }
    },
  };
});
