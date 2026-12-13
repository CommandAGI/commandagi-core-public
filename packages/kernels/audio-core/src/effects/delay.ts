// Delay: echoes. Each echo goes back into the delay through a filter, so every repeat is quieter and duller, as on
// a tape. Ping-pong sends the echoes left and right in turn.
import { Biquad, biquadCoefficients } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { DelayLine } from "../dsp/delay";
import { feedbackTail } from "./modulation";
import { flag, num } from "./spec";

export interface DelaySpec extends EffectSpec {
  kind: "delay";
  /** Seconds between echoes. Default 0.375. */
  time?: number;
  /** Seconds between the right channel's echoes. Default: `time`. */
  timeRight?: number;
  /** 0..0.98: the level of each echo against the one before. Default 0.35. */
  feedback?: number;
  /** The two channels' sum echoes left, then right, then left. Default false. */
  pingPong?: boolean;
  /** The echoes' band: each repeat passes it once more. Defaults 100 and 6000 Hz. */
  lowCutHz?: number;
  highCutHz?: number;
  /** 0 dry .. 1 only the echoes. Default 0.3. */
  mix?: number;
}

registerEffect("delay", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const time = num(spec.time, 0.375, 0.001, 10);
  const frames = [Math.max(1, Math.round(time * fs)), Math.max(1, Math.round(num(spec.timeRight, time, 0.001, 10) * fs))];
  const feedback = num(spec.feedback, 0.35, 0, 0.98);
  const pingPong = flag(spec.pingPong, false);
  const mix = num(spec.mix, 0.3, 0, 1);
  const lines = frames.map((n) => new DelayLine(n));
  const filters = [0, 1].map(() => [
    new Biquad(biquadCoefficients("highpass", fs, num(spec.lowCutHz, 100, 1, 0.45 * fs))),
    new Biquad(biquadCoefficients("lowpass", fs, num(spec.highCutHz, 6000, 20, 0.49 * fs))),
  ]);
  const echo = (c: number) => filters[c]![1]!.tick(filters[c]![0]!.tick(lines[c]!.tap(frames[c]!)));
  const keep = (v: number) => (Math.abs(v) < 1e-30 ? 0 : v);
  return {
    tail: feedbackTail(Math.max(frames[0]!, frames[1]!) / fs, feedback) + 0.05,
    latency: 0,
    process(left, right, count) {
      for (let i = 0; i < count; i++) {
        const l = left[i]!;
        const r = right[i]!;
        const echoLeft = echo(0);
        const echoRight = echo(1);
        if (pingPong) {
          lines[0]!.push(keep(0.5 * (l + r) + feedback * echoRight));
          lines[1]!.push(keep(feedback * echoLeft));
        } else {
          lines[0]!.push(keep(l + feedback * echoLeft));
          lines[1]!.push(keep(r + feedback * echoRight));
        }
        left[i] = l * (1 - mix) + echoLeft * mix;
        right[i] = r * (1 - mix) + echoRight * mix;
      }
      for (const pair of filters) for (const filter of pair) filter.flush();
    },
  };
});
