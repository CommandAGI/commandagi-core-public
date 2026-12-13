// The reverse: the sound is cut into spans of `length` beats on the song's grid, and each span is played backward
// during the next one (a reverse delay: it is one span late, by design). A span's two ends fade over `fade`, so the
// cut does not click. For a whole clip reversed in place (a reverse swell), reverse the clip itself.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { FrameRing } from "../dsp/frame-ring";
import { beatClock, frameCounter, num } from "./spec";
import { longestBeat } from "./stutter";

export interface ReverseSpec extends EffectSpec {
  kind: "reverse";
  /** Beats of each span. Default 1. */
  length?: number;
  /** Seconds of the fade at each end of a span. Default 0.005. */
  fade?: number;
  /** 0 the live sound .. 1 the reversed sound. Default 1. */
  mix?: number;
}

registerEffect("reverse", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const clock = beatClock(ctx.beats);
  const length = num(spec.length, 1, 1 / 16, 16);
  const fadeFrames = Math.max(1, Math.round(num(spec.fade, 0.005, 0, 0.5) * fs));
  const mix = num(spec.mix, 1, 0, 1);
  const longest = length * longestBeat(ctx.beats);
  const ring = new FrameRing(Math.ceil(2 * longest * fs) + 16);
  const count = frameCounter();
  let span = Number.NaN;
  let first = 0;
  let spanFrames = 1;
  return {
    // A sound that ends just after a span begins is played backward through the whole next span.
    tail: 2 * longest,
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const frame = count.at(at, i);
        ring.write(frame, left[i]!, right[i]!);
        const s = Math.floor(clock.beatAt(frame / fs) / length);
        if (s !== span) {
          span = s;
          first = Math.round(clock.secondsAt(s * length) * fs);
          spanFrames = Math.max(1, Math.round(clock.secondsAt((s + 1) * length) * fs) - first);
        }
        const j = frame - first;
        // The span before this one, from its end: its last frame is `first - 1`.
        const source = first - 1 - j;
        const g = Math.min(1, (j + 1) / fadeFrames, (spanFrames - j) / fadeFrames);
        const k = ring.index(source);
        const l = k < 0 ? 0 : ring.left[k]!;
        const r = k < 0 ? 0 : ring.right[k]!;
        left[i] = left[i]! * (1 - mix) + g * l * mix;
        right[i] = right[i]! * (1 - mix) + g * r * mix;
      }
      count.advance(frames);
    },
  };
});
