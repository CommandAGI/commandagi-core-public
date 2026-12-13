// Polarity: a channel's samples times −1 (a microphone wired the other way, a snare's bottom against its top).
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { flag } from "./spec";

export interface PolaritySpec extends EffectSpec {
  kind: "polarity";
  /** Turn the channel over. Defaults true and true. */
  left?: boolean;
  right?: boolean;
}

registerEffect("polarity", (spec): Effect => {
  const gl = flag(spec.left, true) ? -1 : 1;
  const gr = flag(spec.right, true) ? -1 : 1;
  return {
    latency: 0,
    tail: 0,
    process(left, right, frames) {
      if (gl < 0) for (let i = 0; i < frames; i++) left[i] = -left[i]!;
      if (gr < 0) for (let i = 0; i < frames; i++) right[i] = -right[i]!;
    },
  };
});
