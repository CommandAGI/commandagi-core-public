// Convolution: the sound as it would be through a measured thing (a real hall, a plate, a guitar cabinet, a
// telephone). The thing is its impulse response, a recording in the render's media. `dsp/convolve.ts` does it with
// no latency.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Convolver } from "../dsp/convolve";
import { fromDb } from "../dsp/dynamics";
import { resample } from "../dsp/resample";
import { flag, num } from "./spec";

export interface ConvolveSpec extends EffectSpec {
  kind: "convolve";
  /** The key of the impulse response in the render's media. One channel serves both sides; two are left and right. */
  src: string;
  /** Seconds into the response where it starts, and seconds used. Defaults: all of it. */
  from?: number;
  length?: number;
  /** True scales the response to one unit of energy, so responses recorded at any level give a like level. Default true. */
  normalize?: boolean;
  /** dB on the convolved sound. Default 0. */
  gainDb?: number;
  /** 0 dry .. 1 only the convolved sound. Default 1. */
  mix?: number;
}

registerEffect("convolve", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const src = typeof spec.src === "string" ? spec.src : "";
  const media = ctx.media[src];
  if (!media || media.channels.length === 0) {
    throw new Error(`the convolve effect's impulse response "${src}" is not in the render's media (keys: ${Object.keys(ctx.media).join(", ") || "none"})`);
  }
  const from = Math.round(num(spec.from, 0, 0, 3600) * fs);
  const length = spec.length === undefined ? Infinity : Math.round(num(spec.length, 1, 0.001, 3600) * fs);
  const responses = media.channels.slice(0, 2).map((channel) => {
    const at = resample(channel, media.sampleRate, fs);
    return Float64Array.from(at.subarray(Math.min(from, at.length), Math.min(at.length, from + length)));
  });
  let scale = fromDb(num(spec.gainDb, 0, -60, 40));
  if (flag(spec.normalize, true)) {
    const energy = Math.max(...responses.map((r) => r.reduce((sum, v) => sum + v * v, 0)));
    if (energy > 0) scale /= Math.sqrt(energy);
  }
  for (const response of responses) for (let i = 0; i < response.length; i++) response[i] = response[i]! * scale;
  const convolvers = [new Convolver(responses[0]!), new Convolver(responses[1] ?? responses[0]!)];
  const mix = num(spec.mix, 1, 0, 1);
  return {
    tail: Math.max(...responses.map((r) => r.length)) / fs,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        left[i] = left[i]! * (1 - mix) + convolvers[0]!.tick(left[i]!) * mix;
        right[i] = right[i]! * (1 - mix) + convolvers[1]!.tick(right[i]!) * mix;
      }
    },
  };
});
