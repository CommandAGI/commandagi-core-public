// The tape stop: at `at` seconds (or at the beat `atBeat` of the song) the tape slows to a standstill over `time`,
// so the pitch falls to nothing; it stays stopped for `hold`, then speeds up again over `spinUp` and joins the live
// sound with a 10 ms crossfade. The read head's place is the integral of the speed, in closed form, so a block of
// any size and a start anywhere read the same samples. A tape's playback level is proportional to its speed (the
// head reads a rate of change of flux), so the sound fades as it slows and the stop ends in silence.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { FrameRing } from "../dsp/frame-ring";
import { beatClock, frameCounter, num } from "./spec";

export interface TapeStopSpec extends EffectSpec {
  kind: "tapeStop";
  /** Seconds of the performance where the stop starts. Default 1. */
  at?: number;
  /** The beat of the song where the stop starts, in place of `at`. */
  atBeat?: number;
  /** Seconds the tape takes to stop. Default 0.5. */
  time?: number;
  /** How the speed falls: (1 − u)^shape over the stop. 1 is a straight line; more stops sooner. Default 1. */
  shape?: number;
  /** Seconds it stays stopped. Default 0. */
  hold?: number;
  /** Seconds it takes to come back to speed (a straight line); 0 comes back at once. Default 0. */
  spinUp?: number;
}

const FADE = 0.01;

registerEffect("tapeStop", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const start = typeof spec.atBeat === "number" && Number.isFinite(spec.atBeat) ? beatClock(ctx.beats).secondsAt(num(spec.atBeat, 0, 0, 100000)) : num(spec.at, 1, 0, 100000);
  const time = num(spec.time, 0.5, 0.01, 10);
  const shape = num(spec.shape, 1, 0.2, 5);
  const hold = num(spec.hold, 0, 0, 10);
  const spinUp = num(spec.spinUp, 0, 0, 10);
  const end = time + hold + spinUp + FADE;
  const ring = new FrameRing(Math.ceil((time + hold + spinUp + 0.1) * fs));
  const clock = frameCounter();
  return {
    tail: end,
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const frame = clock.at(at, i);
        ring.write(frame, left[i]!, right[i]!);
        const u = frame / fs - start;
        if (u < 0 || u >= end) continue;
        // Seconds of the input that the head reads now, and the level the tape gives at its speed.
        let head: number, gain: number;
        if (u < time) {
          const remain = 1 - u / time;
          gain = remain ** shape;
          head = start + (time * (1 - remain ** (shape + 1))) / (shape + 1);
        } else if (u < time + hold) {
          gain = 0;
          head = 0;
        } else if (u < time + hold + spinUp) {
          const v = u - time - hold;
          gain = v / spinUp;
          head = start + time + hold + (v * v) / (2 * spinUp);
        } else {
          // Back to speed: the head is behind by half the spin-up; it crosses to the live sound.
          const w = (u - time - hold - spinUp) / FADE;
          gain = spinUp > 0 ? 1 - w : 0;
          head = frame / fs - spinUp / 2;
          left[i] = left[i]! * w + (gain > 0 ? gain * ring.read(0, head * fs) : 0);
          right[i] = right[i]! * w + (gain > 0 ? gain * ring.read(1, head * fs) : 0);
          continue;
        }
        left[i] = gain > 0 ? gain * ring.read(0, head * fs) : 0;
        right[i] = gain > 0 ? gain * ring.read(1, head * fs) : 0;
      }
      clock.advance(frames);
    },
  };
});
