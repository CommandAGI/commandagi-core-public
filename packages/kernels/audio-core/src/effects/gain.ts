// Gain: a level in dB, fixed or over the performance's time (a fade, a ride).
import { curveAt, dbToGain, type Curve, type EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { curve, num } from "./spec";

export interface GainSpec extends EffectSpec {
  kind: "gain";
  /** Default 0. */
  gainDb?: number;
  /** dB over the performance's time. It replaces `gainDb`. */
  gainCurve?: Curve;
}

registerEffect("gain", (spec, ctx): Effect => {
  const gainDb = num(spec.gainDb, 0, -200, 60);
  const over = curve(spec.gainCurve);
  const fixed = dbToGain(gainDb);
  let frame = 0;
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const gain = over ? dbToGain(curveAt(over, (at ? at(i) : frame + i) / ctx.sampleRate, gainDb)) : fixed;
        left[i] = left[i]! * gain;
        right[i] = right[i]! * gain;
      }
      frame += frames;
    },
  };
});
