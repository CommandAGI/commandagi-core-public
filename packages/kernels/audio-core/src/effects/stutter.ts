// The stutter: on the song's beat grid, every `every` beats, the first `length` beats of sound are played `repeats`
// times in a row (the first time as it comes in), then the live sound goes on. The slice's edges are read on the
// tempo map (`Performance.beats`), so the repeats land on the grid through a tempo change. `gate` sounds only the
// first part of each repeat, for a chopped stutter. Each repeat has 1 ms fades at its two ends, so the seam does
// not click.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { FrameRing } from "../dsp/frame-ring";
import { beatClock, frameCounter, num } from "./spec";

export interface StutterSpec extends EffectSpec {
  kind: "stutter";
  /** Beats from one stutter to the next, from beat 0. Default 4. */
  every?: number;
  /** Beats of the slice. Default 0.25. */
  length?: number;
  /** Times the slice is played (1 is the live sound). Fewer when they would not fit in `every`. Default 4. */
  repeats?: number;
  /** 0..1 of each repeat that sounds. Default 1. */
  gate?: number;
  /** 0 the live sound .. 1 the repeats. Default 1. */
  mix?: number;
}

/** The longest beat of a tempo map, in seconds (half a second with none). */
export function longestBeat(beats: readonly number[] | undefined): number {
  let most = 0.5;
  if (beats && beats.length >= 2) {
    most = 0;
    for (let i = 1; i < beats.length; i++) most = Math.max(most, beats[i]! - beats[i - 1]!);
  }
  return most;
}

registerEffect("stutter", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const clock = beatClock(ctx.beats);
  const every = num(spec.every, 4, 0.25, 64);
  const length = Math.min(every, num(spec.length, 0.25, 1 / 64, 4));
  const repeats = Math.max(1, Math.min(Math.round(num(spec.repeats, 4, 1, 64)), Math.floor(every / length + 1e-9)));
  const gate = num(spec.gate, 1, 0.05, 1);
  const mix = num(spec.mix, 1, 0, 1);
  const fade = Math.max(1, Math.round(0.001 * fs));
  const beat = longestBeat(ctx.beats);
  const ring = new FrameRing(Math.ceil(length * beat * fs * repeats) + 16);
  const count = frameCounter();
  // The stutter that the last sample was in: its first frame and its slice's length in frames.
  let event = Number.NaN;
  let first = 0;
  let slice = 1;
  return {
    tail: length * beat * (repeats - 1),
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const frame = count.at(at, i);
        ring.write(frame, left[i]!, right[i]!);
        const e = Math.floor(clock.beatAt(frame / fs) / every);
        if (e !== event) {
          event = e;
          const from = clock.secondsAt(e * every);
          first = Math.round(from * fs);
          slice = Math.max(2 * fade, Math.round(clock.secondsAt(e * every + length) * fs) - first);
        }
        const into = frame - first;
        if (into < 0 || into >= slice * repeats) continue;
        const r = Math.floor(into / slice);
        const j = into - r * slice;
        const open = Math.round(slice * gate);
        let g = j >= open ? 0 : Math.min(1, (j + 1) / fade, (open - j) / fade);
        // The first pass is the live sound: only its end fades, where the first repeat begins.
        if (r === 0 && j < fade) g = Math.min(1, (open - j) / fade);
        const source = frame - r * slice;
        const k = ring.index(source);
        left[i] = left[i]! * (1 - mix) + (k < 0 ? 0 : g * ring.left[k]! * mix);
        right[i] = right[i]! * (1 - mix) + (k < 0 ? 0 : g * ring.right[k]! * mix);
      }
      count.advance(frames);
    },
  };
});
