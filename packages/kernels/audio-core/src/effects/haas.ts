// The Haas widener: one channel is delayed by 1 to 40 ms. Under about 40 ms the ear hears one sound, placed toward
// the side that is early (the precedence effect), and wider. Summed to mono the two channels comb, which is why the
// delay is short and `mix` can keep some of the side's own sound.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { choice, num } from "./spec";

export interface HaasSpec extends EffectSpec {
  kind: "haas";
  /** Seconds the late side is late. Default 0.015. */
  time?: number;
  /** The side that is late. Default "right". */
  side?: "left" | "right";
  /** 0 the side as it is .. 1 only the late copy. Default 1. */
  mix?: number;
}

registerEffect("haas", (spec, ctx): Effect => {
  const delay = Math.max(1, Math.round(num(spec.time, 0.015, 0.001, 0.04) * ctx.sampleRate));
  const late = choice(spec.side, ["left", "right"] as const, "right") === "left" ? 0 : 1;
  const mix = num(spec.mix, 1, 0, 1);
  const ring = new Float64Array(delay);
  let at = 0;
  return {
    tail: delay / ctx.sampleRate,
    latency: 0,
    process(left, right, frames) {
      const channel = late === 0 ? left : right;
      for (let i = 0; i < frames; i++) {
        const x = channel[i]!;
        const y = ring[at]!;
        ring[at] = x;
        at = at + 1 === delay ? 0 : at + 1;
        channel[i] = x * (1 - mix) + y * mix;
      }
    },
  };
});
