// The ring modulator: the sound times a sine. A partial at f becomes two, at f − hz and f + hz, and f itself is gone:
// a voice turns metallic, a chord turns to a bell. The carrier's frequency can swing with a slow sine.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { num } from "./spec";

export interface RingModSpec extends EffectSpec {
  kind: "ringMod";
  /** Hz of the carrier. Default 440. */
  hz?: number;
  /** Hz the carrier swings to each side, and the rate of the swing. Defaults 0 and 0.5. */
  sweepHz?: number;
  sweepRate?: number;
  /** 0 dry .. 1 modulated. Default 1. */
  mix?: number;
}

registerEffect("ringMod", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const hz = num(spec.hz, 440, 0, 20000);
  const sweep = num(spec.sweepHz, 0, 0, 5000);
  const sweepRate = num(spec.sweepRate, 0.5, 0.01, 20);
  const mix = num(spec.mix, 1, 0, 1);
  // Turns, kept in [0, 1) so a long render does not lose precision.
  let carrier = 0;
  let swing = 0;
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const c = Math.sin(2 * Math.PI * carrier);
        const f = sweep > 0 ? hz + sweep * Math.sin(2 * Math.PI * swing) : hz;
        carrier += f / fs;
        carrier -= Math.floor(carrier);
        swing += sweepRate / fs;
        swing -= Math.floor(swing);
        const g = 1 - mix + mix * c;
        left[i] = left[i]! * g;
        right[i] = right[i]! * g;
      }
    },
  };
});
